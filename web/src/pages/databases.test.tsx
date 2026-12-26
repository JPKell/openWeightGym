import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { Databases, size, visible, type Database, type Snapshot } from './Databases';
import { pageFor } from '../routes';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); });

const db = (more: Partial<Database> = {}): Database => ({
  key: 'k1', id: 'chat.db', name: 'chat.db', owner: 'weightroom', machine: 'front', engine: 'SQLite', consumers: [{ machine: 'front' }],
  bindings: ['weightroom.chat'], path: '/data/chat.db', table_count: 3, records: 12, size: 4096, error: null,
  backup: { state: 'fresh', age_seconds: 7200 }, detail_url: '/databases/front/chat.db/details', dump_url: '/databases/front/chat.db/dump', ...more,
});
const snapshot = (more: Partial<Snapshot> = {}): Snapshot => ({
  databases: [db(), db({ key: 'k2', id: 'spotter.db', name: 'spotter.db', owner: 'spotter', machine: 'cpu', consumers: [{ machine: 'cpu' }],
    bindings: ['spotter.history'], engine: 'PostgreSQL', records_estimated: true, size: 3 * 1024 ** 3 })],
  discovered: [db({ key: 'k3', name: 'old.db', path: '/data/old.db' })],
  nodes: [{ name: 'front', answering: true, tools: { sqlite3: { available: true } } }, { name: 'cpu', answering: true, tools: {} }],
  store_health: [{ machine: 'front', name: 'chat', display_name: '/data/chat.db', engine: 'sqlite', services: ['weightroom'], bindings: ['weightroom.chat'],
    state: 'reachable', latency_ms: 2, facts: { server_version: '3.45' }, backup: { state: 'stale', age_seconds: null } }],
  inventory_error: '', checked_at: 1798200000, complete: true, ...more,
});
const pages = (more: Record<string, unknown> = {}) => ({
  '/api/v1/databases/snapshot': snapshot(), '/api/v1/databases/migrations': { profiles: ['core'], reports: [] },
  '/api/v1/databases/jobs': { jobs: [] }, ...more,
});

describe('Databases', () => {
  it('is the page served at /databases', () => {
    expect(pageFor('/databases')).toBe(Databases);
  });

  it('filters by node, engine and search', () => {
    const all = snapshot().databases;
    expect(visible(all, '', 'cpu', 'all').map((row) => row.key)).toEqual(['k2']);
    expect(visible(all, 'WEIGHTROOM.CHAT', 'all', 'all').map((row) => row.key)).toEqual(['k1']);
    expect(visible(all, '', 'all', 'PostgreSQL').map((row) => row.key)).toEqual(['k2']);
    expect(size(3 * 1024 ** 3)).toBe('3.00 GiB');
    expect(size(null)).toBe('Unknown');
  });

  it('shows the inventory, totals, store health and migration profiles', async () => {
    serve(pages(), '/databases');
    show(Databases);
    const table = await screen.findByRole('table', { name: 'Databases' });
    expect(within(table).getAllByRole('row')).toHaveLength(3);
    expect(within(table).getByText('≈ 12')).toBeTruthy();
    expect(within(table).getAllByText('2.0h · fresh backup')).toHaveLength(2);
    expect(screen.getByText('1 / 1')).toBeTruthy();
    expect(screen.getByRole('table', { name: 'Store health and backup age' })).toBeTruthy();
    expect(screen.getByText('No matching verified archive is recorded.')).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Check and preview' })).toBeTruthy();
    expect(within(screen.getByRole('table', { name: 'Discovered databases' })).getByText('/data/old.db')).toBeTruthy();
    expect(await screen.findByText('No database operations recorded for your account.')).toBeTruthy();
  });

  it('previews a migration profile and starts it with the reviewed approval', async () => {
    const preview = {
      binding: 'loadcoach.core', source_engine: 'sqlite', target_engine: 'postgresql', source_version: '3', target_version: '16',
      free_bytes: 2 * 1024 ** 3, required_bytes: 1024 ** 3, server_space: null, tables: 6, chain_checked: 4, artifacts: 0,
      views: [{ host: 'compute', configurations: [{ path: '/settings/loadcoach.toml', bindings: ['loadcoach.core'], toml: 'dsn_file = "/private/core.dsn"' }] }],
      hosts: [{ host: 'compute', active: ['loadcoach', 'toollocker'] }], approval: 'reviewed',
    };
    const asked = serve(pages({ 'POST /api/v1/databases/migrations/core/preview': { preview } }), '/databases');
    show(Databases);
    fireEvent.click(await screen.findByRole('button', { name: 'Check and preview' }));
    const shown = await screen.findByRole('region', { name: 'Migrate database · core' });
    expect(asked).toContain('POST /api/v1/databases/migrations/core/preview');
    expect(within(shown).getByText('dsn_file = "/private/core.dsn"')).toBeTruthy();
    expect(within(shown).getByText('Compute: loadcoach, toollocker')).toBeTruthy();
    const start = within(shown).getByRole('button', { name: 'Start reviewed migration' });
    const form = start.closest('form')!;
    expect(form.getAttribute('action')).toBe('/databases/migrations/core/start');
    expect(form.querySelector<HTMLInputElement>('[name="approval"]')!.value).toBe('reviewed');
  });

  it('says why a migration preflight failed', async () => {
    serve(pages({ 'POST /api/v1/databases/migrations/core/preview': 400 }), '/databases');
    show(Databases);
    fireEvent.click(await screen.findByRole('button', { name: 'Check and preview' }));
    expect(await screen.findByText('Refused.')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Migrate database · core' })).toBeNull();
  });

  it('keeps the filters in the address and selects across them', async () => {
    serve(pages(), '/databases');
    show(Databases);
    fireEvent.change(await screen.findByLabelText('Filter by node'), { target: { value: 'cpu' } });
    await waitFor(() => expect(location.search).toBe('?node=cpu'));
    fireEvent.click(screen.getByLabelText('Select spotter.db on cpu'));
    fireEvent.change(screen.getByLabelText('Filter by node'), { target: { value: 'all' } });
    expect(await screen.findByText('1 selected across all filters')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Dump selected' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('loads a database\u2019s tables when it is expanded', async () => {
    const asked = serve(pages({ '/databases/front/chat.db/details': { engine: 'SQLite', dump_method: 'sqlite3 .dump', size: 4096, main_size: 4096, free: 0,
      tables: [{ name: 'conversations', records: 7, size: 2048, indexes: 1 }] } }), '/databases');
    show(Databases);
    fireEvent.click(await screen.findByRole('button', { name: 'Show tables for chat.db on Control node' }));
    const tables = await screen.findByRole('table', { name: 'Tables in chat.db on Control node' });
    expect(within(tables).getByText('7')).toBeTruthy();
    expect(within(tables).getByRole('link', { name: 'Dump SQL' }).getAttribute('href')).toBe('/databases/front/chat.db/dump?table=conversations');
    expect(asked).toContain('/databases/front/chat.db/details');
  });

  it('warns when the inventory is incomplete and asks twice before a partial export', async () => {
    serve(pages({ '/api/v1/databases/snapshot': snapshot({ complete: false, inventory_error: 'gpu3 is not answering.' }),
      'POST /api/v1/databases/export': { id: 'job-1' } }), '/databases');
    show(Databases);
    expect(await screen.findAllByText('gpu3 is not answering.')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Dump all databases' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start partial export' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Export reachable databases only?' }));
    expect(await screen.findByText('Export job job-1 started.')).toBeTruthy();
  });

  it('shows a refusal', async () => {
    serve({ '/api/v1/databases/snapshot': 403 }, '/databases');
    show(Databases);
    expect(await screen.findByText('Refused.')).toBeTruthy();
  });
});
