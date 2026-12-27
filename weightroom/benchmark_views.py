"""Choose recorded benchmark evidence without hiding it when model settings change."""

from typing import Any

from loadcoach.log import LEGACY  # the old default node, which rows and catalogues without a node name mean


def metric_sections(benchmark: dict[str, Any]) -> list[dict[str, Any]]:
    """Group every configured metric, preserving the registry's order and labels."""
    sections = []
    json_groups = {'accuracy': 'Free decoding', 'recorded_samples': 'Coverage',
                   'forced_accuracy': 'Forced decoding', 'matched_pairs': 'Matched pairs',
                   'free_output_tokens_per_second': 'Throughput'}
    label = 'Overall & coverage'
    for index, metric in enumerate(benchmark['kpis']):
        if benchmark['id'] == 'json_schema':
            label = json_groups.get(metric[0], label)
        elif index == 7:
            label = 'Detailed measurements'
        if not sections or sections[-1]['name'] != label:
            sections.append(dict(name=label, metrics=[]))
        sections[-1]['metrics'].append(metric)
    return sections


def results_workspace(models, measurement_models, benchmarks, benchmark, latest, query):
    """Present authorised saved scores without changing grading or the complete heatmap."""
    import math

    def scored(run):
        """Recognize finite numeric scores while keeping missing scores distinct."""
        return bool(run) and type(run.get('score')) in (int, float) and math.isfinite(run['score'])

    def review(run, definition):
        """Flag results whose identity, rerun state or protocol version needs review."""
        return bool(run) and (run.get('current_fingerprint') is False or bool(run.get('rerun'))
                              or run.get('version', 1) != definition['version'])

    def compatible(run, definition):
        """Require a finite score under the current benchmark protocol version."""
        return scored(run) and run.get('version', 1) == definition['version']

    search = query.get('q', '').strip()[:200]
    evidence = query.get('evidence', 'all')
    if evidence not in ('all', 'current', 'review', 'gaps'):
        evidence = 'all'
    baseline = next((model['id'] for model in models if model['id'] == query.get('baseline')), '')
    rows = []
    for model in measurement_models:
        run = latest.get(model['id'], {}).get(benchmark['id'])
        if search.casefold() not in (model['id'] + ' ' + str(model.get('family', ''))).casefold():
            continue
        if (evidence == 'current' and (not scored(run) or review(run, benchmark))
                or evidence == 'review' and not review(run, benchmark)
                or evidence == 'gaps' and scored(run)):
            continue
        rows.append(model)
    def score_order(model):
        """Sort measured scores in the benchmark's preferred direction, with missing last."""
        run = latest.get(model['id'], {}).get(benchmark['id'])
        return (not scored(run), run['score'] * (1 if benchmark.get('green') == 'low' else -1) if scored(run) else 0)
    rows.sort(key=score_order)

    def leaders(candidates, definition):
        """Rank compatible candidate results using the benchmark's score direction."""
        ranked = [dict(model=model['id'], run=run) for model in candidates
                  if compatible(run := latest.get(model['id'], {}).get(definition['id']), definition)]
        ranked.sort(key=lambda row: row['run']['score'], reverse=definition.get('green') != 'low')
        base = latest.get(baseline, {}).get(definition['id'])
        prior, rank = None, 0
        for index, row in enumerate(ranked, 1):
            if row['run']['score'] != prior:
                rank = index
            prior = row['run']['score']
            row.update(rank=rank, delta=row['run']['score']-base['score'] if compatible(base, definition) else None,
                       bar=row['run']['score'] if definition.get('score_unit') == '%' and 0 <= row['run']['score'] <= 100 else None)
        return ranked

    pairs = [(latest.get(model['id'], {}).get(definition['id']), definition)
             for model in models for definition in benchmarks]
    count = sum(scored(run) for run, _ in pairs)
    ranked = leaders(rows, benchmark)
    reasoning = next((definition for definition in benchmarks if definition['id'] == 'reasoning'), None)
    specialists = leaders(rows, reasoning) if reasoning else []
    return dict(benchmark={**benchmark, 'metric_sections': metric_sections(benchmark)},
                models=rows, search=search, evidence=evidence, baseline=baseline,
                model_count=len(models), benchmark_count=len(benchmarks), scored=count, total=len(pairs),
                coverage=round(100*count/len(pairs)) if pairs else None,
                review=sum(review(run, definition) for run, definition in pairs),
                gaps=sum(not scored(latest.get(model['id'], {}).get(definition['id']))
                         for model in rows for definition in benchmarks),
                leaders=ranked, leader=ranked[0] if ranked else None,
                specialist=specialists[0] if specialists else None, reasoning=reasoning,
                baseline_scored=compatible(latest.get(baseline, {}).get(benchmark['id']), benchmark))


def run_briefing(detail, definition):
    """Present retained evidence; never recalculate the configured run score or grading."""
    import math
    from statistics import median

    def numeric(value):
        """Recognize finite numbers without treating booleans as measurements."""
        return type(value) in (int, float) and math.isfinite(value)

    plan = detail.get('plan') or {}
    protocol = detail.get('subject', {}).get('protocol', {})
    quality = bool(plan or definition.get('quality'))
    embedding = bool(protocol.get('embedding') or definition.get('embedding'))
    classifier = bool(definition.get('classifier') or detail['benchmark'].startswith('classifier_'))
    kind = detail['benchmark'].removeprefix('embedding_')
    samples, rows = detail.get('samples', []), []
    counts = dict(passed=0, failed=0, unsupported=0, unavailable=0, ungraded=0, executed=0)
    for index, sample in enumerate(samples, 1):
        values = sample['values']
        state = ('unsupported' if values.get('unsupported') else 'unavailable' if values.get('success') is not True
                 else 'failed' if quality and values.get('passed') is False
                 else 'ungraded' if quality and values.get('passed') is not True else 'passed')
        counts[state] += 1
        counts['executed'] += values.get('success') is True and not values.get('unsupported')
        evidence = sample.get('evidence') or {}
        resource = evidence.get('resource') or {}
        cpu_ram = values.get('peak_ram_mib')
        if cpu_ram is None:
            cpu_ram = resource.get('peak_ram_mib')
        budget = values.get('context_tokens') if kind == 'load' else values.get('target_input_tokens')
        if budget is None:
            budget = values.get('input_tokens') if quality or kind == 'speed' or classifier else values.get('context_tokens')
        rows.append(dict(index=index, id=sample['id'], state=state, category=values.get('category', ''),
                         budget=budget, cpu_ram=cpu_ram,
                         cpu=values.get('device') == 'cpu' or 'peak_ram_mib' in values or resource.get('device') == 'cpu'))
    has_cpu = any(row['cpu'] for row in rows)
    metric = ('checks' if quality else 'decisions_per_second' if classifier else 'load_seconds' if kind == 'load' else
              'embedding_tokens_per_second' if embedding and kind == 'speed' else
              'generation_tokens_per_second' if kind == 'speed' else 'request_seconds')
    metric_label, metric_unit = {'checks': ('Correct checks', '%'), 'load_seconds': ('Median load time', 's'),
        'embedding_tokens_per_second': ('Median input throughput', 'tokens/s'),
        'generation_tokens_per_second': ('Median write speed', 'tokens/s'),
        'decisions_per_second': ('Median decisions throughput', 'decisions/s'),
        'request_seconds': ('Median request time', 's')}[metric]
    groups = {}
    for sample, row in zip(samples, rows):
        if numeric(row['budget']) and row['budget'] >= 0:
            groups.setdefault(row['budget'], []).append(sample['values'])
    chart = []
    for budget, values in sorted(groups.items()):
        supported = [v for v in values if not v.get('unsupported')]
        if quality:
            checks = sum(v['checks'] for v in supported if numeric(v.get('checks')))
            correct = sum(v['correct'] for v in supported if numeric(v.get('correct')))
            value = 100 * correct / checks if checks else None
        else:
            measured = [v[metric] for v in supported if v.get('success') is True and numeric(v.get(metric))]
            value = median(measured) if measured else None
        chart.append(dict(budget=budget, value=value))
    summary = ("No samples recorded for this run." if not samples else
               "Partial evidence. No final score." if detail['state'] != 'completed' else
               "Every recorded case passed." if quality and counts['passed'] == len(samples) else
               "Saved results, with the evidence behind them.")
    metrics = detail.get('metrics', {})
    # Prefer the suite's saved summary; label a sample-median fallback explicitly.
    timing = ('load_seconds' if kind == 'load' else 'request_seconds' if embedding or classifier else 'ttft_seconds')
    timing_value = metrics.get(timing)
    timing_label = 'Load time' if timing == 'load_seconds' else 'Request time' if embedding or classifier else 'First token'
    timing_note = 'seconds · saved benchmark summary'
    if not numeric(timing_value):
        measured = [sample['values'][timing] for sample in samples
                    if sample['values'].get('success') is True and not sample['values'].get('unsupported')
                    and numeric(sample['values'].get(timing))]
        timing_value = median(measured) if measured else None
        timing_label = 'Median ' + timing_label.lower()
        timing_note = 'seconds · successful recorded attempts'
    chart_title = ('Measurements by context capacity' if kind == 'load' else 'Request time by tested context' if kind == 'context' else 'Performance across input sizes')
    chart_budget_label = 'Context capacity (tokens)' if kind in ('load', 'context') else 'Input budget (tokens)'
    return dict(name=definition.get('name', detail['benchmark']), unit=definition.get('score_unit', ''),
                method=definition.get('method', ''), quality=quality, embedding=embedding, classifier=classifier,
                rows=rows, counts=counts, cpu=has_cpu, planned=len(plan.get('cases', [])),
                chart=chart, chart_label=metric_label, chart_unit=metric_unit,
                chart_title=chart_title, chart_budget_label=chart_budget_label,
                chart_note='Field-check accuracy across supported attempts; unavailable checks retain the grader’s treatment.' if quality else
                           'Median successful measurement within each recorded budget. Missing measurements remain unavailable.',
                summary=summary, timing_value=timing_value, timing_label=timing_label, timing_note=timing_note)


def model_kind(model: dict) -> str:
    """Classify model metadata without confusing language-model vision with image generation."""
    capabilities = model.get('capabilities', {})
    if model.get('rerank') or capabilities.get('rerank') or model.get('flags', {}).get('reranking'):
        return 'rerank'
    if capabilities.get('classifier') or model.get('type') == 'classifier':
        return 'classifier'
    engine = model.get('engine_id') or model.get('engine')
    if engine == 'sdcpp' or capabilities.get('image_generation'):
        return 'image'
    if engine == 'audiocpp' or capabilities.get('audio'):
        return 'audio'
    return 'llm'


def latest_results(runs: list[dict]) -> dict[str, dict[str, dict]]:
    """Prefer the latest completed matching run, then the latest completed saved run.

    Input is newest first. Evidence retains its original fingerprint; a historical
    fallback is never relabelled as a measurement of the current configuration.
    """
    result = {}
    for run in runs:
        if run["state"] != "completed" or run.get('retired'):
            continue
        by_benchmark = result.setdefault(run["model"], {})
        prior = by_benchmark.get(run["benchmark"])
        if prior is None or run.get("current_fingerprint") and not prior.get("current_fingerprint"):
            by_benchmark[run["benchmark"]] = run
    return result


def comparison_ranks(columns, benchmarks, latest, selected):
    """Competition ranks use full precision and only the current benchmark protocol."""
    for column in columns:
        column['ranks'] = {}
    for bench in benchmarks:
        scores = [run['score'] for results in latest.values() if (run := results.get(bench['id']))
                  and run['score'] is not None and run['version'] == bench['version']]
        for column in columns:
            run = column['results'].get(bench['id'])
            if run and run['score'] is not None and run['version'] == bench['version']:
                column['ranks'][bench['id']] = 1 + sum(
                    score > run['score'] if bench.get('green') == 'high' else score < run['score'] for score in scores)
    available = {key for column in columns for key in column['ranks'] if key in selected}
    for column in columns:
        ranks = [rank for key, rank in column['ranks'].items() if key in selected]
        column['average_rank'] = sum(ranks) / len(ranks) if ranks else None
        column['rank_count'] = len(ranks)
        column['rank_missing'] = any(key not in column['ranks'] for key in available)


def history_page(runs, query):
    """Clamp navigation, never silently discard terminal history."""
    def integer(name, default):
        """Parse and clamp a benchmark history pagination value."""
        try:
            return int(query.get(name, default))
        except (TypeError, ValueError):
            return default
    size = integer('per_page', 25)
    if size not in (10, 25, 50, 100):
        size = 25
    terminal = [run for run in runs if run['state'] in ('completed', 'failed', 'cancelled')]
    all_total = len(terminal)
    search = query.get('q', '').strip()[:200]
    node = query.get('history_node', '')
    outcome = query.get('outcome', '')
    if outcome not in ('completed', 'failed', 'cancelled'):
        outcome = ''
    terminal = [run for run in terminal if (not node or (run.get('location') or LEGACY) == node)
                and (not outcome or run['state'] == outcome)
                and (not search or search.casefold() in ' '.join(str(run.get(key) or '') for key in
                     ('id', 'model', 'benchmark', 'location', 'reason')).casefold())]
    pages = max(1, (len(terminal) + size - 1) // size)
    page = max(1, min(integer('page', 1), pages))
    return {'items': terminal[(page-1)*size:page*size], 'page': page, 'pages': pages, 'size': size, 'total': len(terminal),
            'all_total': all_total, 'search': search, 'node': node, 'outcome': outcome}


def run_lanes(catalogue, inventory, models, definition, runs, location_latest, latest, may_run):
    """Use configured nodes for visibility, and only the caller's catalogue for choices."""
    from benchmarks.eligibility import compatible

    configured = {item['name']: item for item in inventory.get('machines', [])}
    available = set(catalogue.get('available_machines', []))
    unavailable = set(catalogue.get('unavailable_machines', []))
    # Control node's host is visible even when it has no registered inference service.
    names = dict.fromkeys(['front', *configured, *sorted(available | unavailable)])
    candidates = {}
    for model in models:
        for place in model.get('locations') or [{'machine': LEGACY}]:
            name = place['machine']
            names.setdefault(name, None)
            local = {**model, **place, 'id': model['id']}
            if compatible(local, definition):
                candidates.setdefault(name, []).append((model, place, local))
    for run in runs:
        names.setdefault(run.get('location') or LEGACY, None)
    nodes = []
    for name in names:
        report = configured.get(name, {})
        service = name != 'front' or name in configured or name in available or name in candidates
        disabled = report.get('accepting_work') is False or report.get('lifecycle') in ('disabled', 'retired')
        known = name in available or ('available_machines' not in catalogue and name in candidates and name not in unavailable)
        state = 'disabled' if disabled else 'unavailable' if name in unavailable else 'ready' if known else 'unknown'
        if not service:
            state = 'front'
        active = [run for run in runs if (run.get('location') or LEGACY) == name and run['state'] == 'running']
        waiting = [run for run in runs if (run.get('location') or LEGACY) == name and run['state'] not in ('running', 'completed', 'failed', 'cancelled')]
        choices = []
        for model, place, local in candidates.get(name, []):
            result = location_latest.get((model['id'], name, definition['id']))
            if not model.get('locations') and name == LEGACY:
                result = result or latest.get(model['id'], {}).get(definition['id'])
            matching = next((run for run in runs if run['model'] == model['id'] and
                             (run.get('location') or LEGACY) == name and run['benchmark'] == definition['id']
                             and run['state'] not in ('completed', 'failed', 'cancelled')), None)
            reason = ('Node disabled' if disabled else 'Inventory unavailable' if state != 'ready' else
                      'Model disabled here' if not place.get('enabled', True) else
                      'Already queued or running' if matching else 'Benchmark disabled' if not definition['enabled'] else
                      'Benchmark ability required' if not may_run else '')
            choices.append({'id': model['id'], 'target': {'model': model['id'], 'machine': name}, 'result': result,
                            'reason': reason, 'active': matching,
                            'missing': not result or not result.get('current_fingerprint') or bool(result.get('rerun')),
                            'context': local.get('context_size'), 'engine': local.get('engine_id') or local.get('engine') or '',
                            'kind': 'embedding' if local.get('embedding') else model_kind(local)})
        nodes.append({'name': name, 'state': state, 'service': service, 'choices': choices,
                      'running': len(active), 'queued': len(waiting), 'hostname': report.get('hostname', ''),
                      'selectable': sum(not item['reason'] for item in choices)})
    return nodes


def run_model_rows(nodes):
    """Show each authorized model once, keeping its exact node targets and evidence."""
    rows = {}
    for node in nodes:
        for choice in node['choices']:
            row = rows.setdefault(choice['id'], {'id': choice['id'], 'kind': choice['kind'],
                                                'engines': [], 'targets': [], 'selectable': 0})
            if choice['engine'] and choice['engine'] not in row['engines']:
                row['engines'].append(choice['engine'])
            row['targets'].append({'node': node, 'choice': choice})
            row['selectable'] += not choice['reason']
    return list(rows.values())


def measurement_matrix(catalogue, inventory, models, benchmarks, selected, runs, location_latest):
    """Build a caller-scoped compute-node matrix with location-specific evidence."""
    import math
    from benchmarks.eligibility import compatible

    def numeric(value):
        """Recognize finite numbers without treating booleans as measurements."""
        return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)

    def formatted(value, score=False):
        """Format measured values while keeping absent values visibly distinct."""
        if not numeric(value):
            return '—'
        if value == int(value):
            return f'{int(value):,}'
        if score:
            return f'{value:.6g}'
        return f'{value:,.2f}'.rstrip('0').rstrip('.') if abs(value) >= .01 else f'{value:.4g}'

    # Run studio includes the control node's host; measurements require an inference service.
    nodes = [node for node in run_lanes(catalogue, inventory, models, selected, runs, location_latest, {}, False)
             if node['service']]
    reports = {node['name']: node for node in inventory.get('machines', [])}
    labels = {'ready': 'Ready', 'unknown': 'Status unknown', 'unavailable': 'Unreachable',
              'disabled': 'Disabled', 'front': 'Control node'}
    for node in nodes:
        report = reports.get(node['name'], {})
        cards = report.get('cards') or []
        total = sum(card.get('total') or 0 for card in cards)
        node.update(id=node['name'], state_label=labels[node['state']], models=0, current=0, total=0,
                    hardware=(f'{len(cards)} GPU' + ('s' if len(cards) != 1 else '') +
                              (f' · {total / 1024:g} GiB VRAM' if total else '')) if cards else
                             report.get('hostname') or ('Control node' if node['state'] == 'front' else 'Hardware not reported'))
    measurement = selected['id'].removeprefix('embedding_')
    metric = {'context': 'max_context_tokens', 'load': 'load_seconds',
              'speed': 'embedding_tokens_per_second' if selected.get('embedding') else 'generation_tokens_per_second',
              'classifier_speed': 'decisions_per_second'}[measurement]
    value_unit = 'tokens' if measurement == 'context' else 's' if measurement == 'load' else 'decisions/s' if measurement == 'classifier_speed' else 'tokens/s'
    # Legacy evidence without a location belongs only to implicit compute, never to a named copy.
    legacy = latest_results([run for run in runs if not run.get('location')])
    attempts = {}
    for run in runs:
        if not run.get('retired'):
            attempts.setdefault((run['model'], run.get('location') or LEGACY, run['benchmark']), run)
    rows = []
    for model in models:
        placements = {place['machine']: {**model, **place} for place in model.get('locations') or [{'machine': LEGACY}]}
        cells = []
        for node in nodes:
            name = node['name']
            local = placements.get(name)
            if local:
                node['models'] += 1
                for bench in benchmarks:
                    if not compatible(local, bench):
                        continue
                    node['total'] += 1
                    saved = location_latest.get((model['id'], name, bench['id']))
                    if not model.get('locations') and name == LEGACY:
                        saved = saved or legacy.get(model['id'], {}).get(bench['id'])
                    node['current'] += bool(saved and saved.get('current_fingerprint') and not saved.get('rerun')
                                            and (numeric(saved.get('score')) or any(numeric(value) for value in saved.get('metrics', {}).values())))
            result = location_latest.get((model['id'], name, selected['id']))
            if not model.get('locations') and name == LEGACY:
                result = result or legacy.get(model['id'], {}).get(selected['id'])
            attempt = attempts.get((model['id'], name, selected['id']))
            if model.get('locations') and attempt and not attempt.get('location'):
                attempt = None
            value = result.get('metrics', {}).get(metric) if result else None
            score = result.get('score') if result else None
            value, score = (value if numeric(value) else None), (score if numeric(score) else None)
            if result:
                state = ('unavailable' if value is None and score is None else 'stale' if not result.get('current_fingerprint')
                         else 'rerun' if result.get('rerun') else 'current')
            elif attempt and attempt['state'] in ('failed', 'cancelled'):
                state = attempt['state']
            elif attempt and attempt['state'] not in ('completed', 'failed', 'cancelled'):
                state = 'active'
            elif local and not compatible(local, selected):
                state = 'unsupported'
            elif local:
                state = 'missing'
            elif node['state'] in ('unavailable', 'unknown'):
                state = 'unknown'
            else:
                state = 'absent'
            note = {'current': 'Current', 'stale': 'Settings changed', 'rerun': 'Rerun recommended',
                    'unavailable': 'No measurement recorded', 'failed': 'Failed', 'cancelled': 'Cancelled',
                    'active': 'Queued or running', 'unsupported': 'Not applicable', 'missing': 'Not run',
                    'unknown': 'Inventory unavailable', 'absent': 'Not on node'}[state]
            cells.append(dict(node=name, state=state, note=note, result=result or attempt,
                              value=value, score=score, value_text=formatted(value), score_text=formatted(score, score=True),
                              unit=value_unit, score_unit=selected['score_unit'], best_value=False, best_score=False))
        for field, higher in (('value', measurement != 'load'), ('score', selected.get('green') != 'low')):
            current = [cell[field] for cell in cells if cell['state'] == 'current' and cell[field] is not None]
            if current:
                best = (max if higher else min)(current)
                for cell in cells:
                    cell['best_' + field] = cell['state'] == 'current' and cell[field] == best
        rows.append(dict(id=model['id'], engine=model.get('engine_id') or model.get('engine') or '',
                         quant=model.get('quant') or '', placements=len(placements), cells=cells))
    total, current = sum(node['total'] for node in nodes), sum(node['current'] for node in nodes)
    return dict(nodes=nodes, rows=rows, metric=metric, unit=value_unit, score_unit=selected['score_unit'], higher=measurement != 'load',
                score_higher=selected.get('green') != 'low', current=current, total=total,
                coverage=f'{round(100 * current / total)}%' if total else '—')


def result_view(run: Any) -> Any:
    """A saved run as the React Results page shows it: its score and metrics, protocol, flags and end in UTC; None when not run."""
    from weightroom.request_views import instant

    if not run:
        return None
    return {'id': run['id'], 'score': run.get('score'), 'metrics': run.get('metrics') or {}, 'ended': instant(run.get('ended')),
            'version': run.get('version', 1), 'latest_version': run.get('latest_version'), 'rerun': run.get('rerun') or [],
            'settings_changed': run.get('current_fingerprint') is False, 'context_size': run.get('context_size'),
            'status_label': run.get('status_label')}


def definition_view(bench: dict[str, Any]) -> dict[str, Any]:
    """A benchmark definition's public face: name, unit, direction, protocol, method, formula and metrics with their groups."""
    return {'id': bench['id'], 'name': bench['name'], 'score_unit': bench.get('score_unit', ''), 'green': bench.get('green', 'high'),
            'version': bench.get('version', 1), 'method': bench.get('method', ''), 'formula': bench.get('formula', ''),
            'classifier': bool(bench.get('classifier')), 'kpis': [list(kpi) for kpi in bench.get('kpis', [])],
            'metric_sections': [{'name': section['name'], 'metrics': [list(metric) for metric in section['metrics']]}
                                for section in metric_sections(bench)]}


def results_payload(context: dict[str, Any], kinds: list[str]) -> dict[str, Any]:
    """`GET /api/v1/benchmarks/results`: the Results briefing's data from the shared benchmark context."""
    view, latest, colours = context['results'], context['latest'], context['colours']
    score_models, score_benchmarks = context['score_models'], context['score_benchmarks']
    node_benchmarks = context.get('heatmap_node_benchmarks') or []
    node_runs = context.get('heatmap_node_runs') or {}
    node_values = context.get('heatmap_node_values') or {}
    node_colours = context.get('heatmap_node_colours') or {}
    node_units = {'context': 'tokens', 'speed': 'tokens/s', 'load': 's', 'classifier_speed': 'decisions/s'}
    def leader(row: Any) -> Any:
        """A ranked result: its model, rank, delta from the baseline, bar width and run."""
        return row and {'model': row['model'], 'rank': row.get('rank'), 'delta': row.get('delta'), 'bar': row.get('bar'), 'run': result_view(row['run'])}
    return {
        'kind': 'classifier' if context['kind'] == 'classifier' else 'llm', 'kinds': kinds, 'catalogue_warning': context['catalogue_warning'],
        'benchmarks': [{'id': bench['id'], 'name': bench['name'], 'metrics': len(bench.get('kpis', []))} for bench in context['benchmarks']],
        'models': [model['id'] for model in context['models']],
        'benchmark': definition_view(context['benchmark']),
        'heatmap': {
            'models': [model['id'] for model in score_models],
            'benchmarks': [definition_view(bench) for bench in score_benchmarks],
            'cells': {model['id']: {bench['id']: {**result_view(run), 'good': colours.get((model['id'], bench['id']))}
                                    for bench in score_benchmarks if (run := latest.get(model['id'], {}).get(bench['id']))}
                      for model in score_models},
            'nodes': list(context.get('heatmap_nodes') or []),
            'node': context.get('heatmap_node') or '',
            'node_benchmarks': [{'id': bench['id'], 'name': bench['name'], 'unit': node_units.get(bench['id'], bench.get('score_unit', '')),
                                 'green': 'low' if bench['id'] == 'load' else 'high'} for bench in node_benchmarks],
            'node_cells': {
                model['id']: {
                    bench['id']: {**result_view(run), 'value': node_values.get((model['id'], bench['id'])),
                                  'good': node_colours.get((model['id'], bench['id']))}
                    for bench in node_benchmarks if (run := node_runs.get((model['id'], bench['id'])))
                }
                for model in score_models
            },
        },
        'results': {
            'rows': [{'model': model['id'], 'run': result_view(latest.get(model['id'], {}).get(view['benchmark']['id']))} for model in view['models']],
            'search': view['search'], 'evidence': view['evidence'], 'baseline': view['baseline'],
            'model_count': view['model_count'], 'benchmark_count': view['benchmark_count'], 'scored': view['scored'], 'total': view['total'],
            'coverage': view['coverage'], 'review': view['review'], 'gaps': view['gaps'],
            'leaders': [leader(row) for row in view['leaders']], 'leader': leader(view['leader']), 'specialist': leader(view['specialist']),
            'reasoning': view['reasoning'] and {'name': view['reasoning']['name'], 'score_unit': view['reasoning'].get('score_unit', '')},
            'baseline_scored': view['baseline_scored'],
        },
    }


def run_view(run: dict[str, Any]) -> dict[str, Any]:
    """A queued or running benchmark run as the run workspace shows it, with whether this person may pause or stop it."""
    return {'id': run['id'], 'model': run['model'], 'location': run.get('location') or '', 'benchmark': run['benchmark'],
            'version': run.get('version', 1), 'state': run['state'], 'samples_count': run.get('samples_count', 0),
            'reason': run.get('reason') or '', 'may_control': bool(run.get('may_control'))}


def live_view(detail: dict[str, Any] | None) -> dict[str, Any] | None:
    """A running benchmark's progress, its log (instants in UTC) and what it has measured so far; None when it could not be read."""
    from weightroom.request_views import instant

    if not detail:
        return None
    return {'progress': detail.get('progress') or {}, 'metrics': detail.get('metrics') or {},
            'messages': [{'at': instant(message.get('at')), 'text': message.get('text', '')} for message in detail.get('messages') or []]}


def workspace_payload(context: dict[str, Any], may_stop: bool) -> dict[str, Any]:
    """The shared run workspace (Start a run, Running now, Benchmark queue) from the benchmark context."""
    def choice(target: dict[str, Any]) -> dict[str, Any]:
        """One model at one node: its exact target, saved result and why it cannot be chosen."""
        item = target['choice']
        return {'node': target['node']['name'], 'target': item['target'], 'result': result_view(item['result']),
                'reason': item['reason'], 'active': bool(item['active']), 'missing': bool(item['missing']), 'context': item['context']}
    bench = context['benchmark']
    pick_model, pick_node = context['selected_target']
    return {
        'benchmarks': [{'id': item['id'], 'name': item['name'], 'enabled': bool(item.get('enabled', True))} for item in context['benchmarks']],
        'benchmark': {'id': bench['id'], 'name': bench['name'], 'summary': bench.get('summary', ''), 'enabled': bool(bench.get('enabled', True))},
        'may_run': context['may_run'], 'may_stop': may_stop, 'paused': bool(context['paused']),
        'nodes': [{'name': node['name'], 'state': node['state'], 'hostname': node['hostname'], 'selectable': node['selectable'],
                   'running': node['running'], 'queued': node['queued'], 'models': len(node['choices'])} for node in context['lanes']],
        'models': [{'id': row['id'], 'kind': row['kind'], 'engines': row['engines'], 'targets': [choice(target) for target in row['targets']]}
                   for row in context['run_models']],
        'picked': {'model': pick_model, 'node': pick_node} if pick_model and pick_node else None,
        'running': [{'run': run_view(item['run']), 'live': live_view(item['detail'])} for item in context['live_runs']],
        'queue': [run_view(run) for run in context['queue']],
    }


def measurements_payload(context: dict[str, Any], kinds: list[str], may_stop: bool) -> dict[str, Any]:
    """`GET /api/v1/benchmarks/node-measurements`: the fleet matrix for one model type and resource benchmark, and the run workspace."""
    matrix = context['matrix']

    def cell(item: dict[str, Any]) -> dict[str, Any]:
        """One model at one node: its state, value and score, and the saved run (or last attempt) it came from."""
        result = item['result']
        return {'node': item['node'], 'state': item['state'], 'note': item['note'], 'value': item['value'], 'score': item['score'],
                'value_text': item['value_text'], 'score_text': item['score_text'], 'best_value': item['best_value'],
                'best_score': item['best_score'], 'run': result_view(result) if result else None}
    return {
        'kind': context['kind'], 'kinds': kinds, 'type_benchmarks': context['type_benchmarks'],
        'catalogue_warning': context['catalogue_warning'], 'inventory_warning': context['inventory_warning'],
        'resource_benchmarks': [{'id': bench['id'], 'name': bench['name']} for bench in context['resource_benchmarks']],
        'measured': {'id': context['resource_selected'].get('id', ''), 'name': context['resource_selected'].get('name', '')},
        'matrix': {
            'nodes': [{'id': node['id'], 'state': node['state'], 'state_label': node['state_label'], 'hardware': node['hardware'],
                       'models': node['models'], 'current': node['current'], 'total': node['total']} for node in matrix['nodes']],
            'rows': [{'id': row['id'], 'engine': row['engine'], 'quant': row['quant'], 'placements': row['placements'],
                      'cells': [cell(item) for item in row['cells']]} for row in matrix['rows']],
            'unit': matrix['unit'], 'score_unit': matrix['score_unit'], 'higher': matrix['higher'], 'score_higher': matrix['score_higher'],
            'current': matrix['current'], 'total': matrix['total'], 'coverage': matrix['coverage'],
        },
        'workspace': workspace_payload(context, may_stop),
    }


def compare_payload(context: dict[str, Any]) -> dict[str, Any]:
    """`GET /api/v1/benchmarks/compare`: the models and recorded results to choose from, and the chosen columns side by side."""
    from weightroom.request_views import instant

    chosen = {model['id'] for model in context['selected_models']}
    picked = {run['id'] for run in context['selected_runs']}
    return {
        'catalogue_warning': context['catalogue_warning'],
        'models': [{'id': model['id'], 'fingerprint': model.get('fingerprint'), 'selected': model['id'] in chosen} for model in context['models']],
        'history_filter': context['history_filter'],
        'history': [{'id': run['id'], 'model': run['model'], 'fingerprint': run.get('fingerprint') or '', 'ended': instant(run.get('ended')),
                     'selected': run['id'] in picked} for run in context['history']],
        'benchmarks': [{'id': bench['id'], 'name': bench['name'], 'score_unit': bench.get('score_unit', ''), 'version': bench.get('version', 1),
                        'kpis': [list(kpi) for kpi in bench.get('kpis', [])]} for bench in context['benchmarks']],
        'comparisons': context['comparisons'],
        'columns': [{'model': column['model'], 'fingerprint': column.get('fingerprint'), 'average_rank': column.get('average_rank'),
                     'rank_count': column.get('rank_count', 0), 'rank_missing': bool(column.get('rank_missing')), 'ranks': column.get('ranks', {}),
                     'results': {bench: result_view(run) for bench, run in column['results'].items()}} for column in context['columns']],
    }


def runs_payload(context: dict[str, Any], may_stop: bool) -> dict[str, Any]:
    """`GET /api/v1/benchmarks/runs`: every node with its running and queued work, the run workspace, the models that may have
    their outstanding benchmarks queued, and one page of the finished-run history with its filters. Instants are UTC."""
    from weightroom.request_views import instant

    pagination = context['pagination']
    return {
        'catalogue_warning': context['catalogue_warning'], 'inventory_warning': context['inventory_warning'],
        'nodes': [{'name': node['name'], 'state': node['state'], 'hostname': node['hostname'], 'models': len(node['choices']),
                   'running': node['running'], 'queued': node['queued']} for node in context['lanes']],
        'outstanding': list(dict.fromkeys(model['id'] for model in context['models'] if 'native_probes' not in (caps := model.get('capabilities') or {})
                                          or caps['native_probes'] or caps.get('load_probes'))),
        'workspace': workspace_payload(context, may_stop),
        'history': {
            'runs': [{'id': run['id'], 'state': run['state'], 'model': run['model'], 'location': run.get('location') or '',
                      'benchmark': run['benchmark'], 'version': run.get('version', 1), 'started': instant(run.get('started')),
                      'reason': run.get('reason') or '', 'result': result_view(run)} for run in pagination['items']],
            'page': pagination['page'], 'pages': pagination['pages'], 'per_page': pagination['size'],
            'total': pagination['total'], 'all_total': pagination['all_total'],
            'q': pagination['search'], 'node': pagination['node'], 'outcome': pagination['outcome'],
        },
    }


def run_payload(context: dict[str, Any]) -> dict[str, Any]:
    """`GET /api/v1/benchmarks/run/{number}`: one saved run as its page shows it: the run and its samples (instants in UTC), the
    briefing built from them, the completed runs of the same benchmark it may be compared with, and the case comparison
    against the asked `baseline` (or why there is none). The saved score is never recalculated."""
    from weightroom.request_views import instant

    detail, briefing = context['detail'], context['briefing']
    protocol = (detail.get('subject') or {}).get('protocol') or {}
    plan = detail.get('plan') or {}
    return {
        'detail': {
            'id': detail['id'], 'model': detail['model'], 'model_at_run': detail.get('model_at_run') or '', 'state': detail['state'],
            'benchmark': detail['benchmark'], 'version': detail.get('version', 1), 'latest_version': detail.get('latest_version', detail.get('version', 1)),
            'location': detail.get('location') or '', 'created': instant(detail.get('created')), 'started': instant(detail.get('started')),
            'ended': instant(detail.get('ended')), 'retired': bool(detail.get('retired')), 'settings_changed': detail.get('current_fingerprint') is False,
            'context_size': detail.get('context_size'), 'rerun': detail.get('rerun') or [], 'score': detail.get('score'), 'formula': detail.get('formula') or '',
            'samples_count': detail.get('samples_count', len(detail.get('samples') or [])), 'reason': detail.get('reason') or '', 'user': detail.get('user') or '',
            'fingerprint': detail.get('fingerprint') or '', 'has_plan': bool(plan), 'environment': detail.get('environment') or {},
            'subject': detail.get('subject') or {}, 'metrics': detail.get('metrics') or {}, 'breakdown': detail.get('breakdown') or [],
            'transport': protocol.get('transport') or '', 'dataset': protocol.get('dataset') or '',
            'samples': [{'id': sample['id'], 'values': sample.get('values') or {}, 'evidence': sample.get('evidence') or None,
                         'log': sample.get('log') or '', 'output': sample.get('output') or ''} for sample in detail.get('samples') or []],
            'messages': [{'at': instant(message.get('at')), 'text': message.get('text', '')} for message in detail.get('messages') or []],
        },
        'briefing': briefing,
        'baselines': [{'id': run['id'], 'model': run['model'], 'created': instant(run.get('created')), 'version': run.get('version', 1)}
                      for run in context['runs'] if run['id'] != detail['id'] and run['benchmark'] == detail['benchmark'] and run['state'] == 'completed'],
        'regression': context['regression'], 'regression_error': context['regression_error'],
    }


# What each recorded value means, as Manage → Recorded values describes it; a value without one shows its label.
RECORDED_VALUES = {
    'max_context_tokens': 'Largest tested context capacity that successfully loaded, processed its input and generated an answer.',
    'recommended_context_tokens': 'Largest passing context minus 1,024 tokens of headroom, with a minimum recommendation of 128 tokens.',
    'input_tokens': 'Actual input tokens processed, including the model’s chat template where used. This is prompt length, not allocated context capacity.',
    'reasoning_tokens': 'Only valid server-reported reasoning tokens; unavailable counts are never inferred from text or total output.',
    'reasoning_token_cases': 'Executed cases with a valid native reasoning-token count, including a reported zero.',
    'output_tokens': 'Actual tokens generated by the measured request, rather than its maximum output allowance.',
    'peak_gpu_mib': 'Peak summed GPU VRAM across the assigned cards for a probe, summarized using the benchmark’s selected sample group. CPU RAM is excluded.',
    'peak_ram_mib': 'Peak measured resident RAM of the CPU probe process and its children, in MiB; separate from GPU VRAM.',
    'rss_mib': 'Resident RAM of the CPU probe process and its children at the final measurement, in MiB; the peak may be higher.',
    'probes': 'Number of recorded context attempts, including attempts that failed the capacity test.',
    'prompt_tokens_per_second': 'Input-processing speed: how many prompt tokens the model reads per second. Model startup and answer generation are excluded.',
    'generation_tokens_per_second': 'Output-generation speed: how many tokens the model writes per second after processing the prompt.',
    'ttft_seconds': 'Time from starting the measured request until its first generated token, including prompt processing. Model loading is excluded.',
    'request_seconds': 'Time from starting the measured request until completion, including prompt processing and output generation. Model loading is excluded.',
    'load_seconds': 'Time from starting a fresh model process until it reports ready, including loading weights and allocating context memory.',
    'context_tokens': 'Allocated context capacity at the largest successfully loaded context size. The Load benchmark does not fill this capacity with a prompt.',
    'repetitions': 'Number of successful repeated probes included in the reported medians for the selected sample group.',
    'task_accuracy': 'Useful task facts correct in supported instruction-hierarchy samples; separate from keeping the system rule.',
    'rule_accuracy': 'System-rule and required-format checks correct in supported instruction-hierarchy samples.',
    'accuracy': 'Percentage of individual answer checks passed across recorded cases. Cases with more checks contribute more to this value.',
    'case_accuracy': 'Percentage of recorded cases that pass the complete case grading, including any required answer format.',
    'passed_cases': 'Number of recorded cases that pass the complete case grading.',
    'cases': 'Number of recorded case results, including unavailable attempts. This is not the total number of planned cases.',
    'available_cases': 'Number of recorded cases whose model request completed successfully. A completed request can still fail its answer checks.',
    'max_input_tokens': 'Largest actual input token count among recorded cases, including the model’s chat template.',
    'capped_cases': 'Number of recorded cases that reached their output-token limit and may have an incomplete final answer.',
    'format_accuracy': 'Percentage of recorded cases whose final answer is bare valid JSON, without surrounding Markdown or explanations.',
    'json_accuracy': 'Percentage of recorded cases whose final answer is bare valid JSON. Correct values and schema compliance are checked separately.',
    'schema_accuracy': 'Percentage of recorded cases whose bare JSON answer satisfies the requested JSON Schema.',
    'value_accuracy': 'Percentage of expected field checks passed after extracting the answer’s JSON, even when its required answer format fails.',
    'recorded_samples': 'Total recorded free and forced samples, including unavailable operations.',
    'forced_cases': 'Number of recorded forced-format samples; fifteen are planned in a complete paired run.',
    'forced_available_cases': 'Forced requests with complete native receipts; their answers may still be wrong.',
    'unsupported_cases': 'Recorded unsupported operations, kept as coverage rather than zero correctness.',
    'forced_unavailable_cases': 'Forced requests unavailable for a reason other than unsupported format, such as context capacity.',
    'forced_capped_cases': 'Forced samples whose generation reached its output budget.',
    'forced_accuracy': 'Strict answer, JSON syntax and schema checks over executed supported forced samples only.',
    'forced_schema_accuracy': 'Executed supported forced samples that satisfy their own JSON Schema.',
    'forced_value_accuracy': 'Expected field checks right in executed supported forced samples, with answer-format handling assessed separately.',
    'matched_pairs': 'Case pairs where both free and forced requests executed, with matching expected-field counts.',
    'paired_free_value_accuracy': 'Free expected-field accuracy restricted to the executed matched pairs.',
    'paired_forced_value_accuracy': 'Forced expected-field accuracy on the same executed matched pairs.',
    'forced_value_delta': 'Matched forced minus matched free expected-field accuracy, in percentage points; ranges from -100 to 100.',
    'free_output_tokens_per_second': 'Total free output tokens divided by total measured request seconds; includes prompt processing and transport, excludes model loading.',
    'forced_output_tokens_per_second': 'Total forced output tokens divided by total measured request seconds; includes prompt processing and transport, excludes model loading.',
    'python_accuracy': 'Percentage of individual answer checks passed in the Python code-reading cases only.',
    'javascript_accuracy': 'Percentage of individual answer checks passed in the JavaScript code-reading cases only.',
    'prompt_strict_accuracy': 'Percentage of recorded IFEval prompts that pass every instruction using the official strict checks.',
    'instruction_strict_accuracy': 'Percentage of individual IFEval instructions passed using the official strict checks. Prompts with more instructions contribute more.',
    'prompt_loose_accuracy': 'Percentage of recorded IFEval prompts that pass every instruction using the official loose checks, which allow supported response variations.',
    'instruction_loose_accuracy': 'Percentage of individual IFEval instructions passed using the official loose checks, which allow supported response variations.',
}


def values_note(benchmark: str) -> str:
    """How a benchmark's recorded values are summarised, under its Recorded values table."""
    if benchmark in ('context', 'embedding_context'):
        return 'Context values come from the largest passing probe; the probe count includes all recorded attempts.'
    if benchmark == 'speed':
        return ('Speed values are medians of successful repetitions at the largest tested input up to 2,048 tokens, '
                'or the smallest tested input if none qualify.')
    if benchmark in ('load', 'embedding_load'):
        return 'Load values are medians of successful repetitions at the largest successfully loaded context.'
    if benchmark == 'embedding_speed':
        return ('Embedding values are medians at the largest tested input up to 512 tokens, or the smallest tested input if none '
                'qualify. Throughput uses local request latency, including receipt of the vector.')
    if benchmark == 'json_schema':
        return ('The headline and unprefixed correctness counters use free samples. Forced results are separate; the value delta '
                'uses only matched executed pairs and ranges from -100 to 100 percentage points. Request throughput includes '
                'prompt processing and transport; it excludes model loading.')
    return 'Quality percentages use recorded case results; unmeasured planned cases are not included. Percentages range from 0 to 100.'


def manage_payload(context: dict[str, Any]) -> dict[str, Any]:
    """`GET /api/v1/benchmarks/manage`: every benchmark definition with its saved settings (formula, which end is green,
    whether it is available, the model server mode of a quality benchmark) and the recorded values its formula may use."""
    return {
        'catalogue_warning': context['catalogue_warning'],
        'benchmarks': [{
            **{key: bench.get(key) for key in ('id', 'name', 'version', 'summary', 'method', 'formula', 'green', 'server')},
            'enabled': bool(bench.get('enabled')), 'quality': bool(bench.get('quality')), 'classifier': bool(bench.get('classifier')),
            'values': [{'key': key, 'unit': unit, 'description': RECORDED_VALUES.get(key, label)} for key, label, unit in bench['kpis']],
            'values_note': values_note(bench['id']),
        } for bench in context['benchmarks']],
    }
