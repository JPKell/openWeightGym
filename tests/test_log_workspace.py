"""Event log (React, phase 11): trace navigation, retained search, exports and authorization.

The data is `GET /api/v1/log`, which reads the page's own address; the browser tests drive the
built page (`web/dist`, made by `make web` or `npx vite build`) and are skipped without it.
"""

import csv
import io
import json
from urllib.parse import parse_qs, urlsplit

import pytest

from loadcoach.log import Log
from test_console_browser import browser_context, playwright
from test_ui_consistency import MEASURE
from test_weightroom import desk, sign_in  # noqa: F401
from weightroom import web_console

built = pytest.mark.skipif(not (web_console.WEB_DIR / 'index.html').exists(), reason='the React console is not built (make web)')


@pytest.fixture
def recorded(desk, tmp_path):
    browser, _, _ = desk
    log = Log(str(tmp_path / 'data' / 'accounts.db'))
    asked = log.add('request', 'asked', 'pat', model='qwen3', trace='trace-a', input_tokens=512)
    tool = log.add('tool', 'failed', 'pat', model='qwen3', trace='trace-a', of=asked,
                   error='<img src=x onerror="window.injected=true"> 100%_literal', code='tool_timeout')
    done = log.add('request', 'done', 'pat', model='qwen3', trace='trace-a', of=asked, duration=.123)
    lone = log.add('model', 'loaded', 'pat', model='other', duration=0)
    foreign = log.add('request', 'failed', 'jordan', model='private-model', trace='trace-a',
                      error='foreign evidence')
    log.keep_asked(asked, json.dumps({'messages': [{'content': 'private captured words'}]}))
    return browser, log, dict(asked=asked, tool=tool, done=done, lone=lone, foreign=foreign)


def exported(browser, query):
    """The ids of a CSV export of the result window for this address."""
    answer = browser.get('/api/v1/log?' + query + '&export=csv')
    assert answer.status_code == 200, answer.text
    return [int(row['id']) for row in csv.DictReader(io.StringIO(answer.text))]


def test_authorized_workspace_filters_search_literal_text_and_exports(recorded):
    browser, log, ids = recorded
    sign_in(browser, 'pat')
    found = browser.get('/api/v1/log?what=failed')
    assert found.status_code == 200 and found.headers['cache-control'] == 'no-store'
    page = found.json()
    assert 'foreign evidence' not in found.text and 'private-model' not in found.text
    assert page['selected']['id'] == ids['tool']
    assert [event['id'] for event in page['timeline']] == [ids['asked'], ids['tool'], ids['done']]  # exact trace context, outside the filters
    assert page['selected']['summary'].startswith('<img src=x')  # recorded text as text; React escapes it
    assert 'private captured words' not in found.text
    assert exported(browser, 'q=100%25_literal') == [ids['tool']]
    assert exported(browser, 'q=private%20captured%20words') == []
    event = browser.get(f"/api/v1/log?selected={ids['tool']}&export=json")
    assert event.status_code == 200 and event.json()['id'] == ids['tool']
    assert 'text' not in event.json() and event.headers['cache-control'] == 'no-store'
    refused = browser.get(f"/api/v1/log?selected={ids['foreign']}&export=json")
    assert refused.status_code == 403 and refused.json()['error']['code'] == 'forbidden'
    bad = browser.get('/api/v1/log?selected=not-a-number')
    assert bad.status_code == 400 and bad.json()['error']['code'] == 'bad_request'
    assert browser.get('/api/v1/log?start=2026-11-13T12:00&end=2026-11-13T10:00').status_code == 400
    sign_in(browser, 'jordan')
    assert 'foreign evidence' in browser.get('/api/v1/log?trace=trace-a').text
    log.add('model', 'failed', 'jordan', model='=1+1', error='formula')
    rows = list(csv.DictReader(io.StringIO(browser.get('/api/v1/log?q=formula&export=csv').text)))
    assert rows[0]['model'] == "'=1+1"


def test_the_log_api_refuses_in_the_suite_shape_and_its_choices_follow_the_callers_scope(recorded):
    browser, _, _ = recorded
    signed_out = browser.get('/api/v1/log')
    assert signed_out.status_code == 401 and signed_out.json()['error']['code'] == 'unauthenticated'
    sign_in(browser, 'pat')
    choices = browser.get('/api/v1/log/choices').json()
    assert 'front' in choices['nodes'] and 'qwen3' in choices['models'] and 'private-model' not in choices['models']
    assert choices['may_choose_user'] is False and ['All fields'] != choices['search_fields'][0][0]
    sign_in(browser, 'jordan')
    choices = browser.get('/api/v1/log/choices').json()
    assert choices['may_choose_user'] is True and {'pat', 'jordan'} <= set(choices['user_groups'])


def test_history_limit_and_search_apply_before_the_result_window(recorded):
    browser, log, ids = recorded
    for i in range(25):
        log.add('model', 'loaded', 'pat', model=f'noise-{i}')
    sign_in(browser, 'pat')
    page = browser.get('/api/v1/log?q=tool_timeout&limit=10').json()
    assert [event['id'] for event in page['events']] == [ids['tool']]
    page = browser.get(f'/api/v1/log?before={ids["tool"]}').json()
    assert page['going_back'] is True and all(event['id'] < ids['tool'] for event in page['events'])


def test_trace_context_failure_is_explicit_and_filters_remain_readable(recorded, monkeypatch):
    from turnstile.reporting import ReportTimeout

    browser, _, ids = recorded
    original = Log.read

    def unavailable(self, *args, **kwargs):
        if kwargs.get('trace') or len(args) > 4 and args[4]:
            raise ReportTimeout
        return original(self, *args, **kwargs)

    monkeypatch.setattr(Log, 'read', unavailable)
    sign_in(browser, 'pat')
    page = browser.get('/api/v1/log?what=failed').json()
    assert page['context_error'] is True
    assert [event['id'] for event in page['timeline']] == [ids['tool']]


def test_table_uses_timestamp_order_across_pages_and_exports(recorded):
    browser, log, _ = recorded
    ids = [log.write((at, 'ordering', 'recorded', 'pat', 'web', 'sample', None, None, '{}', None))
           for at in (400, 100, 300, 300, 200)]
    sign_in(browser, 'pat')
    page = browser.get('/api/v1/log?view=table&kind=ordering&limit=2').json()
    assert page['view'] == 'table' and len(page['timeline']) == 1  # the table asks for no trace context: the selected event alone
    assert [event['id'] for event in page['events']] == [ids[0], ids[3]]
    assert page['older'] == ids[3]
    older = browser.get(f'/api/v1/log?view=table&kind=ordering&limit=2&before={page["older"]}').json()
    assert [event['id'] for event in older['events']] == [ids[2], ids[4]] and older['going_back'] is True
    assert exported(browser, 'view=table&kind=ordering') == [ids[0], ids[3], ids[2], ids[4], ids[1]]
    assert exported(browser, 'kind=ordering&q=1970-01-01&q_field=at') == [ids[0], ids[3], ids[2], ids[4], ids[1]]


def test_search_field_scopes_literal_matches_and_rejects_unknown_fields(recorded):
    from loadcoach.event_filters import DETAIL_FIELDS

    browser, log, ids = recorded
    first = log.add('model', 'loaded', 'pat', model='needle', error='unrelated', duration=0)
    second = log.add('model', 'failed', 'pat', model='other', error='needle')
    sign_in(browser, 'pat')
    for field, expected in [('model', [first]), ('error', [second]), ('duration', [first, ids['lone'], ids['done']])]:
        query = '0' if field == 'duration' else 'needle'
        assert exported(browser, f'q={query}&q_field={field}') == expected
    assert exported(browser, 'q=100%25_literal&q_field=error') == [ids['tool']]
    assert exported(browser, 'q=jordan&q_field=user') == []
    for field in ('text', "error') OR 1=1 --"):
        assert browser.get('/api/v1/log', params={'q_field': field, 'export': 'csv'}).status_code == 400
    assert exported(browser, 'q=private%20captured%20words&q_field=details') == []
    # Every advertised detail field narrows to that JSON key, rather than matching other fields.
    detail = {key: 'field-probe' for key, _ in DETAIL_FIELDS if key != 'details'}
    probe = log.add('model', 'loaded', 'pat', model='other', **detail)
    log.add('model', 'loaded', 'pat', model='field-probe')
    for field, _ in DETAIL_FIELDS:
        assert [row['id'] for row in log.read(user='pat', q='field-probe', q_field=field)] == [probe], field


def test_a_retained_batch_with_no_events_shows_its_saved_state(recorded):
    from weightroom import log_views

    summary = log_views.batch_summary({'id': 'batch_1', 'status': 'in_progress', 'user': 'pat', 'output_file_id': 'file-1',
                                       'request_counts': {'completed': 2, 'failed': 1, 'total': 5}, 'created_at': 1_700_000_000},
                                      'jordan', may_stop=True)
    assert summary['state'] == 'Running' and summary['may_cancel'] and not summary['owner']
    assert summary['output_file'] is None  # files stay their owner's
    assert summary['counts'] == {'completed': 2, 'failed': 1, 'total': 5} and summary['submitted'].startswith('2023-11-14')


def open_log(engine, server, address):
    browser, page = browser_context(engine, server)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto('http://console.test' + address)
    return browser, page, errors


@built
def test_trace_navigation_refresh_and_mobile_preserve_selected_evidence(recorded):
    server, _, ids = recorded
    sign_in(server, 'pat')
    with playwright.sync_playwright() as engine:
        browser, page, errors = open_log(engine, server, '/log?what=failed')
        playwright.expect(page.locator('#detail-id')).to_have_text(f"#{ids['tool']}")
        playwright.expect(page.locator('#timeline-events li')).to_have_count(3)
        page.wait_for_function('location.search.includes("selected=")')  # the server's choice stays chosen
        page.locator(f'[data-event-id="{ids["asked"]}"] [data-log-select]').click()
        playwright.expect(page.locator('#detail-id')).to_have_text(f"#{ids['asked']}")
        playwright.expect(page.locator('#detail-title')).to_be_focused()
        assert parse_qs(urlsplit(page.url).query)['selected'] == [str(ids['asked'])]
        page.locator('#log-raw summary').click()
        page.get_by_role('button', name='Refresh now', exact=True).click()
        playwright.expect(page.locator('#detail-id')).to_have_text(f"#{ids['asked']}")
        assert page.locator('#log-raw').evaluate('(el)=>el.open')
        page.get_by_role('link', name='Reset', exact=True).click()
        page.locator(f'#trace-choices a[href*="selected={ids["lone"]}"]').click()
        playwright.expect(page.locator('#timeline-note')).to_contain_text('No trace ID was recorded')
        playwright.expect(page.locator('#timeline-events li')).to_have_count(1)
        for width in (1440, 1024, 768, 390):
            page.set_viewport_size({'width': width, 'height': 1000})
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), width
            measured = page.evaluate(MEASURE)
            for key in ('invalidControls', 'namelessFields'):
                assert not measured[key], (width, key, measured[key])
        page.set_viewport_size({'width': 1440, 'height': 1000})
        page.locator('[data-log-more]').click()
        page.locator('#log-trace').fill('trace-a')
        page.get_by_role('button', name='Apply filters', exact=True).click()
        playwright.expect(page.locator('#trace-count')).to_have_text('1 trace · 0 untraced events')
        page.locator('#log-q').fill('nothing matches this')
        page.get_by_role('button', name='Apply filters', exact=True).click()
        playwright.expect(page.locator('#trace-choices')).to_contain_text('Nothing on record that fits.')
        playwright.expect(page.locator('#inspector-content')).to_have_count(0)
        assert not errors and not page.evaluate('window.injected === true')
        browser.close()


@built
def test_table_switch_double_click_keyboard_and_field_filters_survive_refresh(recorded):
    server, _, ids = recorded
    sign_in(server, 'pat')
    with playwright.sync_playwright() as engine:
        browser, page, errors = open_log(engine, server, '/log?what=failed')
        playwright.expect(page.locator('#detail-id')).to_have_text(f"#{ids['tool']}")
        page.get_by_role('link', name='Table', exact=True).click()
        playwright.expect(page.locator('#log-table')).to_be_visible()
        playwright.expect(page.locator('#trace-list')).to_have_count(0)
        playwright.expect(page.locator('#inspector')).to_have_count(0)
        page.locator(f'[data-log-table-row][data-event-id="{ids["tool"]}"] td').last.dblclick()
        playwright.expect(page.locator('#detail-id')).to_have_text(f"#{ids['tool']}")
        playwright.expect(page.locator('#detail-title')).to_be_focused()
        playwright.expect(page.locator(f'[data-event-id="{ids["tool"]}"] [data-log-select]')).to_have_attribute('aria-current', 'true')
        page.get_by_role('link', name='Table', exact=True).click()
        row = page.locator('[data-log-table-row]').first
        row.focus()
        page.keyboard.press('Enter')
        playwright.expect(page.locator('#detail-id')).to_have_text(f"#{ids['tool']}")
        page.get_by_role('link', name='Table', exact=True).click()
        page.locator('#log-q-field').select_option('code')
        page.locator('#log-q').fill('tool_timeout')
        page.get_by_role('button', name='Apply filters', exact=True).click()
        playwright.expect(page.locator('#log-table tbody tr')).to_have_count(1)
        playwright.expect(page.locator('#log-q-field')).to_have_value('code')
        page.get_by_role('button', name='Refresh now', exact=True).click()
        playwright.expect(page.locator('#log-table tbody tr')).to_have_count(1)
        assert parse_qs(urlsplit(page.url).query)['q_field'] == ['code']
        page.reload()
        playwright.expect(page.locator('#log-q-field')).to_have_value('code')
        playwright.expect(page.locator('#log-table')).to_be_visible()
        for width in (1440, 1024, 768, 390):
            page.set_viewport_size({'width': width, 'height': 1000})
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), width
            measured = page.evaluate(MEASURE)
            assert not measured['invalidControls'] and not measured['namelessFields'], measured
        page.set_viewport_size({'width': 768, 'height': 1000})
        page.locator('#log-table-scroll').evaluate('(el)=>el.scrollLeft=160')
        page.get_by_role('button', name='Refresh now', exact=True).click()
        page.wait_for_function('document.getElementById("log-table-scroll").scrollLeft >= 150')
        page.locator('#log-q').fill('nothing matches')
        page.get_by_role('button', name='Apply filters', exact=True).click()
        playwright.expect(page.locator('#log-table')).to_contain_text('No events match these filters')
        assert not errors
        browser.close()


@built
def test_record_links_open_request_and_event_detail_pages(recorded):
    server, _, ids = recorded
    sign_in(server, 'pat')
    with playwright.sync_playwright() as engine:
        browser, page, _ = open_log(engine, server, '/log?view=table&kind=request&what=done')
        link = page.locator(f'[data-event-id="{ids["done"]}"] [data-log-record]')
        playwright.expect(link).to_contain_text('Open request')
        request_url = link.get_attribute('href')
        assert request_url.startswith('/requests/')
        link.click()
        playwright.expect(page).to_have_url('http://console.test' + request_url)
        playwright.expect(page.locator('h1')).to_contain_text('Request')
        page.goto('http://console.test/log?view=table&kind=model')
        link = page.locator(f'[data-event-id="{ids["lone"]}"] [data-log-record]')
        playwright.expect(link).to_have_attribute('href', f'/log/{ids["lone"]}')
        link.click()
        playwright.expect(page).to_have_url(f'http://console.test/log/{ids["lone"]}')
        playwright.expect(page.locator('h1')).to_have_text('model loaded')
        page.goto('http://console.test/log?kind=request&what=done')
        playwright.expect(page.locator('#inspector [data-log-record]')).to_have_attribute('href', request_url)
        playwright.expect(page.locator(f'#timeline-events [data-event-id="{ids["done"]}"] [data-log-record]')).to_have_attribute('href', request_url)
        browser.close()


def test_request_record_links_keep_front_and_forwarded_identifiers_distinct():
    from loadcoach.log import public_number
    from weightroom.log_views import event_view

    front = dict(id=7, kind='request', what='asked', machine='front')
    forwarded = dict(front, id=99, machine='compute', source=7)
    ended = dict(front, id=100, what='done', of=public_number(None, 7))
    assert event_view(front, {})['record_url'] == f'/requests/{public_number(None, 7)}'
    assert event_view(forwarded, {})['record_url'] == '/requests/7'
    assert event_view(ended, {})['record_url'] == event_view(front, {})['record_url']
