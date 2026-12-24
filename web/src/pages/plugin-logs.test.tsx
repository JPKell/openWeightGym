import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { PluginLogs, type PluginLogsPage, type PluginRecord } from './PluginLogs';

beforeAll(() => {
  window.matchMedia = ((query: string) => ({ matches: true, media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); });

const record = (id: number, more: Partial<PluginRecord> = {}): PluginRecord => ({
  id, at: 1798150000 - id * 60, user: 'pat', model: 'hermes:jeeves', plugin: 'hermes', instance: 'jeeves', profile: 'default',
  outcome: 'failed', request: `pat-request-${id}`, session: 'pat-session-1', ...more,
});

const logs = (more: Partial<PluginLogsPage> = {}): PluginLogsPage => ({
  records: [record(2), record(1, { outcome: 'completed', session: null, request: null, model: '<img src=x onerror=alert(1)>' })],
  selected: record(2),
  filters: { q: '', user: '', instance: '', outcome: '', session: '', period: 'all', sort: 'at', direction: 'desc' },
  choices: { user: ['pat'], instance: ['jeeves'], outcome: ['failed', 'completed'] },
  summary: { total: 2, completed: 1, failed: 1, interrupted: 0 }, retained: 2,
  paging: { limit: 25, page: 1, pages: 1, total: 2, sizes: [10, 25, 50] }, may_manage: false, ...more,
});

describe('Plugin logs', () => {
  it('lists records with the selected one inspected, and exports the whole filtered set', async () => {
    serve({ '/api/v1/plugins/activity': logs() }, '/plugins/activity?outcome=failed&page=2');
    show(PluginLogs);
    const inspector = await screen.findByRole('complementary', { name: 'Request inspector' });
    expect(within(inspector).getByText('pat-request-2')).toBeTruthy();
    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeTruthy();
    const csv = screen.getByRole('link', { name: 'Export filtered CSV' }).getAttribute('href')!;
    expect(csv).toContain('outcome=failed');
    expect(csv).toContain('export=csv');
    expect(csv).not.toContain('page=');
    expect(within(inspector).getByRole('link', { name: 'Download JSON' }).getAttribute('href')).toContain('record=2');
    expect(screen.queryByRole('link', { name: 'Manage plugins' })).toBeNull();
  });

  it('keeps filters, sorting and the inspected record in the address', async () => {
    const asked = serve({ '/api/v1/plugins/activity': logs() }, '/plugins/activity');
    show(PluginLogs);
    await screen.findByRole('table');
    fireEvent.change(screen.getByLabelText('Outcome'), { target: { value: 'failed' } });
    await waitFor(() => expect(location.search).toBe('?outcome=failed'));
    fireEvent.click(screen.getByRole('link', { name: 'Sort by User' }));
    expect(location.search).toBe('?outcome=failed&sort=user&direction=asc');
    fireEvent.click(screen.getByRole('link', { name: 'Inspect record 1, completed, pat' }));
    expect(location.search).toContain('record=1');
    await waitFor(() => expect(asked.some((one) => one.includes('record=1'))).toBe(true));
    fireEvent.click(screen.getByRole('link', { name: 'Filter session' }));
    expect(location.search).toContain('session=pat-session-1');
  });

  it('says when nothing was recorded, and when nothing matches', async () => {
    serve({ '/api/v1/plugins/activity': logs({ records: [], selected: null, retained: 0, summary: { total: 0, completed: 0, failed: 0, interrupted: 0 } }) }, '/plugins/activity');
    show(PluginLogs);
    expect(await screen.findByText('No plugin requests recorded yet.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Export filtered CSV' }).hasAttribute('disabled')).toBe(true);
    cleanup();
    serve({ '/api/v1/plugins/activity': logs({ records: [], selected: null, summary: { total: 0, completed: 0, failed: 0, interrupted: 0 } }) }, '/plugins/activity?q=none');
    show(PluginLogs);
    expect(await screen.findByText(/No requests match these filters./)).toBeTruthy();
  });
});
