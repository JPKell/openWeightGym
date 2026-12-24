import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatInstant, fromLocalInput, toLocalInput, utcOffset } from '../../time';
import type { LogEvent, LogPage } from './api';
import { EventTable, Inspector, Timeline } from './Evidence';
import { Filters } from './Filters';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const event = (id: number, more: Partial<LogEvent> = {}): LogEvent => ({
  id, kind: 'tool', what: 'failed', user: 'pat', model: 'qwen3', machine: 'front', caller: null, trace: 'trace-a', level: null,
  instant: '2026-12-24T09:13:00Z', node: 'Control node', outcome: 'Failed', badge: 'red', title: 'tool / failed',
  summary: '<img src=x onerror="window.injected=true">', context_trace: 'trace-a', record_url: `/log/${id}`,
  record_label: 'Open log record', request_id: null, details: { code: 'tool_timeout' }, raw: { id, kind: 'tool' }, ...more,
});

const page = (more: Partial<LogPage> = {}): LogPage => ({
  view: 'traces', period: '', filters: {}, limit: 100, sizes: [10, 100], going_back: false, older: null,
  instants: { start: '', end: '' }, batch: null, events: [event(2)], traces: [], selected: event(2), timeline: [event(1), event(2)],
  context_error: false, context_capped: false, context_matches: 1,
  counts: { events: 1, failed: 1, denied: 0, traces: 1, untraced: 0 }, quick_views: [], export: { csv: '/api/v1/log?export=csv', json: '/api/v1/log?export=json' },
  ...more,
});

const open = () => ({ href: '/log?selected=1', go: vi.fn() });

describe('times', () => {
  it("shows an instant in the account's zone and style, and reads a typed time back as that instant", () => {
    const london = { timezone: 'Europe/London', date_format: 'iso', clock: '24' };
    expect(formatInstant('2026-12-24T09:13:00Z', london)).toBe('2026-12-24, 09:13 · Europe/London');
    expect(toLocalInput('2026-07-01T09:13:00Z', london)).toBe('2026-07-01T10:13:00');  // summer time
    expect(fromLocalInput('2026-07-01T10:13', london)).toBe('2026-07-01T09:13:00Z');
    expect(fromLocalInput('2026-12-24T09:13:00', { timezone: 'America/Los_Angeles' })).toBe('2026-12-24T17:13:00Z');
    expect(formatInstant(null)).toBe('—');
    expect(fromLocalInput('')).toBe('');
  });

  it('names the zone by its offset, not an abbreviation sources disagree on', () => {
    const at = new Date('2026-12-11T19:59:00Z');
    expect(formatInstant(at.toISOString(), { timezone: 'America/Vancouver', clock: '24' })).toMatch(/12:59 UTC\u22127$/);
    expect(utcOffset(at, 'America/Los_Angeles')).toBe('UTC\u22128');
    expect(utcOffset(at, 'Asia/Kolkata')).toBe('UTC+5:30');
    expect(utcOffset(at, 'Europe/London')).toBe('UTC');
  });
});

describe('Event log evidence', () => {
  it('shows recorded text as text, never as markup', () => {
    render(<Inspector page={page()} preferences={{}} tell={() => {}} />);
    expect(document.querySelector('img')).toBeNull();
    expect(screen.getByText('<img src=x onerror="window.injected=true">')).toBeTruthy();
    expect(document.getElementById('detail-id')?.textContent).toBe('#2');
    expect(screen.getByRole('link', { name: 'Download event' }).getAttribute('href')).toBe('/api/v1/log?export=json');
  });

  it('marks the selected event in the timeline and says when no trace was recorded', () => {
    const { rerender } = render(<Timeline page={page()} open={open} preferences={{}} />);
    expect(document.querySelector('[data-event-id="2"] [aria-current="true"]')).toBeTruthy();
    expect(document.querySelector('[data-event-id="1"] [aria-current]')).toBeNull();
    expect(document.getElementById('timeline-note')?.textContent).toBe('2 recorded events · 1 in this result window · oldest first');
    const lone = event(3, { trace: null, context_trace: null });
    rerender(<Timeline page={page({ selected: lone, timeline: [lone] })} open={open} preferences={{}} />);
    expect(document.getElementById('timeline-note')?.textContent).toBe('No trace ID was recorded. This event is shown on its own.');
  });

  it('opens a row on double-click or Enter, but not when a link in it is used', () => {
    const go = vi.fn();
    render(<EventTable page={page()} open={() => ({ href: '/log?selected=2', go })} preferences={{}} hold={() => {}} />);
    const row = document.querySelector('[data-log-table-row]')!;
    fireEvent.doubleClick(row.querySelector('td:last-child')!);
    fireEvent.keyDown(row, { key: 'Enter' });
    fireEvent.keyDown(row, { key: 'a' });
    fireEvent.keyDown(screen.getByRole('link', { name: 'Open log record for event #2' }), { key: 'Enter' });
    expect(go).toHaveBeenCalledTimes(2);
  });
});

describe('Event log filters', () => {
  it('applies the draft once, with times as instants, keeping the view and dropping the selection', () => {
    const apply = vi.fn();
    const params = new URLSearchParams('view=table&selected=4&before=9&model=qwen3');
    render(<Filters params={params} page={page()} choices={undefined} preferences={{ timezone: 'UTC' }} apply={apply}
      link={(values) => ({ href: `/log?${new URLSearchParams(values)}`, go: () => {} })} />);
    fireEvent.click(screen.getByRole('button', { name: 'More filters' }));
    fireEvent.change(document.getElementById('log-start')!, { target: { value: '2026-12-24T09:00:00' } });
    fireEvent.change(document.getElementById('log-q')!, { target: { value: 'timeout' } });
    expect(apply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }));
    const values = apply.mock.calls[0][0] as Record<string, string>;
    expect(values).toMatchObject({ q: 'timeout', model: 'qwen3', start: '2026-12-24T09:00:00Z', view: 'table', limit: '' });
    expect(values.selected).toBeUndefined();
    expect(values.before).toBeUndefined();
  });

  it('keeps a filtered node that is no longer offered, marked unavailable', () => {
    render(<Filters params={new URLSearchParams('node=old-rig')} page={page()} preferences={{}} apply={() => {}}
      choices={{ nodes: ['front'], models: [], kinds: [], whats: [], groups: [], user_groups: {}, may_choose_user: true, search_fields: [] }}
      link={() => ({ href: '/log', go: () => {} })} />);
    const node = document.getElementById('log-node') as HTMLSelectElement;
    expect(node.value).toBe('old-rig');
    expect([...node.options].map((option) => option.textContent)).toEqual(['All nodes', 'old-rig (unavailable)', 'Control node']);
  });
});
