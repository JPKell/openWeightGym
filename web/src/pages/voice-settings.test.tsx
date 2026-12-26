import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { VoiceSettings, type VoiceSettingsFound } from './VoiceSettings';
import type { SettingRow } from './settings/api';
import { pageFor } from '../routes';

// Radix measures its switches; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const row = (name: string, program: string, label: string, value: string): SettingRow => ({
  name, program, id: `setting-${program}-${name}`, label, show_key: true, when: 'now', control: 'text', value, help: '', unit: '',
  placeholder: '', disabled: false, changed: null, refused: '', pending_since: null,
});

const found = (more: Partial<VoiceSettingsFound> = {}): VoiceSettingsFound => ({
  problem: '', machine: 'gpu', ready: 2, calls: 1, may_restart: false,
  profiles: [{ id: 'default', sections: [{ key: 'default-voice-and-greetings', title: 'Voice and greetings', open: true, needs_restart: false,
    programs: [{ program: 'voice', restart_control: false, pending_since: null, settings: [row('greetings.ready', 'voice', 'Greeting: ready', 'Hello.')] }] }] }],
  gateway: [{ key: 'gateway-hermes', title: 'Hermes', open: true, needs_restart: false,
    programs: [{ program: 'voice-gateway', restart_control: true, pending_since: null, settings: [row('hermes_max_turns', 'voice-gateway', 'Hermes max turns', '8')] }] }],
  speakers: [{ value: '3', label: 'af_heart' }], greetings: { source: 'Cached on the control node', speaker: 3, texts: { ready: 'Hello.' } },
  greeting_names: ['ready'], ...more,
});

const posts = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')
  .map(([url, init]) => [String(url), JSON.parse(String(init?.body))]);

describe('Voice settings', () => {
  it('is a React page', () => {
    expect(pageFor('/system/voice')).toBe(VoiceSettings);
  });

  it('saves a profile on its node and the gateway on the control node, keeping drafts across choices', async () => {
    serve({ '/api/v1/system/voice': found(), 'POST /api/v1/settings/voice': { said: 'Saved.', changed: [] },
      'POST /api/v1/settings/voice-gateway': { said: 'Saved.', changed: [] }, '/api/v1/shell': { preferences: {} } }, '/system/voice');
    show(VoiceSettings);
    expect(await screen.findByText('2 ways ready · 1 active call')).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Greeting: ready/), { target: { value: 'Welcome.' } });
    fireEvent.click(screen.getByRole('link', { name: 'Gateway' }));
    expect(location.search).toBe('?profile=shared');
    fireEvent.change(screen.getByLabelText(/Hermes max turns/), { target: { value: '9' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save hermes' }));
    await screen.findByText('Saved.');
    fireEvent.click(screen.getByRole('link', { name: 'Default' }));
    expect((screen.getByLabelText(/Greeting: ready/) as HTMLInputElement).value).toBe('Welcome.');
    fireEvent.click(screen.getByRole('button', { name: 'Save voice and greetings' }));
    await vi.waitFor(() => expect(posts().length).toBe(2));
    expect(posts()).toEqual([
      ['/api/v1/settings/voice-gateway', { values: { hermes_max_turns: '9' } }],
      ['/api/v1/settings/voice', { values: { 'greetings.ready': 'Welcome.' }, node: 'gpu' }],
    ]);
  });

  it('previews a voice and lists the recorded greetings', async () => {
    serve({ '/api/v1/system/voice': found(), 'POST /api/v1/system/voice/preview': { audio: 'UklGRg==' }, '/api/v1/shell': { preferences: {} } }, '/system/voice');
    show(VoiceSettings);
    const table = await screen.findByRole('table', { name: 'Recorded greetings' });
    expect(within(table).getByLabelText('ready greeting').getAttribute('src')).toBe('/system/voice/recordings?name=ready');
    fireEvent.click(screen.getByRole('button', { name: 'Generate preview' }));
    await vi.waitFor(() => expect(document.querySelector('[data-preview-audio]')?.getAttribute('src')).toBe('data:audio/wav;base64,UklGRg=='));
    expect(posts()[0]).toEqual(['/api/v1/system/voice/preview', { speaker: 3, text: 'Hello. What can I help you with?' }]);
  });

  it('says what did not answer', async () => {
    serve({ '/api/v1/system/voice': found({ problem: 'Voice gateway is not answering.', profiles: [], gateway: [], greetings: null, ready: 0, calls: 0 }),
      '/api/v1/shell': { preferences: {} } }, '/system/voice');
    show(VoiceSettings);
    expect(await screen.findByText('Voice gateway is not answering.')).toBeTruthy();
    expect(screen.getByText(/No settings reported/)).toBeTruthy();
  });
});
