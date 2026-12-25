import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { compact, priced, rankedBars, rateOf, trendLines, Usage, usageQuery, type Figures, type Report } from './Usage';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); });

const figures = (more: Partial<Figures> = {}): Figures => ({
  requests: 2, input_tokens: 1000, output_tokens: 200, total_tokens: 1200, missing_usage: 0,
  recorded_cost: 0.5, model_cost: 0.25, fallback_cost: 0.002, effective_cost: 0.752,
  input_cost: 0.001, output_cost: 0.001, total_cost: 0.002, fallback_input_tokens: 1000, fallback_output_tokens: 0, ...more,
});
const report = (more: Partial<Report> = {}): Report => ({
  start: '2026-12-01', end: '2026-12-02', timezone: 'America/Vancouver', group_by: 'model',
  filters: { user: '', group: '', model: '', node: '', level: '', source: '', outcome: '' },
  mock_pricing: { input_rate: 1, output_rate: 3 },
  choices: { user: ['pat', 'jordan'], group: ['admin', 'plain'], model: ['small', '<b>big</b>'], node: ['front', 'compute'], source: ['local'], outcome: ['done'], level: ['normal'] },
  user_groups: { pat: ['plain'], jordan: ['admin'] },
  totals: { ...figures({ requests: 3, missing_usage: 1 }), recorded_requests: 1, model_requests: 1, fallback_requests: 1, inferred_group: 2 },
  daily: [{ date: '2026-12-01', ...figures() }, { date: '2026-12-02', ...figures({ requests: 1, total_tokens: 300, input_tokens: 200, output_tokens: 100 }) }],
  breakdowns: {
    model: [{ name: 'small', ...figures({ total_tokens: 900 }) }, { name: '<b>big</b>', ...figures({ total_tokens: 300 }) }],
    user: [{ name: 'pat', ...figures({ total_tokens: 1000 }) }, { name: 'jordan', ...figures({ total_tokens: 200 }) }],
    group: [], source: [], outcome: [], level: [],
  },
  user_models: [{ user: 'pat', model: 'small', ...figures({ total_tokens: 700 }) }, { user: 'pat', model: '<b>big</b>', ...figures({ total_tokens: 300 }) },
    { user: 'jordan', model: 'small', ...figures({ total_tokens: 200 }) }],
  everyone: true, keep_days: 90, oldest: '2026-09-01', ...more,
});

describe('Usage helpers', () => {
  it('asks only for the filters, in the address zone or the account one', () => {
    expect(usageQuery('?model=small&input_rate=2&chart=user&group_by=user', 'Asia/Tokyo')).toBe('model=small&timezone=Asia%2FTokyo');
    expect(usageQuery('?timezone=UTC&start=2026-12-01', 'Asia/Tokyo')).toBe('start=2026-12-01&timezone=UTC');
  });

  it('prices again at other mock rates, keeping recorded and model costs', () => {
    const again = priced(report(), 2, 10);
    expect(again.totals.input_cost).toBeCloseTo(0.002);
    expect(again.totals.output_cost).toBeCloseTo(0.002);
    expect(again.totals.fallback_cost).toBeCloseTo(0.002);
    expect(again.totals.effective_cost).toBeCloseTo(0.752);
    expect(again.breakdowns.model[0].total_cost).toBeCloseTo(0.004);
    expect(rateOf('-1', 3)).toBe(3);
    expect(rateOf('NaN', 3)).toBe(3);
    expect(rateOf('2.5', 3)).toBe(2.5);
    expect(compact(1234)).toBe('1.2K');
    expect(compact(0)).toBe('0');
  });

  it('draws running totals, and users stacked by model', () => {
    const [line] = trendLines(report(), 'tokens', false, true);
    expect(line.values).toEqual([1200, 1500]);
    expect(trendLines(report(), 'cost', false, false).map((each) => each.name)).toEqual(['Recorded', 'Model-rate estimate', 'Mock fallback']);
    const stacked = rankedBars(report(), 'user', 'tokens', true);
    expect(stacked.series).toEqual(['small', '<b>big</b>']);
    expect(stacked.rows).toEqual([{ name: 'pat', parts: [700, 300] }, { name: 'jordan', parts: [200, 0] }]);
  });
});

describe('Usage', () => {
  it('shows the filters, totals, chart, breakdown and notes, escaping names', async () => {
    const asked = serve({ '/api/v1/usage': report({ filters: { ...report().filters, model: 'small' } }) }, '/usage?model=small');
    show(Usage);
    expect(await screen.findByRole('heading', { name: 'Selected range by model' })).toBeTruthy();
    expect(asked.find((path) => path.startsWith('/api/v1/usage'))).toContain('model=small');
    expect(document.querySelector('[data-filter-count]')!.textContent).toBe('1 on');
    expect(document.querySelector('[data-usage-total="total_tokens"]')!.textContent).toBe('1.2K');
    expect(document.querySelector('[data-usage-total="effective_cost"]')!.textContent).toBe('$0.7510');
    expect(screen.getByRole('heading', { name: 'Tokens over time' })).toBeTruthy();
    const table = document.getElementById('usage-breakdown')!;
    expect(within(table).getByText('<b>big</b>')).toBeTruthy();
    expect(table.querySelector('b')).toBeNull();
    expect(screen.getByText(/Group membership for 2 older request/)).toBeTruthy();
    expect(screen.getByText(/1 request\(s\) did not report complete token counts/)).toBeTruthy();
    expect((document.getElementById('usage-node') as HTMLSelectElement).options[1].textContent).toBe('Control node');
  });

  it('keeps the rates, breakdown and chart in the address without asking again', async () => {
    const asked = serve({ '/api/v1/usage': report() }, '/usage');
    show(Usage);
    const rate = await screen.findByLabelText('Mock input rate / M tokens');
    const before = asked.filter((path) => path.startsWith('/api/v1/usage')).length;
    fireEvent.change(rate, { target: { value: '2' } });
    expect(location.search).toBe('?input_rate=2');
    await waitFor(() => expect(document.querySelector('[data-usage-total="fallback_cost"]')!.textContent).toBe('$0.0020'));
    fireEvent.change(screen.getByLabelText('Table breakdown'), { target: { value: 'user' } });
    expect(await screen.findByRole('heading', { name: 'Selected range by user' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'By user' }));
    expect(await screen.findByRole('heading', { name: 'Tokens by user' })).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Stack by model'));
    expect(await screen.findByRole('heading', { name: 'Tokens by user · stacked by model' })).toBeTruthy();
    expect(document.querySelectorAll('[data-bar]')).toHaveLength(2);
    expect(new URLSearchParams(location.search).get('chart')).toBe('user');
    expect(asked.filter((path) => path.startsWith('/api/v1/usage')).length).toBe(before);
  });

  it('applies the filter form to the address, keeping the page state', async () => {
    serve({ '/api/v1/usage': report() }, '/usage?chart=model');
    show(Usage);
    const group = await screen.findByLabelText('Group');
    const user = screen.getByLabelText('User') as HTMLSelectElement;
    fireEvent.change(user, { target: { value: 'jordan' } });
    fireEvent.change(group, { target: { value: 'plain' } });
    expect(user.value).toBe('');
    expect([...user.options].map((option) => option.value)).toEqual(['', 'pat']);
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    const now = new URLSearchParams(location.search);
    expect(now.get('group')).toBe('plain');
    expect(now.get('chart')).toBe('model');
    expect(now.get('start')).toBe('2026-12-01');
  });

  it('shows only the caller when they may not see everyone', async () => {
    serve({ '/api/v1/usage': report({ everyone: false, totals: { ...report().totals, requests: 0 } }) }, '/usage');
    show(Usage);
    expect(await screen.findByText('Showing your usage only.')).toBeTruthy();
    expect(document.getElementById('usage-user')).toBeNull();
    expect(screen.getByText('No recorded requests match these filters.')).toBeTruthy();
  });

  it('says why a report was refused, offering the page without filters', async () => {
    serve({ '/api/v1/usage': 500 }, '/usage?start=2026-12-09&end=2026-12-01');
    show(Usage);
    expect(await screen.findByText('Refused.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Clear filters' }).getAttribute('href')).toBe('/usage');
  });
});
