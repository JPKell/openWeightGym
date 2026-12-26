import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { pageFor } from '../routes';
import { BenchmarkRuns, runsQuery, setupAgain, type HistoryRun, type RunsPayload } from './BenchmarkRuns';
import type { Target, Workspace } from './benchmarks/RunWorkspace';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); });

const target = (model: string, node: string, more: Partial<Target> = {}): Target => ({
  node, target: { model, machine: node }, result: null, reason: '', active: false, missing: true, context: 8192, ...more,
});
const workspace = (more: Partial<Workspace> = {}): Workspace => ({
  benchmarks: [{ id: 'load', name: 'Load time', enabled: true }, { id: 'extraction', name: 'Extraction', enabled: true }],
  benchmark: { id: 'load', name: 'Load time', summary: 'How long a model takes to load.', enabled: true },
  may_run: true, may_stop: true, paused: false,
  nodes: [{ name: 'jpk-main', state: 'ready', hostname: 'jpk-main', selectable: 2, running: 0, queued: 0, models: 2 }],
  models: [
    { id: 'alpha', kind: 'llm', engines: ['llama_cpp'], targets: [target('alpha', 'jpk-main')] },
    { id: 'beta', kind: 'llm', engines: [], targets: [target('beta', 'jpk-main')] },
  ],
  picked: null, running: [], queue: [], ...more,
});
const finished = (more: Partial<HistoryRun> = {}): HistoryRun => ({
  id: 'r1', state: 'completed', model: 'alpha', location: 'jpk-main', benchmark: 'load', version: 2,
  started: '2026-12-24T10:00:00+00:00', reason: '',
  result: { id: 'r1', score: 4.25, metrics: {}, ended: null, version: 2, latest_version: 2, rerun: [], settings_changed: true }, ...more,
});
const payload = (more: Partial<RunsPayload> = {}): RunsPayload => ({
  catalogue_warning: '', inventory_warning: '',
  nodes: [{ name: 'front', state: 'front', hostname: '', models: 0, running: 0, queued: 0 },
    { name: 'jpk-main', state: 'ready', hostname: 'jpk-main.lan', models: 2, running: 1, queued: 3 }],
  outstanding: ['alpha', 'beta'],
  workspace: workspace(),
  history: { runs: [finished(), finished({ id: 'r2', state: 'failed', reason: 'Out of memory', result: null })],
    page: 1, pages: 2, per_page: 25, total: 30, all_total: 31, q: '', node: '', outcome: '' },
  ...more,
});

describe('Runs', () => {
  it('is the page served at /benchmarks/runs', () => {
    expect(pageFor('/benchmarks/runs')).toBe(BenchmarkRuns);
  });

  it('passes the benchmark, chosen target and history filters to the API, and nothing else', () => {
    expect(runsQuery('?benchmark=load&pick_model=a&pick_node=n&q=x&history_node=n&outcome=failed&per_page=10&page=2&said=Saved.'))
      .toBe('benchmark=load&pick_model=a&pick_node=n&q=x&history_node=n&outcome=failed&per_page=10&page=2');
  });

  it('sets up a finished run again on its benchmark, model and node', () => {
    expect(setupAgain(finished())).toBe('/benchmarks/runs?benchmark=load&pick_model=alpha&pick_node=jpk-main#benchmark-choice');
  });

  it('draws the nodes, the workspace, outstanding work and the history', async () => {
    serve({ '/api/v1/benchmarks/runs': payload() }, '/benchmarks/runs');
    show(BenchmarkRuns);
    const nodes = await screen.findByRole('region', { name: 'All configured nodes' });
    expect(within(nodes).getByText('2 nodes visible · 0 running')).toBeTruthy();
    expect(within(nodes).getAllByText('Control node')).toHaveLength(2); // the node's name and its state
    expect(within(nodes).getByText('jpk-main.lan · 2 compatible models')).toBeTruthy();
    expect(within(nodes).getByText('1 running · 3 queued')).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Select alpha at jpk-main' })).toBeTruthy();
    const outstanding = document.getElementById('outstanding-model') as HTMLSelectElement;
    expect(outstanding.name).toBe('model');
    expect([...outstanding.options].map((option) => option.value)).toEqual(['alpha', 'beta']);
    expect(outstanding.form?.querySelector<HTMLInputElement>('[name=action]')?.value).toBe('outstanding');
    const history = screen.getByRole('table', { name: 'Finished benchmark runs' });
    expect(screen.getByText('30 matching / 31 retained runs · Page 1 / 2')).toBeTruthy();
    expect(within(history).getAllByRole('link', { name: 'alpha' }).map((link) => link.getAttribute('href'))).toEqual(['/benchmarks/run/r1', '/benchmarks/run/r2']);
    expect(within(history).getByText('4.3')).toBeTruthy();
    expect(within(history).getByRole('img', { name: /Settings changed/ })).toBeTruthy();
    expect(within(history).getByText('Out of memory')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Next' }).getAttribute('href')).toBe('/benchmarks/runs?page=2#benchmark-history');
  });

  it('starts with the chosen target ticked', async () => {
    serve({ '/api/v1/benchmarks/runs': payload({ workspace: workspace({ picked: { model: 'beta', node: 'jpk-main' } }) }) },
      '/benchmarks/runs?pick_model=beta&pick_node=jpk-main');
    show(BenchmarkRuns);
    const box = await screen.findByRole('checkbox', { name: 'Select beta at jpk-main' }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect(screen.getByText('1 run selected')).toBeTruthy();
  });

  it('keeps history filters in the address and starts their pages again', async () => {
    serve({ '/api/v1/benchmarks/runs': payload() }, '/benchmarks/runs?benchmark=load&page=2');
    show(BenchmarkRuns);
    fireEvent.change(await screen.findByLabelText('Outcome'), { target: { value: 'failed' } });
    expect(location.search).toBe('?benchmark=load&outcome=failed');
    fireEvent.change(screen.getByLabelText('Find a run'), { target: { value: ' alpha ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Filter history' }));
    expect(new URLSearchParams(location.search).get('q')).toBe('alpha');
    fireEvent.change(screen.getByLabelText('Runs per page'), { target: { value: '25' } });
    expect(new URLSearchParams(location.search).has('per_page')).toBe(false);
  });

  it('changing what to measure keeps the history filters and drops the chosen target', async () => {
    serve({ '/api/v1/benchmarks/runs': payload() }, '/benchmarks/runs?benchmark=load&pick_model=a&pick_node=b&outcome=failed');
    show(BenchmarkRuns);
    fireEvent.change(await screen.findByLabelText('What to measure'), { target: { value: 'extraction' } });
    expect(location.search).toBe('?outcome=failed&benchmark=extraction');
  });

  it('shows what a queued batch said and the empty history', async () => {
    serve({ '/api/v1/benchmarks/runs': payload({ history: { ...payload().history, runs: [], total: 0, all_total: 0, pages: 1 } }) },
      '/benchmarks/runs?partial=1&said=Queued%201%20run.');
    show(BenchmarkRuns);
    expect(await screen.findByText('Queued 1 run.')).toBeTruthy();
    expect(await screen.findByText('No finished runs yet.')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Next' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(location.search).toBe(''));
  });

  it('says when the runs cannot be read', async () => {
    serve({ '/api/v1/benchmarks/runs': 503 }, '/benchmarks/runs');
    show(BenchmarkRuns);
    expect(await screen.findByText('Refused.')).toBeTruthy();
  });
});
