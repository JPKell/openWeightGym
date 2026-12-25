import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pageFor } from '../routes';
import { serve, show } from '../test/serve';
import { MachineSettings, type MachineSettingsFound } from './MachineSettings';

// Radix measures its switches; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
afterEach(() => { cleanup(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); });

const value = (name: string, more = {}) => ({ name, label: name, tier: 'Needs restart', file: '"x"', source: 'settings/weightroom.toml', override: null,
  default: '"x"', differs: false, retired: false, derived: false, deprecated: false, pending_since: null, changed: false, ...more });
const found = (more: Partial<MachineSettingsFound> = {}): MachineSettingsFound => ({
  nodes: ['front', 'atlas'], machine: 'front', problem: '',
  programs: [{ program: 'turnstile', seen: null, settings: [value('host', { differs: true, changed: true, default: '"0.0.0.0"' }), value('ports')] },
    { program: 'weightroom', seen: null, settings: [value('compute', { retired: true })] }], ...more,
});

describe('Machine configuration', () => {
  it('is the page served at /settings/machine', () => {
    expect(pageFor('/settings/machine')).toBe(MachineSettings);
  });

  it('shows each node read-only and keeps the node in the address', async () => {
    const asked = serve({ '/api/v1/settings/machine': found() }, '/settings/machine');
    show(MachineSettings);
    expect(await screen.findByRole('table', { name: 'turnstile file values' })).toBeTruthy();
    expect(screen.getByText('Retired · ignored')).toBeTruthy();
    expect(document.querySelectorAll('input[name^="value-"]')).toHaveLength(0);
    fireEvent.change(screen.getByLabelText('Filter node'), { target: { value: 'atlas' } });
    await waitFor(() => expect(location.search).toBe('?machine=atlas'));
    await waitFor(() => expect(asked).toContain('/api/v1/settings/machine?machine=atlas'));
  });

  it('narrows the values by search and Changed only, and says when nothing matches', async () => {
    serve({ '/api/v1/settings/machine': found() }, '/settings/machine?q=host');
    show(MachineSettings);
    const table = await screen.findByRole('table', { name: 'turnstile file values' });
    expect(within(table).getAllByText('host')[0].closest('tr')?.hidden).toBe(false);
    expect(within(table).getAllByText('ports')[0].closest('tr')?.hidden).toBe(true);
    expect(screen.queryByRole('table', { name: 'weightroom file values' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Find a setting'), { target: { value: 'nothing-like-it' } });
    expect(await screen.findByText(/No matching settings/)).toBeTruthy();
  });

  it('says when the node is not answering', async () => {
    serve({ '/api/v1/settings/machine': found({ problem: 'This node is not answering. Retained configuration may be out of date.' }) }, '/settings/machine');
    show(MachineSettings);
    expect(await screen.findByText(/This node is not answering/)).toBeTruthy();
  });
});
