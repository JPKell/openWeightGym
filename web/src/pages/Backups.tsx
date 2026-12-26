import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Badge, Button, Card, Input, PageHeader, Skeleton } from '@jpkell/ui';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { shellQuery } from '../api';
import { Labelled } from '../components/Labelled';
import { ButtonLink, Pills } from '../components/links';
import { Table, Td, Tr } from '../components/Table';
import { useAddressState } from '../hooks/address';
import { isoOf, size } from '../format';
import { formatInstant, type TimePreferences } from '../time';
import { More } from './settings/SettingField';

export interface InventoryRow { kind: string; engine?: string; bindings?: string[]; source?: string; status: string; reason?: string; error?: string; size?: number }
export interface Backup {
  id: string; created_at?: number; node: string; node_label: string; verification: { state: string }; archive_size?: number; payload_size?: number;
}
export interface BackupNode {
  name: string; label: string; inventory: InventoryRow[]; archive_root: string; error: string;
  protection: { ready: boolean; reason?: string }; last_verified: { id: string; created_at: number } | null;
}
export interface BackupJob { id: string; by: string; started: number; finished: number | null; failed: boolean; message: string; nodes: { name: string; state: string; why: string }[] }
/** `GET /api/v1/backups` (`backups_api` in `weightroom/app.py`). */
export interface BackupsFound { nodes: BackupNode[]; backups: Backup[]; retention: number; jobs: BackupJob[] }

const failure = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);
const at = (seconds: number | null | undefined, preferences: TimePreferences) => (seconds == null ? '—' : formatInstant(isoOf(seconds), preferences));
const nodeName = (name: string) => (name === 'front' ? 'Control node' : name);
const preview = (id: string, node: string) => `/backups/${encodeURIComponent(id)}?node=${encodeURIComponent(node)}`;

/**
 * Backup and restore (System → Backups): every node's own encrypted recovery archives, manual backups that run in the
 * background (polled while one runs), the retention limit, and each node's recovery inventory. `node` in the address
 * narrows the archives and node cards to one node.
 */
export function Backups() {
  const queryClient = useQueryClient();
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const [node, setNode] = useAddressState('node', '');
  const [watched, setWatched] = useState<string[]>([]);
  const found = useQuery({
    queryKey: ['backups'], queryFn: () => apiFetch<BackupsFound>('/api/v1/backups'), placeholderData: keepPreviousData,
    refetchInterval: (query) => (query.state.data?.jobs.some((job) => job.finished === null) ? 3000 : false),
  });
  const [said, setSaid] = useState<{ text: string; failed: boolean } | null>(null);
  const [chosen, setChosen] = useState<string[] | null>(null);
  const [retention, setRetention] = useState<string | null>(null);
  const data = found.data;

  // A job this tab started has finished: say how it went, once.
  useEffect(() => {
    const mine = data?.jobs.filter((job) => watched.includes(job.id)) ?? [];
    if (!mine.length || mine.some((job) => job.finished === null)) return;
    setWatched([]);
    setSaid({ text: mine.map((job) => job.message).join(' '), failed: mine.some((job) => job.failed) });
  }, [data, watched]);

  const ready = data?.nodes.filter((one) => one.protection.ready).map((one) => one.name) ?? [];
  const selected = chosen ?? ready;
  const start = async (nodes: string[]) => {
    try {
      const answer = await apiFetch<{ id: string; said: string }>('/api/v1/backups', { method: 'POST', json: { nodes } });
      setWatched((ids) => [...ids, answer.id]);
      setSaid({ text: answer.said, failed: false });
      await queryClient.invalidateQueries({ queryKey: ['backups'] });
    } catch (error) {
      setSaid({ text: failure(error, 'The backup could not be started. Try again.'), failed: true });
    }
  };
  const saveRetention = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    try {
      const answer = await apiFetch<{ said: string }>('/api/v1/backups/retention', { method: 'POST', json: { retention: retention ?? String(data?.retention ?? '') } });
      setRetention(null);
      setSaid({ text: answer.said, failed: false });
      await queryClient.invalidateQueries({ queryKey: ['backups'] });
    } catch (error) {
      setSaid({ text: failure(error, 'Retention could not be saved. Try again.'), failed: true });
    }
  };

  const shownBackups = data?.backups.filter((one) => !node || one.node === node) ?? [];
  const running = data?.jobs.filter((job) => job.finished === null) ?? [];
  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-4">
      <PageHeader title="Backup and restore" description="Each node keeps its own encrypted backups. Choose the nodes to protect and inspect their recovery archives." />
      <div id="backup-said" role="status" aria-live="polite">{said && <Alert tone={said.failed ? 'danger' : 'success'} title={said.text} />}</div>
      {found.isError && <Alert tone="danger" title={failure(found.error, 'Backups could not be loaded. Try again.')} />}
      {found.isPending && <Skeleton lines={8} />}
      {data && (
        <>
          <Pills label="Backup nodes" items={[{ label: 'All nodes', href: '/backups', current: !node, go: () => setNode('') },
            ...data.nodes.map((one) => ({ label: one.label, href: `/backups?node=${encodeURIComponent(one.name)}`, current: node === one.name, go: () => setNode(one.name) }))]} />
          {data.jobs.length > 0 && (
            <Card title="Backup jobs">
              <div id="backup-jobs">
                <p className="mt-0 text-sm text-text-muted">Running now and finished since the console last started.</p>
                {running.length > 0 && <p className="mt-0 text-sm text-text-muted">{running.length} running. This page updates when {running.length === 1 ? 'it finishes' : 'they finish'}, and a notice is sent.</p>}
                <Table label="Backup jobs" empty="No backup jobs." head={['Started', 'Nodes', 'Started by', 'Result']}>
                  {data.jobs.map((job) => (
                    <Tr key={job.id} data-backup-job={job.id}>
                      <Td><code>{job.id}</code><div className="text-sm text-text-muted">{at(job.started, preferences)}</div></Td>
                      <Td>{job.nodes.map((one) => (
                        <div key={one.name}>{nodeName(one.name)} <Badge tone={one.state === 'verified' ? 'success' : one.state === 'failed' ? 'danger' : 'highlight'}>{one.state}</Badge>
                          {one.why && <div className="text-sm text-text-muted">{one.why}</div>}</div>
                      ))}</Td>
                      <Td>{job.by}</Td>
                      <Td>{job.finished === null ? 'Running…' : <>{job.failed ? 'Failed' : 'Verified'}<div className="text-sm text-text-muted">{at(job.finished, preferences)}</div></>}</Td>
                    </Tr>
                  ))}
                </Table>
              </div>
            </Card>
          )}
          <Card title="Create backups">
            <form onSubmit={(event) => { event.preventDefault(); void start(selected); }}>
              <fieldset className="m-0 border-0 p-0">
                <legend className="mb-2 text-sm font-semibold">Nodes to back up</legend>
                <div className="mb-3 flex flex-wrap gap-4">
                  {data.nodes.map((one) => (
                    <label key={one.name} className="flex items-center gap-2">
                      <input type="checkbox" name="node" value={one.name} disabled={!one.protection.ready} checked={one.protection.ready && selected.includes(one.name)}
                        onChange={(event) => setChosen(event.target.checked ? [...selected, one.name] : selected.filter((name) => name !== one.name))} />
                      <span>{one.label}{!one.protection.ready && ' · needs setup'}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <Button type="submit" variant="primary" disabled={!ready.length || !selected.length}>Back up selected nodes</Button>
              <p className="mt-2 mb-0 text-sm text-text-muted">Each selected node is checked independently, in the background: a large store takes minutes. Successful backups are kept if another node fails.</p>
            </form>
            <form className="mt-4 flex flex-wrap items-end gap-2" onSubmit={(event) => void saveRetention(event)}>
              <Labelled id="retention" label="Backups to keep per node" className="min-w-48 flex-1">
                <Input id="retention" name="retention" type="number" min={0} max={100} step={1} required value={retention ?? String(data.retention)} onChange={(event) => setRetention(event.target.value)} />
              </Labelled>
              <Button type="submit">Save retention</Button>
            </form>
            <p className="mt-2 mb-0 text-sm text-text-muted">Zero keeps every backup. Rotation follows a successful backup on that node.</p>
          </Card>
          <Card title="Recovery archives">
            <Table label="Recovery archives" empty="No backups on the selected nodes." head={['Created', 'Node', 'Verification', 'Archive / data', <span className="sr-only">Actions</span>]}>
              {shownBackups.map((one) => (
                <Tr key={`${one.node}-${one.id}`}>
                  <Td><code>{one.id}</code><div className="text-sm text-text-muted">{at(one.created_at, preferences)}</div></Td>
                  <Td>{one.node_label}</Td>
                  <Td>{one.verification.state}{one.verification.state === 'legacy-unencrypted' && <div className="text-sm text-danger">Protect or retire this plaintext archive.</div>}</Td>
                  <Td>{size(one.archive_size)}<div className="text-sm text-text-muted">{size(one.payload_size)} before compression</div></Td>
                  <Td><ButtonLink href={preview(one.id, one.node)}>Restore preview</ButtonLink></Td>
                </Tr>
              ))}
            </Table>
          </Card>
          <div className="grid gap-4 lg:grid-cols-2">
            {data.nodes.filter((one) => !node || one.name === node).map((one) => (
              <Card key={one.name} title={one.label}>
                <div data-backup-node={one.name}>
                  {one.error ? <Alert tone="warning" title={one.error} /> : !one.protection.ready && (
                    <Alert tone="warning" title={one.protection.reason ?? 'Recovery encryption is not set up.'}><a href="/docs/data/backups#setup">Set up recovery encryption</a></Alert>
                  )}
                  <p className="text-sm"><span className="text-text-muted">Last verified backup:</span>{' '}
                    {one.last_verified ? <>{at(one.last_verified.created_at, preferences)} · <a href={preview(one.last_verified.id, one.name)}>Restore preview</a></> : 'No verified backup yet'}</p>
                  {one.protection.ready && <div className="mb-3"><Button onClick={() => void start([one.name])}>Back up {one.label}</Button></div>}
                  <More summary="Recovery inventory">
                    {one.archive_root && <p>Archives: <code>{one.archive_root}</code></p>}
                    <Table label={`${one.label} recovery inventory`} empty="Inventory unavailable." head={['Data', 'Source', 'Status', 'Size']}>
                      {one.inventory.map((row, index) => (
                        <Tr key={index}>
                          <Td>{row.kind}{row.engine && <div className="text-sm text-text-muted">{row.engine}{row.bindings?.length ? ` · ${row.bindings.join(', ')}` : ''}</div>}</Td>
                          <Td><code>{row.source || 'Not recorded'}</code></Td>
                          <Td>{row.status}{(row.reason || row.error) && <div className="text-sm text-text-muted">{row.reason || row.error}</div>}</Td>
                          <Td>{row.status === 'included' ? size(row.size) : '—'}</Td>
                        </Tr>
                      ))}
                    </Table>
                  </More>
                </div>
              </Card>
            ))}
          </div>
          <Card title="Keep identities through a clean reinstall">
            <p className="mt-0">For a planned reinstall, <code>suite-identity</code> creates a separate passphrase-encrypted bundle containing accounts, authenticator secrets, service credentials and configuration. Treat it as a master credential backup; use a unique randomly generated passphrase and keep it separately from the bundle.</p>
            <p className="mb-0">Stop participating services before export or import. Imports preview changes first and refuse different existing accounts. After a suspected compromise, replace credentials and re-enroll authenticators. <a href="/docs/data/backups#identities">Identity recovery precautions</a></p>
          </Card>
          <Card title="Key and archive protection">
            <p className="mt-0">New archives use authenticated age encryption with public recovery recipients. Keep private recovery keys separately from the servers. Archive files are owner-only and have no browser download endpoint. Older plaintext archives remain unencrypted until you protect or retire them.</p>
            <p>Backups include password verifiers, authenticator secrets and private histories. Separate key folders, environment files, runtime CLI tokens and the cookie-signing secret are excluded; recover those separately. Model weights are excluded.</p>
            <p className="mb-0">Keep an encrypted offline or immutable offsite copy and test recovery with the saved private key. Local encryption cannot protect live data or stop a compromised service from deleting local backups. <a href="/docs/data/backups">Backup and restore procedure</a></p>
          </Card>
        </>
      )}
    </div>
  );
}
