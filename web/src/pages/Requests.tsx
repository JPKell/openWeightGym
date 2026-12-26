import { ApiError } from '@jpkell/auth-client';
import { Alert, Badge, Button, Card, Input, PageHeader, Skeleton, StatTile } from '@jpkell/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { shellQuery } from '../api';
import { DisclosureCard } from '../components/DisclosureCard';
import { Labelled } from '../components/Labelled';
import { ButtonLink } from '../components/links';
import { NativeSelect, type Choice } from '../components/NativeSelect';
import { Pager } from '../components/Pager';
import { Sub, Table, Td, Tr } from '../components/Table';
import { keepInAddress, setAddress, useAddress } from '../hooks/address';
import { usePolling } from '../hooks/polling';
import { formatInstant, fromLocalInput, toLocalInput, zoneOf, type TimePreferences } from '../time';
import {
  cost, FILTERS, LEVEL_CHOICES, LEVELS, ledgerQuery, ledgerQueryOptions, nodeName, rememberLedger, seconds, tokens, TRACE,
  type Ledger, type LedgerRow, type Observation, type Operations,
} from './requests/api';

type Filter = typeof FILTERS[number];
type Draft = Record<Filter, string>;
const RANGES = [
  { key: 'request', label: 'Request number', type: 'number', step: '1' },
  { key: 'date', label: 'Date', type: 'datetime-local', step: '1' },
  { key: 'duration', label: 'Duration in seconds', type: 'number', step: 'any' },
] as const;
const TRACE_LABELS: Record<typeof TRACE[number], string> = {
  request_id: 'Ingress ID', trace_id: 'Distributed trace ID', service: 'Service', machine: 'Node', application: 'Application label',
  outcome: 'Outcome', error_code: 'Error code', since: 'From (Unix seconds)', until: 'To (Unix seconds)',
};

/** The columns the page can be sorted by (this page of rows only), and the value each sorts on. */
const SORTS: Record<string, (row: LedgerRow) => number | string | null> = {
  id: (row) => row.id,
  status: (row) => row.outcome ?? row.state ?? '',
  level: (row) => row.level ?? '',
  model: (row) => row.model ?? '',
  user: (row) => row.user,
  total: (row) => row.compute_total ?? row.duration ?? null,
  queue: (row) => row.queue_seconds ?? null,
  first: (row) => row.first_output_seconds ?? null,
  tokens: (row) => row.prompt_tokens ?? null,
  cost: (row) => row.cost ?? null,
};
const COLUMNS: [keyof typeof SORTS, string][] = [
  ['id', 'Request / asked at'], ['status', 'Status'], ['level', 'Security'], ['model', 'Model / node'], ['user', 'User / IP'],
  ['total', 'Total'], ['queue', 'Queue'], ['first', 'First output'], ['tokens', 'Tokens in / out'], ['cost', 'Cost'],
];

/** The page's rows in the address's order: `sort=total` ascending, `sort=-total` descending; missing values last. */
export function sorted(rows: LedgerRow[], sort: string): LedgerRow[] {
  const descending = sort.startsWith('-');
  const by = SORTS[sort.replace(/^-/, '')];
  if (!by) return rows;
  return [...rows].sort((a, b) => {
    const left = by(a), right = by(b);
    if (left === null || left === '') return right === null || right === '' ? 0 : 1;
    if (right === null || right === '') return -1;
    const order = typeof left === 'number' && typeof right === 'number' ? left - right : String(left).localeCompare(String(right));
    return descending ? -order : order;
  });
}

export function SecurityBadge({ level }: { level?: string | null }) {
  const known = level ? LEVELS[level] : undefined;
  return (
    <span data-security-level={known ? level! : 'unrecorded'} title={known ? `Recorded sensitivity: ${level}` : 'No security level was recorded for this request'}>
      <Badge tone={known?.tone ?? 'neutral'}>{known?.label ?? 'Not recorded'}</Badge>
    </span>
  );
}

export function StatusBadge({ outcome, state, error }: { outcome?: string | null; state?: string | null; error?: boolean }) {
  const tone = error || outcome === 'failed' ? 'danger' : outcome === 'done' ? 'success' : outcome ? 'neutral' : 'info';
  return <span data-field="state"><Badge tone={tone}>{outcome || state || 'No ending recorded'}</Badge></span>;
}

/** A choice list with an "All …" first and a chosen value that is no longer offered kept, marked unavailable. */
function withChosen(all: string, values: string[], chosen: string, label: (value: string) => string = (value) => value): Choice[] {
  return [{ value: '', label: all }, ...values.map((value) => ({ value, label: label(value) })),
    ...(chosen && !values.includes(chosen) ? [{ value: chosen, label: `${label(chosen)} (unavailable)` }] : [])];
}

function draftOf(asked: URLSearchParams, preferences: TimePreferences): Draft {
  return Object.fromEntries(FILTERS.map((key) => [key, key.startsWith('date_') ? toLocalInput(asked.get(key), preferences) : asked.get(key) ?? ''])) as Draft;
}

function Filters({ ledger, asked, preferences, onDirty }: { ledger: Ledger; asked: URLSearchParams; preferences: TimePreferences; onDirty: (dirty: boolean) => void }) {
  const applied = draftOf(asked, preferences);
  const [draft, setDraft] = useState<Draft>(applied);
  const appliedKey = JSON.stringify(applied);
  useEffect(() => { setDraft(JSON.parse(appliedKey) as Draft); }, [appliedKey]);
  const dirty = JSON.stringify(draft) !== appliedKey;
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  const ranges = RANGES.some(({ key }) => applied[`${key}_min` as Filter] || applied[`${key}_max` as Filter]);
  const [more, setMore] = useState(ranges);
  const apply = (values: Draft) => {
    const kept = Object.fromEntries(['limit', 'completed', ...TRACE, 'observe', 'sort'].flatMap((key) => asked.get(key) ? [[key, asked.get(key)!]] : []));
    const chosen = Object.fromEntries(FILTERS.flatMap((key) => {
      const value = key.startsWith('date_') ? fromLocalInput(values[key], preferences) : values[key].trim();
      return value ? [[key, value]] : [];
    }));
    setAddress({ ...kept, ...chosen });
  };
  const submit = (event: FormEvent) => { event.preventDefault(); apply(draft); };
  // A choice applies at once, as the Jinja form's auto-submit did; typed values wait for Apply.
  const choose = (key: Filter, value: string) => { const next = { ...draft, [key]: value }; setDraft(next); apply(next); };
  const select = (key: Filter, label: string, choices: Choice[]) => (
    <Labelled id={`request-${key}`} label={label}>
      <NativeSelect id={`request-${key}`} name={key} aria-label={`Filter ${key === 'ip' ? 'IP' : label.toLowerCase()}`} value={draft[key]}
        choices={choices} onChange={(event) => choose(key, event.target.value)} />
    </Labelled>
  );
  const choices = ledger.choices;
  const clear: Record<string, string> = { ...(asked.get('limit') ? { limit: asked.get('limit')! } : {}), ...(ledger.completed ? { completed: '1' } : {}) };
  return (
    <form id="request-filters" onSubmit={submit} aria-label="Request filters" className="flex flex-col gap-3">
      <h3 className="m-0 text-base font-semibold">Find requests</h3>
      <Labelled id="request-q" label="Search requests">
        <Input id="request-q" name="q" type="search" maxLength={256} value={draft.q} placeholder="ID, model, user, IP or trace…"
          onChange={(event) => setDraft({ ...draft, q: event.target.value })} />
      </Labelled>
      {select('level', 'Security level', LEVEL_CHOICES)}
      {!ledger.completed && select('status', 'Status', withChosen('All statuses', choices.status ?? [], draft.status,
        (value) => value === 'unfinished' ? 'Under way / no ending' : value))}
      {select('node', 'Node', withChosen('All nodes', choices.node ?? [], draft.node, nodeName))}
      {select('model', 'Model', withChosen('All models', choices.model ?? [], draft.model))}
      {select('user', 'User', withChosen('All users', choices.user ?? [], draft.user))}
      {select('ip', 'IP', withChosen('All IPs', choices.ip ?? [], draft.ip))}
      <div>
        <Button aria-expanded={more} aria-controls="request-ranges" onClick={() => setMore(!more)}>Date, duration &amp; request ranges</Button>
        <div id="request-ranges" hidden={!more} className="mt-3 flex flex-col gap-3">
          {RANGES.map(({ key, label, type, step }) => (
            <fieldset key={key} className="m-0 flex flex-col gap-1 border-0 p-0">
              <legend className="mb-1 text-sm font-semibold">{label}{key === 'date' ? ` · ${zoneOf(preferences)}` : ''}</legend>
              {(['min', 'max'] as const).map((edge) => {
                const name = `${key}_${edge}` as Filter;
                const caption = edge === 'min' ? 'Minimum' : 'Maximum';
                return <Input key={edge} type={type} name={name} step={step} min={type === 'number' ? 0 : undefined} placeholder={caption}
                  aria-label={`${caption} ${label.toLowerCase()}`} value={draft[name]} onChange={(event) => setDraft({ ...draft, [name]: event.target.value })} />;
              })}
            </fieldset>
          ))}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary">Apply filters</Button>
        <ButtonLink href={'/requests' + (Object.keys(clear).length ? `?${new URLSearchParams(clear)}` : '')}
          onClick={(event) => { event.preventDefault(); setAddress(clear); }}>Clear filters</ButtonLink>
      </div>
    </form>
  );
}

function Ledger({ ledger, asked, preferences }: { ledger: Ledger; asked: URLSearchParams; preferences: TimePreferences }) {
  const sort = asked.get('sort') ?? '';
  const rows = sorted(ledger.rows, sort);
  const exportUrl = `/api/v1/requests?${new URLSearchParams([...new URLSearchParams(ledgerQuery(location.search))].concat([['export', 'csv']]))}`;
  const header = (key: string, label: string) => {
    const current = sort.replace(/^-/, '') === key ? (sort.startsWith('-') ? 'descending' : 'ascending') : null;
    const next = current === 'ascending' ? `-${key}` : key;
    return (
      <button type="button" className="whitespace-nowrap font-semibold" aria-label={`Sort by ${label}${current ? `, now ${current}` : ''}`}
        data-sort={key} aria-pressed={current !== null} onClick={() => keepInAddress({ sort: next })}>
        {label}{current === 'ascending' ? ' ↑' : current === 'descending' ? ' ↓' : ''}
      </button>
    );
  };
  return (
    <Card title="Request activity" className="min-w-0" actions={
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <label className="flex items-center gap-2" htmlFor="request-limit">Results per page
          <NativeSelect id="request-limit" name="limit" className="w-auto" value={String(ledger.limit)}
            choices={ledger.sizes.map((size) => ({ value: String(size), label: String(size) }))}
            onChange={(event) => keepInAddress({ limit: event.target.value, page: null })} />
        </label>
        <ButtonLink href={exportUrl} download>Export page CSV</ButtonLink>
      </div>
    }>
      <p className="mt-0 mb-3 text-sm text-text-muted">Compare recorded status, security and timing before opening the evidence.</p>
      <div role="region" aria-label="Request activity table" tabIndex={0} className="max-h-[44rem] overflow-y-auto">
        <Table id="request-ledger-table" className="min-w-[1110px]" label="Retained request metadata. Compute measurements exclude control node authentication and delivery."
          head={COLUMNS.map(([key, label]) => header(key, label))} end={[5, 6, 7, 8, 9]}
          empty="No requests on record. Clear filters or widen the ranges.">
          {rows.map((row) => (
            <Tr key={row.id} data-record="" data-request-id={String(row.id)}>
              <Td>
                {row.can_open ? <a data-open href={`/requests/${row.id}`} onClick={rememberLedger} className="font-mono font-semibold">#{row.id}</a>
                  : <span className="font-mono font-semibold">#{row.id}</span>}
                <Sub><span data-field="at">{formatInstant(row.at, preferences)}</span></Sub>
              </Td>
              <Td><StatusBadge outcome={row.outcome} state={row.state} error={row.server_error} /></Td>
              <Td data-field="level"><SecurityBadge level={row.level} /></Td>
              <Td><span data-field="model" className="font-medium">{row.model || '—'}</span><Sub><span data-field="node">{nodeName(row.node)}</span></Sub></Td>
              <Td><span data-field="user">{row.user}</span><Sub><span data-field="caller">{row.caller || '—'}</span></Sub></Td>
              <Td data-field="total" className="whitespace-nowrap text-right tabular-nums">
                {seconds(typeof row.compute_total === 'number' ? row.compute_total : row.duration)}
                {typeof row.compute_total !== 'number' && typeof row.duration === 'number' && <Sub>event timestamps</Sub>}
              </Td>
              <Td data-field="waited" className="whitespace-nowrap text-right tabular-nums">{seconds(row.queue_seconds)}</Td>
              <Td data-field="ttft" className="whitespace-nowrap text-right tabular-nums">{seconds(row.first_output_seconds)}</Td>
              <Td className="whitespace-nowrap text-right tabular-nums"><span data-field="input">{tokens(row.prompt_tokens)}</span><Sub><span data-field="output">{tokens(row.answer_tokens)}</span></Sub></Td>
              <Td data-field="cost" className="whitespace-nowrap text-right tabular-nums">{cost(row.cost)}</Td>
            </Tr>
          ))}
        </Table>
      </div>
      <p className="mt-3 mb-0 text-sm text-text-muted">— = not recorded or not applicable. Queue and first output are measured on compute; first output includes queue and model loading. Sorting applies to this page.</p>
    </Card>
  );
}

export function Spans({ report }: { report: Observation }) {
  return (
    <>
      {report.error && <Alert tone="warning" title={report.error} />}
      <p className="my-2 text-sm text-text-muted">Measured within each service. Parallel stages overlap; host timestamps may differ. Response handoff does not prove receipt by the calling application.</p>
      <Table id="observation-spans" label="Observed operations" head={['Operation', 'Service / machine', 'Outcome', 'Seconds', 'Request', 'Span / parent']}
        empty="No retained observation metadata in this scope and window.">
        {report.spans.map((span) => (
          <Tr key={span.id}>
            <Td>
              <span className="text-text-muted">{'↳ '.repeat(Math.min(span.depth ?? 0, 8))}</span>{span.operation}
              {span.job_trace_id && <> · <a href={`/requests?trace_id=${encodeURIComponent(span.job_trace_id)}`}>Job trace</a></>}
              {span.tool_executed ? ' · tool response confirmed' : span.operation === 'tool_execution' ? ' · execution unconfirmed' : ''}
              {span.truncated && ' · truncated'}
            </Td>
            <Td>{span.service} / {span.machine}</Td>
            <Td>{span.outcome}{span.error_code && ` · ${span.error_code}`}{span.uncertainty && <Sub>{span.uncertainty}</Sub>}</Td>
            <Td className="tabular-nums">{span.finished && typeof span.seconds === 'number' ? span.seconds.toFixed(4) : 'Unavailable'}</Td>
            <Td>{span.request_number ? <a href={`/requests/${span.request_number}`}>{span.request_number}</a> : null}</Td>
            <Td><code className="break-all">{span.id}</code><Sub>{span.parent_id || 'Ingress'}{span.parent_unavailable && ' · external or unavailable'}</Sub></Td>
          </Tr>
        ))}
      </Table>
      {report.truncated && <p className="mb-0 text-sm text-warning">Results are truncated. Narrow the window or use paginated API export.</p>}
    </>
  );
}

function TraceSearch({ ledger, asked }: { ledger: Ledger; asked: URLSearchParams }) {
  const applied = Object.fromEntries(TRACE.map((key) => [key, asked.get(key) ?? ''])) as Record<typeof TRACE[number], string>;
  const [draft, setDraft] = useState(applied);
  const appliedKey = JSON.stringify(applied);
  useEffect(() => { setDraft(JSON.parse(appliedKey)); }, [appliedKey]);
  const [open, setOpen] = useState(ledger.observation !== null);
  useEffect(() => { if (ledger.observation !== null) setOpen(true); }, [ledger.observation]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const kept = Object.fromEntries([...asked].filter(([key]) => !(TRACE as readonly string[]).includes(key) && key !== 'page'));
    setAddress({ ...kept, ...Object.fromEntries(Object.entries(draft).filter(([, value]) => value.trim()).map(([key, value]) => [key, value.trim()])), observe: '1' });
  };
  const exported = new URLSearchParams([...new URLSearchParams(ledgerQuery(location.search))].concat([['export', 'jsonl']]));
  return (
    <DisclosureCard title="Trace search" open={open} onToggle={setOpen} id="trace-search">
      <form onSubmit={submit} className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-label="Trace search">
        {TRACE.map((key) => (
          <Labelled key={key} id={`trace-${key}`} label={TRACE_LABELS[key]}>
            <Input id={`trace-${key}`} name={key} maxLength={128} value={draft[key]} onChange={(event) => setDraft({ ...draft, [key]: event.target.value })} />
          </Labelled>
        ))}
        <div className="col-span-full flex flex-wrap gap-2">
          <Button type="submit" variant="primary">Search traces and metrics</Button>
          <ButtonLink href={`/api/v1/requests?${exported}`} download>Export metadata</ButtonLink>
          {applied.request_id && <ButtonLink href={`/api/v1/requests?${new URLSearchParams({ request_id: applied.request_id, since: '0', export: 'receipt' })}`} download>Failure receipt</ButtonLink>}
        </div>
      </form>
      {ledger.observation ? <Spans report={ledger.observation} /> : <p className="mb-0 text-sm text-text-muted">Search to load trace metadata and operational metrics.</p>}
    </DisclosureCard>
  );
}

function OperationalMetrics({ report, opened, preferences }: { report: Operations; opened: boolean; preferences: TimePreferences }) {
  const [open, setOpen] = useState(opened);
  useEffect(() => {
    if (opened && location.hash === '#observation-metrics') document.getElementById('observation-metrics')?.scrollIntoView?.();
  }, [opened]);
  const percent = (value?: number) => `${(value ?? 0).toFixed(1)}%`;
  return (
    <DisclosureCard title="Operational metrics" open={open} onToggle={setOpen} id="observation-metrics">
      <p className="mt-0 text-sm text-text-muted">{report.basis} Window {report.since}–{report.until} (Unix seconds). Benchmarks excluded. Ingress calls and internal operations have separate denominators.</p>
      <Table id="operation-metrics" label="Measured operations by service" end={[3, 4, 5, 6, 7, 8]}
        head={['Service', 'Operation', 'Measurement', 'Count', 'Total', 'p50', 'p95', 'Per second', 'Errors / cancelled']} empty="No measured operations in this window.">
        {report.groups.map((group) => (
          <Tr key={`${group.service}-${group.operation}-${group.metric}`}>
            <Td>{group.service}</Td><Td>{group.operation}</Td><Td>{group.metric}</Td>
            <Td className="text-right tabular-nums">{group.count}</Td>
            <Td className="text-right tabular-nums">{group.total.toFixed(3)}</Td>
            <Td className="text-right tabular-nums">{group.p50 ?? 'Unavailable'}</Td>
            <Td className="text-right tabular-nums">{group.p95 ?? 'Unavailable'}</Td>
            <Td className="text-right tabular-nums">{(group.per_second ?? 0).toFixed(3)}</Td>
            <Td className="text-right tabular-nums">{percent(group.error_percent)} / {percent(group.cancelled_percent)}</Td>
          </Tr>
        ))}
      </Table>
      {report.local && <p className="mb-1 text-sm">Local active spans: {report.local.active} · queue: {report.local.pending} · dropped/sampled: {typeof report.local.dropped === 'object' ? JSON.stringify(report.local.dropped) : report.local.dropped}</p>}
      {(report.sources ?? []).map((source) => (
        <p key={source.machine} className="mb-1 text-sm" data-observation-source={source.machine}>
          <strong>{source.machine}</strong>: {source.fresh ? 'Fresh' : 'Stale / unknown'} · last health received {source.received ? <time dateTime={source.received}>{formatInstant(source.received, preferences)}</time> : formatInstant(source.received, preferences)}
          {' '}· recording {source.recording === true ? 'On' : source.recording === false ? 'Off' : 'Unavailable'}
          {' '}· forwarding backlog {source.backlog_count ?? 'Unavailable'} · oldest unforwarded age {source.backlog_age_seconds ?? 'Unavailable'} s
          {' '}· dropped/sampled {JSON.stringify(source.dropped ?? {})}
        </p>
      ))}
    </DisclosureCard>
  );
}

function ClientAccess({ ledger, preferences }: { ledger: Ledger; preferences: TimePreferences }) {
  const [open, setOpen] = useState(false);
  return (
    <DisclosureCard title="Client access" open={open} onToggle={setOpen} id="client-access">
      <Table id="client-access-table" label="Client key accesses by IP" end={[4, 5]}
        head={['IP', 'User', 'First seen', 'Last seen', 'Accepted attempts', 'Rejected attempts']} empty="No client key accesses recorded.">
        {ledger.accesses.map((access) => (
          <Tr key={`${access.ip}-${access.user ?? ''}`}>
            <Td>{access.ip}</Td><Td>{access.user || 'Unknown key'}</Td>
            <Td>{formatInstant(access.first_at, preferences)}</Td><Td>{formatInstant(access.last_at, preferences)}</Td>
            <Td className="text-right tabular-nums">{access.accepted}</Td><Td className="text-right tabular-nums">{access.failed}</Td>
          </Tr>
        ))}
      </Table>
    </DisclosureCard>
  );
}

/** Model requests (`/requests`): the retained requests in scope, their filters, trace search and client access. */
export function Requests() {
  const address = useAddress();
  const query = ledgerQuery(address);
  const asked = new URLSearchParams(address);
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const [held, setHeld] = useState(false);
  const page = Number(asked.get('page') ?? '1');
  // The first page follows new requests every five seconds, unless a filter is being changed.
  const every = usePolling(5000, held || page > 1);
  const result = useQuery({ ...ledgerQueryOptions(query), placeholderData: keepPreviousData, refetchInterval: every });
  const ledger = result.data;
  const link = (number: number) => {
    const values = { ...Object.fromEntries(asked), page: number > 1 ? String(number) : '' };
    const shown = Object.fromEntries(Object.entries(values).filter(([, value]) => value));
    return { href: '/requests?' + new URLSearchParams(shown), go: () => setAddress(shown) };
  };
  return (
    <div id="requests-report" className="flex flex-col gap-4">
      <PageHeader title="Model requests" />
      {result.isError && <Alert tone="danger" title={result.error instanceof ApiError ? result.error.message : 'The request ledger is not answering.'}
        action={<ButtonLink href="/requests" onClick={(event) => { event.preventDefault(); setAddress({}); }}>Clear filters</ButtonLink>} />}
      {!ledger && !result.isError && <Skeleton className="h-64" />}
      {ledger && (
        <>
          {ledger.filter_error && <div role="alert"><Alert tone="danger" title={ledger.filter_error} /></div>}
          <section aria-label="Request overview" className="flex flex-col gap-2">
            <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <div id="kpi-matching"><StatTile label="Matching requests" value={ledger.total} /><Sub>all filtered retained requests</Sub></div>
              <div id="kpi-unfinished"><StatTile label="No ending recorded" value={ledger.stats.unfinished} /><Sub>on this page · live state unverified</Sub></div>
              <div id="kpi-errors"><StatTile label="Server errors" value={ledger.stats.error_percent === null ? '—' : `${ledger.stats.error_percent}%`} />
                <Sub>{ledger.stats.errors} / {ledger.stats.endings} endings on this page</Sub></div>
              <div id="kpi-p95"><StatTile label="p95 compute total" value={seconds(ledger.stats.p95)} /><Sub>{ledger.stats.measured} measured endings on this page</Sub></div>
            </div>
            <p className="m-0 text-sm text-text-muted">Page measurements cover {ledger.stats.sample} retained requests; benchmarks excluded. Missing timings remain unavailable.</p>
          </section>
          <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[14rem_minmax(0,1fr)]">
            <aside aria-label="Request filters" className="min-w-0">
              <Filters ledger={ledger} asked={asked} preferences={preferences} onDirty={setHeld} />
            </aside>
            <section aria-label="Request activity" className="flex min-w-0 flex-col gap-3">
              <Ledger ledger={ledger} asked={asked} preferences={preferences} />
              <Pager total={ledger.total} page={ledger.page} pages={ledger.pages} link={link} />
            </section>
          </div>
          <TraceSearch ledger={ledger} asked={asked} />
          {ledger.operations && <OperationalMetrics report={ledger.operations} opened={asked.get('observe') === '1'} preferences={preferences} />}
          <ClientAccess ledger={ledger} preferences={preferences} />
        </>
      )}
    </div>
  );
}
