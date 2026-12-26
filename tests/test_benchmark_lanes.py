"""Live benchmark setup preserves node scope, drafts, evidence and batch outcomes."""

import json

import pytest
from starlette.responses import JSONResponse
from starlette.routing import request_response

from loadcoach.models import Models
from test_weightroom import desk, sign_in  # noqa: F401
from weightroom.benchmark_views import run_lanes, history_page


@pytest.fixture
def fleet(desk, tmp_path, monkeypatch):
    server, switch, users = desk
    library = Models(str(tmp_path / 'loadcoach.db'))
    for name in ('local-model', 'private-model'):
        library.put(name, {'flags': {'model': str(tmp_path / (name + '.gguf')), 'ctx-size': 8192}})
    state = {'detail_error': False, 'empty': False}
    route = next(route for route in server.app.state.benchmarks.routes if route.path == '/benchmarks' and 'GET' in route.methods)
    original = route.endpoint

    async def listing(request):
        answer = await original(request)
        if answer.status_code != 200:
            return answer
        data = json.loads(answer.body)
        data['catalogue']['available_machines'] = ['compute', 'rig', 'empty']
        data['catalogue']['unavailable_machines'] = ['offline']
        for model in data['catalogue']['data']:
            model['locations'] = [{**model, 'machine': machine} for machine in ('compute', 'rig')]
        if state['empty']:
            data['catalogue']['data'] = []
        return JSONResponse(data)

    monkeypatch.setattr(route, 'app', request_response(listing))
    inventory_route = next(route for route in switch.front.routes if route.path == '/turnstile/machines')
    original_inventory = inventory_route.endpoint

    async def inventory(request):
        response = await original_inventory(request)
        if response.status_code != 200:
            return response
        return JSONResponse({'machines': [{'name': name, 'accepting_work': name != 'disabled', 'state': 'ready'}
                                          for name in ('compute', 'rig', 'empty', 'offline', 'disabled')],
                             'models': [{'id': 'monitor-only-private-model'}]})

    monkeypatch.setattr(inventory_route, 'app', request_response(inventory))
    detail_route = next(route for route in server.app.state.benchmarks.routes if route.path == '/benchmarks/{number}')
    original_detail = detail_route.endpoint

    async def detail(request):
        return JSONResponse({'error': {'message': 'Temporarily unavailable'}}, status_code=503) if state['detail_error'] else await original_detail(request)

    monkeypatch.setattr(detail_route, 'app', request_response(detail))
    sign_in(server, 'jordan')
    return server, library, users, state


def runs(server, **params):
    """The Runs page's data, as the React page reads it."""
    response = server.get('/api/v1/benchmarks/runs', params=params)
    assert response.status_code == 200, response.text
    return response.json()


def test_inventory_keeps_empty_offline_disabled_and_front_nodes_without_leaking_models(fleet):
    server, _, users, state = fleet
    users.change('pat', own={'models': ['local-model']})
    sign_in(server, 'pat')
    assert server.get('/benchmarks/runs?benchmark=extraction').status_code == 200
    data = runs(server, benchmark='extraction')
    expected = {'front', 'compute', 'rig', 'empty', 'offline', 'disabled'}
    assert {node['name'] for node in data['nodes']} == expected
    assert {node['name'] for node in data['workspace']['nodes']} == expected
    assert 'private-model' not in json.dumps(data) and 'monitor-only' not in json.dumps(data)
    targets = [target for model in data['workspace']['models'] for target in model['targets']]
    assert {target['target']['machine'] for target in targets} == {'compute', 'rig'}
    assert all(target['reason'] for target in targets)  # pat may not run benchmarks
    state['empty'] = True
    empty = runs(server)
    assert empty['workspace']['models'] == [] and len(empty['workspace']['nodes']) == 6


def test_malformed_targets_never_reach_submission_or_fall_back_to_models(fleet, monkeypatch):
    server, _, _, _ = fleet
    route = next(route for route in server.app.state.benchmarks.routes if route.path == '/benchmarks' and 'POST' in route.methods)
    calls = []

    async def submit(request):
        calls.append(await request.json())
        return JSONResponse({'runs': []}, status_code=202)

    monkeypatch.setattr(route, 'app', request_response(submit))
    for invalid in ('invalid JSON', '[]', 'null', '{"model":"local-model","machine":4}'):
        response = server.post('/benchmarks/runs', data={'benchmark': 'load', 'run-target': [json.dumps({'model': 'local-model', 'machine': 'compute'}), invalid], 'run-model': 'local-model'})
        assert response.url.path == '/benchmarks/runs' and response.url.params['failed'] == '1'
        assert 'No runs were submitted.' in response.url.params['said'] and response.url.params['benchmark'] == 'load'
    assert calls == []


def test_page_reports_partial_deduplicated_and_pending_batches(fleet, monkeypatch):
    server, _, _, _ = fleet
    route = next(route for route in server.app.state.benchmarks.routes if route.path == '/benchmarks' and 'POST' in route.methods)
    result = {'runs': ['accepted'], 'errors': [{'model': 'local-model', 'machine': 'rig', 'message': 'Node refused'}]}

    async def submit(request):
        return JSONResponse(result, status_code=207)

    monkeypatch.setattr(route, 'app', request_response(submit))
    form = {'benchmark': 'load', 'run-target': json.dumps({'model': 'local-model', 'machine': 'compute'})}
    response = server.post('/benchmarks/runs', data=form)
    said = response.url.params['said']
    assert response.status_code == 200 and response.url.params['partial'] == '1'
    assert 'Queued 1 run.' in said and 'local-model at rig: Node refused' in said
    result.clear(); result.update({'runs': [], 'active': [{'run': 'accepted'}], 'pending': [{'run': 'pending'}]})
    said = server.post('/benchmarks/runs', data=form).url.params['said']
    assert 'Queued 0 runs.' in said and '1 already queued or running' in said and '1 task acknowledgements pending' in said


def test_live_detail_outage_keeps_running_summary_queue_and_setup(fleet):
    server, library, _, state = fleet
    store = server.app.state.benchmarks.state.store
    number = store.create('jordan', 'local-model', 'load', library.identity('local-model'), location='rig')
    store.activate(number, {'fingerprint': 'recorded', 'subject': {}, 'environment': {}})
    store.state(number, 'running')
    state['detail_error'] = True
    work = runs(server)['workspace']
    assert [(item['run']['id'], item['live']) for item in work['running']] == [(number, None)]
    assert work['queue'] == [] and work['models']


def test_history_filters_and_lane_evidence_are_node_specific():
    catalogue = {'available_machines': ['one', 'two'], 'data': []}
    model = {'id': 'same', 'locations': [{'machine': node} for node in ('one', 'two')]}
    results = {('same', node, 'load'): {'id': node, 'score': score, 'current_fingerprint': True} for node, score in [('one', 1), ('two', 2)]}
    lanes = run_lanes(catalogue, {}, [model], {'id': 'load', 'enabled': True}, [], results, {}, True)
    assert [(lane['name'], lane['choices'][0]['result']['score']) for lane in lanes if lane['choices']] == [('one', 1), ('two', 2)]
    runs = [{'model': 'same', 'id': node, 'state': state, 'location': node, 'benchmark': 'load'}
            for node, state in [('one', 'completed'), ('two', 'failed')]]
    page = history_page(runs, {'history_node': 'two', 'outcome': 'failed', 'q': 'same'})
    assert page['total'] == 1 and page['all_total'] == 2 and page['items'][0]['id'] == 'two'


def test_browser_lanes_review_polling_filters_and_narrow_layouts(fleet, monkeypatch, tmp_path):
    playwright = pytest.importorskip('playwright.sync_api')
    from test_console_browser import browser_context
    server, _, _, _ = fleet
    route = next(route for route in server.app.state.benchmarks.routes if route.path == '/benchmarks' and 'POST' in route.methods)
    submitted = []

    async def submit(request):
        submitted.append(await request.json())
        return JSONResponse({'runs': ['sample-receipt']}, status_code=202)

    monkeypatch.setattr(route, 'app', request_response(submit))
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        errors = []; page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto('http://console.test/benchmarks/runs?benchmark=load')
        for theme in ('light', 'dark'):
            page.emulate_media(color_scheme=theme)
            for width in (1440, 390, 320):
                page.set_viewport_size({'width': width, 'height': 1000})
                for node in ('front', 'compute', 'rig', 'empty', 'offline', 'disabled'):
                    playwright.expect(page.locator(f'[data-machine-lane="{node}"]')).to_be_visible()
                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), (width, theme)
                assert page.evaluate("() => { const ids = [...document.querySelectorAll('[id]')].map(el => el.id); return ids.length === new Set(ids).size; }")
        page.set_viewport_size({'width': 1440, 'height': 1000})
        page.get_by_label('Find a model').fill('local')
        page.get_by_role('checkbox', name='Select all models on compute', exact=True).check()
        box = page.get_by_role('checkbox', name='Select local-model at compute', exact=True)
        playwright.expect(box).to_be_checked()
        playwright.expect(page.locator('[data-selected-count]')).to_have_text('1 run selected')
        # Each benchmark keeps the batch being built for it.
        page.select_option('#benchmark', 'extraction')
        playwright.expect(page.locator('[data-selected-count]')).to_have_text('0 runs selected')
        page.select_option('#benchmark', 'load')
        playwright.expect(page.locator('#benchmark')).to_have_value('load')
        playwright.expect(box).to_be_checked()
        page.locator('[data-queue-selected]').click()
        playwright.expect(page.get_by_role('table', name='Exact run targets').locator('tbody tr')).to_have_count(1)
        assert submitted == []
        page.keyboard.press('Escape')
        # Refreshes (every two seconds) keep the batch and an unsent history search.
        page.locator('#history-search').fill('not yet submitted')
        page.wait_for_timeout(2500)
        playwright.expect(box).to_be_checked()
        playwright.expect(page.locator('#history-search')).to_have_value('not yet submitted')
        page.get_by_role('button', name='Filter history', exact=True).click()
        playwright.expect(page.locator('[data-history-count]')).to_contain_text('0 matching')
        assert 'q=not+yet+submitted' in page.url
        playwright.expect(page.locator('#history-search')).to_have_value('not yet submitted')
        playwright.expect(box).to_be_checked()
        page.locator('[data-queue-selected]').click()
        page.locator('[data-confirm-batch]').click()
        playwright.expect(page.locator('[data-said]')).to_contain_text('Queued 1 run.')
        assert submitted == [{'benchmark': 'load', 'targets': [{'model': 'local-model', 'machine': 'compute'}]}]
        page.screenshot(path=str(tmp_path / 'machine-lanes.png'), full_page=True)
        assert not errors
        browser.close()


@pytest.mark.parametrize('model_count', (15, 30))
def test_run_studio_bounds_large_catalogues_and_reviews_hidden_targets(fleet, monkeypatch, tmp_path, model_count):
    playwright = pytest.importorskip('playwright.sync_api')
    from test_console_browser import browser_context
    server, library, _, _ = fleet
    for name in ('local-model', 'private-model'):
        library.remove(name)
    names = [f'studio-model-{index:02d}-a-long-name-for-a-quantized-language-model' for index in range(model_count)]
    for name in names:
        library.put(name, {'flags': {'model': str(tmp_path / (name + '.gguf')), 'ctx-size': 8192}})
    store = server.app.state.benchmarks.state.store
    for index in range(13):
        number = store.create('jordan', names[2], 'load', library.identity(names[2]), location='compute' if index == 0 else 'rig')
        store.activate(number, {'fingerprint': 'recorded', 'subject': {}, 'environment': {}})
        if index == 0:
            store.state(number, 'running')
    route = next(route for route in server.app.state.benchmarks.routes if route.path == '/benchmarks' and 'POST' in route.methods)
    submitted = []

    async def submit(request):
        submitted.append(await request.json())
        return JSONResponse({'runs': ['reviewed-batch']}, status_code=202)

    monkeypatch.setattr(route, 'app', request_response(submit))
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        errors = []; page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto('http://console.test/benchmarks/runs?benchmark=load')
        playwright.expect(page.locator('[data-model-row]')).to_have_count(model_count)
        playwright.expect(page.locator('[data-target-choice] input')).to_have_count(model_count * 2)
        queue = page.get_by_role('region', name='Benchmark queue')
        for theme in ('light', 'dark'):
            page.emulate_media(color_scheme=theme)
            for width in (1440, 1024, 390, 320):
                page.set_viewport_size({'width': width, 'height': 1000})
                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), (model_count, theme, width)
                assert page.locator('#benchmark-models').evaluate('(el) => el.clientHeight <= 482 && el.scrollHeight > el.clientHeight')
                assert queue.evaluate('(el) => el.clientHeight <= 422 && el.scrollHeight > el.clientHeight')
                for node in ('front', 'compute', 'rig', 'empty', 'offline', 'disabled'):
                    playwright.expect(page.locator(f'[data-benchmark-node="{node}"]')).to_be_visible()
                    playwright.expect(page.locator(f'[data-machine-lane="{node}"]')).to_be_visible()
                if width == 1440:
                    setup = page.locator('#benchmark-choice').bounding_box()
                    monitor = page.locator('aside[aria-label="Running benchmarks and queue"]').bounding_box()
                    assert setup['x'] + setup['width'] <= monitor['x'] + 1
                    assert abs(setup['y'] - monitor['y']) <= 1
                    assert page.locator('[data-model-row]').first.evaluate('(el) => el.getBoundingClientRect().height') <= 100
                page.screenshot(path=str(tmp_path / f'studio-{model_count}-{theme}-{width}.png'), full_page=True)
        page.set_viewport_size({'width': 1440, 'height': 1000})
        page.locator('#benchmark-models').evaluate('(el) => { el.scrollTop = 200; }')
        page.wait_for_function("""() => {
            const list = document.querySelector('#benchmark-models');
            return Math.abs(list.querySelector('thead').getBoundingClientRect().top - list.getBoundingClientRect().top) <= 1;
        }""")
        page.get_by_role('checkbox', name=f'Select {names[0]} at rig', exact=True).check()
        first = page.get_by_role('checkbox', name=f'Select eligible nodes for {names[0]}', exact=True)
        assert first.evaluate('(el) => el.indeterminate')
        first.check()
        playwright.expect(page.locator('[data-selected-count]')).to_have_text('2 runs selected')
        page.get_by_label('Find a model').fill('no matching model')
        playwright.expect(page.get_by_text('No models match this search.')).to_be_visible()
        visible = page.get_by_role('checkbox', name='Select all visible models', exact=True)
        playwright.expect(visible).to_be_disabled()
        playwright.expect(page.locator('[data-selection-note]')).to_contain_text('2 selected outside this search')
        page.get_by_label('Find a model').fill(names[-1])
        playwright.expect(page.locator('[data-model-count]')).to_have_text(f'1 of {model_count} models')
        playwright.expect(page.locator('[data-machine-lane="compute"] [data-node-count]')).to_have_text('1')
        visible.check()
        page.get_by_role('checkbox', name='Select all models on compute', exact=True).uncheck()
        playwright.expect(page.locator('[data-selected-count]')).to_have_text('3 runs selected')
        page.locator('[data-queue-selected]').click()
        playwright.expect(page.get_by_role('table', name='Exact run targets').locator('tbody tr')).to_have_count(3)
        assert submitted == []
        page.locator('[data-confirm-batch]').click()
        playwright.expect(page.locator('[data-said]')).to_contain_text('Queued 1 run.')
        assert submitted == [{'benchmark': 'load', 'targets': [
            {'model': names[0], 'machine': 'compute'}, {'model': names[0], 'machine': 'rig'},
            {'model': names[-1], 'machine': 'rig'}]}]
        assert not errors
        browser.close()
