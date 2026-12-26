import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { pageFor } from '../routes';
import { BenchmarkManage, groupsOf, matches, type Definition, type ManagePayload } from './BenchmarkManage';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); });

const bench = (id: string, more: Partial<Definition> = {}): Definition => ({
  id, name: id, version: 1, summary: `${id} summary`, method: `${id} method`, formula: `${id}_value`, green: 'high', server: 'reuse',
  enabled: true, quality: true, classifier: false, values: [{ key: `${id}_value`, unit: '%', description: `What ${id} measures.` }],
  values_note: 'Quality percentages use recorded case results.', ...more,
});
const payload = (more: Partial<ManagePayload> = {}): ManagePayload => ({
  catalogue_warning: '',
  benchmarks: [bench('extraction', { name: 'Extraction' }), bench('load', { name: 'Load time', quality: false, server: 'fresh', formula: '1 / load_seconds' }),
    bench('classifier_speed', { name: 'Classifier speed', quality: false, classifier: true, enabled: false })],
  ...more,
});
const formula = () => document.getElementById('formula') as HTMLInputElement;

describe('Manage', () => {
  it('is the page for its address', () => {
    expect(pageFor('/benchmarks/manage')).toBe(BenchmarkManage);
  });

  it('groups benchmarks and searches their name, id and summary', () => {
    const groups = groupsOf(payload().benchmarks);
    expect(groups.map(([name, items]) => [name, items.map((one) => one.id)])).toEqual([
      ['Language quality', ['extraction']], ['Node measurements', ['load']], ['Classifier', ['classifier_speed']]]);
    expect(matches(bench('load', { name: 'Load time' }), 'TIME')).toBe(true);
    expect(matches(bench('load'), 'speed')).toBe(false);
  });

  it('shows the inventory and opens the benchmark the address names', async () => {
    serve({ '/api/v1/benchmarks/manage': payload() }, '/benchmarks/manage?benchmark=load');
    show(BenchmarkManage);
    expect(await screen.findByRole('heading', { name: 'Load time' })).toBeTruthy();
    expect(document.getElementById('total-count')?.textContent).toBe('3');
    expect(document.getElementById('enabled-count')?.textContent).toBe('2');
    expect(document.getElementById('quality-count')?.textContent).toBe('1');
    expect(formula().value).toBe('1 / load_seconds');
    expect(document.getElementById('server')).toBeNull();
    expect(screen.getByText(/Resource measurements always load a fresh server. The server mode is fixed/)).toBeTruthy();
    expect(document.querySelector('[data-benchmark="load"]')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('keeps a draft across switches, marks it unsaved and discards it', async () => {
    serve({ '/api/v1/benchmarks/manage': payload() }, '/benchmarks/manage');
    show(BenchmarkManage);
    await screen.findByRole('heading', { name: 'Extraction' });
    fireEvent.change(formula(), { target: { value: 'extraction_value * 2' } });
    expect(screen.getByText('Unsaved changes')).toBeTruthy();
    fireEvent.click(document.querySelector('[data-benchmark="load"]')!);
    await screen.findByRole('heading', { name: 'Load time' });
    expect(document.querySelector('[data-benchmark="extraction"] [data-draft]')).toBeTruthy();
    fireEvent.click(document.querySelector('[data-benchmark="extraction"]')!);
    await screen.findByRole('heading', { name: 'Extraction' });
    expect(formula().value).toBe('extraction_value * 2');
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(formula().value).toBe('extraction_value');
    expect((screen.getByRole('button', { name: 'Save settings' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('inserts a recorded value and filters the values', async () => {
    serve({ '/api/v1/benchmarks/manage': payload() }, '/benchmarks/manage');
    show(BenchmarkManage);
    await screen.findByRole('heading', { name: 'Extraction' });
    fireEvent.change(formula(), { target: { value: '' } });
    fireEvent.click(document.querySelector('[data-insert="parameter_count"]')!);
    expect(formula().value).toBe('parameter_count');
    expect(screen.getByText('6 of 6 values shown')).toBeTruthy();
    fireEvent.change(document.getElementById('value-search')!, { target: { value: 'gguf' } });
    expect(screen.getByText('3 of 6 values shown')).toBeTruthy();
    fireEvent.change(document.getElementById('value-search')!, { target: { value: 'nothing like it' } });
    expect(screen.getByText('No matching values. Clear the search to see all measurements.')).toBeTruthy();
  });

  it('saves the settings and says so; a refusal keeps the draft', async () => {
    let refuse = true;
    const asked = serve({
      '/api/v1/benchmarks/manage': payload(),
      'POST /api/v1/benchmarks/manage': () => (refuse ? 400 : { said: 'Saved.', ...payload({ benchmarks: [bench('extraction', { name: 'Extraction', formula: 'extraction_value * 2' })] }) }),
    }, '/benchmarks/manage');
    show(BenchmarkManage);
    await screen.findByRole('heading', { name: 'Extraction' });
    fireEvent.change(formula(), { target: { value: 'extraction_value * 2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByText('Refused.')).toBeTruthy();
    expect(formula().value).toBe('extraction_value * 2');
    refuse = false;
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    await waitFor(() => expect(screen.getByText('All changes saved')).toBeTruthy());
    expect(asked.filter((one) => one.startsWith('POST'))).toEqual(['POST /api/v1/benchmarks/manage', 'POST /api/v1/benchmarks/manage']);
  });

  it('says when there is nothing to configure and when compute is not answering', async () => {
    serve({ '/api/v1/benchmarks/manage': payload({ benchmarks: [], catalogue_warning: 'Compute is not answering.' }) }, '/benchmarks/manage');
    show(BenchmarkManage);
    expect(await screen.findByText('No benchmark definitions')).toBeTruthy();
    expect(screen.getByText('Compute is not answering.')).toBeTruthy();
    expect(document.getElementById('formula')).toBeNull();
  });
});
