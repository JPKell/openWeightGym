import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Settings } from '../Settings';
import { dirty, saveBody, shown, type GeneralSettings, type SettingRow } from './api';

// Radix measures its switches; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); history.replaceState(null, '', '/settings'); });

const row = (name: string, more: Partial<SettingRow> = {}): SettingRow => ({
  name, program: 'weightroom', id: `setting-weightroom-${name}`, label: name.replace(/_/g, ' '), show_key: true, when: 'now',
  control: 'text', value: '', help: '', unit: '', placeholder: '', disabled: false, changed: null, refused: '', pending_since: null, ...more,
});

const general = (more: Partial<GeneralSettings> = {}): GeneralSettings => ({
  page: 'general', nodes: { settings: [], unavailable: [] },
  title: 'General settings', groups: [{ label: 'Requests and queue', href: '/settings/requests' }],
  references: [{ label: 'Settings history', href: '/settings/history' }], may_restart: true,
  model_files: { nodes: [{ name: 'front', label: 'Control node', state: 'available' }], node: 'front',
    locations: { models_folder: '/models', models_storage_folder: '' }, error: '', pending: false, offline: false, delivery_error: '' },
  sections: [
    { key: 'platform-services', title: 'Platform services', open: true, needs_restart: false, programs: [{ program: 'weightroom', restart_control: true, pending_since: null,
      settings: [row('allow_speech', { control: 'switch', value: 'true', label: 'Speech' })] }] },
    { key: 'display-and-costs', title: 'Display and costs', open: false, needs_restart: false, programs: [{ program: 'weightroom', restart_control: true, pending_since: null,
      settings: [row('mock_input_rate', { control: 'number', value: '2.0', min: 0, max: 1000000, step: 'any', unit: '$ / M tokens', label: 'Input cost' }),
        row('site_name', { value: 'openWeightGym', label: 'Site name', changed: { by: 'jordan', at: '2026-12-24T09:13:00Z' } })] }] },
  ],
  ...more,
});

/** The page against a stubbed server: answers GETs from `pages` and records each POST. */
function serve(pages: Record<string, unknown>, answers: Record<string, { status: number; body: unknown }> = {}) {
  const posts: { url: string; body: unknown }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const path = String(url);
    const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (path.startsWith('/auth/session')) return reply(200, { csrf_token: 'token', user: {} });
    if (init.method === 'POST') {
      posts.push({ url: path, body: JSON.parse(String(init.body)) });
      const answer = answers[path] ?? { status: 200, body: { said: 'Saved.', changed: [] } };
      return reply(answer.status, answer.body);
    }
    const key = Object.keys(pages).find((prefix) => path.startsWith(prefix));
    return key ? reply(200, pages[key]) : reply(404, { error: { code: 'not_found', message: 'none' } });
  }));
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Settings /></QueryClientProvider>);
  return posts;
}
const shell = { preferences: { timezone: 'UTC' } };

describe('settings drafts', () => {
  it('counts only real changes, and sends only those', () => {
    const rate = row('mock_input_rate', { control: 'number', value: '2.0' });
    const speech = row('allow_speech', { control: 'switch', value: 'true' });
    expect(dirty(rate, { 'weightroom:mock_input_rate': '2.0' })).toBe(false);
    expect(dirty(speech, { 'weightroom:allow_speech': false })).toBe(true);
    expect(saveBody([rate, speech], { 'weightroom:mock_input_rate': '2.0', 'weightroom:allow_speech': false })).toEqual({ values: { allow_speech: false } });
  });

  it('finds a row by its words, and under Changed only by a saved, waiting, refused or unsent change', () => {
    const rate = row('mock_input_rate', { help: 'What a mock input token costs.' });
    expect(shown(rate, {}, ['mock', 'input'], false)).toBe(true);
    expect(shown(rate, {}, ['timezone'], false)).toBe(false);
    expect(shown(rate, {}, [], true)).toBe(false);
    expect(shown(rate, { 'weightroom:mock_input_rate': '3' }, [], true)).toBe(true);
    expect(shown(row('a', { refused: 'no' }), {}, [], true)).toBe(true);
  });
});

describe('General settings page', () => {
  it('saves a section with only what was typed, then says so', async () => {
    const posts = serve({ '/api/v1/settings': general(), '/api/v1/shell': shell });
    const rate = await screen.findByLabelText('Input cost');
    fireEvent.change(rate, { target: { value: '3.5' } });
    expect(screen.getByText('Not saved')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save display and costs' }));
    await screen.findByText('Saved.');
    expect(posts).toEqual([{ url: '/api/v1/settings/weightroom', body: { values: { mock_input_rate: '3.5' } } }]);
  });

  it('filters sections and keeps the filters in the address', async () => {
    serve({ '/api/v1/settings': general(), '/api/v1/shell': shell });
    const search = await screen.findByLabelText('Find a setting');
    fireEvent.change(search, { target: { value: 'site' } });
    expect(location.search).toBe('?q=site');
    expect(document.getElementById('settings-section-platform-services')?.closest('[hidden]')).toBeTruthy();
    expect((screen.getByLabelText('Site name') as HTMLInputElement).closest('[hidden]')).toBeNull();
    expect(screen.getByText('1 setting shown')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(location.search).toBe('');
  });

  it('shows a refused value beside its setting and keeps what was typed', async () => {
    serve({ '/api/v1/settings': general(), '/api/v1/shell': shell }, {
      '/api/v1/settings/weightroom': { status: 422, body: { error: { code: 'validation_failed', message: 'site_name: too long', details: { fields: { site_name: 'too long' } } } } },
    });
    const name = await screen.findByLabelText('Site name');
    fireEvent.change(name, { target: { value: 'x'.repeat(90) } });
    fireEvent.click(screen.getByRole('button', { name: 'Save display and costs' }));
    await screen.findByText('too long');
    expect((screen.getByLabelText('Site name') as HTMLInputElement).value).toBe('x'.repeat(90));
    expect(screen.getByText('site_name: too long')).toBeTruthy();
  });

  it('takes a change away with Revert to file', async () => {
    const posts = serve({ '/api/v1/settings': general(), '/api/v1/shell': shell });
    fireEvent.click(await screen.findByRole('button', { name: 'Revert to file' }));
    await waitFor(() => expect(posts).toEqual([{ url: '/api/v1/settings/weightroom', body: { reset: 'site_name' } }]));
  });

  it('says when nothing has been reported yet', async () => {
    serve({ '/api/v1/settings': general({ sections: [] }), '/api/v1/shell': shell });
    expect(await screen.findByText('No settings reported yet')).toBeTruthy();
  });
});

describe('the other settings groups', () => {
  const group = (page: string, more: Partial<GeneralSettings> = {}) => general({ page, title: 'Retention and privacy', model_files: null, ...more });

  it('reads its own group, without Model file locations, with what each node holds and the prune card', async () => {
    history.replaceState(null, '', '/settings/retention');
    serve({ '/api/v1/settings': group('retention', { prune_days: 30, nodes: { unavailable: ['atlas'],
      settings: [{ node: 'atlas', program: 'loadcoach', name: 'keep_days', label: 'Keep days', value: '14', changed: true, restart: false }] } }), '/api/v1/shell': shell });
    expect(await screen.findByRole('heading', { name: 'Retention and privacy' })).toBeTruthy();
    expect((fetch as unknown as { mock: { calls: string[][] } }).mock.calls.map(([url]) => String(url))).toContain('/api/v1/settings?page=retention');
    expect(screen.queryByText('Model file locations')).toBeNull();
    expect(screen.getByText('Not answering: atlas. Their last reported values may be shown.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'atlas' }).getAttribute('href')).toBe('/compute-nodes?machine=atlas');
    expect((screen.getByLabelText('Keep only the last (days)') as HTMLInputElement).value).toBe('30');
    fireEvent.click(screen.getByRole('button', { name: 'Prune now' }));
    const confirm = screen.getByRole('button', { name: 'Remove event-log entries older than this many days?' });
    expect(confirm.closest('form')?.getAttribute('action')).toBe('/settings/retention/prune-log');
  });

  it('keeps notification credentials write-only and names the one refused', async () => {
    history.replaceState(null, '', '/settings/alerts?said=Too+long&failed=1&refused=notify_webhook_url');
    serve({ '/api/v1/settings': group('alerts', { title: 'Alerts and notifications', notifications: {
      credentials: [{ name: 'notify_webhook_url', label: 'Webhook address', tier: 'Live', saved: true, changed: '2026-12-24T09:00:00Z', unavailable: false },
        { name: 'notify_ntfy_token', label: 'ntfy token', tier: 'Live', saved: false, changed: null, unavailable: false }],
      deliveries: [{ episode: 'e1', channel: 'ntfy', phase: 'opened', state: 'failed', attempts: 3, at: '2026-12-24T09:05:00Z', personal: false, href: '/alerts?scope=all&selected=e1', result: 'refused' }] } }), '/api/v1/shell': shell });
    await screen.findByText('Notification credentials');
    const field = document.getElementById('credential-weightroom-notify_webhook_url')!;
    expect((field as HTMLInputElement).value).toBe('');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(field.closest('form')?.getAttribute('action')).toBe('/settings/alerts/credentials/notify_webhook_url');
    expect(screen.getByText('Too long')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /Remove the saved/ })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Send test email' }).closest('form')?.getAttribute('action')).toBe('/settings/alerts/test/email');
    expect(screen.getByRole('link', { name: 'opened' }).getAttribute('href')).toBe('/alerts?scope=all&selected=e1');
  });

  it('saves Downloads settings on the chosen node, which is kept in the address, with its credentials', async () => {
    history.replaceState(null, '', '/settings/downloads?machine=atlas');
    const posts = serve({ '/api/v1/settings': group('downloads', { title: 'Downloads and credentials', downloads: {
      nodes: [{ name: 'atlas', label: 'atlas' }, { name: 'front', label: 'Control node' }], machine: 'atlas', problem: '', available: true,
      credentials: [{ name: 'huggingface', label: 'Hugging Face token', tier: 'Live', saved: false, changed: null, unavailable: false }] },
      sections: [{ key: 'downloads', title: 'Downloads', open: true, needs_restart: false, programs: [{ program: 'loadcoach', restart_control: false, pending_since: null,
        settings: [row('download_cap', { program: 'loadcoach', id: 'setting-loadcoach-download_cap', value: '4', label: 'Download cap' })] }] }] }), '/api/v1/shell': shell });
    await screen.findByText('Download credentials');
    expect((fetch as unknown as { mock: { calls: string[][] } }).mock.calls.map(([url]) => String(url))).toContain('/api/v1/settings?page=downloads&machine=atlas');
    expect(document.getElementById('credential-loadcoach-huggingface')?.closest('form')?.getAttribute('action')).toBe('/settings/downloads/atlas/credentials/huggingface');
    fireEvent.change(screen.getByLabelText('Download cap'), { target: { value: '6' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save downloads' }));
    await waitFor(() => expect(posts).toEqual([{ url: '/api/v1/settings/loadcoach', body: { values: { download_cap: '6' }, node: 'atlas' } }]));
    fireEvent.change(screen.getByLabelText('Node'), { target: { value: 'front' } });
    await waitFor(() => expect(location.search).toBe('?machine=front'));
  });

  it('shows the connection values read-only on Security and sign-in', async () => {
    history.replaceState(null, '', '/settings/security');
    serve({ '/api/v1/settings': group('security', { title: 'Security and sign-in', proxy_warning: true, machine_values: [{ program: 'weightroom', seen: null, settings: [
      { name: 'trusted_proxies', label: 'Trusted proxies', tier: 'Needs restart', file: '[]', source: 'settings/weightroom.toml', override: null, default: '[]',
        differs: false, retired: false, derived: false, deprecated: false, pending_since: null, changed: false }] }] }), '/api/v1/shell': shell });
    expect(await screen.findByText(/Sign-ins are arriving through loopback/)).toBeTruthy();
    expect(within(screen.getByRole('table', { name: 'weightroom file values' })).getByText('settings/weightroom.toml')).toBeTruthy();
    expect(screen.getByText('Matches default')).toBeTruthy();
  });
});
