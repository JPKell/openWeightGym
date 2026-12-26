import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { AudioSettings } from './AudioSettings';
import { pageFor } from '../routes';

// Radix measures its switches; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const section = {
  key: 'default-models', title: 'Default models', open: true, needs_restart: false,
  programs: [{ program: 'weightroom', restart_control: true, pending_since: null,
    settings: [{ name: 'audio_music_model', program: 'weightroom', id: 'setting-weightroom-audio_music_model', label: 'Music model', show_key: true,
      when: 'now', control: 'select', value: '""', help: '', unit: '', placeholder: '', disabled: false, changed: null, refused: '', pending_since: null,
      choices: [{ value: '""', label: 'First available model' }, { value: '"ace-step"', label: 'ace-step' }] }] }],
};

describe('Audio settings', () => {
  it('is a React page', () => {
    expect(pageFor('/system/audio')).toBe(AudioSettings);
  });

  it('offers the default models, saves a change and lists each node runtime', async () => {
    serve({
      '/api/v1/system/audio': { section, may_restart: false, nodes: [
        { name: 'front', label: 'front', available: true, why: '' }, { name: 'gpu', label: 'gpu', available: false, why: 'not answering' }] },
      'POST /api/v1/settings/weightroom': { saved: ['audio_music_model'] }, '/api/v1/shell': { preferences: {} },
    }, '/system/audio');
    show(AudioSettings);
    const choice = await screen.findByLabelText(/Music model/);
    expect(screen.getByText('front: audio.cpp available')).toBeTruthy();
    expect(screen.getByText('gpu: not answering')).toBeTruthy();
    fireEvent.change(choice, { target: { value: '"ace-step"' } });
    fireEvent.click(screen.getByRole('button', { name: /Save/ }));
    await vi.waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'POST')).toBe(true));
    const post = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'POST');
    expect(String(post?.[1]?.body)).toContain('ace-step');
  });

  it('says when no node answered and no audio service is on', async () => {
    serve({ '/api/v1/system/audio': { section: null, nodes: [], may_restart: false }, '/api/v1/shell': { preferences: {} } }, '/system/audio');
    show(AudioSettings);
    expect(await screen.findByText('No node answered.')).toBeTruthy();
    expect(screen.getByText('No audio services')).toBeTruthy();
  });
});
