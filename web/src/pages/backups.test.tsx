import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { BackupPreview } from './BackupPreview';
import { Backups, type BackupNode, type BackupsFound } from './Backups';
import { pageFor } from '../routes';

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const ID = '20261224T010000Z-a1b2c3';
const node = (more: Partial<BackupNode>): BackupNode => ({
  name: 'front', label: 'Control node', archive_root: '/data/backups', error: '', protection: { ready: true }, last_verified: null,
  inventory: [{ kind: 'Accounts', engine: 'sqlite', bindings: ['weightroom.accounts'], source: 'data/accounts.db', status: 'included', size: 3 * 2 ** 20 }], ...more,
});
const found = (more: Partial<BackupsFound> = {}): BackupsFound => ({
  nodes: [node({ last_verified: { id: ID, created_at: 1798160400 } }), node({ name: 'compute', label: 'compute', protection: { ready: false, reason: 'Backup encryption is not configured.' }, inventory: [] })],
  backups: [{ id: ID, created_at: 1798160400, node: 'front', node_label: 'Control node', verification: { state: 'verified' }, archive_size: 2 ** 20, payload_size: 4 * 2 ** 20 }],
  retention: 10, jobs: [], ...more,
});
const posts = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST').map(([url, init]) => [String(url), JSON.parse(String(init?.body))]);

describe('Backups', () => {
  it('are React pages', () => {
    expect(pageFor('/backups')).toBe(Backups);
    expect(pageFor(`/backups/${ID}`)).toBe(BackupPreview);
    expect(pageFor('/backups/not-an-id')).toBeNull();
  });

  it('backs up the ready nodes and reports the finished job', async () => {
    let jobs: BackupsFound['jobs'] = [];
    serve({ '/api/v1/backups': () => found({ jobs }), 'POST /api/v1/backups': { id: 'job1', said: 'Backup started. This page updates when it finishes, and you get a notice.' },
      '/api/v1/shell': { preferences: {} } }, '/backups');
    show(Backups);
    const compute = await screen.findByRole('checkbox', { name: /compute · needs setup/ }) as HTMLInputElement;
    expect(compute.disabled).toBe(true);
    jobs = [{ id: 'job1', by: 'jordan', started: 1798160400, finished: null, failed: false, message: '', nodes: [{ name: 'front', state: 'running', why: '' }] }];
    fireEvent.click(screen.getByRole('button', { name: 'Back up selected nodes' }));
    expect(await screen.findByText(/Backup started/)).toBeTruthy();
    expect(posts()[0]).toEqual(['/api/v1/backups', { nodes: ['front'] }]);
    expect(await screen.findByText('Running…')).toBeTruthy();
    jobs = [{ ...jobs[0], finished: 1798160460, message: 'Verified backups: front.', nodes: [{ name: 'front', state: 'verified', why: '' }] }];
    expect(await screen.findByText('Verified backups: front.', {}, { timeout: 5000 })).toBeTruthy();
  }, 10000);

  it('narrows to one node and saves retention', async () => {
    serve({ '/api/v1/backups': found(), 'POST /api/v1/backups/retention': { said: 'Retention saved. It is applied after each successful backup.' },
      '/api/v1/shell': { preferences: {} } }, '/backups?node=compute');
    show(Backups);
    expect(await screen.findByText('Backup encryption is not configured.')).toBeTruthy();
    expect(screen.getByText('No backups on the selected nodes.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Back up Control node' })).toBeNull();
    fireEvent.click(screen.getByRole('link', { name: 'All nodes' }));
    expect(location.search).toBe('');
    const archives = screen.getByRole('table', { name: 'Recovery archives' });
    expect(within(archives).getByRole('link', { name: 'Restore preview' }).getAttribute('href')).toBe(`/backups/${ID}?node=front`);
    fireEvent.change(screen.getByLabelText('Backups to keep per node'), { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save retention' }));
    expect(await screen.findByText(/Retention saved/)).toBeTruthy();
    expect(posts()[0]).toEqual(['/api/v1/backups/retention', { retention: '4' }]);
  });

  it('previews a backup on its owning node', async () => {
    const asked = serve({ [`/api/v1/backups/${ID}`]: { protection: { encrypted: true }, verification: { state: 'verified', counts: { users: 3 } }, services_to_stop: ['loadcoach.service'],
      files: [{ source: 'data/loadcoach.db', kind: 'database', size: 2 ** 20, sha256: 'a'.repeat(64) }] }, '/api/v1/shell': { preferences: {} } }, `/backups/${ID}?node=compute`);
    show(BackupPreview);
    expect(await screen.findByText('loadcoach.service')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'compute' })).toBeTruthy();
    expect(screen.getByText('aaaaaaaaaaaa…')).toBeTruthy();
    expect(asked).toContain(`/api/v1/backups/${ID}?node=compute`);
  });
});
