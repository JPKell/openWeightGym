"""Selected live layouts preserve real data, private access and unsent workflow plans."""

from playwright.sync_api import sync_playwright, expect

from test_weightroom import desk, sign_in  # noqa: F401
from test_collection_pages import seed as source_seed
from test_workflow_pages import seed as workflow_seed
from front_helpers import serve_browser_request


def test_collection_overview_counts_and_native_filters_are_owner_scoped(desk):
    server, _, users = desk
    collection, _, _ = source_seed(server, users)
    sign_in(server, 'jordan')
    listing = server.get('/api/v1/collections').json()  # the React page filters it (web/src/pages/collections.test.tsx)
    assert listing['collections'][0]['state'] == 'ready' and listing['collections'][0]['document_count'] == 1
    choices = server.get('/api/v1/workflows').json()['collections']  # New run preselects ?collection= (workflows.test.tsx)
    assert [item['id'] for item in choices] == [collection]
    sign_in(server, 'pat')
    assert server.get('/api/v1/collections').json()['collections'] == []
    assert server.get('/collections/' + collection).status_code == 404


def test_workflow_desk_defaults_to_a_saved_run_and_labels_retained_research(desk):
    server, _, users = desk
    workflow = workflow_seed(server, users)
    sign_in(server, 'jordan')
    listing = server.get('/api/v1/workflows').json()  # the React page opens the first matching run (workflows.test.tsx)
    assert [row['id'] for row in listing['workflows']] == [workflow] and listing['workflows'][0]['group'] == 'attention'
    run = server.get(f'/api/v1/workflows/{workflow}').json()['workflow']
    assert run['research_accepted'] and run['state_label'] == 'Draft needs retry'
    sign_in(server, 'pat')
    assert server.get('/api/v1/workflows').json()['workflows'] == []


def test_workflow_navigation_retains_unsent_plan_and_filters_without_inference(desk, tmp_path):
    server, _, users = desk
    first = workflow_seed(server, users)
    second = workflow_seed(server, users)
    sign_in(server, 'jordan')
    with sync_playwright() as engine:
        browser = engine.chromium.launch(headless=True)
        context = browser.new_context(viewport={'width': 1440, 'height': 1100}, reduced_motion='reduce')
        context.add_init_script('window.EventSource = class { close() {} };')
        page = context.new_page()
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        context.route('http://evaluation.test/**', lambda route: serve_browser_request(server, 'http://evaluation.test', route))
        page.goto('http://evaluation.test/workflows/' + first)
        page.get_by_role('button', name='+ New workflow').click()
        page.locator('#workflow-title').fill('Keep this unsent plan')
        page.locator('#workflow-question').fill('Which fact should be checked?')
        page.locator('#workflow-search').fill('Cedar')
        page.locator(f'[data-evaluation-row][href*="/workflows/{second}"]').click()
        expect(page.locator('#workflow-title')).to_have_value('Keep this unsent plan')
        expect(page.locator('#workflow-question')).to_have_value('Which fact should be checked?')
        expect(page.locator('#workflow-search')).to_have_value('Cedar')
        expect(page.locator('#new-workflow')).to_have_attribute('open', '')
        page.wait_for_url('**' + second + '?q=Cedar')
        # Filtering does not remove the selected run or any accepted output from its inspector.
        page.locator('#workflow-search').fill('does not exist')
        expect(page.locator('[data-evaluation-empty]')).to_be_visible()
        expect(page.locator('#research-output')).to_be_visible()
        page.screenshot(path=str(tmp_path / 'workflow-drafts.png'), full_page=True)
        assert not errors
        browser.close()


def test_selected_layouts_fit_both_themes_and_empty_states(desk, tmp_path):
    server, _, users = desk
    workflow = workflow_seed(server, users)
    sign_in(server, 'jordan')
    collection = server.portal.call(lambda: server.app.state.conversations.state.workflows.store.one(users.identity('jordan'), workflow))['collection']
    with sync_playwright() as engine:
        browser = engine.chromium.launch(headless=True)
        context = browser.new_context(reduced_motion='reduce')
        context.add_init_script('window.EventSource = class { close() {} };')
        page = context.new_page()
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        context.route('http://evaluation.test/**', lambda route: serve_browser_request(server, 'http://evaluation.test', route))
        for width in (1440, 768, 390, 320):
            page.set_viewport_size({'width': width, 'height': 1100})
            for path in ('/collections', '/collections/' + collection, '/workflows', '/workflows/' + workflow):
                page.goto('http://evaluation.test' + path, wait_until='networkidle')
                page.evaluate('() => document.fonts.ready.then(() => null)')
                for mode in ('light', 'dark'):
                    page.evaluate('(mode) => {document.documentElement.dataset.bsTheme=mode}', mode)
                    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), (path, width, mode, page.evaluate(
                        '''() => [...document.querySelectorAll('body *')].filter(el => el.getBoundingClientRect().right > innerWidth + .5)
                            .slice(0, 8).map(el => el.tagName + ' ' + el.className)'''))
                    assert page.evaluate('''() => {
                        const ids = [...document.querySelectorAll('[id]')].map(el => el.id);
                        return ids.length === new Set(ids).size;
                    }''')
                if width in (1440, 390):
                    page.screenshot(path=str(tmp_path / (path.replace('/', '-') + f'-{width}.png')), full_page=True)
        sign_in(server, 'pat')
        for path in ('/collections', '/workflows'):
            page.goto('http://evaluation.test' + path)
            expect(page.locator('[data-evaluation-empty]')).to_be_visible()
        assert not errors
        browser.close()
