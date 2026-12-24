import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Badge, Button, Card, Input, PageHeader, Skeleton, StatTile } from '@jpkell/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useRef, useState, type ReactNode } from 'react';
import { SessionForm } from '../components/SessionForm';
import { TwoClickButton } from '../components/TwoClickButton';
import { TwoClickSubmit } from '../components/TwoClickSubmit';
import { keepInAddress, useAddressState } from '../hooks/address';
import { usePolling } from '../hooks/polling';
import { memory, memoryMib } from '../format';
import { shellQuery } from '../api';
import { formatInstant } from '../time';

/** One request in a lane (weightroom/app.py `status_api`). */
export interface StatusRow {
  id: number | string | null; batch?: boolean | null; href?: string | null; description?: string | null; model?: string | null;
  priority?: string | null; machine?: string | null; machine_label: string; user?: string | null; caller?: string | null;
  seconds?: number | null; stop: 'logged' | 'unlogged' | null; stop_handle: string | null;
}

export interface StatusCard { card: string; total?: number | null; free?: number | null; others?: number | null }
export interface LoadedModel {
  model: string; state?: string | null; cards: string[]; mib?: number[] | null; rss_mib?: number | null;
  work?: string | null; locked: boolean; href: string | null;
}
export interface StatusNode {
  name: string; label: string; hostname?: string | null; live: boolean; running: number | null; waiting: number | null;
  cards: StatusCard[]; loaded: LoadedModel[]; ram: { total: number; used: number } | null;
  system_memory?: { free: number; headroom: number; service_limit?: number | null } | null;
  lock?: { user: string; caller: string; seconds_left: number; refuse?: boolean } | null; draining: boolean;
}

/** `GET /api/v1/status`. */
export interface StatusPage {
  live: boolean; nodes: StatusNode[]; processing: StatusRow[]; queued: StatusRow[];
  running: number | null; waiting: number | null; partial: boolean; counts: (number | null)[]; count_scope: 'mine' | 'all';
  others: number; draining: { since: string | null; by: string; why: string; busy: number } | null;
  may: { drain: boolean; clear: boolean; unload: boolean };
}

export const statusQuery = () => ({ queryKey: ['status'] as const, queryFn: () => apiFetch<StatusPage>('/api/v1/status') });

const searchOf = (...parts: (string | number | null | undefined)[]) => parts.map((part) => String(part ?? '')).join(' ').toLowerCase();
const nodeSearch = (node: StatusNode) => searchOf(node.name, node.hostname, ...node.loaded.map((model) => model.model));

function Work({ node }: { node: StatusNode }) {
  return <span className="ml-2 text-sm text-text-muted">{node.running ?? '—'} processing · {node.waiting ?? '—'} queued</span>;
}

/** A horizontal bar of parts, each with its title; the rest of the bar is free. */
function Bar({ label, value, parts }: { label: string; value: number; parts: { width: number; title: string; muted?: boolean }[] }) {
  return (
    <div role="progressbar" aria-label={label} aria-valuenow={Math.round(value)} aria-valuemin={0} aria-valuemax={100}
      className="my-1 flex h-2 overflow-hidden rounded-full bg-surface-sunken">
      {parts.map((part, index) => (
        <div key={index} title={part.title} style={{ width: `${part.width.toFixed(1)}%` }}
          className={`h-full border-r border-surface-raised last:border-0 ${part.muted ? 'bg-text-muted' : 'bg-highlight'}`} />
      ))}
    </div>
  );
}

function Lane({ label, id, rows, live, query }: { label: string; id: string; rows: StatusRow[]; live: boolean; query: string }) {
  const shown = rows.filter((row) => searchOf(row.id, row.model, row.user, row.machine).includes(query));
  return (
    <Card title={label} className="min-w-0">
      <div id={`current-requests-${id}`} className="max-h-[22rem] overflow-auto">
        <table id={id === 'processing' ? 'requests' : undefined} aria-label={label} className="w-full border-collapse text-sm">
          <thead className="sticky top-0 bg-surface-raised">
            <tr className="border-b border-border text-left">
              {['Request', 'Model / node', 'User', 'For'].map((head) => <th key={head} scope="col" className="px-2 py-2">{head}</th>)}
              <th scope="col" className="px-2 py-2"><span className="sr-only">Stop</span></th>
            </tr>
          </thead>
          <tbody>
            {shown.map((row, index) => (
              <tr key={`${row.id ?? 'unlogged'}-${index}`} className="border-b border-border last:border-0" data-status-row>
                <td className="px-2 py-2">
                  {row.batch ? <><a href={row.href ?? '#'}>{row.id}</a><small className="block text-text-muted">Batch</small></>
                    : row.id && live ? <a href={`/requests/${row.id}`}>{row.id}</a> : (row.id || 'Unlogged')}
                  <small className="block text-text-muted">{row.description}</small>
                </td>
                <td className="px-2 py-2">{row.model || (row.priority === 'lock' ? 'the lock' : 'unload')}<small className="block text-text-muted">{row.machine_label}</small></td>
                <td className="px-2 py-2">{row.user}<small className="block text-text-muted">{row.caller}</small></td>
                <td className="whitespace-nowrap px-2 py-2">{Math.round(row.seconds ?? 0)} s</td>
                <td className="px-2 py-2 text-right">
                  {row.stop === 'logged' && <TwoClickSubmit action={`/requests/${row.id}/stop`} fields={{ back: 'status' }} label="Stop" confirm="Confirm stop" ariaLabel={`Stop request ${row.id}`} />}
                  {row.stop === 'unlogged' && <TwoClickSubmit action="/requests/unlogged/stop" fields={{ handle: row.stop_handle ?? '' }} label="Stop" confirm="Confirm stop" ariaLabel="Stop the unlogged request" />}
                </td>
              </tr>
            ))}
            {!shown.length && (
              <tr><td colSpan={5} className="px-2 py-4 text-text-muted">{query && rows.length ? 'No matching requests.' : live ? 'No requests right now.' : 'Current requests unavailable.'}</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

/** The controls for one node: take no new requests (with a reason), clear its queue, unload its models. Each asks twice. */
function Controls({ data, onTyping }: { data: StatusPage; onTyping: (typing: boolean) => void }) {
  const form = useRef<HTMLFormElement>(null);
  const action = useRef<HTMLInputElement>(null);
  const firstLive = data.nodes.find((node) => node.live)?.name ?? '';
  const [machine, setMachine] = useState(firstLive);
  const chosen = data.nodes.find((node) => node.name === machine) ?? data.nodes.find((node) => node.name === firstLive);
  const send = (value: string) => { action.current!.value = value; form.current!.requestSubmit(); };
  const off = !chosen?.live;
  return (
    <div className="ml-auto"><SessionForm action="/control" fields={{}}>
      {(ready) => (
        <div ref={(element) => { form.current = element?.closest('form') ?? null; }} id="status-controls" className="flex flex-wrap items-center justify-end gap-2">
          <input ref={action} type="hidden" name="do" defaultValue="" />
          <label htmlFor="status-control-machine" className="sr-only">Compute node</label>
          <select id="status-control-machine" name="machine" required value={chosen?.name ?? ''} onChange={(event) => setMachine(event.target.value)}
            aria-label="Compute node for status control" className="h-control rounded-sm border border-border-strong bg-surface-raised px-2 text-sm">
            {data.nodes.map((node) => <option key={node.name} value={node.name} disabled={!node.live}>{node.label}{node.live ? '' : ' (unavailable)'}</option>)}
          </select>
          {data.may.drain && (
            <span className="flex gap-1">
              <Input name="why" maxLength={200} placeholder="Reason" aria-label="Reason to take no requests" className="w-40"
                onChange={(event) => onTyping(event.target.value !== '')} />
              <TwoClickButton label="Pause intake" confirm="Confirm pause" disabled={!ready || off} onConfirm={() => send('drain')} />
            </span>
          )}
          {data.may.clear && <TwoClickButton label="Clear queue" confirm="Confirm clear" variant="danger" disabled={!ready || off} onConfirm={() => send('clear')} />}
          {data.may.unload && <TwoClickButton label="Unload models" confirm="Confirm unload" variant="danger" disabled={!ready || off} onConfirm={() => send('unload')} />}
        </div>
      )}
    </SessionForm></div>
  );
}

function Capacity({ node, query }: { node: StatusNode; query: string }) {
  if (!nodeSearch(node).includes(query)) return null;
  const { ram } = node;
  return (
    <section aria-label={`${node.name} capacity`} data-status-node={node.name} data-status-live={node.live ? 'true' : 'false'} className="border-b border-border py-3 last:border-0">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-1">
        <div><strong>{node.label}</strong><Work node={node} />{node.hostname && node.hostname !== node.name && <small className="ml-2 text-text-muted">{node.hostname}</small>}</div>
        <Badge tone={node.live ? 'success' : 'neutral'}>{node.live ? 'ready' : 'unavailable'}</Badge>
      </div>
      {!node.live ? <span className="text-sm text-text-muted">Capacity and loaded models are unavailable while this compute node is not answering.</span> : (
        <>
          {node.cards.map((card) => {
            const total = card.total ?? 0;
            const outside = total ? Math.max(0, Math.min(total, card.others ?? 0)) : 0;
            let remaining = total - outside;
            const parts: { width: number; title: string; muted?: boolean }[] = node.loaded.filter((model) => model.cards.includes(card.card)).map((model) => {
              const claim = model.mib ? model.mib[model.cards.indexOf(card.card)] : remaining;
              const segment = Math.min(remaining, Math.max(0, claim));
              remaining -= segment;
              return { width: (100 * segment) / total, title: `${model.model}: ${memoryMib(segment)}` };
            });
            if (outside) parts.push({ width: (100 * outside) / total, title: `Other programs: ${memoryMib(outside)}`, muted: true });
            const used = card.free !== null && card.free !== undefined && total ? Math.max(0, Math.min(100, 100 - (100 * card.free) / total)) : 0;
            return (
              <div key={card.card} className="mb-2">
                <div className="flex justify-between gap-2 text-sm"><b>{card.card}</b>
                  <span>{card.free !== null && card.free !== undefined && total ? `${memoryMib(card.free)} free for a model, of ${memoryMib(total)} VRAM` : 'VRAM unavailable'}</span></div>
                {!!total && <Bar label={`${node.name} ${card.card} VRAM used`} value={used} parts={parts} />}
                {!!card.others && <div className="text-sm text-text-muted">other programs {memoryMib(card.others)}</div>}
              </div>
            );
          })}
          <div className="mb-1">
            <div className="flex justify-between gap-2 text-sm"><b>Host RAM</b>
              <span>{ram ? `${memory(ram.total - ram.used)} available / ${memory(ram.total)} RAM` : 'RAM unavailable'}</span></div>
            {ram && <Bar label={`${node.name} system RAM used, including openWeightGym`} value={(100 * ram.used) / ram.total}
              parts={[{ width: (100 * ram.used) / ram.total, title: `System RAM used, including openWeightGym: ${memory(ram.used)}`, muted: true }]} />}
            {node.system_memory && (
              <div className="text-sm text-text-muted">
                Admission {memoryMib(node.system_memory.free)} free · {memoryMib(node.system_memory.headroom)} host reserve
                {node.system_memory.service_limit !== null && node.system_memory.service_limit !== undefined && ` · ${memoryMib(node.system_memory.service_limit)} service ceiling`}
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}

function LockForm({ model, node, may }: { model: LoadedModel; node: StatusNode; may: boolean }) {
  if (!may) return <>{model.locked ? 'Locked' : 'Unlocked'}</>;
  const verb = model.locked ? 'Unlock' : 'Lock';
  return (
    <SessionForm action="/control" fields={{ model: model.model, machine: node.name }}>
      {(ready) => (
        <button type="submit" name="do" value={model.locked ? 'unlock-model' : 'lock-model'} disabled={!ready}
          aria-label={`${verb} ${model.model} on ${node.name}`} className="text-sm font-semibold text-highlight underline-offset-2 hover:underline">{verb}</button>
      )}
    </SessionForm>
  );
}

function Loaded({ data, query }: { data: StatusPage; query: string }) {
  const nodes = data.nodes.filter((node) => nodeSearch(node).includes(query));
  const cell = 'px-2 py-1';
  return (
    <Card title="Loaded models" className="min-w-0">
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <thead><tr className="border-b border-border text-left">
            {['Model', 'Device', 'VRAM', 'RAM · RSS', 'Work'].map((head) => <th key={head} scope="col" className={cell}>{head}</th>)}
            <th scope="col" className={`${cell} text-right`}>Lock</th>
          </tr></thead>
          {nodes.map((node) => (
            <tbody key={node.name}>
              <tr><th colSpan={6} scope="rowgroup" className="border-t border-border px-2 pt-2 pb-1 text-left font-semibold">
                {node.label}<Work node={node} />{node.hostname && node.hostname !== node.name && <small className="ml-1 font-normal text-text-muted">{node.hostname}</small>}
              </th></tr>
              {!node.live ? <tr><td colSpan={6} className={`${cell} text-text-muted`}>Loaded models unavailable.</td></tr>
                : !node.loaded.length ? <tr><td colSpan={6} className={`${cell} text-text-muted`}>No models are loaded.</td></tr>
                  : node.loaded.map((model) => (
                    <tr key={model.model} className="border-b border-border last:border-0">
                      <td className={cell}>{model.href ? <a href={model.href}>{model.model}</a> : model.model}
                        {model.state && model.state !== 'ready' && <small className="ml-1 text-text-muted">{model.state}</small>}</td>
                      <td className={cell}>{model.cards.join(' + ') || 'CPU'}</td>
                      <td className={cell}>{model.mib ? `${memoryMib(model.mib.reduce((sum, mib) => sum + mib, 0))} VRAM` : model.cards.length ? `the whole card${model.cards.length > 1 ? 's' : ''}` : ''}</td>
                      <td className={cell}>{model.rss_mib !== null && model.rss_mib !== undefined ? `${memoryMib(model.rss_mib)} RSS` : 'RSS unavailable'}</td>
                      <td className={cell}><Badge tone={model.work === 'In use' ? 'success' : 'neutral'}>{model.work || 'Unknown'}</Badge></td>
                      <td className={`${cell} text-right`}><LockForm model={model} node={node} may={data.may.unload} /></td>
                    </tr>
                  ))}
            </tbody>
          ))}
          {!data.nodes.length && <tbody><tr><td colSpan={6} className={`${cell} text-text-muted`}>No compute nodes have reported to the control node yet.</td></tr></tbody>}
        </table>
      </div>
      <ul className="mt-2 flex flex-col gap-1 text-sm">
        {data.nodes.filter((node) => node.live && node.lock).map((node) => (
          <li key={node.name}>{node.label} GPUs are held by <b>{node.lock!.user}</b> from {node.lock!.caller}, {Math.round(node.lock!.seconds_left)} s left{node.lock!.refuse ? ', turning others away' : ''}.</li>
        ))}
        {!data.nodes.some((node) => node.lock) && <li className="text-text-muted">No GPUs are reserved exclusively.</li>}
        {data.others > 0 && <li>{data.others} request{data.others === 1 ? '' : 's'} by other people across the nodes; their details are private.</li>}
      </ul>
    </Card>
  );
}

/**
 * Status (System → Status, and the landing page): the requests being answered and waiting, each
 * node's capacity and loaded models, and the controls that steer a node. It refreshes every two
 * seconds, except while a reason to pause intake is being typed; the search lives in the address.
 * The controls post to the existing handlers, which come back here with what they did.
 */
export function Status() {
  const [typing, setTyping] = useState(false);
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const every = usePolling(2000, typing);
  const status = useQuery({ ...statusQuery(), refetchInterval: every, placeholderData: keepPreviousData });
  const data = status.data;
  const [query, setQuery] = useAddressState('q');
  const [said] = useAddressState('said');
  const [failed] = useAddressState('failed');
  const error = status.error instanceof ApiError || status.error instanceof Error ? status.error.message : '';
  const needle = query.trim().toLowerCase();
  const plus = data?.partial ? '+' : '';
  const scope = data?.count_scope === 'mine' ? 'Your recorded arrivals' : 'Recorded arrivals';
  const tile = (label: string, value: number | null | undefined, note: string, id: string): ReactNode => (
    <div id={id} title={note}><StatTile label={label} value={value === null || value === undefined ? '—' : `${value}${id.startsWith('status-now') ? plus : ''}`} /></div>
  );

  return (
    <div id="status" data-status-page>
      <PageHeader title="Status" description="Monitor model availability, active requests and queued work." />
      {said && (
        <div className="mb-3">
          <Alert tone={failed ? 'danger' : 'info'} title={said}
            action={<Button variant="ghost" onClick={() => keepInAddress({ said: null, failed: null })}>Dismiss</Button>} />
        </div>
      )}
      {error && !data && <Alert tone="danger" title="Status could not be loaded">{error}</Alert>}
      {!data && !error && <Skeleton lines={8} />}
      {data && (
        <>
          <section aria-label="Request totals" className="mb-3 grid grid-cols-2 gap-3 md:grid-cols-5">
            {tile('Processing', data.running, 'Current requests', 'status-now-running')}
            {tile('In queue', data.waiting, 'Current requests', 'status-now-waiting')}
            {[5, 15, 60].map((minutes, index) => <div key={minutes} className="contents">{tile(`Last ${minutes} min`, data.counts[index], scope, `status-last-${minutes}`)}</div>)}
          </section>
          <div className="mb-3">
            <label htmlFor="status-search" className="sr-only">Find requests and nodes</label>
            <Input id="status-search" type="search" value={query} placeholder="Find a request, model, user or node…" onChange={(event) => setQuery(event.target.value)} />
          </div>
          <div id="current-requests" className="mb-3 grid gap-3 lg:grid-cols-2">
            <Lane label="Processing now" id="processing" rows={data.processing} live={data.live} query={needle} />
            <Lane label="Waiting to start" id="queued" rows={data.queued} live={data.live} query={needle} />
          </div>
          {!data.live && !data.nodes.length && (
            <div className="mb-3"><Alert tone="warning" title="Live node status is unavailable">Control-node-held history remains available; check Compute nodes for connectivity.</Alert></div>
          )}
          {data.nodes.filter((node) => node.draining).map((node) => (
            <div key={node.name} className="mb-3">
              <Alert tone="warning" title={`No new requests are taken by ${node.label}.`} action={data.may.drain ? (
                <SessionForm action="/control" fields={{ machine: node.name, do: 'open' }}>
                  {(ready) => <Button type="submit" disabled={!ready}>Take requests again</Button>}
                </SessionForm>
              ) : undefined}>
                {data.nodes.length === 1 && data.draining && `Since ${data.draining.since ? formatInstant(data.draining.since, preferences) : 'now'}, asked by ${data.draining.by}: ${data.draining.why.replace(/\.$/, "")}. ${data.draining.busy} still here.`}
              </Alert>
            </div>
          ))}
          {data.partial && <p className="mb-2 text-sm text-text-muted">+ indicates a partial live count; some nodes are unavailable.</p>}
          <div id="status-capacity-heading" className="mb-2 flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold">Capacity &amp; loaded models</h2>
            {data.nodes.length > 0 && (data.may.drain || data.may.clear || data.may.unload) && <Controls data={data} onTyping={setTyping} />}
          </div>
          <div id="status-capacity" className="mb-4 grid items-start gap-3 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
            <Card title="Node capacity" className="min-w-0">
              {data.nodes.map((node) => <Capacity key={node.name} node={node} query={needle} />)}
              {!data.nodes.length && <p className="text-text-muted">No compute nodes have reported to the control node yet.</p>}
            </Card>
            <Loaded data={data} query={needle} />
          </div>
        </>
      )}
    </div>
  );
}
