"""The Alert desk (React; GET /api/v1/alerts) reads stored evidence and keeps its authorized actions."""
import json
from urllib.parse import parse_qs, urlsplit

import pytest

from weightroom.alerts import Alerts
from weightroom.alert_views import workspace, return_url, export_json
from test_weightroom import desk, sign_in  # noqa: F401
from weightroom import web_console


def seed(store, count=3):
    store.observe('desk fixtures', [dict(key=f'desk:{index}', active=True, title=f'GPU event {index}',
                  explanation=f'atlas GPU {index} · 90°C', manual=index == 0) for index in range(count)], now=1000)
    return store.rows(open_only=True)


def test_complete_filters_counts_paging_literal_search_and_export(tmp_path):
    store = Alerts(tmp_path / 'alerts.db')
    rows = seed(store, 31)
    store.acknowledge(rows[1]['id'], 'jordan')
    store.observe('missing source', [dict(key='unknown', active=True, title='Earlier heat', explanation='last reading 89°C')], now=900)
    store.observe('missing source', None, now=1100)
    view = workspace(store, {'source': 'desk fixtures', 'page': '2'})
    assert len(view['rows']) == 6 and view['total'] == 31
    assert view['start'] == 26 and view['end'] == 31
    assert view['summary'] == dict(open=32, unseen=31, review=1, unknown=1)
    exported = json.loads(''.join(export_json(store, view)))
    assert len(exported['episodes']) == 31  # every match, including the other page
    assert all(row['source'] == 'desk fixtures' for row in exported['episodes'])
    assert workspace(store, {'scope': 'review'})['total'] == 1
    assert workspace(store, {'scope': 'unknown'})['total'] == 1
    assert workspace(store, {'scope': 'unseen'})['total'] == 31
    for text in ('%', '_', "' OR 1=1 --"):
        assert workspace(store, {'q': text})['total'] == 0
    assert workspace(store, {'q': 'ATLAS'})['total'] == 31
    store.db.close()


def test_review_closes_only_memory_episode_and_retains_timeline(tmp_path):
    store = Alerts(tmp_path / 'alerts.db')
    seed(store)
    view = workspace(store, {'scope': 'review'})
    identifier = view['selected']['id']
    store.acknowledge(identifier, 'jordan')
    assert workspace(store, {'scope': 'review'})['total'] == 1
    store.review(identifier, 'jordan')
    view = workspace(store, {'scope': 'history', 'selected': identifier})
    assert view['total'] == 1 and view['selected']['state'] == 'reviewed'
    assert 'not proof' in view['selected']['recovery']
    assert [title for title, _ in view['timeline']].count('Incident reviewed') == 1
    store.db.close()


@pytest.mark.parametrize('url', ['https://evil.test/alerts', '//evil.test/alerts', '/alerts/anything', 'https://[', '/other'])
def test_action_return_stays_on_alerts(url):
    assert return_url(url) == '/alerts'


def test_live_filters_export_permissions_and_return_context(desk):
    server, _, _ = desk
    rows = seed(server.app.state.alerts, 31)
    sign_in(server, 'pat')
    assert server.get('/api/v1/alerts').status_code == 403
    assert server.get('/api/v1/alerts?format=json').status_code == 403
    sign_in(server, 'jordan')
    desk_page = server.get('/api/v1/alerts?source=desk+fixtures&page=2').json()
    assert (desk_page['start'], desk_page['end'], desk_page['total'], desk_page['pages']) == (26, 31, 31, 2)
    assert desk_page['selected']['id'] == desk_page['rows'][0]['id']
    assert desk_page['rows'][0]['first_at'].endswith('+00:00') and desk_page['timeline'][0]['title'] == 'First observed'
    assert len(server.get('/api/v1/alerts?source=desk+fixtures&format=json').json()['episodes']) == 31
    refused = server.get('/api/v1/alerts?scope=unsupported')
    assert refused.status_code == 400 and refused.json()['error']['message'] == 'Choose a supported episode scope.'
    destination = '/alerts?scope=all&source=desk+fixtures&q=atlas&page=2&selected=' + rows[0]['id']
    posted = server.post('/alerts/' + rows[0]['id'], data={'do': 'acknowledge', 'return_to': destination}, follow_redirects=False)
    query = parse_qs(urlsplit(posted.headers['location']).query)
    assert query['source'] == ['desk fixtures'] and query['page'] == ['2'] and query['q'] == ['atlas']
    assert query['selected'] == [rows[0]['id']] and query['said'][0].startswith('Acknowledgement recorded.')
    chosen = server.get('/api/v1/alerts', params={'scope': 'all', 'selected': rows[0]['id']}).json()['selected']
    assert chosen['acknowledged_by'] == 'jordan'


@pytest.mark.skipif(not (web_console.WEB_DIR / 'index.html').exists(), reason='the React console is not built (make web)')
@pytest.mark.parametrize('width', [1440, 390])
def test_live_selection_acknowledgement_review_and_themes(desk, tmp_path, width):
    from test_console_browser import browser_context, playwright
    server, _, _ = desk
    rows = seed(server.app.state.alerts, 8)
    manual = next(row for row in rows if row['manual'])
    sign_in(server, 'jordan')
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.set_viewport_size({'width': width, 'height': 1000})
        page.goto('http://console.test/alerts?source=desk+fixtures')
        page.locator(f'[data-open="{manual["id"]}"]').focus()
        page.keyboard.press('Enter')
        playwright.expect(page.locator('#inspector [data-title]')).to_have_text(manual['title'])
        assert parse_qs(urlsplit(page.url).query)['selected'] == [manual['id']]
        playwright.expect(page.locator('#inspector time').first).to_have_attribute('datetime', '1970-01-01T00:16:40+00:00')
        page.locator('#inspector [value="acknowledge"]').click()
        playwright.expect(page.locator('#inspector')).to_contain_text('Acknowledged by jordan')
        assert next(row for row in server.app.state.alerts.rows(open_only=True) if row['id'] == manual['id'])['acknowledged_at']
        page.locator('#inspector [value="review"]').click()
        playwright.expect(page.get_by_text('Incident reviewed and retained in Closed history', exact=False)).to_be_visible()
        page.locator('#scope').select_option('history')
        page.get_by_role('button', name='Filter', exact=True).click()
        playwright.expect(page.locator('#inspector [data-state]')).to_have_text('reviewed')
        playwright.expect(page.locator('#inspector')).to_contain_text('not proof of memory recovery')
        playwright.expect(page.locator('#inspector [value="review"]')).to_have_count(0)
        for theme in ('light', 'dark'):
            page.emulate_media(color_scheme=theme)
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        page.screenshot(path=str(tmp_path / f'alert-desk-{width}.png'), full_page=True)
        server.app.state.alerts.observe('desk fixtures', None, now=1100)
        page.goto('http://console.test/alerts?source=desk+fixtures&scope=unknown')
        playwright.expect(page.locator('#inspector [data-unknown]')).to_be_visible()
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        page.goto('http://console.test/alerts?source=desk+fixtures&q=missing-fixture')
        playwright.expect(page.locator('#inspector')).to_contain_text('No episode selected')
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        assert not errors
        browser.close()
