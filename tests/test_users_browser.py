"""Settings › Users in a browser (the React console): the account directory, drafts that follow each account, and one save."""

import pytest

from test_console_browser import browser_context, playwright
from test_weightroom import desk, sign_in  # noqa: F401

expect = playwright.expect

LABELLED = '''() => [...document.querySelectorAll('input,select,textarea')]
    .filter(el => el.type !== 'hidden' && el.getAttribute('aria-hidden') !== 'true' && el.getBoundingClientRect().width)
    .every(el => el.labels?.length || el.getAttribute('aria-label'))'''
UNIQUE = '''() => { const ids = [...document.querySelectorAll('[id]')].map(el => el.id); return ids.length === new Set(ids).size; }'''


@pytest.fixture
def console(desk):  # noqa: F811
    browser, _, users = desk
    sign_in(browser, 'jordan')
    with playwright.sync_playwright() as engine:
        chromium, page = browser_context(engine, browser)
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        yield page, users
        assert not errors
        chromium.close()


def choose(page, name):
    page.locator(f'[data-user-choice="{name}"]').click()
    expect(page.locator('#selected-user')).to_have_text(name)


def test_directory_fits_every_width_and_filters_accounts(console):
    page, users = console
    page.goto('http://console.test/users/cleo')
    expect(page.locator('#selected-user')).to_have_text('cleo')
    for width in (1440, 1024, 768, 390):
        page.set_viewport_size({'width': width, 'height': 1000})
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), width
        assert page.evaluate(LABELLED), width
        assert page.evaluate(UNIQUE)
    page.set_viewport_size({'width': 1440, 'height': 1000})
    expect(page.locator('#account-sign-in-id')).to_have_text(users.identity('cleo'))
    # The test page is not served over HTTPS, so it has no navigator.clipboard and copies the older way.
    page.evaluate("document.execCommand = () => { window.copied = [...document.querySelectorAll('body > textarea')].pop()?.value; return true; }")
    page.get_by_role('button', name='Copy sign-in ID').click()
    assert page.evaluate('window.copied') == users.identity('cleo')
    page.locator('#user-search').fill('car')
    expect(page.locator('[data-user-choice]')).to_have_count(1)
    page.locator('#user-search').fill('nobody-at-all')
    expect(page.get_by_text('No matching accounts. Clear the search or choose All accounts.')).to_be_visible()
    page.locator('#user-search').fill('')
    page.locator('#user-filter').select_option('program')
    expect(page.locator('[data-user-choice]')).to_have_count(1)
    expect(page.locator('[data-user-choice="panel"]')).to_be_visible()
    choose(page, 'panel')  # the filter outlives the choice, and both stay in the address
    expect(page.locator('#user-filter')).to_have_value('program')
    expect(page.locator('[data-user-choice]')).to_have_count(1)
    assert page.url.endswith('/users/panel?show=program')
    page.go_back()
    expect(page.locator('#selected-user')).to_have_text('cleo')
    # The 30 days come with the account.
    expect(page.locator('#account-trend svg')).to_be_visible()


def test_drafts_follow_accounts_and_one_save_keeps_them(console):
    page, users = console
    page.goto('http://console.test/users/cleo')
    page.locator('#max_requests').fill('2')
    page.locator('#can-lock').check()
    status = page.locator('[data-draft-status]')
    expect(status).to_contain_text('Unsaved changes: 2 fields')
    expect(page.locator('[data-user-choice="cleo"] [aria-label="Unsaved changes"]')).to_be_visible()
    choose(page, 'pat')
    expect(page.locator('#max_requests')).to_have_value('')
    expect(status).to_contain_text('1 other account with unsaved changes')
    choose(page, 'cleo')
    expect(page.locator('#max_requests')).to_have_value('2')
    expect(page.locator('#can-lock')).to_be_checked()
    page.get_by_role('button', name='Save cleo').click()
    expect(page.get_by_text('Saved.', exact=True)).to_be_visible()
    expect(status).to_have_text('No unsaved changes')
    expect(page.locator('[data-user-choice="cleo"] [aria-label="Unsaved changes"]')).to_have_count(0)
    assert users.own('cleo') == {'add': ['lock'], 'max_requests': 2}
    # What differs from the group is marked, and can be shown alone.
    page.locator('#changed-only').check()
    expect(page.locator('[data-ability]')).to_have_count(1)
    expect(page.locator('[data-ability-diff="given"]')).to_have_count(1)
    # Discarding puts back what was saved, and leaves the keyboard on Save.
    page.locator('#max_requests').fill('5')
    page.get_by_role('button', name='Discard').click()
    expect(page.locator('#max_requests')).to_have_value('2')
    expect(status).to_have_text('No unsaved changes')
    expect(page.get_by_role('button', name='Save cleo')).to_be_focused()


def test_adding_an_account_opens_in_place_and_shows_its_secret_once(console):
    page, users = console
    page.goto('http://console.test/users')
    add = page.get_by_role('button', name='+ Add account')
    expect(add).to_be_visible()
    expect(page.locator('#add-account')).to_have_count(0)
    add.click()
    expect(page.locator('#add-name')).to_be_focused()
    page.keyboard.press('Escape')
    expect(page.locator('#add-account')).to_have_count(0)
    expect(add).to_be_focused()
    add.click()
    page.locator('#add-account').get_by_role('radio', name='A program', exact=False).check()
    expect(page.locator('#add-key')).to_be_checked()
    expect(page.locator('#add-password')).not_to_be_checked()
    page.locator('#add-name').fill('grafana')
    page.locator('#add-group').select_option('plain')
    page.locator('#add-account').get_by_role('button', name='Add account').click()
    expect(page.locator('#selected-user')).to_have_text('grafana')
    expect(page.locator('[data-shown-once]')).to_have_count(1)
    expect(page.get_by_text('API key.', exact=False).first).to_be_visible()
    expect(page.locator('[data-shown-once]')).to_be_focused()
    assert users.listing('grafana')[0]['keys'] and not users.listing('grafana')[0]['password']
