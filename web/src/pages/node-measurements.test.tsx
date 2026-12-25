import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { pageFor } from '../routes';
import { measurementsQuery, NodeMeasurements, sortRows, type Cell, type MeasurementsPayload } from './NodeMeasurements';
import type { ResultRun } from './benchmarks/format';
import type { Target, Workspace } from './benchmarks/RunWorkspace';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); });

const run = (more: Partial<ResultRun> = {}): ResultRun => ({
  id: 'r1', score: 32768, metrics: {}, ended: '2026-12-24T10:00:00+00:00', version: 1, latest_version: 1,
  rerun: [], settings_changed: false, context_size: null, status_label: 'Completed', ...more,
});
const cell = (node: string, more: Partial<Cell> = {}): Cell => ({
  node, state: 'current', note: 'Current', value: 32768, score: 32768, value_text: '32,768', score_text: '32768',
  best_value: false, best_score: false, run: run(), ...more,
});
const target = (model: string, node: string, more: Partial<Target> = {}): Target => ({
  node, target: { model, machine: node }, result: null, reason: '', active: false, missing: true, context: 8192, ...more,
});
const workspace = (more: Partial<Workspace> = {}): Workspace => ({
  benchmarks: [{ id: 'context', name: 'Context', enabled: true }, { id: 'speed', name: 'Speed', enabled: true }],
  benchmark: { id: 'context', name: 'Context', summary: 'Finds the largest context that loads.', enabled: true },
  may_run: true, may_stop: true, paused: false,
  nodes: [{ name: 'jpk-main', state: 'ready', hostname: 'jpk-main', selectable: 2, running: 1, queued: 1, models: 2 },
    { name: 'k-srv', state: 'ready', hostname: 'k-srv', selectable: 1, running: 0, queued: 0, models: 1 }],
  models: [
    { id: 'alpha', kind: 'llm', engines: ['llama_cpp'], targets: [target('alpha', 'jpk-main', { result: run({ id: 'r9' }), missing: false }), target('alpha', 'k-srv')] },
    { id: 'beta', kind: 'llm', engines: [], targets: [target('beta', 'jpk-main'), target('beta', 'k-srv', { reason: 'Already queued or running', active: true })] },
  ],
  picked: null,
  running: [{ run: { id: 'q1', model: 'gamma', location: 'jpk-main', benchmark: 'context', version: 1, state: 'running', samples_count: 3, reason: '', may_control: true },
    live: { progress: { completed: 3, total: 10, percent: 30, elapsed_seconds: 3725, eta_seconds: 60 }, metrics: { load_seconds: 0.25 },
      messages: [{ at: '2026-12-24T10:00:00+00:00', text: 'probe at 4096' }] } }],
  queue: [{ id: 'q2', model: 'beta', location: 'k-srv', benchmark: 'context', version: 1, state: 'queued', samples_count: 0, reason: 'Waiting for the node', may_control: false }],
  ...more,
});
const payload = (more: Partial<MeasurementsPayload> = {}): MeasurementsPayload => ({
  kind: 'llm', kinds: ['llm', 'embedding', 'classifier'], type_benchmarks: { llm: 'context', embedding: 'embedding_context', classifier: 'classifier_speed' },
  catalogue_warning: '', inventory_warning: '',
  resource_benchmarks: [{ id: 'context', name: 'Context' }, { id: 'speed', name: 'Speed' }], measured: { id: 'context', name: 'Context' },
  matrix: {
    nodes: [{ id: 'jpk-main', state: 'ready', state_label: 'Ready', hardware: '1 GPU · 24 GiB VRAM', models: 2, current: 1, total: 4 },
      { id: 'k-srv', state: 'ready', state_label: 'Ready', hardware: 'k-srv', models: 1, current: 0, total: 2 }],
    rows: [
      { id: 'beta', engine: 'llama_cpp', quant: 'Q4_K_M', placements: 1, cells: [cell('jpk-main', { value: 65536, value_text: '65,536', best_value: true, run: run({ id: 'r2' }) }), cell('k-srv', { state: 'absent', note: 'Not on node', value: null, score: null, run: null })] },
      { id: 'alpha', engine: '', quant: '', placements: 2, cells: [cell('jpk-main', { state: 'stale', note: 'Settings changed', run: run({ settings_changed: true }) }), cell('k-srv', { state: 'missing', note: 'Not run', value: null, score: null, run: null })] },
    ],
    unit: 'tokens', score_unit: 'tokens', higher: true, score_higher: true, current: 1, total: 6, coverage: '17%',
  },
  workspace: workspace(),
  ...more,
});

describe('Node measurements', () => {
  it('is the page served at /benchmarks/node-measurements', () => {
    expect(pageFor('/benchmarks/node-measurements')).toBe(NodeMeasurements);
  });

  it('passes only the type and benchmark to the API', () => {
    expect(measurementsQuery('?kind=embedding&benchmark=embedding_speed&display=scores&said=x')).toBe('kind=embedding&benchmark=embedding_speed');
  });

  it('sorts by a node with current evidence first, best first, and by name otherwise', () => {
    const rows = payload().matrix.rows;
    expect(sortRows(rows, null, false, true).map((row) => row.id)).toEqual(['alpha', 'beta']);
    expect(sortRows(rows, 0, false, true).map((row) => row.id)).toEqual(['beta', 'alpha']);
  });

  it('draws the summary, nodes, matrix and legend', async () => {
    serve({ '/api/v1/benchmarks/node-measurements': payload() }, '/benchmarks/node-measurements');
    show(NodeMeasurements);
    const table = await screen.findByRole('table', { name: 'Context by model and compute node' });
    expect(screen.getByText('17%')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Inspect jpk-main column' })).toBeTruthy();
    const best = within(table).getByRole('link', { name: /beta, jpk-main, Context: 65,536 tokens/ });
    expect(best.getAttribute('href')).toBe('/benchmarks/run/r2');
    expect(best.closest('td')?.hasAttribute('data-best')).toBe(true);
    expect(within(table).getByText('Not on node')).toBeTruthy();
    expect(within(table).getByLabelText('Settings changed; saved result uses recorded configuration')).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Model type' }).textContent).toContain('Embedders');
  });

  it('switches to scores and sorts a node column, keeping the display in the address', async () => {
    serve({ '/api/v1/benchmarks/node-measurements': payload() }, '/benchmarks/node-measurements');
    show(NodeMeasurements);
    await screen.findByRole('table', { name: 'Context by model and compute node' });
    fireEvent.change(screen.getByLabelText('Display'), { target: { value: 'scores' } });
    await waitFor(() => expect(location.search).toBe('?display=scores'));
    fireEvent.click(screen.getByRole('button', { name: 'jpk-main' }));
    const rows = [...document.querySelectorAll('[data-measurement-row]')].map((row) => row.getAttribute('data-model'));
    expect(rows).toEqual(['beta', 'alpha']);
    expect(screen.getByRole('columnheader', { name: /jpk-main/ }).getAttribute('aria-sort')).toBe('descending');
  });

  it('builds a reviewed batch of exact targets and posts it with its return page', async () => {
    serve({ '/api/v1/benchmarks/node-measurements': payload() }, '/benchmarks/node-measurements');
    show(NodeMeasurements);
    await screen.findByText('Start a run');
    expect(screen.getByLabelText('Select beta at k-srv')).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByRole('button', { name: 'Select missing & changed' }));
    expect(screen.getByText('2 runs selected')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Find a model'), { target: { value: 'alp' } });
    expect(screen.getByText('1 of 2 models')).toBeTruthy();
    expect(screen.getByText('1 selected outside this search. Review includes all selections.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Review & queue' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('2 runs · 2 models · 2 nodes · Context')).toBeTruthy();
    const form = within(dialog).getByRole('button', { name: 'Queue reviewed runs' }).closest('form')!;
    expect(form.getAttribute('action')).toBe('/benchmarks/node-measurements');
    const sent = new FormData(form);
    expect(sent.getAll('run-target').map((value) => JSON.parse(String(value)))).toEqual([{ model: 'alpha', machine: 'k-srv' }, { model: 'beta', machine: 'jpk-main' }]);
    expect(sent.get('return_page')).toBe('node-measurements');
    expect(sent.get('benchmark')).toBe('context');
  });

  it('shows running work with its progress and log, and the queue with its controls', async () => {
    serve({ '/api/v1/benchmarks/node-measurements': payload() }, '/benchmarks/node-measurements');
    show(NodeMeasurements);
    const running = await screen.findByRole('article', { name: 'gamma at jpk-main' });
    expect(within(running).getByText('3 / 10 samples · 30%')).toBeTruthy();
    expect(within(running).getByText('01:02:05')).toBeTruthy();
    expect(within(running).getByText('0.250')).toBeTruthy();
    expect(within(running).getByLabelText('Latest benchmark log').textContent).toContain('probe at 4096');
    expect(within(running).getByRole('button', { name: 'Pause gamma at jpk-main' })).toBeTruthy();
    const queue = screen.getByRole('region', { name: 'Benchmark queue' });
    expect(within(queue).getByText('Waiting for the node')).toBeTruthy();
    expect(within(queue).queryByRole('button', { name: /Stop/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Pause all' })).toBeTruthy();
  });

  it('says what a queued batch did, and lets the notice go', async () => {
    serve({ '/api/v1/benchmarks/node-measurements': payload() }, '/benchmarks/node-measurements?benchmark=context&kind=llm&partial=1&said=Queued+1+run.');
    show(NodeMeasurements);
    expect(await screen.findByText('Queued 1 run.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(location.search).toBe('?benchmark=context&kind=llm'));
  });

  it('says when the measurements are refused', async () => {
    serve({ '/api/v1/benchmarks/node-measurements': 503 }, '/benchmarks/node-measurements');
    show(NodeMeasurements);
    expect(await screen.findByText('Refused.')).toBeTruthy();
  });
});
