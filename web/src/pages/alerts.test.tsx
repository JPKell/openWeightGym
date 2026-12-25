import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { Alerts, deskQuery, exportUrl, type AlertDesk, type Episode } from './Alerts';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); });

const episode = (more: Partial<Episode> = {}): Episode => ({
  id: 'gpu-1', condition: 'gpu:compute:0', source: 'GPU temperature', title: 'GPU hot', explanation: '<b>91°C</b> on compute', state: 'active',
  first_at: '2026-12-24T10:00:00+00:00', last_at: '2026-12-24T10:05:00+00:00', checked_at: '2026-12-24T10:05:00+00:00',
  resolved_at: null, recovery: null, acknowledged_by: null, acknowledged_at: null, manual: false,
  notifications: [{ channel: 'ntfy', phase: 'open', state: 'failed', attempts: 2, at: '2026-12-24T10:01:00+00:00', error: 'HTTP 500', episode: 'gpu-1', personal: true }],
  guide: { detection: 'Spotter reads the card.', services: 'Spotter on compute.', commands: [{ host: 'Control node', command: 'journalctl --user -u weightroom' }],
    steps: [{ label: 'Telemetry', href: '/telemetry', text: 'Open the host.', ability: '', allowed: true },
      { label: 'System logs', href: '/output', text: 'Read the journal.', ability: 'restart-services', allowed: false }] },
  ...more,
});
const desk = (more: Partial<AlertDesk> = {}): AlertDesk => ({
  filters: { scope: 'open', source: '', q: '' },
  scopes: [{ value: 'open', label: 'Open episodes' }, { value: 'history', label: 'Closed history' }, { value: 'all', label: 'All episodes' }],
  rows: [episode(), episode({ id: 'mem-1', title: 'Memory kill', source: 'Kernel memory', manual: true, state: 'active', acknowledged_at: '2026-12-24T10:02:00+00:00', acknowledged_by: 'pat', notifications: [], guide: null })],
  selected: episode(), timeline: [{ title: 'First observed', at: '2026-12-24T10:00:00+00:00' }, { title: 'Source checked', at: '2026-12-24T10:05:00+00:00' }],
  summary: { open: 2, unseen: 1, review: 1, unknown: 0 }, total: 2, start: 1, end: 2, page: 1, pages: 1,
  source_names: ['GPU temperature', 'Kernel memory'], sources: [{ source: 'GPU temperature', checked_at: '2026-12-24T10:05:00+00:00', available: true },
    { source: 'Kernel memory', checked_at: null, available: false }],
  available: 1, checked_at: '2026-12-24T10:05:00+00:00', threshold: 85, ...more,
});

describe('Alerts helpers', () => {
  it('keeps only the desk parameters, and exports without the page or selection', () => {
    expect(deskQuery('?scope=all&said=Done&q=atlas&page=2&selected=x')).toBe('scope=all&q=atlas&page=2&selected=x');
    expect(exportUrl('scope=all&q=atlas&page=2&selected=x')).toBe('/api/v1/alerts?scope=all&q=atlas&format=json');
  });
});

describe('Alerts', () => {
  it('shows the briefing, counts, queue, inspector and sources, escaping what episodes carry', async () => {
    serve({ '/api/v1/alerts': desk() }, '/alerts');
    show(Alerts);
    expect(await screen.findByText('Open episodes need attention.')).toBeTruthy();
    expect(document.getElementById('unseen-count')!.textContent).toContain('1');
    expect(document.querySelectorAll('#episode-list [data-open]')).toHaveLength(2);
    expect(screen.getAllByText('<b>91°C</b> on compute').length).toBeGreaterThan(0);
    expect(document.querySelector('b')?.textContent).not.toBe('91°C');
    const inspector = document.getElementById('inspector')!;
    expect(within(inspector).getByRole('heading', { name: 'GPU hot' })).toBeTruthy();
    expect(within(inspector).getByRole('link', { name: 'Telemetry' }).getAttribute('href')).toBe('/telemetry');
    expect(within(inspector).getByText('(requires restart-services)')).toBeTruthy();
    expect(within(inspector).getByText('HTTP 500')).toBeTruthy();
    expect(within(inspector).getByText('First observed')).toBeTruthy();
    expect(screen.getByText('Unavailable; recovery unknown', { exact: false })).toBeTruthy();
    expect(document.getElementById('source-count')!.textContent).toBe('1 / 2 available');
    expect(screen.getByRole('link', { name: 'Export JSON' }).getAttribute('href')).toBe('/api/v1/alerts?format=json');
  });

  it('acknowledges through the existing handler, coming back to the same view', async () => {
    serve({ '/api/v1/alerts': desk() }, '/alerts?scope=all&q=gpu&said=old');
    show(Alerts);
    const acknowledge = await screen.findByRole('button', { name: 'Acknowledge' });
    await waitFor(() => expect((acknowledge as HTMLButtonElement).disabled).toBe(false));
    const form = acknowledge.closest('form')!;
    expect(form.getAttribute('action')).toBe('/alerts/gpu-1');
    expect((form.querySelector('input[name="return_to"]') as HTMLInputElement).value).toBe('/alerts?scope=all&q=gpu');
    expect(acknowledge.getAttribute('name')).toBe('do');
    expect(acknowledge.getAttribute('value')).toBe('acknowledge');
    expect(screen.queryByRole('button', { name: 'Mark incident reviewed' })).toBeNull();
    expect(screen.getByText('old')).toBeTruthy();
  });

  it('selects an episode, filters and pages through the address', async () => {
    const asked = serve({ '/api/v1/alerts': (path: string) => path.includes('selected=mem-1')
      ? desk({ selected: desk().rows[1]!, total: 60, pages: 3 }) : desk({ total: 60, pages: 3 }) }, '/alerts');
    show(Alerts);
    await screen.findByText('Open episodes need attention.');
    fireEvent.click(screen.getByText('Memory kill').closest('button')!);
    expect(location.search).toBe('?selected=mem-1');
    expect(await screen.findByRole('button', { name: 'Mark incident reviewed' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Acknowledge' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Search alerts'), { target: { value: ' atlas ' } });
    fireEvent.change(screen.getByLabelText('Episode scope'), { target: { value: 'history' } });
    fireEvent.click(screen.getByRole('button', { name: 'Filter' }));
    expect(location.search).toBe('?q=atlas&scope=history');
    await waitFor(() => expect(asked.at(-1)).toBe('/api/v1/alerts?scope=history&q=atlas'));
    fireEvent.click(screen.getByRole('link', { name: 'Next' }));
    expect(location.search).toBe('?q=atlas&scope=history&page=2');
    fireEvent.click(screen.getByRole('link', { name: 'Clear filters' }));
    expect(location.search).toBe('');
  });

  it('says why a desk is empty, and when the account may not read alerts', async () => {
    serve({ '/api/v1/alerts': desk({ rows: [], selected: null, timeline: [], total: 0, summary: { open: 0, unseen: 0, review: 0, unknown: 0 } }) }, '/alerts');
    show(Alerts);
    expect(await screen.findByText(/No open alerts\. Check source availability/)).toBeTruthy();
    expect(screen.getByText('No episode selected')).toBeTruthy();
    cleanup();
    serve({ '/api/v1/alerts': 403 }, '/alerts');
    show(Alerts);
    expect(await screen.findByText('Refused.')).toBeTruthy();
  });
});
