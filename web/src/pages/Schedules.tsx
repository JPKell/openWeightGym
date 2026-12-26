import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Badge, Button, Card, Input, PageHeader, Skeleton, StatTile } from '@jpkell/ui';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Labelled } from '../components/Labelled';
import { ButtonLink, ViewLink } from '../components/links';
import { NativeSelect } from '../components/NativeSelect';
import { TwoClickButton } from '../components/TwoClickButton';
import { keepInAddress, useAddressState } from '../hooks/address';
import { More } from './settings/SettingField';

export interface ScheduleSpec {
  kind: 'backup' | 'benchmark' | 'outstanding'; time: string; timezone: string; weekdays: number[]; missed: string; retention: number;
  model_id?: string; benchmark?: string; machine?: string; nodes?: string[]; model_ids?: string[]; benchmarks?: string[];
}
export interface ScheduleRow {
  id: string; name: string; owner_name: string; builtin: boolean; can_edit: boolean; enabled: boolean; spec: ScheduleSpec; work: string;
  next_time: string; next_day: string; attention: boolean; last: { state: string; message: string } | null; model_name: string;
}
export interface Occurrence {
  id: string; name: string; state: string; message: string; due: string; href: string;
  backup_nodes: { id: string; node: string; state: string; message: string }[];
}
/** `GET /api/v1/schedules` (`schedules_api` in `weightroom/app.py`). */
export interface SchedulesFound {
  schedules: ScheduleRow[]; counts: { active: number; paused: number; attention: number };
  upcoming: { name: string; next_time: string; next_day: string; timezone: string } | null;
  history: Occurrence[]; page: number; more_history: boolean;
  catalogue: { model_id: string; id: string; machines: string[] }[]; nodes: string[]; definitions: { id: string; name: string }[];
  defaults: ScheduleSpec; can_create: boolean; me: string;
}
interface Draft {
  name: string; kind: string; model: string; benchmark: string; machine: string; nodes: string[]; model_ids: string[]; benchmarks: string[];
  time: string; timezone: string; weekdays: number[]; missed: string; retention: string;
}

const KINDS = [{ value: 'backup', label: 'Node backups' }, { value: 'benchmark', label: 'Benchmark rerun' }, { value: 'outstanding', label: 'One missing / outdated benchmark' }];
const KIND_NAMES: Record<string, string> = { backup: 'Node backups', benchmark: 'Benchmark rerun', outstanding: 'Missing outdated benchmark' };
const MARKS: Record<string, string> = { backup: '▤', benchmark: '↗', outstanding: '✧' };
const STATES: Record<string, string> = { completed: 'Completed', failed: 'Failed', deferred: 'Waiting for node', paused: 'Paused', active: 'Active', new: 'New schedule',
  dispatching: 'Dispatching', running: 'Running', queued: 'Queued', skipped: 'Skipped', rejected: 'Rejected', cancelled: 'Cancelled' };
const TONES: Record<string, 'success' | 'danger' | 'warning' | 'neutral' | 'highlight'> = { completed: 'success', active: 'success', failed: 'danger', rejected: 'danger',
  deferred: 'warning', paused: 'neutral', skipped: 'neutral', cancelled: 'neutral', new: 'highlight', running: 'highlight', dispatching: 'highlight', queued: 'highlight' };
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const STATUSES = ['all', 'active', 'paused', 'attention'];
const FUNCTIONS = ['all', 'backup', 'benchmark', 'outstanding'];

const failure = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);
export const daysText = (days: number[]) => (days.length === 7 ? 'Every day' : days.join() === '0,1,2,3,4' ? 'Weekdays' : days.join() === '5,6' ? 'Weekends'
  : days.map((day) => DAYS[day].slice(0, 3)).join(', '));
/** The read-only cron equivalent the Jinja studio showed (minute hour * * days, Sunday as 0). */
export function cron(time: string, days: number[]): string {
  const [hour, minute] = time.split(':').map(Number);
  if (!time || !days.length || Number.isNaN(hour) || Number.isNaN(minute)) return '—';
  const field = days.length === 7 ? '*' : days.join() === '0,1,2,3,4' ? '1-5' : days.map((day) => (day + 1) % 7).join(',');
  return `${minute} ${hour} * * ${field}`;
}
function draftOf(spec: ScheduleSpec, name: string, nodes: string[]): Draft {
  return { name, kind: spec.kind, model: spec.model_id ?? '', benchmark: spec.benchmark ?? '', machine: spec.machine || nodes[0] || '',
    nodes: spec.nodes ?? [], model_ids: spec.model_ids ?? [], benchmarks: spec.benchmarks ?? [], time: spec.time, timezone: spec.timezone,
    weekdays: [...spec.weekdays].sort(), missed: spec.missed, retention: String(spec.retention) };
}
const same = (one: Draft, other: Draft) => JSON.stringify(one) === JSON.stringify(other);

function State({ value, label }: { value: string; label?: string }) {
  return <span data-state data-tone={value}><Badge tone={TONES[value] ?? 'neutral'}>{label ?? STATES[value] ?? value.replace(/_/g, ' ')}</Badge></span>;
}

/**
 * Schedules (System → Schedules): the overview, a filtered list of schedules beside the selected one's editor, and
 * recent runs. The selection (`view`, or `new=1`), the filters (`find`, `status`, `function`) and the runs `page`
 * are kept in the address; unsent changes to each schedule stay in page memory while switching, with Discard.
 */
export function Schedules() {
  const queryClient = useQueryClient();
  const [viewed] = useAddressState('view', '');
  const [edited] = useAddressState('edit', '');
  const [fresh] = useAddressState('new', '');
  const [page] = useAddressState('page', '1');
  const [find, setFind] = useAddressState('find', '');
  const [statusAsked, setStatus] = useAddressState('status', 'all');
  const [kindAsked, setKind] = useAddressState('function', 'all');
  const status = STATUSES.includes(statusAsked) ? statusAsked : 'all';
  const kindFilter = FUNCTIONS.includes(kindAsked) ? kindAsked : 'all';
  const found = useQuery({ queryKey: ['schedules', page], queryFn: () => apiFetch<SchedulesFound>(`/api/v1/schedules?page=${encodeURIComponent(page)}`), placeholderData: keepPreviousData });
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [said, setSaid] = useState<{ text: string; failed: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const data = found.data;

  const rows = data?.schedules ?? [];
  const asked = edited || viewed;
  const selected = fresh === '1' ? undefined : rows.find((row) => row.id === asked) ?? (asked ? undefined : rows[0]);
  const key = selected?.id ?? 'new';
  const baseline = useMemo(() => (data ? draftOf(selected?.spec ?? data.defaults, selected?.name ?? '', data.nodes) : null), [data, selected]);
  const draft = drafts[key] ?? baseline;
  const dirty = (id: string) => !!drafts[id];
  const editable = !!data && (selected ? selected.can_edit : data.can_create);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (Object.keys(drafts).length) event.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [drafts]);

  const change = (next: Partial<Draft>) => {
    if (!draft || !baseline) return;
    const merged = { ...draft, ...next };
    setDrafts(({ [key]: _, ...rest }) => (same(merged, baseline) ? rest : { ...rest, [key]: merged }));
  };
  const discard = () => setDrafts(({ [key]: _, ...rest }) => rest);
  const choose = (id: string | null) => {
    setSaid(null);
    keepInAddress({ view: id, edit: null, new: id ? null : '1' });
  };
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['schedules'] });

  const save = async () => {
    if (!draft) return;
    setBusy(true);
    try {
      const body = { ...draft, weekdays: draft.weekdays.map(String) };
      if (selected) {
        const answer = await apiFetch<{ said: string }>(`/api/v1/schedules/${selected.id}`, { method: 'POST', json: { do: 'save', ...body } });
        setDrafts(({ [key]: _, ...rest }) => rest);
        setSaid({ text: answer.said, failed: false });
      } else {
        const answer = await apiFetch<{ id: string; said: string }>('/api/v1/schedules', { method: 'POST', json: body });
        setDrafts(({ new: _, ...rest }) => rest);
        keepInAddress({ view: answer.id, edit: null, new: null });
        setSaid({ text: answer.said, failed: false });
      }
      await refresh();
    } catch (error) {
      setSaid({ text: failure(error, 'The schedule could not be saved. Try again.'), failed: true });
    } finally {
      setBusy(false);
    }
  };
  const act = async (row: ScheduleRow, action: 'pause' | 'resume' | 'delete') => {
    try {
      const answer = await apiFetch<{ said: string }>(`/api/v1/schedules/${row.id}`, { method: 'POST', json: { do: action } });
      if (action === 'delete') {
        setDrafts(({ [row.id]: _, ...rest }) => rest);
        keepInAddress({ view: null, edit: null, new: null });
      }
      setSaid({ text: answer.said, failed: false });
      await refresh();
    } catch (error) {
      setSaid({ text: failure(error, 'The schedule could not be changed. Try again.'), failed: true });
    }
  };

  const words = find.trim().toLocaleLowerCase();
  const shown = rows.filter((row) => {
    const text = [row.name, row.work, row.owner_name, row.spec.kind, row.spec.timezone, KIND_NAMES[row.spec.kind]].join(' ').toLocaleLowerCase();
    return text.includes(words) && (kindFilter === 'all' || row.spec.kind === kindFilter)
      && (status !== 'active' || row.enabled) && (status !== 'paused' || !row.enabled) && (status !== 'attention' || row.attention);
  });

  return (
    <div id="schedule-studio" className="mx-auto flex max-w-7xl flex-col gap-4" data-schedule-studio>
      <PageHeader title="Schedules" actions={<ViewLink href="/schedules?new=1" go={() => choose(null)}
        className="rounded-md bg-highlight px-3 py-2 font-semibold text-on-highlight no-underline">＋ New schedule</ViewLink>} />
      <div id="schedule-said" role="status" aria-live="polite">{said && <Alert tone={said.failed ? 'danger' : 'success'} title={said.text} />}</div>
      {found.isError && <Alert tone="danger" title={failure(found.error, 'Schedules could not be loaded. Try again.')} />}
      {found.isPending && <Skeleton lines={8} />}
      {data && draft && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" role="group" aria-label="Schedule overview">
            <StatTile label="Active" value={<span id="enabled-count">{data.counts.active}</span>} />
            <StatTile label="Paused" value={<span id="paused-count">{data.counts.paused}</span>} />
            <StatTile label="Needs attention" value={<span id="attention-count">{data.counts.attention}</span>} />
            <StatTile label="Next run" value={<span id="overview-next-time" title={data.upcoming ? `${data.upcoming.name} · ${data.upcoming.next_day} · ${data.upcoming.timezone}` : 'Nothing scheduled'}>
              {data.upcoming?.next_time ?? '—'}</span>} />
          </div>
          <div className="grid gap-3 md:grid-cols-[minmax(0,2fr)_1fr_1fr_auto] md:items-center">
            <Input type="search" id="schedule-search" aria-label="Search schedules" placeholder="Find a schedule, function or node…" value={find} onChange={(event) => setFind(event.target.value)} />
            <NativeSelect id="schedule-status-filter" aria-label="Schedule status" value={status} onChange={(event) => setStatus(event.target.value)}
              choices={[{ value: 'all', label: 'All statuses' }, { value: 'active', label: 'Active' }, { value: 'paused', label: 'Paused' }, { value: 'attention', label: 'Needs attention' }]} />
            <NativeSelect id="schedule-kind-filter" aria-label="Function filter" value={kindFilter} onChange={(event) => setKind(event.target.value)}
              choices={[{ value: 'all', label: 'All functions' }, { value: 'backup', label: 'Node backups' }, { value: 'benchmark', label: 'Benchmark rerun' }, { value: 'outstanding', label: 'Missing / outdated benchmark' }]} />
            <span className="text-sm text-text-muted" id="schedule-count" aria-live="polite">{shown.length} of {rows.length} schedules</span>
          </div>
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_24rem]">
            <div className="flex min-w-0 flex-col gap-4">
              <Card title="Your schedules">
                <div id="schedule-list" role="region" aria-label="Schedules" className="flex flex-col divide-y divide-border">
                  {rows.length ? shown.map((row) => (
                    <ScheduleChoice key={row.id} row={row} current={row.id === selected?.id} unsent={dirty(row.id)} choose={() => choose(row.id)} act={act} />
                  )) : (
                    <div className="p-4 text-center"><h3 className="m-0 mb-2 text-base font-semibold">No schedules yet.</h3>
                      <p className="m-0 text-sm text-text-muted">Create a schedule to run backups and benchmarks automatically.</p></div>
                  )}
                  {rows.length > 0 && !shown.length && <p className="m-0 p-4 text-sm text-text-muted" id="schedule-no-matches">No schedules match. Try another search or clear the filters.</p>}
                </div>
                <div className="mt-3 flex flex-wrap justify-between gap-2 text-sm text-text-muted"><span>Scheduled runs can wake their node.</span><span>Times in each schedule’s timezone</span></div>
              </Card>
              <Card title="Recent runs">
                <div id="history-panel" role="region" aria-label="Recent runs" className="flex flex-col divide-y divide-border">
                  {data.history.length ? data.history.map((one) => <HistoryRow key={one.id} occurrence={one} />)
                    : <p className="m-0 text-sm text-text-muted">No occurrences yet.</p>}
                </div>
                {(data.page > 1 || data.more_history) && (
                  <nav aria-label="Schedule history pages" className="mt-3 flex items-center gap-3 text-sm">
                    {data.page > 1 && <ViewLink href={`?page=${data.page - 1}`} go={() => keepInAddress({ page: String(data.page - 1) }, { page: '1' })}>Previous</ViewLink>}
                    <span className="text-text-muted">Page {data.page}</span>
                    {data.more_history && <ViewLink href={`?page=${data.page + 1}`} go={() => keepInAddress({ page: String(data.page + 1) })}>Next</ViewLink>}
                  </nav>
                )}
              </Card>
            </div>
            <aside id="schedule-inspector" aria-labelledby="editor-title" className="min-w-0">
              <Card>
                <div className="mb-3">
                  <div className="text-xs font-semibold uppercase text-text-muted">{selected ? 'Schedule details' : 'New schedule'}</div>
                  <h2 id="editor-title" className="m-0 break-words text-xl font-semibold">{selected?.name ?? 'New schedule'}</h2>
                  <span className="text-sm text-text-muted">Owned by {selected?.owner_name ?? data.me}</span>
                </div>
                <div className="mb-4 flex items-center justify-between">
                  {selected ? <State value={selected.enabled ? 'active' : 'paused'} /> : <State value="new" />}
                  <span id="schedule-draft-status" className="text-sm text-text-muted" role="status">{dirty(key) ? 'Unsaved changes' : selected ? 'Saved' : 'Draft'}</span>
                </div>
                {selected?.builtin ? (
                  <p className="text-sm">Manage this built-in job in <a href="/settings/retention">Retention and privacy</a>. It backs up the control node without waking other nodes.</p>
                ) : !editable && <div className="mb-3"><Alert tone="info" title={selected ? 'Only the schedule owner may edit it with an online sign-in.' : 'Create schedules with an online sign-in.'} /></div>}
                {selected?.last && (
                  <div className="mb-3 text-sm"><strong>Last outcome: </strong><State value={selected.last.state} /><p className="mt-1 mb-0 text-text-muted">{selected.last.message}</p></div>
                )}
                <ScheduleForm key={key} draft={draft} change={change} data={data} enabled={selected ? selected.enabled : true} editable={editable}
                  busy={busy} isNew={!selected} builtin={!!selected?.builtin} dirty={dirty(key)} save={() => void save()} discard={discard} />
                {selected && selected.can_edit && (
                  <div className="mt-3" data-schedule-delete={selected.id}>
                    <TwoClickButton label="Delete schedule" confirm="Are you sure?" ariaLabel={`Delete ${selected.name}`} variant="danger" onConfirm={() => void act(selected, 'delete')} />
                  </div>
                )}
              </Card>
            </aside>
          </div>
          <More summary="How scheduled work behaves">
            Daily or selected-weekday work is checked every 15 seconds while openWeightGym runs. Due runs request Wake-on-LAN for their execution node and wait for it to answer. Configure Wake-on-LAN in Compute nodes; the owner must retain Wake permission. Pausing stops future occurrences; claimed work continues. Delete stops future runs and unsubmitted occurrences, keeping history and submitted work. Cancel submitted benchmarks from Runs. Resume starts with the next future time. Edits apply to future runs; finish claimed work before saving. A paused schedule stays paused. Backups use online snapshots; benchmarks keep their low priority and foreground preemption. Built-in control node backups are configured in Retention and privacy and never wake other nodes.
          </More>
        </>
      )}
    </div>
  );
}

/** One schedule in the list: its function mark, name, work and recurrence, next run, state, and Pause or Resume. */
function ScheduleChoice({ row, current, unsent, choose, act }: {
  row: ScheduleRow; current: boolean; unsent: boolean; choose: () => void; act: (row: ScheduleRow, action: 'pause' | 'resume') => Promise<void>;
}) {
  return (
    <article data-schedule-row={row.id} data-kind={row.spec.kind} className={`flex flex-wrap items-center gap-3 px-2 py-3 ${current ? 'bg-highlight-soft' : ''}`}>
      <ViewLink href={`/schedules?view=${row.id}`} go={choose} aria-label={`${row.can_edit ? 'Edit' : 'View'} ${row.name}`} aria-current={current ? 'true' : undefined}
        className="flex min-w-0 flex-[1_1_16rem] items-center gap-3 text-text no-underline">
        <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-md bg-surface-sunken">{MARKS[row.spec.kind]}</span>
        <span className="flex min-w-0 flex-1 flex-col">
          <strong className="break-words">{row.name}</strong>
          <span className="text-sm text-text-muted">{row.work}</span>
          <span className="text-sm text-text-muted">{daysText(row.spec.weekdays)} · {row.spec.time} · {row.spec.timezone}</span>
          <span className="text-sm text-text-muted">Owner: {row.owner_name}{row.builtin ? ' · Retention policy' : !row.can_edit ? ' · Owner edits' : ''}</span>
        </span>
        <span className="flex flex-col text-right"><strong>{row.next_time}</strong><span className="text-sm text-text-muted">{row.next_day}</span></span>
      </ViewLink>
      <div className="flex items-center gap-2">
        <State value={!row.enabled ? 'paused' : row.last?.state ?? 'active'} />
        {unsent && <Badge tone="warning">Unsaved</Badge>}
        {row.builtin ? <ButtonLink href="/settings/retention">Backup policy</ButtonLink> : (
          <Button aria-label={`${row.enabled ? 'Pause' : 'Resume'} ${row.name}`} onClick={() => void act(row, row.enabled ? 'pause' : 'resume')}>{row.enabled ? 'Pause' : 'Resume'}</Button>
        )}
      </div>
    </article>
  );
}

function HistoryRow({ occurrence }: { occurrence: Occurrence }) {
  return (
    <article className="py-3" data-tone={occurrence.state}>
      <div className="flex justify-between gap-2"><strong>{occurrence.name}</strong><span className="text-sm text-text-muted">{occurrence.due}</span></div>
      <div className="mt-1 flex flex-wrap items-center gap-2"><State value={occurrence.state} />{occurrence.href && <a className="text-sm" href={occurrence.href}>Open work →</a>}</div>
      <p className="mt-2 mb-0 text-sm text-text-muted">{occurrence.message}</p>
      {occurrence.backup_nodes.length > 0 && (
        <ul className="mt-2 mb-0 text-sm">
          {occurrence.backup_nodes.map((node) => (
            <li key={node.node}>{node.node}: {node.state}{node.state === 'verified'
              ? <> · <a href={`/backups/${encodeURIComponent(node.id)}?node=${encodeURIComponent(node.node)}`}>Restore preview</a></> : ` · ${node.message}`}</li>
          ))}
        </ul>
      )}
    </article>
  );
}

/** The editor: function and its scope, when to run (with the cron equivalent and the next three runs) and run policies. */
function ScheduleForm({ draft, change, data, enabled, editable, busy, isNew, dirty, save, discard, builtin }: {
  builtin: boolean; draft: Draft; change: (next: Partial<Draft>) => void; data: SchedulesFound; enabled: boolean; editable: boolean; busy: boolean;
  isNew: boolean; dirty: boolean; save: () => void; discard: () => void;
}) {
  const query = new URLSearchParams({ time: draft.time, timezone: draft.timezone, enabled: enabled ? 'yes' : 'no' });
  for (const day of draft.weekdays) query.append('weekdays', String(day));
  const timing = useQuery({ queryKey: ['schedule-timing', query.toString()], queryFn: () => apiFetch<{ next_runs: string[]; timing_error: string }>(`/api/v1/schedules/timing?${query}`),
    placeholderData: keepPreviousData, enabled: !!draft.time && !!draft.timezone });
  const repeat = draft.weekdays.length === 7 ? 'daily' : draft.weekdays.join() === '0,1,2,3,4' ? 'weekdays' : 'custom';
  const [custom, setCustom] = useState(false);
  const multiple = (event: { target: HTMLSelectElement }) => [...event.target.selectedOptions].map((option) => option.value);
  const unavailable = (values: string[], known: string[]) => values.filter((value) => !known.includes(value)).map((value) => ({ value, label: `${value} (unavailable)` }));
  const model = data.catalogue.find((one) => one.model_id === draft.model);
  const target = draft.kind === 'benchmark' && model?.machines.length
    ? (() => { const chosen = model.machines.includes(draft.machine) ? draft.machine : model.machines[0];
      return `Target: ${chosen}${chosen !== draft.machine ? ` · Model absent on ${draft.machine}; fallback shown here.` : '.'}`; })()
    : draft.kind === 'benchmark' ? 'Uses this node when available; a verified missing model can fall back. Unknown nodes defer the occurrence.'
      : 'Benchmarks run on this node. If it is unavailable, the occurrence waits; it never switches nodes.';
  const backupNodes = ['front', ...data.nodes];
  const error = timing.data?.timing_error;
  const onSubmit = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); if (event.currentTarget.reportValidity()) save(); };
  return (
    <form id="schedule-form" data-schedule-form onSubmit={onSubmit}>
      <fieldset disabled={!editable} className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
        <Labelled id="schedule-name" label="Name">
          <Input id="schedule-name" name="name" maxLength={80} required value={draft.name} onChange={(event) => change({ name: event.target.value })} />
        </Labelled>
        <Labelled id="schedule-kind" label="Function">
          <NativeSelect id="schedule-kind" name="kind" value={draft.kind} onChange={(event) => change({ kind: event.target.value })} choices={KINDS} />
        </Labelled>
        {draft.kind === 'backup' && (
          <Labelled id="schedule-backup-nodes" label="Nodes to back up">
            <NativeSelect id="schedule-backup-nodes" name="nodes" multiple size={4} className="h-auto py-1" value={draft.nodes} onChange={(event) => change({ nodes: multiple(event) })}
              choices={[...unavailable(draft.nodes, backupNodes), ...backupNodes.map((node) => ({ value: node, label: node === 'front' ? 'Control node' : node }))]} />
            <p className="m-0 text-sm text-text-muted">Leave empty for the control node and every configured node. Each node gets its own backup and result; only unverified nodes are retried.</p>
          </Labelled>
        )}
        {draft.kind === 'benchmark' && (
          <>
            <Labelled id="schedule-model" label="Local model">
              <NativeSelect id="schedule-model" name="model" value={draft.model} onChange={(event) => change({ model: event.target.value })}
                choices={[{ value: '', label: 'Choose a model' }, ...(draft.model && !model ? [{ value: draft.model, label: `${data.schedules.find((row) => row.spec.model_id === draft.model)?.model_name || draft.model} (unavailable)` }] : []),
                  ...data.catalogue.map((one) => ({ value: one.model_id, label: one.id }))]} />
            </Labelled>
            <Labelled id="schedule-benchmark" label="Benchmark">
              <NativeSelect id="schedule-benchmark" name="benchmark" value={draft.benchmark} onChange={(event) => change({ benchmark: event.target.value })}
                choices={[...(draft.benchmark ? unavailable([draft.benchmark], data.definitions.map((one) => one.id)) : []), ...(!draft.benchmark ? [{ value: '', label: 'Choose a benchmark' }] : []),
                  ...data.definitions.map((one) => ({ value: one.id, label: one.name }))]} />
            </Labelled>
          </>
        )}
        {draft.kind !== 'backup' && (
          <Labelled id="schedule-node" label="Run on node">
            <NativeSelect id="schedule-node" name="machine" value={draft.machine} onChange={(event) => change({ machine: event.target.value })}
              choices={[...(draft.machine ? unavailable([draft.machine], data.nodes) : []), ...data.nodes.map((node) => ({ value: node, label: node }))]} />
            <p className="m-0 text-sm text-text-muted" data-schedule-target>{target}</p>
          </Labelled>
        )}
        {draft.kind === 'outstanding' && (
          <More summary="Eligible models & benchmarks">
            <Labelled id="schedule-models" label="Eligible models">
              <NativeSelect id="schedule-models" name="model_ids" multiple size={4} className="h-auto py-1" value={draft.model_ids} onChange={(event) => change({ model_ids: multiple(event) })}
                choices={[...unavailable(draft.model_ids, data.catalogue.map((one) => one.model_id)), ...data.catalogue.map((one) => ({ value: one.model_id, label: one.id }))]} />
            </Labelled>
            <Labelled id="schedule-benchmarks" label="Eligible benchmarks">
              <NativeSelect id="schedule-benchmarks" name="benchmarks" multiple size={4} className="h-auto py-1" value={draft.benchmarks} onChange={(event) => change({ benchmarks: multiple(event) })}
                choices={[...unavailable(draft.benchmarks, data.definitions.map((one) => one.id)), ...data.definitions.map((one) => ({ value: one.id, label: one.name }))]} />
            </Labelled>
            <p className="mt-2 mb-0">Leave empty for all permitted, compatible work. One missing/stale pair runs per occurrence; failures cool down for one hour.</p>
          </More>
        )}
        <div className="mt-2 border-t border-border pt-3">
          <h3 className="m-0 mb-3 text-base font-semibold">When to run</h3>
          <div className="grid gap-3 sm:grid-cols-[2fr_3fr]">
            <Labelled id="schedule-time" label="Local time">
              <Input id="schedule-time" name="time" type="time" required value={draft.time} onChange={(event) => change({ time: event.target.value })} />
            </Labelled>
            <Labelled id="schedule-zone" label="Timezone">
              <Input id="schedule-zone" name="timezone" list="schedule-zones" required value={draft.timezone} onChange={(event) => change({ timezone: event.target.value })} />
              <datalist id="schedule-zones"><option value="America/Vancouver" /><option value="UTC" /><option value="Europe/London" /></datalist>
            </Labelled>
          </div>
          <div className="mt-3">
            <Labelled id="repeat" label="Repeat">
              <NativeSelect id="repeat" value={custom ? 'custom' : repeat} onChange={(event) => {
                const value = event.target.value;
                setCustom(value === 'custom');
                if (value === 'daily') change({ weekdays: [0, 1, 2, 3, 4, 5, 6] });
                if (value === 'weekdays') change({ weekdays: [0, 1, 2, 3, 4] });
              }} choices={[{ value: 'daily', label: 'Every day' }, { value: 'weekdays', label: 'Weekdays' }, { value: 'custom', label: 'Selected days' }]} />
            </Labelled>
          </div>
          <fieldset className="mt-3 border-0 p-0">
            <legend className="text-sm font-semibold">Run on</legend>
            <div className="flex flex-wrap gap-1">
              {DAYS.map((day, index) => (
                <label key={day} className="flex size-9 cursor-pointer items-center justify-center rounded-md border border-border has-[:checked]:border-highlight has-[:checked]:bg-highlight-soft">
                  <input type="checkbox" className="sr-only" name="weekdays" value={index} aria-label={day} checked={draft.weekdays.includes(index)}
                    onChange={(event) => { setCustom(true); change({ weekdays: (event.target.checked ? [...draft.weekdays, index] : draft.weekdays.filter((one) => one !== index)).sort() }); }} />
                  <span aria-hidden="true">{day[0]}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <div id="schedule-timing" aria-live="polite" className="mt-3 rounded-md bg-surface-sunken p-3">
            <div className="mb-2 flex justify-between text-sm text-text-muted"><span>Cron equivalent</span><span>Read only</span></div>
            <output id="cron-value" className="font-mono">{error ? '—' : cron(draft.time, draft.weekdays)}</output>
            {!error && <p id="timing-summary" className="mt-2 mb-0 text-sm">{daysText(draft.weekdays)} at {draft.time}, {draft.timezone}.</p>}
            {error && <p className="mt-2 mb-0 text-sm text-danger" role="alert">{error}</p>}
            <div className="mt-3">
              <span className="text-sm font-semibold">Next three runs <span className="font-normal text-text-muted">· {draft.timezone}</span></span>
              <ol id="next-times" className="mb-0 text-sm">
                {!enabled ? <li>Paused. Resume to start at the next future time.</li> : (timing.data?.next_runs ?? []).map((run) => <li key={run}>{run}</li>)}
              </ol>
            </div>
          </div>
        </div>
        <More summary="Run policies">
          <Labelled id="schedule-missed" label="If a run is missed">
            <NativeSelect id="schedule-missed" name="missed" value={draft.missed} onChange={(event) => change({ missed: event.target.value })}
              choices={[{ value: 'skip', label: 'Skip if more than 15 minutes late' }, { value: 'latest', label: 'Run the latest missed occurrence once' }]} />
          </Labelled>
          {draft.kind === 'backup' && (
            <Labelled id="schedule-retention" label="Recovery sets to retain per machine">
              <Input id="schedule-retention" name="retention" type="number" min={0} max={100} required value={draft.retention} onChange={(event) => change({ retention: event.target.value })} />
              <p className="m-0">Zero keeps every set.</p>
            </Labelled>
          )}
          <p className="mt-2 mb-0">Overlapping occurrences are skipped. Older missed times are recorded as skipped; claimed work retries after outages. Spring clock gaps are skipped; repeated autumn times run once, at the first occurrence.</p>
        </More>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" disabled={busy}>{isNew ? 'Create schedule' : 'Save schedule'}</Button>
          {dirty && <Button data-discard-schedule onClick={discard}>Discard</Button>}
        </div>
      </fieldset>
      {!builtin && (
        <p className="mt-3 mb-0 text-sm text-text-muted">Saving authorizes this recurring job after sign-out. The owner must remain enabled and retain manage-settings, plus benchmark and model access for reruns.</p>
      )}
    </form>
  );
}
