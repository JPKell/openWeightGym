"""Authorized reliability evidence through `/api/v1/reliability`, the React Reliability page and its reset/recovery handler."""

import hashlib
import csv
import io
from pathlib import Path
import sqlite3
from urllib.parse import parse_qs, urlencode, urlsplit

import pytest

from loadcoach.log import Log
from loadcoach.models import Models
from loadcoach.reliability import Reliability
from loadcoach.roles import Roles
from test_console_browser import browser_context
from test_weightroom import desk, sign_in  # noqa: F401


def seed(tmp_path, users):
    database = str(tmp_path/'loadcoach.db')
    models = Models(database, {'flash-attn': 'on'})
    path = tmp_path/'small.gguf'; path.write_bytes(b'fake-model')
    models.put('small', {'gpus': 0, 'flags': {'model': str(path), 'ctx-size': 2048}})
    stat = path.stat()
    models.keep_hash(str(path), hashlib.sha256(path.read_bytes()).hexdigest(), stat.st_size, stat.st_mtime)
    fp = models.fingerprint(models.get('small'), 'small')
    front = str(tmp_path/'data'/'roles.db')  # roles and reliability are kept on the control node, beside the accounts
    Roles(front).put('chat', {'models': {'small': 1}})
    log = Log(database)
    kept = Reliability(sqlite3.connect(front))
    key = (models.identity('small'), fp, 'chat')
    numbers = {}
    for name, result in [('pat', 'success'), ('jordan', 'empty'), ('jordan', 'timeout'), ('jordan', 'error')]:
        number = log.add('request', 'asked', name, model='small', role='chat', fingerprint=fp)
        log.add('request', 'done' if result == 'success' else 'failed', name, model='small', of=number, reliability_outcome=result)
        kept.record(number, name, 'small', key, 0, result, owner_id=users.identity(name))
        numbers[name] = number
    return kept, key, numbers


def report(browser, query=''):
    """The Reliability page's data, as the React page reads it."""
    answer = browser.get('/api/v1/reliability' + query)
    assert answer.status_code == 200, answer.text
    return answer.json()


def test_report_feedback_and_reset_follow_permissions_and_keep_history(desk, tmp_path):
    browser, _, users = desk
    kept, key, numbers = seed(tmp_path, users)
    sign_in(browser, 'pat')
    assert browser.get('/reliability').status_code == 200  # the React console's page
    own = report(browser)
    assert own['scope'] == 'your requests' and len(own['rows']) == 1
    assert not own['rows'][0]['may_manage'] and own['rows'][0]['last_at'].endswith('+00:00')
    shell = browser.get('/api/v1/shell?path=/log').json()
    assert '/reliability' in {link['href'] for link in shell['links']}  # Event log's section links to the report
    assert browser.get(f'/api/v1/requests/{numbers["pat"]}?summary=1').json()['feedback']['may_feedback']
    assert browser.get(f'/api/v1/requests/{numbers["pat"]}').json()['feedback']['may_feedback']
    assert browser.post(f'/requests/{numbers["pat"]}/feedback', data={'value': '-1'}).url.params['said'] == 'Feedback saved.'
    assert kept.summary(key)['negative'] == 1
    refused = browser.post('/reliability', data={'model': 'small', 'role': 'chat', 'fingerprint': key[1], 'action': 'reset', 'filter_q': 'small'})
    assert refused.url.path == '/reliability' and refused.url.params['failed'] == '1' and refused.url.params['q'] == 'small'
    assert 'Your group may not' in refused.url.params['said']
    assert kept.summary(key)['excluded']  # control node shows the permission refusal, never applies it
    sign_in(browser, 'jordan')
    everyone = report(browser)
    assert everyone['scope'] == 'all users' and everyone['rows'][0]['may_manage']
    assert '/reliability?model=${encodeURIComponent(model.name)}&role=${encodeURIComponent(role)}' in (Path(__file__).parents[1] / 'web/src/pages/Roles.tsx').read_text()
    assert browser.get(f'/api/v1/requests/{numbers["pat"]}').json()['feedback']['may_feedback']  # rate-answers: anyone's answer
    rated = browser.post(f'/requests/{numbers["pat"]}/feedback', data={'value': '-1', 'explanation': 'ignored the question'})
    assert rated.url.params['said'] == 'Feedback saved.'
    assert browser.get(f'/api/v1/requests/{numbers["pat"]}').json()['feedback']['explanation'] == 'ignored the question'
    assert kept.summary(key)['negative'] == 1
    quality = report(browser)['quality']
    assert quality[0]['explanations'][0]['rater'] == 'jordan' and quality[0]['explanations'][0]['explanation'] == 'ignored the question'
    assert browser.post('/reliability', data={'model': 'small', 'role': 'chat', 'fingerprint': key[1], 'action': 'reset'}, headers={'origin': 'https://elsewhere.invalid'}).status_code == 403
    assert kept.summary(key)['excluded']
    reset = browser.post('/reliability', data={'model': 'small', 'role': 'chat', 'fingerprint': key[1], 'action': 'reset', 'filter_model': 'small', 'filter_role': 'chat', 'filter_issues': '1'})
    assert reset.url.path == '/reliability' and reset.url.params['said'] == 'Reliability reset.' and 'failed' not in reset.url.params
    assert reset.url.params['model'] == 'small' and reset.url.params['role'] == 'chat' and reset.url.params['issues'] == '1'
    assert kept.summary(key)['factor'] == 1 and not kept.summary(key)['excluded']
    assert kept.db.execute('SELECT COUNT(*) FROM reliability_outcomes').fetchone()[0] == 4
    assert report(browser, '?role=missing')['rows'] == []
    # Previously rendered action forms still return to the report page.
    legacy = browser.post('/log/reliability', data={'model': 'small', 'role': 'chat', 'fingerprint': key[1], 'action': 'reset'})
    assert legacy.url.path == '/reliability' and legacy.url.params['said'] == 'Reliability reset.'


def test_issues_only_filters_the_chart_and_table_together(desk, tmp_path):
    browser, _, users = desk
    kept, key, _ = seed(tmp_path, users)
    kept.record(999, 'jordan', 'small', (key[0], key[1], 'clean'), 0, 'success', owner_id=users.identity('jordan'))
    sign_in(browser, 'jordan')
    assert {row['role'] for row in report(browser)['rows']} == {'chat', 'clean'}
    filtered = report(browser, '?issues=1')
    assert filtered['filters']['issues'] == '1' and filtered['issues'] is None  # issue requests need a model
    assert [row['role'] for row in filtered['rows']] == ['chat']
    assert filtered['summary']['scored'] == 4 and filtered['summary']['faults'] == 3


def test_reliability_page_filters_inspects_resets_and_fits_narrow_screens(desk, tmp_path):
    playwright = pytest.importorskip('playwright.sync_api')
    server, _, users = desk
    kept, key, _ = seed(tmp_path, users)
    kept.record(999, 'jordan', 'small', (key[0], key[1], 'clean'), 0, 'success', owner_id=users.identity('jordan'))
    sign_in(server, 'jordan')
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        errors = []; page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto('http://console.test/reliability')
        playwright.expect(page.get_by_role('heading', level=1)).to_have_text('Reliability')
        playwright.expect(page.locator('#reliability-chart [data-outcome-row]')).to_have_count(2)
        playwright.expect(page.locator('#reliability-table tbody tr')).to_have_count(2)
        page.locator('#reliability-issues-only').check()
        page.get_by_role('button', name='Apply report filters').click()
        playwright.expect(page.locator('#reliability-table tbody tr')).to_have_count(1)
        assert parse_qs(urlsplit(page.url).query)['issues'] == ['1']
        playwright.expect(page.locator('#reliability-chart [data-outcome-row]')).to_have_count(1)
        page.locator('#reliability-issues-only').uncheck()
        page.locator('#reliability-role').fill('missing')
        page.get_by_role('button', name='Apply report filters').click()
        playwright.expect(page.locator('#reliability-table')).to_contain_text('No reliability outcomes')
        page.goto('http://console.test/reliability')
        for theme in ('light', 'dark'):
            page.emulate_media(color_scheme=theme)
            for width in (1440, 768, 390):
                page.set_viewport_size({'width': width, 'height': 1000})
                playwright.expect(page.locator('#reliability-chart [data-outcome-row]')).to_have_count(2)
                page.wait_for_function('document.documentElement.scrollWidth <= innerWidth')
                if theme == 'light' and width in (1440, 390):
                    output = Path('data/reliability-previews'); output.mkdir(parents=True, exist_ok=True)
                    page.screenshot(path=str(output / f'reliability-{width}.png'), full_page=True)
        page.set_viewport_size({'width': 1440, 'height': 1000})
        page.get_by_role('button', name='Inspect small, chat', exact=True).click()
        dialog = page.get_by_role('dialog')
        playwright.expect(dialog.get_by_role('link', name='Latest request', exact=False)).to_be_visible()
        dialog.get_by_role('button', name='Reset reliability', exact=True).click()
        dialog.get_by_role('button', name='Reset reliability?', exact=True).click()
        playwright.expect(page.locator('[data-said]')).to_contain_text('Reliability reset.')
        assert page.url.split('?', 1)[0] == 'http://console.test/reliability'
        assert not kept.summary(key)['excluded']
        assert not errors
        browser.close()


def test_briefing_history_filters_export_and_lifetime_quality(desk, tmp_path):
    browser, _, users = desk
    kept, key, numbers = seed(tmp_path, users)
    kept.record(999, 'jordan', 'small', (key[0], 'older-fingerprint', 'chat'), 0, 'error', owner_id=users.identity('jordan'))
    sign_in(browser, 'jordan')
    browser.post(f'/requests/{numbers["pat"]}/feedback', data={'value': '1', 'explanation': 'Useful answer'})
    assert len(report(browser)['rows']) == 1
    history = report(browser, '?fingerprints=all&sort=rate')['rows']
    assert len(history) == 2 and history[0]['fingerprint'] == 'older-fingerprint'
    assert not history[0]['may_manage']
    exported = browser.get('/api/v1/reliability?fingerprints=all&q=older-fingerprint&export=csv')
    rows = list(csv.DictReader(io.StringIO(exported.text)))
    assert len(rows) == 1 and rows[0]['fingerprint'] == 'older-fingerprint'
    assert rows[0]['error'] == '1'
    assert exported.headers['cache-control'] == 'no-store'
    assert 'attachment' in exported.headers['content-disposition']
    filtered = report(browser, '?role=missing')
    assert filtered['rows'] == []
    assert filtered['quality'][0]['explanations'][0]['explanation'] == 'Useful answer'  # lifetime quality spans all roles
    reset = browser.post('/reliability', data=dict(model='small', role='chat', fingerprint=key[1], action='reset',
                         filter_q='small', filter_fingerprints='all', filter_sort='faults'))
    assert dict(reset.url.params) == dict(q='small', fingerprints='all', sort='faults', said='Reliability reset.')


def test_compute_outage_keeps_saved_evidence_and_hides_management(desk, tmp_path):
    browser, switch, users = desk
    seed(tmp_path, users)
    sign_in(browser, 'jordan')
    report(browser)
    switch.off = True
    browser.portal.call(switch.front.state.machines.poll)
    saved = report(browser)
    assert saved['compute_unavailable'] and len(saved['rows']) == 1
    assert not saved['rows'][0]['may_manage'] and saved['summary']['excluded'] is None
    exported = list(csv.DictReader(io.StringIO(browser.get('/api/v1/reliability?export=csv').text)))
    assert exported[0]['current'] == 'unknown' and exported[0]['state'] == 'unavailable'


def test_issue_request_ids_follow_log_permissions_and_reset(desk, tmp_path):
    browser, _, users = desk
    kept, key, _ = seed(tmp_path, users)
    log = Log(str(tmp_path / 'loadcoach.db'))
    number = log.add('request', 'asked', 'pat', model='small')
    log.add('request', 'failed', 'pat', of=number, model='small', reliability_outcome='error')
    kept.record(number, 'pat', 'small', key, 0, 'error', owner_id=users.identity('pat'))
    sign_in(browser, 'pat')
    assert report(browser)['issues'] is None
    assert 'issue_requests' not in report(browser, '?model=small')['rows'][0]
    own = report(browser, '?model=small')['issues']['rows']
    assert [row['request'] for row in own] == [number]
    assert own[0]['outcome'] == 'error' and own[0]['at'].endswith('+00:00')
    sign_in(browser, 'jordan')
    shown = report(browser, '?model=small')
    assert shown['issues']['total'] == 4
    assert {row['outcome'] for row in shown['issues']['rows']} == {'error', 'timeout', 'empty'}
    candidate = shown['rows'][0]['candidate']
    assert shown['issues']['candidates'][0]['value'] == candidate
    empty = report(browser, '?' + urlencode({'model': 'small', 'issue_candidate': candidate, 'issue_outcome': 'empty'}))['issues']
    assert empty['total'] == 1 and empty['rows'][0]['outcome'] == 'empty'
    reset = browser.post('/reliability', data=dict(model='small', role='chat', fingerprint=key[1], action='reset',
                         filter_model='small', filter_issue_outcome='empty', filter_issue_candidate=candidate))
    assert reset.url.params['issue_outcome'] == 'empty' and reset.url.params['issue_candidate'] == candidate
    assert report(browser, '?model=small')['issues']['total'] == 0


def test_issue_count_links_filter_requests_and_open_the_record(desk, tmp_path):
    playwright = pytest.importorskip('playwright.sync_api')
    server, _, users = desk
    _, _, numbers = seed(tmp_path, users)
    sign_in(server, 'jordan')
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        errors = []; page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto('http://console.test/reliability')
        page.get_by_role('link', name='View error requests for small, chat', exact=True).click()
        playwright.expect(page.locator('#reliability-issue-table tbody tr')).to_have_count(1)
        playwright.expect(page.locator('#reliability-issue-outcome')).to_have_value('error')
        page.locator('#reliability-issue-outcome').select_option('')
        playwright.expect(page.locator('#reliability-issue-table tbody tr')).to_have_count(3)
        page.locator('#reliability-issue-outcome').select_option('empty')
        playwright.expect(page.locator('#reliability-issue-table tbody tr')).to_have_count(1)
        playwright.expect(page.locator('#reliability-issue-table')).to_contain_text('Empty response')
        page.locator('#reliability-issue-outcome').select_option('error')
        page.locator('#reliability-issue-table').get_by_role('link', name=f'#{numbers["jordan"]}', exact=True).click()
        page.wait_for_url(f'**/requests/{numbers["jordan"]}')
        assert not errors
        browser.close()
