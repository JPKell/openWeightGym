"""Compute nodes (React; phase 11): navigator and per-node drafts over isolated services, without host hardware access."""

import json

import httpx
import pytest
from starlette.responses import JSONResponse
from starlette.routing import Route
from starlette.testclient import TestClient

from front_helpers import door, machine_key
from loadcoach import statement
from loadcoach.users import Users
from test_console_browser import browser_context, playwright
from test_host_settings import Hosts, host
from test_weightroom import GROUPS, desk, sign_in  # noqa: F401
from turnstile.app import Settings as FrontConfig, build_app as build_front
from weightroom.app import Settings, build_app

expect = playwright.expect


@pytest.fixture
def nodes(tmp_path):
    users = Users(str(tmp_path / 'accounts.db'), GROUPS)
    users.add('jordan', 'admin')
    users.add('panel', 'front')
    admin, panel = users.new_key('jordan'), users.new_key('panel')
    (tmp_path / 'panel.key').write_text(panel)
    primary_key, remote_key = machine_key(tmp_path), str(tmp_path / 'remote.key')
    statement.replace_key(remote_key, 'r' * 40)
    primary = {'loadcoach': {'host_ram_headroom_mib': 512, 'card_margin': 1024, 'model_defaults': {'cache-type-k': 'q8_0', 'cache-type-v': 'q8_0', 'flash-attn': 'on'}, 'models_folder': '/srv/cache', 'models_storage_folder': '/srv/storage', 'keep_text': 50}, 'spotter': {'sleep_after': 0, 'files_every': 10, 'sample_every': 30, 'alert_gpu_temperature': 90}}
    secondary = {'loadcoach': {'host_ram_headroom_mib': 768, 'card_margin': 1024, 'model_defaults': {'cache-type-k': 'f16'}, 'models_folder': '/remote/cache', 'models_storage_folder': '/remote/storage', 'keep_text': 20}, 'spotter': {'sleep_after': 45, 'files_every': 20}}
    async def identity(request):
        return JSONResponse({'models': [], 'chat': {'models': {}}})

    workers = [host(primary_key, primary), host(remote_key, secondary)]
    for worker in workers:
        worker.app.router.routes.insert(0, Route('/loadcoach/me', identity))
    wire = Hosts(*workers)
    front = build_front(FrontConfig(compute='compute', data=str(tmp_path), machine_key_file=primary_key,
        auth_key_file=str(tmp_path / 'panel.key'), machines_poll_seconds=3600,
        machines={'remote': {'compute': 'http://compute:9442', 'machine_key_file': remote_key}}),
        httpx.AsyncClient(transport=wire), users=users)
    with TestClient(front, base_url='http://front:8442') as api:
        api.portal.call(front.state.machines.poll)
        with TestClient(build_app(Settings(compute='http://front:8442', key=panel, data=str(tmp_path / 'web')), door(front, 8442))) as server:
            server.cookies.set('weightroom', admin)
            yield server, primary, secondary, front


SECTION = '[id="settings-section-{}"]'


def test_drafts_follow_nodes_and_section_saves_do_not_erase_other_edits(nodes):
    server, primary, secondary, _ = nodes
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto('http://console.test/compute-nodes')
        reserve = page.locator('#manage-gpus [name="value-host_ram_headroom_mib"]')
        reserve.fill('4096')
        page.locator('#manage-gpus [name="value-card_margin"]').fill('2048')
        page.locator('[name="value-models_folder"]').fill('/draft/cache')
        page.locator('[data-node-choice="remote"]').click()
        expect(page.locator('#selected-node-name')).to_have_text('remote')
        expect(reserve).to_have_value('768')
        expect(page.locator('[name="value-models_folder"]')).to_have_value('/remote/cache')
        reserve.fill('2048')
        page.locator('[data-node-choice="compute"]').click()
        expect(reserve).to_have_value('4096')
        expect(page.locator('[name="value-models_folder"]')).to_have_value('/draft/cache')
        expect(page.locator('[data-node-choice="remote"] [aria-label="Unsaved changes"]')).to_have_count(1)
        policy = page.get_by_role('form', name='GPU & RAM policy')
        policy.get_by_role('button', name='Save GPU and RAM policy').click()
        expect(policy.get_by_role('status')).to_contain_text('Saved')
        assert primary['loadcoach']['host_ram_headroom_mib'] == 4096
        assert primary['loadcoach']['card_margin'] == 2048
        assert secondary['loadcoach']['card_margin'] == 1024
        assert primary['loadcoach']['models_folder'] == '/srv/cache'
        assert secondary['loadcoach']['host_ram_headroom_mib'] == 768
        expect(page.locator('[name="value-models_folder"]')).to_have_value('/draft/cache')
        expect(page.get_by_text('Unsent changes', exact=True)).to_be_visible()
        page.locator('[data-node-choice="remote"]').click()
        expect(reserve).to_have_value('2048')
        page.locator('[data-node-choice="compute"]').click()
        expect(reserve).to_have_value('4096')
        defaults = page.get_by_role('form', name='Model defaults & KV cache')
        if defaults.locator('details').count():
            defaults.locator('details').first.locator('summary').click()
        defaults.locator('[name="value-model_defaults"]').fill('cache-type-k = "q4_0"\ncache-type-v = "q8_0"\nflash-attn = "on"')
        defaults.get_by_role('button', name='Save model defaults', exact=True).click()
        expect(defaults.get_by_role('status')).to_contain_text('Saved')
        assert primary['loadcoach']['model_defaults'] == {'cache-type-k': 'q4_0', 'cache-type-v': 'q8_0', 'flash-attn': 'on'}
        assert secondary['loadcoach']['model_defaults'] == {'cache-type-k': 'f16'}
        logs = page.locator(SECTION.format('logs-and-retention'))
        if not logs.evaluate('details => details.open'):
            logs.locator(':scope > summary').click()
        logs.locator('[name="value-files_every"]').fill('15')
        logs.get_by_role('button', name='Save logs and retention', exact=True).click()
        expect(logs.get_by_role('status').last).to_contain_text('Saved')
        assert primary['spotter']['files_every'] == 15 and secondary['spotter']['files_every'] == 20
        telemetry = page.locator(SECTION.format('telemetry,-power-and-idle'))
        if not telemetry.evaluate('details => details.open'):
            telemetry.locator(':scope > summary').click()
        telemetry.locator('[name="value-sample_every"]').fill('20')
        telemetry.get_by_role('button', name='Save telemetry, power and idle', exact=True).click()
        expect(telemetry.get_by_role('status').last).to_contain_text('Saved')
        assert primary['spotter']['sample_every'] == 20
        assert primary['spotter']['sleep_after'] == 0
        assert primary['spotter']['alert_gpu_temperature'] == 90
        expect(page.locator('[name="value-models_folder"]')).to_have_value('/draft/cache')
        assert not errors
        browser.close()


def test_filters_and_two_click_lifecycle(nodes):
    server, _, _, _ = nodes
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        page.goto('http://console.test/compute-nodes')
        page.get_by_label('Find a node', exact=True).fill('remote')
        expect(page.locator('[data-node-choice="compute"]')).to_have_count(0)
        page.locator('[data-node-choice="remote"]').click()
        expect(page.get_by_label('Find a node', exact=True)).to_have_value('remote')
        page.get_by_label('Find a node', exact=True).fill('no-match')
        expect(page.get_by_text('No matching nodes.', exact=False)).to_be_visible()
        page.get_by_label('Find a node', exact=True).fill('')
        page.get_by_role('button', name='Disable node', exact=True).click()
        expect(page.locator('#node-lifecycle')).to_contain_text('remote is active')
        page.get_by_role('button', name='Disable remote for new work?', exact=True).click()
        expect(page.locator('#node-lifecycle')).to_contain_text('remote is disabled')
        page.get_by_label('Filter nodes by status').select_option('attention')
        expect(page.locator('[data-node-choice="compute"]')).to_have_count(0)
        expect(page.locator('[data-node-choice="remote"]')).to_be_visible()
        page.get_by_role('button', name='Retire node', exact=True).click()
        page.get_by_role('button', name='Retire remote?', exact=True).click()
        expect(page.locator('#node-lifecycle')).to_contain_text('remote is retired')
        expect(page.get_by_text('No matching nodes.', exact=False)).to_be_visible()
        expect(page.locator('#manage-gpus')).to_have_count(0)
        page.get_by_label('Filter nodes by status').select_option('retired')
        expect(page.locator('[data-node-choice="remote"]')).to_be_visible()
        browser.close()


def test_edits_made_during_a_save_remain_unsent_even_when_returning_to_original_value(nodes):
    server, primary, _, _ = nodes
    pending = []

    def capture(route, path):
        if path == '/api/v1/settings/loadcoach' and route.request.method == 'POST':
            pending.append(route)
            return True
        return False

    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server, capture=capture)
        page.goto('http://console.test/compute-nodes')
        reserve = page.locator('#manage-gpus [name="value-host_ram_headroom_mib"]')
        reserve.fill('4096')
        page.get_by_role('button', name='Save GPU and RAM policy').click()
        page.wait_for_function('() => true')
        for _ in range(50):
            if pending:
                break
            page.wait_for_timeout(50)
        assert pending
        reserve.fill('512')
        route = pending.pop()
        response = server.post('/api/v1/settings/loadcoach', json=json.loads(route.request.post_data))
        route.fulfill(status=response.status_code, content_type='application/json', body=response.content)
        expect(page.get_by_role('form', name='GPU & RAM policy').get_by_role('status')).to_contain_text('Saved')
        assert primary['loadcoach']['host_ram_headroom_mib'] == 4096
        expect(reserve).to_have_value('512')
        expect(page.get_by_text('Unsent changes', exact=True)).to_be_visible()
        browser.close()


def test_rejected_save_keeps_drafts_when_switching_nodes(nodes):
    server, primary, _, _ = nodes

    def capture(route, path):
        if path == '/api/v1/settings/loadcoach' and route.request.method == 'POST':
            route.fulfill(status=422, content_type='application/json', body=json.dumps(
                {'error': {'code': 'validation_failed', 'message': 'keep_text must be a whole number.', 'details': {'fields': {'keep_text': 'Use a whole number.'}}}}))
            return True
        return False

    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server, capture=capture)
        page.goto('http://console.test/compute-nodes')
        cache = page.locator('[name="value-models_folder"]')
        cache.fill('/draft/cache')
        files = page.locator(SECTION.format('model-files'))
        files.get_by_role('button', name='Save model files', exact=True).click()
        expect(files.get_by_role('status').last).to_contain_text('keep_text')
        page.locator('[data-node-choice="remote"]').click()
        page.locator('[data-node-choice="compute"]').click()
        expect(cache).to_have_value('/draft/cache')
        assert primary['loadcoach']['models_folder'] == '/srv/cache'
        browser.close()


def test_pairing_panel_generates_real_code_without_losing_node_drafts(desk):
    server, _, _ = desk
    sign_in(server, 'sam')
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        page.goto('http://console.test/compute-nodes')
        expect(page.locator('#add-node')).to_have_count(0)
        page.locator('#rotation-days').fill('45')
        page.get_by_role('button', name='+ Add compute node', exact=True).click()
        expect(page.locator('#add-node')).to_be_visible()
        page.get_by_role('button', name='Make a pairing code', exact=True).click()
        # The test console listens on loopback, so a page opened at another name came through its proxy.
        expect(page.locator('#pairing-command')).to_contain_text('--join https://testserver --code ')
        expect(page.locator('#rotation-days')).to_have_value('45')
        command = page.locator('#pairing-command').inner_text()
        page.locator('#rotation-days').fill('60')
        page.get_by_role('button', name='Save schedule', exact=True).click()
        expect(page.get_by_role('alert').or_(page.get_by_role('status')).filter(has_text='every 60 days').first).to_be_visible()
        expect(page.locator('#pairing-command')).to_have_text(command)
        page.keyboard.press('Escape')
        expect(page.locator('#add-node')).to_have_count(0)
        expect(page.get_by_role('button', name='+ Add compute node', exact=True)).to_be_focused()
        browser.close()


def test_live_layout_fits_each_width_theme_and_has_named_fields(desk, tmp_path):
    server, _, _ = desk
    sign_in(server, 'jordan')
    # Prime the complete compute settings report, as the running worker does at startup.
    server.post('/api/v1/compute-nodes/gpus', json={'machine': 'compute'})
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto('http://console.test/compute-nodes')
        expect(page.locator('#manage-gpus [name="value-card_margin"]')).to_have_count(1)
        expect(page.locator('#inference-engines [name="value-model_defaults"]')).to_have_count(1)
        expect(page.locator(SECTION.format('advanced') + ', ' + SECTION.format('ram-policy'))).to_have_count(0)
        expect(page.locator(SECTION.format('power-and-idle') + ', ' + SECTION.format('alerts-and-monitoring'))).to_have_count(0)
        expect(page.locator('[name="value-alert_gpu_temperature"]')).to_have_count(0)
        for theme in ('light', 'dark'):
            page.evaluate('(theme) => {document.documentElement.dataset.theme = theme}', theme)
            for width in (1600, 1440, 1024, 768, 390):
                page.set_viewport_size({'width': width, 'height': 1000})
                page.locator('main details').evaluate_all('items => items.forEach(item => {item.open = true})')
                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), (theme, width)
                assert page.evaluate('''() => [...document.querySelectorAll('main input, main select, main textarea')]
                    .filter(el => el.getBoundingClientRect().width && el.getAttribute('aria-hidden') !== 'true')  // Radix's hidden switch mirrors
                    .every(el => el.labels?.length || el.getAttribute('aria-label'))''')
                assert page.evaluate('''() => { const ids = [...document.querySelectorAll('[id]')].map(el => el.id); return ids.length === new Set(ids).size; }''')
                if theme == 'light' and width in (1440, 390):
                    page.screenshot(path=str(tmp_path / f'compute-nodes-{width}.png'), full_page=True)
        assert not errors
        browser.close()


def test_default_selection_handles_historical_and_empty_fleets(nodes):
    server, _, _, front = nodes
    # Historical-only fleets must remain navigable without a node named compute.
    machines = front.state.machines
    machines.names = []
    machines.seen.clear()
    machines.lifecycle = {'retained': {'state': 'retired', 'changed_at': 1000, 'changed_by': 'jordan'}}
    found = server.get('/api/v1/compute-nodes').json()
    assert found['machine'] == 'retained' and found['node'] == {'editable': False}
    assert found['nodes'][0]['lifecycle_changed']['by'] == 'jordan'
    assert server.get('/api/v1/compute-nodes?machine=missing').status_code == 404
    machines.lifecycle = {}
    assert server.get('/api/v1/compute-nodes').json()['nodes'] == []


def test_pairing_keeps_the_selected_node(nodes):
    server, _, _, front = nodes
    front.state.users.add('sam', 'superuser')
    server.cookies.set('weightroom', front.state.users.new_key('sam'))
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        page.goto('http://console.test/compute-nodes?machine=remote')
        page.get_by_role('button', name='+ Add compute node', exact=True).click()
        page.get_by_role('button', name='Make a pairing code', exact=True).click()
        expect(page.locator('#pairing-command')).to_contain_text('--code ')
        expect(page.locator('#selected-node-name')).to_have_text('remote')
        page.locator('[data-node-choice="compute"]').click()
        expect(page.locator('#selected-node-name')).to_have_text('compute')
        expect(page).to_have_url('http://console.test/compute-nodes?machine=compute')
        expect(page.locator('#pairing-command')).to_be_visible()
        browser.close()
