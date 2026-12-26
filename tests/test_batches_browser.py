"""The live batch ledger uses durable records and preserves API authorization."""

import csv
import io
import json
import re

import pytest

from loadcoach.batches import Batches
from test_console_browser import browser_context, playwright
from test_weightroom import desk, sign_in  # noqa: F401

expect = playwright.expect


@pytest.fixture
def records(desk, tmp_path):
    server, _, users = desk
    store = Batches(str(tmp_path / 'data/accounts.db'))
    def create(owner, name, state='in_progress', answers=1, errors=0):
        lines = [{'custom_id': f'q{i}', 'body': {'model': 'small', 'messages': []}} for i in range(3)]
        file = store.put_file(owner, 'input.jsonl', 'batch', b'{}\n')
        batch = store.start(owner, '/v1/chat/completions', file['id'], lines, {'name': name})
        for i in range(answers + errors):
            store.keep(batch['id'], i, 200 if i < answers else 400, f'request-{i}', {'sample': i})
        if state == 'completed':
            store.finish(batch['id'])
        elif state == 'cancelled':
            store.cancelling(batch['id']); store.finish(batch['id'])
        return batch['id']
    ids = [create('jordan', 'Support triage', answers=1, errors=1),
           create('jordan', 'Invoice extraction', 'completed', answers=2, errors=1),
           create('pat', 'Private results', 'completed', answers=3),
           create('pat', 'Team work'), create('jordan', '<img src=x onerror="window.unsafe=true">'),
           create('jordan', 'Partial archive', 'cancelled')]
    sign_in(server, 'jordan')
    return server, store, ids, users


def test_filters_export_pagination_and_permissions_use_real_records(records):
    server, store, ids, _ = records
    ledger = server.get('/api/v1/batches?status=errors&owner=jordan&limit=1').json()
    assert ledger['total'] == 2 and ledger['pages'] == 2 and len(ledger['batches']) == 1
    assert ledger['filters'] == {'q': '', 'status': 'errors', 'owner': 'jordan', 'sort': 'newest'} and ledger['person'] == 'jordan'
    assert ledger['overview']['active'] == 3 and ledger['count'] == 6 and ledger['can_stop']
    rows = list(csv.DictReader(io.StringIO(server.get('/api/v1/batches?status=errors&owner=jordan&limit=1&export=csv').text)))
    assert len(rows) == 2 and {row['id'] for row in rows} == set(ids[:2])
    sign_in(server, 'pat')
    names = {(row.get('metadata') or {}).get('name') for row in server.get('/api/v1/batches').json()['batches']}
    assert 'Support triage' not in names and 'Private results' in names
    rows = list(csv.DictReader(io.StringIO(server.get('/api/v1/batches?owner=jordan&export=csv').text)))
    assert not rows
    private = store.get(ids[1])['output_file_id']
    assert server.get('/batches/' + private).status_code == 404
    refused = server.post('/batches', data={'batch': ids[0], 'do': 'cancel', 'return_to': '/batches?owner=pat'})
    assert refused.url.params['failed'] == '1' and refused.url.params['owner'] == 'pat'
    assert store.get(ids[0])['status'] == 'in_progress'


def test_ledger_fits_themes_dialogs_and_retains_filters_during_refresh(records, tmp_path):
    server, store, ids, _ = records
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto('http://console.test/batches')
        expect(page.locator('#batch-visible-count')).to_have_text('6 batches')
        for width in (1440, 1024, 768, 390, 320):
            page.set_viewport_size({'width': width, 'height': 1000})
            for theme in ('light', 'dark'):
                page.emulate_media(color_scheme=theme)
                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), (width, theme)
        page.set_viewport_size({'width': 1440, 'height': 1000})
        assert page.locator('#batches-table').bounding_box()['y'] < 620  # under the counts and filters, above the fold
        row = page.locator(f'tr[data-batch="{ids[0]}"]')
        expect(row.locator('[data-progress-label]')).to_have_text('2 / 3 processed')
        row.locator('[data-open]').click()
        dialog = page.get_by_role('dialog')
        expect(dialog.locator('#detail-name')).to_have_text('Support triage')
        expect(dialog.locator('[data-remaining]')).to_have_text('1')
        expect(page).to_have_url(f'http://console.test/batches?inspect={ids[0]}')
        for width in (1440, 390, 320):
            page.set_viewport_size({'width': width, 'height': 1000})
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        dialog.get_by_role('button', name='Copy ID').click()
        expect(dialog.get_by_role('status')).to_have_text(re.compile(r'Batch ID copied\.|Clipboard unavailable'))  # as the browser allows
        page.keyboard.press('Escape')
        expect(page.get_by_role('dialog')).to_have_count(0)
        page.set_viewport_size({'width': 1440, 'height': 1000})
        page.locator('#batch-status').select_option('errors')
        expect(page.locator('#batch-visible-count')).to_have_text('2 batches')
        page.locator('#batch-owner').select_option('jordan')
        page.locator('#batch-search').fill('Support')
        expect(page.locator('#batch-visible-count')).to_have_text('1 batch')
        expect(page).to_have_url('http://console.test/batches?q=Support&status=errors&owner=jordan')
        # The next poll shows new progress and keeps the filters.
        store.keep(ids[0], 2, 200, 'last-request', {'answer': 'done'})
        expect(page.locator('#batches-table [data-progress-label]')).to_have_text('3 / 3 processed', timeout=8000)
        expect(page.locator('#batch-search')).to_have_value('Support')
        expect(page.locator('#batch-status')).to_have_value('errors')
        page.screenshot(path=str(tmp_path / 'batch-ledger.png'), full_page=True)
        page.locator('#batch-search').fill('nothing matches')
        expect(page.locator('#batches-table')).to_contain_text('No matching batches')
        page.get_by_role('link', name='Clear', exact=True).click()
        expect(page.locator('#batch-visible-count')).to_have_text('6 batches')
        page.locator(f'tr[data-batch="{ids[4]}"] [data-open]').click()
        expect(page.get_by_role('dialog').locator('#detail-name')).to_contain_text('<img src=x')
        assert page.evaluate('window.unsafe') is None
        page.keyboard.press('Escape')
        page.locator('[data-batch-guide]').click()
        expect(page.locator('#batch-example-upload')).to_be_visible()
        assert not errors
        browser.close()


def test_cancellation_keeps_partial_answers_filters_and_downloads(records):
    server, store, ids, _ = records
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        page.goto('http://console.test/batches?owner=jordan')
        row = page.locator(f'tr[data-batch="{ids[0]}"]')
        row.get_by_role('button', name='Cancel Support triage').click()
        assert store.get(ids[0])['status'] == 'in_progress'
        row.get_by_role('button', name='Cancel this batch?').click()
        expect(page.get_by_text('Cancelled. The answers there were are kept')).to_be_visible()
        expect(page.locator('#batch-owner')).to_have_value('jordan')
        assert store.get(ids[0])['status'] == 'cancelled'
        row = page.locator(f'tr[data-batch="{ids[0]}"]')
        expect(row.get_by_role('link', name='Answers', exact=True)).to_be_visible()
        output = store.get(ids[0])['output_file_id']
        answer = server.get('/batches/' + output)
        assert json.loads(answer.text)['custom_id'] == 'q0'
        # Administrator sees others' rows, but only the owner can retrieve their files.
        page.goto('http://console.test/batches')
        other = page.locator(f'tr[data-batch="{ids[2]}"]')
        expect(other).to_contain_text('Files visible to owner')
        expect(other.get_by_role('link', name='Answers', exact=True)).to_have_count(0)
        browser.close()
