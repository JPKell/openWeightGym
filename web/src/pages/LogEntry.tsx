import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, PageHeader, Skeleton } from '@jpkell/ui';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { shellQuery } from '../api';
import { AskModel } from '../components/AskModel';
import { ButtonLink } from '../components/links';
import { formatInstant } from '../time';

/** `GET /api/v1/log/NUMBER`: one entry of the log, whole. Instants are UTC with their offset. */
export interface Entry {
  entry: { id: number; kind: string; what: string; at: string | null; user?: string | null; caller?: string | null; model?: string | null;
    machine?: string | null; machine_fingerprint?: string | null };
  record_url: string;
  rest: [string, string][];
  output: string[];
  after: { id: number; at: string | null; kind: string; what: string }[];
  telemetry_until: string;
  models: string[];
  links: { model: boolean; output: boolean; telemetry: boolean };
}

const numberOf = (path: string) => /^\/log\/(\d+)\/?$/.exec(path)?.[1] ?? '';

/** One log entry (`/log/NUMBER`): what was recorded, where to look next, the output it kept and the entries that point at it. */
export function LogEntry() {
  const number = numberOf(location.pathname);
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const result = useQuery({ queryKey: ['log-entry', number], queryFn: () => apiFetch<Entry>(`/api/v1/log/${number}`) });
  const found = result.data;
  const printed = useRef<HTMLTableElement>(null);
  // An entry about a request is read on the request's own page (the server sends a browser there first).
  useEffect(() => { if (found?.record_url) location.replace(found.record_url); }, [found?.record_url]);
  const entry = found?.entry;
  // The output of the entry's own node; an entry the control node recorded without one reads the default node's.
  const node = entry?.machine ? `node=${encodeURIComponent(entry.machine)}&` : '';
  useEffect(() => { if (entry) document.title = `Log entry ${entry.id} · openWeightGym`; }, [entry]);
  return (
    <div id="log-entry" className="flex flex-col gap-4">
      <nav><a href="/log">Log</a></nav>
      {result.isError && <Alert tone="danger" title={result.error instanceof ApiError ? result.error.message : 'This log entry is not answering.'} />}
      {!found && !result.isError && <Skeleton className="h-48" />}
      {found && entry && (
        <>
          <PageHeader title={`${entry.kind} ${entry.what}`} description="Inspect the recorded event and its diagnostic details." />
          <dl className="m-0 grid grid-cols-[minmax(6rem,auto)_minmax(0,1fr)] gap-x-4 gap-y-2 md:grid-cols-[minmax(6rem,auto)_minmax(0,1fr)_minmax(6rem,auto)_minmax(0,1fr)]" data-entry-facts>
            <dt className="font-semibold">When</dt><dd className="m-0">{formatInstant(entry.at, preferences)}</dd>
            <dt className="font-semibold">Entry</dt><dd className="m-0">{entry.id}</dd>
            {entry.user && <><dt className="font-semibold">User</dt><dd className="m-0">{entry.user}</dd></>}
            {entry.caller && <><dt className="font-semibold">From</dt><dd className="m-0">{entry.caller}</dd></>}
            {entry.model && <><dt className="font-semibold">Model</dt><dd className="m-0">
              {found.links.model ? <a href={`/models/${encodeURIComponent(entry.model)}`}>{entry.model}</a> : entry.model}</dd></>}
          </dl>
          {found.rest.length > 0 && (
            <dl className="m-0 grid grid-cols-[minmax(6rem,auto)_minmax(0,1fr)] gap-x-4 gap-y-2" data-entry-rest>
              {found.rest.map(([name, value]) => (
                <div key={name} className="contents"><dt className="font-semibold break-words">{name}</dt><dd className="m-0 whitespace-pre-wrap break-words">{value}</dd></div>
              ))}
            </dl>
          )}
          <div className="flex flex-wrap gap-2">
            {found.links.output && entry.at && <>
              <ButtonLink href={`/output?${node}at=${encodeURIComponent(entry.at)}`}>What LoadCoach printed around then</ButtonLink>
              <ButtonLink href={`/output?${node}source=kernel&at=${encodeURIComponent(entry.at)}&before=300&after=60`}>What the kernel said about the cards and memory</ButtonLink>
            </>}
            {entry.machine_fingerprint
              ? <ButtonLink href={`/telemetry/${entry.machine_fingerprint}?until=${encodeURIComponent(found.telemetry_until)}&hours=0.5`}>The machine in the half hour before</ButtonLink>
              : found.links.telemetry && <ButtonLink href="/telemetry">Host telemetry</ButtonLink>}
          </div>
          {found.output.length > 0 && (
            <section aria-labelledby="printed-heading" className="flex flex-col gap-3">
              <h3 id="printed-heading" className="m-0 text-lg font-semibold">What llama-server printed last</h3>
              <p className="m-0 text-text-muted">The last of its output before it stopped, kept with this entry. The cause is usually the first line marked <code> E </code>.</p>
              <div className="max-h-[28rem] overflow-auto rounded-md border border-border bg-surface-sunken p-3">
                <table id="printed" ref={printed} className="w-full border-collapse font-mono text-sm">
                  <tbody>{found.output.map((line, index) => <tr key={index}><td className="whitespace-pre-wrap break-words">{line}</td></tr>)}</tbody>
                </table>
              </div>
              <AskModel log={found.output.join('\n')} models={found.models} lines={printed} />
            </section>
          )}
          {found.after.length > 0 && (
            <section aria-labelledby="after-heading">
              <h3 id="after-heading" className="mt-0 mb-2 text-lg font-semibold">Entries that point at this one</h3>
              <ul className="m-0">
                {found.after.map((later) => <li key={later.id}><a href={`/log/${later.id}`}>{formatInstant(later.at, preferences)} {later.kind} {later.what}</a></li>)}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}
