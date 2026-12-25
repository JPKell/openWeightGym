import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Button, Card, Input, PageHeader, Skeleton, StatTile } from '@jpkell/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { shellQuery } from '../api';
import { Labelled } from '../components/Labelled';
import { ButtonLink } from '../components/links';
import { NativeSelect, type Choice } from '../components/NativeSelect';
import { Pager } from '../components/Pager';
import { Table, Td, Tr } from '../components/Table';
import { keepInAddress, setAddress, useAddress } from '../hooks/address';
import { formatInstant, fromLocalInput, toLocalInput, zoneOf, type TimePreferences } from '../time';
import { SecurityBadge, StatusBadge } from './Requests';

/** One stored response in the ledger (`GET /api/v1/responses`). Instants are UTC. */
export interface ResponseRow {
  id: string; created: string | null; owner_name: string; application: string | null; application_declared: boolean | number | null;
  project?: string | null; conversation?: string | null; operation?: string | null;
  model: string; status: string; level: string | null; input_tokens: number; output_tokens: number; preview: string; chained: boolean;
}
export interface ResponseLedger {
  rows: ResponseRow[]; total: number; page: number; pages: number; limit: number; sizes: number[];
  filters: Record<string, string>; groups: string[]; user_groups: Record<string, string>; see_all: boolean;
  input_tokens: number; output_tokens: number;
}

export const FILTERS = ['scope', 'user', 'group', 'model', 'application', 'project', 'conversation', 'operation', 'status', 'since', 'until', 'q'] as const;
type Filter = typeof FILTERS[number];
type Draft = Record<Filter, string>;
const TEXT: Filter[] = ['application', 'project', 'conversation', 'operation'];
export const STATUSES = ['queued', 'in_progress', 'completed', 'incomplete', 'failed', 'cancelled'];
export const statusLabel = (status: string) => (status.charAt(0).toUpperCase() + status.slice(1)).replace('_', ' ');
const STATUS_CHOICES: Choice[] = [{ value: '', label: 'All statuses' }, ...STATUSES.map((status) => ({ value: status, label: statusLabel(status) }))];
const count = (value: number) => value.toLocaleString('en-US');

/** The address's ledger parameters, as the API takes them. */
export function ledgerQuery(search: string): string {
  const asked = new URLSearchParams(search);
  return new URLSearchParams([...FILTERS, 'limit', 'page'].flatMap((name) => asked.get(name) ? [[name, asked.get(name)!]] : [])).toString();
}
export const responsesQuery = (query: string) => ({
  queryKey: ['responses', query] as const,
  queryFn: () => apiFetch<ResponseLedger>('/api/v1/responses' + (query ? `?${query}` : '')),
});

/** A self-declared application label is shown in italics, as the API marks it. */
export function Application({ name, declared }: { name: string | null | undefined; declared: unknown }) {
  if (!name) return <>—</>;
  return declared ? <i title="Self-declared application label">{name}</i> : <>{name}</>;
}

function draftOf(asked: URLSearchParams, preferences: TimePreferences): Draft {
  return Object.fromEntries(FILTERS.map((key) => [key, key === 'since' || key === 'until' ? toLocalInput(asked.get(key), preferences) : asked.get(key) ?? ''])) as Draft;
}

function Filters({ ledger, asked, preferences }: { ledger: ResponseLedger; asked: URLSearchParams; preferences: TimePreferences }) {
  const appliedKey = JSON.stringify(draftOf(asked, preferences));
  const [draft, setDraft] = useState<Draft>(() => JSON.parse(appliedKey));
  useEffect(() => { setDraft(JSON.parse(appliedKey)); }, [appliedKey]);
  const set = (key: Filter, value: string) => setDraft((current) => {
    const next = { ...current, [key]: value };
    // A group leaves out the users who are not in it.
    if (key === 'group' && value && next.user && ledger.user_groups[next.user] !== value) next.user = '';
    return next;
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const values: Record<string, string> = {};
    for (const key of FILTERS) {
      const value = key === 'since' || key === 'until' ? (draft[key] ? fromLocalInput(draft[key], preferences) : '') : draft[key].trim();
      if (value && !(key === 'scope' && value === 'own')) values[key] = value;
    }
    if (asked.get('limit')) values.limit = asked.get('limit')!;
    setAddress(values);
  };
  const users = Object.keys(ledger.user_groups).filter((name) => !draft.group || ledger.user_groups[name] === draft.group).sort();
  const withChosen = (all: string, values: string[], chosen: string): Choice[] => [{ value: '', label: all }, ...values.map((value) => ({ value, label: value })),
    ...(chosen && !values.includes(chosen) ? [{ value: chosen, label: `${chosen} (unavailable)` }] : [])];
  const zone = zoneOf(preferences);
  return (
    <Card>
      <form id="responses-filters" aria-label="Filter stored Responses" onSubmit={submit}
        className="grid grid-cols-[minmax(0,1fr)] items-end gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {ledger.see_all && (
          <>
            <Labelled id="responses-scope" label="Scope">
              <NativeSelect id="responses-scope" name="scope" value={draft.scope || 'own'} onChange={(event) => set('scope', event.target.value)}
                choices={[{ value: 'own', label: 'My responses' }, { value: 'all', label: 'All accessible responses' }]} />
            </Labelled>
            <Labelled id="responses-group" label="Group">
              <NativeSelect id="responses-group" name="group" value={draft.group} onChange={(event) => set('group', event.target.value)}
                choices={withChosen('All groups', ledger.groups, draft.group)} />
            </Labelled>
            <Labelled id="responses-user" label="User">
              <NativeSelect id="responses-user" name="user" value={draft.user} onChange={(event) => set('user', event.target.value)}
                choices={withChosen('All users', users, draft.user)} />
            </Labelled>
          </>
        )}
        <Labelled id="responses-model" label="Model">
          <Input id="responses-model" name="model" value={draft.model} onChange={(event) => set('model', event.target.value)} />
        </Labelled>
        {TEXT.map((field) => (
          <Labelled key={field} id={`responses-${field}`} label={field.charAt(0).toUpperCase() + field.slice(1)}>
            <Input id={`responses-${field}`} name={field} value={draft[field]} onChange={(event) => set(field, event.target.value)} />
          </Labelled>
        ))}
        <Labelled id="responses-status" label="Status">
          <NativeSelect id="responses-status" name="status" value={draft.status} choices={STATUS_CHOICES} onChange={(event) => set('status', event.target.value)} />
        </Labelled>
        <Labelled id="responses-since" label={`From (${zone})`}>
          <Input id="responses-since" name="since" type="datetime-local" value={draft.since} onChange={(event) => set('since', event.target.value)} />
        </Labelled>
        <Labelled id="responses-until" label={`Until (${zone})`}>
          <Input id="responses-until" name="until" type="datetime-local" value={draft.until} onChange={(event) => set('until', event.target.value)} />
        </Labelled>
        <Labelled id="responses-search" label="Input text">
          <Input id="responses-search" name="q" type="search" value={draft.q} onChange={(event) => set('q', event.target.value)} />
        </Labelled>
        <div className="flex flex-wrap gap-2 sm:col-span-2 lg:col-span-4">
          <Button type="submit" variant="primary">Apply filters</Button>
          <ButtonLink href="/responses" onClick={(event) => { event.preventDefault(); setAddress({}); }}>Clear filters</ButtonLink>
        </div>
      </form>
    </Card>
  );
}

/** Responses (`/responses`): the stored Responses API records this person may read, filtered and paged. */
export function Responses() {
  const address = useAddress();
  const asked = new URLSearchParams(address);
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const result = useQuery({ ...responsesQuery(ledgerQuery(address)), placeholderData: keepPreviousData });
  const ledger = result.data;
  const said = asked.get('said');
  const link = (number: number) => {
    const values = Object.fromEntries([...asked].filter(([name]) => name !== 'said'));
    if (number > 1) values.page = String(number); else delete values.page;
    return { href: '/responses' + (Object.keys(values).length ? `?${new URLSearchParams(values)}` : ''), go: () => setAddress(values) };
  };
  return (
    <div id="responses" className="flex flex-col gap-4">
      <PageHeader title="Responses" />
      {said && <div data-said><Alert tone="success" title={said} action={<Button variant="ghost" onClick={() => keepInAddress({ said: null })}>Dismiss</Button>} /></div>}
      {result.isError && <Alert tone="danger" title={result.error instanceof ApiError ? result.error.message : 'The stored responses are not answering.'} />}
      {!ledger && !result.isError && <Skeleton className="h-64" />}
      {ledger && (
        <>
          <Filters ledger={ledger} asked={asked} preferences={preferences} />
          <div aria-label="Stored responses" className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-3">
            <div id="kpi-responses"><StatTile label="Responses" value={count(ledger.total)} /></div>
            <div id="kpi-input"><StatTile label="Input tokens · page" value={count(ledger.input_tokens)} /></div>
            <div id="kpi-output"><StatTile label="Output tokens · page" value={count(ledger.output_tokens)} /></div>
          </div>
          <Card className="min-w-0">
            <Table id="responses-table" className="min-w-[900px]" label="Stored responses matching the current filters"
              head={['Created', 'User', 'Application', 'Model', 'Status', 'Sensitivity', 'Input / output tokens', 'Input preview', 'Chained']}
              empty="No stored responses match these filters. Responses sent with store:false are not saved.">
              {ledger.rows.map((row) => (
                <Tr key={row.id} data-response={row.id}>
                  <Td><a href={`/responses/${encodeURIComponent(row.id)}`}>{formatInstant(row.created, preferences)}</a></Td>
                  <Td>{row.owner_name}</Td>
                  <Td className="break-words"><Application name={row.application} declared={row.application_declared} /></Td>
                  <Td className="break-words">{row.model}</Td>
                  <Td><StatusBadge outcome={statusLabel(row.status)} error={row.status === 'failed'} /></Td>
                  <Td><SecurityBadge level={row.level} /></Td>
                  <Td>{count(row.input_tokens)} / {count(row.output_tokens)}</Td>
                  <Td className="break-words">{row.preview.length > 120 ? `${row.preview.slice(0, 117)}...` : row.preview}</Td>
                  <Td>{row.chained ? 'Yes' : '—'}</Td>
                </Tr>
              ))}
            </Table>
          </Card>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2 text-sm text-text-muted" htmlFor="responses-limit">Per page
              <NativeSelect id="responses-limit" name="limit" className="w-auto" value={String(ledger.limit)}
                choices={ledger.sizes.map((size) => ({ value: String(size), label: String(size) }))}
                onChange={(event) => keepInAddress({ limit: event.target.value, page: null })} />
            </label>
            <Pager total={ledger.total} page={ledger.page} pages={ledger.pages} link={link} />
          </div>
        </>
      )}
    </div>
  );
}
