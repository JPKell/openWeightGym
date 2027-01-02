"""Console component contracts over isolated apps, without inference or GPU access."""

import html
import json
import os
import re
import shutil
import time
from pathlib import Path
from urllib.parse import quote

import pytest
from jinja2 import Environment

from loadcoach.log import Log
from loadcoach.models import Models
from test_weightroom import desk, desk_with_machine, gguf, sign_in  # noqa: F401
from test_workflow_pages import seed

ROOT = Path(__file__).resolve().parents[1]
from weightroom.system_docs import SECTIONS
from weightroom import web_console
TEMPLATE_ROOTS = tuple(ROOT / name / 'pages' for name in ('weightroom', 'mirrorwall', 'soundroom'))
HOST = '5855323a162516e680c785a3dd60f563bfc44129d809af71eb8674ff7316901d'
# Explicit routes keep this check portable: it does not depend on ignored audit artifacts.
PAGES = (
    '/chat/video','/models/video','/settings/video',
    '/chat', '/chat/images', '/chat/music',
    '/chat/sounds', '/chat/speech', '/chat/transcribe', '/voice', '/models',
    '/models/images/workflows', '/models/audio', '/dry-fit', '/roles', '/files',
    '/hub', '/civitai', '/fingerprints', '/cloud-apis', '/benchmarks/runs',
    '/benchmarks/results', '/benchmarks/compare',
    '/usage', '/allowances', '/requests', '/batches', '/responses', '/log', '/reliability',
    '/apps', '/apps/logs', '/plugins/activity', '/output', '/system/voice', '/system/audio',
    '/telemetry', '/alerts', '/schedules', '/compute-nodes', '/users', '/groups',
    '/tools', '/plugins', '/backups', '/databases', '/settings',
    '/settings/requests', '/settings/retention', '/settings/alerts', '/settings/security', '/settings/limits',
    '/settings/downloads', '/settings/machine', '/settings/history', '/docs',
    *(url for section in SECTIONS for url in (section['url'], *(topic['url'] for topic in section['topics'])) if url != '/docs'),
    '/account', '/account/keys', '/account/appearance', '/account/audio', '/account/workspace', '/account/privacy', '/account/logs',
    '/docs/modules/weightroom?module=weightroom%2Fapp.py', '/groups/admin',
    '/models/sample', '/plugins/hermes', f'/telemetry/{HOST}', '/users/pat',
    '/users/jordan', '/plugins/hermes/instances/jeeves',
    '/backups/20261014T144500Z-39f0240e98ec64b9a76dd384', '/models/images',
    '/models/picture', '/benchmarks/node-measurements', '/system/voice/status',
    '/settings/image', '/models/images?model=picture',
    '/files?tier=storage', '/files?machine=compute', '/models?kind=image', '/models?kind=audio',
    '/benchmarks/node-measurements?kind=embedding', '/benchmarks/node-measurements?kind=image',
    '/benchmarks/node-measurements?kind=audio', '/system/voice/telephone',
)

MEASURE = r"""() => {
  const main = document.querySelector('main');
  const visible = e => {
    const rect = e.getBoundingClientRect(), style = getComputedStyle(e);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' &&
      !e.closest('[hidden]');
  };
  const describe = e => e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') +
    (e.name ? '[name=' + e.name + ']' : '') + ': ' +
    (e.innerText || e.value || e.getAttribute('aria-label') || '').trim().slice(0, 65);
  const style = e => {
    const s = getComputedStyle(e);
    return {element: describe(e), size: s.fontSize, weight: s.fontWeight,
      padding: [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft]};
  };
  const titles = [...main.querySelectorAll('h1')].filter(visible).map(style);
  const headers = [...main.querySelectorAll('.card-header')].filter(visible).map(style);
  const sections = [...main.querySelectorAll('.section-title')].filter(visible).map(style);
  const selector = 'input.form-control:not([type=file]):not([type=hidden]), ' +
    'select.form-select:not([multiple]), button.btn, a.btn, summary.btn, .input-group-text';
  const controls = [...main.querySelectorAll(selector)].filter(visible)
    .filter(e => !e.closest('.dropdown-menu, .chat-model-menu, table.printed'))
    .filter(e => !(e.tagName === 'SELECT' && e.size > 1))
    .map(e => {
      const r = e.getBoundingClientRect();
      return {element: describe(e), height: Math.round(r.height * 10) / 10,
        top: r.top, bottom: r.bottom, left: r.left, right: r.right,
        form: e.closest('form'), sticky: e.closest('.sticky-actions')};
    });
  const mismatches = [];
  for (let i = 0; i < controls.length; i++) {
    const a = controls[i];
    for (const b of controls.slice(i + 1)) {
      if (a.form !== b.form || a.sticky !== b.sticky) continue;
      // Compare adjacent controls in the same row, not a sticky footer over a scrolled field.
      const overlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      const gap = Math.max(b.left - a.right, a.left - b.right);
      if (overlap < Math.min(a.height, b.height) / 2 || gap < -2 || gap > 64) continue;
      if (Math.abs(a.height - b.height) > 1) {
        mismatches.push([a.element, a.height, b.element, b.height]);
      }
    }
  }
  const invalidControls = controls.filter(c => ![32, 40].some(height => Math.abs(c.height - height) <= 1))
    .map(c => [c.element, c.height]);
  const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT), renderedText = [];
  while (walker.nextNode()) {
    const parent = walker.currentNode.parentElement;
    if (parent && visible(parent) && !parent.closest('pre, code, script, style, textarea, select, .answer, .said-user')) renderedText.push(walker.currentNode.textContent);
  }
  const rawValues = [...new Set((renderedText.join(' ').match(/\bNone\b|\bnull\b|\bNaN\b|\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d)?/g) || []))];
  // Radix mirrors a checkbox inside a form with an aria-hidden native input; assistive technology never meets it.
  const fields = [...main.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]):not([aria-hidden=true]), select, textarea')].filter(visible);
  const named = field => [...field.labels || []].some(label => label.textContent.trim()) || field.getAttribute('aria-label')?.trim() ||
    field.getAttribute('aria-labelledby')?.split(/\s+/).some(id => document.getElementById(id)?.textContent.trim()) || field.getAttribute('title')?.trim();
  const namelessFields = fields.filter(field => !named(field)).map(describe);
  const kpis = [...main.querySelectorAll('.kpi-row > .kpi')].filter(visible).map(el => ({
    ...style(el), label: !!el.querySelector('.kpi-label'),
    value: el.querySelector(':scope > .kpi-value') ? style(el.querySelector(':scope > .kpi-value')) : null,
  }));
  return {titles, headers, sections, mismatches, invalidControls, rawValues, namelessFields, kpis,
    headerDescriptions: [...main.querySelectorAll('.page-header > .d-flex > .min-w-0 > p')].map(e => e.textContent),
    overflow: document.documentElement.scrollWidth > innerWidth,
    theme: document.documentElement.dataset.bsTheme,
    palette: document.documentElement.dataset.siteTheme};
}"""


def test_templates_use_shared_components():
    """Pages and fragments must reuse the components indexed in AGENTS.md."""
    for root in TEMPLATE_ROOTS:
        for path in root.rglob('*.html'):
            source = path.read_text()
            Environment().parse(source)
            if path.name == 'parts.html':
                continue
            assert not re.search(r'<h[1-6]\b', source), path
            assert not re.search(r'<\w+\b[^>]*class=["\'][^"\']*\bcard-header\b', source), path
            assert not re.search(r'<\w+\b[^>]*class=["\'](?:card[\s"\']|[^"\']*\scard[\s"\'])', source), path
            # Mask Jinja before checking class tokens, including conditional attributes.
            markup = re.sub(r'{{.*?}}|{%.*?%}|{#.*?#}', 'template', source, flags=re.S)
            classes = re.findall(r'<[^>]+\bclass=["\']([^"\']*)["\']', markup)
            assert not any({'kpi-row', 'kpi', 'kpi-value'} & set(value.split()) for value in classes), path
            assert not any('alert' in value.split() for value in classes), path
            assert not re.search(r'<details\b[^>]*class=["\']more["\']', markup), path
            assert not any('nav-pills' in value.split() for value in classes), path
            # A spanning row with only a message belongs in empty_row; group headings use th. The node
            # matrix's rows of shared settings (data-matrix-shared) span its node columns with controls.
            assert not re.search(r'<tr\b(?![^>]*data-matrix-shared)[^>]*>\s*<td\b[^>]*\bcolspan=[^>]+>'
                                 r'(?:(?!</?t[drh]\b).)*</td>\s*</tr>', markup, re.S), path


@pytest.mark.parametrize('service,title', [('loadcoach', 'LoadCoach'), ('toollocker', 'ToolLocker')])
def test_standalone_diagnostics_keep_controls_and_fit(service, title):
    from loadcoach.web import diagnostic_page
    from test_console_browser import playwright

    answer = diagnostic_page(ROOT / service / 'test.html')
    markup, policy = answer.body, answer.headers['content-security-policy']
    with playwright.sync_playwright() as engine:
        browser = engine.chromium.launch(headless=True, args=['--disable-gpu'])
        page = browser.new_page()
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.on('console', lambda message: 'Content Security Policy' in message.text and errors.append(message.text))
        page.route('http://diagnostic.test/**', lambda route: route.fulfill(
            content_type='text/html' if route.request.url == 'http://diagnostic.test/' else 'application/json',
            headers={'content-security-policy': policy},
            body=markup if route.request.url == 'http://diagnostic.test/' else '{"data":[]}'))
        page.goto('http://diagnostic.test/')
        # The nonced style sheet applies under the page's own policy.
        assert page.evaluate("getComputedStyle(document.body).maxWidth") == '992px'
        assert not errors  # the page's own script and style run under its policy
        with pytest.raises(playwright.Error, match='Content Security Policy'):  # one without the nonce does not
            page.add_script_tag(content='window.injected = true')
        assert page.evaluate('window.injected') is None
        errors.clear()
        playwright.expect(page.get_by_role('heading', level=1)).to_have_text(title + ' test page')
        page.get_by_label('API key', exact=False).fill('test-key')
        playwright.expect(page.get_by_label('API key', exact=False)).to_have_value('test-key')
        for width in (1440, 390):
            page.set_viewport_size({'width': width, 'height': 1000})
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        assert not errors
        browser.close()


@pytest.fixture
def ui_host(monkeypatch):
    # Install before desk_with_machine constructs its machine registry.
    from turnstile.machines import Machines
    initialize = Machines.__init__

    def known_host(self, *args, **kwargs):
        initialize(self, *args, **kwargs)
        self.known_hosts[HOST] = {'hostname': 'fixture-node', 'machines': ['compute'], 'last_seen': time.time()}

    monkeypatch.setattr(Machines, '__init__', known_host)


@pytest.fixture
def ui_console(ui_host, desk_with_machine, tmp_path, backup_keys):
    server, _, _, users, _ = desk_with_machine
    users.change('jordan', own={'add': ['front-voice']})
    registry = server.app.state.plugins
    shutil.copytree(ROOT / 'plugins/hermes', registry.root / 'hermes',
                    ignore=shutil.ignore_patterns('__pycache__', 'settings.json', '.settings.lock'))
    registry.save_instance('hermes', 'jeeves', 'http://127.0.0.1:1', {'cli': 'hermes'}, enabled=False)
    from loadcoach.backups import BackupFile, create_backup
    saved = tmp_path / 'fixture.toml'
    saved.write_text('value = 1\n')
    backup_keys.configure(tmp_path / 'data/backups')
    create_backup(tmp_path / 'data/backups', '20261014T144500Z-39f0240e98ec64b9a76dd384', 'front',
                  [BackupFile(saved, 'settings/fixture.toml', 'settings')], [], [], [], 0)
    workflow = seed(server, users)
    owner = users.identity('jordan')
    collection = server.portal.call(lambda: server.app.state.conversations.state.workflows.store.one(owner, workflow))['collection']
    chunk = server.portal.call(lambda: server.app.state.conversations.state.knowledge.store.chunks(owner, collection))[0]['id']
    from test_response_storage import seed_response
    saved_response = seed_response(server, users, 'jordan', text='A stored input for layout review.')
    chats = server.app.state.conversations.state.chats
    conversation = chats.start(owner, 'Layout review')
    chats.say(conversation, 'user', 'How does the page fit?')
    chats.say(conversation, 'assistant', 'A saved reply for the layout review.', model='sample')
    comparison = chats.start(owner, 'Compare layouts', compare=['sample', 'sample'])
    chats.say(comparison, 'user', 'Compare the layouts.')
    for branch in (0, 1):
        chats.say(comparison, 'assistant', 'A comparison reply.', model='sample', branch=branch)
    file = gguf(tmp_path / 'sample.gguf', general__architecture='qwen', qwen__context_length=8192)
    library = Models(str(tmp_path / 'loadcoach.db'))
    library.put('sample', {'gpus': 0, 'flags': {'model': file, 'ctx-size': 8192}})
    library.put('picture', {'engine': 'sdcpp', 'flags': {'model': file, 'ctx-size': 0},
                           'gpus': ['A'], 'alone': True,
                           'sdcpp': {'family': 'sdxl', 'components': {}, 'host_ram_mib': 8192,
                                     'defaults': {'width': 512, 'height': 512}, 'limits': {'max_references': 1}}})
    log = Log(str(tmp_path / 'data/accounts.db'))
    number = log.add('request', 'asked', 'jordan', model='sample')
    log.add('request', 'done', 'jordan', of=number, answer_tokens=10)
    store = server.app.state.benchmarks.state.store
    run = store.create('jordan', 'sample', 'load')
    store.finish(run, 'completed')
    paths = (*PAGES, f'/responses/{saved_response["id"]}', '/responses?q=no-such-input', f'/benchmarks/run/{run}', f'/collections/{collection}',
             f'/collections/{collection}/sources/{chunk}', f'/chat/{conversation}', f'/chat/{comparison}',
             '/file?path=' + quote(file, safe=''), f'/log/{number}', f'/requests/{number}', f'/workflows/{workflow}')
    # These sweeps measure the Jinja frame. A page that has moved to the React console (phase 11) has
    # the suite's frame instead; its own browser tests check it fits and that its controls are named.
    from weightroom import web_console
    paths = tuple(path for path in paths if not web_console.moved(path.split('?', 1)[0]))
    yield server, paths
    assert not store.db.execute("SELECT id FROM benchmark_runs WHERE state IN ('queued','running')").fetchall()


# Each all-page sweep is split into this many tests, so parallel workers share its pages
# instead of one worker spending minutes on every route.
SHARDS = 8


def shard_of(paths, shard):
    return paths[shard::SHARDS]


def test_dynamic_image_cards_use_shared_templates(ui_console):
    """Search results and workflow submissions use cloned components with unchanged payloads."""
    from test_console_browser import browser_context, playwright
    server, _ = ui_console
    sign_in(server, 'jordan')
    submitted = []
    unsafe_name = '<img src=x onerror=alert(1)>'

    def capture(route, path):
        value = None
        if path.startswith('/mirrorwall-models'):
            value = {'models': [{'name': 'picture', 'engine': 'sdcpp', 'node': 'compute',
                                'flags': {'model': '/models/picture.safetensors'},
                                'sdcpp': {'family': 'sdxl', 'defaults': {'width': 512, 'height': 512}}}],
                     'cards': [], 'nodes': [{'name': 'compute', 'state': 'ready'}],
                     'engines': [], 'default_node': 'compute'}
        elif path == '/mirrorwall-api/workflows':
            value = {'models': [{'id': 'picture', 'image_workflow': {'family': 'sdxl','defaults':{'width':512,'height':512}}}],
                     'assets': [], 'references': [], 'presets': [], 'jobs': [], 'can_manage': True}
        elif path.startswith('/mirrorwall-discovery?'):
            value = {'found': [{'name': unsafe_name, 'kind': 'checkpoint', 'base_model': 'SDXL',
                                'url': 'https://example.invalid/model', 'repository': 'civitai/123'}]}
        elif path == '/mirrorwall-api/presets':
            body = json.loads(route.request.post_data)
            submitted.append(body)
            value = {'id': 'saved', 'name': body['name'], 'version': 1,'model':body['model'],'settings':body['settings'],'published':False}
        elif path == '/mirrorwall-api/presets/saved':
            value = {'versions': []}
        if value is None:
            return False
        route.fulfill(status=200, content_type='application/json', body=json.dumps(value))
        return True

    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server, capture=capture)
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        for width in (1440, 390):
            page.set_viewport_size({'width': width, 'height': 1000})
            page.goto('http://console.test/civitai')
            page.locator('#mw-q').fill('fixture')
            page.get_by_role('button', name='Search', exact=True).click()
            heading = page.locator('#mw-found article h3')  # the React Civitai page (phase 11) escapes provider names too
            playwright.expect(heading).to_have_text(unsafe_name)
            assert heading.locator('img').count() == 0
            assert page.locator('#mw-found article').count() == 1
            assert not page.evaluate('document.documentElement.scrollWidth > innerWidth')
            page.goto('http://console.test/models/images/workflows')
            playwright.expect(page.locator('#workflow-name')).to_be_visible()
            # One shared Card holds the editor: its title, then the form.
            playwright.expect(page.locator('#editor-panel #studio-editor-title')).to_have_count(1)
            playwright.expect(page.locator('#editor-panel #studio-workflow-form')).to_have_count(1)
            page.locator('#workflow-name').fill('Shared component workflow')
            page.get_by_role('button', name='Save workflow', exact=True).click()
            playwright.expect(page.get_by_role('status').filter(has_text='Workflow saved.')).to_be_visible()
            assert submitted[-1]['model'] == 'picture'
            assert submitted[-1]['settings']['width'] == 512
            assert submitted[-1]['name'] == 'Shared component workflow'
            assert not page.evaluate('document.documentElement.scrollWidth > innerWidth')
        assert not errors, errors
        browser.close()


def test_dynamic_warning_and_empty_rows_keep_their_actions(ui_console):
    from test_console_browser import browser_context, playwright

    server, _ = ui_console
    sign_in(server, 'jordan')

    def capture(route, path):
        if path.startswith('/mirrorwall-models/check'):
            matches = route.request.post_data_json['settings']['sdcpp']['family'] == 'sdxl'
            route.fulfill(content_type='application/json', body=json.dumps({
                'ready': matches, 'detected_family': 'sdxl', 'family_matches': matches,
                'slots': [{'slot': 'diffusion', 'status': 'ok', 'need': 'required', 'message': 'Present'}],
                'loras': [], 'get_diffusion': [],
            }))
            return True

    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server, capture=capture)
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto('http://console.test/models/images?model=picture')
        page.locator('#studio-edit-model').click()
        playwright.expect(page.locator('#mw-name')).to_have_value('picture')
        page.locator('#mw-family').select_option('flux2-klein')
        playwright.expect(page.locator('#mw-check').get_by_role('alert')).to_contain_text('These weights are SDXL')
        page.get_by_role('button', name='Use SDXL', exact=True).click()
        playwright.expect(page.locator('#mw-family')).to_have_value('sdxl')
        playwright.expect(page.locator('#mw-check').get_by_role('alert')).to_have_count(0)
        page.goto('http://console.test/usage?model=absent')
        page.locator('#usage-group-by').select_option('user')
        empty = page.locator('#usage-breakdown tbody td')
        playwright.expect(empty).to_have_text('No usage in this range.')
        playwright.expect(empty).to_have_attribute('colspan', '10')
        assert not errors
        browser.close()


def test_errors_keep_console_status_identity_and_safe_details(desk, monkeypatch):
    """404/403/500 differ, keep the console's frame for someone signed in and never expose exception details.
    The notice is drawn by web/src/issuer/ from its data block (`front_helpers.issuer_state`)."""
    from starlette.routing import Route
    from starlette.exceptions import HTTPException
    from front_helpers import issuer_state

    server, _, _ = desk
    unknown = server.get('/no-such-page')
    drawn = issuer_state(unknown.text)
    assert unknown.status_code == 404 and drawn['view'] == 'error' and drawn['heading'] == 'Page not found'
    assert '<title>Page not found · openWeightGym</title>' in unknown.text and drawn['signed_in'] is False
    sign_in(server, 'pat')
    for path, explanation in [('/settings', 'settings'), ('/models', 'models'),
                              ('/users', 'users'), ('/compute-nodes', 'settings'), ('/docs/api', 'documentation')]:
        refused = server.get(path)
        drawn = issuer_state(refused.text)
        assert refused.status_code == 403 and drawn['status'] == 403 and drawn['heading'] == 'Access denied', path
        assert explanation in drawn['why'] and drawn['signed_in'] is True, path
    sign_in(server, 'jordan')
    for path, explanation in [('/models/no-such-model', 'no-such-model'),
                              ('/requests/999999', 'request'), ('/benchmarks/run/nope', 'run'),
                              ('/docs/no-such-topic', 'Documentation page not found')]:
        missing = server.get(path)
        drawn = issuer_state(missing.text)
        assert missing.status_code == 404 and drawn['heading'] == 'Page not found', path
        assert explanation.lower() in drawn['why'].lower(), path
    escaped = server.get('/models/%3Cimg%20src=x%20onerror=alert(1)%3E')
    assert escaped.status_code == 404 and '<img src=x' not in escaped.text
    assert issuer_state(escaped.text)['why'] == 'There is no model named <img src=x onerror=alert(1)>.'
    original = web_console.notice_page

    def broken_page(view, state, title, status):
        if status == 404:  # the 404 notice breaks; the 500 one draws
            raise RuntimeError('private exception details')
        return original(view, state, title, status)

    monkeypatch.setattr(web_console, 'notice_page', broken_page)
    failed = server.get('/no-such-page')
    drawn = issuer_state(failed.text)
    assert failed.status_code == 500 and drawn['heading'] == 'Something went wrong'
    assert drawn['request_id'] == failed.headers['x-request-id'] and len(drawn['request_id']) == 32
    assert 'private exception details' not in failed.text and drawn['signed_in'] is True
    assert failed.headers['cache-control'] == 'no-store'
    monkeypatch.setattr(web_console, 'notice_page', original)

    async def unavailable(request):
        raise RuntimeError('private API details')

    async def wrong_method(request):
        raise HTTPException(405, headers={'Allow': 'POST'})

    server.app.router.routes.extend([Route('/loadcoach/test-error', unavailable), Route('/test-method', wrong_method)])
    api = server.get('/loadcoach/test-error')
    assert api.status_code == 500 and api.json() == {'error': {'message': 'Internal server error.'}}
    method = server.get('/test-method')
    assert method.status_code == 405 and method.headers['allow'] == 'POST' and issuer_state(method.text)['status'] == 405
    server.cookies.clear()
    # A stale cookie and an unavailable identity service must not break the error renderer.
    server.cookies.set('weightroom', 'expired')
    assert server.get('/no-such-page').status_code == 404
    import httpx
    request = httpx.AsyncClient.request

    async def no_identity(self, method, url, *args, **kwargs):
        if url == '/loadcoach/me':
            raise httpx.ConnectError('identity unavailable')
        return await request(self, method, url, *args, **kwargs)

    monkeypatch.setattr(httpx.AsyncClient, 'request', no_identity)
    unavailable_identity = server.get('/no-such-page')
    assert unavailable_identity.status_code == 404 and issuer_state(unavailable_identity.text)['heading'] == 'Page not found'


@pytest.mark.parametrize('width', [1440, 390])
@pytest.mark.parametrize('theme', ['light', 'dark'])
def test_error_pages_are_readable_and_navigable(desk, monkeypatch, width, theme):
    """The reason stays below the heading, remains visible, and fits both screen sizes; signed in, the
    console's frame stays around it, so its navigation still works."""
    from test_console_browser import browser_context, playwright
    original = web_console.notice_page

    simulated = [False]  # set for the address that asks for a failure

    def broken_status(view, state, title, status):
        if status == 404 and simulated[0]:
            raise RuntimeError('private exception details')
        return original(view, state, title, status)

    server, _, _ = desk
    monkeypatch.setattr(web_console, 'notice_page', broken_status)
    output = Path(os.environ.get('UI_REPORT_DIR', 'data/qualification/usability/v1'))
    output.mkdir(parents=True, exist_ok=True)
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        page.set_viewport_size({'width': width, 'height': 1000})
        page.emulate_media(color_scheme=theme)
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        for account, path, status, heading in [
            ('jordan', '/no-such-page', 404, 'Page not found'),
            ('jordan', '/models/no-such-model', 404, 'Page not found'),
            ('jordan', '/requests/999999', 404, 'Page not found'),
            ('pat', '/settings', 403, 'Access denied'),
            ('pat', '/users', 403, 'Access denied'),
            ('pat', '/deploy', 404, 'Page not found'),
            ('jordan', '/no-such-page?simulate_error=1', 500, 'Something went wrong'),
            ('', '/no-such-page', 404, 'Page not found'),
        ]:
            server.cookies.clear()
            if account:
                sign_in(server, account)
            simulated[0] = 'simulate_error' in path
            response = page.goto('http://console.test' + path)
            assert response.status == status
            playwright.expect(page.get_by_role('heading', name=heading, exact=True)).to_be_visible()
            reason = page.get_by_role('alert')
            playwright.expect(reason).to_be_visible()
            title = page.get_by_role('heading', name=heading, exact=True).bounding_box()
            assert title['y'] + title['height'] <= reason.bounding_box()['y']
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
            assert (page.locator('#page-content').count() == 1) == bool(account)  # signed in: inside the frame
            if status == 403:
                playwright.expect(page.get_by_text('Ask your administrator if you need access.')).to_be_visible()
            if status == 500:
                playwright.expect(page.locator('code')).to_have_text(re.compile(r'^[0-9a-f]{32}$'))
                assert 'private exception details' not in page.content()
            name = (account or 'signed-out') + path.replace('/', '-').replace('?', '-').replace('=', '-') + f'-{width}-{theme}.png'
            page.screenshot(path=str(output / name), full_page=True)
            page.get_by_role('link', name='Go to Status', exact=True).click()
            playwright.expect(page.get_by_role('heading', name='Status' if account else 'Sign in', exact=True)).to_be_visible()
            # Leave the React Status page before the cookies change: its next poll would send it to sign in mid-navigation.
            page.goto('about:blank')
        assert not errors
        browser.close()


def test_sign_in_keeps_safe_deep_links_and_rejects_external_destinations(desk):
    server, _, _ = desk
    path = '/account/logs?scope=mine'
    redirect = server.get(path, follow_redirects=False)
    assert redirect.status_code == 303 and 'next=' in redirect.headers['location']
    login = server.get(redirect.headers['location'])
    from front_helpers import issuer_state
    assert issuer_state(login.text)['next'] == '/account/logs?scope=mine'  # the form's hidden `next` (web/src/issuer/)
    failure = server.post('/sign-in', data={'name': 'pat', 'password': 'wrong', 'next': path})
    assert failure.status_code == 401 and issuer_state(failure.text)['next'] == '/account/logs?scope=mine'
    fragment = server.get('/chat?part=main&model=small', follow_redirects=False)
    assert fragment.headers['location'] == '/sign-in?next=%2Fchat%3Fmodel%3Dsmall'
    success = server.post('/sign-in', data={'name': 'pat', 'password': 'correct horse', 'next': path}, follow_redirects=False)
    assert success.status_code == 303 and success.headers['location'] == path
    for destination in ['https://elsewhere.test/', '//elsewhere.test', '/\\elsewhere.test', '/%2felsewhere.test', '/%0d%0aLocation:evil', 'javascript:alert(1)']:
        server.cookies.clear()
        refused = server.post('/sign-in', data={'name': 'pat', 'password': 'correct horse', 'next': destination}, follow_redirects=False)
        assert refused.status_code == 303 and refused.headers['location'] == '/status'


@pytest.mark.skipif(not (web_console.WEB_DIR / 'index.html').exists(), reason='the React console is not built (make web)')
def test_chat_keeps_answering_model_visible_and_explains_no_access(desk):
    from test_console_browser import browser_context, playwright
    server, _, users = desk
    sign_in(server, 'pat')
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        for width in (1440,390):
            page.set_viewport_size({'width':width,'height':1000})
            page.goto('http://console.test/chat')
            playwright.expect(page.get_by_role('combobox',name='Model',exact=True)).to_be_visible()
            playwright.expect(page.get_by_role('textbox',name='Message',exact=True)).to_be_visible()
            assert page.locator('[data-composer-options]').get_attribute('open') is None
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        users.change('pat', own={'models': []})
        page.goto('http://console.test/chat')
        playwright.expect(page.get_by_text('No models are available to your account.')).to_be_visible()
        send = page.get_by_role('button', name='Send', exact=True)
        playwright.expect(send).to_be_disabled()
        playwright.expect(send).to_have_attribute('aria-describedby', 'chat-no-models')
        browser.close()

def test_user_facing_product_name_does_not_rename_runtime_identity(desk):
    server, _, _ = desk
    sign_in(server, 'pat')
    home = server.get('/no-such-page')  # a notice; the React shell takes the name from /api/v1/shell
    assert '· openWeightGym</title>' in home.text
    assert server.get('/api/v1/shell?path=/account').json()['site_name'] == 'openWeightGym'
    assert 'weightroom' in server.cookies
    manifest = server.get('/static/site.webmanifest').json()
    assert manifest['name'] == manifest['short_name'] == 'openWeightGym'
    assert 'Sign in · openWeightGym</title>' in server.get('/sign-in').text
    model_copy = (ROOT / 'web/src/pages/ModelConfiguration.tsx').read_text()
    assert 'The gateway may place' in model_copy and 'Turnstile may place' not in model_copy


def test_status_and_empty_state_copy_is_plain(desk):
    server, _, _ = desk
    sign_in(server,'jordan')
    assert 'Every fingerprint there has been' not in (ROOT/'web/src/pages/Models.tsx').read_text()
    assert 'No conversations yet.' in (ROOT/'web/src/pages/chat/Rail.tsx').read_text()  # Text chat's empty rail
    status=(ROOT/'web/src/pages/Status.tsx').read_text()
    assert 'No GPUs are reserved exclusively' in status and 'Nobody holds' not in status


def test_display_preserves_zero_and_formats_counts(desk):
    from weightroom import display
    assert display.value(None) == '—' and display.value(float('nan')) == '—'
    assert display.value(0) == 0 and display.count(10000.0) == '10,000'
    assert display.count(None) == '—' and display.count(0) == '0'
    # Usage's zero total is drawn by the React page (web/src/pages/usage.test.tsx, `compact`).


def test_empty_editor_tables_have_next_steps_and_clear_placeholder_on_add(ui_console):
    from test_console_browser import browser_context, playwright
    server, _ = ui_console
    sign_in(server,'jordan')
    with playwright.sync_playwright() as engine:
        browser,page=browser_context(engine,server)
        # Both pages are React: the table's own Add button adds the row, and the placeholder goes with it.
        for path,selector,add,text in [('/models/images','#mw-lora-rows','#mw-add-lora','No adapters'),
                                       ('/models/sample','[data-adapter-rows]','[data-add-row="adapter"]','No adapters')]:
            page.goto('http://console.test'+path)
            body=page.locator(selector)
            # Adapter sections are allowed to remain inside their native disclosure.
            playwright.expect(body).to_contain_text(text)
            page.evaluate("selector => document.querySelector(selector).click()",add)
            playwright.expect(body).not_to_contain_text(text)
        browser.close()


def test_models_list_leads_and_add_explains_disabled_state(ui_console):
    from test_console_browser import browser_context, playwright
    server,_=ui_console;sign_in(server,'jordan')
    with playwright.sync_playwright() as engine:
        browser,page=browser_context(engine,server)
        page.goto('http://console.test/models')
        playwright.expect(page.locator('#models-table')).to_be_visible()
        assert page.locator('#add-model details').count() == 0  # a card that cannot be collapsed
        assert page.locator('#models-table').bounding_box()['y'] < page.locator('#add-model').bounding_box()['y']
        assert not page.get_by_text('Storage originals are retained', exact=False).count()
        assert not page.get_by_role('link', name='View model fingerprints').count()
        page.get_by_role('link',name='Add model',exact=True).click()
        button=page.locator('[data-file-submit]')
        playwright.expect(button).to_be_disabled()
        assert button.get_attribute('title') == page.locator('#model-add-reason').inner_text()
        assert 'status not reported' in page.locator('#model-nodes').inner_text()
        assert page.get_by_role('button',name='Browse node files',exact=True).count() == 0
        browser.close()


def test_status_is_the_landing_page_without_home_navigation(ui_console):
    from test_console_browser import browser_context, playwright
    server, _ = ui_console
    signed_in = sign_in(server, 'pat')
    assert signed_in.url.path == '/status'
    redirect = server.get('/', follow_redirects=False)
    assert redirect.status_code == 303 and redirect.headers['location'] == '/status'
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        page.goto('http://console.test/')
        playwright.expect(page.get_by_role('heading', name='Status', exact=True)).to_be_visible()  # the React page
        playwright.expect(page.locator('a[aria-current="page"]', has_text='Status').first).to_be_visible()
        assert not page.get_by_role('link', name='Home', exact=True).count()
        assert page.get_by_role('link', name='openWeightGym status').get_attribute('href') == '/status'
        assert server.get('/static/site.webmanifest').json()['start_url'] == '/status'
        browser.close()


def test_every_account_has_usage_help_but_source_reference_stays_private(desk):
    server,_,_=desk;sign_in(server,'pat')
    from test_docs_library import article
    guide=article(server,'/docs/web-app/api-keys')
    assert 'Create a key' in guide
    assert 'http://testserver:8442/v1' in guide and 'href="/docs/api"' not in guide
    assert server.get('/docs/web-app').status_code in (200, 503)  # the React app, or its missing build
    assert server.get('/docs/web-app/chat').status_code in (200, 503)
    assert 'href="/docs/web-app/chat"' not in server.get('/chat').text
    assert 'href="/docs/web-app/api-keys"' not in server.get('/account').text  # React draws My account's Help link
    assert server.get('/docs').url.path == '/docs'
    assert server.get('/docs/api').status_code == 403
    moved=server.get('/guide',follow_redirects=False)
    assert moved.status_code == 308 and moved.headers['location'] == '/docs/web-app'
    server.cookies.clear()
    assert server.get('/docs/web-app',follow_redirects=False).status_code == 303


def test_system_logs_refusal_is_permanent_and_unavailable_link_is_hidden(desk_with_machine):
    server, _, _, _, _ = desk_with_machine
    sign_in(server, 'pat')
    response = server.get('/output')
    assert response.status_code == 403 and 'restart-services ability' in response.text
    assert 'said-box' not in response.text
    menu = server.get('/api/v1/shell?path=/status').json()
    assert '/output' not in [link['href'] for category in menu['categories'] for link in category['links']]


def test_every_template_pattern_compiles_as_the_browser_reads_it():
    """Browsers compile `pattern` with the `v` flag, where an unescaped `-` in a class is an error that
    silently switches validation off (QA-054). Each pattern written in a template or a React page must compile."""
    from test_console_browser import playwright
    found = set()
    for folder in ('weightroom/pages', 'soundroom/pages'):
        for path in Path(folder).rglob('*.html'):
            found.update(html.unescape(one) for one in re.findall(r'pattern="([^"]+)"', path.read_text()) if '{{' not in one)
            found.update(one.replace('\\\\', '\\') for one in re.findall(r"'pattern': ?'([^']+)'", path.read_text()))
    # The React console's patterns too: a JSX string attribute, written as the browser reads it.
    for path in Path('web/src').rglob('*.tsx'):
        found.update(re.findall(r'pattern="([^"]+)"', path.read_text()))
    assert len(found) >= 8
    with playwright.sync_playwright() as engine:
        browser = engine.chromium.launch()
        page = browser.new_page()
        invalid = page.evaluate("""patterns => patterns.filter(pattern => { try { new RegExp('^(?:' + pattern + ')$', 'v'); return false; } catch { return true; } })""", sorted(found))
        browser.close()
    assert invalid == []
