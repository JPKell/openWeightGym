import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Badge, Button, Card, Input, Modal, PageHeader, Skeleton, StatTile } from '@jpkell/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { shellQuery } from '../api';
import { Labelled } from '../components/Labelled';
import { ButtonLink } from '../components/links';
import { NativeSelect } from '../components/NativeSelect';
import { SessionForm } from '../components/SessionForm';
import { Sub, Table, Td, Tr } from '../components/Table';
import { TwoClickButton } from '../components/TwoClickButton';
import { keepInAddress, useAddress } from '../hooks/address';
import { usePolling } from '../hooks/polling';
import { diskSize } from '../format';
import { formatInstant, type TimePreferences } from '../time';
import { nodeName } from './requests/api';

/** One database in the fleet snapshot (`GET /api/v1/databases/snapshot`). Times there are epoch seconds. */
export interface Database {
  key: string; id: string; name: string; owner: string; machine: string; engine: string; identity?: string | null;
  consumers: { machine: string }[]; bindings: string[]; path?: string | null;
  table_count?: number | null; records?: number | null; records_estimated?: boolean; size?: number | null; error?: string | null;
  backup?: { state?: string; age_seconds?: number | null } | null; detail_url: string; dump_url: string;
}
export interface DatabaseNode {
  name: string; answering: boolean; lifecycle?: string; configured?: boolean; error?: string;
  tools: Record<string, { available?: boolean }>;
}
export interface StoreHealth {
  machine: string; name: string; display_name?: string; engine: string; services: string[]; bindings: string[];
  state: string; error?: string | null; latency_ms?: number; warnings?: string[];
  facts?: { server_version?: string; connections?: number; connection_limit?: number; reserved_connections?: number; tls?: boolean; autovacuum?: boolean };
  backup: { state: string; age_seconds?: number | null; created_timestamp?: number | null; id?: string | null };
}
export interface Snapshot {
  databases: Database[]; discovered: Database[]; nodes: DatabaseNode[]; store_health: StoreHealth[];
  inventory_error: string; checked_at: number; complete: boolean;
}
export interface Migrations {
  profiles: string[];
  reports: { id: string; state: string; failure?: string | null; operator_action?: string | null; recovery: string[]; acceptance?: unknown; steps: { state: string; at: string | null }[] }[];
}
/** `POST /api/v1/databases/migrations/PROFILE/preview`: the move, its preflight and what Start changes on each host. */
export interface MigrationPreview {
  binding: string; source_engine: string; target_engine: string; source_version: string; target_version: string;
  free_bytes: number | null; required_bytes: number | null; server_space: { path: string; free_bytes: number | null } | null;
  tables: number; chain_checked: number; artifacts: number;
  views: { host: string; configurations: { path: string; bindings: string[]; toml: string }[] }[];
  hosts: { host: string; active: string[] }[];
  approval: string;
}
interface TableDetail { name: string; records?: number | null; size?: number | null; indexes?: number | null }
interface Detail {
  identity?: string; engine?: string; server_version?: string; dump_method?: string; size?: number | null; main_size?: number | null; free?: number | null;
  tables: TableDetail[]; loaded_at: number;
}
interface Outcome { machine?: string; id?: string; database?: string; state: string; records_deleted?: number | null; reclaimed_bytes?: number | null; error?: string | null; recovery?: unknown }
export interface Job {
  id: string; kind: string; machine: string; type: string; state: string; created_at: number; error?: string | null;
  outcomes?: Outcome[]; download?: boolean; download_expires_at?: number;
}
interface Review {
  review: string; expires_at: number;
  stores: { machine: string; id: string; count?: number; reason?: string; method?: string; headroom?: { free_bytes: number; required_bytes: number } | null }[];
}

const API = '/api/v1/databases/';
const TOOLS = ['sqlite3', 'pg_dump', 'pg_restore', 'psql', 'pgloader'];
export const snapshotQuery = { queryKey: ['databases', 'snapshot'] as const, queryFn: () => apiFetch<Snapshot>(API + 'snapshot') };
const migrationsQuery = { queryKey: ['databases', 'migrations'] as const, queryFn: () => apiFetch<Migrations>(API + 'migrations') };
const jobsQuery = { queryKey: ['databases', 'jobs'] as const, queryFn: () => apiFetch<{ jobs: Job[] }>(API + 'jobs') };

export const number = (value: number | null | undefined) => value == null ? '—' : value.toLocaleString('en-US');
export function size(value: number | null | undefined): string {
  if (value == null) return 'Unknown';
  return value >= 1024 ** 3 ? `${(value / 1024 ** 3).toFixed(2)} GiB` : value >= 1024 ** 2 ? `${(value / 1024 ** 2).toFixed(1)} MiB` : `${(value / 1024).toFixed(1)} KiB`;
}
const at = (seconds: number | null | undefined, preferences: TimePreferences) => seconds == null ? '—' : formatInstant(new Date(seconds * 1000).toISOString(), preferences);
const nodesOf = (db: Database) => [...new Set(db.consumers.map((route) => route.machine))];
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

/** Which databases the filters show: by node, engine and a search over name, owner and bindings. */
export function visible(databases: Database[], search: string, node: string, engine: string): Database[] {
  const find = search.toLowerCase().trim();
  return databases.filter((db) => (node === 'all' || db.consumers.some((route) => route.machine === node))
    && (engine === 'all' || engine === db.engine) && `${db.name} ${db.owner} ${db.bindings.join(' ')}`.toLowerCase().includes(find));
}

function DetailRow({ db, preferences }: { db: Database; preferences: TimePreferences }) {
  const detail = useQuery({ queryKey: ['databases', 'detail', db.key], queryFn: async () => {
    const found = await apiFetch<Omit<Detail, 'loaded_at'>>(db.detail_url);
    if (found.identity && db.identity && found.identity !== db.identity) throw new Error('Store identity changed. Refresh snapshot.');
    return { ...found, loaded_at: Date.now() / 1000 } as Detail;
  }, staleTime: Infinity, retry: false });
  const where = nodeName(db.machine);
  return (
    <tr id={`detail-${db.key}`} data-detail className="bg-surface-sunken">
      <td colSpan={9} className="p-3">
        <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
          <div><strong>{db.name} / {where}</strong><span className="block text-sm">{db.owner}</span>
            <code className="mt-1 block text-sm break-all">{db.path}</code><Sub>Bindings: {db.bindings.join(', ')}</Sub></div>
          {detail.data && <div className="text-sm text-text-muted md:text-right" data-storage>
            {detail.data.server_version || detail.data.engine} · {detail.data.dump_method} · {detail.data.engine === 'SQLite'
              ? `main ${size(detail.data.main_size)} / reusable ${size(detail.data.free)} / WAL + SHM ${size((detail.data.size || 0) - (detail.data.main_size || 0))}`
              : `database ${size(detail.data.size)}`}</div>}
        </div>
        {detail.isPending && <p className="m-0 text-sm text-text-muted">Loading exact table counts…</p>}
        {detail.isError && <p className="m-0 text-sm text-text-muted">{message(detail.error)}<br />
          <Button className="mt-2" onClick={() => void detail.refetch()}>Retry table inventory</Button></p>}
        {detail.data && (
          <>
            <Table label={`Tables in ${db.name} on ${where}`} head={['Table', 'Records', 'Table + indexes', 'Indexes', 'Date cleanup', 'Export']} end={[1, 2, 3, 5]}
              empty="This database has no tables.">
              {detail.data.tables.map((table) => (
                <Tr key={table.name}>
                  <Td><code>{table.name}</code></Td>
                  <Td className="text-right" data-records>{number(table.records)}</Td>
                  <Td className="text-right">{size(table.size)}</Td>
                  <Td className="text-right">{number(table.indexes)}</Td>
                  <Td className="text-sm">{db.bindings.includes('spotter.history') && ['readings', 'public.readings'].includes(table.name) ? 'Eligible · readings.at' : 'Protected / policy required'}</Td>
                  <Td className="text-right"><ButtonLink href={`${db.dump_url}?table=${encodeURIComponent(table.name)}`}>Dump SQL</ButtonLink></Td>
                </Tr>
              ))}
            </Table>
            <p className="mt-2 mb-0 text-sm text-text-muted">Exact counts checked {at(detail.data.loaded_at, preferences)}. Table sizes include indexes. Table SQL may depend on other tables; use the whole database for recovery.</p>
          </>
        )}
      </td>
    </tr>
  );
}

function ExportDialog({ scope, snapshot, onClose, onStarted }: { scope: 'all' | string[] | null; snapshot: Snapshot; onClose: () => void; onStarted: (text: string) => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const stores = scope === 'all' ? snapshot.databases : snapshot.databases.filter((db) => scope?.includes(db.key));
  const partial = scope === 'all' && !snapshot.complete;
  const start = async () => {
    setBusy(true); setError('');
    try {
      const job = await apiFetch<{ id: string }>(API + 'export', { method: 'POST', json: { scope, partial } });
      onStarted(`Export job ${job.id} started.`);
    } catch (problem) { setError(message(problem)); } finally { setBusy(false); }
  };
  return (
    <Modal open={scope !== null} onOpenChange={(open) => { if (!open) onClose(); }} title="Review SQL export">
      <div id="export-dialog" className="flex flex-col gap-3">
        <p className="m-0" id="export-summary">{stores.length} database{stores.length === 1 ? '' : 's'} · ZIP with SQL dumps and manifest</p>
        <ul id="export-list" className="m-0 text-sm">{stores.map((db) => <li key={db.key}>{nodeName(db.machine)} / {db.name} · {db.engine}{db.error ? ' · unavailable' : ''}</li>)}</ul>
        {partial && <p className="m-0 text-warning" id="partial-option">Some databases are unavailable. Click twice to export only reachable databases and record omissions in the manifest.</p>}
        <p className="m-0 text-sm text-text-muted">Separate per-database snapshots; no cluster-wide consistency guarantee. Dump all includes every active database regardless of filters. Unbound files require explicit selection.</p>
        {error && <p className="m-0 text-danger" role="alert">{error}</p>}
        <div className="flex flex-wrap gap-2">
          {partial
            ? <TwoClickButton label="Start partial export" confirm="Export reachable databases only?" variant="primary" disabled={busy} onConfirm={() => void start()} />
            : <Button variant="primary" disabled={busy || !stores.length} onClick={() => void start()} data-download-export>Start export job</Button>}
          <Button onClick={onClose}>Cancel</Button>
        </div>
      </div>
    </Modal>
  );
}

function CleanupDialog({ keys, snapshot, onClose, onStarted }: { keys: string[] | null; snapshot: Snapshot; onClose: () => void; onStarted: () => void }) {
  const today = new Date().toISOString().slice(0, 10);
  const [cutoff, setCutoff] = useState(() => new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10));
  const [mode, setMode] = useState('full');
  const [review, setReview] = useState<{ action: string; result: Review } | null>(null);
  const [result, setResult] = useState('');
  const [busy, setBusy] = useState(false);
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  useEffect(() => { setReview(null); setResult(''); }, [keys]);
  const work = async (job: () => Promise<void>) => {
    setBusy(true);
    try { await job(); } catch (problem) { setResult(message(problem)); } finally { setBusy(false); }
  };
  const preview = (action: string) => work(async () => {
    setReview(null); setResult('');
    setReview({ action, result: await apiFetch<Review>(API + 'preview', { method: 'POST', json: { scope: keys, action, cutoff, mode } }) });
  });
  const apply = () => work(async () => {
    if (!review) return;
    const job = await apiFetch<{ id: string }>(API + 'execute', { method: 'POST', json: { review: review.result.review, confirmed: true } });
    setReview(null);
    setResult(`Maintenance job ${job.id} started. Progress and recovery copies appear in Recent operations. Refresh the snapshot after completion.`);
    onStarted();
  });
  const scope = snapshot.databases.filter((db) => keys?.includes(db.key)).map((db) => `${nodeName(db.machine)} / ${db.name}`).join(' · ');
  return (
    <Modal open={keys !== null} onOpenChange={(open) => { if (!open) onClose(); }} title="Purge records & reclaim disk" wide>
      <div id="cleanup-dialog" className="flex flex-col gap-3">
        <p className="m-0 text-sm" id="cleanup-scope">{scope}</p>
        <div className="grid grid-cols-[minmax(0,1fr)] items-end gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
          <Labelled id="cutoff" label="Delete records before (UTC)">
            <Input id="cutoff" type="date" max={today} value={cutoff} onChange={(event) => { setCutoff(event.target.value); setReview(null); }} />
          </Labelled>
          <Button disabled={busy} onClick={() => void preview('purge')}>Preview purge</Button>
        </div>
        <Sub>Strictly before 00:00 UTC on this date; that date is kept.</Sub>
        <Labelled id="reclaim-mode" label="Disk reclamation method">
          <NativeSelect id="reclaim-mode" value={mode} onChange={(event) => { setMode(event.target.value); setReview(null); }} choices={[
            { value: 'full', label: 'Return space to disk · SQLite VACUUM / PostgreSQL VACUUM FULL' },
            { value: 'reuse', label: 'Routine maintenance · PostgreSQL VACUUM (ANALYZE); SQLite VACUUM' }]} />
        </Labelled>
        <Sub>Full reclamation needs rewrite headroom and maintenance locks. Remote PostgreSQL server free space must be verifiable on its owning node.</Sub>
        <div><Button disabled={busy} onClick={() => void preview('reclaim')}>Preview disk reclaim</Button></div>
        {review && (
          <div id="maintenance-preview" className="flex flex-col gap-3">
            <Table label="Maintenance preview" head={['Node / database', 'Records / method', 'Policy / headroom']} empty="Nothing to change.">
              {review.result.stores.map((store) => (
                <Tr key={`${store.machine}/${store.id}`}>
                  <Td>{nodeName(store.machine)} / {store.id}</Td>
                  <Td>{review.action === 'purge' ? number(store.count) : store.method}</Td>
                  <Td>{review.action === 'purge' ? store.reason : store.headroom ? `${size(store.headroom.free_bytes)} free / ${size(store.headroom.required_bytes)} required` : 'Routine reuse; disk shrink is not promised'}</Td>
                </Tr>
              ))}
            </Table>
            <p className="m-0 text-sm text-text-muted">Review expires {at(review.result.expires_at, preferences)}. A verified recovery copy is created before changing each store. Purge keeps the cutoff date; disk reclamation is separate. Completed batches cannot be cancelled or rolled back automatically.</p>
            <div><TwoClickButton label="Apply reviewed operation" confirm="Are you sure?" variant="danger" disabled={busy} onConfirm={() => void apply()} /></div>
          </div>
        )}
        <div id="cleanup-result" role="status" aria-live="polite" className="text-sm">{result}</div>
        <div><Button onClick={onClose}>Close</Button></div>
      </div>
    </Modal>
  );
}

function Jobs({ preferences, onFinished }: { preferences: TimePreferences; onFinished: () => void }) {
  const client = useQueryClient();
  const jobs = useQuery({ ...jobsQuery, refetchInterval: usePolling(3000, false) });
  const states = useRef(new Map<string, string>());
  const [said, setSaid] = useState('');
  useEffect(() => {
    let finished = false;
    for (const job of jobs.data?.jobs ?? []) {
      const key = `${job.machine}/${job.type}/${job.id}`;
      if (['running', 'queued'].includes(states.current.get(key) ?? '') && !['running', 'queued', 'cancelling'].includes(job.state)) finished = true;
      states.current.set(key, job.state);
    }
    if (finished) onFinished();
  }, [jobs.data, onFinished]);
  const cancel = async (base: string) => {
    try { await apiFetch(base + '/cancel', { method: 'POST', json: {} }); setSaid('Cancellation requested. The current transaction may finish.'); }
    catch (problem) { setSaid(message(problem)); }
    void client.invalidateQueries({ queryKey: jobsQuery.queryKey });
  };
  return (
    <Card title="Recent operations">
      <div id="jobs-card" className="flex flex-col gap-2">
        <div><Button onClick={() => void jobs.refetch()}>Refresh jobs</Button></div>
        {said && <p className="m-0 text-sm" role="status">{said}</p>}
        {jobs.isError && <p className="m-0 text-sm text-danger">{message(jobs.error)}</p>}
        <ol id="jobs" className="m-0 list-none p-0 text-sm">
          {jobs.isPending && <li className="text-text-muted">Loading your operations…</li>}
          {jobs.data && !jobs.data.jobs.length && <li>No database operations recorded for your account.</li>}
          {jobs.data?.jobs.map((job) => {
            const base = job.type === 'maintenance' ? `/databases/${encodeURIComponent(job.machine)}/operation/jobs/${job.id}` : `${API}jobs/${job.id}`;
            return (
              <li key={`${job.machine}/${job.type}/${job.id}`} className="border-t border-border py-2" data-job={job.id}>
                <strong>{job.kind} · {nodeName(job.machine)}</strong>
                <span className="block text-text-muted">{job.state} · {at(job.created_at, preferences)}{job.error ? ` · ${job.error}` : ''}</span>
                {(job.outcomes ?? []).map((outcome, index) => (
                  <div key={index}>{(outcome.machine ? nodeName(outcome.machine) : outcome.id || outcome.database)}: {outcome.state}
                    {outcome.records_deleted != null && ` · ${number(outcome.records_deleted)} deleted`}
                    {outcome.reclaimed_bytes != null && ` · ${size(outcome.reclaimed_bytes)} returned to disk`}
                    {outcome.error && ` · ${outcome.error}`}</div>
                ))}
                <div className="mt-2 flex flex-wrap gap-2">
                  {job.download && (job.download_expires_at ?? 0) > Date.now() / 1000 && <ButtonLink href={`${base}/download`}>Download ZIP</ButtonLink>}
                  {job.type === 'maintenance' && (job.outcomes ?? []).some((outcome) => outcome.recovery) && <ButtonLink href={`${base}/recovery`}>Recovery receipt</ButtonLink>}
                  {['queued', 'running', 'cancelling'].includes(job.state) && <Button onClick={() => void cancel(base)}>Cancel remaining</Button>}
                </div>
              </li>
            );
          })}
        </ol>
      </div>
    </Card>
  );
}

function Diagnostics({ snapshot, migrations, preferences }: { snapshot: Snapshot; migrations?: Migrations; preferences: TimePreferences }) {
  const tone = (state: string) => state === 'reachable' || state === 'fresh' ? 'success' : state === 'warning' || state === 'stale' || state === 'unknown' || state === 'missing' ? 'warning' : 'danger';
  return (
    <Card title="Diagnostics & migration">
      <p className="mt-0 text-sm text-text-muted">Engine support, tool availability, store health and offline migration.</p>
      <div className="flex flex-col gap-4">
        <Table label="Dump tools by node" head={['Node', ...TOOLS]} empty="No node reported its tools.">
          {snapshot.nodes.map((node) => (
            <Tr key={node.name}><Td>{nodeName(node.name)}</Td>
              {TOOLS.map((tool) => <Td key={tool}>{node.tools?.[tool]?.available ? 'available' : node.answering ? 'unavailable' : 'unknown'}</Td>)}</Tr>
          ))}
        </Table>
        <section aria-labelledby="store-health-heading" className="flex flex-col gap-2">
          <h3 id="store-health-heading" className="m-0 text-base font-semibold">Store health and backup age</h3>
          {snapshot.inventory_error && <Alert tone="warning" title={snapshot.inventory_error} />}
          <Table id="store-health" label="Store health and backup age" head={['Machine / named store', 'Engine / services', 'Store probe', 'Last verified local backup']}
            empty="No store status is available.">
            {snapshot.store_health.map((store) => (
              <Tr key={`${store.machine}/${store.name}`}>
                <Td>{nodeName(store.machine)} · <code>{store.name}</code><Sub>{store.display_name}</Sub></Td>
                <Td>{store.engine}<div className="text-sm">{store.services.join(', ') || 'unbound'}</div><Sub>{store.bindings.join(', ')}</Sub></Td>
                <Td>
                  <Badge tone={tone(store.state)}>{store.state}</Badge>
                  {store.error ? <div className="text-sm text-danger">{store.error}</div> : (
                    <>
                      <Sub>{store.latency_ms} ms · {store.facts?.server_version}</Sub>
                      {store.engine === 'postgresql' && store.facts && <div className="text-sm">Database backends {store.facts.connections} / {store.facts.connection_limit} client slots ({store.facts.reserved_connections} reserved; backends include database workers)<br />
                        TLS {store.facts.tls ? 'on' : 'off on this connection'} · autovacuum {store.facts.autovacuum ? 'on' : 'off'}</div>}
                    </>
                  )}
                  {(store.warnings ?? []).map((warning) => <div key={warning} className="text-sm text-warning">{warning}</div>)}
                </Td>
                <Td>
                  <span data-backup-state><Badge tone={store.backup.state === 'fresh' ? 'success' : 'warning'}>{store.backup.state}</Badge></span>
                  {store.backup.age_seconds != null ? <><div className="text-sm">{(store.backup.age_seconds / 3600).toFixed(1)} hours old · {at(store.backup.created_timestamp, preferences)}</div><code className="text-sm">{store.backup.id}</code></>
                    : <Sub>{store.backup.state === 'unknown' ? 'Store identity could not be checked.' : 'No matching verified archive is recorded.'}</Sub>}
                </Td>
              </Tr>
            ))}
          </Table>
          <p className="m-0 text-sm text-text-muted">Probes check reachability and read access, not write access or a full integrity check. Backup age uses the last recorded verified local archive matching the current store; more than 24 hours is stale. This does not reverify an archive or establish a complete paired recovery set. <a href="/backups">Review recovery sets</a>.</p>
        </section>
        <section aria-labelledby="migration-heading" className="flex flex-col gap-2">
          <h3 id="migration-heading" className="m-0 text-base font-semibold">Offline migration</h3>
          {migrations && !migrations.profiles.length && <p className="m-0 text-sm text-text-muted">No migration profiles are configured. Configure an owner-only profile under <code>settings/migrations/</code> before changing a populated store's engine.</p>}
          {migrations?.profiles.map((profile) => <MigrationProfile key={profile} profile={profile} />)}
          {migrations?.reports.map((report) => (
            <details key={report.id}>
              <summary className="cursor-pointer">{report.id} · {report.state}</summary>
              <p>{report.failure || report.operator_action || 'No failure recorded.'}</p>
              <p>Recovery hosts: {report.recovery.join(', ')}</p>
              {Boolean(report.acceptance) && <p>Acceptance: {typeof report.acceptance === 'string' ? report.acceptance : JSON.stringify(report.acceptance)}</p>}
              <ol>{report.steps.map((step, index) => <li key={index}>{step.state} · {formatInstant(step.at, preferences)}</li>)}</ol>
            </details>
          ))}
        </section>
      </div>
    </Card>
  );
}

const capitalised = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * One offline migration profile: **Check and preview** runs its preflight and shows the move, each host's
 * configuration changes and services, and **Start reviewed migration** (a native post with the preview's approval).
 */
function MigrationProfile({ profile }: { profile: string }) {
  const [preview, setPreview] = useState<MigrationPreview | null>(null);
  const [why, setWhy] = useState('');
  const [busy, setBusy] = useState(false);
  const check = () => {
    setBusy(true); setWhy('');
    apiFetch<{ preview: MigrationPreview }>(`${API}migrations/${encodeURIComponent(profile)}/preview`, { method: 'POST', json: {} })
      .then((answer) => setPreview(answer.preview),
        (problem) => { setPreview(null); setWhy(problem instanceof ApiError ? problem.message : 'Preflight failed. Try again.'); })
      .finally(() => setBusy(false));
  };
  return (
    <div className="flex flex-col gap-3" data-migration-profile={profile}>
      <div className="flex items-center gap-2"><strong>{profile}</strong><Button onClick={check} disabled={busy}>{busy ? 'Checking…' : 'Check and preview'}</Button></div>
      {why && <Alert tone="danger" title={why} />}
      {preview && <section aria-label={`Migrate database · ${profile}`} className="flex flex-col gap-3">
        <p className="m-0">Move the store bound to <strong>{preview.binding}</strong> from {preview.source_engine} to {preview.target_engine}. Every service using this store switches together. Other store bindings retain their selections.</p>
        <Card title="Preflight and recovery">
          <div className="flex flex-col gap-2 text-sm">
            <p className="m-0">Source version: {preview.source_version}. Target version: {preview.target_version}. Local free space: {diskSize(preview.free_bytes)}; required reserve: {diskSize(preview.required_bytes)}.</p>
            {preview.server_space && <p className="m-0">PostgreSQL server filesystem <code>{preview.server_space.path}</code>: {diskSize(preview.server_space.free_bytes)} available.</p>}
            <p className="m-0">{preview.tables} tables, {preview.chain_checked} verified event-chain links and {preview.artifacts} required artifacts. The oldest retained event is the trusted chain anchor.</p>
            <p className="m-0">The worker closes traffic, drains active requests and stops openWeightGym services on all selected hosts. It creates a verified recovery set on every host, copies and validates the store, applies the preview, restarts services behind the maintenance barrier, and checks sign-in, models, requests, chat, benchmarks and tools. A failed check restores the original bindings. The source and recovery archives are retained.</p>
          </div>
        </Card>
        {preview.views.map((view) => (
          <Card key={view.host} title={`${capitalised(view.host)} · configuration changes`}>
            <div className="flex flex-col gap-2">
              {view.configurations.map((config) => <div key={config.path}>
                <p className="m-0 text-sm"><code>{config.path}</code> · {config.bindings.join(', ')}</p>
                <pre className="m-0 overflow-x-auto rounded-md bg-surface-sunken p-2 font-mono text-sm"><code>{config.toml}</code></pre>
              </div>)}
            </div>
          </Card>
        ))}
        <Card title="Maintenance window">
          <div className="flex flex-col gap-2 text-sm">
            {preview.hosts.map((host) => <p key={host.host} className="m-0">{capitalised(host.host)}: {host.active.join(', ') || 'no active services'}</p>)}
            <p className="m-0">The console will be unavailable during cutover. Reopen System → DB when it returns to inspect the durable report. If rollback cannot complete, traffic stays closed for operator recovery.</p>
            <SessionForm action={`/databases/migrations/${encodeURIComponent(profile)}/start`} fields={{ approval: preview.approval }}>
              {(ready) => <Button type="submit" variant="danger" disabled={!ready}>Start reviewed migration</Button>}
            </SessionForm>
          </div>
        </Card>
      </section>}
    </div>
  );
}

/** Databases (`/databases`): the fleet's databases, their tables, exports, maintenance, store health and migration. */
export function Databases() {
  const client = useQueryClient();
  const asked = new URLSearchParams(useAddress());
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const result = useQuery({ ...snapshotQuery, staleTime: Infinity });
  const migrations = useQuery(migrationsQuery);
  const snapshot = result.data;
  const search = asked.get('find') ?? '';
  const engine = asked.get('engine') || 'all';
  const nodeAsked = asked.get('node') || 'all';
  const node = !snapshot || nodeAsked === 'all' || snapshot.nodes.some((item) => item.name === nodeAsked) ? nodeAsked : 'all';
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [exportScope, setExportScope] = useState<'all' | string[] | null>(null);
  const [cleanup, setCleanup] = useState<string[] | null>(null);
  const [status, setStatus] = useState('');
  const pendingRefresh = useRef(false);
  const said = asked.get('said');
  const refresh = async (note = true) => {
    try {
      const fresh = await client.fetchQuery({ ...snapshotQuery, staleTime: 0 });
      void client.removeQueries({ queryKey: ['databases', 'detail'] });
      const keys = new Set(fresh.databases.map((db) => db.key));
      setSelected((current) => new Set([...current].filter((key) => keys.has(key))));
      if (note) setStatus('Snapshot refreshed. Expanded table counts are reloaded.');
    } catch (problem) { setStatus(message(problem)); }
  };
  // A finished job changes the inventory; refresh it, but not under an open dialog.
  const dialogOpen = exportScope !== null || cleanup !== null;
  const finished = () => { if (dialogOpen) pendingRefresh.current = true; else void refresh(false); };
  useEffect(() => { if (!dialogOpen && pendingRefresh.current) { pendingRefresh.current = false; void refresh(false); } });
  const toggle = (set: Set<string>, key: string, on: boolean) => { const next = new Set(set); if (on) next.add(key); else next.delete(key); return next; };
  const filter = (values: Record<string, string | null>) => keepInAddress(values);
  if (!snapshot) {
    return (
      <div className="flex flex-col gap-4">
        <PageHeader title="Databases" />
        {result.isError ? <Alert tone="danger" title={result.error instanceof ApiError ? result.error.message : 'The database inventory is not answering.'} /> : <Skeleton className="h-64" />}
      </div>
    );
  }
  const shown = visible(snapshot.databases, search, node, engine);
  const chosen = snapshot.databases.filter((db) => selected.has(db.key));
  const selectable = shown.filter((db) => !db.error);
  const allChosen = selectable.length > 0 && selectable.every((db) => selected.has(db.key));
  const someChosen = selectable.some((db) => selected.has(db.key)) && !allChosen;
  const active = snapshot.nodes.filter((item) => item.name !== 'front' && item.lifecycle !== 'retired' && item.configured !== false);
  const total = snapshot.databases.reduce((sum, db) => sum + (db.size || 0), 0);
  const blocked = !chosen.length || chosen.some((db) => db.error);
  const coverage = snapshot.inventory_error || snapshot.nodes.filter((item) => !item.answering && item.lifecycle !== 'retired').map((item) => item.error).join(' ')
    || 'One or more configured stores are unavailable. Complete export is blocked; inspect the affected node and binding.';
  const headerActions: ReactNode = (
    <div className="flex flex-wrap gap-2">
      <Button onClick={() => void refresh()} data-refresh>Refresh snapshot</Button>
      <Button variant="primary" disabled={!snapshot.databases.length} onClick={() => setExportScope('all')} data-export-all>Dump all databases</Button>
    </div>
  );
  return (
    <div id="database-console" className="flex flex-col gap-4">
      <PageHeader title="Databases" description="SQL exports, maintenance, store health and migration across the fleet." actions={headerActions} />
      {said && <div data-said><Alert tone={asked.get('failed') ? 'danger' : 'success'} title={said} action={<Button variant="ghost" onClick={() => keepInAddress({ said: null, failed: null })}>Dismiss</Button>} /></div>}
      <div aria-label="Snapshot summary" className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-3">
        <div id="coverage"><StatTile label="Compute nodes reporting" value={`${active.filter((item) => item.answering).length} / ${active.length}`} /><Sub>Control node reachable</Sub></div>
        <div id="totals"><StatTile label="Databases" value={snapshot.databases.length} /></div>
        <div id="disk-total"><StatTile label="Known on disk" value={size(total)} />{!snapshot.complete && <Sub>Incomplete inventory</Sub>}</div>
      </div>
      <p id="snapshot-time" className="m-0 text-sm text-text-muted">Snapshot · {at(snapshot.checked_at, preferences)}</p>
      {!snapshot.complete && <div id="coverage-note"><Alert tone="warning" title={coverage} /></div>}
      <div id="node-strip" className="flex flex-wrap gap-2" role="group" aria-label="Node coverage">
        {snapshot.nodes.map((item) => {
          const count = snapshot.databases.filter((db) => db.consumers.some((route) => route.machine === item.name)).length;
          return (
            <Button key={item.name} variant={node === item.name ? 'primary' : 'secondary'} aria-pressed={node === item.name}
              onClick={() => filter({ node: node === item.name ? null : item.name })}>
              {nodeName(item.name)} · {item.lifecycle === 'retired' ? 'retired' : item.answering ? `${count} DB` : 'unreachable'}
            </Button>
          );
        })}
      </div>
      <div id="status" role="status" aria-live="polite" className="text-sm">{status}</div>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <Card className="min-w-0">
          <div id="inventory" aria-label="Database inventory" className="flex flex-col gap-3">
            <div className="flex flex-wrap gap-2">
              <Input id="search" type="search" className="min-w-0 flex-1" aria-label="Search databases" placeholder="Find a database or owner…"
                value={search} onChange={(event) => filter({ find: event.target.value || null })} />
              <NativeSelect id="node-filter" className="w-auto" aria-label="Filter by node" value={node} onChange={(event) => filter({ node: event.target.value === 'all' ? null : event.target.value })}
                choices={[{ value: 'all', label: 'All nodes' }, ...snapshot.nodes.map((item) => ({ value: item.name, label: nodeName(item.name) }))]} />
              <NativeSelect id="engine-filter" className="w-auto" aria-label="Filter by engine" value={engine} onChange={(event) => filter({ engine: event.target.value === 'all' ? null : event.target.value })}
                choices={[{ value: 'all', label: 'All engines' }, { value: 'PostgreSQL', label: 'PostgreSQL' }, { value: 'SQLite', label: 'SQLite' }]} />
              <Button onClick={() => {
                const collapse = shown.every((db) => expanded.has(db.key));
                setExpanded((current) => { const next = new Set(current); for (const db of shown) { if (collapse) next.delete(db.key); else next.add(db.key); } return next; });
              }}>Expand visible</Button>
            </div>
            <Table id="databases" className="min-w-[900px]" label="Databases" end={[4, 5, 6, 8]}
              head={[<input key="all" type="checkbox" id="select-all" aria-label="Select visible databases" checked={allChosen} disabled={!selectable.length}
                ref={(box) => { if (box) box.indeterminate = someChosen; }}
                onChange={(event) => setSelected((current) => { const next = new Set(current); for (const db of selectable) { if (event.target.checked) next.add(db.key); else next.delete(db.key); } return next; })} />,
                'Database', 'Node', 'Engine', 'Tables', 'Records', 'On disk', 'Health / backup', 'Actions']}
              empty={<span data-empty-row>No databases match. Clear the filters or configure a store.</span>}>
              {shown.map((db) => {
                const open = expanded.has(db.key);
                const where = nodeName(db.machine);
                return (
                  <Fragment key={db.key}>
                    <Tr data-database={db.key}>
                      <Td><input type="checkbox" data-select aria-label={`Select ${db.name} on ${where}`} checked={selected.has(db.key)} disabled={Boolean(db.error)}
                        onChange={(event) => setSelected((current) => toggle(current, db.key, event.target.checked))} /></Td>
                      <Td>
                        <button type="button" className="text-left font-semibold text-highlight" data-expand title={db.owner} aria-expanded={open} aria-controls={`detail-${db.key}`}
                          aria-label={`Show tables for ${db.name} on ${where}`} onClick={() => setExpanded((current) => toggle(current, db.key, !open))}>
                          <span aria-hidden="true">{open ? '▾' : '▸'}</span> {db.name}
                        </button>
                      </Td>
                      <Td>{nodesOf(db).map(nodeName).join(', ')}</Td>
                      <Td><Badge tone="neutral">{db.engine}</Badge></Td>
                      <Td className="text-right">{number(db.table_count)}</Td>
                      <Td className="text-right">{db.records_estimated && db.records != null ? '≈ ' : ''}{number(db.records)}</Td>
                      <Td className="text-right whitespace-nowrap">{size(db.size)}</Td>
                      <Td className="text-sm"><span className={db.error ? 'text-danger' : 'text-success'}>{db.error ? 'Unavailable' : '● Reachable'}</span>
                        <Sub>{db.backup?.age_seconds != null ? `${(db.backup.age_seconds / 3600).toFixed(1)}h · ${db.backup.state} backup` : `${db.backup?.state || 'unknown'} backup`}</Sub></Td>
                      <Td><div className="flex justify-end gap-1">
                        {db.error ? <Button disabled>Dump</Button> : <ButtonLink href={db.dump_url}>Dump</ButtonLink>}
                        <Button disabled={Boolean(db.error)} onClick={() => setCleanup([db.key])}>Clean…</Button>
                      </div></Td>
                    </Tr>
                    {open && <DetailRow db={db} preferences={preferences} />}
                  </Fragment>
                );
              })}
            </Table>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
              <span className="text-sm text-text-muted" id="visible-count">{shown.length} of {snapshot.databases.length} databases shown</span>
              <div className="flex flex-wrap items-center gap-2">
                <strong className="text-sm" id="selection">{chosen.length ? `${chosen.length} selected across all filters` : 'No databases selected'}</strong>
                <Button onClick={() => setSelected(new Set())}>Clear</Button>
                <Button disabled={blocked} onClick={() => setExportScope([...selected])}>Dump selected</Button>
                <Button variant="danger" disabled={blocked} onClick={() => setCleanup([...selected])} data-purge-selected>Purge by date…</Button>
              </div>
            </div>
          </div>
        </Card>
        <aside aria-label="Operations" className="flex flex-col gap-4">
          <Card title="Export & maintenance">
      <p className="mt-0 text-sm text-text-muted">Choose a database row or select several.</p>
            <p className="mt-0 text-sm text-text-muted">Dump one database as SQL, or download a ZIP containing one SQL dump per selected database and a completeness manifest.</p>
            <div className="flex flex-wrap gap-2">
              <Button disabled={!snapshot.databases.length} onClick={() => setExportScope('all')}>Dump all</Button>
              <Button disabled={blocked} onClick={() => setCleanup([...selected])}>Reclaim selected…</Button>
            </div>
          </Card>
          <Jobs preferences={preferences} onFinished={finished} />
        </aside>
      </div>
      <Diagnostics snapshot={snapshot} migrations={migrations.data} preferences={preferences} />
      <Card title="Discovered & unbound files">
      <p className="mt-0 text-sm text-text-muted">Excluded from active totals, Dump all and maintenance. Export explicitly after inspecting ownership.</p>
        <Table id="discovered" label="Discovered databases" head={['Node / database', 'Location', 'Size', 'Action']} empty="No unbound database files found.">
          {snapshot.discovered.map((db) => (
            <Tr key={db.key}>
              <Td>{nodeName(db.machine)} / {db.name}</Td><Td><code className="break-all">{db.path}</code></Td><Td>{size(db.size)}</Td>
              <Td>{db.error ? <Button disabled>Dump SQL</Button> : <ButtonLink href={db.dump_url}>Dump SQL</ButtonLink>}</Td>
            </Tr>
          ))}
        </Table>
      </Card>
      <p className="m-0 text-sm text-text-muted">SQL exports may contain secrets and retained content; keep them private. Each database has its own snapshot. A batch export is not a verified simultaneous recovery set. SQL downloads expire after 24 hours; job receipts expire after seven days. Encrypted maintenance backups stay on the owning server under the normal backup retention policy.</p>
      <ExportDialog scope={exportScope} snapshot={snapshot} onClose={() => setExportScope(null)}
        onStarted={(text) => { setExportScope(null); setStatus(text); void client.invalidateQueries({ queryKey: jobsQuery.queryKey }); }} />
      <CleanupDialog keys={cleanup} snapshot={snapshot} onClose={() => setCleanup(null)} onStarted={() => void client.invalidateQueries({ queryKey: jobsQuery.queryKey })} />
    </div>
  );
}
