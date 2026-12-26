import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { Allowances, type AllowanceRow, type AllowancesFound } from './Allowances';
import { pageFor } from '../routes';

// Radix measures its switches; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const allowance = (more: Partial<AllowanceRow>): AllowanceRow => ({
  scope: 'user', subject: 'u1', name: 'pat', allowance: 0, recorded: 0, remaining: null, over_by: null,
  unknown_costs: 0, unresolved: 0, manage: true, ...more,
});

const found = (more: Partial<AllowancesFound> = {}): AllowancesFound => ({
  mode: 'block', window_label: 'Rolling 24 hours', compute_synchronized: true, legacy_records: 2, unattributed_keys: 1, may_restart: false,
  rows: [allowance({ allowance: 5, recorded: 6.25, remaining: 0, over_by: 1.25 }), allowance({ scope: 'group', subject: 'admin', name: 'admin', manage: false, recorded: 1 })],
  sections: [{ key: 'spending', title: 'Spending policy', open: true, needs_restart: false, programs: [{ program: 'turnstile', restart_control: true, pending_since: null,
    settings: [{ name: 'allowance_mode', program: 'turnstile', id: 'setting-turnstile-allowance_mode', label: 'Allowance mode', show_key: true, when: 'now',
      control: 'select', value: '"block"', help: '', unit: '', placeholder: '', disabled: false, changed: null, refused: '', pending_since: null,
      choices: [{ value: '"advisory"', label: 'Advisory' }, { value: '"block"', label: 'Block' }] }] }] }],
  ...more,
});

describe('Spending allowances', () => {
  it('is a React page', () => {
    expect(pageFor('/allowances')).toBe(Allowances);
  });

  it('shows the policy, the rows and what is over, and saves one allowance', async () => {
    const asked = serve({ '/api/v1/allowances': found(), 'POST /api/v1/allowances': { said: 'Saved.' }, '/api/v1/shell': { preferences: {} } }, '/allowances');
    show(Allowances);
    expect(await screen.findByText(/Block allowances · Rolling 24 hours · USD\. An exhausted allowance refuses hosted requests only\./)).toBeTruthy();
    expect(screen.getByText('$1.2500')).toBeTruthy();
    const table = screen.getByRole('table', { name: 'Spending allowances' });
    expect(within(table).getByText('View only')).toBeTruthy();
    fireEvent.change(within(table).getByLabelText('Allowance USD for pat'), { target: { value: '7.5' } });
    fireEvent.click(within(table).getByRole('button', { name: 'Save' }));
    await screen.findByText('pat: Saved.');
    const post = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'POST');
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ scope: 'user', subject: 'u1', amount: 7.5 });
    expect(asked.filter((one) => one === '/api/v1/allowances').length).toBe(2);
  });

  it('sorts by a column, filters the settings and warns when compute did not answer', async () => {
    serve({ '/api/v1/allowances': found({ compute_synchronized: false }), '/api/v1/shell': { preferences: {} } }, '/allowances');
    show(Allowances);
    expect(await screen.findByText(/may be stale/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Recorded USD' }));
    const names = () => within(screen.getByRole('table', { name: 'Spending allowances' })).getAllByRole('rowheader').map((cell) => cell.textContent);
    expect(names()).toEqual(['pat', 'admin']);
    fireEvent.click(screen.getByRole('button', { name: 'Recorded USD' }));
    expect(names()).toEqual(['admin', 'pat']);
    fireEvent.change(screen.getByLabelText('Find a setting'), { target: { value: 'nothing-like-it' } });
    await waitFor(() => expect(screen.getByText(/No matching settings/)).toBeTruthy());
    expect(location.search).toBe('?q=nothing-like-it');
  });
});
