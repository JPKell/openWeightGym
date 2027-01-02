import { Button, Card, Input, StatTile } from '@jpkell/ui';
import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { copyText } from '../clipboard';
import { keepInAddress, useAddress } from '../hooks/address';
import { formatClock, formatInstant, fromLocalInput, toLocalInput, zoneOf, type TimePreferences } from '../time';
import { Labelled } from './Labelled';
import { NativeSelect } from './NativeSelect';
import { Sub } from './Table';

/** One journal entry (`system_log_views.workspace`): its original text, message, inferred level and instant. */
export interface Entry {
  id: string; index: number; raw: string; message: string; node: string; source: string; level: string;
  at: string | null; epoch: number | null;
}
/** A journal as `system_log_views.workspace` gives it. */
export interface Entries { entries: Entry[]; count: number; errors: number; warnings: number; duration: string }

const LINES = ['100', '200', '500', '1000', '2000', '5000'];
const LEVELS = [{ value: 'all', label: 'All levels' }, { value: 'attention', label: 'Errors & warnings' }, { value: 'error', label: 'Error' },
  { value: 'warning', label: 'Warning' }, { value: 'info', label: 'Info' }, { value: 'debug', label: 'Debug' }, { value: 'unclassified', label: 'Unclassified' }];
const PAGE = 20;
const TONE: Record<string, string> = { error: 'text-danger', warning: 'text-warning', info: 'text-info', debug: 'text-text-muted', unclassified: 'text-text-muted' };
const levelText = (level: string) => level[0].toUpperCase() + level.slice(1);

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

/**
 * How much to read: the page's own choices (`children`), the last lines, and the seconds around a moment. Each change is kept in
 * the address (`lines`, `at`, `before`, `after`) and fetches the log again.
 */
export function LogWindow({ data, preferences, children }: {
  data: { lines: string; at: string; before: number; after: number }; preferences: TimePreferences; children: ReactNode;
}) {
  const [before, setBefore] = useState(String(data.before));
  const [after, setAfter] = useState(String(data.after));
  useEffect(() => { setBefore(String(data.before)); setAfter(String(data.after)); }, [data.before, data.after]);
  const apply = (values: Record<string, string | null>) => keepInAddress(values, { lines: '200', before: '60', after: '15' });
  const lines = LINES.includes(data.lines) ? LINES : [...LINES, data.lines];
  return (
    <form id="journal-filters" className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-system-logs-1"
      onSubmit={(event) => { event.preventDefault(); apply({ before, after }); }}>
      {children}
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
function Summary({ journal, offline, preferences }: { journal: Entries; offline: boolean; preferences: TimePreferences }) {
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
                disabled={!bucket.total || offline}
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

/** The entries the address asks for (`find`, `level`, `order`), for the explorer and for an export. */
export function useLogView(entries: Entry[]) {
  const asked = new URLSearchParams(useAddress());
  const find = asked.get('find') ?? '';
  const level = asked.get('level') ?? 'all';
  const order = asked.get('order') === 'oldest' ? 'oldest' : 'newest';
  return { find, level, order, filtered: useMemo(() => filterEntries(entries, find, level, order), [entries, find, level, order]) };
}

/** Save these entries' original text as a file, and say so. */
export function exportEntries(entries: Entry[], name: string): string {
  const url = URL.createObjectURL(new Blob([entries.map((row) => row.raw).join('\n') + '\n'], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url; link.download = `${name}.txt`.replace(/[^\w.-]/g, '_'); link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return `Exported ${entries.length} entries.`;
}

/**
 * A log to read, for System logs and App logs: counts and output over time, entries searched, filtered and paged in the address
 * (`find`, `level`, `order`, `wrap`, `page`), and the selected entry's whole output with its surroundings. `facts` are the selected
 * entry's rows, `where` says in words where an entry is from, `actions` are the page's own buttons for it.
 */
export function LogExplorer({ journal, offline = false, preferences, facts, where, empty, actions, note = '', area }: {
  journal: Entries; offline?: boolean; preferences: TimePreferences; facts: (entry: Entry) => [string, string][]; where: (entry: Entry) => string;
  empty: { title: string; text: string }; actions?: (entry: Entry) => ReactNode; note?: string; area?: RefObject<HTMLDivElement | null>;
}) {
  const asked = new URLSearchParams(useAddress());
  const entries = journal.entries;
  const { find, level, order, filtered } = useLogView(entries);
  const wrap = asked.get('wrap') !== '0';
  const [selected, setSelected] = useState<string | null>(null);
  const [said, setSaid] = useState('');
  const raw = useRef<HTMLPreElement>(null);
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
  const highlight = (text: string) => {
    if (!words.length) return text;
    const expression = new RegExp(`(${words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
    return text.split(expression).map((part, index) => index % 2 ? <mark key={index}>{part}</mark> : part);
  };

  return (
    <>
      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-aside-24rem">
        <div className="flex min-w-0 flex-col gap-4">
          <Summary journal={journal} offline={offline} preferences={preferences} />
          <Card>
            <div id="journal-panel" className="flex flex-col gap-2">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-aside-12rem">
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
              <div ref={area} id="journal-scroll" className="max-h-36rem overflow-auto rounded-md border border-border">
                <table id="printed" className="w-full border-collapse text-sm" aria-label="Log entries">
                  <thead className="sr-only"><tr><th scope="col">Entry</th></tr></thead>
                  <tbody>
                    {shown.map((row) => (
                      <tr key={row.id} className="border-b border-border last:border-0"><td className="p-0">
                        <button type="button" data-entry={row.id} aria-pressed={row.id === entry?.id} onClick={() => { if (!getSelection()?.toString()) choose(row); }}
                          onKeyDown={(event) => step(event, row)}
                          aria-label={`${clock(row)}, ${levelText(row.level)}, ${where(row)}: ${row.message}`}
                          className="grid w-full grid-cols-system-logs-2 items-baseline gap-2 px-2 py-1.5 text-left aria-pressed:bg-highlight-soft hover:bg-surface-sunken">
                          <span className="text-xs text-text-muted">{row.index + 1}</span>
                          <time className="font-mono text-xs" dateTime={row.at ?? undefined}>{clock(row)}</time>
                          <Level level={row.level} />
                          <span className={`font-mono text-xs ${wrap ? 'break-words whitespace-pre-wrap' : 'truncate'}`}>{highlight(row.message)}</span>
                        </button>
                      </td></tr>
                    ))}
                    {!shown.length && <tr id="empty-state"><td className="p-6 text-center">
                      <strong className="block">{entries.length ? 'No matching entries' : empty.title}</strong>
                      <p className="m-0 mb-2 text-text-muted">{entries.length ? 'Try another phrase or choose a different level.' : empty.text}</p>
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
                  <dl className="m-0 grid grid-cols-rail-6rem gap-1 text-sm">
                    <dt className="text-text-muted">Timestamp</dt><dd className="m-0" id="detail-at">{entry.at ? formatInstant(entry.at, preferences, true, true) : 'Not recorded'}</dd>
                    {facts(entry).map(([name, value]) => <Fragment key={name}><dt className="text-text-muted">{name}</dt><dd className="m-0">{value}</dd></Fragment>)}
                  </dl>
                  <div className="flex items-center justify-between gap-2"><strong className="text-sm">Original output</strong><Button id="copy-entry" onClick={() => void copy()}>Copy entry</Button></div>
                  <pre ref={raw} id="detail-raw" tabIndex={0} aria-label="Original log output"
                    className="m-0 max-h-64 overflow-auto rounded-md border border-border bg-surface-sunken p-2 text-xs whitespace-pre-wrap break-words">{entry.raw}</pre>
                  <div className="flex flex-wrap gap-2">
                    <Button id="around-entry" disabled={!entry.at || offline} onClick={() => keepInAddress({ at: entry.at, before: '60', after: '60' })}>±60 s around entry</Button>
                    {actions?.(entry)}
                  </div>
                  <div className="border-t border-border pt-3"><strong className="text-sm">Surrounding output</strong>
                    <div id="entry-context" className="mt-1 flex flex-col">
                      {context.map((row) => (
                        <button key={row.id} type="button" aria-current={row.id === entry.id} data-context
                          className="grid grid-cols-rail-5-5rem gap-2 rounded-sm px-1 py-0.5 text-left text-xs aria-current-true:bg-highlight-soft hover:bg-surface-sunken"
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
      {(said || note) && <p id="journal-feedback" className="m-0 text-sm text-text-muted" role="status" aria-live="polite">{[note, said].filter(Boolean).join(' ')}</p>}
    </>
  );
}
