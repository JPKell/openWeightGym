"""The React Models page draws at once; its list and Add model's files arrive after, and a failed list can be retried."""

from test_console_browser import browser_context, playwright
from test_deferred_pages import deferred_console  # noqa: F401


def test_models_appear_after_navigation_and_retry_a_failed_list(deferred_console):
    server, _, state, _, _ = deferred_console
    pending, hold = [], {'on': True}

    def answer(route):
        """Deliver the real answer, or its refusal, through the intercepted browser request."""
        response = server.get('/api/v1/models')
        route.fulfill(status=response.status_code, content_type='application/json', body=response.content)

    def capture(route, path):
        """Hold the model list while the page around it remains usable; once released, answer at once."""
        if path.split('?')[0] != '/api/v1/models':
            return False
        if hold['on']:
            pending.append(route)
        else:
            answer(route)
        return True

    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server, capture=capture)
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto('http://console.test/models', wait_until='load')
        playwright.expect(page.get_by_role('heading', name='Models', exact=True)).to_be_visible()
        playwright.expect(page.get_by_label('Find a model')).to_be_editable()
        assert page.locator('#models-table').count() == 0
        state['fail_models'] = True
        hold['on'] = False
        while pending:
            answer(pending.pop())
        playwright.expect(page.get_by_text('The models could not be read. Try again.')).to_be_visible(timeout=20000)  # after the page's own retries
        state['fail_models'] = False
        page.get_by_role('button', name='Retry loading', exact=True).click()
        playwright.expect(page.locator('#models-table')).to_be_visible()
        page.set_viewport_size({'width': 390, 'height': 844})
        page.wait_for_function('document.documentElement.scrollWidth <= innerWidth')
        assert not errors
        browser.close()


def test_model_files_load_after_the_model_list_into_add_model(deferred_console):
    server, calls, _, _, _ = deferred_console
    pending = {}

    def capture(route, path):
        """Keep the expensive file chooser pending while the model list is visible."""
        if path.split('?')[0] == '/api/v1/models/editor':
            pending['editor'] = route
            return True
        return False

    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server, capture=capture)
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto('http://console.test/models', wait_until='load')
        playwright.expect(page.locator('#models-table')).to_be_visible()
        assert '/turnstile/models/files' not in calls
        playwright.expect(page.locator('#model-editor')).to_contain_text('Loading node engines and model files')
        node = page.locator('#add-model [data-model-node]')
        playwright.expect(node).to_be_checked()  # the only node is chosen
        node.uncheck()
        page.wait_for_timeout(100)
        response = server.get('/api/v1/models/editor')
        pending.pop('editor').fulfill(status=response.status_code, content_type='application/json', body=response.content)
        picker = page.locator('[data-model-file]')
        playwright.expect(picker).to_be_visible()
        playwright.expect(node).not_to_be_checked()
        playwright.expect(page.locator('[data-file-warning]')).to_have_text('Choose at least one compute node.')
        playwright.expect(page.locator('[data-file-submit]')).to_be_disabled()
        assert calls.count('/turnstile/models/files') == 1
        page.set_viewport_size({'width': 390, 'height': 844})
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        assert not errors
        browser.close()
