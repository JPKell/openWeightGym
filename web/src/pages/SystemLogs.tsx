import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Button, Card, Input, PageHeader, Skeleton, StatTile } from '@jpkell/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { shellQuery } from '../api';
import { AskModel } from '../components/AskModel';
import { Labelled } from '../components/Labelled';
import { NativeSelect } from '../components/NativeSelect';
import { Sub } from '../components/Table';
import { keepInAddress, useAddress } from '../hooks/address';
import { formatClock, formatInstant, fromLocalInput, toLocalInput, zoneOf, type TimePreferences } from '../time';
import { nodeName } from './requests/api';
import { copyText } from '../clipboard';

/** One journal entry (`system_log_views.workspace`): its original text, message, inferred level and instant. */
export interface Entry {
  id: string; index: number; raw: string; message: string; node: string; source: string; level: string;
  at: string | null; epoch: number | null;
}
/** `GET /api/v1/output`. */
export interface Journal {
  nodes: string[]; node: string; sources: string[]; source: string; lines: string; at: string; before: number; after: number;
  offline: boolean; fetched: string | null; problem: string; command: string; log: string; models: string[];
  journal: { entries: Entry[]; count: number; errors: number; warnings: number; duration: string };
}

const FETCHED = ['node', 'source', 'lines', 'at', 'before', 'after'];
const LINES = ['100', '200', '500', '1000', '2000', '5000'];
const LEVELS = [{ value: 'all', label: 'All levels' }, { value: 'attention', label: 'Errors & warnings' }, { value: 'error', label: 'Error' },
  { value: 'warning', label: 'Warning' }, { value: 'info', label: 'Info' }, { value: 'debug', label: 'Debug' }, { value: 'unclassified', label: 'Unclassified' }];
const PAGE = 20;
const TONE: Record<string, string> = { error: 'text-danger', warning: 'text-warning', info: 'text-info', debug: 'text-text-muted', unclassified: 'text-text-muted' };
const levelText = (level: string) => level[0].toUpperCase() + level.slice(1);

/** The address's journal parameters, as the API takes them; the view's own (find, level, order, wrap, page) stay in the page. */
export function journalQuery(search: string): string {
  const asked = new URLSearchParams(search);
  return new URLSearchParams(FETCHED.flatMap((name) => asked.get(name) ? [[name, asked.get(name)!]] : [])).toString();
}
export const journalQueryOptions = (query: string) => ({
  queryKey: ['system-logs', query] as const,
  queryFn: () => apiFetch<Journal>('/api/v1/output' + (query ? `?${query}` : '')),
});

/** Entries that match every word of `find` and the level, newest or oldest first; entries without a time go last. */
export function filterEntries(entries: Entry[], find: string, level: string, order: string): Entry[] {
  const words = find.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  const direction = order === 'oldest' ? 1 : -1;
  return entries
    .filter((row) => (level === 'all' || (level === 'attention' ? ['error', 'warning'].includes(row.level) : row.level === level))
      && words.every((word) => row.raw.toLocaleLowerCase().includes(word)))
    .sort((a, b) => {
      if (a.epoch === null || b.epoch === null) return a.epoch === b.epoch ? direction * (a.index - b.index) : a.epoch === null ? 1 : -1;
      return direction * (a.epoch - b.epoch || a.index - b.index);
    });
}

/** Twenty-four time windows over the timestamped entries, each with its errors, warnings and the rest. */
export function buckets(entries: Entry[]) {
  const rows = entries.filter((row) => row.epoch !== null).sort((a, b) => a.epoch! - b.epoch!);
  if (!rows.length) return [];
  const first = rows[0].epoch!, last = rows.at(-1)!.epoch!, span = Math.max(1, last - first + 1);
  const windows = Array.from({ length: 24 }, (_, index) => {
    const start = first + Math.ceil((index * span) / 24);
    return { start, end: Math.max(start, first + Math.ceil(((index + 1) * span) / 24) - 1), error: 0, warning: 0, other: 0, total: 0 };
  });
  for (const row of rows) {
    const bucket = windows[Math.min(23, Math.floor(((row.epoch! - first) / span) * 24))];
    bucket.total += 1;
    if (row.level === 'error' || row.level === 'warning') bucket[row.level] += 1; else bucket.other += 1;
  }
  return windows;
}

const iso = (epoch: number) => new Date(epoch * 1000).toISOString().replace('.000Z', 'Z');

function Level({ level }: { level: string }) {
  return <span className={`text-xs font-semibold tracking-wide uppercase ${TONE[level] ?? ''}`} data-level={level}>{levelText(level)}</span>;
}

/** The node, source, how many lines and the time window: each change fetches the journal again. */
function Filters({ data, preferences }: { data: Journal; preferences: TimePreferences }) {
  const [before, setBefore] = useState(String(data.before));
  const [after, setAfter] = useState(String(data.after));
  useEffect(() => { setBefore(String(data.before)); setAfter(String(data.after)); }, [data.before, data.after]);
  const apply = (values: Record<string, string | null>) => keepInAddress(values, { lines: '200', before: '60', after: '15' });
  const lines = LINES.includes(data.lines) ? LINES : [...LINES, data.lines];
  return (
    <form id="journal-filters" className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_8rem_minmax(14rem,1.3fr)_1fr]"
      onSubmit={(event) => { event.preventDefault(); apply({ before, after }); }}>
      <Labelled id="node" label="Node">
        <NativeSelect id="node" value={data.node} onChange={(event) => apply({ node: event.target.value })}
          choices={data.nodes.map((node) => ({ value: node, label: nodeName(node) }))} />
      </Labelled>
      <Labelled id="source" label="Source">
        <NativeSelect id="source" value={data.source} onChange={(event) => apply({ source: event.target.value })}
          choices={data.sources.map((name) => ({ value: name, label: name }))} />
      </Labelled>
      <Labelled id="lines" label="Last lines">
        <NativeSelect id="lines" value={data.lines} onChange={(event) => apply({ lines: event.target.value })} choices={lines.map((value) => ({ value, label: value }))} />
      </Labelled>
      <Labelled id="at" label="Around this moment">
        <div className="flex min-w-0 gap-1">
          <Input id="at" type="datetime-local" step={1} className="min-w-0 flex-1" value={toLocalInput(data.at, preferences)}
            onChange={(event) => apply({ at: fromLocalInput(event.target.value, preferences) || null })} />
          <Button variant="ghost" id="clear-window" aria-label="Clear time window" title="Clear time window" onClick={() => apply({ at: null })}>×</Button>
        </div>
      </Labelled>
      <Labelled id="before" label="Seconds before / after">
        <div className="flex items-center gap-1">
          <Input id="before" type="number" min={0} step="any" aria-label="Seconds before" value={before} onChange={(event) => setBefore(event.target.value)}
            onBlur={() => apply({ before })} />
          <span aria-hidden="true">/</span>
          <Input id="after" type="number" min={0} step="any" aria-label="Seconds after" value={after} onChange={(event) => setAfter(event.target.value)}
            onBlur={() => apply({ after })} />
        </div>
      </Labelled>
    </form>
  );
}

/** Entries, errors, warnings and time covered, with the output over time as 24 windows; a window opens its moment. */
function Summary({ data, preferences }: { data: Journal; preferences: TimePreferences }) {
  const { journal } = data;
  const windows = useMemo(() => buckets(journal.entries), [journal.entries]);
  const most = Math.max(1, ...windows.map((bucket) => bucket.total));
  const clock = (epoch: number) => formatClock(iso(epoch), preferences);
  const first = windows[0]?.start, last = windows.at(-1)?.end;
  return (
    <section aria-label="Journal overview" className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <div id="total-count"><StatTile label="Entries" value={journal.count} /></div>
        <div id="error-count"><StatTile label="Errors" value={journal.errors} /></div>
        <div id="warning-count"><StatTile label="Warnings" value={journal.warnings} /></div>
        <div id="time-range"><StatTile label="Time covered" value={journal.duration} />{first !== undefined && <Sub>{clock(first)}–{clock(last!)}</Sub>}</div>
      </div>
      <div className="rounded-md border border-border bg-surface p-3">
        <strong className="text-sm">Output over time</strong>
        <div id="volume-chart" className="mt-2 flex h-11 items-end gap-0.5" role="group" aria-label="Journal entries by time window" title={`Times in ${zoneOf(preferences)}`}>
          {windows.length ? windows.map((bucket) => {
            const label = `${clock(bucket.start)}–${clock(bucket.end)}: ${bucket.total} entries, ${bucket.error} errors, ${bucket.warning} warnings`;
            return (
              <button key={bucket.start} type="button" data-bucket className="flex h-full flex-1 flex-col-reverse disabled:cursor-default" title={label} aria-label={label}
                disabled={!bucket.total || data.offline}
                onClick={() => keepInAddress({ at: iso(bucket.start), before: '0', after: String(bucket.end - bucket.start) })}>
                {(['other', 'warning', 'error'] as const).map((kind) => (
                  <span key={kind} className={kind === 'error' ? 'bg-danger' : kind === 'warning' ? 'bg-warning' : 'bg-info'} style={{ height: `${(bucket[kind] / most) * 38}px` }} />
                ))}
              </button>
            );
          }) : <span className="text-sm text-text-muted">No timestamped output</span>}
        </div>
        <p className="m-0 mt-1 flex justify-between gap-2 text-xs text-text-muted">
          <span>{first !== undefined ? clock(first) : ''}</span>
          <span className="flex items-center gap-1"><i className="inline-block size-2 rounded-full bg-danger" /> Error <i className="inline-block size-2 rounded-full bg-warning" /> Warning <i className="inline-block size-2 rounded-full bg-info" /> Other</span>
          <span>{last !== undefined ? clock(last) : ''}</span>
        </p>
      </div>
    </section>
  );
}

/**
 * System logs (`/output`): one program's journal on one node, searchable and paged, with the selected entry's whole
 * output and surroundings, and a local model to ask about it. The address holds what is fetched (node, source,
 * lines, the moment and its window) and the view (find, level, order, wrap, page).
 */
export function SystemLogs() {
  const search = useAddress();
  const asked = new URLSearchParams(search);
  const query = journalQuery(search);
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const result = useQuery({ ...journalQueryOptions(query), placeholderData: keepPreviousData });
  const data = result.data;
  const find = asked.get('find') ?? '';
  const level = asked.get('level') ?? 'all';
  const order = asked.get('order') === 'oldest' ? 'oldest' : 'newest';
  const wrap = asked.get('wrap') !== '0';
  const [selected, setSelected] = useState<string | null>(null);
  const [said, setSaid] = useState('');
  const [picked, setPicked] = useState<{ text: string; at: number } | null>(null);
  const journalArea = useRef<HTMLDivElement>(null);
  const raw = useRef<HTMLPreElement>(null);
  const entries = useMemo(() => data?.journal.entries ?? [], [data]);
  const filtered = useMemo(() => filterEntries(entries, find, level, order), [entries, find, level, order]);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
  const page = Math.min(pages, Math.max(1, Number(asked.get('page')) || 1)) - 1;
  const shown = filtered.slice(page * PAGE, (page + 1) * PAGE);
  const entry = filtered.find((row) => row.id === selected) ?? shown[0] ?? null;
  const view = (values: Record<string, string | null>) => keepInAddress(values, { level: 'all', order: 'newest', wrap: '1', page: '1' });
  const clock = (row: Entry) => formatClock(row.at, preferences);
  const words = find.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);

  const choose = (row: Entry, focus = false) => {
    const index = filtered.findIndex((one) => one.id === row.id);
    setSelected(row.id);
    if (Math.floor(index / PAGE) !== page) view({ page: String(Math.floor(index / PAGE) + 1) });
    if (focus) requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-entry="${row.id}"]`)?.focus());
  };
  const step = (event: KeyboardEvent, row: Entry) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const next = filtered[filtered.findIndex((one) => one.id === row.id) + (event.key === 'ArrowDown' ? 1 : -1)];
    if (next) choose(next, true);
  };
  const context = useMemo(() => {
    if (!entry) return [];
    const chronological = [...entries].sort((a, b) => a.epoch !== null && b.epoch !== null ? a.epoch - b.epoch || a.index - b.index
      : a.epoch === null && b.epoch === null ? a.index - b.index : a.epoch === null ? 1 : -1);
    const at = chronological.findIndex((one) => one.id === entry.id);
    return chronological.slice(Math.max(0, at - 2), at + 3);
  }, [entries, entry]);
  const copy = async () => {
    if (!entry) return;
    try { await copyText(entry.raw); setSaid('Original entry copied.'); } catch {
      const range = document.createRange();
      if (raw.current) range.selectNodeContents(raw.current);
      getSelection()?.removeAllRanges(); getSelection()?.addRange(range);
      setSaid('Original output selected. Press Ctrl+C or Command+C to copy.');
    }
  };
  const exportView = () => {
    if (!data) return;
    const url = URL.createObjectURL(new Blob([filtered.map((row) => row.raw).join('\n') + '\n'], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url; link.download = `system-logs-${data.node}-${data.source}.txt`.replace(/[^\w.-]/g, '_'); link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setSaid(`Exported ${filtered.length} entries.`);
  };
  const highlight = (text: string) => {
    if (!words.length) return text;
    const expression = new RegExp(`(${words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
    return text.split(expression).map((part, index) => index % 2 ? <mark key={index}>{part}</mark> : part);
  };

  return (
    <div id="system-log-explorer" className="flex flex-col gap-4">
      <PageHeader title="System logs" actions={<>
        <Button id="export" disabled={!filtered.length} onClick={exportView}>Export filtered logs</Button>
        <Button id="refresh" variant="primary" onClick={() => void result.refetch()} disabled={result.isFetching}>Refresh</Button>
      </>} />
      {result.isError && <Alert tone="danger" title={result.error instanceof ApiError ? result.error.message : 'System logs are not answering.'} />}
      {!data ? !result.isError && <Skeleton className="h-96" /> : (
        <>
          {data.problem && <Alert tone="danger" title={data.problem} />}
          {data.offline && <div id="journal-offline"><Alert tone="warning" title={`Node ${nodeName(data.node)} is unavailable.${data.fetched
            ? ` Showing logs last fetched ${formatInstant(data.fetched, preferences)}. These lines may be out of date.` : ' No logs have been fetched for these filters yet.'}`} /></div>}
          <Filters data={data} preferences={preferences} />
          <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 xl:grid-cols-[minmax(0,1fr)_24rem]">
            <div className="flex min-w-0 flex-col gap-4">
              <Summary data={data} preferences={preferences} />
              <Card>
                <div id="journal-panel" className="flex flex-col gap-2">
                  <div className="grid grid-cols-[minmax(0,1fr)] gap-2 sm:grid-cols-[minmax(0,1fr)_12rem]">
                    <Labelled id="search" label={<span className="sr-only">Find a line</span>}>
                      <Input id="search" type="search" placeholder="Find a message, request ID or exact phrase…" value={find} spellCheck={false} autoCapitalize="none"
                        onChange={(event) => { view({ find: event.target.value || null, page: null }); setSelected(null); }} />
                    </Labelled>
                    <Labelled id="level" label={<span className="sr-only">Log level</span>}>
                      <NativeSelect id="level" value={level} onChange={(event) => { view({ level: event.target.value, page: null }); setSelected(null); }} choices={LEVELS} />
                    </Labelled>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm text-text-muted" id="visible-count" role="status" aria-live="polite">
                      {filtered.length === entries.length ? `${entries.length} entries` : `${filtered.length} / ${entries.length} entries`} · {zoneOf(preferences)}</span>
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="flex items-center gap-1 text-sm"><input type="checkbox" id="wrap" className="size-4 accent-highlight" checked={wrap}
                        onChange={(event) => view({ wrap: event.target.checked ? null : '0' })} />Wrap lines</label>
                      <Button variant="ghost" id="clear-search" onClick={() => view({ find: null, level: null, page: null })}>Clear filters</Button>
                      <NativeSelect id="sort" aria-label="Log order" value={order} onChange={(event) => view({ order: event.target.value, page: null })}
                        choices={[{ value: 'newest', label: 'Newest first' }, { value: 'oldest', label: 'Oldest first' }]} />
                    </div>
                  </div>
                  <div ref={journalArea} id="journal-scroll" className="max-h-[36rem] overflow-auto rounded-md border border-border">
                    <table id="printed" className="w-full border-collapse text-sm" aria-label="Log entries">
                      <thead className="sr-only"><tr><th scope="col">Entry</th></tr></thead>
                      <tbody>
                        {shown.map((row) => (
                          <tr key={row.id} className="border-b border-border last:border-0"><td className="p-0">
                            <button type="button" data-entry={row.id} aria-pressed={row.id === entry?.id} onClick={() => { if (!getSelection()?.toString()) choose(row); }}
                              onKeyDown={(event) => step(event, row)}
                              aria-label={`${clock(row)}, ${levelText(row.level)}, ${row.source} on ${nodeName(row.node)}: ${row.message}`}
                              className="grid w-full grid-cols-[3rem_5.5rem_6.5rem_minmax(0,1fr)] items-baseline gap-2 px-2 py-1.5 text-left aria-pressed:bg-highlight-soft hover:bg-surface-sunken">
                              <span className="text-xs text-text-muted">{row.index + 1}</span>
                              <time className="font-mono text-xs" dateTime={row.at ?? undefined}>{clock(row)}</time>
                              <Level level={row.level} />
                              <span className={`font-mono text-xs ${wrap ? 'break-words whitespace-pre-wrap' : 'truncate'}`}>{highlight(row.message)}</span>
                            </button>
                          </td></tr>
                        ))}
                        {!shown.length && <tr id="empty-state"><td className="p-6 text-center">
                          <strong className="block">{entries.length ? 'No matching entries' : data.offline ? 'No saved journal entries' : 'No journal entries'}</strong>
                          <p className="m-0 mb-2 text-text-muted">{entries.length ? 'Try another phrase or choose a different level.' : 'Choose another source or time window.'}</p>
                          {entries.length > 0 && <Button id="empty-reset" onClick={() => view({ find: null, level: null, page: null })}>Reset filters</Button>}
                        </td></tr>}
                      </tbody>
                    </table>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm text-text-muted" id="page-summary">{filtered.length ? `${page * PAGE + 1}–${Math.min((page + 1) * PAGE, filtered.length)} of ${filtered.length}` : '0 entries'}</span>
                    <div className="flex gap-2">
                      <Button id="previous" disabled={page === 0} onClick={() => { setSelected(null); view({ page: String(page) }); }}>Previous</Button>
                      <Button id="next" disabled={page + 1 >= pages} onClick={() => { setSelected(null); view({ page: String(page + 2) }); }}>Next</Button>
                    </div>
                  </div>
                </div>
              </Card>
            </div>
            <aside aria-label="Selected log entry" className="min-w-0 xl:sticky xl:top-4">
              <Card title="Inspect entry">
                <div id="detail-panel">
                  {!entry ? <p className="m-0 text-text-muted">Select an entry to inspect its complete output.</p> : (
                    <div className="flex flex-col gap-3">
                      <div className="flex items-center justify-between gap-2"><Level level={entry.level} /><span className="text-sm text-text-muted" id="detail-id">Line {entry.index + 1}</span></div>
                      <h3 className="m-0 text-base font-semibold break-words" id="detail-message">{entry.message}</h3>
                      <dl className="m-0 grid grid-cols-[6rem_minmax(0,1fr)] gap-1 text-sm">
                        <dt className="text-text-muted">Timestamp</dt><dd className="m-0" id="detail-at">{entry.at ? formatInstant(entry.at, preferences, true, true) : 'Not recorded'}</dd>
                        <dt className="text-text-muted">Node</dt><dd className="m-0">{nodeName(entry.node)}</dd>
                        <dt className="text-text-muted">Source</dt><dd className="m-0">{entry.source}</dd>
                      </dl>
                      <div className="flex items-center justify-between gap-2"><strong className="text-sm">Original output</strong><Button id="copy-entry" onClick={() => void copy()}>Copy entry</Button></div>
                      <pre ref={raw} id="detail-raw" tabIndex={0} aria-label="Original log output"
                        className="m-0 max-h-64 overflow-auto rounded-md border border-border bg-surface-sunken p-2 text-xs whitespace-pre-wrap break-words">{entry.raw}</pre>
                      <div className="flex flex-wrap gap-2">
                        <Button id="around-entry" disabled={!entry.at || data.offline} onClick={() => keepInAddress({ at: entry.at, before: '60', after: '60' })}>±60 s around entry</Button>
                        {data.models.length > 0 && !data.offline && <Button id="ask-entry" onClick={() => {
                          setPicked({ text: entry.raw, at: Date.now() });
                          requestAnimationFrame(() => { document.getElementById('analysis-panel')?.scrollIntoView?.({ block: 'nearest' }); document.getElementById('words')?.focus(); });
                        }}>Ask a local model</Button>}
                      </div>
                      <div className="border-t border-border pt-3"><strong className="text-sm">Surrounding output</strong>
                        <div id="entry-context" className="mt-1 flex flex-col">
                          {context.map((row) => (
                            <button key={row.id} type="button" aria-current={row.id === entry.id} data-context
                              className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-2 rounded-sm px-1 py-0.5 text-left text-xs aria-[current=true]:bg-highlight-soft hover:bg-surface-sunken"
                              onClick={() => { view({ find: null, level: null }); setSelected(row.id); }}>
                              <time className="font-mono">{clock(row)}</time><span className="truncate">{row.message}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </Card>
            </aside>
          </div>
          {said && <p id="journal-feedback" className="m-0 text-sm text-text-muted" role="status" aria-live="polite">{said}</p>}
          {data.command && (
            <details id="journal-command-disclosure" className="min-w-0">
              <summary className="cursor-pointer font-semibold">Journal command</summary>
              <pre className="mt-2 mb-2 overflow-auto rounded-md border border-border bg-surface-sunken p-2 text-xs"><code>{data.command}</code></pre>
              <p className="m-0 text-sm text-text-muted">Levels are inferred from text. Original output is preserved.{data.fetched ? ` Fetched ${formatInstant(data.fetched, preferences)}.` : ''}</p>
            </details>
          )}
          {data.log && !data.offline && <div id="analysis-panel"><AskModel log={data.log} models={data.models} lines={journalArea} picked={picked} /></div>}
        </>
      )}
    </div>
  );
}
