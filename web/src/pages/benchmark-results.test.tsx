import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { BenchmarkResults, resultsQuery, sortRows, type Definition, type ResultsPayload } from './BenchmarkResults';
import { number, type ResultRun } from './benchmarks/format';
import { pageFor } from '../routes';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); });

const run = (more: Partial<ResultRun> = {}): ResultRun => ({
  id: 'r1', score: 92.5, metrics: { accuracy: 0.925, speed: 40 }, ended: '2026-12-24T10:00:00+00:00', version: 2, latest_version: 2,
  rerun: [], settings_changed: false, context_size: null, status_label: 'Completed', good: 100, ...more,
});
const definition = (more: Partial<Definition> = {}): Definition => ({
  id: 'json_schema', name: 'JSON schema', score_unit: '%', green: 'high', version: 2, method: 'Checks JSON.', formula: 'accuracy * 100',
  classifier: false, kpis: [['accuracy', 'Accuracy', 'fraction'], ['speed', 'Output tokens / s', 'tok/s']],
  metric_sections: [{ name: 'Free decoding', metrics: [['accuracy', 'Accuracy', 'fraction']] }, { name: 'Throughput', metrics: [['speed', 'Output tokens / s', 'tok/s']] }],
  ...more,
});
const payload = (more: Partial<ResultsPayload> = {}): ResultsPayload => ({
  kind: 'llm', kinds: ['llm', 'classifier'], catalogue_warning: '',
  benchmarks: [{ id: 'json_schema', name: 'JSON schema', metrics: 2 }, { id: 'reasoning', name: 'Reasoning', metrics: 4 }],
  models: ['alpha', 'beta'], benchmark: definition(),
  heatmap: { models: ['alpha', 'beta'], benchmarks: [definition(), definition({ id: 'reasoning', name: 'Reasoning' })],
    cells: { alpha: { json_schema: run(), reasoning: run({ id: 'r2', score: 70, settings_changed: true }) }, beta: { json_schema: run({ id: 'r3', score: 80, rerun: ['protocol'], version: 1 }) } } },
  results: {
    rows: [{ model: 'alpha', run: run() }, { model: 'beta', run: run({ id: 'r3', score: 80, metrics: { accuracy: 0.8, speed: 55 } }) }, { model: 'gamma', run: null }],
    search: '', evidence: 'all', baseline: 'beta', model_count: 3, benchmark_count: 2, scored: 3, total: 6, coverage: 50, review: 2, gaps: 3,
    leaders: [{ model: 'alpha', rank: 1, delta: 12.5, bar: 92.5, run: run() }, { model: 'beta', rank: 2, delta: 0, bar: 80, run: run({ id: 'r3', score: 80 }) }],
    leader: { model: 'alpha', rank: 1, delta: 12.5, bar: 92.5, run: run() }, specialist: null, reasoning: { name: 'Reasoning', score_unit: '%' }, baseline_scored: true,
  },
  ...more,
});

describe('Results', () => {
  it('is the page served at /benchmarks/results', () => {
    expect(pageFor('/benchmarks/results')).toBe(BenchmarkResults);
  });

  it('formats numbers as the Jinja pages did', () => {
    expect(number(0.5, 'fraction')).toBe('0.5000');
    expect(number(0.0004, 's')).toBe('<0.001');
    expect(number(0.25, 's')).toBe('0.250');
    expect(number(1234567)).toBe('1.2M');
    expect(number(999.96)).toBe('1.0K');
    expect(number(null)).toBe('—');
  });

  it('passes only its filters to the API', () => {
    expect(resultsQuery('?benchmark=tables&q=a&said=x&evidence=gaps&node=jpk-main')).toBe('benchmark=tables&q=a&evidence=gaps&node=jpk-main');
  });

  it('sorts measurements by a column with missing values last', () => {
    const rows = payload().results.rows;
    expect(sortRows(rows, { column: 'speed', down: true }).map((row) => row.model)).toEqual(['beta', 'alpha', 'gamma']);
    expect(sortRows(rows, { column: 'model', down: false }).map((row) => row.model)).toEqual(['alpha', 'beta', 'gamma']);
  });

  it('draws the heatmap with coloured links, flags and gaps', async () => {
    serve({ '/api/v1/benchmarks/results': payload() }, '/benchmarks/results');
    show(BenchmarkResults);
    const heatmap = await screen.findByRole('table', { name: 'Saved scores by model and benchmark' });
    const cell = within(heatmap).getByRole('link', { name: 'alpha, JSON schema: 92.5' });
    expect(cell.getAttribute('href')).toBe('/benchmarks/run/r1');
    expect(cell.getAttribute('style')).toContain('var(--color-success) 100%');
    expect(within(heatmap).getByRole('link', { name: 'beta, Reasoning: —' }).getAttribute('href')).toBe('/benchmarks/runs?benchmark=reasoning');
    expect(within(heatmap).getByLabelText('Settings changed; saved result uses recorded configuration')).toBeTruthy();
    expect(within(heatmap).getByLabelText('Rerun recommended: protocol')).toBeTruthy();
    expect(screen.getByText('50%')).toBeTruthy();
  });

  it('shows the measurements, findings and leaders with the baseline marked', async () => {
    serve({ '/api/v1/benchmarks/results': payload() }, '/benchmarks/results');
    show(BenchmarkResults);
    const table = await screen.findByRole('table', { name: 'JSON schema measurements' });
    expect(within(table).getByText('0.9250')).toBeTruthy();
    expect(within(table).getByText('Not run')).toBeTruthy();
    expect(within(table).getByRole('columnheader', { name: /Throughput/ })).toBeTruthy();
    expect(screen.getByText('92.5 %')).toBeTruthy();
    expect(screen.getByText('3 unscored pairs')).toBeTruthy();
    expect(screen.getByText('+12.5 pp')).toBeTruthy();
    expect(screen.getByText(/Baseline: beta\. Deltas use saved scores/)).toBeTruthy();
    expect(document.querySelector('#results-leaderboard [data-baseline]')?.textContent).toContain('beta');
  });

  it('focuses a benchmark from its heatmap heading and keeps it in the address', async () => {
    serve({ '/api/v1/benchmarks/results': payload() }, '/benchmarks/results');
    show(BenchmarkResults);
    fireEvent.click(await screen.findByRole('button', { name: 'Reasoning' }));
    await waitFor(() => expect(location.search).toBe('?benchmark=reasoning'));
  });

  it('drops an older link\u2019s other model family from the address', async () => {
    serve({ '/api/v1/benchmarks/results': payload() }, '/benchmarks/results?kind=audio&family=embedding&benchmark=json_schema');
    show(BenchmarkResults);
    await waitFor(() => expect(location.search).toBe('?benchmark=json_schema'));
  });

  it('offers the family pills only when both families are enabled', async () => {
    serve({ '/api/v1/benchmarks/results': payload({ kinds: ['llm'] }) }, '/benchmarks/results');
    show(BenchmarkResults);
    await screen.findByRole('table', { name: 'JSON schema measurements' });
    expect(screen.queryByRole('navigation', { name: 'Model family' })).toBeNull();
  });

  it('shows node selector pills above the heatmap and renders context, speed and load time columns', async () => {
    const withNodes = payload({
      heatmap: {
        ...payload().heatmap,
        nodes: ['node-a', 'node-b'],
        node: 'node-a',
        node_benchmarks: [
          { id: 'context', name: 'Context', unit: 'tokens', green: 'high' },
          { id: 'speed', name: 'Speed', unit: 'tokens/s', green: 'high' },
          { id: 'load', name: 'Load time', unit: 's', green: 'low' },
        ],
        node_cells: {
          alpha: {
            context: { ...run({ id: 'c1', good: 100 }), value: 262144 },
            speed: { ...run({ id: 's1', good: 100 }), value: 84.4 },
            load: { ...run({ id: 'l1', good: 0 }), value: 18.5 },
          },
          beta: {
            load: { ...run({ id: 'l2', good: 100 }), value: 4.2 },
          },
        },
      },
    });
    serve({ '/api/v1/benchmarks/results': withNodes }, '/benchmarks/results');
    show(BenchmarkResults);
    const nav = await screen.findByRole('navigation', { name: 'Compute node' });
    expect(within(nav).getByRole('link', { name: 'node-a' }).getAttribute('aria-current')).toBe('page');
    const heatmap = screen.getByRole('table', { name: 'Saved scores by model and benchmark' });
    const ctxCell = within(heatmap).getByRole('link', { name: 'alpha, Context (node-a): 262.1K tokens' });
    expect(ctxCell.getAttribute('href')).toBe('/benchmarks/run/c1');
    expect(ctxCell.getAttribute('style')).toContain('var(--color-success) 100%');
    expect(within(heatmap).getByRole('link', { name: 'alpha, Speed (node-a): 84.4 tokens/s' }).getAttribute('href')).toBe('/benchmarks/run/s1');
    expect(within(heatmap).getByRole('link', { name: 'alpha, Load time (node-a): 18.5 s' }).getAttribute('href')).toBe('/benchmarks/run/l1');
    expect(within(heatmap).getByRole('link', { name: 'beta, Context (node-a): —' }).getAttribute('href')).toBe('/benchmarks/node-measurements?kind=llm&benchmark=context');
    fireEvent.click(within(nav).getByRole('link', { name: 'node-b' }));
    await waitFor(() => expect(location.search).toBe('?node=node-b'));
  });
});
