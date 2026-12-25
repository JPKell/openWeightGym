import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { Batches, ledgerQuery, type Batch, type Ledger } from './Batches';
import { pageFor } from '../routes';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); });

const batch = (more: Partial<Batch> = {}): Batch => ({
  id: 'batch_1', user: 'pat', status: 'in_progress', endpoint: '/v1/chat/completions', node: null,
  request_counts: { total: 4, completed: 2, failed: 1 }, created_at: '2026-12-24T10:00:00+00:00',
  input_file_id: 'file_in', output_file_id: null, error_file_id: null, metadata: { name: 'Support triage' },
  may_cancel: true, may_download: true, may_history: true, ...more,
});
const ledger = (more: Partial<Ledger> = {}): Ledger => ({
  batches: [batch(), batch({ id: 'batch_2', user: 'jordan', status: 'completed', metadata: { name: '<b>Theirs</b>' }, output_file_id: 'file_out',
    may_cancel: false, may_download: false, request_counts: { total: 2, completed: 2, failed: 0 } })],
  total: 2, page: 1, pages: 1, limit: 25, sizes: [10, 25, 50],
  filters: { q: '', status: '', owner: '', sort: 'newest' }, owners: ['jordan', 'pat'],
  overview: { active: 1, processed: 5, total: 6, errors: 1, ready: 0 }, count: 2, can_stop: true, person: 'pat', ...more,
});

describe('Batches', () => {
  it('is the page served at /batches', () => {
    expect(pageFor('/batches')).toBe(Batches);
  });

  it('passes only the ledger parameters to the API', () => {
    expect(ledgerQuery('?q=x&status=errors&said=Done&inspect=batch_1&page=2')).toBe('q=x&status=errors&page=2');
  });

  it('shows progress, actions by permission and escapes names', async () => {
    serve({ '/api/v1/batches': ledger() }, '/batches');
    show(Batches);
    expect(await screen.findByText('2 batches')).toBeTruthy();
    const mine = document.querySelector('tr[data-batch="batch_1"]') as HTMLElement;
    expect(within(mine).getByText('3 / 4 processed')).toBeTruthy();
    expect(within(mine).getByText('1 errors')).toBeTruthy();
    expect(within(mine).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('75');
    expect(within(mine).getByRole('button', { name: 'Cancel Support triage' })).toBeTruthy();
    expect(within(mine).getByText('Files available when finished')).toBeTruthy();
    const theirs = document.querySelector('tr[data-batch="batch_2"]') as HTMLElement;
    expect(within(theirs).getByText('<b>Theirs</b>')).toBeTruthy();
    expect(within(theirs).queryByRole('link', { name: 'Answers' })).toBeNull();
    expect(within(theirs).getByText('Files visible to owner')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Export list' }).getAttribute('href')).toBe('/api/v1/batches?export=csv');
    expect((screen.getByLabelText('Owner') as HTMLSelectElement).options[2].text).toBe('My batches');
  });

  it('arms cancellation before it sends, and returns to the same view', async () => {
    serve({ '/api/v1/batches': ledger() }, '/batches?owner=pat');
    show(Batches);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel Support triage' }));
    const confirm = await screen.findByRole('button', { name: 'Cancel this batch?' });
    const form = confirm.closest('form') as HTMLFormElement;
    expect(form.getAttribute('action')).toBe('/batches');
    expect((form.elements.namedItem('return_to') as HTMLInputElement).value).toBe('/batches?owner=pat');
    expect((form.elements.namedItem('batch') as HTMLInputElement).value).toBe('batch_1');
  });

  it('opens a batch in a dialog kept in the address', async () => {
    serve({ '/api/v1/batches': ledger() }, '/batches');
    show(Batches);
    fireEvent.click(await screen.findByRole('button', { name: 'Inspect Support triage' }));
    const dialog = await screen.findByRole('dialog');
    expect(location.search).toBe('?inspect=batch_1');
    expect(within(dialog).getByText('1', { selector: '[data-remaining]' })).toBeTruthy();
    expect(within(dialog).getByRole('link', { name: 'View history →' }).getAttribute('href')).toBe('/log?trace=batch_1');
    expect(within(dialog).getByText(/"input_file_id": "file_in"/)).toBeTruthy();
    expect(within(dialog).queryByText(/may_cancel/)).toBeNull();
  });

  it('applies a choice at once and keeps it in the address', async () => {
    const asked = serve({ '/api/v1/batches': ledger() }, '/batches');
    show(Batches);
    fireEvent.change(await screen.findByLabelText('Status'), { target: { value: 'errors' } });
    await waitFor(() => expect(location.search).toBe('?status=errors'));
    await waitFor(() => expect(asked).toContain('/api/v1/batches?status=errors'));
  });

  it('says what an action did, and when it was refused', async () => {
    serve({ '/api/v1/batches': ledger({ batches: [], total: 0, count: 0 }) }, '/batches?said=Not+yours.&failed=1');
    show(Batches);
    expect(await screen.findByText('Not yours.')).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Submit a batch through the API' })).toBeTruthy();
  });

  it('shows a refusal from the API', async () => {
    serve({ '/api/v1/batches': 403 }, '/batches');
    show(Batches);
    expect(await screen.findByText('Refused.')).toBeTruthy();
  });
});
