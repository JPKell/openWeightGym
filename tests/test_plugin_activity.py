"""Live Plugin logs: complete-set filtering, ownership and compact Activity desk interactions."""

import csv
import io
import time

import pytest

from test_weightroom import desk, sign_in  # noqa: F401
from weightroom import web_console


@pytest.fixture
def activity_desk(desk):
    server, _, users = desk
    registry = server.app.state.plugins
    users.change('pat', own={'add': ['front-plugins']})
    now = time.time()
    for name, count in (('pat', 32), ('jordan', 4)):
        principal = {'name': name, 'identity': users.identity(name)}
        for index in range(count):
            registry.record(principal, 'hermes:research' if index % 2 else 'hermes:jeeves', 'hermes',
                            'research' if index % 2 else 'jeeves', 'default',
                            ('completed', 'failed', 'interrupted')[index % 3],
                            f'{name}-session-{index // 4}', f'{name}-request-{index:02d}')
            with registry.db:
                registry.db.execute('UPDATE uses SET at = ? WHERE id = (SELECT MAX(id) FROM uses)',
                                    (now - (10 * 86400 if index == 31 else index * 3600),))
    sign_in(server, 'pat')
    return server, users, registry


API = '/api/v1/plugins/activity'


def record_ids(response):
    return [record['id'] for record in response.json()['records']]


def selected_record(response):
    return response.json()['selected']


def test_authorized_filters_counts_sort_and_pages_cover_all_retained_rows(activity_desk):
    server, _, _ = activity_desk
    response = server.get(API + '?limit=10')
    assert response.status_code == 200 and len(record_ids(response)) == 10
    assert response.json()['paging']['total'] == 32
    assert 'jordan-request' not in response.text and 'jordan' not in response.json()['choices']['user']
    following = server.get(API + '?limit=10&page=2')
    assert set(record_ids(response)).isdisjoint(record_ids(following))
    filtered = server.get(API + '?limit=10&outcome=failed')
    assert len(record_ids(filtered)) == 10 and filtered.json()['paging']['total'] == 11
    assert selected_record(filtered)['outcome'] == 'failed'
    last = server.get(API + '?limit=10&outcome=failed&page=999999')
    assert len(record_ids(last)) == 1 and (last.json()['paging']['page'], last.json()['paging']['pages']) == (2, 2)
    recent = server.get(API + '?period=24')
    assert recent.json()['paging']['total'] == 24
    week = server.get(API + '?period=168')
    assert week.json()['paging']['total'] == 31
    session = server.get(API + '?session=pat-session-7')
    assert session.json()['paging']['total'] == 4
    ascending = server.get(API + '?limit=10&sort=at&direction=asc')
    assert selected_record(ascending)['request'] == 'pat-request-31'
    searched = server.get(API + '?q=pat-request-27')
    assert record_ids(searched) == [28]
    assert not record_ids(server.get(API + '?q=%'))
    assert not record_ids(server.get(API + '?q=%27%20OR%201=1--'))
    assert server.get(API + '?sort=at%3BDROP+TABLE+uses&direction=oops').status_code == 200


def test_exports_selection_and_choices_keep_the_same_owner_boundary(activity_desk):
    server, users, registry = activity_desk
    export = server.get(API + '?limit=10&page=2&instance=jeeves&export=csv')
    rows = list(csv.DictReader(io.StringIO(export.text)))
    assert len(rows) == 16
    assert all(row['user'] == 'pat' and row['instance'] == 'jeeves' for row in rows)
    assert export.headers['cache-control'] == 'no-store'
    assert 'owner' not in rows[0]
    assert server.get(API + '?export=json&record=33').status_code == 404
    assert 'jordan-request' not in server.get(API + '?record=33').text
    assert server.get(API + '?export=json&record=99999999999999999999999999').status_code == 404
    record = server.get(API + '?export=json&record=28')
    assert record.status_code == 200 and record.json()['request'] == 'pat-request-27'
    assert 'owner' not in record.json()
    assert server.get(API + '?outcome=failed&record=28&export=json').status_code == 404
    registry.record({'name': 'pat', 'identity': users.identity('pat')}, '=MODEL()', 'hermes', 'jeeves',
                    '@profile', 'completed', None, 'quoted,"request\nline')
    escaped = list(csv.DictReader(io.StringIO(server.get(API + '?export=csv').text)))[0]
    assert escaped['model'] == "'=MODEL()" and escaped['profile'] == "'@profile"
    assert escaped['request'] == 'quoted,"request\nline' and escaped['session'] == ''
    sign_in(server, 'jordan')
    assert len(list(csv.DictReader(io.StringIO(server.get(API + '?export=csv').text)))) == 37
    users.change('pat', own={'add': []})
    sign_in(server, 'pat')
    for query in ('', '?record=1', '?export=csv', '?record=1&export=json'):
        assert server.get(API + query).status_code == 403
    assert server.get('/plugins/activity').status_code == 403


def test_empty_and_unmatched_records_remain_usable(desk):
    server, _, users = desk
    sign_in(server, 'jordan')
    assert server.get('/plugins/activity').status_code in (200, 503)  # the React console (503 until it is built)
    empty = server.get(API).json()
    assert empty['records'] == [] and empty['selected'] is None and empty['retained'] == 0 and empty['summary']['total'] == 0
    server.app.state.plugins.record({'name': 'jordan', 'identity': users.identity('jordan')},
                                    'hermes:local', 'hermes', 'local', 'default', 'interrupted')
    unmatched = server.get(API + '?q=unknown').json()
    assert unmatched['records'] == [] and unmatched['retained'] == 1
    no_ids = server.get(API).json()['selected']
    assert no_ids['request'] is None and no_ids['session'] is None


def test_lifecycle_outcomes_are_filterable_without_inventing_request_totals(activity_desk):
    server, users, registry = activity_desk
    for value in ('started', 'refused', 'unavailable'):
        registry.record({'name': 'pat', 'identity': users.identity('pat')},
                        'hermes:local', 'hermes', 'local', 'default', value, None, 'same-request')
        response = server.get(API, params={'outcome': value})
        assert response.status_code == 200 and len(record_ids(response)) == 1
        assert selected_record(response)['outcome'] == value
    summary = registry.activity_summary({'name': 'pat', 'identity': users.identity('pat')})
    assert summary == {'total':35, 'completed':11, 'failed':11, 'interrupted':10}


@pytest.mark.skipif(not (web_console.WEB_DIR / 'index.html').exists(), reason='the React console is not built (make web)')
@pytest.mark.parametrize('width', [1440, 1024, 390])
def test_live_desk_filters_selection_mobile_and_history(activity_desk, tmp_path, width):
    from test_console_browser import browser_context, playwright
    server, _, _ = activity_desk
    expect = playwright.expect
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        page.set_viewport_size({'width': width, 'height': 1000})
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto('http://console.test/plugins/activity?limit=10')
        expect(page.locator('#total-count')).to_contain_text('32')
        expect(page.locator('#plugin-log-rows tr')).to_have_count(10)
        page.locator('#plugin-outcome').select_option('failed')
        expect(page.locator('#total-count')).to_contain_text('11')
        expect(page.locator('#failed-count')).to_contain_text('11')
        expect(page.locator('#completed-count')).to_contain_text('0')
        expect(page.locator('nav[aria-label="Results pages"]')).to_contain_text('Page 1 of 2')
        assert 'outcome=failed' in page.url
        page.get_by_role('link', name='Next', exact=True).click()
        expect(page.locator('#plugin-log-rows tr')).to_have_count(1)
        page.locator('#plugin-log-rows [data-open]').click()
        expect(page.locator('[data-fact="request"]')).to_have_text('pat-request-31')
        if width < 1200:
            expect(page.locator('#plugin-detail-dialog')).to_be_visible()
            page.keyboard.press('Escape')
            expect(page.locator('#plugin-detail-dialog')).not_to_be_visible()
        else:
            expect(page.locator('#plugin-detail')).to_be_visible()
        page.get_by_role('link', name='Clear', exact=True).click()
        expect(page.locator('#total-count')).to_contain_text('32')
        page.locator('#plugin-search').fill('pat-request-27')
        expect(page.locator('#total-count')).to_contain_text('1')
        page.wait_for_url('**q=pat-request-27**')
        page.locator('#plugin-log-rows [data-open]').click()
        expect(page.locator('[data-fact="request"]')).to_have_text('pat-request-27')
        if width < 1200:
            page.keyboard.press('Escape')
        page.get_by_role('link', name='Clear', exact=True).click()
        expect(page.locator('#total-count')).to_contain_text('32')
        page.get_by_role('link', name='Sort by When', exact=True).click()
        expect(page.locator('#plugin-log-rows [data-open]').first).to_have_attribute('aria-label', 'Inspect record 32, failed, pat')
        page.reload()  # the view lives in the address
        expect(page.locator('#plugin-log-rows [data-open]').first).to_have_attribute('aria-label', 'Inspect record 32, failed, pat')
        page.locator('#plugin-limit').select_option('10')
        expect(page.locator('#plugin-log-rows tr')).to_have_count(10)
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        assert page.evaluate('''() => {
            const ids = [...document.querySelectorAll('[id]')].map(el=>el.id);
            return ids.length===new Set(ids).size;
        }''')
        page.screenshot(path=str(tmp_path / f'plugin-activity-{width}.png'), full_page=True)
        assert not errors
        browser.close()
