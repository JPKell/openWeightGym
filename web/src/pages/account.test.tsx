import { ThemeProvider } from '@jpkell/ui';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { pageFor } from '../routes';
import { AccountKeys, AccountPage } from './account/Account';
import { lifetimes, type AccountFound } from './account/api';
import { AccountLogs, logsQuery } from './account/Logs';
import { AccountAppearance, AccountAudio, AccountPrivacy, AccountWorkspace } from './account/Preferences';

// Radix measures its switches; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const account = (more: Partial<AccountFound> = {}): AccountFound => ({
  me: { name: 'pat', group: 'research', identity: 'u1', second_step: false, session_ends: null, sessions: 2, password_min_length: 12,
    api_key_max_days: 0, keys: [{ id: 'k1', label: 'notebook', created: '2026-12-01T10:00:00+00:00', expires: null }], media_bytes: null },
  sessions: [{ id: 's1', device: 'Firefox on Linux', current: true, created: '2026-12-26T08:00:00+00:00', expires: '2026-12-27T08:00:00+00:00' },
    { id: 's2', device: 'Chrome on Android', created: '2026-12-25T08:00:00+00:00', expires: '2026-12-27T08:00:00+00:00' }],
  sessions_error: false, shared_sessions: [], offline_grants: [], phone_numbers: null, ...more,
});

const posted = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST').map(([url, init]) => [String(url), JSON.parse(String(init?.body ?? '{}'))]);

describe('My account', () => {
  it('is seven React pages', () => {
    expect(pageFor('/account')).toBe(AccountPage);
    expect(pageFor('/account/keys')).toBe(AccountKeys);
    expect(pageFor('/account/appearance')).toBe(AccountAppearance);
    expect(pageFor('/account/workspace')).toBe(AccountWorkspace);
    expect(pageFor('/account/privacy')).toBe(AccountPrivacy);
    expect(pageFor('/account/logs')).toBe(AccountLogs);
    expect(pageFor('/account/audio')).toBe(AccountAudio);
  });

  it('offers key lifetimes up to the policy maximum', () => {
    expect(lifetimes(0)).toEqual({ choices: [{ value: '0', label: 'Never' }, { value: '30', label: '30 days' }, { value: '90', label: '90 days' }, { value: '365', label: '365 days' }], chosen: '0' });
    expect(lifetimes(60)).toEqual({ choices: [{ value: '30', label: '30 days' }, { value: '60', label: '60 days (policy maximum)' }], chosen: '60' });
  });

  it('keeps only the logs filters of the address', () => {
    expect(logsQuery('?q=gpu&said=x&page=2&kind=request')).toBe('q=gpu&kind=request&page=2');
  });

  it('shows the account, refuses mismatched passwords and ends another sign-in in two clicks', async () => {
    serve({ '/api/v1/account': account(), 'POST /api/v1/account': { said: 'Sign-in ended.' }, '/api/v1/shell': { preferences: {} } }, '/account');
    show(AccountPage);
    expect(await screen.findByText('2 places')).toBeTruthy();
    expect(screen.getByText('Not set up', { selector: 'span' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Current password'), { target: { value: 'old-password-1' } });
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'new-password-12' } });
    fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: 'new-password-13' } });
    fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
    expect(await screen.findByText('The two new passwords are not the same.')).toBeTruthy();
    expect(posted()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Chrome on Android' }));
    fireEvent.click(screen.getByRole('button', { name: 'End this sign-in? Chrome on Android' }));
    expect(await screen.findByText('Sign-in ended.')).toBeTruthy();
    expect(posted()).toEqual([['/api/v1/account', { do: 'session-end', id: 's2' }]]);
  });

  it('makes a key and shows it once', async () => {
    serve({ '/api/v1/account': account(), 'POST /api/v1/account': { said: 'Copy this key now. It is not shown again.', key: 'owg-secret-value' }, '/api/v1/shell': { preferences: {} } }, '/account/keys');
    show(AccountKeys);
    expect(await screen.findByText('notebook')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Label for a new key'), { target: { value: 'script' } });
    fireEvent.change(screen.getByLabelText('Expires after'), { target: { value: '90' } });
    fireEvent.click(screen.getByRole('button', { name: 'Make a key' }));
    expect(await screen.findByText('owg-secret-value')).toBeTruthy();
    expect(posted()).toEqual([['/api/v1/account', { do: 'key-add', label: 'script', days: 90 }]]);
  });

  it('saves the whole display section and keeps the theme picker', async () => {
    serve({ '/api/v1/account': account(), '/api/v1/account/appearance': { choices: { show_telemetry: true, text_size: 'standard', motion: 'system' } },
      'POST /api/v1/account/preferences/appearance': { said: 'Preferences saved.' }, '/api/v1/shell': { preferences: {} } }, '/account/appearance');
    show(() => <ThemeProvider app="weight-room" defaultDensity="comfortable"><AccountAppearance /></ThemeProvider>);
    fireEvent.change(await screen.findByLabelText('Text size'), { target: { value: 'large' } });
    expect(screen.getByText('Unsaved changes')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save display preferences' }));
    expect(await screen.findByText('Preferences saved.')).toBeTruthy();
    expect(posted()).toEqual([['/api/v1/account/preferences/appearance', { values: { show_telemetry: true, text_size: 'large', motion: 'system' } }]]);
  });

  it('marks an unavailable chat model and previews the chosen clock', async () => {
    serve({ '/api/v1/account': account(), '/api/v1/shell': { preferences: {} }, '/api/v1/account/workspace': {
      choices: { start_page: '/status', chat_model: 'gone', timezone: 'UTC', date_format: 'iso', clock: '24' }, zones: ['UTC'], models: ['qwen'],
      destinations: [{ value: '/status', label: 'Status' }] } }, '/account/workspace');
    show(AccountWorkspace);
    expect(await screen.findByRole('option', { name: 'gone · currently unavailable' })).toBeTruthy();
    expect(document.getElementById('account-time-preview')?.textContent).toMatch(/^\d{4}-\d{2}-\d{2}, \d{2}:\d{2} · UTC$/);
    expect(screen.queryByText('Civitai previews')).toBeNull();
  });

  it('lists notices and marks them read', async () => {
    serve({ '/api/v1/account': account(), '/api/v1/shell': { preferences: {} }, 'POST /api/v1/account/notices/read': { said: 'Notices marked as read.' },
      '/api/v1/account/privacy': { choices: { alert_security: true, alert_spending: false, alert_jobs: true }, retention_days: 30,
        notices: [{ id: 'n1', title: 'New sign-in', href: '/account', category: 'Security', at: null, unread: true }] } }, '/account/privacy');
    show(AccountPrivacy);
    expect(await screen.findByText('New sign-in')).toBeTruthy();
    expect(screen.getByText('30 days')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Mark all read' }));
    expect(await screen.findByText('Notices marked as read.')).toBeTruthy();
  });

  it('lists activity and moves the search into the address', async () => {
    serve({ '/api/v1/account': account(), '/api/v1/shell': { preferences: {} }, '/api/v1/account/logs': {
      events: [{ id: 7, at: null, kind: 'request', what: 'finished', of: 41, model: 'qwen', status: 200 }], total: 1, page: 1, pages: 1, limit: 25, sizes: [25, 50],
      usage: [{ days: 1, requests: 1200, prompt_tokens: 5, answer_tokens: 6 }], keep_days: 90, hosted: null } }, '/account/logs');
    show(AccountLogs);
    expect((await screen.findByRole('link', { name: 'request 41' })).getAttribute('href')).toBe('/requests/41');
    expect(screen.getByText('1,200')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Search activity'), { target: { value: 'qwen' } });
    await waitFor(() => expect(location.search).toBe('?q=qwen'));
  });

  it('saves audio defaults to SoundRoom', async () => {
    serve({ '/api/v1/account': account(), '/api/v1/shell': { preferences: {} }, 'POST /soundroom-api/preferences': {},
      '/soundroom-api/state': { models: [{ id: 'kokoro', capabilities: { audio: 'speech' } }], assets: [], voices: [{ id: 'v1', name: 'Ada' }], preferences: { format: 'flac' }, speech: true } }, '/account/audio');
    show(AccountAudio);
    fireEvent.change(await screen.findByLabelText('Speech model'), { target: { value: 'kokoro' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save audio preferences' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(posted()).toEqual([['/soundroom-api/preferences', { format: 'flac', autoplay: false, speech_model: 'kokoro', transcription_model: null, voice: null }]]);
  });
});
