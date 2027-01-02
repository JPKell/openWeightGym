import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { pageFor } from '../routes';
import { buckets, filterEntries, type Entry } from '../components/LogExplorer';
import { journalQuery, SystemLogs, type Journal } from './SystemLogs';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); });

const entry = (index: number, more: Partial<Entry> = {}): Entry => ({
  id: `e${index}`, index, raw: `2026-12-24T10:00:0${index}Z loadcoach[1]: line ${index}`, message: `line ${index}`, node: 'k-srv', source: 'loadcoach',
  level: 'info', at: `2026-12-24T10:00:0${index}+00:00`, epoch: 1798106400 + index, ...more,
});
const journal = (more: Partial<Journal> = {}): Journal => {
  const entries = [entry(0), entry(1, { level: 'error', message: 'Traceback: boom', raw: '2026-12-24T10:00:01Z loadcoach[1]: Traceback: boom' }),
    entry(2, { level: 'warning', message: 'slow request' }), entry(3, { at: null, epoch: null, message: 'no time', raw: 'no time' })];
  return {
    nodes: ['front', 'k-srv'], node: 'k-srv', sources: ['loadcoach', 'kernel'], source: 'loadcoach', lines: '200', at: '', before: 60, after: 15,
    offline: false, fetched: '2026-12-24T10:01:00+00:00', problem: '', command: 'journalctl --user -u loadcoach -n 200', log: entries.map((one) => one.raw).join('\n'),
    models: ['small'], journal: { entries, count: 4, errors: 1, warnings: 1, duration: '2 s' }, ...more,
  };
};

describe('System logs', () => {
  it('is the page served at /output', () => {
    expect(pageFor('/output')).toBe(SystemLogs);
  });

  it('fetches only what the journal needs; the view stays in the page', () => {
    expect(journalQuery('?node=k-srv&find=boom&source=kernel&level=error&at=2026-12-24T10:00:00Z&page=2')).toBe('node=k-srv&source=kernel&at=2026-12-24T10%3A00%3A00Z');
  });

  it('filters by words and level, newest first, with untimed entries last', () => {
    const { entries } = journal().journal;
    expect(filterEntries(entries, '', 'all', 'newest').map((row) => row.id)).toEqual(['e2', 'e1', 'e0', 'e3']);
    expect(filterEntries(entries, '', 'attention', 'oldest').map((row) => row.id)).toEqual(['e1', 'e2']);
    expect(filterEntries(entries, 'TRACEBACK boom', 'all', 'newest').map((row) => row.id)).toEqual(['e1']);
  });

  it('counts errors and warnings in each time window', () => {
    const windows = buckets(journal().journal.entries);
    expect(windows).toHaveLength(24);
    expect(windows.reduce((sum, bucket) => sum + bucket.total, 0)).toBe(3);
    expect(windows.reduce((sum, bucket) => sum + bucket.error, 0)).toBe(1);
  });

  it('shows the counts, the entries and the newest entry inspected', async () => {
    serve({ '/api/v1/output': journal() }, '/output');
    show(SystemLogs);
    const table = await screen.findByRole('table', { name: 'Log entries' });
    expect(within(table).getAllByRole('button')).toHaveLength(4);
    expect(screen.getByText('4 entries', { exact: false })).toBeTruthy();
    expect(document.querySelector('#detail-message')?.textContent).toBe('slow request');
    expect(screen.getByRole('group', { name: 'Journal entries by time window' }).querySelectorAll('[data-bucket]')).toHaveLength(24);
    expect(screen.getByText('journalctl --user -u loadcoach -n 200')).toBeTruthy();
  });

  it('keeps the view in the address and highlights what is found', async () => {
    serve({ '/api/v1/output': journal() }, '/output');
    show(SystemLogs);
    fireEvent.change(await screen.findByPlaceholderText('Find a message, request ID or exact phrase…'), { target: { value: 'boom' } });
    await waitFor(() => expect(location.search).toBe('?find=boom'));
    expect(screen.getByText('1 / 4 entries', { exact: false })).toBeTruthy();
    expect(document.querySelector('#printed mark')?.textContent).toBe('boom');
    fireEvent.change(screen.getByLabelText('Log order'), { target: { value: 'oldest' } });
    await waitFor(() => expect(location.search).toBe('?find=boom&order=oldest'));
  });

  it('opens the moment around an entry and asks a model about it', async () => {
    const asked = serve({ '/api/v1/output': journal(), 'POST /api/v1/ask': { content: 'Restart it.', reasoning: '', number: '9', model: 'small' } }, '/output');
    show(SystemLogs);
    const table = await screen.findByRole('table', { name: 'Log entries' });
    fireEvent.click(within(table).getByRole('button', { name: /Traceback: boom/ }));
    fireEvent.click(screen.getByRole('button', { name: '±60 s around entry' }));
    await waitFor(() => expect(new URLSearchParams(location.search).get('at')).toBe('2026-12-24T10:00:01+00:00'));
    expect(new URLSearchParams(location.search).get('before')).toBe('60');
    fireEvent.click(screen.getByRole('button', { name: 'Ask a local model' }));
    expect(await screen.findByText(/selected characters will be sent/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(await screen.findByText('Restart it.')).toBeTruthy();
    expect(asked).toContain('POST /api/v1/ask');
  });

  it('remembers the model last asked, for the account', async () => {
    localStorage.clear();
    const pages = { '/api/v1/output': journal({ models: ['small', 'big'] }), '/api/v1/shell': { person: { name: 'Jo', identity: 'jo', may_wake: false }, links: [], preferences: {} } };
    serve(pages, '/output');
    const first = show(SystemLogs);
    await waitFor(() => expect(localStorage.length).toBe(0));
    const select = await screen.findByLabelText('Model');
    await waitFor(() => expect(select).toHaveProperty('value', 'small'));
    fireEvent.change(select, { target: { value: 'big' } });
    await waitFor(() => expect(localStorage.getItem('weightroom-diagnostic-model-v1:jo')).toBe('big'));
    first.unmount();
    show(SystemLogs);
    await waitFor(async () => expect(await screen.findByLabelText('Model')).toHaveProperty('value', 'big'));
  });

  it('says when the node is unavailable and keeps the saved lines without asking', async () => {
    serve({ '/api/v1/output': journal({ offline: true, models: [] }) }, '/output');
    show(SystemLogs);
    expect(await screen.findByText(/Node k-srv is unavailable\. Showing logs last fetched/)).toBeTruthy();
    expect(screen.queryByText('Ask a model about this')).toBeNull();
    expect(screen.getByRole('button', { name: '±60 s around entry' })).toHaveProperty('disabled', true);
  });

  it('says what could not be read', async () => {
    serve({ '/api/v1/output': journal({ problem: 'The moment is a date and a time.' }) }, '/output');
    show(SystemLogs);
    expect(await screen.findByText('The moment is a date and a time.')).toBeTruthy();
  });
});
