import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pageFor } from '../routes';
import { serve, show } from '../test/serve';
import { Groups } from './Groups';
import { Users } from './Users';
import type { GroupsFound, Tick, UsersFound } from './users/api';

// Radix measures its controls; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
afterEach(() => { cleanup(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); });

const tick = (name: string, more: Partial<Tick> = {}): Tick => ({ name, words: `may ${name}`, ticked: false, group: false, greyed: false, own_key: false, ...more });
const account = (name: string, more = {}) => ({
  name, group: 'plain', kind: 'person' as const, state: 'active' as const, attention: [], custom: false, initials: name.slice(0, 2).toUpperCase(),
  keys: [], sessions: 0, enabled: true, ...more,
});
const users = (name: string): UsersFound => ({
  accounts: [account('ada'), account('bot', { kind: 'program', attention: ['It has no password and no API key, so nothing can use it.'] })],
  group_names: ['plain', 'careful'],
  user: { ...account(name), password: true, second_step: false, why_not: null, own: {}, usage: [{ days: 1, requests: 3, prompt_tokens: 10, answer_tokens: 5 }], keep_days: null },
  group: { name: 'plain', can: ['load'], priority: 'normal' },
  levels: ['normal', 'sensitive', 'restricted'],
  ticks: [tick('load', { ticked: true, group: true }), tick('lock'), tick('see-log')],
  models: ['small'], sso: {}, activity: null, me: 'jordan', may: { groups: true, log: false },
});
const sentBody = (path: string) => {
  const call = vi.mocked(fetch).mock.calls.find(([url, init]) => String(url) === path && init?.method === 'POST');
  return call ? JSON.parse(String(call[1]?.body)) : null;
};

describe('Users', () => {
  it('is the page served at /users and at an account’s own address', () => {
    expect(pageFor('/users')).toBe(Users);
    expect(pageFor('/users/ada')).toBe(Users);
    expect(pageFor('/groups/plain')).toBe(Groups);
  });

  it('keeps an account’s ticks while another is chosen, and saves them together', async () => {
    serve({ '/api/v1/users': (path: string) => users(path.includes('name=bot') ? 'bot' : 'ada'), 'POST /api/v1/users/ada': { said: 'Saved.', name: 'ada', once: [] } }, '/users/ada');
    show(Users);
    fireEvent.click(await screen.findByRole('checkbox', { name: /lock/ }));
    expect(screen.getByText('Unsaved changes: 1 field')).toBeTruthy();
    expect(screen.getAllByText('given').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('link', { name: /^bot · plain/ }));
    await waitFor(() => expect(location.pathname).toBe('/users/bot'));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'bot' })).toBeTruthy());
    expect(screen.getByRole('checkbox', { name: /lock/ }).getAttribute('aria-checked')).toBe('false');
    fireEvent.click(screen.getByRole('link', { name: /^ada · plain/ }));
    await waitFor(() => expect(screen.getByRole('checkbox', { name: /lock/ }).getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(screen.getByRole('button', { name: 'Save ada' }));
    await waitFor(() => expect(sentBody('/api/v1/users/ada')).toMatchObject({ do: 'save', can: ['load', 'lock'], fewer: false }));
  });

  it('shows a secret just made once, and filters the directory', async () => {
    serve({ '/api/v1/users': users('ada'), 'POST /api/v1/users/ada': { said: 'Done.', name: 'ada', once: [{ what: 'API key', secret: 'owg-secret' }] } }, '/users');
    show(Users);
    fireEvent.change(await screen.findByLabelText('Label for a new key'), { target: { value: 'laptop' } });
    fireEvent.click(screen.getByRole('button', { name: 'Make a key' }));
    expect(await screen.findByText('owg-secret')).toBeTruthy();
    expect(sentBody('/api/v1/users/ada')).toEqual({ do: 'keys-add', label: 'laptop' });
    fireEvent.change(screen.getByLabelText('Show accounts'), { target: { value: 'attention' } });
    expect(screen.queryByRole('link', { name: /^ada · plain/ })).toBeNull();
    expect(screen.getByRole('link', { name: /^bot · plain · Active · needs attention/ })).toBeTruthy();
  });
});

const groupsFound = (name: string): GroupsFound => {
  const choice = (one: string, more = {}) => ({ name: one, can: ['load'], members: ['ada'], models: '*', why_not: null, state: 'editable' as const, superuser: false, filters: ['editable', 'members'], priority: 'normal', max_sensitivity: 'normal', ...more });
  return {
    groups: [choice('plain'), choice('readers', { members: [], filters: ['editable', 'empty'] })],
    group: { ...choice(name), members: [{ name: 'ada', kind: 'person', state: 'active', initials: 'AD' }], ticks: [tick('load', { ticked: true }), tick('lock')],
      models_offered: ['small'], apps: null, limits_rows: [], revision: 'r1', activity: null },
    levels: ['normal', 'sensitive'], may: { users: true, add: true, log: false },
  };
};

describe('Groups', () => {
  it('saves the whole group with the revision it was read at', async () => {
    serve({ '/api/v1/groups': (path: string) => groupsFound(path.includes('readers') ? 'readers' : 'plain'), 'POST /api/v1/groups/plain': { said: 'Saved.', name: 'plain' } }, '/groups');
    show(Groups);
    fireEvent.click(await screen.findByRole('checkbox', { name: /lock/ }));
    fireEvent.click(screen.getByRole('link', { name: /^readers/ }));
    await waitFor(() => expect(location.pathname).toBe('/groups/readers'));
    fireEvent.click(await screen.findByRole('link', { name: /^plain/ }));
    await waitFor(() => expect(screen.getByRole('checkbox', { name: /lock/ }).getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(screen.getByRole('button', { name: 'Save plain' }));
    await waitFor(() => expect(sentBody('/api/v1/groups/plain')).toMatchObject({ do: 'save', revision: 'r1', can: ['load', 'lock'], every: true, priority: 'normal' }));
  });
});
