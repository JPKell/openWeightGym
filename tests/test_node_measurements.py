"""Live fleet matrix: complete topology, exact location evidence and bounded browsing."""

import json
from pathlib import Path

import pytest
from starlette.responses import JSONResponse
from starlette.routing import request_response

from test_benchmark_lanes import fleet  # noqa: F401
from test_weightroom import desk, sign_in  # noqa: F401
from weightroom.benchmark_views import measurement_matrix


def measurements(server, **params):
    """The Node measurements page's data, as the React page reads it."""
    response = server.get('/api/v1/benchmarks/node-measurements', params=params)
    assert response.status_code == 200, response.text
    return response.json()


def test_measurements_keep_compute_nodes_across_types_without_private_model_metadata(fleet):
    server, _, users, state = fleet
    users.change('pat', own={'models': ['local-model']})
    sign_in(server, 'pat')
    expected = ['compute', 'rig', 'empty', 'offline', 'disabled']
    for kind in ('llm', 'embedding', 'image', 'audio'):
        assert server.get('/benchmarks/node-measurements', params={'kind': kind, 'benchmark': 'load'}).status_code == 200
        data = measurements(server, kind=kind, benchmark='load')
        assert [node['id'] for node in data['matrix']['nodes']] == expected
        assert all([cell['node'] for cell in row['cells']] == expected for row in data['matrix']['rows'])
        assert 'private-model' not in json.dumps(data) and 'monitor-only' not in json.dumps(data)
        labels = {node['state_label'] for node in data['matrix']['nodes']}
        assert 'Unreachable' in labels and 'Disabled' in labels
    state['empty'] = True
    data = measurements(server)
    assert len(data['matrix']['nodes']) == 5 and data['matrix']['rows'] == []


def test_matrix_evidence_is_node_specific_and_preserves_missing_zero_failed_and_stale():
    nodes = ['one', 'two', 'offline', 'empty', 'disabled']
    catalogue = {'available_machines': ['one', 'two', 'empty'], 'unavailable_machines': ['offline']}
    inventory = {'machines': [{'name': node, 'accepting_work': node != 'disabled'} for node in nodes]}
    models = [{'id': 'same', 'locations': [{'machine': node, 'enabled': node != 'disabled'} for node in ['one', 'two', 'disabled']]}]
    bench = {'id': 'load', 'score_unit': '1/s', 'green': 'high', 'enabled': True}
    def run(node, seconds, score, **extra):
        return dict(id=node, model='same', benchmark='load', location=node, state='completed',
                    current_fingerprint=True, metrics={'load_seconds': seconds}, score=score, **extra)
    results = {('same', node, 'load'): run(node, seconds, score) for node, seconds, score in [('one', 2, .5), ('two', 8, .125)]}
    matrix = measurement_matrix(catalogue, inventory, models, [bench], bench, [], results)
    cells = {cell['node']: cell for cell in matrix['rows'][0]['cells']}
    assert cells['one']['value'] == 2 and cells['two']['value'] == 8
    assert cells['one']['best_value'] and cells['one']['best_score']
    assert cells['empty']['state'] == 'absent' and cells['offline']['state'] == 'unknown'
    assert cells['disabled']['state'] == 'missing'
    results[('same', 'two', 'load')].update(current_fingerprint=False, score=0)
    failed = dict(id='failure', model='same', benchmark='load', location='disabled', state='failed')
    matrix = measurement_matrix(catalogue, inventory, models, [bench], bench, [failed], results)
    cells = {cell['node']: cell for cell in matrix['rows'][0]['cells']}
    assert cells['two']['score'] == 0 and cells['two']['score_text'] == '0'
    assert cells['two']['state'] == 'stale' and not cells['two']['best_score']
    assert cells['disabled']['state'] == 'failed' and cells['disabled']['value'] is None
    # A successful saved run survives a newer failed attempt on the same node.
    failed.update(location='one')
    matrix = measurement_matrix(catalogue, inventory, models, [bench], bench, [failed], results)
    assert next(cell for cell in matrix['rows'][0]['cells'] if cell['node'] == 'one')['result']['id'] == 'one'


def test_legacy_results_never_migrate_to_another_node():
    bench = {'id': 'context', 'score_unit': 'tokens', 'enabled': True}
    saved = dict(id='legacy', model='same', benchmark='context', state='completed', score=4096,
                 metrics={'max_context_tokens': 4096}, current_fingerprint=True)
    explicit = [{'id': 'same', 'locations': [{'machine': 'rig'}]}]
    matrix = measurement_matrix({}, {}, explicit, [bench], bench, [saved], {})
    assert all(cell['value'] is None for cell in matrix['rows'][0]['cells'])
    implicit = measurement_matrix({}, {}, [{'id': 'same'}], [bench], bench, [saved], {})
    assert next(cell for cell in implicit['rows'][0]['cells'] if cell['node'] == 'compute')['value'] == 4096
    named = {**saved, 'location': 'rig'}
    other = measurement_matrix({}, {}, [{'id': 'same'}], [bench], bench, [named], {('same', 'rig', 'context'): named})
    assert next(cell for cell in other['rows'][0]['cells'] if cell['node'] == 'compute')['value'] is None


def test_front_host_is_not_a_compute_node_without_an_inference_service():
    bench = {'id': 'load', 'score_unit': '1/s', 'enabled': True}
    models = [{'id': 'local'}]
    matrix = measurement_matrix({}, {}, models, [bench], bench, [], {})
    assert [node['id'] for node in matrix['nodes']] == ['compute']
    assert [cell['node'] for cell in matrix['rows'][0]['cells']] == ['compute']
    # A compute service can be registered on the same physical host as control node.
    models[0]['locations'] = [{'machine': 'front'}, {'machine': 'compute'}]
    registered = measurement_matrix({'available_machines': ['front', 'compute']},
                                    {'machines': [{'name': 'front'}, {'name': 'compute'}]},
                                    models, [bench], bench, [], {})
    assert [node['id'] for node in registered['nodes']] == ['front', 'compute']
    assert all(node['state_label'] == 'Ready' for node in registered['nodes'])


def test_inventory_outage_keeps_last_known_topology_and_evidence(fleet, desk, monkeypatch):
    server, _, _, _ = fleet
    measurements(server)
    _, switch, _ = desk
    route = next(route for route in switch.front.routes if route.path == '/turnstile/machines')
    async def unavailable(request):
        return JSONResponse({'error': {'message': 'Unavailable'}}, status_code=503)
    monkeypatch.setattr(route, 'app', request_response(unavailable))
    data = measurements(server)
    assert 'Node inventory could not be refreshed' in data['inventory_warning']
    assert len(data['matrix']['nodes']) == 5


@pytest.mark.parametrize('count', (15, 30))
def test_browser_fleet_matrix_scale_units_and_navigation(fleet, monkeypatch, tmp_path, count):
    playwright = pytest.importorskip('playwright.sync_api')
    from test_console_browser import browser_context
    server, library, _, _ = fleet
    library.remove('local-model'); library.remove('private-model')
    for index in range(count):
        name = f'matrix-model-{index:02d}-with-a-long-quantized-model-name'
        library.put(name, {'flags': {'model': str(tmp_path / f'{index}.gguf'), 'ctx-size': 8192}})
    store = server.app.state.benchmarks.state.store
    # Real retained runs; fingerprints are deliberately historical to test their display.
    name = 'matrix-model-00-with-a-long-quantized-model-name'
    for node, seconds in [('compute', 2), ('rig', 8)]:
        ref = store.create('jordan', name, 'load', library.identity(name), location=node)
        store.activate(ref, {'fingerprint': 'saved', 'subject': {}, 'environment': {}})
        store.keep(ref, 'load', {'success': True, 'context_tokens': 8192, 'load_seconds': seconds}, '', '')
        store.finish(ref, 'completed'); store.synced(ref)
    failed = store.create('jordan', 'matrix-model-01-with-a-long-quantized-model-name', 'load',
                          library.identity('matrix-model-01-with-a-long-quantized-model-name'), location='compute')
    store.finish(failed, 'failed')
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        errors = []; page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto('http://console.test/benchmarks/node-measurements?benchmark=load')
        playwright.expect(page.locator('[data-measurement-row]')).to_have_count(count)
        playwright.expect(page.get_by_role('button', name='Export view')).to_have_count(0)
        nodes = ('compute', 'rig', 'empty', 'offline', 'disabled')
        for theme in ('light', 'dark'):
            page.emulate_media(color_scheme=theme)
            for width in (1440, 1024, 390, 320):
                page.set_viewport_size({'width': width, 'height': 1000})
                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), (count, theme, width)
                assert page.locator('#benchmark-resource-table').evaluate('(el) => el.clientHeight <= 642 && el.scrollHeight > el.clientHeight')
                assert page.locator('#benchmark-models').evaluate('(el) => el.clientHeight <= 450 && el.scrollHeight > el.clientHeight')
                for node in nodes:
                    playwright.expect(page.locator(f'#measurement-nodes a[data-node="{node}"]')).to_be_visible()
        page.set_viewport_size({'width': 1440, 'height': 1000})
        playwright.expect(page.locator('[data-model-row]')).to_have_count(count)
        assert page.evaluate('''() => {
            const ids = [...document.querySelectorAll('[id]')].map(el => el.id);
            return ids.length === new Set(ids).size;
        }''')
        playwright.expect(page.locator('#node-total')).to_contain_text('5')
        playwright.expect(page.locator('#measurement-nodes a[data-node="front"]')).to_have_count(0)
        assert page.locator('#measurement-nodes').bounding_box()['y'] + page.locator('#measurement-nodes').bounding_box()['height'] <= page.locator('nav[aria-label="Model type"]').bounding_box()['y']
        cells = page.locator(f'[data-measurement-row][data-model="{name}"] td')
        playwright.expect(cells.nth(0).locator('strong')).to_have_text('2†')
        playwright.expect(cells.nth(1).locator('strong')).to_have_text('8†')
        page.locator('#matrix-display').select_option('scores')
        playwright.expect(cells.nth(0).locator('strong')).to_have_text('0.5†')
        playwright.expect(cells.nth(1).locator('strong')).to_have_text('0.125†')
        page.reload()
        playwright.expect(page.locator('#matrix-display')).to_have_value('scores')
        page.get_by_role('navigation', name='Resource benchmark').get_by_role('link', name='Context', exact=True).click()
        playwright.expect(page.locator('#benchmark-resource-table caption')).to_have_text('Context by model and compute node')
        playwright.expect(page.locator('#matrix-display')).to_have_value('scores')
        page.get_by_role('navigation', name='Resource benchmark').get_by_role('link', name='Load time', exact=True).click()
        playwright.expect(page.locator('[data-measurement-row]')).to_have_count(count)
        page.locator('[data-matrix-column="1"]').click()
        playwright.expect(page.locator('#measurement-column-1')).to_have_attribute('aria-sort', 'descending')
        assert page.locator('[data-measurement-row]').first.get_attribute('data-model') == name
        page.locator('#measurement-nodes a[data-node="disabled"]').click()
        playwright.expect(page.locator('#measurement-column-4 button')).to_be_focused()
        # Headers and model names stay fixed while browsing the full model inventory.
        page.locator('#benchmark-resource-table').evaluate('(el) => { el.scrollTop = 200; el.scrollLeft = 250; }')
        assert page.locator('#benchmark-resource-table thead th').first.evaluate('(el) => getComputedStyle(el).position') == 'sticky'
        assert page.locator('#benchmark-resource-table tbody th').first.evaluate('(el) => getComputedStyle(el).position') == 'sticky'
        images = Path('data/benchmark-previews'); images.mkdir(parents=True, exist_ok=True)
        page.goto('http://console.test/benchmarks/node-measurements?benchmark=load')
        page.emulate_media(color_scheme='light')
        page.screenshot(path=str(images / f'fleet-matrix-{count}.png'), full_page=True)
        assert not errors
        browser.close()


@pytest.mark.parametrize('kind,benchmark', [('llm', 'load'), ('embedding', 'embedding_load'), ('image', 'load'), ('audio', 'load')])
def test_measurement_batch_and_controls_keep_workspace_context(fleet, monkeypatch, kind, benchmark):
    server, _, _, _ = fleet
    calls = []
    routes = server.app.state.benchmarks.routes
    for path in ('/benchmarks', '/benchmarks/control'):
        route = next(route for route in routes if route.path == path and 'POST' in route.methods)
        async def submit(request):
            calls.append((request.url.path, await request.json()))
            return JSONResponse({'runs': ['accepted']}, status_code=202)
        monkeypatch.setattr(route, 'app', request_response(submit))
    form = {'kind': kind, 'benchmark': benchmark, 'run-target': json.dumps({'model': 'local-model', 'machine': 'rig'})}
    response = server.post('/benchmarks/node-measurements', data=form)
    assert response.status_code == 200 and response.url.params['said'] == 'Queued 1 run.'
    assert response.url.path == '/benchmarks/node-measurements' and response.url.params['kind'] == kind
    assert response.url.params['benchmark'] == benchmark and response.url.fragment == 'measurement-runs'
    assert calls == [('/benchmarks', {'benchmark': benchmark, 'targets': [{'model': 'local-model', 'machine': 'rig'}]})]
    control = server.post('/benchmarks/control', data={'action': 'pause', 'return_page': 'node-measurements', 'kind': kind, 'benchmark': benchmark})
    assert control.url.path == '/benchmarks/node-measurements' and control.url.params['kind'] == kind
    assert control.url.fragment == 'measurement-runs'
    assert calls[-1] == ('/benchmarks/control', {'action': 'pause'})
    invalid = server.post('/benchmarks/node-measurements', data={**form, 'run-target': 'not JSON'})
    assert invalid.url.params['failed'] == '1' and 'No runs were submitted.' in invalid.url.params['said']
    assert invalid.url.params['kind'] == kind and invalid.url.params['benchmark'] == benchmark
    assert len(calls) == 2


def test_measurement_live_monitors_keep_outage_summary_and_scope(fleet):
    server, library, _, state = fleet
    store = server.app.state.benchmarks.state.store
    active = store.create('jordan', 'local-model', 'load', library.identity('local-model'), location='rig')
    store.activate(active, {'fingerprint': 'saved', 'subject': {}, 'environment': {}})
    store.state(active, 'running')
    queued = store.create('jordan', 'private-model', 'load', library.identity('private-model'), location='compute')
    state['detail_error'] = True
    work = measurements(server, benchmark='load')['workspace']
    assert [(item['run']['id'], item['live']) for item in work['running']] == [(active, None)]
    assert queued in [run['id'] for run in work['queue']]
    assert all(run['may_control'] for run in work['queue'] if run['id'] == queued)


def test_measurement_batch_error_keeps_type_and_test(fleet, monkeypatch):
    server, _, _, _ = fleet
    route = next(route for route in server.app.state.benchmarks.routes if route.path == '/benchmarks' and 'POST' in route.methods)
    async def reject(request):
        return JSONResponse({'error': {'message': 'Node unavailable'}}, status_code=503)
    monkeypatch.setattr(route, 'app', request_response(reject))
    response = server.post('/benchmarks/node-measurements', data={'kind': 'embedding', 'benchmark': 'embedding_load', 'run-target': json.dumps({'model': 'local-model', 'machine': 'rig'})})
    assert response.url.params['failed'] == '1' and response.url.params['said'] == 'Node unavailable'
    assert response.url.params['kind'] == 'embedding' and response.url.params['benchmark'] == 'embedding_load'


def test_browser_measurement_run_setup_review_and_live_drafts(fleet, monkeypatch):
    playwright = pytest.importorskip('playwright.sync_api')
    from test_console_browser import browser_context
    server, _, _, _ = fleet
    route = next(route for route in server.app.state.benchmarks.routes if route.path == '/benchmarks' and 'POST' in route.methods)
    submitted = []
    async def submit(request):
        submitted.append(await request.json())
        return JSONResponse({'runs': ['accepted']}, status_code=202)
    monkeypatch.setattr(route, 'app', request_response(submit))
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        errors = []; page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto('http://console.test/benchmarks/node-measurements?benchmark=load')
        page.set_viewport_size({'width': 1440, 'height': 1000})
        page.get_by_role('link', name='Set up runs', exact=True).click()
        assert page.url.endswith('#measurement-runs')
        setup = page.locator('#benchmark-choice').bounding_box()
        monitor = page.locator('aside[aria-label="Running benchmarks and queue"]').bounding_box()
        assert setup['x'] + setup['width'] <= monitor['x'] + 1 and abs(setup['y'] - monitor['y']) <= 1
        assert page.locator('#node-measurements').bounding_box()['y'] < setup['y']
        playwright.expect(page.locator('[data-machine-lane="front"]')).to_have_count(0)
        playwright.expect(page.locator('#outstanding-model')).to_have_count(0)
        assert set(page.locator('#benchmark option').evaluate_all('(els) => els.map(el => el.value)')) == {'context', 'speed', 'load'}
        page.get_by_label('Find a model').fill('local')
        box = page.get_by_role('checkbox', name='Select local-model at rig', exact=True)
        box.check()
        # A refresh (every two seconds) keeps the batch being built and the search.
        page.wait_for_timeout(2500)
        playwright.expect(box).to_be_checked()
        playwright.expect(page.get_by_label('Find a model')).to_have_value('local')
        page.locator('#matrix-display').select_option('scores')
        page.select_option('#benchmark', 'context')
        playwright.expect(page.locator('#benchmark-resource-table caption')).to_contain_text('Context')
        playwright.expect(page.locator('#matrix-display')).to_have_value('scores')
        playwright.expect(page.locator('[data-selected-count]')).to_have_text('0 runs selected')
        page.select_option('#benchmark', 'load')
        playwright.expect(page.locator('#benchmark')).to_have_value('load')
        playwright.expect(box).to_be_checked()
        for width in (390, 320):
            page.set_viewport_size({'width': width, 'height': 1000})
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
            choice = page.locator('#benchmark-choice').bounding_box()
            assert page.locator('aside[aria-label="Running benchmarks and queue"]').bounding_box()['y'] >= choice['y'] + choice['height']
        page.locator('[data-queue-selected]').click()
        playwright.expect(page.get_by_role('table', name='Exact run targets').locator('tbody tr')).to_have_count(1)
        assert submitted == []
        page.locator('[data-confirm-batch]').click()
        playwright.expect(page.locator('[data-said]')).to_contain_text('Queued 1 run.')
        assert '/benchmarks/node-measurements' in page.url and page.url.endswith('#measurement-runs')
        assert 'kind=llm' in page.url and 'benchmark=load' in page.url
        playwright.expect(page.locator('#benchmark')).to_have_value('load')
        assert submitted == [{'benchmark': 'load', 'targets': [{'model': 'local-model', 'machine': 'rig'}]}]
        assert not errors
        browser.close()
