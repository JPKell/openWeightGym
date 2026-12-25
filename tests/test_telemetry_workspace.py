"""Telemetry (React; GET /api/v1/telemetry) uses physical-host data, retained history and permission-scoped controls."""

import copy
import json
from urllib.parse import unquote
import re
import time
from pathlib import Path

import pytest

from test_weightroom import desk, desk_with_machine, sign_in  # noqa: F401
from weightroom import web_console
from weightroom.app import chart
from weightroom.telemetry_workspace import component_pills, fleet_summary, history_groups, hosts_view

ROOT = Path(__file__).resolve().parents[1]
HOST = 'a' * 64


@pytest.fixture
def fleet(monkeypatch):
    from turnstile.machines import Machines
    gpu = lambda slot: dict(card=slot, model=f'GPU card {slot}', memory_used=(slot + 1) * 2**30,
                            memory_total=8 * 2**30, load=0 if slot == 0 else 90, temperature=40 + slot * 20,
                            power=20 + slot * 40, power_limit=200, fan=None if slot == 2 else 0)
    snapshot = dict(cards=[gpu(0), gpu(2)], processor={'load': 35, 'temperature': 65}, up_for=90061,
                    services=[{'name': name, 'unit': name + '.service', 'state': state, 'installed': installed}
                              for name, state, installed in [('loadcoach', 'active', True), ('voice', 'inactive', True),
                                                             ('spotter', 'failed', True), ('missing', 'inactive', False)]],
                    memory={'used': 12 * 2**30, 'total': 32 * 2**30},
                    disks=[{'path': '/models', 'free': 60 * 2**30, 'total': 100 * 2**30}])
    base = dict(fingerprint=HOST, hostname='atlas', machines=['compute', 'front_cpu'], state='ready',
                age=1, telemetry=snapshot, loaded=[], models_unknown=False, disabled_nodes=[], wake_nodes=[])
    rows = [base, {**copy.deepcopy(base), 'fingerprint': 'b' * 64, 'hostname': 'offline', 'machines': ['remote'],
                   'state': 'not answering', 'age': 600},
            {**copy.deepcopy(base), 'fingerprint': 'c' * 64, 'hostname': 'cpu-only', 'machines': ['front'],
             'telemetry': {**snapshot, 'cards': [], 'processor': {'load': 10, 'temperature': None}}}]
    calls = []

    def history(self, fingerprint, end, seconds, points):
        calls.append((fingerprint, end, seconds, points))
        values = {'processor load': [0, 20, None, 60, 100], 'processor temperature': [40, 50, None, 70, 95],
                  'memory used': [n * 2**30 if n is not None else None for n in [1, 2, None, 10, 12]],
                  'free on /models': [n * 2**30 for n in [100, 90, 80, 70, 60]]}
        for slot in (0, 2):
            values.update({f'GPU {slot} load': [0, None, 50, None, 100],
                           f'GPU {slot} memory used': [n * 2**30 for n in [1, 2, 3, 5, 7]],
                           f'GPU {slot} temperature': [40, 50, None, 70, 90],
                           f'GPU {slot} power': [5, 20, None, 100, 180]})
        return {'begin': end - seconds, 'end': end, 'step': seconds / 5, 'series': values}

    monkeypatch.setattr(Machines, 'hosts', lambda self: copy.deepcopy(rows))
    monkeypatch.setattr(Machines, 'history', history)
    return rows, calls


@pytest.fixture
def telemetry_server(fleet, desk):
    server, _, users = desk
    sign_in(server, 'pat')
    return server, fleet, users


built = pytest.mark.skipif(not (web_console.WEB_DIR / 'index.html').exists(), reason='the React console is not built (make web)')


def telemetry(server, identity='', **asked):
    """The Telemetry API's answer for a host (or the fleet) and a range."""
    response = server.get('/api/v1/telemetry', params={**({'identity': identity} if identity else {}), **asked})
    assert response.status_code == 200, response.text
    return response.json()


def test_chart_samples_keep_gaps_units_and_temperature_thresholds():
    temperature = chart('GPU 0 temperature', [40, None, 50, 70])['told']
    assert temperature == {'values': [40, None, 50, 70], 'unit': '°', 'top': None, 'heat': [45, 85]}
    assert chart('GPU 0 load', [None, None])['told'] is None
    assert chart('processor temperature', [50])['told']['heat'] == [45, 90]
    assert chart('memory used', [2**30], top=2**31)['told'] == {
        'values': [1.0], 'unit': ' GB', 'top': 2.0, 'heat': [0, 2.0]}
    assert chart('free on /', [2**30], top=2**32)['told']['heat'] == [4.0, 0]
    assert chart('GPU 1 power', [50])['told']['heat'] is None
    assert chart('GPU 1 power', [50], top=180)['told']['heat'] == [0, 180]


@pytest.fixture
def component_reports(monkeypatch):
    from loadcoach import components

    async def inventory(config=None, running_here=(), **kwargs):
        front = 'turnstile' in running_here
        services = ([{'id': 'turnstile', 'installed': True, 'state': 'running'}] if front else
                    [{'id': identity, 'installed': True, 'state': state} for identity, state in
                     [('loadcoach', 'running'), ('voice', 'stopped'), ('spotter', 'failed'), ('docker', 'running')]])
        return {'hostname': 'atlas', 'receipt': {}, 'services': services,
                'engines': [] if front else [
                    {'id': 'llama_cpp', 'installed': True, 'available': True, 'enabled': True},
                    {'id': 'strata', 'installed': True, 'available': False, 'enabled': False},
                    {'id': 'audiocpp', 'installed': False, 'available': False, 'enabled': False}]}

    monkeypatch.setattr(components, 'here', inventory)


@pytest.fixture
def control_server(fleet, desk_with_machine, monkeypatch, component_reports):
    monkeypatch.setattr('loadcoach.machine_identity.fingerprint', lambda: HOST)
    rows, _ = fleet
    rows[0]['loaded'] = [{'model': 'test-model', 'machine': 'compute', 'state': 'ready'}]
    server, compute, machine, users, asked = desk_with_machine
    users.change('jordan', own={'add': ['front-wake']})
    sign_in(server, 'jordan')
    return server, compute, machine, asked


def test_component_pills_use_only_this_hosts_installed_components():
    host = {'machines': ['compute', 'cpu']}
    services = [{'id': 'loadcoach', 'installed': True, 'state': 'running'},
                {'id': 'docker', 'installed': True, 'state': 'running'},
                {'id': 'voice', 'installed': False, 'state': 'stopped'}]
    report = {'nodes': [
        {'name': 'front', 'answering': True, 'services': [{'id': 'turnstile', 'installed': True, 'state': 'running'}]},
        {'name': 'compute', 'answering': True, 'with_front': True, 'services': services, 'engines': [
            {'id': 'llama_cpp', 'installed': True, 'available': True, 'enabled': True},
            {'id': 'strata', 'installed': False, 'available': False, 'enabled': False}]},
        {'name': 'cpu', 'answering': True, 'services': services},
        {'name': 'other-host', 'answering': True, 'services': [{'id': 'voice', 'installed': True, 'state': 'running'}]}]}
    pills = component_pills(host, report)
    assert [(row['id'], row['label']) for row in pills] == [
        ('loadcoach', 'Running'), ('llama_cpp', 'Ready'), ('turnstile', 'Running')]
    report['nodes'][2]['services'] = [{'id': 'loadcoach', 'installed': True, 'state': 'stopped'}]
    names = [row['name'] for row in component_pills(host, report) if row['id'] == 'loadcoach']
    assert names == ['loadcoach at compute', 'loadcoach at cpu']
    assert component_pills({'machines': ['offline']}, {'nodes': [{'name': 'offline', 'answering': False}]}) is None


def test_host_actions_return_to_telemetry_and_refuse_another_physical_host(control_server):
    server, _, _, asked = control_server
    destination = '/telemetry/' + HOST + '?hours=6&gpu=2'
    done = server.post('/machine/services/loadcoach/restart', data={'return_to': destination, 'node': 'compute'}, follow_redirects=False)
    assert done.status_code == 303 and done.headers['location'].startswith(destination + '&said=')
    assert '--user restart loadcoach.service' in asked.read_text()
    before = asked.read_text().count('--user restart loadcoach.service')
    refused = server.post('/machine/services/loadcoach/restart',
                          data={'return_to': '/telemetry/' + 'b' * 64, 'node': 'compute'}, follow_redirects=False)
    assert refused.status_code == 303 and 'failed=1' in refused.headers['location']  # back to the React page, which shows why
    assert 'could not verify this physical host' in unquote(refused.headers['location'])
    assert asked.read_text().count('--user restart loadcoach.service') == before
    sign_in(server, 'pat')
    denied = server.post('/machine/services/loadcoach/restart', data={'return_to': destination, 'node': 'compute'})
    assert denied.status_code == 403 and 'Service actions require restart-services.' in denied.text
    assert asked.read_text().count('--user restart loadcoach.service') == before


def test_host_power_and_spotter_failure_stay_on_the_selected_host(control_server):
    server, compute, machine, asked = control_server
    destination = '/telemetry/' + HOST
    wrong_host = server.post('/machine/power/off', data={'return_to': '/telemetry/' + 'b' * 64, 'node': 'compute'}, follow_redirects=False)
    assert wrong_host.status_code == 303 and 'could not verify this physical host' in unquote(wrong_host.headers['location'])
    assert 'poweroff' not in asked.read_text()
    compute.off = True
    result = server.post('/machine/power/sleep', data={'return_to': destination, 'force': 'on', 'node': 'compute'}, follow_redirects=False)
    assert result.status_code == 303 and result.headers['location'].startswith(destination + '?said=')
    machine.off = True
    unavailable = telemetry(server, HOST)
    assert unavailable['host']['loaded'][0]['model'] == 'test-model' and unavailable['may_wake']


def test_inventory_freshness_zero_and_unknown_are_distinct(fleet):
    rows, _ = fleet
    views = hosts_view(rows, 10)
    online = next(host for host in views if host['hostname'] == 'atlas')
    offline = next(host for host in views if host['hostname'] == 'offline')
    assert [gpu['card'] for gpu in online['gpus']] == [0, 2]
    assert online['gpus'][0]['load'] == 0
    assert online['uptime'] == 90061
    assert offline['uptime'] is None
    assert offline['cpu'] is None and offline['gpus'][0]['memory_used'] is None
    assert offline['gpus'][0]['memory_total'] == 8 * 2**30
    summary = fleet_summary(views)
    assert summary == dict(total=3, reporting=2, gpus=4, vram=32 * 2**30, partial=False, attention=1)
    assert rows[1]['telemetry']['cards'][0]['memory_used'] == 2**30  # presentation never mutates cached telemetry
    stale = hosts_view([{**rows[0], 'age': 31}], 10)[0]
    assert not stale['fresh'] and stale['label'] == 'Stale' and stale['cpu'] is None


@pytest.mark.parametrize('uptime', [None, -1, float('nan'), float('inf'), '90061'])
def test_unknown_uptime_stays_unknown(fleet, uptime):
    rows, _ = fleet
    rows[0]['telemetry']['up_for'] = uptime
    host = hosts_view(rows, 10)[0]
    assert host['uptime'] is None


def test_history_only_devices_and_heat_thresholds(fleet):
    rows, _ = fleet
    host = hosts_view([rows[0]], 10)[0]
    groups = history_groups(host, {'series': {'GPU 7 load': [0, None, 100], 'GPU 0 temperature': [40, 80],
                                                    'free on /models': [90 * 2**30, None, 20 * 2**30]}}, chart)
    assert [gpu['card'] for gpu in host['gpus']] == [0, 2, 7]
    gpu7 = next(group for group in groups if group['id'] == 'gpu-7')['charts'][1]
    assert gpu7['told']['values'] == [0, None, 100] and gpu7['told']['heat'] == [0, 100]
    temp = next(group for group in groups if group['id'] == 'gpu-0')['charts'][2]
    assert temp['told']['heat'] == [45, 85]
    storage = next(group for group in groups if group['id'] == 'storage')['charts'][0]
    assert storage['told']['values'] == [10, None, 80] and storage['told']['heat'] == [0, 100]


def test_retired_addresses_and_the_moved_page(telemetry_server):
    server, _, _ = telemetry_server
    for path in ('/machine', '/machine?part=power', '/static/charts.js', '/static/telemetry-workspace.js'):
        assert server.get(path).status_code == 404, path
    moved = server.get('/machines?node=x', follow_redirects=False)
    assert moved.status_code == 303 and moved.headers['location'] == '/telemetry?node=x'
    assert server.get('/telemetry/not-a-fingerprint').status_code == 404
    assert web_console.moved('/telemetry') and web_console.moved('/telemetry/' + HOST)
    assert not web_console.moved('/telemetry/nodes/compute/wake')


def test_signed_out_api_is_refused(fleet, desk):
    server, _, _ = desk
    assert server.get('/api/v1/telemetry').status_code == 401


def test_the_fleet_loads_no_history_and_a_host_loads_only_its_own(telemetry_server):
    server, (rows, calls), _ = telemetry_server
    fleet = telemetry(server)
    assert not calls and fleet['host'] is None and fleet['history'] is None
    assert [host['hostname'] for host in fleet['hosts']] == ['atlas', 'cpu-only', 'offline']
    assert sum(len(host['gpus']) for host in fleet['hosts']) == 4
    assert fleet['summary'] == dict(total=3, reporting=2, gpus=4, vram=32 * 2**30, partial=False, attention=1)
    assert fleet['hosts'][0]['machine_labels'] == ['compute', 'front_cpu'] and 'telemetry' not in fleet['hosts'][0]
    assert fleet['poll'] == 10 and not fleet['may_wake']
    detail = telemetry(server, HOST, hours='6')
    assert calls[-1][0] == HOST and calls[-1][2] == 21600 and detail['hours'] == 6
    assert detail['host']['hostname'] == 'atlas' and detail['host']['components'] is None
    groups = {group['id']: group for group in detail['history']['groups']}
    assert list(groups) == ['processor', 'gpu-0', 'gpu-2', 'storage']
    assert groups['gpu-2']['charts'][1]['told']['heat'] == [0, 100]
    assert server.get('/api/v1/telemetry', params={'identity': 'f' * 64}).status_code == 404
    assert server.get('/api/v1/telemetry', params={'identity': '../x'}).status_code == 404
    sign_in(server, 'wanda')
    assert telemetry(server, HOST)['may_wake']
    assert rows[0]['state'] == 'ready'  # reads only: nothing was powered


@pytest.mark.parametrize('hours,expected', [('nan', 3600), ('inf', 3600), ('10000', 672 * 3600), ('-10', 60)])
def test_history_ranges_are_finite_and_bounded(telemetry_server, hours, expected):
    server, (_, calls), _ = telemetry_server
    telemetry(server, HOST, hours=hours)
    assert calls[-1][2] == expected


def test_until_is_an_instant(telemetry_server):
    from datetime import datetime
    server, (_, calls), _ = telemetry_server
    answer = telemetry(server, HOST, until='2026-10-30T12:00:00Z')
    assert calls[-1][1] == datetime.fromisoformat('2026-10-30T12:00:00+00:00').timestamp()
    assert answer['until'] == '2026-10-30T12:00:00Z'
    assert telemetry(server, HOST)['until'] == ''


def test_components_uptime_models_and_wake_for_the_chosen_host(control_server):
    server, compute, _, _ = control_server
    detail = telemetry(server, HOST)
    host = detail['host']
    assert host['uptime'] > 0 and detail['may_wake']  # Spotter's uptime for exactly this host
    assert host['loaded'] == [{'model': 'test-model', 'machine': 'compute', 'state': 'ready'}]
    labels = {(row['name'], row['label']) for row in host['components']}
    assert {('loadcoach', 'Running'), ('voice', 'Stopped'), ('spotter', 'Failed'), ('llama.cpp', 'Ready'), ('Strata', 'Turned off')} <= labels
    assert not {row['id'] for row in host['components']} & {'docker', 'audiocpp', 'missing'}
    offline = telemetry(server, 'b' * 64)['host']
    assert offline['uptime'] is None and offline['components'] is None
    compute.off = True
    assert telemetry(server, HOST)['host']['loaded'][0]['model'] == 'test-model'
    sign_in(server, 'pat')
    restricted = telemetry(server, HOST)
    assert restricted['host']['components'] is None and not restricted['may_wake']


def test_a_wake_returns_to_the_host_with_its_range(control_server):
    server, _, _, _ = control_server
    done = server.post('/telemetry/nodes/compute/wake', data={'return_to': f'/telemetry/{HOST}?hours=6&said=old'}, follow_redirects=False)
    assert done.status_code == 303
    path, _, query = done.headers['location'].partition('?')
    assert path == '/telemetry/' + HOST and query.startswith('hours=6&') and query.count('said=') == 1 and 'old' not in query
    away = server.post('/telemetry/nodes/compute/wake', data={'return_to': 'https://elsewhere.test/'}, follow_redirects=False)
    assert away.headers['location'].startswith('/telemetry?')


@built
def test_the_workspace_in_a_browser(telemetry_server, tmp_path):
    from test_console_browser import browser_context, playwright
    server, _, _ = telemetry_server
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        errors = []; page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto('http://console.test/telemetry')
        playwright.expect(page.locator('#host-grid [data-device]')).to_have_count(4)
        page.screenshot(path=str(tmp_path / 'telemetry-overview.png'), full_page=True, animations='disabled')
        before = page.locator('#fleet-totals').inner_text()
        page.get_by_role('link', name='Inspect atlas GPU 2', exact=True).click()
        playwright.expect(page.locator('#host-title')).to_have_text('atlas')
        playwright.expect(page).to_have_url(re.compile('/telemetry/' + HOST + r'\?gpu=2$'))
        playwright.expect(page.get_by_role('tab', name='GPU 2', exact=True)).to_have_attribute('aria-selected', 'true')
        assert page.locator('#fleet-totals').inner_text() == before
        page.get_by_role('button', name='Load', exact=True).click()
        chart = page.locator('#graph-grid svg')
        assert chart.locator('linearGradient').get_attribute('data-heat') == '0,100'
        # Sparse history is one continuous line, not isolated dots: a move, then a line to each later reading.
        assert re.fullmatch(r'M\S+ \S+ L\S+ \S+ L\S+ \S+', chart.locator('[data-line]').get_attribute('d'))
        chart.scroll_into_view_if_needed()
        box = chart.bounding_box()
        page.mouse.move(box['x'] + box['width'] * 0.6, box['y'] + box['height'] / 2)
        playwright.expect(page.locator('[data-readout]')).to_contain_text('UTC')
        page.mouse.move(box['x'] + box['width'] * 0.3, box['y'] + box['height'] / 2)
        page.mouse.down(); page.mouse.move(box['x'] + box['width'] * 0.7, box['y'] + box['height'] / 2, steps=5); page.mouse.up()
        zoom = chart.get_attribute('data-zoom')
        assert zoom != '0,100'
        page.get_by_role('button', name='Refresh', exact=True).click()
        playwright.expect(page.get_by_role('button', name='Load', exact=True)).to_have_attribute('aria-pressed', 'true')
        assert chart.get_attribute('data-zoom') == zoom
        page.get_by_role('button', name='Expand Load', exact=True).click()
        dialog = page.get_by_role('dialog')
        playwright.expect(dialog).to_be_visible()
        assert dialog.locator('linearGradient').get_attribute('data-heat') == '0,100'
        page.keyboard.press('Escape')
        playwright.expect(dialog).to_be_hidden()
        page.get_by_role('button', name='Reset zoom', exact=True).click()
        assert chart.get_attribute('data-zoom') == '0,100'
        page.get_by_role('tab', name='Compare GPUs', exact=True).click()
        playwright.expect(page.locator('[data-legend] li')).to_have_text(['GPU 0', 'GPU 2'])
        page.locator('#history-preset').select_option('24')
        playwright.expect(page).to_have_url(re.compile(r'hours=24'))
        playwright.expect(page.locator('#hours')).to_have_value('24')
        page.get_by_role('tab', name='GPU 2', exact=True).click()
        page.get_by_role('button', name='Fan', exact=True).click()
        playwright.expect(page.locator('[data-no-history]')).to_be_visible()
        page.locator('#host-list a').filter(has_text='cpu-only').click()
        playwright.expect(page.locator('#host-title')).to_have_text('cpu-only')
        page.get_by_role('tab', name='Processor & memory', exact=True).click()
        page.get_by_role('button', name='Processor temperature', exact=True).click()
        playwright.expect(page.locator('[data-current]')).to_have_text('—')
        page.locator('#host-list a').filter(has_text='offline').click()
        playwright.expect(page.locator('#host-totals')).to_contain_text('—')
        page.go_back()
        playwright.expect(page.locator('#host-title')).to_have_text('cpu-only')
        page.reload()
        playwright.expect(page.locator('#host-title')).to_have_text('cpu-only')
        for width in (1600, 1440, 900, 390, 320):
            page.set_viewport_size({'width': width, 'height': 1000})
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), width
        page.screenshot(path=str(tmp_path / 'telemetry-host.png'), full_page=True, animations='disabled')
        assert not errors
        browser.close()


@built
@pytest.mark.parametrize('zone,hour', [('America/Vancouver', '00:12'), ('Asia/Tokyo', '16:12')])
def test_chart_times_are_in_the_device_zone_with_utc_beside(telemetry_server, zone, hour):
    from test_console_browser import playwright, serve_browser_request
    server, _, _ = telemetry_server
    with playwright.sync_playwright() as engine:
        browser = engine.chromium.launch(headless=True, args=['--disable-gpu'])
        context = browser.new_context(timezone_id=zone, locale='en-GB', viewport={'width': 1440, 'height': 1000})
        context.route('http://console.test/**', lambda route: serve_browser_request(server, 'http://console.test', route))
        page = context.new_page()
        page.goto('http://console.test/telemetry/' + HOST + '?hours=24&until=2026-10-30T12:00:00Z')
        playwright.expect(page.locator('#chart-context')).to_contain_text(zone)
        page.locator('#graph-grid svg').scroll_into_view_if_needed()
        box = page.locator('#graph-grid svg').bounding_box()
        page.mouse.move(box['x'] + box['width'] - 14, box['y'] + box['height'] / 2)
        readout = page.locator('[data-readout]')
        playwright.expect(readout).to_contain_text(hour)
        playwright.expect(readout).to_contain_text('07:12:00 UTC')  # the last of five steps across the day before noon UTC
        browser.close()


@built
def test_inventory_and_wake_fit_narrow_layouts(control_server):
    from test_console_browser import browser_context, playwright
    server, _, _, _ = control_server
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        page.goto('http://console.test/telemetry/' + HOST)
        column = page.locator('#host-inventory')
        wake = column.get_by_role('button', name='Wake compute', exact=True)
        playwright.expect(wake).to_be_disabled()  # Wake-on-LAN is not configured for this fixture's node
        assert column.locator('[title="Configure Wake-on-LAN for this node"]').count() == 2
        playwright.expect(column.locator('[data-component=llama_cpp]')).to_have_text('llama.cpp · Ready')
        assert page.get_by_role('button', name='Restart loadcoach', exact=True).count() == 0
        positions = [page.locator(selector).bounding_box() for selector in ('#host-title', '#host-subtitle', '#host-uptime')]
        assert max(box['y'] for box in positions) < min(box['y'] + box['height'] for box in positions)
        assert column.locator('.host-models').bounding_box()['y'] < column.get_by_role('heading', name='Device capacity').bounding_box()['y']
        for width in (1440, 1024, 390, 320):
            page.set_viewport_size({'width': width, 'height': 1000})
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), width
            playwright.expect(page.locator('#host-totals')).to_contain_text(re.compile(r'Memory used of 32\.0 GB'))
        browser.close()


@built
def test_a_failed_refresh_keeps_the_snapshot_and_recovers(telemetry_server):
    from test_console_browser import browser_context, playwright
    server, _, _ = telemetry_server
    failure = [False]

    def capture(route, path):
        if failure[0] and path.startswith('/api/v1/telemetry'):
            route.fulfill(status=500, content_type='application/json', body='{"error":{"code":"internal","message":"Down."}}')
            return True
        return False
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server, capture=capture)
        page.goto('http://console.test/telemetry/' + HOST)
        playwright.expect(page.locator('#host-title')).to_have_text('atlas')
        before = page.locator('#host-totals').inner_text()
        failure[0] = True
        page.get_by_role('button', name='Refresh', exact=True).click()
        playwright.expect(page.locator('#telemetry-refresh-error')).to_be_visible()
        assert page.locator('#host-totals').inner_text() == before
        failure[0] = False
        page.get_by_role('button', name='Refresh', exact=True).click()
        playwright.expect(page.locator('#telemetry-refresh-error')).to_be_hidden()
        browser.close()


@built
def test_empty_unknown_and_large_fleets(telemetry_server):
    from test_console_browser import browser_context, playwright
    server, (rows, _), _ = telemetry_server
    original = copy.deepcopy(rows[0])
    rows.clear()
    assert telemetry(server)['hosts'] == []
    rows.append({**copy.deepcopy(original), 'fingerprint': None, 'hostname': '<unknown>', 'state': 'unknown', 'age': None, 'telemetry': None})
    unknown = hosts_view(rows, 10)[0]
    answer = telemetry(server, unknown['identity'])
    assert answer['host']['hostname'] == '<unknown>' and answer['summary']['partial'] is True
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        page.goto('http://console.test' + unknown['href'])
        playwright.expect(page.locator('#host-title')).to_have_text('<unknown>')
        playwright.expect(page.locator('#host-inventory')).to_contain_text('Device inventory unavailable')
        rows[:] = [{**copy.deepcopy(original), 'fingerprint': f'{index:064x}', 'hostname': f'worker-{index:02}'} for index in range(48)]
        page.goto('http://console.test/telemetry')
        playwright.expect(page.locator('#host-grid [data-device]')).to_have_count(96)
        assert page.locator('#host-grid [data-device]').evaluate_all('rows => new Set(rows.map(row => row.dataset.device)).size') == 96
        page.set_viewport_size({'width': 390, 'height': 1000})
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        browser.close()
