import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pageFor } from '../routes';
import { serve, show } from '../test/serve';
import { PluginLogs } from './PluginLogs';
import { Plugins } from './Plugins';

// Radix measures its switches; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const instance = {
  plugin: { id: 'hermes', name: 'Hermes Agent', capabilities: ['health', 'models', 'restart'] }, instance: 'offline',
  url: 'http://127.0.0.1:1', enabled: true, sensitivity: 'normal', revision: 2, applied_revision: 1, restart_required: false, error: '',
  health: { enabled: false, interval: 30, allow_start: false, allow_restart: true, auto_start: false, auto_restart: false },
  health_result: null, health_checked_at: null, levels: ['normal', 'sensitive', 'restricted'],
  fields: [{ key: 'cli', schema: { type: 'string', description: 'The command.' }, value: 'hermes' }, { key: 'quiet', schema: { type: 'boolean' }, value: false }],
  models: [{ profile: 'gandalf', label: 'Gandalf', alias: 'hermes:gandalf', enabled: false, available: true }],
};

describe('Plugins', () => {
  it('answers the directory, a plugin and an instance, and leaves Adaptor activity to Plugin logs', () => {
    expect(pageFor('/plugins')).toBe(Plugins);
    expect(pageFor('/plugins/hermes')).toBe(Plugins);
    expect(pageFor('/plugins/hermes/instances/new')).toBe(Plugins);
    expect(pageFor('/plugins/activity')).toBe(PluginLogs);
    expect(pageFor('/plugins/Hermes')).toBe(null);
  });

  it('lists the folders, an invalid one with why', async () => {
    serve({ '/api/v1/plugins': { synchronized_at: null, plugins: [
      { id: 'hermes', name: 'Hermes Agent', valid: true, enabled: true, version: '1.0', instances: 1, capabilities: ['health', 'models'], error: '' },
      { id: 'broken', name: 'broken', valid: false, enabled: false, version: '', instances: 0, capabilities: [], error: 'manifest.json is not JSON' }] },
    '/api/v1/shell': { preferences: {} } }, '/plugins');
    show(Plugins);
    expect(await screen.findByText('Version 1.0 · 1 instance · health, models')).toBeTruthy();
    expect(screen.getByText('manifest.json is not JSON')).toBeTruthy();
    expect(screen.getByText(/Not synchronized yet/)).toBeTruthy();
  });

  it('saves an instance with what was typed, and a model by its profile', async () => {
    serve({ '/api/v1/plugins/hermes/instances/offline': instance, 'POST /api/v1/plugins/hermes/instances/offline': { said: 'Saved locally and applied by the adapter.', instance: 'offline' },
      '/api/v1/shell': { preferences: {} } }, '/plugins/hermes/instances/offline');
    show(Plugins);
    expect(await screen.findByText(/desired 2/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('cli'), { target: { value: 'hermes-next' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'quiet' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await screen.findByText('Saved locally and applied by the adapter.');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Enabled' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save model' }));
    await vi.waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST').length).toBe(2));
    const [save, model] = vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(String(init?.body)));
    expect(save).toEqual({ do: 'save', instance: '', url: 'http://127.0.0.1:1', enabled: true, sensitivity: 'normal',
      settings: { cli: 'hermes-next', quiet: true }, health: instance.health });
    expect(model).toEqual({ do: 'model', profile: 'gandalf', alias: 'hermes:gandalf', enabled: true });
    expect(screen.queryByRole('button', { name: 'Start service' })).toBe(null);
    expect(screen.getByRole('button', { name: 'Restart service' })).toBeTruthy();
  });
});
