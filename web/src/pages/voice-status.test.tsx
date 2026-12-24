import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { VoiceStatus, type VoiceStatusPage } from './VoiceStatus';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); });

const way = (key: string, name: string, can: boolean, reason: string) => ({
  key, name, can_start: can, reason, fix: key === 'telephone' ? '/system/voice/telephone' : '/system/voice',
  configured: can, listening: true, last_success_at: can ? '2026-12-24T09:13:00Z' : null, last_rejection: null,
});

const status = (more: Partial<VoiceStatusPage> = {}): VoiceStatusPage => ({
  problem: '',
  entries: [way('browser', 'Browser', true, 'Ready'), way('desktop', 'Desktop', true, 'Ready'),
    way('telephone', 'Phone', false, 'Telephone is off.'), way('hermes', 'Hermes', false, 'Not configured.')],
  timings: [{ source: 'desktop', mode: 'direct', profile: 'default', model: '<script>private()</script>', revision: 'r1',
    basis: 'Input end received', label: 'End of speech → first audio', count: 1,
    cells: [{ value: 3200, target: 2500, within: false }, { value: 3200, target: 3000, within: false }] }],
  calls: [{ id: 'call123', source: 'desktop', number: null, account: 'pat', mode: 'direct', profile: 'default', model: 'small', duration_seconds: 20, turns: 3, state: 'speaking' }],
  numbers: [], profiles: { default: { recognition: true, synthesis: true, model: true, can_start: true, reason: null } },
  latency: { count: 1, recent: [{ at: '2026-12-24T09:13:00Z', session: 'safe-session-long', turn: 1, source: 'desktop', mode: 'direct', basis: 'Input end received', values: { end_to_audio_seconds: 3.2 } }] },
  version: { commit: 'f'.repeat(40), uptime_seconds: 10 }, recordings: { source: 'Cached', revision: 'r1' }, ...more,
});

describe('Voice status', () => {
  it('shows each way in, latency against its reference and recent turns, with recorded text kept as text', async () => {
    serve({ '/api/v1/voice/status': status(), '/api/v1/shell': { preferences: { timezone: 'UTC', clock: '24' } } }, '/system/voice/status');
    show(VoiceStatus);
    const latency = await screen.findByRole('table', { name: 'Voice latency percentiles' });
    expect(latency.textContent).toContain('Over target ≤2500');
    expect(latency.textContent).toContain('<script>private()</script>');
    expect(document.querySelector('#voice-latency script')).toBeNull();
    expect(screen.getByRole('table', { name: 'Recent voice timings' }).textContent).toContain('3200');
    const ways = screen.getByRole('table', { name: 'Voice entry readiness' });
    expect(within(ways).getByText('Telephone is off.')).toBeTruthy();
    expect(screen.getByText(/journalctl --user -u voice-gateway/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Status' }).getAttribute('aria-current')).toBe('page');
  });

  it('opens the chosen way in from the address and keeps the choice there', async () => {
    serve({ '/api/v1/voice/status': status() }, '/system/voice/status?way=telephone');
    show(VoiceStatus);
    expect(await screen.findByRole('region', { name: 'Phone details' })).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: 'Hermes' }));
    expect(await screen.findByRole('region', { name: 'Hermes details' })).toBeTruthy();
    expect(location.search).toBe('?way=hermes');
  });

  it('ends a call only on the second click and says what happened', async () => {
    const asked = serve({ '/api/v1/voice/status': status(), 'POST /api/v1/voice/calls/call123/end': { message: 'Call ended.' } }, '/system/voice/status');
    show(VoiceStatus);
    const button = await screen.findByRole('button', { name: 'End the desktop call' });
    fireEvent.click(button);
    expect(asked.some((one) => one.startsWith('POST'))).toBe(false);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /End this voice call/ })); });
    await waitFor(() => expect(screen.getByText('Call ended.')).toBeTruthy());
    expect(asked).toContain('POST /api/v1/voice/calls/call123/end');
  });

  it('says when the gateway does not answer, without claiming any way is ready', async () => {
    serve({ '/api/v1/voice/status': status({ problem: 'Voice gateway is not answering.', calls: [],
      entries: [way('browser', 'Browser', false, 'Gateway is not answering.')], timings: [], profiles: {} }) }, '/system/voice/status');
    show(VoiceStatus);
    expect(await screen.findByText('Voice gateway is not answering.')).toBeTruthy();
    expect(screen.getAllByText('Gateway is not answering.').length).toBeGreaterThan(0);
    expect(screen.queryByText('Ready')).toBeNull();
    expect(screen.getByText('No timings reported. Complete a voice turn, then this view will update automatically.')).toBeTruthy();
  });
});
