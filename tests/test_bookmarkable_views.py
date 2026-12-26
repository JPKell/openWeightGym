"""Views worth bookmarking come back from their address: a reload or a new tab opens the same filters, sort and page."""

from urllib.parse import parse_qs, urlsplit

from test_weightroom import desk, sign_in  # noqa: F401
from test_schedule_studio import studio  # noqa: F401
from test_console_browser import browser_context, playwright

expect = playwright.expect


def asked(page):
    """The address's query, one value per name."""
    return {name: values[0] for name, values in parse_qs(urlsplit(page.url).query).items()}


def fresh(page):
    """The same address in a new tab, as a bookmark opens it."""
    other = page.context.new_page()
    other.goto(page.url)
    return other


def test_users_groups_and_cloud_accounts_keep_their_directory_filters(desk):
    server, _, _ = desk
    sign_in(server, 'jordan')
    assert server.post('/api/v1/cloud-apis', json={'do': 'add', 'name': 'qa-browser', 'url': 'https://provider.example/v1', 'ceiling': '25'}).status_code == 200
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        errors = []; page.on('pageerror', lambda error: errors.append(str(error)))
        for path, kind in (('/users/jordan', 'user'), ('/groups/admin', 'group')):
            page.goto('http://console.test' + path)
            page.locator(f'#{kind}-search').fill('jor' if kind == 'user' else 'adm')
            choice = page.locator(f'#{kind}-filter option').nth(1).get_attribute('value')
            page.locator(f'#{kind}-filter').select_option(choice)
            assert asked(page) == {'find': 'jor' if kind == 'user' else 'adm', 'show': choice}
            other = fresh(page)
            expect(other.locator(f'#{kind}-search')).to_have_value('jor' if kind == 'user' else 'adm')
            expect(other.locator(f'#{kind}-filter')).to_have_value(choice)
            other.close()
        page.goto('http://console.test/cloud-apis')
        page.locator('#search').fill('qa-browser')
        page.locator('#status-filter').select_option('key')
        assert asked(page)['find'] == 'qa-browser' and asked(page)['state'] == 'key'
        other = fresh(page)
        expect(other.locator('#search')).to_have_value('qa-browser')
        expect(other.locator('#status-filter')).to_have_value('key')
        assert not errors
        browser.close()


def test_schedules_keep_their_directory_filters(studio):
    server, _, _ = studio
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        page.goto('http://console.test/schedules')
        page.locator('#schedule-search').fill('Alpha')
        page.locator('#schedule-status-filter').select_option('active')
        assert asked(page)['find'] == 'Alpha' and asked(page)['status'] == 'active'
        other = fresh(page)
        expect(other.locator('#schedule-search')).to_have_value('Alpha')
        expect(other.locator('#schedule-count')).to_have_text('1 of 2 schedules')
        other.goto('http://console.test/schedules?status=no-such-status')
        expect(other.locator('#schedule-status-filter')).to_have_value('all')
        expect(other.locator('#schedule-count')).to_have_text('2 of 2 schedules')
        browser.close()
