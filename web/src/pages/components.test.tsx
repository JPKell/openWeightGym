import { cleanup, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { Components, type ComponentsPage } from './Components';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const service = (id: string, label: string, installed: boolean, more = {}) => ({ id, label, installed, state: installed ? 'running' : null, version: installed ? 'v1 (<b>)' : null, ...more });
const engine = (id: string, label: string, installed: boolean) => ({ id, label, installed, available: installed, enabled: true });

const page = (more: Partial<ComponentsPage> = {}): ComponentsPage => ({
  nodes: [
    { name: 'front', state: 'ready', state_words: 'available', hostname: 'k-srv', answering: true,
      receipt: { topology: 'front', mode: 'user', installed: '2026-12-01T00:00:00Z', services: 'turnstile,voice' },
      services: [service('turnstile', 'API gateway', true), service('voice', 'Voice', false), service('loadcoach', 'Model runner', true)],
      engines: [engine('llama', 'llama.cpp', false)] },
    { name: 'gpu-box', state: 'sleeping', state_words: 'asleep', answering: false, why: 'gpu-box is asleep; nothing was asked.' },
  ],
  services: [service('turnstile', 'API gateway', false), service('loadcoach', 'Model runner', false)],
  engines: [engine('llama', 'llama.cpp', false)],
  may_restart: true, control_restarts: ['weightroom', 'turnstile', 'toollocker', 'voice-gateway'], ...more,
});

describe('Components', () => {
  it('lists every service on every machine, with restarts only where Weight Room may restart them', async () => {
    serve({ '/api/v1/components': page() }, '/system/components');
    show(Components);
    const front = await screen.findByRole('article', { name: 'Control node' });
    const services = within(front).getByRole('table', { name: 'Control node services' });
    expect(services.textContent).toContain('2 of 3 installed');
    expect(services.textContent).toContain('Version: v1 (<b>)');
    expect(services.textContent).toContain('The install receipt lists it, but systemd has no unit for it.');  // voice
    expect(within(front).getByRole('button', { name: 'Restart turnstile' })).toBeTruthy();
    expect(within(front).queryByRole('button', { name: 'Restart loadcoach' })).toBeNull();  // not one the control node restarts
    expect(front.textContent).toContain('Installed as Control node, user mode, 2026-12-01');
  });

  it("shows a machine that did not answer as unknown, with why, and offers no restart there", async () => {
    serve({ '/api/v1/components': page() }, '/system/components');
    show(Components);
    const asleep = await screen.findByRole('article', { name: 'gpu-box' });
    expect(within(asleep).getByText('asleep')).toBeTruthy();
    expect(within(asleep).getByText('gpu-box is asleep; nothing was asked.')).toBeTruthy();
    expect(within(asleep).getAllByText('Unknown')).toHaveLength(3);
    expect(within(asleep).queryByRole('button')).toBeNull();
  });

  it('shows the answer of a restart from the address, and no restarts without restart-services', async () => {
    serve({ '/api/v1/components': page({ may_restart: false }) }, '/system/components?said=Asked%20turnstile%20to%20restart.');
    show(Components);
    expect(await screen.findByText('Asked turnstile to restart.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Restart/ })).toBeNull();
  });
});
