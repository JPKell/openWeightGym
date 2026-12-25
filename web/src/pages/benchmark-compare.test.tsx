import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { pageFor } from '../routes';
import { BenchmarkCompare, compareQuery, type ComparePayload } from './BenchmarkCompare';
import type { ResultRun } from './benchmarks/format';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); });

const run = (more: Partial<ResultRun> = {}): ResultRun => ({
  id: 'r1', score: 0.5, metrics: { load_seconds: 2 }, ended: '2026-12-24T10:00:00+00:00', version: 1, latest_version: 1,
  rerun: [], settings_changed: false, context_size: null, status_label: 'Completed', ...more,
});
const payload = (more: Partial<ComparePayload> = {}): ComparePayload => ({
  catalogue_warning: '',
  models: [{ id: 'one', fingerprint: 'abcdef0123456789', selected: true }, { id: 'two', fingerprint: null, selected: false }],
  history_filter: 'all',
  history: [{ id: 'h1', model: 'old-one', fingerprint: 'feedface00112233', ended: '2026-12-20T08:00:00+00:00', selected: false }],
  benchmarks: [{ id: 'load', name: 'Load time', score_unit: '1/s', version: 1, kpis: [['load_seconds', 'Load time', 's']] },
    { id: 'speed', name: 'Speed', score_unit: 'tokens/s', version: 2, kpis: [] }],
  comparisons: ['load', 'speed'],
  columns: [{ model: 'one', fingerprint: 'abcdef0123456789', average_rank: 1.5, rank_count: 1, rank_missing: true, ranks: { load: 1 },
    results: { load: run({ settings_changed: true }), speed: run({ id: 'r2', version: 1, score: 40 }) } }],
  ...more,
});

describe('Compare', () => {
  it('is the page served at /benchmarks/compare', () => {
    expect(pageFor('/benchmarks/compare')).toBe(BenchmarkCompare);
  });

  it('passes only its choices to the API, repeating names', () => {
    expect(compareQuery('?selection=1&model=a&model=b&bench=load&said=x&run=r')).toBe('selection=1&model=a&model=b&bench=load&run=r');
  });

  it('lays the chosen columns side by side with ranks, flags and older versions', async () => {
    serve({ '/api/v1/benchmarks/compare': payload() }, '/benchmarks/compare');
    show(BenchmarkCompare);
    const table = await screen.findByRole('table', { name: 'Benchmarks side by side' });
    expect(within(table).getByRole('link', { name: 'abcdef012345' }).getAttribute('href')).toBe('/fingerprints?start=abcdef0123456789');
    expect(within(table).getByText('1.5')).toBeTruthy();
    expect(within(table).getByTitle('Missing results that another selected model has')).toBeTruthy();
    expect(within(table).getByText('Older version · unranked')).toBeTruthy();
    expect(within(table).getByRole('link', { name: /^0\.5/ }).getAttribute('href')).toBe('/benchmarks/run/r1');
    expect(within(table).getByLabelText('Settings changed; saved result uses recorded configuration')).toBeTruthy();
    expect(within(table).getByText('2.0')).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Jump to benchmark' }).textContent).toContain('Speed');
  });

  it('keeps every choice in the address at once, with runs chosen outside the filter', async () => {
    serve({ '/api/v1/benchmarks/compare': payload() }, '/benchmarks/compare?model=one&run=h9');
    show(BenchmarkCompare);
    fireEvent.click(await screen.findByLabelText('two'));
    expect(screen.getByLabelText('two')).toHaveProperty('checked', true);
    await waitFor(() => expect(location.search).toBe('?selection=1&model=one&model=two&run=h9&bench=load&bench=speed'));
    fireEvent.click(screen.getByLabelText('Speed'));
    await waitFor(() => expect(location.search).toBe('?selection=1&model=one&model=two&run=h9&bench=load'));
    fireEvent.click(screen.getByRole('button', { name: 'Other quants' }));
    await waitFor(() => expect(location.search).toContain('history_filter=quants'));
  });

  it('asks for a model and a benchmark when nothing is chosen', async () => {
    serve({ '/api/v1/benchmarks/compare': payload({ columns: [] }) }, '/benchmarks/compare');
    show(BenchmarkCompare);
    expect(await screen.findByText('Choose at least one model and one benchmark to lay out their measurements side by side.')).toBeTruthy();
  });

  it('says when the results are refused', async () => {
    serve({ '/api/v1/benchmarks/compare': 503 }, '/benchmarks/compare');
    show(BenchmarkCompare);
    expect(await screen.findByText('Refused.')).toBeTruthy();
  });
});
