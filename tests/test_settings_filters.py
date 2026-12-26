"""General settings filters and saves (the React page), and the Jinja settings rows other pages still use.

The browser checks need the built page (`web/dist`, made by `make web` or `npx vite build`) and are skipped without it."""
import pytest
from test_console_browser import browser_context, playwright
from test_weightroom import desk, sign_in
from weightroom import web_console

built = pytest.mark.skipif(not (web_console.WEB_DIR / 'index.html').exists(), reason='the React console is not built (make web)')


@built
@pytest.mark.parametrize('width', [1440, 390])
def test_search_changed_only_empty_state_and_saved_filter_survive_navigation(desk, width):
    server, _, _ = desk
    sign_in(server, 'jordan')
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        errors = []
        page.on('console', lambda message: errors.append(message.text) if message.type == 'error' else None)
        page.set_viewport_size({'width':width, 'height':1000})
        page.goto('http://console.test/settings')
        search = page.get_by_label('Find a setting', exact=True)
        search.fill('mock input')
        rate = page.locator('[name="value-mock_input_rate"]')
        playwright.expect(rate).to_be_visible()  # its section opens while a filter is on
        playwright.expect(page.locator('[name="value-timezone"]')).to_be_hidden()
        playwright.expect(page.get_by_text('1 setting shown', exact=True)).to_be_visible()
        page.get_by_label('Changed only', exact=True).click()
        playwright.expect(page.locator('[data-settings-no-match]')).to_be_visible()
        assert 'q=mock+input' in page.url and 'changed=1' in page.url
        page.get_by_role('button', name='Clear filters', exact=True).click()
        assert page.url == 'http://console.test/settings'
        page.locator('#settings-section-display-and-costs > summary').click()
        rate.fill('3.5')
        search.fill('mock input')
        page.get_by_label('Changed only', exact=True).click()
        playwright.expect(rate).to_be_visible()  # Unsent fields count as changed.
        playwright.expect(page.get_by_text('Not saved', exact=True)).to_be_visible()
        page.get_by_role('button', name='Save display and costs', exact=True).click()
        section = page.locator('#settings-section-display-and-costs')
        playwright.expect(section.get_by_role('status')).to_have_text('Saved.')
        playwright.expect(search).to_have_value('mock input')
        playwright.expect(rate).to_have_value('3.5')
        playwright.expect(rate).to_be_visible()  # now a saved change
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        page.reload()
        playwright.expect(search).to_have_value('mock input')
        playwright.expect(page.get_by_label('Changed only', exact=True)).to_have_attribute('aria-checked', 'true')
        playwright.expect(rate).to_have_value('3.5')
        playwright.expect(page.get_by_text('Changed here by jordan', exact=False)).to_be_visible()
        assert page.locator('[aria-label="Settings sections"] a').count() >= 2
        page.get_by_role('button', name='Revert to file', exact=True).click()
        playwright.expect(page.locator('[data-settings-no-match]')).to_be_visible()  # nothing changed is left
        page.get_by_role('button', name='Clear filters', exact=True).click()
        playwright.expect(rate).to_have_value('2.0')
        assert not errors, errors
        browser.close()


@built
def test_a_value_out_of_bounds_is_pointed_out_before_anything_is_sent(desk):
    server, _, _ = desk
    sign_in(server, 'jordan')
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        sent = []
        page.on('request', lambda request: sent.append(request.url) if request.method == 'POST' else None)
        page.goto('http://console.test/settings?q=mock+output')
        output = page.locator('[name="value-mock_output_rate"]')
        output.fill('-1')
        page.get_by_label('Find a setting', exact=True).fill('mock input')
        playwright.expect(output).to_be_hidden()
        page.get_by_role('button', name='Save display and costs', exact=True).click()
        playwright.expect(output).to_be_visible()  # the filters are cleared to show it
        playwright.expect(output).to_be_focused()
        assert page.evaluate("document.querySelector('[name=value-mock_output_rate]').validity.rangeUnderflow")
        assert not sent and page.url == 'http://console.test/settings'
        browser.close()


def test_audio_defaults_save_and_reset_through_the_settings_api(desk):
    server, _, _ = desk
    sign_in(server, 'jordan')
    assert server.get('/system/audio').status_code == 200  # the React page
    saved = server.post('/api/v1/settings/weightroom', json={'values': {'audio_lyrics_model': '"small"'}})
    assert saved.status_code == 200, saved.text
    row = next(row for row in server.get('/api/v1/system/audio').json()['section']['programs'][0]['settings']
               if row['name'] == 'audio_lyrics_model')
    assert row['id'] == 'setting-weightroom-audio_lyrics_model' and row['value'] == '"small"' and row['changed']
    reset = server.post('/api/v1/settings/weightroom', json={'reset': 'audio_lyrics_model'})
    assert reset.status_code == 200, reset.text
    row = next(row for row in server.get('/api/v1/system/audio').json()['section']['programs'][0]['settings']
               if row['name'] == 'audio_lyrics_model')
    assert row['value'] == '"chat"'
