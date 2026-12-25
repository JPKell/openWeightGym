import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Card, PageHeader, Skeleton, StatTile } from '@jpkell/ui';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { shellQuery } from '../api';
import { ButtonLink } from '../components/links';
import { TwoClickSubmit } from '../components/TwoClickSubmit';
import { formatInstant } from '../time';
import { SecurityBadge, StatusBadge } from './Requests';
import { Application, statusLabel } from './Responses';

type Item = Record<string, unknown> & { type?: string };
/** One stored response (`GET /api/v1/responses/ID`). Instants are UTC; `request` and `response` are as stored. */
export interface ResponseRecord {
  id: string; owner_name: string; application: string | null; application_declared: unknown;
  project?: string | null; conversation?: string | null; operation?: string | null;
  model: string; status: string; level: string | null; request_id?: string | number | null; trace?: string | null;
  created: string | null; completed: string | null;
  request: Record<string, unknown> & { input?: unknown };
  response: Record<string, unknown> & { output?: Item[]; usage?: Record<string, unknown> & { output_tokens_details?: Record<string, number> };
    error?: { message?: string } | null; incomplete_details?: { reason?: string } | null };
  previous: string | null; following: string[]; can_delete: boolean;
}

export const recordQuery = (identifier: string) => ({
  queryKey: ['response', identifier] as const,
  queryFn: () => apiFetch<ResponseRecord>(`/api/v1/responses/${encodeURIComponent(identifier)}`),
});

const count = (value: unknown) => (typeof value === 'number' ? value : 0).toLocaleString('en-US');
const json = (value: unknown) => JSON.stringify(value, null, 2);
const PRE = 'm-0 whitespace-pre-wrap break-words';

function More({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="mb-3">
      <summary className="cursor-pointer text-text-muted">{title}</summary>
      <div className="mt-2">{children}</div>
    </details>
  );
}

/** The Responses API's input or output items: messages as text, reasoning summaries and anything else as its record. */
export function Items({ items }: { items: unknown }) {
  const list: Item[] = typeof items === 'string' ? [{ type: 'message', role: 'user', content: items }] : Array.isArray(items) ? items : [];
  return (
    <>
      {list.map((item, index) => {
        if (item.type === 'reasoning') {
          const summary = Array.isArray(item.summary) ? item.summary as { text?: string }[] : [];
          return <More key={index} title="Reasoning">{summary.map((part, at) => <pre key={at} className={PRE}>{part.text}</pre>)}</More>;
        }
        if (item.type === 'message' || (item.type === undefined && 'role' in item)) {
          const role = String(item.role ?? '');
          const parts = typeof item.content === 'string' ? null : Array.isArray(item.content) ? item.content as Item[] : [];
          return (
            <div key={index} className="mb-3" data-item="message">
              <strong>{role.charAt(0).toUpperCase() + role.slice(1)}</strong>
              {parts === null ? <pre className={PRE}>{String(item.content)}</pre> : parts.map((part, at) =>
                part.type === 'input_text' || part.type === 'output_text' ? <pre key={at} className={PRE}>{String(part.text ?? '')}</pre>
                  : part.type === 'refusal' ? <pre key={at} className={PRE}>{String(part.refusal ?? '')}</pre>
                    : <More key={at} title="Image input"><pre className={PRE}>{json(part)}</pre></More>)}
            </div>
          );
        }
        const title = String(item.type ?? 'item').replaceAll('_', ' ');
        return <More key={index} title={title.charAt(0).toUpperCase() + title.slice(1)}><pre className={PRE}>{json(item)}</pre></More>;
      })}
    </>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <div className="min-w-0"><dt className="text-xs text-text-muted">{label}</dt><dd className="m-0 text-sm break-words">{children ?? '—'}</dd></div>;
}

/** One stored response (`/responses/ID`): its labels, usage, chain, input and output, settings and usage details. */
export function StoredResponse() {
  const identifier = decodeURIComponent(location.pathname.split('/')[2] ?? '');
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const result = useQuery(recordQuery(identifier));
  const record = result.data;
  const usage = record?.response.usage ?? {};
  return (
    <div id="response" className="flex flex-col gap-4">
      <PageHeader title="Response" breadcrumbs={[{ label: 'Responses', href: '/responses' }, { label: 'Response' }]}
        actions={record && (
          <div className="flex flex-wrap gap-2">
            <ButtonLink href={`/responses/${encodeURIComponent(identifier)}?format=json`} download>Export JSON</ButtonLink>
            {record.can_delete && <TwoClickSubmit action={`/responses/${encodeURIComponent(identifier)}`} fields={{}} label="Delete"
              confirm="Delete this stored response?" name="do" value="delete" />}
          </div>
        )} />
      {result.isError && <Alert tone="danger" title={result.error instanceof ApiError ? result.error.message : 'The stored response is not answering.'} />}
      {!record && !result.isError && <Skeleton className="h-64" />}
      {record && (
        <>
          <Card>
            <dl id="response-facts" className="m-0 grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Fact label="ID"><code className="break-all">{record.id}</code></Fact>
              <Fact label="User">{record.owner_name}</Fact>
              <Fact label="Application"><Application name={record.application} declared={record.application_declared} /></Fact>
              {(['project', 'conversation', 'operation'] as const).map((field) => record[field]
                ? <Fact key={field} label={field.charAt(0).toUpperCase() + field.slice(1)}>{record[field]}</Fact> : null)}
              <Fact label="Model">{record.model}</Fact>
              <Fact label="Status"><StatusBadge outcome={statusLabel(record.status)} error={record.status === 'failed'} /></Fact>
              <Fact label="Sensitivity"><SecurityBadge level={record.level} /></Fact>
              <Fact label="Created">{formatInstant(record.created, preferences)}</Fact>
              {record.completed && record.completed !== record.created && <Fact label="Completed">{formatInstant(record.completed, preferences)}</Fact>}
              {record.request_id != null && record.request_id !== '' && (
                <Fact label="Model request"><a href={`/requests/${encodeURIComponent(String(record.request_id))}`}>#{record.request_id}</a></Fact>
              )}
              {record.trace && <Fact label="Trace"><a href={`/log?trace=${encodeURIComponent(record.trace)}`}>{record.trace}</a></Fact>}
            </dl>
          </Card>
          <div aria-label="Usage" className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-3">
            <StatTile label="Input tokens" value={count(usage.input_tokens)} />
            <StatTile label="Output tokens" value={count(usage.output_tokens)} />
            <StatTile label="Reasoning tokens" value={count(usage.output_tokens_details?.reasoning_tokens)} />
          </div>
          {(record.previous || record.following.length > 0) && (
            <Card title="Chain">
              <nav aria-label="Response chain" className="flex flex-wrap gap-3">
                {record.previous && <a href={`/responses/${encodeURIComponent(record.previous)}`}>← Previous response</a>}
                {record.following.map((next) => <a key={next} href={`/responses/${encodeURIComponent(next)}`}>Next response →</a>)}
              </nav>
            </Card>
          )}
          <Card title="Input"><div id="response-input"><Items items={record.request.input} /></div></Card>
          <Card title="Output">
            <div id="response-output"><Items items={record.response.output} /></div>
            {record.response.error?.message && <p role="alert" className="m-0 text-danger">{record.response.error.message}</p>}
            {record.response.incomplete_details?.reason && <p className="m-0 text-text-muted">{record.response.incomplete_details.reason.replaceAll('_', ' ')}</p>}
          </Card>
          <Card>
            <More title="Settings"><pre id="response-settings" className={PRE}>{json(record.request)}</pre></More>
            <More title="Usage details"><pre id="response-usage" className={PRE}>{json(usage)}</pre></More>
          </Card>
        </>
      )}
    </div>
  );
}
