import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pageFor } from '../routes';
import { serve, show } from '../test/serve';
import { Extraction } from './Extraction';
import { blank, draftFrom, parseCorrection, resultState, settled, specFor, stale, type Item, type Job } from './extraction/api';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); });

const asset = { id: 'exa_1', name: 'receipt.png', width: 600, height: 800 };
const receipt = (more: Partial<Job> = {}): Job => ({
  id: 'ext_1', asset_id: 'exa_1', asset, status: 'needs_review', task: 'receipt', output_format: 'json',
  spec: { asset_id: 'exa_1', task: 'receipt', model: 'vision', output_format: 'json', detail: 'concise', instructions: '', keep_breaks: true, mark_unclear: true, temporary: true },
  data: { merchant: 'Cedar Market', tax: null, total: '23.52', items: [{ description: 'Coffee', quantity: 1, amount: '4.50' }] },
  text: '{"merchant":"Cedar Market"}', warnings: [{ code: 'tax_unreadable', path: 'tax' }], provenance: { model: 'vision', node: 'jpk-main' },
  usage: { total_tokens: 120 }, revision: 1, reviewed: false, created: 1_700_000_000, ...more,
});

describe('Image extraction', () => {
  it('is the page for its address and builds requests as the old desk did', () => {
    expect(pageFor('/chat/extraction')).toBe(Extraction);
    const draft = { ...blank('vision'), task: 'custom' as const, schema: '{bad' };
    expect(() => specFor('exa_1', draft)).toThrow('valid JSON');
    expect(specFor('exa_1', { ...draft, schema: '{"type":"object"}' }).schema).toEqual({ type: 'object' });
    expect(settled({ ...blank(), task: 'text', format: 'csv' }).format).toBe('json');
    expect(settled({ ...blank(), task: 'table', format: 'csv' }).format).toBe('csv');
    expect(parseCorrection('null')).toBe('Corrections must be a JSON object.');
    expect(parseCorrection('{"a":1}')).toEqual({ a: 1 });
    const job = receipt();
    const item: Item = { asset, settings: draftFrom(job.spec, blank()), selected: false, job, correction: null, rawDraft: null };
    expect(stale(item)).toBe(false);
    expect(resultState(item)).toBe('needs review');
    expect(resultState({ ...item, settings: { ...item.settings, task: 'describe' } })).toBe('Settings changed');
    expect(resultState({ ...item, correction: { tax: '1' } })).toBe('Unsaved corrections');
    expect(resultState({ ...item, job: { ...job, reviewed: true } })).toBe('Reviewed');
  });

  it('opens the newest retained result and saves a correction as a new revision', async () => {
    const asked = serve({
      '/chat/extraction/api/models': { models: [{ id: 'vision', provider: 'Local' }], max_mib: 5 },
      '/chat/extraction/api/presets': { presets: [] },
      '/chat/extraction/api/jobs': { data: [receipt()], next_cursor: null },
      'PATCH /chat/extraction/api/jobs/ext_1/review': receipt({ revision: 2, data: { ...receipt().data, tax: '1.12' } }),
    }, '/chat/extraction');
    show(Extraction);
    await waitFor(() => expect(document.getElementById('source-name')!.textContent).toBe('receipt.png'));
    expect(document.getElementById('result-state')!.textContent).toBe('needs review');
    expect((document.getElementById('task') as HTMLSelectElement).value).toBe('receipt');
    expect(screen.getByText('Unknown fields need review. No missing amount was inferred.')).toBeTruthy();
    fireEvent.change(document.getElementById('field-tax')!, { target: { value: '1.12' } });
    expect(document.getElementById('result-state')!.textContent).toBe('Unsaved corrections');
    fireEvent.click(document.getElementById('save-review')!);
    await screen.findByText('Saved correction revision 2. Original output is retained.');
    expect(asked).toContain('PATCH /chat/extraction/api/jobs/ext_1/review');
    expect(document.getElementById('result-provenance')!.textContent).toContain('revision 2');
    fireEvent.change(document.getElementById('task')!, { target: { value: 'describe' } });
    expect(document.getElementById('result-state')!.textContent).toBe('Settings changed');
    expect((document.querySelector('#format option[value="csv"]') as HTMLOptionElement).disabled).toBe(true);
  });

  it('says when no vision model is permitted', async () => {
    serve({
      '/chat/extraction/api/models': { models: [] }, '/chat/extraction/api/presets': { presets: [] },
      '/chat/extraction/api/jobs': { data: [], next_cursor: null },
    }, '/chat/extraction');
    show(Extraction);
    await waitFor(() => expect(document.getElementById('model-notice')!.hidden).toBe(false));
    expect((document.getElementById('run') as HTMLButtonElement).disabled).toBe(true);
    expect(document.getElementById('source-name')!.textContent).toBe('No image selected');
  });
});
