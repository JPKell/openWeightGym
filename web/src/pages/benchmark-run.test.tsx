import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { pageFor } from '../routes';
import { BenchmarkRun } from './BenchmarkRun';
import { columnsOf, evidenceViews, filterRecords, samplesCsv, shownFields, type Record_, type RunPayload, type Sample } from './benchmark-run/run';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); sessionStorage.clear(); });

const record = (index: number, more: Partial<Record_> = {}): Record_ => ({
  index, id: `case-${index}`, state: 'passed', category: 'records', budget: 512, cpu_ram: null, cpu: false, values: { load_seconds: index }, ...more,
});
const sample = (id: string, more: Partial<Sample> = {}): Sample => ({
  id, values: { success: true, context_tokens: 4096, input_tokens: 512, output_tokens: 16, correct: 4, checks: 4, request_seconds: 0.512 },
  evidence: { prompt: 'Exact <b>input</b>', answer: '{"total": 1}', case: { expected: { total: 1 } },
    checks: [{ field: 'total', passed: true, expected: 1, actual: 1 }] }, log: 'server log', output: 'raw output', ...more,
});
const payload = (more: Partial<RunPayload['detail']> = {}, briefing: Partial<RunPayload['briefing']> = {}): RunPayload => ({
  detail: {
    id: 'batch_1', model: 'alpha', model_at_run: '', state: 'completed', benchmark: 'extraction', version: 2, latest_version: 3,
    location: 'jpk-main', created: '2026-12-24T10:00:00+00:00', started: '2026-12-24T10:00:00+00:00', ended: null, retired: false,
    settings_changed: false, context_size: 32768, rerun: [], score: 87.5, formula: 'accuracy', samples_count: 2, reason: 'manual',
    user: 'jordan', fingerprint: 'fp123', has_plan: true, environment: { engine: 'llama.cpp', engine_hash: 'abcdef1234567890', machine: { host: 'atlas' } },
    subject: {}, metrics: { unsupported_cases: 1 }, transport: '', dataset: 'retrieval-v3',
    breakdown: [{ input_tokens: 512, category: 'records', accuracy: 75, passed_cases: 1, cases: 2, available_cases: 1, unsupported_cases: 1,
      invented_fields: 1, absent_fields: 2, invention: 50, start_accuracy: 100, middle_accuracy: 50, end_accuracy: 0 }],
    samples: [sample('case-1'), sample('case-2', { values: { success: false, unsupported: true, error: 'Unsupported mode' }, evidence: { case: {}, checks: [] } })],
    messages: [{ at: '2026-12-24T10:00:00+00:00', text: 'started' }], ...more,
  },
  briefing: {
    name: 'Extraction', unit: '%', method: 'Checks each field.', quality: true, embedding: false, classifier: false,
    rows: [{ index: 1, id: 'case-1', state: 'passed', category: 'records', budget: 512, cpu_ram: null, cpu: false },
      { index: 2, id: 'case-2', state: 'unsupported', category: 'records', budget: 2048, cpu_ram: null, cpu: false }],
    counts: { passed: 1, failed: 0, unsupported: 1, unavailable: 0, ungraded: 0, executed: 1 }, cpu: false, planned: 6,
    chart: [{ budget: 512, value: 100 }, { budget: 2048, value: null }], chart_label: 'Correct checks', chart_unit: '%',
    chart_title: 'Performance across input sizes', chart_budget_label: 'Input budget (tokens)', chart_note: 'Field-check accuracy.',
    summary: 'Saved results, with the evidence behind them.', timing_value: 0.028, timing_label: 'First token', timing_note: 'seconds · saved benchmark summary',
    ...briefing,
  },
  baselines: [{ id: 'batch_0', model: 'alpha', created: '2026-12-23T10:00:00+00:00', version: 2 }],
  regression: null, regression_error: '',
});

describe('A benchmark run', () => {
  it('is the page served at /benchmarks/run/ID', () => {
    expect(pageFor('/benchmarks/run/batch_0123abcd')).toBe(BenchmarkRun);
    expect(pageFor('/benchmarks/run/a/b')).toBeNull();
  });

  it('lays out columns for text, embedding and CPU runs', () => {
    const titles = (embedding: boolean, plan: boolean, cpu: boolean) => columnsOf(embedding, plan, cpu).map((column) => column.title);
    expect(titles(false, true, false)).toContain('Correct checks');
    expect(titles(false, false, false)).not.toContain('Answer');
    expect(titles(true, false, false)).toEqual(expect.arrayContaining(['Input tokens/s', 'Embeddings/s', 'Dimensions']));
    expect(titles(true, false, false)).not.toContain('First token (s)');
    expect(titles(false, false, true).slice(-2)).toEqual(['GPU MiB', 'CPU peak RAM (MiB)']);
    expect(shownFields('all', false)).toBeNull();
    expect([...shownFields('memory', false)!]).toContain('peak_ram_mib');
  });

  it('filters by words, outcome and budget, and sorts with missing values last', () => {
    const records = [record(1), record(2, { state: 'failed', budget: 2048 }), record(3, { state: 'unavailable', values: {} })];
    const none = new Map<string, string>();
    expect(filterRecords(records, { find: 'CASE-2', outcome: 'all', budget: 'all', order: '' }, none).map((one) => one.index)).toEqual([2]);
    expect(filterRecords(records, { find: '', outcome: 'unscored', budget: 'all', order: '' }, none).map((one) => one.index)).toEqual([3]);
    expect(filterRecords(records, { find: '', outcome: 'all', budget: '2048', order: '' }, none).map((one) => one.index)).toEqual([2]);
    expect(filterRecords(records, { find: '', outcome: 'all', budget: 'all', order: '-load_seconds' }, none).map((one) => one.index)).toEqual([2, 1, 3]);
    expect(filterRecords(records, { find: '', outcome: 'regression', budget: 'all', order: '' }, new Map([['case-1', 'new failure']])).map((one) => one.index)).toEqual([1]);
  });

  it('exports CSV with every measurement and quotes formula-like cells', () => {
    const records = [record(1, { id: '=SUM(A1)', values: { load_seconds: 0.284, note: 'a "b"' } })];
    expect(samplesCsv(records, records)).toBe('"id","state","load_seconds","note"\r\n"\'=SUM(A1)","passed","0.284","a ""b"""');
  });

  it('offers only the evidence a sample kept', () => {
    expect(evidenceViews(sample('x'), false)).toEqual(['Exact rendered input', 'Graded final answer', 'Checks and answer key', 'Server log', 'Measurements', 'Raw output']);
    expect(evidenceViews(sample('x', { evidence: null }), true)).toEqual(['Embedding receipt', 'Server log', 'Measurements', 'Raw output']);
  });

  it('draws the verdict, passport, chart, breakdown and the selected sample', async () => {
    serve({ '/api/v1/benchmarks/run/batch_1': payload() }, '/benchmarks/run/batch_1');
    show(BenchmarkRun);
    expect(await screen.findByRole('heading', { name: 'alpha' })).toBeTruthy();
    expect(screen.getByText('Saved results, with the evidence behind them.')).toBeTruthy();
    expect(screen.getByText(/Made under version 2 of this benchmark, which is now at version 3/)).toBeTruthy();
    const passport = screen.getByRole('complementary', { name: 'Run passport' });
    expect(within(passport).getByText('abcdef123456')).toBeTruthy();
    expect(within(passport).getByText('32,768')).toBeTruthy();
    expect(within(passport).getByRole('link', { name: 'fp123' }).getAttribute('href')).toBe('/fingerprints?start=fp123');
    expect(screen.getByRole('img', { name: /Correct checks\. 512 tokens: 100 %; 2048 tokens: — %/ })).toBeTruthy();
    expect(screen.getByText('Invented / absent')).toBeTruthy();
    expect(screen.getByText('1 / 2 (50.0%)')).toBeTruthy();
    expect(screen.getByText('Unsupported')).toBeTruthy();
    expect(screen.getByText('1 of 2 filtered samples', { exact: false })).toBeTruthy();
    const evidence = document.getElementById('sample-1')!;
    expect(within(evidence).getByText('{"total": 1}')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Exact rendered input' }));
    expect(within(document.getElementById('sample-1')!).getByText('Exact <b>input</b>')).toBeTruthy();
    expect(sessionStorage.getItem('weightroom-run-evidence:anonymous:batch_1')).toBe('Exact rendered input');
  });

  it('keeps the sample filters, columns and order in the address', async () => {
    serve({ '/api/v1/benchmarks/run/batch_1': payload() }, '/benchmarks/run/batch_1');
    show(BenchmarkRun);
    fireEvent.change(await screen.findByLabelText('Filter outcome'), { target: { value: 'unscored' } });
    expect(location.search).toBe('?outcome=unscored');
    expect(screen.getByText('1 of 2 samples')).toBeTruthy();
    expect(within(document.getElementById('sample-2')!).getByText('Unsupported mode')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Memory' }));
    expect(new URLSearchParams(location.search).get('columns')).toBe('memory');
    expect(screen.queryByRole('button', { name: 'Input tokens ↕' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'GPU MiB ↕' }));
    expect(new URLSearchParams(location.search).get('order')).toBe('peak_gpu_mib');
    fireEvent.click(screen.getByRole('button', { name: 'GPU MiB ↕' }));
    expect(new URLSearchParams(location.search).get('order')).toBe('-peak_gpu_mib');
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect(new URLSearchParams(location.search).has('outcome')).toBe(false);
  });

  it('opens the sample a link names and compares against a chosen baseline', async () => {
    const asked: string[] = [];
    serve({ '/api/v1/benchmarks/run/batch_1': (path: string) => { asked.push(path); return payload(); } }, '/benchmarks/run/batch_1#sample-2');
    show(BenchmarkRun);
    expect(await screen.findByText('case-2 · 2 of 2 filtered samples', { exact: false })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Baseline run'), { target: { value: 'batch_0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Compare cases' }));
    expect(new URLSearchParams(location.search).get('baseline')).toBe('batch_0');
    await waitFor(() => expect(asked.some((path) => path.endsWith('?baseline=batch_0'))).toBe(true));
  });

  it('shows a run with no samples and a refused run', async () => {
    serve({ '/api/v1/benchmarks/run/batch_1': payload({ samples: [], samples_count: 0, breakdown: [], has_plan: false },
      { rows: [], chart: [], summary: 'No samples recorded for this run.' }) }, '/benchmarks/run/batch_1');
    show(BenchmarkRun);
    expect(await screen.findByText('No samples recorded for this run.', { selector: 'td' })).toBeTruthy();
    expect(screen.getByText('No chart measurements recorded.')).toBeTruthy();
    expect(screen.getByText('No sample selected. Choose a sample from the measurements.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Export filtered CSV ↓' }) as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    serve({ '/api/v1/benchmarks/run/batch_1': 404 }, '/benchmarks/run/batch_1');
    show(BenchmarkRun);
    expect(await screen.findByText('Refused.')).toBeTruthy();
  });
});
