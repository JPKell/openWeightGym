import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Badge, Button, Card, Input, PageHeader, Skeleton, StatTile } from '@jpkell/ui';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { shellQuery } from '../api';
import { copied, copyText } from '../clipboard';
import { Labelled } from '../components/Labelled';
import { ViewLink } from '../components/links';
import { NativeSelect } from '../components/NativeSelect';
import { setAddress, useAddress } from '../hooks/address';
import { count, isoOf, shown, size } from '../format';
import { formatInstant, type TimePreferences } from '../time';
import {
  archiveUrl, contextOf, currentDirectory, directoryUrl, matching, opened, previewed, recordUrl, sortOf, sorted,
  type Fingerprint, type RecordedFile,
} from './fingerprints/archive';

/** `GET /api/v1/fingerprints`. */
export interface FingerprintArchive { fingerprints: Fingerprint[]; may_see_log: boolean }

export const fingerprintsQuery = () => ({
  queryKey: ['fingerprints'] as const,
  queryFn: () => apiFetch<FingerprintArchive>('/api/v1/fingerprints'),
});

const COLUMNS = ['Fingerprint', 'Model, then', 'First seen', 'File', 'Context'];
const button = 'inline-flex h-control items-center rounded-md border border-border-strong px-4 text-sm font-semibold no-underline';

/** Go to an address of this page (a record, or the archive again) as a new history entry, so Back returns. */
function open(href: string) {
  history.pushState(history.state, '', href);
  dispatchEvent(new PopStateEvent('popstate'));
  scrollTo({ top: 0 });
}

/** Save values as a JSON file. */
function download(name: string, value: unknown) {
  const link = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' })), download: name,
  });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

const copy = (text: string) => (event: MouseEvent<HTMLButtonElement>) => {
  const target = event.currentTarget;
  void copyText(text).then(() => copied(target));
};

function When({ at, preferences }: { at: string | null; preferences: TimePreferences }) {
  const iso = isoOf(at);
  return iso ? <time dateTime={iso}>{formatInstant(iso, preferences)}</time> : <>—</>;
}

/** The fingerprint drawn as a grid: each hex digit a square, lit from 8 up. Decorative; the hash is beside it. */
function Mosaic({ mark }: { mark: string }) {
  return (
    <div aria-hidden="true" data-mosaic className="grid w-24 shrink-0 grid-cols-8 gap-0.5">
      {[...mark].map((digit, index) => (
        <span key={index} data-lit={'89abcdef'.includes(digit) ? 'true' : 'false'}
          className={`aspect-square rounded-[2px] ${'89abcdef'.includes(digit) ? 'bg-highlight' : 'bg-surface-sunken'}`} />
      ))}
    </div>
  );
}

function Facts({ rows, className = '' }: { rows: [string, ReactNode][]; className?: string }) {
  return (
    <dl className={`grid grid-cols-[minmax(7rem,auto)_1fr] gap-x-3 gap-y-1 text-sm ${className}`}>
      {rows.map(([name, value]) => (
        <div key={name} className="contents"><dt className="text-text-muted">{name}</dt><dd className="min-w-0 break-words">{value}</dd></div>
      ))}
    </dl>
  );
}

const roleName = (role: string) => role === 'model' ? 'Model weights' : role === 'mmproj' || role === 'projector' ? 'Projector'
  : role.replace(/_/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());

/** One recorded file: its role, name, path, exact size, what it said about itself and its SHA-256. */
function FileRecord({ file, role, id }: { file: RecordedFile; role: string; id: string }) {
  const says = Object.entries(file.says ?? {}).filter(([, value]) => value !== null && value !== undefined);
  return (
    <div data-file-record>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-semibold" data-file-role>{roleName(role)}</h3>
        <Badge data-file-size>{size(file.size)}</Badge>
      </div>
      <p className="mb-2 break-all font-semibold" data-file-name>{file.path.split('/').pop()}</p>
      <Facts rows={[
        ['Recorded path', <span className="break-all">{file.path}</span>],
        ['Exact size', file.size === null || file.size === undefined ? 'Not recorded' : `${count(file.size)} bytes`],
        ...says.map(([name, value]): [string, ReactNode] => [name.replace(/_/g, ' '), shown(value)]),
      ]} />
      <div className="mt-3 rounded-md bg-surface-sunken p-2">
        <span className="text-xs font-semibold uppercase tracking-wide text-text-muted">SHA-256 · file contents</span>
        <div className="mt-1 flex items-start gap-2">
          <code id={id} data-file-hash className="min-w-0 flex-1 break-all text-xs">{file.sha256}</code>
          <Button onClick={copy(file.sha256)}>Copy<span className="sr-only"> file hash</span></Button>
        </div>
      </div>
    </div>
  );
}

function Peek({ record, asked, href, preferences }: { record: Fingerprint | null; asked: boolean; href: string; preferences: TimePreferences }) {
  return (
    <aside id="record-peek" aria-label="Record preview" className="min-w-0"
      data-selected-fingerprint={record?.fingerprint} data-selected-node={record ? record.node ?? '' : undefined}>
      <Card title="At a glance">
        {!record ? (
          <p className="text-text-muted">{asked ? 'That fingerprint is not in this archive. Choose another record.' : 'Choose a fingerprint to inspect its recorded model weights.'}</p>
        ) : (
          <>
            <Mosaic mark={record.fingerprint} />
            <span className="mt-3 block text-xs font-semibold uppercase tracking-wide text-text-muted">Selected fingerprint</span>
            <code id="peek-hash" className="block break-all text-xs">{record.fingerprint}</code>
            <h2 id="peek-model" className="mt-3 mb-2 text-lg font-semibold break-words">{record.model || 'Not named'}</h2>
            <Facts rows={[
              ...(record.node ? [['Node', record.node] as [string, ReactNode]] : []),
              ['First seen', <When at={record.first} preferences={preferences} />],
              ['Context', `${count(record.settings?.flags?.['ctx-size'])} tokens`],
              ['Files', Object.keys(record.files ?? {}).length],
            ]} />
            <ViewLink href={href} go={() => open(href)} className={`${button} my-3 w-full justify-center border-transparent bg-highlight text-highlight-fg`}>
              Open complete record →
            </ViewLink>
            {record.files?.model ? <FileRecord file={record.files.model} role="model" id="peek-model-sha256" />
              : <p className="text-text-muted">No model weights were recorded.</p>}
          </>
        )}
      </Card>
      {record && <p className="mt-2 text-sm text-text-muted">A permanent snapshot, retained independently of the model’s current configuration.</p>}
    </aside>
  );
}

/** A fingerprint's permanent record: identity, every recorded file, its settings, and how to read it. */
function Record({ record, back, mayLog, preferences }: { record: Fingerprint; back: string; mayLog: boolean; preferences: TimePreferences }) {
  const [find, setFind] = useState('');
  const link = archiveUrl({ start: record.fingerprint, node: record.node ?? '' });
  const settings = [
    ...Object.entries(record.settings ?? {}).filter(([name]) => name !== 'flags'),
    ...Object.entries(record.settings?.flags ?? {}).filter(([name]) => !(name in (record.files ?? {}))),
  ].map(([name, value]) => [name, shown(value)] as const);
  const needle = find.trim().toLowerCase();
  const rows = settings.filter(([name, value]) => !needle || name.toLowerCase().includes(needle) || value.toLowerCase().includes(needle));
  const sections = [['identity', 'Identity'], ['record-files', 'File evidence'], ['record-settings', 'Settings'], ['record-notes', 'Reading this record']];
  return (
    <div data-fingerprint-record>
      <nav aria-label="Fingerprint archive" className="mb-2">
        <ViewLink href={back} go={() => open(back)}>← All fingerprints</ViewLink>
      </nav>
      <PageHeader title="Fingerprint record" description="Permanent configuration snapshot" actions={
        <>
          <Button onClick={() => download(`fingerprint-${record.fingerprint.slice(0, 12)}.json`, record)}>Download JSON ↓</Button>
          <Button variant="primary" onClick={copy(new URL(link, location.origin).href)}>Copy record link</Button>
        </>
      } />
      <span id="record-link" hidden data-record-link={link}>{link}</span>
      <div className="grid items-start gap-4 @container lg:grid-cols-[12rem_minmax(0,1fr)]">
        <nav aria-label="Record sections" className="hidden flex-col gap-2 text-sm lg:sticky lg:top-4 lg:flex">
          <span className="text-xs font-semibold uppercase tracking-wide text-text-muted">On this record</span>
          {sections.map(([id, label], index) => <a key={id} href={`#${id}`}>{String(index + 1).padStart(2, '0')} {label}</a>)}
        </nav>
        <div className="flex min-w-0 flex-col gap-4">
          <section id="identity" aria-label="Identity" className="rounded-lg border border-border bg-surface-raised p-4">
            <div className="flex flex-wrap items-start gap-4">
              <Mosaic mark={record.fingerprint} />
              <div className="min-w-0 flex-1">
                <span className="text-xs font-semibold uppercase tracking-wide text-text-muted">Model, when first recorded</span>
                <h2 id="record-model" className="mt-1 mb-2 text-xl font-semibold break-words">{record.model || 'Not named'}</h2>
                <div className="flex items-start gap-2">
                  <code id="record-hash" className="min-w-0 flex-1 break-all text-sm">{record.fingerprint}</code>
                  <Button onClick={copy(record.fingerprint)}>Copy<span className="sr-only"> fingerprint</span></Button>
                </div>
              </div>
              <Badge>Immutable record</Badge>
            </div>
            <Facts className="mt-3" rows={[
              ...(record.node ? [['Node', record.node] as [string, ReactNode]] : []),
              ['First seen', <When at={record.first} preferences={preferences} />],
              ['Context', `${count(record.settings?.flags?.['ctx-size'])} tokens`],
              ['Recorded files', Object.keys(record.files ?? {}).length],
            ]} />
            {mayLog && (
              <p className="mt-3 text-sm">
                <a href={`/log?${new URLSearchParams({ model: record.model ?? '' })}`}>Answers recorded for {record.model || 'this model'}</a>.
                {' '}Each entry identifies the fingerprint that answered.
              </p>
            )}
          </section>
          <section id="record-files" aria-labelledby="record-files-title">
            <h2 id="record-files-title" className="mb-2 text-lg font-semibold">File evidence <small className="text-sm font-normal text-text-muted">As recorded</small></h2>
            <div id="file-records" className="grid gap-3 @[48rem]:grid-cols-2">
              {Object.entries(record.files ?? {}).map(([role, file], index) => (
                <div key={role} className="min-w-0 rounded-lg border border-border bg-surface-raised p-4">
                  <FileRecord file={file} role={role} id={`record-file-${index + 1}-sha256`} />
                </div>
              ))}
              {!Object.keys(record.files ?? {}).length && <p className="text-text-muted">No files were recorded.</p>}
            </div>
          </section>
          <section id="record-settings" aria-labelledby="record-settings-title" className="rounded-lg border border-border bg-surface-raised p-4">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 id="record-settings-title" className="text-lg font-semibold">Settings</h2>
                <p className="text-sm text-text-muted">Its settings, as they were used.</p>
              </div>
              <label htmlFor="setting-search" className="sr-only">Search settings</label>
              <Input id="setting-search" type="search" className="max-w-xs" placeholder="Find a setting…" value={find} onChange={(event) => setFind(event.target.value)} />
            </div>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-sm">
                <caption className="sr-only">All recorded settings. File paths appear in File evidence.</caption>
                <thead><tr className="border-b border-border text-left"><th scope="col" className="px-2 py-2">Setting</th><th scope="col" className="px-2 py-2">Recorded value</th></tr></thead>
                <tbody id="setting-rows">
                  {rows.map(([name, value]) => (
                    <tr key={name} className="border-b border-border last:border-0">
                      <th scope="row" className="px-2 py-1 text-left font-semibold">{name}</th>
                      <td className="px-2 py-1"><code className="break-all">{value}</code></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!rows.length && <p id="no-settings" className="p-3 text-text-muted">No settings match. Try a different name or value.</p>}
          </section>
          <section id="record-notes" aria-labelledby="record-notes-title" className="rounded-lg border border-border bg-surface-raised p-4 text-sm">
            <h2 id="record-notes-title" className="mb-2 text-lg font-semibold">Reading this record</h2>
            <p>This snapshot identifies the model’s file contents and settings when first seen.</p>
            <p className="mt-2 text-text-muted">The file path and model name are historical. They do not confirm where the file is now. Changing a file or setting creates a new fingerprint; this record stays intact.</p>
          </section>
        </div>
      </div>
    </div>
  );
}

/** Whether the preview sits beside the archive; on narrow screens a row opens the full record instead. */
function useWide() {
  const [wide, setWide] = useState(() => matchMedia('(min-width: 900px)').matches);
  useEffect(() => {
    const query = matchMedia('(min-width: 900px)');
    const changed = () => setWide(query.matches);
    query.addEventListener('change', changed);
    return () => query.removeEventListener('change', changed);
  }, []);
  return wide;
}

/**
 * Fingerprints (Models → Fingerprints): every configuration a model was ever run with, as a
 * permanent record per node. The archive is searched, filtered, sorted and paged in the browser,
 * with the chosen record previewed beside it; a unique search, or a record's link, opens the
 * complete record. The view lives in the address, and a record keeps its way back.
 */
export function Fingerprints() {
  const search = useAddress();
  const params = useMemo(() => new URLSearchParams(search), [search]);
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const archive = useQuery(fingerprintsQuery());
  const wide = useWide();
  const [query, setQuery] = useState(params.get('start') ?? '');
  const typing = useRef<number | undefined>(undefined);
  const error = archive.error instanceof ApiError || archive.error instanceof Error ? archive.error.message : '';

  useEffect(() => { setQuery(new URLSearchParams(search).get('start') ?? ''); }, [search]);

  const records = archive.data?.fingerprints ?? [];
  const found = useMemo(() => matching(records, params), [records, params]);
  const one = opened(found, params);

  if (error) return <><PageHeader title="Fingerprints" /><Alert tone="danger" title="The archive could not be loaded">{error}</Alert></>;
  if (!archive.data) return <><PageHeader title="Fingerprints" /><Skeleton lines={8} /></>;
  if (one) return <Record record={one} back={directoryUrl(params.get('return'))} mayLog={archive.data.may_see_log} preferences={preferences} />;

  /**
   * Change some of the view's values; filters go back to the first page and the first match. It reads the
   * address as it is now, not as it was drawn, so a search typed before another filter changed keeps that filter.
   */
  const change = (changes: Record<string, string>) => {
    const values: Record<string, string> = {};
    for (const [key, value] of new URLSearchParams(location.search)) values[key] = value;
    setAddress({ ...values, view: 'directory', ...changes });
  };
  const filter = (changes: Record<string, string>) => change({ ...changes, page: '', peek: '', peek_node: '' });
  const typed = (value: string) => {
    setQuery(value);
    window.clearTimeout(typing.current);
    typing.current = window.setTimeout(() => filter({ start: value.trim() }), 300);
  };

  const filtered = !!(params.get('start') || params.get('model') || params.get('context'));
  const rows = params.get('rows') === 'all' ? Infinity : params.get('rows') === '24' ? 24 : 12;
  const ordered = sorted(found, params.get('sort'));
  const pages = Math.max(1, Math.ceil(ordered.length / rows));
  const page = Math.min(pages, Math.max(1, Number(params.get('page')) || 1));
  const shownRows = rows === Infinity ? ordered : ordered.slice((page - 1) * rows, page * rows);
  const selected = previewed(records, found, params);
  const back = currentDirectory(params);
  const sort = sortOf(params.get('sort'));
  const models = [...new Set(records.map((record) => record.model ?? '').filter(Boolean))].sort();
  const contexts = [...new Set(records.map(contextOf).filter(Boolean))].sort((a, b) => Number(a) - Number(b));
  const files = new Set(records.flatMap((record) => Object.values(record.files ?? {}).map((file) => file.sha256 || file.path)));
  const latest = records.map((record) => record.first ?? '').sort().pop() || null;
  const from = ordered.length ? (page - 1) * (rows === Infinity ? 0 : rows) + 1 : 0;
  const to = from ? from + shownRows.length - 1 : 0;

  const choose = (record: Fingerprint) => {
    if (!wide) open(recordUrl(record, back));
    else change({ peek: record.fingerprint, peek_node: record.node ?? '' });
  };
  const clicked = (record: Fingerprint) => (event: MouseEvent<HTMLTableRowElement>) => {
    if ((event.target as HTMLElement).closest('a,button') || String(getSelection() ?? '')) return;
    choose(record);
  };
  const sortBy = (column: number) => change({ sort: sort?.column === column && !sort.down ? `-${column}` : String(column), page: '' });

  return (
    <div id="fingerprints" data-fingerprint-page>
      <PageHeader title="Fingerprints" actions={
        <Button id="export-directory" disabled={!found.length} onClick={() => download('fingerprints.json', ordered)}>Export results ↓</Button>
      } />
      <form id="lookup-form" role="search" className="mb-2 flex flex-wrap items-end gap-3 [&>*]:min-w-[10rem] [&>*]:flex-1 [&>:first-child]:min-w-[16rem] [&>:first-child]:flex-[2] [&>:last-child]:flex-none"
        onSubmit={(event) => { event.preventDefault(); window.clearTimeout(typing.current); filter({ start: query.trim() }); }}>
        <Labelled id="start" label="Fingerprint or model">
          <Input id="start" type="search" value={query} placeholder="Paste a fingerprint or search…" autoComplete="off" autoCapitalize="none" spellCheck={false}
            onChange={(event) => typed(event.target.value)} />
        </Labelled>
        <Labelled id="model-filter" label="Model">
          <NativeSelect id="model-filter" value={params.get('model') ?? ''} onChange={(event) => filter({ model: event.target.value })}
            choices={[{ value: '', label: 'All model names' }, ...models.map((name) => ({ value: name, label: name }))]} />
        </Labelled>
        <Labelled id="context-filter" label="Context">
          <NativeSelect id="context-filter" value={params.get('context') ?? ''} onChange={(event) => filter({ context: event.target.value })}
            choices={[{ value: '', label: 'Any context' }, ...contexts.map((value) => ({ value, label: `${count(value)} tokens` }))]} />
        </Labelled>
        <div className="flex gap-2">
          <Button type="submit" variant="primary">Find</Button>
          <ViewLink href="/fingerprints" go={() => setAddress({})} className={button}>Reset filters</ViewLink>
        </div>
      </form>
      <details className="mb-3 text-sm">
        <summary className="cursor-pointer font-semibold">What does a fingerprint identify?</summary>
        <p className="mt-2 text-text-muted">The model file’s contents and every setting used. A change to either creates a different fingerprint. Records remain available after the model or file is removed.</p>
      </details>
      <section aria-label="Fingerprint archive" className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Fingerprints" value={count(records.length)} />
        <StatTile label="Model names" value={count(new Set(records.map((record) => record.model)).size)} />
        <StatTile label="Distinct files" value={count(files.size)} />
        <StatTile label="Latest first seen" value={latest ? formatInstant(latest, preferences) : '—'} />
      </section>
      <div className={`grid items-start gap-4 ${wide ? 'grid-cols-[minmax(0,1fr)_minmax(18rem,24rem)]' : ''}`}>
        <section id="archive" aria-labelledby="archive-title" className="min-w-0 rounded-lg border border-border bg-surface-raised">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
            <h2 id="archive-title" className="text-base font-semibold">Fingerprint archive</h2>
            <span id="match-count" role="status" aria-live="polite" className="text-sm text-text-muted">{count(found.length)} of {count(records.length)} records</span>
          </div>
          <div className="max-h-[70vh] overflow-auto" tabIndex={0} role="region" aria-label="Fingerprint results">
            <table id="fingerprints-table" className="w-full border-collapse text-sm">
              <caption className="sr-only">Recorded fingerprints, model names, first seen dates, files and context sizes. Select a fingerprint to preview its recorded model weights.</caption>
              <thead className="sticky top-0 bg-surface-raised">
                <tr className="border-b border-border text-left">
                  {COLUMNS.map((label, index) => {
                    const column = index + 1;
                    const mark = sort?.column === column ? (sort.down ? '▼' : '▲') : '';
                    return (
                      <th key={label} scope="col" className={`px-2 py-2 ${column === 5 ? 'text-right' : ''}`} data-mark={mark}
                        aria-sort={mark ? (sort!.down ? 'descending' : 'ascending') : undefined}>
                        <button type="button" className="font-semibold" onClick={() => sortBy(column)} aria-label={`Sort by ${label}`}>
                          {label} <span aria-hidden="true">{mark || '↕'}</span>
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody id="fingerprint-rows">
                {shownRows.map((record) => {
                  const file = record.files?.model;
                  const chosen = selected === record;
                  const href = recordUrl(record, back);
                  return (
                    <tr key={`${record.fingerprint}@${record.node ?? ''}`} data-record data-fingerprint={record.fingerprint} data-node={record.node ?? ''}
                      data-selected={chosen ? 'true' : 'false'} onClick={clicked(record)}
                      className={`cursor-pointer border-b border-border last:border-0 hover:bg-surface-sunken ${chosen ? 'bg-highlight-soft' : ''}`}>
                      <td className="px-2 py-2">
                        <ViewLink href={href} go={() => choose(record)} data-open aria-current={chosen ? 'true' : undefined}
                          aria-label={`Inspect fingerprint ${record.fingerprint.slice(0, 12)} for ${record.model || 'unnamed model'}${record.node ? ` on ${record.node}` : ''}`}>
                          <code data-field="fingerprint">{record.fingerprint.slice(0, 12)}</code>
                        </ViewLink>
                      </td>
                      <td className="px-2 py-2">
                        <strong data-field="model" className="break-words">{record.model || 'Not named'}</strong>
                        {record.node && <small data-field="node" className="block text-text-muted">On {record.node}</small>}
                      </td>
                      <td className="px-2 py-2"><span data-field="first"><When at={record.first} preferences={preferences} /></span></td>
                      <td className="px-2 py-2">
                        <span data-field="filename" className="break-all">{file?.path.split('/').pop()}</span>
                        <small data-field="size" className="block text-text-muted">{size(file?.size)}</small>
                      </td>
                      <td className="px-2 py-2 text-right">
                        <span data-field="context">{count(record.settings?.flags?.['ctx-size'])}</span>
                        <small className="block text-text-muted">tokens</small>
                      </td>
                    </tr>
                  );
                })}
                {!found.length && (
                  <tr><td colSpan={5} className="px-2 py-6 text-center">
                    <strong className="mb-2 block">{filtered ? 'No matching fingerprints' : 'No fingerprints yet'}</strong>
                    <span className="text-text-muted">{params.get('start') ? 'No fingerprint begins so.' : filtered ? 'No records match these filters.' : 'No fingerprint yet. One is made once a model’s file has been read through.'}</span>
                    {filtered && <ViewLink href="/fingerprints" go={() => setAddress({})} className="mt-2 block">Clear the filters</ViewLink>}
                  </td></tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center gap-3 border-t border-border px-4 py-3">
            <span id="page-summary" className="text-sm text-text-muted">{ordered.length ? `Showing ${from}–${to} of ${ordered.length}` : '0 records'}</span>
            <label className="ml-auto flex items-center gap-2 text-sm text-text-muted">Rows
              <NativeSelect id="page-size" className="w-auto" value={rows === Infinity ? 'all' : String(rows)}
                onChange={(event) => change({ rows: event.target.value === '12' ? '' : event.target.value, page: '' })}
                choices={[{ value: '12', label: '12' }, { value: '24', label: '24' }, { value: 'all', label: 'All' }]} />
            </label>
            <nav aria-label="Results pages" className="flex gap-2">
              <Button disabled={page <= 1} data-fingerprint-page-step="-1" onClick={() => change({ page: page - 1 > 1 ? String(page - 1) : '' })}>← Previous</Button>
              <Button disabled={page >= pages} data-fingerprint-page-step="1" onClick={() => change({ page: String(page + 1) })}>Next →</Button>
            </nav>
          </div>
        </section>
        {wide && <Peek record={selected} asked={!!params.get('peek')} href={selected ? recordUrl(selected, back) : ''} preferences={preferences} />}
      </div>
    </div>
  );
}
