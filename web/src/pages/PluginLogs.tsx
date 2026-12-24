import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Button, Card, Drawer, Input, PageHeader, Skeleton, StatTile } from '@jpkell/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { shellQuery } from '../api';
import { Labelled } from '../components/Labelled';
import { ButtonLink, ViewLink } from '../components/links';
import { NativeSelect } from '../components/NativeSelect';
import { Pager } from '../components/Pager';
import { setAddress, useAddress } from '../hooks/address';
import { formatInstant, type TimePreferences } from '../time';

/** One retained plugin activity record (weightroom/plugin_activity.py `FIELDS`); `at` is epoch seconds. */
export interface PluginRecord {
  id: number; at: number; user: string; model: string; plugin: string; instance: string; profile: string;
  outcome: string; request: string | null; session: string | null;
}

/** `GET /api/v1/plugins/activity`. */
export interface PluginLogsPage {
  records: PluginRecord[];
  selected: PluginRecord | null;
  filters: Record<'q' | 'user' | 'instance' | 'outcome' | 'session' | 'period' | 'sort' | 'direction', string>;
  choices: { user: string[]; instance: string[]; outcome: string[] };
  summary: { total: number; completed: number; failed: number; interrupted: number };
  retained: number;
  paging: { limit: number; page: number; pages: number; total: number; sizes: number[] };
  may_manage: boolean;
}

export const pluginLogsQuery = (search: string) => ({
  queryKey: ['plugin-logs', search] as const,
  queryFn: () => apiFetch<PluginLogsPage>(`/api/v1/plugins/activity${search}`),
});

const FILTERS = ['q', 'user', 'instance', 'outcome', 'session', 'period'] as const;
const KEPT = [...FILTERS, 'sort', 'direction', 'limit', 'page'] as const;
const OUTCOMES = ['completed', 'failed', 'interrupted', 'started', 'refused', 'unavailable'];
const COLUMNS = [['at', 'When'], ['user', 'User'], ['model', 'Model'], ['plugin', 'Plugin'], ['instance', 'Instance / profile'], ['outcome', 'Outcome']] as const;
const FACTS = [['at', 'Recorded at'], ['user', 'User'], ['model', 'Public model'], ['plugin', 'Plugin'], ['instance', 'Instance'],
  ['profile', 'Profile'], ['request', 'Request ID'], ['session', 'Session ID']] as const;
const TONE: Record<string, string> = { completed: 'text-success', failed: 'text-danger', interrupted: 'text-warning', refused: 'text-danger' };

const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
const instant = (at: number) => new Date(at * 1000).toISOString();

/** The address of this view with some values changed (an empty value or null drops one). */
function address(params: URLSearchParams, changes: Record<string, string | null>) {
  const values: Record<string, string> = {};
  for (const key of [...KEPT, 'record']) {
    const value = key in changes ? changes[key] : params.get(key);
    if (value && value !== 'all') values[key] = value;
  }
  const query = new URLSearchParams(values).toString();
  return { href: `/plugins/activity${query ? `?${query}` : ''}`, values };
}

function Outcome({ value }: { value: string }) {
  return <span data-outcome className={`font-semibold ${TONE[value] ?? 'text-text-muted'}`}>{capital(value)}</span>;
}

function Inspector({ record, preferences, sessionLink, jsonHref }: {
  record: PluginRecord; preferences: TimePreferences; sessionLink: { href: string; go: () => void } | null; jsonHref: string;
}) {
  return (
    <section id="record-detail" aria-labelledby="record-title" data-selected-record={record.id}>
      <h2 id="record-title" className="mb-2 text-lg font-semibold">Request details</h2>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <Outcome value={record.outcome} />
        <span className="text-sm text-text-muted" data-record-number>#{record.id}</span>
      </div>
      <dl className="grid grid-cols-[minmax(7rem,auto)_1fr] gap-x-3 gap-y-1 text-sm">
        {FACTS.map(([field, label]) => (
          <div key={field} data-fact-row={field} className="contents">
            <dt className="text-text-muted">{label}</dt>
            <dd data-fact={field} className="break-all">
              {field === 'at' ? <time dateTime={instant(record.at)}>{formatInstant(instant(record.at), preferences)}</time> : record[field] || 'Not recorded'}
            </dd>
          </div>
        ))}
      </dl>
      <div className="mt-3 flex flex-wrap gap-2">
        <ButtonLink href={jsonHref} data-record-download>Download JSON</ButtonLink>
        {sessionLink && <ViewLink {...sessionLink} className="inline-flex h-control items-center rounded-md border border-border-strong px-4 text-sm font-semibold no-underline">Filter session</ViewLink>}
      </div>
      <details className="mt-3 text-sm">
        <summary className="cursor-pointer font-semibold">About these records</summary>
        <p className="mt-2 text-text-muted">
          Identity, routing, time and outcome only. One request may have multiple activity records. Prompts, answers, tool output and
          token totals are not stored here. An outcome alone does not identify its cause.
        </p>
      </details>
    </section>
  );
}

/** Whether the inspector sits beside the table (wide screens) or opens over it. */
function useWide() {
  const [wide, setWide] = useState(() => matchMedia('(min-width: 1200px)').matches);
  useEffect(() => {
    const query = matchMedia('(min-width: 1200px)');
    const changed = () => setWide(query.matches);
    query.addEventListener('change', changed);
    return () => query.removeEventListener('change', changed);
  }, []);
  return wide;
}

/**
 * Plugin logs (Logs → Plugin logs): retained plugin activity the caller may read, filtered, sorted
 * and paged over the whole retained set, with one record inspected beside the table (or over it on
 * narrow screens). The view lives in the address; exports cover the whole filtered set.
 */
export function PluginLogs() {
  const search = useAddress();
  const params = new URLSearchParams(search);
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const page = useQuery({ ...pluginLogsQuery(search), placeholderData: keepPreviousData });
  const data = page.data;
  const wide = useWide();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState(params.get('q') ?? '');
  const typing = useRef<number | undefined>(undefined);
  const error = page.error instanceof ApiError || page.error instanceof Error ? page.error.message : '';

  useEffect(() => { setQuery(new URLSearchParams(search).get('q') ?? ''); }, [search]);

  const link = (changes: Record<string, string | null>) => {
    const next = address(params, changes);
    return { href: next.href, go: () => setAddress(next.values) };
  };
  // A filter reads the address as it is now, not as it was drawn: a search still waiting to be applied must not undo another filter.
  const filter = (changes: Record<string, string | null>) => setAddress(address(new URLSearchParams(location.search), { ...changes, page: null, record: null }).values);
  const typed = (value: string) => {
    setQuery(value);
    window.clearTimeout(typing.current);
    typing.current = window.setTimeout(() => filter({ q: value.trim() }), 350);
  };
  const exportQuery = new URLSearchParams(address(params, { page: null, record: null, limit: null }).values);
  exportQuery.set('export', 'csv');
  const selected = data?.selected;
  const sessionLink = selected?.session ? link({ session: selected.session, page: null, record: null }) : null;
  const jsonHref = selected ? `/api/v1/plugins/activity?${new URLSearchParams({ ...address(params, { page: null }).values, record: String(selected.id), export: 'json' })}` : '';
  const choose = (record: PluginRecord) => { link({ record: String(record.id) }).go(); if (!wide) setOpen(true); };
  const sortLink = (field: string) => {
    const sort = data?.filters.sort ?? 'at';
    const direction = data?.filters.direction ?? 'desc';
    const next = sort === field ? (direction === 'desc' ? 'asc' : 'desc') : field === 'at' ? 'desc' : 'asc';
    return link({ sort: field, direction: next, page: null, record: null });
  };
  const select = (id: string, label: string, name: 'user' | 'instance' | 'outcome' | 'period', choices: { value: string; label: string }[]) => {
    const current = data?.filters[name] ?? '';
    const all = current && !choices.some((choice) => choice.value === current) ? [...choices, { value: current, label: current }] : choices;
    return (
      <Labelled id={id} label={label}>
        <NativeSelect id={id} value={name === 'period' ? current || 'all' : current} choices={all}
          onChange={(event) => filter({ [name]: event.target.value })} />
      </Labelled>
    );
  };
  const inspector = selected && <Inspector record={selected} preferences={preferences} sessionLink={sessionLink} jsonHref={jsonHref} />;

  return (
    <div id="plugin-logs" data-plugin-logs>
      <PageHeader title="Plugin logs" actions={
        <>
          {data?.may_manage && <ButtonLink href="/plugins">Manage plugins</ButtonLink>}
          {data?.summary.total
            ? <ButtonLink primary href={`/api/v1/plugins/activity?${exportQuery}`} download data-plugin-export>Export filtered CSV</ButtonLink>
            : <Button disabled data-plugin-export>Export filtered CSV</Button>}
        </>
      } />
      {error && <Alert tone="danger" title="Plugin logs could not be loaded">{error}</Alert>}
      {!data && !error && <Skeleton lines={8} />}
      {data && (
        <>
          <section aria-label="Filtered activity" className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div id="total-count"><StatTile label="Records" value={data.summary.total} /></div>
            <div id="completed-count"><StatTile label="Completed" value={data.summary.completed} /></div>
            <div id="failed-count"><StatTile label="Failed" value={data.summary.failed} /></div>
            <div id="interrupted-count"><StatTile label="Interrupted" value={data.summary.interrupted} /></div>
          </section>
          <form id="plugin-filters" role="search" className="mb-3 flex flex-wrap items-end gap-3 [&>*]:min-w-[9rem] [&>*]:flex-1 [&>:first-child]:min-w-[14rem] [&>:first-child]:flex-[2] [&>:last-child]:flex-none"
            onSubmit={(event) => { event.preventDefault(); window.clearTimeout(typing.current); filter({ q: query.trim() }); }}>
            <Labelled id="plugin-search" label="Search">
              <Input id="plugin-search" type="search" value={query} maxLength={500} placeholder="User, model, request or session…"
                onChange={(event) => typed(event.target.value)} />
            </Labelled>
            {select('plugin-period', 'Recorded', 'period', [{ value: 'all', label: 'All retained' }, { value: '24', label: 'Last 24 hours' }, { value: '168', label: 'Last 7 days' }])}
            {select('plugin-user', 'User', 'user', [{ value: '', label: 'All users' }, ...data.choices.user.map((name) => ({ value: name, label: name }))])}
            {select('plugin-outcome', 'Outcome', 'outcome', [{ value: '', label: 'All outcomes' },
              ...[...new Set([...OUTCOMES, ...data.choices.outcome])].map((value) => ({ value, label: capital(value) }))])}
            {select('plugin-instance', 'Instance', 'instance', [{ value: '', label: 'All instances' }, ...data.choices.instance.map((name) => ({ value: name, label: name }))])}
            <div className="flex gap-2">
              <Button type="submit" variant="primary">Apply</Button>
              <ViewLink href="/plugins/activity" go={() => setAddress({})} className="inline-flex h-control items-center rounded-md border border-border-strong px-4 text-sm font-semibold no-underline">Clear</ViewLink>
            </div>
          </form>
          {data.filters.session && (
            <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
              <span className="text-text-muted">Session</span><code className="break-all">{data.filters.session}</code>
              <ViewLink {...link({ session: null, page: null, record: null })}>Remove filter</ViewLink>
            </div>
          )}
          <div className={`grid items-start gap-4 ${selected && wide ? 'grid-cols-[minmax(0,1fr)_minmax(18rem,24rem)]' : ''}`} data-has-detail={selected ? 'true' : 'false'}>
            <Card title="Plugin requests" className="min-w-0">
              <div className="max-h-[70vh] overflow-auto" tabIndex={0} role="region" aria-label="Plugin requests">
                <table className="w-full border-collapse text-sm">
                  <caption className="sr-only">Plugin requests. Select a time to inspect the retained record.</caption>
                  <thead className="sticky top-0 bg-surface">
                    <tr className="border-b border-border text-left">
                      {COLUMNS.map(([field, label]) => (
                        <th key={field} scope="col" className="px-2 py-2" data-sort-column={field}
                          aria-sort={data.filters.sort === field ? (data.filters.direction === 'asc' ? 'ascending' : 'descending') : undefined}>
                          <ViewLink {...sortLink(field)} aria-label={`Sort by ${label}`} className="font-semibold text-text no-underline">
                            {label} <span aria-hidden="true">{data.filters.sort === field ? (data.filters.direction === 'asc' ? '↑' : '↓') : '↕'}</span>
                          </ViewLink>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody id="plugin-log-rows">
                    {data.records.map((record) => {
                      const chosen = selected?.id === record.id;
                      const row = link({ record: String(record.id) });
                      return (
                        <tr key={record.id} data-record-row data-record-id={record.id} data-selected={chosen ? 'true' : 'false'}
                          className={`border-b border-border last:border-0 ${chosen ? 'bg-highlight-soft' : ''}`}>
                          <td className="px-2 py-2">
                            <ViewLink href={row.href} go={() => choose(record)} data-open aria-current={chosen ? 'true' : undefined}
                              aria-label={`Inspect record ${record.id}, ${record.outcome}, ${record.user}`}>
                              <time dateTime={instant(record.at)}>{formatInstant(instant(record.at), preferences)}</time>
                            </ViewLink>
                          </td>
                          <td className="px-2 py-2" data-user>{record.user}</td>
                          <td className="px-2 py-2"><code data-model>{record.model}</code></td>
                          <td className="px-2 py-2" data-plugin>{record.plugin}</td>
                          <td className="px-2 py-2"><span data-instance>{record.instance}</span> / <span data-profile>{record.profile}</span></td>
                          <td className="px-2 py-2"><Outcome value={record.outcome} /></td>
                        </tr>
                      );
                    })}
                    {data.records.length === 0 && (
                      <tr><td colSpan={6} className="px-2 py-6 text-center text-text-muted">
                        {data.retained ? <>No requests match these filters. <ViewLink href="/plugins/activity" go={() => setAddress({})}>Clear filters</ViewLink></> : 'No plugin requests recorded yet.'}
                      </td></tr>
                    )}
                  </tbody>
                </table>
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
                <div className="flex items-center gap-2">
                  <label htmlFor="plugin-limit" className="text-sm text-text-muted">Rows</label>
                  <NativeSelect id="plugin-limit" className="w-auto" value={String(data.paging.limit)}
                    choices={data.paging.sizes.map((size) => ({ value: String(size), label: String(size) }))}
                    onChange={(event) => filter({ limit: event.target.value })} />
                </div>
                <Pager total={data.paging.total} page={data.paging.page} pages={data.paging.pages} link={(number) => link({ page: String(number), record: null })} />
              </div>
            </Card>
            {selected && wide && (
              <aside id="plugin-detail" aria-label="Request inspector" className="rounded-lg border border-border bg-surface-raised p-4 xl:sticky xl:top-4">
                {inspector}
              </aside>
            )}
          </div>
          {selected && !wide && (
            <Drawer open={open} onOpenChange={setOpen} title="Request details">
              <div id="plugin-detail-dialog">{inspector}</div>
            </Drawer>
          )}
        </>
      )}
    </div>
  );
}
