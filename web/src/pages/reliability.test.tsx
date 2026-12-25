import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { manageNote, Reliability, reportQuery, type Candidate, type Report } from './Reliability';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); });

const candidate = (more: Partial<Candidate> = {}): Candidate => ({
  candidate: '["id-1","fp-aaaaaaaaaaaaaaaa","chat"]', model: 'small', model_id: 'id-1', fingerprint: 'fp-aaaaaaaaaaaaaaaa', role: 'chat', current: true,
  counts: { success: 1, error: 1, timeout: 1, empty: 1 }, success_rate: 25, factor: 0.5, state: 'recovery required', regression: true,
  reason: 'Three consecutive faults', positive: 0, negative: 1, ignored: { cancelled: 2 }, last_request: 41, last_at: '2026-12-24T10:00:00+00:00',
  may_manage: true, faults: 3, scored: 4, ...more,
});
const clean = candidate({ candidate: '["id-1","fp-aaaaaaaaaaaaaaaa","clean"]', role: 'clean', counts: { success: 1, error: 0, timeout: 0, empty: 0 },
  success_rate: 100, factor: 1, state: 'eligible', regression: false, faults: 0, scored: 1, reason: '' });
const report = (more: Partial<Report> = {}): Report => ({
  scope: 'all users', window_days: 7, sample_limit: 50, compute_unavailable: false,
  filters: { model: '', role: '', issues: '', q: '', fingerprints: 'current', sort: 'attention' },
  summary: { counts: { success: 2, error: 1, timeout: 1, empty: 1 }, scored: 5, success_rate: 40, faults: 3, excluded: 1, regressions: 1 },
  rows: [candidate(), clean], attention: [candidate().candidate],
  quality: [{ model: 'small', fingerprint: 'fp-aaaaaaaaaaaaaaaa', current: true, good: 1, bad: 1, score: 50,
    explanations: [{ request: 7, value: -1, rater: 'jordan', explanation: '<i>ignored</i> the question' }] }],
  issues: null, models: ['small', 'large'], ...more,
});

describe('Reliability helpers', () => {
  it('keeps only the report parameters, and explains absent controls', () => {
    expect(reportQuery('?q=x&said=Done&inspect=k&issue_page=2&sort=rate')).toBe('q=x&sort=rate&issue_page=2');
    expect(manageNote(candidate(), true)).toContain('compute is not answering');
    expect(manageNote(candidate({ current: false }), false)).toContain('Historical fingerprint');
    expect(manageNote(candidate({ may_manage: false }), false)).toContain('permission is required');
    expect(manageNote(candidate(), false)).toContain('ready for a controlled recovery check');
  });
});

describe('Reliability', () => {
  it('shows the totals, attention list, chart, table and ratings, escaping what they carry', async () => {
    serve({ '/api/v1/reliability': report() }, '/reliability');
    show(Reliability);
    expect(await screen.findByText('Last 7 days · all users · up to 50 scored outcomes per fingerprint and role')).toBeTruthy();
    expect(document.getElementById('kpi-success')!.textContent).toContain('40.0%');
    expect(document.getElementById('kpi-faults')!.textContent).toContain('1 errors · 1 timeouts · 1 empty');
    expect(document.querySelectorAll('#attention [data-candidate]')).toHaveLength(1);
    expect(document.querySelectorAll('#reliability-chart [data-outcome-row]')).toHaveLength(2);
    expect((document.querySelector('#reliability-chart [data-segment="success"]') as HTMLElement).style.width).toBe('25%');
    expect(document.querySelectorAll('#reliability-table tbody tr')).toHaveLength(2);
    expect(screen.getByText('<i>ignored</i> the question', { exact: false })).toBeTruthy();
    expect(document.querySelector('#quality-table i')).toBeNull();
    expect(screen.getByRole('link', { name: 'Export CSV' }).getAttribute('href')).toBe('/api/v1/reliability?export=csv');
    expect(screen.getByRole('link', { name: 'Reliability events' }).getAttribute('href')).toBe('/log?kind=reliability');
    expect(document.getElementById('reliability-issues')).toBeNull();
  });

  it('applies filters, sorts in place and links a fault count to its requests', async () => {
    const asked = serve({ '/api/v1/reliability': report() }, '/reliability?said=old');
    show(Reliability);
    await screen.findByText('Needs attention');
    fireEvent.change(screen.getByLabelText('Find a candidate'), { target: { value: 'small' } });
    fireEvent.click(screen.getByLabelText('Issues only'));
    fireEvent.click(screen.getByRole('button', { name: 'Apply report filters' }));
    expect(location.search).toBe('?issues=1&q=small');
    fireEvent.change(document.getElementById('reliability-sort')!, { target: { value: 'faults' } });
    expect(location.search).toBe('?issues=1&q=small&sort=faults');
    await waitFor(() => expect(asked.some((path) => path === '/api/v1/reliability?q=small&issues=1&sort=faults')).toBe(true));
    const link = screen.getByRole('link', { name: 'View empty requests for small, chat' });
    expect(link.getAttribute('href')).toBe('/reliability?model=small&issue_candidate=%5B%22id-1%22%2C%22fp-aaaaaaaaaaaaaaaa%22%2C%22chat%22%5D&issue_outcome=empty#reliability-issues');
    fireEvent.click(link);
    expect(new URLSearchParams(location.search).get('issue_outcome')).toBe('empty');
    expect(new URLSearchParams(location.search).get('q')).toBeNull();
  });

  it('pages the issue requests of a chosen model', async () => {
    const issues = { rows: [{ request: 12, at: '2026-12-24T10:00:00+00:00', outcome: 'empty' as const, recovery: true, model: 'small', fingerprint: 'fp-aaaaaaaaaaaaaaaa', role: 'chat', current: true }],
      total: 60, page: 1, pages: 2, start: 1, end: 50, selected: '', outcome: '', candidates: [{ value: candidate().candidate, role: 'chat', fingerprint: 'fp-aaaaaaaaaaaaaaaa', current: true }], unavailable: false };
    serve({ '/api/v1/reliability': report({ filters: { ...report().filters, model: 'small' }, issues }) }, '/reliability?model=small');
    show(Reliability);
    const table = await screen.findByRole('table', { name: /error, timeout and empty-response requests/ });
    expect(within(table).getByRole('link', { name: '#12' }).getAttribute('href')).toBe('/requests/12');
    expect(within(table).getByText('Recovery check')).toBeTruthy();
    expect(screen.getByText('1–50 of 60 issue requests · all users')).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: 'Next' }));
    expect(location.search).toBe('?model=small&issue_page=2');
    fireEvent.change(screen.getByLabelText('Outcome'), { target: { value: 'timeout' } });
    expect(location.search).toBe('?model=small&issue_outcome=timeout');
  });

  it('inspects a candidate and resets it through the existing handler, coming back to the same view', async () => {
    serve({ '/api/v1/reliability': report() }, '/reliability?q=small&sort=rate');
    show(Reliability);
    fireEvent.click(await screen.findByRole('button', { name: 'Inspect small, chat' }));
    expect(new URLSearchParams(location.search).get('inspect')).toBe(candidate().candidate);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('cancelled: 2')).toBeTruthy();
    expect(within(dialog).getByRole('link', { name: 'Latest request #41' }).getAttribute('href')).toBe('/requests/41');
    const arm = within(dialog).getByRole('button', { name: 'Reset reliability' });
    fireEvent.click(arm);
    const confirm = await within(dialog).findByRole('button', { name: 'Reset reliability?' });
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
    const form = confirm.closest('form')!;
    expect(form.getAttribute('action')).toBe('/reliability');
    const field = (name: string) => (form.querySelector(`input[name="${name}"]`) as HTMLInputElement | null)?.value;
    expect([field('model'), field('role'), field('fingerprint'), field('filter_q'), field('filter_sort')]).toEqual(['small', 'chat', 'fp-aaaaaaaaaaaaaaaa', 'small', 'rate']);
    expect(confirm.getAttribute('value')).toBe('reset');
    expect(within(dialog).getByRole('button', { name: 'Run recovery' })).toBeTruthy();
  });

  it('keeps saved evidence and hides management while compute is not answering', async () => {
    serve({ '/api/v1/reliability': report({ compute_unavailable: true, summary: { ...report().summary, excluded: null, regressions: null } }) }, '/reliability?inspect=' + encodeURIComponent(candidate().candidate));
    show(Reliability);
    expect(await screen.findByText(/Compute is not answering/)).toBeTruthy();
    expect((document.getElementById('reliability-fingerprints') as HTMLSelectElement).disabled).toBe(true);
    expect(document.getElementById('kpi-excluded')!.textContent).toContain('—');
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByRole('button', { name: 'Reset reliability' })).toBeNull();
    expect(within(dialog).getAllByText('saved fingerprint', { exact: false }).length).toBeGreaterThan(0);
  });

  it('shows a refused action and an unanswered report', async () => {
    serve({ '/api/v1/reliability': 503 }, '/reliability?said=Your%20group%20may%20not&failed=1');
    show(Reliability);
    expect(await screen.findByText('Your group may not')).toBeTruthy();
    expect(await screen.findByText('Refused.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Clear filters' })).toBeTruthy();
  });
});
