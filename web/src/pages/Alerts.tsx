import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Badge, Button, Card, cn, Input, PageHeader, Skeleton, StatTile } from '@jpkell/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { shellQuery } from '../api';
import { ButtonLink } from '../components/links';
import { NativeSelect } from '../components/NativeSelect';
import { Pager } from '../components/Pager';
import { SessionForm } from '../components/SessionForm';
import { Table, Td } from '../components/Table';
import { keepInAddress, setAddress, useAddress } from '../hooks/address';
import { usePolling } from '../hooks/polling';
import { formatInstant, type TimePreferences } from '../time';

export interface Delivery { channel: string; phase: string; state: string; attempts: number; at: string | null; error: string | null; episode: string; personal: boolean }
export interface GuideStep { label: string; href: string; text: string; ability: string; allowed: boolean }
export interface Guide { detection: string; services: string; steps: GuideStep[]; commands: { host: string; command: string }[] }
/** One alert episode (weightroom/alerts.py `COLUMNS`), its instants in UTC. */
export interface Episode {
  id: string; condition: string; source: string; title: string; explanation: string; state: string;
  first_at: string | null; last_at: string | null; checked_at: string | null; resolved_at: string | null;
  recovery: string | null; acknowledged_by: string | null; acknowledged_at: string | null; manual: boolean;
  notifications: Delivery[]; guide?: Guide | null;
}
/** `GET /api/v1/alerts`. */
export interface AlertDesk {
  filters: { scope: string; source: string; q: string }; scopes: { value: string; label: string }[];
  rows: Episode[]; selected: Episode | null; timeline: { title: string; at: string | null }[];
  summary: { open: number; unseen: number; review: number; unknown: number };
  total: number; start: number; end: number; page: number; pages: number; source_names: string[];
  sources: { source: string; checked_at: string | null; available: boolean }[]; available: number; checked_at: string | null; threshold: number;
}

const KEPT = ['scope', 'source', 'q', 'page', 'selected'] as const;

/** The address's desk parameters, for the API and for an action's way back. */
export function deskQuery(search: string): string {
  const asked = new URLSearchParams(search);
  return new URLSearchParams(KEPT.flatMap((name) => asked.get(name) ? [[name, asked.get(name)!]] : [])).toString();
}

/** Every matching episode as JSON (the export ignores the page and the selection). */
export function exportUrl(query: string): string {
  const asked = new URLSearchParams(query);
  asked.delete('page'); asked.delete('selected'); asked.set('format', 'json');
  return `/api/v1/alerts?${asked}`;
}

export const alertsQuery = (query: string) => ({
  queryKey: ['alerts', query] as const,
  queryFn: () => apiFetch<AlertDesk>('/api/v1/alerts' + (query ? `?${query}` : '')),
});

function StateBadge({ alert }: { alert: Episode }) {
  const tone = alert.state === 'active' ? 'danger' : alert.state === 'unknown' ? 'warning' : 'neutral';
  return <span data-state><Badge tone={tone}>{alert.manual && !alert.resolved_at ? 'Review required' : alert.state}</Badge></span>;
}

function When({ at, preferences }: { at: string | null; preferences: TimePreferences }) {
  return at ? <time dateTime={at}>{formatInstant(at, preferences)}</time> : <>—</>;
}

function Choice({ alert, selected, onOpen, preferences }: { alert: Episode; selected: boolean; onOpen: () => void; preferences: TimePreferences }) {
  return (
    <button type="button" onClick={onOpen} aria-current={selected ? 'true' : undefined} data-open={alert.id}
      data-attention-state={alert.acknowledged_at ? 'seen' : 'unseen'}
      className={cn('flex w-full flex-col gap-1 border-b border-border px-3 py-2 text-left last:border-0 hover:bg-surface-sunken',
        selected && 'bg-highlight-soft', !alert.acknowledged_at && !alert.resolved_at && 'border-l-4 border-l-danger')}>
      <span className="flex items-center justify-between gap-2"><span className="truncate text-xs text-text-muted" data-source>{alert.source}</span><StateBadge alert={alert} /></span>
      <strong className="text-sm" data-title>{alert.title}</strong>
      <span className="line-clamp-2 text-xs text-text-muted" data-explanation>{alert.explanation}</span>
      <span className="flex justify-between gap-2 text-xs">
        <span data-attention>{alert.acknowledged_at ? `Seen by ${alert.acknowledged_by}` : alert.resolved_at ? 'Not acknowledged' : 'Unacknowledged'}</span>
        <span className="text-text-muted" data-last-at><When at={alert.resolved_at ?? alert.last_at} preferences={preferences} /></span>
      </span>
    </button>
  );
}

function Details({ summary, children }: { summary: string; children: ReactNode }) {
  return (
    <details className="mt-3 rounded-md border border-border">
      <summary className="cursor-pointer px-3 py-2 text-sm font-semibold">{summary}</summary>
      <div className="px-3 pb-3 text-sm">{children}</div>
    </details>
  );
}

function Deliveries({ rows, preferences }: { rows: Delivery[]; preferences: TimePreferences }) {
  const tone = (state: string) => state === 'failed' ? 'danger' : state === 'sent' ? 'success' : 'neutral';
  return (
    <Table label="Notification delivery" head={['Episode', 'Channel', 'State', 'Attempts', 'Last attempt', 'Result']} empty="No episode deliveries yet.">
      {rows.map((row, index) => (
        <tr key={index} className="border-b border-border last:border-0">
          <Td><a href={row.phase === 'notice' ? '/account/privacy' : `/alerts?scope=all&selected=${encodeURIComponent(row.episode)}`}>{row.phase}</a></Td>
          <Td>{row.channel}{row.personal && <span className="ml-1 text-xs text-text-muted">Mine</span>}</Td>
          <Td><Badge tone={tone(row.state)}>{row.state}</Badge></Td>
          <Td>{row.attempts} / 3</Td>
          <Td>{row.at ? <When at={row.at} preferences={preferences} /> : 'Pending'}</Td>
          <Td className="break-words">{row.error || (row.state === 'sent' ? 'Delivered' : ['pending', 'sending'].includes(row.state) ? 'Waiting' : '—')}</Td>
        </tr>
      ))}
    </Table>
  );
}

function Investigation({ guide }: { guide: Guide }) {
  return (
    <section className="mt-4" data-investigation aria-label="Alert investigation">
      <h3 className="mb-2 text-base font-semibold">Investigation</h3>
      <dl className="mb-3 text-sm">
        <dt className="font-semibold">How detected</dt><dd className="mb-2 ml-0" data-detection>{guide.detection}</dd>
        <dt className="font-semibold">Related services</dt><dd className="ml-0" data-related-services>{guide.services}</dd>
      </dl>
      <ol className="list-decimal pl-5 text-sm">
        {guide.steps.map((step, index) => (
          <li key={index} className="mb-2">
            {step.allowed ? <a href={step.href}>{step.label}</a> : <><strong>{step.label}</strong> <span className="text-text-muted">(requires {step.ability})</span></>} — {step.text}
          </li>
        ))}
      </ol>
      {!!guide.commands.length && (
        <Details summary="Host journal commands">
          <p className="mb-2">Run as the account that runs openWeightGym on the named host. These use the default user-service names; use your configured units if customized.</p>
          {guide.commands.map((entry, index) => (
            <div key={index}><p className="mb-1">{entry.host}</p><pre className="mb-2 overflow-x-auto rounded-md bg-surface-sunken p-2"><code>{entry.command}</code></pre></div>
          ))}
        </Details>
      )}
    </section>
  );
}

/** The selected episode: its evidence, acknowledgement or review, deliveries, investigation and timeline. */
function Inspector({ desk, back, preferences }: { desk: AlertDesk; back: string; preferences: TimePreferences }) {
  const alert = desk.selected!;
  const closed = alert.resolved_at != null;
  return (
    <article data-episode>
      <div className="flex flex-wrap items-center gap-2"><h2 className="m-0 text-lg font-semibold" data-title>{alert.title}</h2><StateBadge alert={alert} /></div>
      <p className="my-2 break-words" data-explanation>{alert.explanation}</p>
      <p className="m-0 break-words text-sm text-text-muted">
        Source: <span data-source>{alert.source}</span> · first <When at={alert.first_at} preferences={preferences} /> · last observed <When at={alert.last_at} preferences={preferences} /> · checked <When at={alert.checked_at} preferences={preferences} />
      </p>
      {alert.state === 'unknown' && <p className="mt-1 text-sm font-semibold" data-unknown>Current condition unavailable. Last observed alert remains open.</p>}
      {alert.acknowledged_at && <p className="mt-2 text-sm">Acknowledged by {alert.acknowledged_by} at <When at={alert.acknowledged_at} preferences={preferences} />.</p>}
      {!!alert.notifications.length && <Details summary="Notification delivery"><Deliveries rows={alert.notifications} preferences={preferences} /></Details>}
      {closed && (
        <div data-closure>
          <p className="mt-2 mb-0 text-sm text-text-muted">Closed <When at={alert.resolved_at} preferences={preferences} /></p>
          <p className="mb-0 break-words text-sm" data-recovery>{alert.recovery}</p>
        </div>
      )}
      {!closed && (!alert.acknowledged_at || alert.manual) && (
        <SessionForm action={`/alerts/${encodeURIComponent(alert.id)}`} fields={{ return_to: back }}>
          {(ready) => (
            <div className="mt-3 flex flex-wrap gap-2">
              {!alert.acknowledged_at && <Button type="submit" name="do" value="acknowledge" variant="secondary" disabled={!ready}>Acknowledge</Button>}
              {alert.manual && <Button type="submit" name="do" value="review" variant="secondary" disabled={!ready}>Mark incident reviewed</Button>}
            </div>
          )}
        </SessionForm>
      )}
      {alert.guide && <Investigation guide={alert.guide} />}
      <p className="mt-4 rounded-md bg-surface-sunken p-3 text-sm">
        {alert.manual ? 'Memory-kill incidents close only after explicit review. Review records investigation; it does not prove memory recovery.'
          : alert.state === 'unknown' ? 'Missing or stale evidence cannot close this episode. Wait for a fresh reading that establishes recovery.'
            : 'Acknowledgement records attention for this episode. Recovery is established separately by source evidence.'}
      </p>
      <h3 className="mt-4 mb-2 text-base font-semibold">Episode timeline</h3>
      <ol className="flex flex-col gap-2 border-l-2 border-border pl-4" aria-label="Episode timeline">
        {desk.timeline.map((event, index) => (
          <li key={index}><strong className="block text-sm" data-event-title>{event.title}</strong><span className="text-sm text-text-muted" data-event-time><When at={event.at} preferences={preferences} /></span></li>
        ))}
      </ol>
      <p className="mt-4 mb-0 text-sm text-text-muted">Only recorded observations are shown. Transient states between collection intervals may be missed.</p>
    </article>
  );
}

function Empty({ title, children }: { title: string; children: ReactNode }) {
  return <div className="p-6 text-center"><h2 className="text-base font-semibold">{title}</h2><p className="m-0 text-sm text-text-muted" data-empty-message>{children}</p></div>;
}

/** Search, scope and source: sent together with Filter, as the Jinja form was. */
function Filters({ desk, onEditing }: { desk: AlertDesk; onEditing: (editing: boolean) => void }) {
  const [q, setQ] = useState(desk.filters.q);
  const [scope, setScope] = useState(desk.filters.scope);
  const [source, setSource] = useState(desk.filters.source);
  useEffect(() => { setQ(desk.filters.q); setScope(desk.filters.scope); setSource(desk.filters.source); }, [desk.filters.q, desk.filters.scope, desk.filters.source]);
  const changed = q !== desk.filters.q || scope !== desk.filters.scope || source !== desk.filters.source;
  useEffect(() => { onEditing(changed); }, [changed, onEditing]);
  const send = (event: FormEvent) => {
    event.preventDefault();
    setAddress({ q: q.trim(), scope: scope === 'open' ? '' : scope, source });
  };
  return (
    <form role="search" onSubmit={send} className="grid gap-2 md:grid-cols-[minmax(0,1fr)_14rem_14rem_auto]">
      <Input id="search" type="search" aria-label="Search alerts" placeholder="Search an episode, node or condition…" value={q} onChange={(event) => setQ(event.target.value)} />
      <NativeSelect id="scope" aria-label="Episode scope" value={scope} onChange={(event) => setScope(event.target.value)} choices={desk.scopes} />
      <NativeSelect id="source" aria-label="Alert source" value={source} onChange={(event) => setSource(event.target.value)}
        choices={[{ value: '', label: 'All sources' }, ...desk.source_names.map((name) => ({ value: name, label: name }))]} />
      <Button type="submit" variant="secondary">Filter</Button>
    </form>
  );
}

export function Alerts() {
  const address = useAddress();
  const query = deskQuery(address);
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const [editing, setEditing] = useState(false);
  const result = useQuery({ ...alertsQuery(query), placeholderData: keepPreviousData, refetchInterval: usePolling(30_000, editing) });
  const desk = result.data;
  const said = new URLSearchParams(address).get('said');
  const back = '/alerts' + (query ? `?${query}` : '');
  const open = (id: string) => {
    keepInAddress({ selected: id });
    if (matchMedia('(max-width: 1023px)').matches) document.getElementById('inspector')?.scrollIntoView({ block: 'start' });
  };
  const emptyMessage = !desk ? '' : desk.filters.scope === 'open' && !desk.summary.open
    ? 'No open alerts. Check source availability before assuming everything is healthy. Closed episodes are retained in History.'
    : desk.filters.scope === 'history' ? 'No closed episodes match these filters.' : 'Try a different source, search or episode scope.';

  return (
    <div id="alert-workspace" className="flex flex-col gap-4">
      <PageHeader title="Operational alerts" actions={
        <div className="flex flex-wrap gap-2">
          <ButtonLink href="/settings/alerts">Notification settings</ButtonLink>
          <ButtonLink href={exportUrl(query)} download>Export JSON</ButtonLink>
          <Button variant="primary" icon="refresh" onClick={() => void result.refetch()}>Refresh</Button>
        </div>
      } />
      {said && <Alert tone="info" title={said} action={<Button variant="ghost" onClick={() => keepInAddress({ said: null })}>Dismiss</Button>} />}
      {result.isError && desk && <Alert tone="warning" title="Refresh failed. The episodes shown are from the previous collection." />}
      {result.isError && !desk && <Alert tone="danger" title={result.error instanceof ApiError ? result.error.message : 'Alerts are not answering; retrying.'} />}
      {!desk && !result.isError && <Skeleton className="h-64" />}
      {desk && (
        <>
          <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-border bg-surface-raised p-4">
            <div>
              <strong className="flex items-center gap-2"><span aria-hidden="true" className={cn('size-2.5 rounded-full', desk.summary.open ? 'bg-danger' : 'bg-success')} />
                {desk.summary.open ? 'Open episodes need attention.' : 'No open episodes.'}</strong>
              <p className="mt-1 mb-0 text-sm text-text-muted">Inspect the evidence, acknowledge the episode, follow its recovery.</p>
            </div>
            <div className="text-right text-sm text-text-muted">{desk.checked_at ? <>Last collection<br /><When at={desk.checked_at} preferences={preferences} /></> : 'No readings yet'}</div>
          </div>
          <div aria-label="All open episodes" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div id="open-count"><StatTile label="Open episodes" value={desk.summary.open} /></div>
            <div id="unseen-count"><StatTile label="Unacknowledged" value={desk.summary.unseen} /></div>
            <div id="review-count"><StatTile label="Review required" value={desk.summary.review} /></div>
            <div id="unknown-count"><StatTile label="Recovery unknown" value={desk.summary.unknown} /></div>
          </div>
          <Filters desk={desk} onEditing={setEditing} />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm text-text-muted" id="result-count" role="status">{desk.total} matching episode{desk.total === 1 ? '' : 's'} · KPIs cover all open episodes</span>
            <a className="text-sm" href="/alerts" onClick={(event) => { event.preventDefault(); setAddress({}); }}>Clear filters</a>
          </div>
          <div className="grid gap-4 lg:grid-cols-[minmax(16rem,22rem)_minmax(0,1fr)] 2xl:grid-cols-[minmax(16rem,22rem)_minmax(0,1fr)_18rem]">
            <Card title="Episode queue" actions={<span className="text-sm text-text-muted">Newest first</span>} className="min-w-0">
              <div id="episode-list" className="-mx-card max-h-[70vh] overflow-y-auto border-y border-border">
                {desk.rows.length ? desk.rows.map((row) => (
                  <Choice key={row.id} alert={row} selected={row.id === desk.selected?.id} onOpen={() => open(row.id)} preferences={preferences} />
                )) : <Empty title="No matching episodes">{emptyMessage}</Empty>}
              </div>
              {desk.total > 0 && (
                <Pager className="mt-3" total={desk.total} page={desk.page} pages={desk.pages} link={(page) => {
                  const next = new URLSearchParams(query); next.set('page', String(page)); next.delete('selected');
                  return { href: `/alerts?${next}`, go: () => keepInAddress({ page: String(page), selected: null }) };
                }} />
              )}
            </Card>
            <section id="inspector" tabIndex={-1} aria-label="Selected episode details" className="min-w-0 scroll-mt-24">
              <Card title="Episode details">
                {desk.selected ? <Inspector desk={desk} back={back} preferences={preferences} />
                  : <Empty title="No episode selected">Choose an episode to inspect its evidence and acknowledgement.</Empty>}
              </Card>
            </section>
            <Card title="Source coverage" actions={<span id="source-count"><Badge tone="neutral">{desk.available} / {desk.sources.length} available</Badge></span>} className="min-w-0 lg:col-span-2 2xl:col-span-1">
              <p className="mt-0 mb-3 text-sm text-text-muted">Availability describes the reading, not the health of the monitored service.</p>
              <div className="flex flex-col gap-2">
                {desk.sources.length ? desk.sources.map((source) => (
                  <div key={source.source} data-source-entry data-available={source.available ? 'true' : 'false'}>
                    <b data-source-name>{source.source}</b>
                    <div className={cn('text-sm', source.available ? 'text-text-muted' : 'font-semibold')} data-source-status>
                      {source.available ? 'Available' : 'Unavailable; recovery unknown'} · checked <When at={source.checked_at} preferences={preferences} />
                    </div>
                  </div>
                )) : <p className="m-0 text-sm text-text-muted">No readings yet.</p>}
              </div>
              <Details summary="Thresholds & collection">
                <p className="mb-2 text-text-muted">Missing readings can mean compute is asleep, stopped or disconnected. They do not establish a service failure or recovery. Spending alerts use recorded 24-hour costs; in-flight and unknown costs are excluded. GPU threshold: {desk.threshold}°C; change it in <a href="/settings/alerts">Settings</a>.</p>
                <p className="m-0">Checked every 30 seconds while openWeightGym runs; this page asks again as often. Refresh shows the latest stored episodes and source evidence. Collection does not wake sleeping compute.</p>
              </Details>
            </Card>
          </div>
          <p className="m-0 text-sm text-text-muted">Acknowledgement records that someone has seen an episode; it does not clear the condition. Memory-kill incidents require a separate review.</p>
        </>
      )}
    </div>
  );
}
