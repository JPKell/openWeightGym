"""The React Docs library: search as you type, article reading, the code reference, Ask and Gaps, on every screen."""

import json
import re

import pytest

from test_console_browser import browser_context
from test_weightroom import desk, sign_in  # noqa: F401
from test_docs_help import help_desk, docs_gateway  # noqa: F401

playwright = pytest.importorskip('playwright.sync_api')
expect = playwright.expect


def test_docs_search_navigation_history_contents_and_source_browser(desk, tmp_path):
    server, _, _ = desk
    sign_in(server, 'jordan')
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        errors = []
        page.on('pageerror', lambda problem: errors.append(str(problem)))
        page.goto('http://console.test/docs')
        expect(page.get_by_role('heading', name='A clear path to what you need.', exact=True)).to_be_visible()
        expect(page.get_by_role('navigation', name='Documentation mode').get_by_role('link', name='Search', exact=True)).to_have_attribute('aria-current', 'page')
        page.locator('#docs-query').fill('recipients.txt')
        expect(page.locator('#docs-results-list a[href="/docs/data/backups"]')).to_be_visible(timeout=15000)
        expect(page.locator('.result-excerpt mark').first).to_have_text('recipients.txt')
        expect(page).to_have_url(re.compile(r'/docs\?q=recipients.txt'))
        expect(page.locator('.docs-hero')).to_have_count(0)
        page.locator('#docs-scope').select_option('web-app')
        expect(page.locator('#docs-search-empty')).to_be_visible(timeout=15000)  # a search under full-suite load, as above
        page.locator('#docs-search-empty [data-docs-clear]').click()
        expect(page.locator('.docs-hero')).to_be_visible()
        expect(page).to_have_url('http://console.test/docs')
        page.locator('#docs-query').fill('shift+enter')
        page.locator('#docs-results-list a[href="/docs/web-app/chat"]').click()
        expect(page.locator('#docs-article .page-title')).to_have_text('Chat')
        page.get_by_role('navigation', name='Article contents').get_by_role('link', name='Options and keys').click()
        expect(page).to_have_url(re.compile('#chat-options$'))
        page.go_back()
        expect(page).not_to_have_url(re.compile('#chat-options$'))
        page.go_back()
        expect(page.locator('#docs-results-list a[href="/docs/web-app/chat"]')).to_be_visible()
        page.goto('http://console.test/docs/web-app/chat#chat-options')
        expect(page.locator('#chat-options')).to_be_in_viewport()
        copy = page.locator('#docs-article [data-copy-target]').first
        if copy.count():
            copy.click()
            expect(copy).to_have_text('Copied')
        page.goto('http://console.test/docs#system-map')
        expect(page).to_have_url('http://console.test/docs/system#system-map')
        page.goto('http://console.test/docs/modules/loadcoach#source')
        expect(page).to_have_url('http://console.test/docs/code/loadcoach#source')
        page.goto('http://console.test/docs/modules/loadcoach')
        expect(page.locator('#docs-article .page-title')).to_be_visible()
        expect(page.locator('#docs-article nav[aria-label="Source modules"]')).to_have_count(0)
        page.locator('.docs-code-reference a').click()
        expect(page).to_have_url('http://console.test/docs/code/loadcoach')
        modules = page.get_by_role('navigation', name='Source modules')
        expect(modules.locator('details[open]')).to_have_count(1)
        modules.locator('a[href^="?module=loadcoach/users.py"]').click()
        expect(modules.locator('a.active')).to_have_attribute('aria-current', 'page')
        definition = page.locator('.docs-definition').filter(has=page.get_by_text('async def sign_in', exact=True))
        definition.locator('summary').click()
        expect(definition).to_contain_text('Raises SignInRefused')
        page.screenshot(path=str(tmp_path / 'docs-code-desktop.png'), full_page=True)
        assert not errors
        browser.close()


@pytest.mark.parametrize('width', [1440, 1024, 390, 320])
@pytest.mark.parametrize('theme', ['light', 'dark'])
def test_docs_library_reading_on_every_screen(desk, tmp_path, width, theme):
    server, _, _ = desk
    sign_in(server, 'jordan')
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        page.set_viewport_size({'width': width, 'height': 1000})
        page.emulate_media(color_scheme=theme)
        errors = []
        page.on('pageerror', lambda problem: errors.append(str(problem)))
        for address in ('/docs', '/docs/system', '/docs/api/openai', '/docs/operations/installation', '/docs/web-app/chat', '/docs/web-app/image-extraction', '/docs/data/backups', '/docs/code/loadcoach'):
            response = page.goto('http://console.test' + address)
            assert response.status == 200
            expect(page.locator('main h1:visible')).to_have_count(1)
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), (address, width, theme)
            ids = page.locator('[id]').evaluate_all('(nodes) => nodes.map(node => node.id)')
            assert len(ids) == len(set(ids)), address
        expect(page.get_by_role('navigation', name='Related topics').get_by_role('link', name='Overview')).to_be_visible()
        page.goto('http://console.test/docs')
        expect(page.locator('.library-category').first).to_be_visible()
        page.screenshot(path=str(tmp_path / f'docs-library-{width}-{theme}.png'), full_page=True)
        page.locator('#docs-query').fill('not-a-real-document-needle')
        expect(page.locator('#docs-search-empty')).to_be_visible(timeout=15000)  # a search under full-suite load, as above
        page.keyboard.press('Escape')
        expect(page.locator('#docs-query')).to_have_value('')
        expect(page.locator('.docs-hero')).to_be_visible()
        page.locator('main').click(position={'x': 5, 'y': 5})
        page.keyboard.press('/')
        expect(page.locator('#docs-query')).to_be_focused()
        assert not errors
        browser.close()


def test_docs_for_an_account_without_administration(desk):
    server, _, _ = desk
    sign_in(server, 'pat')
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        page.goto('http://console.test/docs')
        expect(page.locator('.library-category')).to_have_count(2)
        expect(page.get_by_role('link', name='Run your installation')).to_have_count(0)
        modes = page.get_by_role('navigation', name='Documentation mode')
        expect(modes.get_by_role('link', name='Ask', exact=True)).to_have_count(0)
        expect(page.get_by_text('Ask needs tool access. Search is available to this account.')).to_be_visible()
        expect(modes.get_by_role('link', name='Gaps', exact=True)).to_have_count(0)
        page.locator('#docs-query').fill('Shift+Enter')
        page.locator('#docs-results-list a[href="/docs/web-app/chat"]').click()
        expect(page.locator('#docs-article')).to_contain_text('Shift+Enter adds a line')
        expect(page.locator('a[href="/docs/code"]')).to_have_count(0)
        expect(page.get_by_role('link', name='Explore the Web app guides →')).to_be_visible()
        browser.close()


def test_docs_live_search_recovers_from_an_unavailable_response(desk):
    server, _, _ = desk
    sign_in(server, 'pat')
    offline = {'value': True}
    def capture(route, path):
        if offline['value'] and path.startswith('/api/v1/docs?') and 'q=' in path:
            route.fulfill(status=503, content_type='application/json', body=json.dumps({'error': {'code': 'dependency_unavailable', 'message': 'Unavailable'}}))
            return True
        return False
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server, capture=capture)
        page.goto('http://console.test/docs')
        page.locator('#docs-query').fill('Shift+Enter')
        expect(page.locator('#docs-result-count')).to_contain_text('Press Search to retry', timeout=15000)
        expect(page.locator('#docs-search')).not_to_have_attribute('aria-busy', 'true')
        offline['value'] = False
        page.locator('#docs-search button[type=submit]').click()
        expect(page.locator('#docs-results-list a[href="/docs/web-app/chat"]')).to_be_visible()
        page.keyboard.press('Escape')
        expect(page.locator('.docs-hero')).to_be_visible()
        browser.close()


@pytest.mark.parametrize('width', [1440, 390])
@pytest.mark.parametrize('theme', ['light', 'dark'])
def test_ask_citations_tab_draft_history_gaps_and_failures(help_desk, width, theme):
    server, _, _, rig, gaps = help_desk
    sign_in(server, 'jordan')
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        page.set_viewport_size({'width': width, 'height': 1000})
        page.emulate_media(color_scheme=theme)
        errors = []
        page.on('pageerror', lambda problem: errors.append(str(problem)))
        page.goto('http://console.test/docs/ask')
        expect(page.get_by_role('heading', name='Ask Documentation', exact=True)).to_be_visible()
        expect(page.get_by_role('navigation', name='Documentation mode').get_by_role('link', name='Gaps', exact=True)).to_be_visible()
        page.locator('#docs-question').fill('Shift+Enter')
        page.wait_for_timeout(100)
        page.reload()
        expect(page.locator('#docs-question')).to_have_value('Shift+Enter')
        page.locator('#docs-ask-form button[type=submit]').click()
        expect(page.locator('#docs-answer')).to_contain_text('Sources', timeout=15000)  # a model loop under full-suite load
        expect(page.locator('#docs-answer a[href^="/docs/"][href*="#"]')).to_have_count(2)
        expect(page.locator('#docs-question')).to_have_value('')
        page.reload()
        expect(page.locator('#docs-help-history')).to_contain_text('Shift+Enter')
        page.locator('[data-docs-new]').click()
        expect(page.locator('#docs-help-history')).to_be_empty()
        rig.mode = 'escape'
        page.locator('#docs-question').fill('chat')
        page.locator('#docs-ask-form button[type=submit]').click()
        expect(page.locator('#docs-answer')).to_contain_text('<script>')
        assert page.evaluate('window.docsPwned') is None
        assert page.locator('#docs-answer script, #docs-answer a[href^="javascript:"]').count() == 0
        rig.mode = 'offline'
        page.locator('#docs-question').fill('chat')
        page.locator('#docs-ask-form button[type=submit]').click()
        expect(page.locator('#docs-answer')).to_contain_text('ToolLocker is not answering')
        expect(page.locator('#docs-question')).to_have_value('chat')  # a failed question stays to try again
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        gaps.record('<img src=x onerror=alert(1)> How do lunar jobs work?')
        page.goto('http://console.test/docs/gaps')
        expect(page.locator('#docs-gaps')).to_contain_text('How do lunar jobs work?')
        assert page.locator('#docs-gaps img').count() == 0
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        page.locator('#docs-gaps button', has_text='Dismiss').click()
        expect(page.locator('#docs-gaps')).to_contain_text('No unanswered documentation questions')
        assert not errors, errors
        browser.close()


def test_ask_without_the_help_role_says_how_to_set_it_up(help_desk):
    server, _, _, rig, _ = help_desk
    rig.configured = False
    sign_in(server, 'pat')
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        page.goto('http://console.test/docs/ask')
        expect(page.get_by_text('The docs-help role is not configured')).to_be_visible()
        expect(page.locator('main')).to_contain_text('Ask an administrator to configure the docs-help role in Roles.')
        expect(page.get_by_role('navigation', name='Documentation mode').get_by_role('link', name='Gaps', exact=True)).to_have_count(0)
        browser.close()
