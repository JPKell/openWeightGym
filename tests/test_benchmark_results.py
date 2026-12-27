"""The live Results briefing uses authorised, saved evidence and complete metric tables."""

from pathlib import Path

import pytest

from benchmarks import BENCHMARKS
from loadcoach.models import Models
from weightroom.benchmark_views import metric_sections, results_workspace
from test_weightroom import desk, sign_in  # noqa: F401


def test_rankings_keep_precision_direction_protocols_and_authorised_baselines():
    definition = dict(id='custom_case', name='Custom test', version=2, green='low',
                      score_unit='points', kpis=[('accuracy', 'Correct fields', '%')])
    models = [{'id': name} for name in ('one', 'two', 'old', 'unmeasured')]
    def run(score, version=2, current=True):
        return dict(score=score, version=version, current_fingerprint=current)
    latest = {'one': {'custom_case': run(1.2345)}, 'two': {'custom_case': run(1.2346, current=False)},
              'old': {'custom_case': run(0, version=1)}, 'secret': {'custom_case': run(-1)}}
    view = results_workspace(models, models, [definition], definition, latest, {'baseline': 'two'})
    assert [row['model'] for row in view['leaders']] == ['one', 'two']
    assert view['leaders'][0]['delta'] == pytest.approx(-.0001)
    assert view['scored'] == 3 and view['total'] == 4 and view['review'] == 2
    filtered = results_workspace(models, models, [definition], definition, latest,
                                 {'q': 'one', 'evidence': 'current', 'baseline': 'secret'})
    assert filtered['baseline'] == '' and filtered['models'] == [{'id': 'one'}]
    assert filtered['scored'] == view['scored'] and filtered['model_count'] == 4
    gaps = results_workspace(models, models, [definition], definition, latest, {'evidence': 'gaps'})
    assert gaps['models'] == [{'id': 'unmeasured'}]
    latest['two']['custom_case']['score'] = 1.2345
    tied = results_workspace(models, models, [definition], definition, latest, {})
    assert [row['rank'] for row in tied['leaders']] == [1, 1]


def test_metric_sections_retain_custom_and_dense_registry_fields():
    for benchmark in BENCHMARKS:
        assert [metric for section in metric_sections(benchmark) for metric in section['metrics']] == benchmark['kpis']
    custom = dict(id='custom_case', kpis=[('a', 'A', '%'), ('b', 'B', 'count')])
    assert metric_sections(custom) == [{'name': 'Overall & coverage', 'metrics': custom['kpis']}]


@pytest.fixture
def scored_library(desk, tmp_path):
    server, _, _ = desk
    library = Models(str(tmp_path / 'loadcoach.db'))
    store = server.app.state.benchmarks.state.store
    definition = next(b for b in store.definitions() if b['id'] == 'json_schema')
    ids = {}
    for index, name in enumerate(('alpha-model', 'beta-model', 'unmeasured-model')):
        library.put(name, {'flags': {'model': str(tmp_path / (name + '.gguf')), 'ctx-size': 32768}})
        if name == 'unmeasured-model':
            continue
        number = store.create('jordan', name, 'json_schema', library.identity(name))
        store.activate(number, {'fingerprint': 'recorded-settings',
            'subject': {'protocol': {'version': definition['version']}}, 'environment': {}})
        for mode in ('free', 'forced'):
            for case in range(3):
                correct = 5 if index == 0 or mode == 'forced' else 4
                store.keep(number, f'{mode}-{case}', dict(success=True, decoding=mode, pair=str(case),
                    input_tokens=1024 * (case+1), correct=correct, checks=5, value_checks=3,
                    value_correct=3 if index == 0 or mode == 'forced' else 2,
                    json_valid=True, schema_valid=True, passed=correct == 5, output_tokens=250,
                    request_seconds=6.25 + index, generation_capped=False), '{}', '')
        store.finish(number, 'completed'); store.synced(number)
        ids[name] = number
    sign_in(server, 'jordan')
    return server, ids


def test_live_results_remove_requested_copy_and_keep_saved_metrics(scored_library):
    server, ids = scored_library
    assert server.get('/benchmarks/results').status_code == 200
    results = server.get('/api/v1/benchmarks/results').json()
    assert results['benchmark']['id'] == 'json_schema' and results['kind'] == 'llm'
    labels = [label for _, label, _ in results['benchmark']['kpis']]
    for label in ('Free valid JSON', 'Forced correct checks', 'Executed matched pairs',
                  'Matched forced minus free values', 'Free output tokens / request-second'):
        assert label in labels
    alpha = next(row for row in results['results']['rows'] if row['model'] == 'alpha-model')
    assert alpha['run']['metrics']['free_output_tokens_per_second'] == 40.0  # Actual 750 tokens / 18.75 request seconds.
    assert alpha['run']['id'] == ids['alpha-model'] and alpha['run']['ended'].endswith('+00:00')
    assert results['heatmap']['cells']['alpha-model']['json_schema']['good'] in range(101)
    filtered = server.get('/api/v1/benchmarks/results', params={'q': 'alpha', 'baseline': 'beta-model'}).json()
    assert [row['model'] for row in filtered['results']['rows']] == ['alpha-model']
    assert set(filtered['heatmap']['models']) >= {'alpha-model', 'beta-model', 'unmeasured-model'}
    assert filtered['results']['baseline'] == 'beta-model' and filtered['results']['leaders'][0]['delta'] is not None
    assert server.get('/benchmarks/results', params={'run': ids['alpha-model']}, follow_redirects=False).headers['location'] == '/benchmarks/run/' + ids['alpha-model']


def test_live_filters_sorting_chart_and_dense_columns_in_browser(scored_library):
    engine = pytest.importorskip('playwright.sync_api')
    from test_console_browser import browser_context
    server, ids = scored_library
    with engine.sync_playwright() as playwright:
        browser, page = browser_context(playwright, server)
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto('http://console.test/benchmarks/results')
        engine.expect(page.locator('#benchmark')).to_have_value('json_schema')
        engine.expect(page.locator('#benchmark-results th[data-metric]')).to_have_count(25)
        page.locator('#baseline').select_option('beta-model')
        engine.expect(page.locator('#results-leaderboard [data-baseline]')).to_contain_text('beta-model')
        page.locator('#search-models').fill('alpha')
        engine.expect(page.locator('#benchmark-results tbody tr')).to_have_count(1)
        engine.expect(page.locator('#benchmark-score-table tbody tr')).to_have_count(3)
        page.locator('#reset').click()
        engine.expect(page.locator('#benchmark-results tbody tr')).to_have_count(3)
        page.locator('#metric-sections button', has_text='Throughput').click()
        page.wait_for_function('document.querySelector("#benchmark-results").parentElement.scrollLeft > 1000')
        header = page.locator('#benchmark-results [data-metric="free_output_tokens_per_second"] button')
        header.focus(); page.keyboard.press('Enter')
        engine.expect(page.locator('#benchmark-results tbody tr').first).to_have_attribute('data-model', 'alpha-model')
        engine.expect(page.locator('#benchmark-results [data-metric="free_output_tokens_per_second"]')).to_have_attribute('aria-sort', 'descending')
        chart_heading = page.locator('#benchmark-score-table th[data-bench="extraction"] button')
        chart_heading.focus(); page.keyboard.press('Enter')
        engine.expect(page.locator('#benchmark-results')).to_have_attribute('data-benchmark', 'extraction')
        engine.expect(page).to_have_url('http://console.test/benchmarks/results?benchmark=extraction')
        page.locator('#benchmark').select_option('hierarchy')
        engine.expect(page.locator('#benchmark-results [data-metric="poisoned_history_accuracy"]')).to_have_count(1)
        for theme in ('light', 'dark'):
            page.emulate_media(color_scheme=theme)
            for width in (1600, 1440, 768, 390, 320):
                page.set_viewport_size({'width': width, 'height': 1100})
                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), (theme, width)
                chart = page.locator('#heatmap-panel').bounding_box()
                filters = page.locator('#results-filters').bounding_box()
                assert filters['y'] >= chart['y'] + chart['height'] - 0.5, (theme, width, chart, filters)
                if width >= 1440:
                    assert filters['height'] < 110
        page.set_viewport_size({'width': 1440, 'height': 1100})
        page.locator('#benchmark').select_option('json_schema')
        engine.expect(page.locator('#benchmark-results th[data-metric]')).to_have_count(25)
        images = Path('data/benchmark-previews'); images.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(images / 'results-briefing-live.png'), full_page=True)
        page.locator('#benchmark-results a[href="/benchmarks/run/' + ids['alpha-model'] + '"]').click()
        page.wait_for_url('http://console.test/benchmarks/run/' + ids['alpha-model'])
        assert not errors
        browser.close()


def test_results_heatmap_includes_node_measurements_per_selected_node(desk, tmp_path):
    """Context, Speed and Load time appear on the Results heatmap for the chosen node, never mixing nodes."""
    server, _, _ = desk
    library = Models(str(tmp_path / 'loadcoach.db'))
    store = server.app.state.benchmarks.state.store
    for name in ('alpha-model', 'beta-model'):
        library.put(name, {'flags': {'model': str(tmp_path / (name + '.gguf')), 'ctx-size': 65536}})

    def save(model, bench, location, values):
        ref = store.create('jordan', model, bench, library.identity(model), location=location)
        store.activate(ref, {'fingerprint': 'fp', 'subject': {'values': {}}, 'environment': {}, 'machine': location})
        store.keep(ref, 's1', {'success': True, **values}, '', '')
        store.finish(ref, 'completed'); store.synced(ref)
        return ref

    alpha_ctx_a = save('alpha-model', 'context', 'node-a', {'context_tokens': 131072, 'max_context_tokens': 131072})
    save('beta-model', 'context', 'node-a', {'context_tokens': 65536, 'max_context_tokens': 65536})
    save('alpha-model', 'speed', 'node-a', {'input_tokens': 512, 'generation_tokens_per_second': 80.0})
    save('beta-model', 'speed', 'node-a', {'input_tokens': 512, 'generation_tokens_per_second': 40.0})
    save('alpha-model', 'load', 'node-a', {'context_tokens': 65536, 'load_seconds': 20.0})
    save('beta-model', 'load', 'node-a', {'context_tokens': 65536, 'load_seconds': 5.0})
    alpha_ctx_b = save('alpha-model', 'context', 'node-b', {'context_tokens': 262144, 'max_context_tokens': 262144})
    sign_in(server, 'jordan')

    on_a = server.get('/api/v1/benchmarks/results', params={'node': 'node-a'}).json()['heatmap']
    assert set(on_a['nodes']) >= {'node-a', 'node-b'}
    assert on_a['node'] == 'node-a'
    assert [(b['id'], b['unit'], b['green']) for b in on_a['node_benchmarks']] == [
        ('context', 'tokens', 'high'), ('speed', 'tokens/s', 'high'), ('load', 's', 'low')
    ]
    assert on_a['node_cells']['alpha-model']['context']['id'] == alpha_ctx_a
    assert on_a['node_cells']['alpha-model']['context']['value'] == 131072.0
    assert on_a['node_cells']['alpha-model']['context']['good'] == 100
    assert on_a['node_cells']['beta-model']['context']['good'] == 0
    assert on_a['node_cells']['alpha-model']['speed']['good'] == 100
    assert on_a['node_cells']['beta-model']['speed']['good'] == 0
    # Lower load_seconds is greener.
    assert on_a['node_cells']['beta-model']['load']['value'] == 5.0
    assert on_a['node_cells']['beta-model']['load']['good'] == 100
    assert on_a['node_cells']['alpha-model']['load']['value'] == 20.0
    assert on_a['node_cells']['alpha-model']['load']['good'] == 0

    on_b = server.get('/api/v1/benchmarks/results', params={'node': 'node-b'}).json()['heatmap']
    assert on_b['node'] == 'node-b'
    assert on_b['node_cells']['alpha-model']['context']['id'] == alpha_ctx_b
    assert on_b['node_cells']['alpha-model']['context']['value'] == 262144.0
    assert 'speed' not in on_b['node_cells']['alpha-model']
    assert on_b['node_cells'].get('beta-model', {}) == {}
