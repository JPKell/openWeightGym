import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { LogEntry, type Entry } from './LogEntry';
import { Request } from './Request';
import { Requests, sorted } from './Requests';
import { ledgerQuery, type Ledger, type LedgerRow, type RequestRecord } from './requests/api';
import { pageFor } from '../routes';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); sessionStorage.clear(); });

const row = (more: Partial<LedgerRow> = {}): LedgerRow => ({
  id: 7, at: '2026-12-24T10:00:00+00:00', model: 'small', user: 'pat', caller: '198.51.100.4', node: 'front', level: 'sensitive',
  outcome: 'done', state: 'done', can_open: true, compute_total: 2.5, queue_seconds: 0.25, first_output_seconds: 0.8,
  prompt_tokens: 1200, answer_tokens: 64, cost: 0.000123, ...more,
});
const ledger = (more: Partial<Ledger> = {}): Ledger => ({
  total: 2, page: 1, pages: 1, limit: 25, sizes: [10, 25, 50], completed: false, filters: {}, filter_error: '', timezone: 'UTC',
  choices: { model: ['small'], user: ['pat'], ip: ['198.51.100.4'], status: ['done', 'unfinished'], node: ['front', 'compute'] },
  rows: [row(), row({ id: 8, level: null, outcome: null, state: 'under way', compute_total: null, duration: 4, model: '<b>big</b>', can_open: false })],
  stats: { shown: 2, sample: 2, endings: 1, errors: 0, unfinished: 1, measured: 1, error_percent: 0, p95: 2.5 },
  accesses: [{ ip: '198.51.100.4', user: 'pat', first_at: '2026-12-24T09:00:00+00:00', last_at: '2026-12-24T10:00:00+00:00', accepted: 3, failed: 1 }],
  observation: null, operations: null, ...more,
});
const record = (more: Partial<RequestRecord> = {}): RequestRecord => ({
  id: 7, state: null, live_available: false, may_stop: false,
  asked: { at: '2026-12-24T10:00:00+00:00', user: 'pat', caller: '198.51.100.4', model: 'small', level: 'restricted', path: 'chat/completions', request_id: 'ing-1', trace: 'tr-1' },
  ended: { at: '2026-12-24T10:00:03+00:00', what: 'done', status: 200, prompt_tokens: 1200, answer_tokens: 64, fingerprint: 'abcdef0123456789' },
  text_kept: true, has_text: true,
  sent: { too_big: null, settings: [['temperature', '0.2']], tools: ['search'], messages: [{ role: 'user', name: '', content: '<script>hi</script>', tool_calls: [] }] },
  said: { reasoning: '', content: 'Hello there', raw: '', calls: [] },
  so_far: null, unreadable: '', looked_at: [], tools: [],
  diagnostics: { available: true, phases: [{ stage: 'queue', label: 'Queue', seconds: 0.25, basis: 'measured' }, { label: 'Generation', seconds: 2.25, basis: 'measured' }],
    metrics: [{ label: 'Total request', seconds: 2.5, basis: 'compute' }] },
  related: { truncated: false, events: [{ id: 3, at: '2026-12-24T10:00:01+00:00', kind: 'tool', what: 'called', href: '/log/3', took: 0.5, tool: 'search' }] },
  distribution: { scope: 'your requests', examined: 1, limit: 500, groups: [] },
  observation: { spans: [] }, feedback: { may_feedback: true, feedback: 1, explanation: 'good' },
  view: { title: 'The request completed successfully.', note: 'Answered by small.', error: false, active: false, total: 2.5, total_basis: 'compute',
    queue: 0.25, first_output: 0.8, rate: 25.6, metadata: { id: 7 } },
  links: { model: '/models/small', fingerprints: true, output: false }, ...more,
});

describe('Model requests helpers', () => {
  it('keeps only the API parameters and sorts a page with missing values last', () => {
    expect(ledgerQuery('?q=x&sort=-total&said=no&page=2&request_id=a')).toBe('q=x&request_id=a&page=2');
    const rows = [row({ id: 1, compute_total: 3 }), row({ id: 2, compute_total: null, duration: undefined }), row({ id: 3, compute_total: 1 })];
    expect(sorted(rows, 'total').map((one) => one.id)).toEqual([3, 1, 2]);
    expect(sorted(rows, '-total').map((one) => one.id)).toEqual([1, 3, 2]);
    expect(sorted(rows, 'nonsense')).toBe(rows);
    expect(pageFor('/requests/12')).toBe(Request);
    expect(pageFor('/log/5')).toBe(LogEntry);
    expect(pageFor('/requests/unlogged')).toBeNull();
  });
});

describe('Model requests', () => {
  it('shows the overview, rows with their security and escapes what they carry', async () => {
    serve({ '/api/v1/requests': ledger() }, '/requests');
    show(Requests);
    expect(await screen.findByText('Request activity')).toBeTruthy();
    expect(document.getElementById('kpi-matching')!.textContent).toContain('2');
    expect(document.getElementById('kpi-p95')!.textContent).toContain('2.500 s');
    const rows = document.querySelectorAll('#request-ledger-table tbody tr');
    expect(rows).toHaveLength(2);
    expect(rows[0].querySelector('[data-security-level]')!.textContent).toBe('Secure');
    expect(rows[1].querySelector('[data-security-level]')!.getAttribute('data-security-level')).toBe('unrecorded');
    expect(rows[1].textContent).toContain('event timestamps');
    expect(rows[1].querySelector('a')).toBeNull();
    expect(screen.getByText('<b>big</b>')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Export page CSV' }).getAttribute('href')).toBe('/api/v1/requests?export=csv');
  });

  it('applies a choice at once, typed filters on Apply, and sorts in the address', async () => {
    const asked = serve({ '/api/v1/requests': ledger() }, '/requests?limit=10');
    show(Requests);
    await screen.findByText('Request activity');
    fireEvent.change(screen.getByLabelText('Filter security level'), { target: { value: 'restricted' } });
    expect(location.search).toBe('?limit=10&level=restricted');
    fireEvent.change(screen.getByLabelText('Search requests'), { target: { value: 'pat' } });
    expect(location.search).toBe('?limit=10&level=restricted');
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }));
    expect(location.search).toBe('?limit=10&q=pat&level=restricted');
    await waitFor(() => expect(asked).toContain('/api/v1/requests?q=pat&level=restricted&limit=10'));
    fireEvent.click(screen.getByRole('button', { name: 'Sort by Total' }));
    expect(new URLSearchParams(location.search).get('sort')).toBe('total');
    fireEvent.click(screen.getByRole('button', { name: 'Sort by Total, now ascending' }));
    expect(new URLSearchParams(location.search).get('sort')).toBe('-total');
    fireEvent.click(screen.getByRole('link', { name: '#7' }));
    expect(sessionStorage.getItem('weightroom-requests-return')).toContain('/requests?');
  });

  it('reads a date in the account zone and sends it in UTC', async () => {
    serve({ '/api/v1/requests': ledger(), '/api/v1/shell': { preferences: { timezone: 'America/Los_Angeles' } } }, '/requests');
    show(Requests);
    await screen.findByText('Request activity');
    fireEvent.click(screen.getByRole('button', { name: 'Date, duration & request ranges' }));
    await waitFor(() => expect(screen.getByText('Date · America/Los_Angeles')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Minimum date'), { target: { value: '2026-12-24T09:00:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }));
    expect(new URLSearchParams(location.search).get('date_min')).toBe('2026-12-24T17:00:00Z');
  });

  it('shows a filter refusal and trace results', async () => {
    serve({ '/api/v1/requests': ledger({ filter_error: 'The minimum is above the maximum.', rows: [], total: 0,
      observation: { spans: [{ id: 's1', operation: 'ingress', service: 'turnstile', machine: 'front', outcome: 'ok', finished: true, seconds: 0.1234, request_number: 7 }] },
      operations: { basis: 'Recent.', since: 1, until: 2, groups: [], sources: [], local: { active: 1, pending: 0, dropped: { sampled: 2 } } } }) }, '/requests?observe=1&request_id=ing-1');
    show(Requests);
    expect(await screen.findByText('The minimum is above the maximum.')).toBeTruthy();
    expect(document.querySelector('#observation-spans tbody')!.textContent).toContain('0.1234');
    expect((document.getElementById('trace-search') as HTMLDetailsElement).open).toBe(true);
    expect(screen.getByRole('link', { name: 'Failure receipt' }).getAttribute('href')).toBe('/api/v1/requests?request_id=ing-1&since=0&export=receipt');
    expect((document.getElementById('observation-metrics') as HTMLDetailsElement).open).toBe(true);
    expect(screen.getByText('Local active spans: 1 · queue: 0 · dropped/sampled: {"sampled":2}')).toBeTruthy();
  });

  it('says when the ledger refuses', async () => {
    serve({ '/api/v1/requests': 403 }, '/requests');
    show(Requests);
    expect(await screen.findByText('Refused.')).toBeTruthy();
  });
});

describe('One request', () => {
  it('shows the outcome, facts, views and feedback, escaping kept text', async () => {
    sessionStorage.setItem('weightroom-requests-return', '/requests?level=restricted');
    const asked = serve({ '/api/v1/requests/7': record() }, '/requests/7?said=Feedback+saved.');
    show(Request);
    expect(await screen.findByText('The request completed successfully.')).toBeTruthy();
    expect(asked).toContain('/api/v1/requests/7?summary=1');
    expect(document.querySelector('[data-request-meta] [data-security-level]')!.textContent).toBe('Restricted');
    expect(screen.getByText('Feedback saved.')).toBeTruthy();
    expect(document.querySelector('[data-request-back]')!.getAttribute('href')).toBe('/requests?level=restricted');
    expect(screen.getByRole('link', { name: 'small' }).getAttribute('href')).toBe('/models/small');
    expect(screen.getByRole('link', { name: 'abcdef012345' }).getAttribute('href')).toBe('/fingerprints?start=abcdef0123456789');
    expect((document.querySelector('[data-request-panel="content"]') as HTMLElement).hidden).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Request & response' }));
    expect(location.search).toContain('view=content');
    expect((document.querySelector('[data-request-panel="content"]') as HTMLElement).hidden).toBe(false);
    expect(screen.getByText('<script>hi</script>')).toBeTruthy();
    expect(document.querySelector('#request script')).toBeNull();
    expect(screen.getByRole('button', { name: 'Helpful' }).getAttribute('aria-pressed')).toBe('true');
    const form = document.querySelector('form[action="/requests/7/feedback"]') as HTMLFormElement;
    expect((form.elements.namedItem('explanation') as HTMLTextAreaElement).value).toBe('good');
    fireEvent.click(screen.getByRole('button', { name: 'Remove rating' }));
    expect(screen.getByRole('button', { name: 'Remove rating?' }).getAttribute('value')).toBe('0');
    fireEvent.click(screen.getByRole('button', { name: 'Related activity' }));
    expect(screen.getByRole('link', { name: 'called' }).getAttribute('href')).toBe('/log/3');
    expect(screen.queryByText('Stop this request')).toBeNull();
  });

  it('follows a request under way and offers to stop it', async () => {
    const live = record({ id: 9, state: 'generating', may_stop: true, ended: null, said: null,
      so_far: { reasoning: { tail: '', length: 0 }, content: { tail: 'partial answer', length: 4000 }, raw: { tail: '', length: 0 } },
      view: { ...record().view, active: true, title: 'Request is generating.', note: 'Measurements are partial while this request is under way.' } });
    const asked = serve({ '/api/v1/requests/9': live }, '/requests/9?view=content');
    show(Request);
    expect(await screen.findByText('Request is generating.')).toBeTruthy();
    expect(screen.getByText('partial answer')).toBeTruthy();
    expect(screen.getByText('4,000 characters so far')).toBeTruthy();
    await waitFor(() => expect(asked).toContain('/api/v1/requests/9'));
    fireEvent.click(screen.getByRole('button', { name: 'Stop this request' }));
    const stop = screen.getByRole('button', { name: 'Stop this request?' });
    expect(stop.closest('form')!.getAttribute('action')).toBe('/requests/9/stop');
  });

  it('says why a request cannot be read', async () => {
    serve({ '/api/v1/requests/5': 403 }, '/requests/5');
    show(Request);
    expect(await screen.findByText('Refused.')).toBeTruthy();
  });
});

describe('One log entry', () => {
  const entry = (more: Partial<Entry> = {}): Entry => ({
    entry: { id: 12, kind: 'model', what: 'failed', at: '2026-12-24T10:00:00+00:00', user: 'pat', model: 'small', machine: 'gpu-2', machine_fingerprint: null },
    record_url: '', rest: [['why', '<b>oom</b>']], output: ['0.00.002 E cudaMalloc failed: out of memory', 'second'],
    after: [{ id: 13, at: '2026-12-24T10:01:00+00:00', kind: 'model', what: 'loaded' }], telemetry_until: '2026-12-24T10:00:00+00:00',
    models: ['small', 'broken'], links: { model: true, output: true, telemetry: true }, ...more,
  });

  it('shows the entry, its output and asks a model about it', async () => {
    const asked = serve({ '/api/v1/log/12': entry(), 'POST /api/v1/ask': { content: 'Out of memory.', reasoning: 'thought', number: '44', model: 'small' } }, '/log/12');
    show(LogEntry);
    expect(await screen.findByText('model failed')).toBeTruthy();
    expect(screen.getByText('<b>oom</b>')).toBeTruthy();
    expect(document.querySelectorAll('#printed tr')).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'What LoadCoach printed around then' }).getAttribute('href')).toBe('/output?node=gpu-2&at=2026-12-24T10%3A00%3A00%2B00%3A00');
    expect(screen.getByRole('link', { name: 'Host telemetry' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'small' }).getAttribute('href')).toBe('/models/small');
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'broken' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(await screen.findByText('Out of memory.')).toBeTruthy();
    expect(asked).toContain('POST /api/v1/ask');
    expect(screen.getByRole('link', { name: 'request 44' }).getAttribute('href')).toBe('/requests/44');
  });

  it('says when no model may be asked, and when the entry is refused', async () => {
    serve({ '/api/v1/log/12': entry({ models: [] }) }, '/log/12');
    show(LogEntry);
    expect(await screen.findByText('There is no model on compute that you may ask.')).toBeTruthy();
    cleanup();
    serve({ '/api/v1/log/99': 404 }, '/log/99');
    show(LogEntry);
    expect(await screen.findByText('Refused.')).toBeTruthy();
  });
});
