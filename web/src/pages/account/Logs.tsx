import { apiFetch } from '@jpkell/auth-client';
import { Alert, Button, Card, Input, Skeleton } from '@jpkell/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { shellQuery } from '../../api';
import { Labelled } from '../../components/Labelled';
import { NativeSelect } from '../../components/NativeSelect';
import { Pager } from '../../components/Pager';
import { Table, Td, Tr } from '../../components/Table';
import { keepInAddress, setAddress, useAddress } from '../../hooks/address';
import { formatInstant } from '../../time';
import type { LogsFound } from './api';
import { AccountDesk, saidInAddress } from './Desk';

const KEPT = ['q', 'kind', 'limit', 'page', 'days'];

/** The part of the address the logs query reads: search, event type, page size, page and usage days. */
export function logsQuery(search: string): string {
  const asked = new URLSearchParams(search);
  const kept = new URLSearchParams();
  for (const name of KEPT) if (asked.get(name)) kept.set(name, asked.get(name) as string);
  return kept.toString();
}

const counted = (value: number) => value.toLocaleString('en-US');
const dollars = (value: number) => `$${value.toFixed(2)}`;

/**
 * My account → Logs (`/account/logs`): how much this account asked for (24 hours, 7 days and a chosen number of
 * days, within the log's retention) with hosted spending, and its own retained activity, searched by text and
 * type and paged. Every filter lives in the address.
 */
export function AccountLogs() {
  const address = useAddress();
  const asked = new URLSearchParams(address);
  const query = logsQuery(address);
  const found = useQuery({
    queryKey: ['account', 'logs', query], placeholderData: keepPreviousData,
    queryFn: () => apiFetch<LogsFound>(`/api/v1/account/logs${query ? `?${query}` : ''}`),
  });
  const preferences = useQuery(shellQuery(window.location.pathname)).data?.preferences ?? {};
  const [q, setQ] = useState(asked.get('q') ?? '');
  const [days, setDays] = useState(asked.get('days') ?? '');
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (q.trim() !== (new URLSearchParams(window.location.search).get('q') ?? '')) keepInAddress({ q: q.trim() || null, page: null });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [q]);
  const data = found.data;
  const link = (page: number) => {
    const next = { ...Object.fromEntries(new URLSearchParams(query)), page: String(page) };
    return { href: `/account/logs?${new URLSearchParams(next)}`, go: () => setAddress(next) };
  };
  return (
    <AccountDesk title="Logs" said={saidInAddress()} hint="Your own retained requests and account activity. Time stamps use your Workspace preferences.">
      {found.isPending && <Skeleton lines={6} />}
      {found.isError && <Alert tone="danger" title="Your activity could not be read. Reload to retry." />}
      {data && <>
        <section id="account-usage" aria-label="Asked for">
          <Card title="Asked for">
            <Table label="Usage" head={['In the last', 'Requests', 'Tokens in', 'Tokens out']} end={[1, 2, 3]} empty="No usage recorded.">
              {data.usage.map((row) => (
                <Tr key={row.days}>
                  <Td>{row.days === 1 ? '24 hours' : `${row.days} days`}</Td>
                  <Td className="text-right">{counted(row.requests)}</Td>
                  <Td className="text-right">{counted(row.prompt_tokens)}</Td>
                  <Td className="text-right">{counted(row.answer_tokens)}</Td>
                </Tr>
              ))}
            </Table>
            <form className="mt-3 flex flex-wrap items-end gap-3" onSubmit={(event) => { event.preventDefault(); keepInAddress({ days: days || null }); }}>
              <Labelled id="days" label={<>Days in the last row <small className="font-normal text-text-muted">{data.keep_days ? `the log is kept for ${data.keep_days} days` : 'the log is kept for ever'}</small></>}>
                <Input id="days" name="days" type="number" min={1} max={data.keep_days ? Math.trunc(data.keep_days) : undefined} required
                  value={days || String(data.usage.at(-1)?.days ?? 28)} onChange={(event) => setDays(event.target.value)} />
              </Labelled>
              <Button type="submit">Show</Button>
            </form>
            {data.hosted && (
              <dl className="mb-0 mt-3 grid grid-cols-label-auto gap-x-3 text-sm">
                <dt className="text-text-muted">Hosted answers</dt>
                <dd className="m-0">{dollars(data.hosted.spent)}{data.hosted.limit ? ` of ${dollars(data.hosted.limit)}` : ''} <small className="text-text-muted">in the last 24 hours</small></dd>
              </dl>
            )}
          </Card>
        </section>
        <section id="account-latest" aria-label="Latest">
          <Card title="Latest">
            <div className="mb-2 flex flex-wrap items-end gap-2">
              <Labelled id="account-log-search" label="Search activity" className="grow">
                <Input id="account-log-search" name="q" type="search" maxLength={200} placeholder="Model, event or status" value={q} onChange={(event) => setQ(event.target.value)} />
              </Labelled>
              <Labelled id="account-log-kind" label="Event type">
                <NativeSelect id="account-log-kind" name="kind" value={asked.get('kind') ?? ''}
                  onChange={(event) => keepInAddress({ kind: event.target.value || null, page: null })}
                  choices={[{ value: '', label: 'All activity' }, { value: 'request', label: 'Model requests' }, { value: 'user', label: 'Account security' }]} />
              </Labelled>
              <Labelled id="account-log-limit" label="Results per page">
                <NativeSelect id="account-log-limit" name="limit" value={String(data.limit)}
                  onChange={(event) => keepInAddress({ limit: event.target.value, page: null })}
                  choices={data.sizes.map((size) => ({ value: String(size), label: String(size) }))} />
              </Labelled>
            </div>
            <p className="text-sm text-text-muted">{data.total} matching record{data.total === 1 ? '' : 's'} · your account only</p>
            <Table id="latest" label="Account activity" head={['When', 'What', 'Model', 'Status']} empty="No account activity recorded.">
              {data.events.map((event) => {
                const request = event.of || event.source || event.id;
                return (
                  <Tr key={`${event.kind}:${event.id}`}>
                    <Td className="whitespace-nowrap">{formatInstant(event.at, preferences)}</Td>
                    <Td>{event.kind === 'request' ? <><a href={`/requests/${request}`}>request {request}</a> {event.what}</> : `${event.kind} ${event.what}`}</Td>
                    <Td>{event.model ?? ''}</Td>
                    <Td>{event.status ?? ''}</Td>
                  </Tr>
                );
              })}
            </Table>
            <Pager className="mt-3" total={data.total} page={data.page} pages={data.pages} link={link} />
          </Card>
        </section>
      </>}
    </AccountDesk>
  );
}
