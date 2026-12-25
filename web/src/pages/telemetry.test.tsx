import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { linePath, valueRange } from '../components/LineChart';
import { serve, show } from '../test/serve';
import { amount, drawnGroups, identityOf, Telemetry, uptime, type ChartGroup, type Host, type TelemetryPage } from './Telemetry';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); });

const HOST = 'a'.repeat(64);
const gpu = (card: number) => ({ card, model: `GPU card ${card}`, load: card ? 90 : 0, memory_used: (card + 1) * 2 ** 30, memory_total: 8 * 2 ** 30,
  temperature: 40 + card * 20, power: 20, power_limit: 200, fan: null });
const host = (more: Partial<Host> = {}): Host => ({
  identity: HOST, fingerprint: HOST, hostname: 'atlas', machines: ['compute', 'front'], machine_labels: ['compute', 'Control node'],
  label: 'Reporting', fresh: true, age: 1, uptime: 90061, cpu: 35, temperature: 65, ram: 12 * 2 ** 30, ram_total: 32 * 2 ** 30,
  disk_percent: 40, gpus: [gpu(0), gpu(2)], disks: [{ path: '/models', total: 100 * 2 ** 30, free: 60 * 2 ** 30, used: 40 * 2 ** 30 }],
  has_inventory: true, gpu_inventory_known: true, href: `/telemetry/${HOST}`, loaded: [{ model: 'test-model', machine: 'compute', state: 'ready' }],
  models_unknown: false, wake_nodes: ['compute'], disabled_nodes: [], components: [
    { id: 'llama_cpp', kind: 'engines', node: 'compute', name: 'llama.cpp', unit: 'llama_cpp', state: '', label: 'Ready', tone: 'green' }],
  ...more,
});
const sensor = (name: string, title: string, values: (number | null)[], heat: [number, number] | null = null, unit = '%') =>
  ({ name, title, unit, current_value: values[values.length - 1] ?? null, told: values.some((value) => value != null) ? { values, unit, top: 100, heat } : null });
const groups: ChartGroup[] = [
  { id: 'processor', title: 'Processor & memory', charts: [sensor('processor load', 'Processor load', [0, 20, null, 60, 100], [0, 100])] },
  { id: 'gpu-0', title: 'GPU 0', charts: [sensor('GPU 0 load', 'Load', [0, null, 50, null, 100], [0, 100]), sensor('GPU 0 fan', 'Fan', [null, null])] },
  { id: 'gpu-2', title: 'GPU 2', charts: [sensor('GPU 2 load', 'Load', [10, 20, 30, 40, 50], [0, 100]), sensor('GPU 2 fan', 'Fan', [null, null])] },
  { id: 'storage', title: 'Storage', charts: [sensor('memory used on /models', 'Used on /models', [10, 20, 30, 40, 40], [0, 100], ' GB')] },
];
const fleet = (more: Partial<TelemetryPage> = {}): TelemetryPage => ({
  hosts: [host(), host({ identity: 'b'.repeat(64), fingerprint: 'b'.repeat(64), hostname: 'offline', label: 'Offline', fresh: false, cpu: null, href: `/telemetry/${'b'.repeat(64)}`, uptime: null })],
  host: null, summary: { total: 2, reporting: 1, gpus: 4, vram: 32 * 2 ** 30, partial: false, attention: 1 },
  history: null, history_error: null, hours: 1, until: '', poll: 10, snapshot_at: '2026-12-24T12:00:00+00:00', may_wake: true, ...more,
});
const detail = (more: Partial<TelemetryPage> = {}) => fleet({ host: host(), history: { begin: 1_800_000_000, end: 1_800_003_600, step: 720, groups }, ...more });

describe('Telemetry helpers', () => {
  it('reads the host from the address, and words readings as the Jinja page did', () => {
    expect(identityOf(`/telemetry/${HOST}`, '')).toBe(HOST);
    expect(identityOf('/telemetry', '?node=unidentified%3Acompute')).toBe('unidentified:compute');
    expect(identityOf('/telemetry', '')).toBe('');
    expect([amount(0), amount(null), amount(65.4, 'temperature'), amount(12 * 2 ** 30, 'memory')]).toEqual(['0%', '—', '65°', '12.0 GB']);
    expect([uptime(90061), uptime(59), uptime(-1), uptime(null)]).toEqual(['1d 1h 1m', '0m', 'Unknown', 'Unknown']);
  });

  it('adds Compare GPUs before Storage, without heat, and keeps gaps out of the line', () => {
    const drawn = drawnGroups(groups);
    expect(drawn.map((group) => group.id)).toEqual(['processor', 'gpu-0', 'gpu-2', 'compare', 'storage']);
    const compare = drawn[3]!.charts[0]!;
    expect(compare.lines.map((line) => [line.name, line.heat])).toEqual([['GPU 0', null], ['GPU 2', null]]);
    expect(linePath([0, null, 50, null, 100], (index) => index * 10, (value) => value)).toBe('M0.0 0.0 L20.0 50.0 L40.0 100.0');
    expect(valueRange([{ name: 'a', values: [1, 2], top: 8 }])).toEqual([0, 8]);
    expect(valueRange([{ name: 'a', values: [10, 20] }])).toEqual([9, 21]);
  });
});

describe('Telemetry', () => {
  it('shows the fleet: totals, a tile per host with its GPUs, and the host list', async () => {
    serve({ '/api/v1/telemetry': fleet() }, '/telemetry');
    show(Telemetry);
    expect(await screen.findByRole('heading', { name: 'Fleet overview' })).toBeTruthy();
    expect(document.querySelectorAll('#host-grid [data-device]')).toHaveLength(4);
    expect(screen.getAllByRole('link', { name: 'Inspect atlas GPU 2' })[0]!.getAttribute('href')).toBe(`/telemetry/${HOST}?gpu=2`);
    expect(document.getElementById('fleet-totals')!.textContent).toContain('1 / 2');
    expect(within(document.getElementById('host-list')!).getAllByRole('link').map((link) => link.textContent)).toEqual([
      'atlas2 known GPUs · Reporting', 'offline2 known GPUs · Offline']);
    expect(screen.getAllByText('compute · Control node')).toHaveLength(2);
  });

  it('says when no host has registered', async () => {
    serve({ '/api/v1/telemetry': fleet({ hosts: [], summary: { total: 0, reporting: 0, gpus: 0, vram: 0, partial: true, attention: 0 } }) }, '/telemetry');
    show(Telemetry);
    expect(await screen.findByText('No hosts registered')).toBeTruthy();
    expect(screen.getByText('Some inventory unavailable')).toBeTruthy();
  });

  it('opens a host from its address: readings, history tabs, heat, inventory and Wake', async () => {
    const asked = serve({ '/api/v1/telemetry': detail() }, `/telemetry/${HOST}?gpu=2&hours=6`);
    show(Telemetry);
    expect((await screen.findByRole('heading', { name: 'atlas' })).id).toBe('host-title');
    expect(asked.find((one) => one.startsWith('/api/v1/telemetry'))).toBe(`/api/v1/telemetry?identity=${HOST}&hours=6`);
    expect(document.getElementById('host-uptime-value')!.textContent).toBe('1d 1h 1m');
    expect(screen.getByRole('tab', { name: 'GPU 2' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: 'Compare GPUs' })).toBeTruthy();
    expect(document.querySelector('[data-heat]')!.getAttribute('data-heat')).toBe('0,100');
    expect(document.querySelectorAll('[data-line]')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Inspect atlas GPU 2' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Fan' }));
    expect(screen.getByText('No readings were retained for this sensor in this time range.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Load' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Compare GPUs' }));
    expect([...document.querySelectorAll('[data-legend] li')].map((one) => one.textContent)).toEqual(['GPU 0', 'GPU 2']);
    fireEvent.click(screen.getByRole('button', { name: 'Inspect atlas GPU 0' }));
    expect(screen.getByRole('tab', { name: 'GPU 0' }).getAttribute('aria-selected')).toBe('true');
    const inventory = document.getElementById('host-inventory')!;
    expect(inventory.textContent!.indexOf('test-model')).toBeLessThan(inventory.textContent!.indexOf('Device capacity'));
    expect(within(inventory).getByText('llama.cpp · Ready')).toBeTruthy();
    const wake = await within(inventory).findByRole('button', { name: 'Wake compute' });
    await waitFor(() => expect((wake as HTMLButtonElement).disabled).toBe(false));
    const form = wake.closest('form')!;
    expect(form.getAttribute('action')).toBe('/telemetry/nodes/compute/wake');
    expect((form.querySelector('input[name="return_to"]') as HTMLInputElement).value).toBe(`/telemetry/${HOST}?gpu=2&hours=6`);
    expect((within(inventory).getByRole('button', { name: 'Wake front' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('puts the range in the address and moves between hosts with history', async () => {
    serve({ '/api/v1/telemetry': (path: string) => path.includes('b'.repeat(64)) ? detail({ host: fleet().hosts[1]! }) : detail() }, `/telemetry/${HOST}`);
    show(Telemetry);
    await screen.findByRole('heading', { name: 'atlas' });
    fireEvent.change(screen.getByRole('combobox', { name: 'History range' }), { target: { value: '24' } });
    expect(location.search).toBe('?hours=24');
    fireEvent.change(screen.getByLabelText('Hours'), { target: { value: '12' } });
    fireEvent.submit(document.getElementById('history-range')!);
    expect(location.search).toBe('?hours=12');
    fireEvent.click(within(document.getElementById('host-list')!).getByRole('link', { name: /offline/ }));
    expect(location.pathname).toBe(`/telemetry/${'b'.repeat(64)}`);
    expect(await screen.findByRole('heading', { name: 'offline' })).toBeTruthy();
    expect(screen.getByText('Current readings are unknown. Retained history and known device capacity remain available.')).toBeTruthy();
    expect(document.getElementById('host-totals')!.textContent).toContain('—');
  });

  it('keeps the last snapshot when a refresh fails, and says a host is not known', async () => {
    let fail = false;
    serve({ '/api/v1/telemetry': () => fail ? 503 : detail() }, `/telemetry/${HOST}`);
    show(Telemetry);
    await screen.findByRole('heading', { name: 'atlas' });
    fail = true;
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText('Refresh failed. Values shown are from the previous snapshot. Retrying automatically.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'atlas' })).toBeTruthy();
    cleanup();
    serve({ '/api/v1/telemetry': 404 }, `/telemetry/${'f'.repeat(64)}`);
    show(Telemetry);
    expect(await screen.findByText('Refused.')).toBeTruthy();
  });
});
