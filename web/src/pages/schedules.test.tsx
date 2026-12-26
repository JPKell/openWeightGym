import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { cron, Schedules, type ScheduleRow, type SchedulesFound } from './Schedules';
import { pageFor } from '../routes';

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const row = (more: Partial<ScheduleRow>): ScheduleRow => ({
  id: 'nightly', name: 'Nightly backups', owner_name: 'jordan', builtin: false, can_edit: true, enabled: true,
  spec: { kind: 'backup', time: '02:00', timezone: 'UTC', weekdays: [0, 1, 2, 3, 4, 5, 6], missed: 'skip', retention: 10, nodes: [] },
  work: 'Back up every node', next_time: '02:00', next_day: 'Tomorrow', attention: false, last: null, model_name: '', ...more,
});

const found = (more: Partial<SchedulesFound> = {}): SchedulesFound => ({
  schedules: [
    row({}),
    row({ id: 'rerun', name: 'Weekday rerun', enabled: false, work: 'Rerun MMLU',
      spec: { kind: 'benchmark', time: '04:30', timezone: 'UTC', weekdays: [0, 1, 2, 3, 4], missed: 'skip', retention: 10, model_id: 'm1', benchmark: 'mmlu', machine: 'compute' } }),
    row({ id: 'front-backup', name: 'Control node backup', builtin: true, can_edit: false }),
  ],
  counts: { active: 2, paused: 1, attention: 0 }, upcoming: { name: 'Nightly backups', next_time: '02:00', next_day: 'Tomorrow', timezone: 'UTC' },
  history: [{ id: 'o1', name: 'Nightly backups', state: 'completed', message: 'Backed up 2 nodes.', due: '2026-12-24 02:00 UTC+00:00', href: '/backups',
    backup_nodes: [{ id: 'b1', node: 'compute', state: 'verified', message: '' }] }],
  page: 1, more_history: false, catalogue: [{ model_id: 'm1', id: 'Qwen', machines: ['compute'] }], nodes: ['compute'],
  definitions: [{ id: 'mmlu', name: 'MMLU' }],
  defaults: { kind: 'backup', time: '03:00', timezone: 'UTC', weekdays: [0, 1, 2, 3, 4, 5, 6], missed: 'skip', retention: 10 },
  can_create: true, me: 'jordan', ...more,
});

const posts = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST').map(([url, init]) => [String(url), JSON.parse(String(init?.body))]);
const pages = (more: Record<string, unknown> = {}) => ({ '/api/v1/schedules': found(), '/api/v1/schedules/timing': { next_runs: ['2026-12-26 02:00'], timing_error: '' },
  '/api/v1/shell': { preferences: {} }, ...more });

describe('Schedules', () => {
  it('is a React page', () => {
    expect(pageFor('/schedules')).toBe(Schedules);
  });

  it('writes the cron equivalent the old studio showed', () => {
    expect(cron('02:05', [0, 1, 2, 3, 4, 5, 6])).toBe('5 2 * * *');
    expect(cron('04:30', [0, 1, 2, 3, 4])).toBe('30 4 * * 1-5');
    expect(cron('10:00', [5, 6])).toBe('0 10 * * 6,0');
    expect(cron('10:00', [])).toBe('—');
  });

  it('filters by the address and keeps a draft per schedule', async () => {
    serve(pages(), '/schedules?status=paused');
    show(Schedules);
    expect(await screen.findByText('1 of 3 schedules')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Edit Weekday rerun' })).toBeTruthy();
    fireEvent.change(document.getElementById('schedule-status-filter')!, { target: { value: 'all' } });
    expect(location.search).toBe('');
    fireEvent.change(document.getElementById('schedule-name')!, { target: { value: 'Unsent name' } });
    expect(screen.getByText('Unsaved changes')).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: 'Edit Weekday rerun' }));
    expect(location.search).toBe('?view=rerun');
    expect((document.getElementById('schedule-name') as HTMLInputElement).value).toBe('Weekday rerun');
    expect(document.getElementById('cron-value')!.textContent).toBe('30 4 * * 1-5');
    expect(document.getElementById('next-times')!.textContent).toContain('Paused. Resume to start at the next future time.');
    fireEvent.click(screen.getByRole('link', { name: 'Edit Nightly backups' }));
    expect((document.getElementById('schedule-name') as HTMLInputElement).value).toBe('Unsent name');
    fireEvent.click(document.querySelector('[data-discard-schedule]')!);
    expect((document.getElementById('schedule-name') as HTMLInputElement).value).toBe('Nightly backups');
  });

  it('saves, pauses and deletes through the schedules API', async () => {
    serve(pages({ 'POST /api/v1/schedules/nightly': { said: 'Schedule saved.' } }), '/schedules?view=nightly');
    show(Schedules);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Nightly' } });
    fireEvent.click(screen.getByLabelText('Saturday'));
    fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }));
    expect(await screen.findByText('Schedule saved.')).toBeTruthy();
    expect(posts()[0]).toEqual(['/api/v1/schedules/nightly', expect.objectContaining({ do: 'save', name: 'Nightly', kind: 'backup', weekdays: ['0', '1', '2', '3', '4', '6'], retention: '10' })]);
    fireEvent.click(screen.getByRole('button', { name: 'Pause Nightly backups' }));
    await vi.waitFor(() => expect(posts()[1]).toEqual(['/api/v1/schedules/nightly', { do: 'pause' }]));
    const remove = screen.getByRole('button', { name: 'Delete Nightly backups' });
    fireEvent.click(remove);
    expect(remove.textContent).toBe('Are you sure?');
    fireEvent.click(remove);
    await vi.waitFor(() => expect(posts()[2]).toEqual(['/api/v1/schedules/nightly', { do: 'delete' }]));
  });

  it('creates a new schedule and opens it', async () => {
    serve(pages({ 'POST /api/v1/schedules': { id: 'fresh', said: 'Schedule created.' } }), '/schedules?new=1');
    show(Schedules);
    expect(await screen.findByRole('heading', { name: 'New schedule' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Reruns' } });
    fireEvent.change(screen.getByLabelText('Function'), { target: { value: 'benchmark' } });
    fireEvent.change(screen.getByLabelText('Local model'), { target: { value: 'm1' } });
    fireEvent.change(screen.getByLabelText('Benchmark'), { target: { value: 'mmlu' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create schedule' }));
    expect(await screen.findByText('Schedule created.')).toBeTruthy();
    expect(posts()[0]).toEqual(['/api/v1/schedules', expect.objectContaining({ name: 'Reruns', kind: 'benchmark', model: 'm1', benchmark: 'mmlu', machine: 'compute' })]);
    expect(location.search).toBe('?view=fresh');
  });

  it('keeps the built-in backup and other owners read only', async () => {
    serve(pages(), '/schedules?view=front-backup');
    show(Schedules);
    expect(await screen.findByRole('link', { name: 'Retention and privacy' })).toBeTruthy();
    expect(document.getElementById('schedule-name')!.matches(':disabled')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Delete Control node backup' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Backup policy' }).getAttribute('href')).toBe('/settings/retention');
  });
});
