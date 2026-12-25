import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Button, Card, Input, Modal, PageHeader, Skeleton, StatTile } from '@jpkell/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { shellQuery } from '../api';
import { DisclosureCard } from '../components/DisclosureCard';
import { Labelled } from '../components/Labelled';
import { ButtonLink } from '../components/links';
import { NativeSelect, type Choice } from '../components/NativeSelect';
import { Pager } from '../components/Pager';
import { Sub, Table, Td, Tr } from '../components/Table';
import { TwoClickSubmit } from '../components/TwoClickSubmit';
import { keepInAddress, setAddress, useAddress } from '../hooks/address';
import { usePolling } from '../hooks/polling';
import { formatInstant, zoneOf, type TimePreferences } from '../time';

/** One batch (`GET /api/v1/batches`), as `/loadcoach/batches` keeps it, with what this person may do. Instants are UTC. */
export interface Batch {
  id: string; user: string; status: string; endpoint: string; node?: string | null;
  request_counts: { total: number; completed: number; failed: number };
  created_at: string | null; completed_at?: string | null; cancelled_at?: string | null;
  input_file_id?: string | null; output_file_id?: string | null; error_file_id?: string | null;
  metadata?: Record<string, string> | null;
  may_cancel: boolean; may_download: boolean; may_history: boolean;
}
export interface Ledger {
  batches: Batch[]; total: number; page: number; pages: number; limit: number; sizes: number[];
  filters: { q: string; status: string; owner: string; sort: string }; owners: string[];
  overview: { active: number; processed: number; total: number; errors: number; ready: number };
  count: number; can_stop: boolean; person: string;
}

export const FILTERS = ['q', 'status', 'owner', 'sort'] as const;
type Filter = typeof FILTERS[number];
const DEFAULTS: Record<string, string> = { sort: 'newest', page: '1' };
export const STATES: Record<string, string> = { in_progress: 'Running', completed: 'Completed', cancelled: 'Cancelled', cancelling: 'Cancelling', paused: 'Paused' };
const STATUS_CHOICES: Choice[] = [
  { value: '', label: 'All statuses' }, { value: 'in_progress', label: 'Running' }, { value: 'completed', label: 'Completed' },
  { value: 'cancelling', label: 'Cancelling' }, { value: 'cancelled', label: 'Cancelled' }, { value: 'paused', label: 'Paused' },
  { value: 'errors', label: 'With errors' },
];
const SORT_CHOICES: Choice[] = [
  { value: 'newest', label: 'Newest first' }, { value: 'oldest', label: 'Oldest first' },
  { value: 'errors', label: 'Most errors' }, { value: 'progress', label: 'Most processed' },
];

/** The address's ledger parameters, as the API takes them. */
export function ledgerQuery(search: string): string {
  const asked = new URLSearchParams(search);
  return new URLSearchParams([...FILTERS, 'limit', 'page'].flatMap((name) => asked.get(name) ? [[name, asked.get(name)!]] : [])).toString();
}
export const batchesQuery = (query: string) => ({
  queryKey: ['batches', query] as const,
  queryFn: () => apiFetch<Ledger>('/api/v1/batches' + (query ? `?${query}` : '')),
});

export const titleOf = (batch: Batch) => batch.metadata?.name || batch.id;
const count = (value: number) => value.toLocaleString('en-US');
const shown = (values: Record<string, string>) => Object.fromEntries(Object.entries(values).filter(([name, value]) => value && value !== DEFAULTS[name]));
/** Where an action comes back to: this view, with its filters and page. */
const here = () => {
  const kept = new URLSearchParams(location.search);
  for (const name of ['said', 'failed', 'inspect']) kept.delete(name);
  return '/batches' + (kept.size ? `?${kept}` : '');
};

function State({ batch }: { batch: Batch }) {
  const tone = batch.status === 'completed' ? 'text-success' : batch.status === 'in_progress' ? 'text-highlight' : batch.status === 'cancelled' ? 'text-text-muted' : 'text-warning';
  return <span className={`font-semibold ${tone}`} data-state={batch.status}>{STATES[batch.status] ?? batch.status}</span>;
}

/** Processed requests as a bar: successful answers, then errors, out of the batch's total. */
export function Progress({ batch }: { batch: Batch }) {
  const { completed, failed, total } = batch.request_counts;
  const done = completed + failed;
  const share = (value: number) => `${(100 * value) / (total || 1)}%`;
  const percent = Math.trunc((100 * done) / (total || 1));
  return (
    <div className="min-w-44">
      <div className="mb-1 flex justify-between gap-2 text-sm"><strong data-progress-label>{count(done)} / {count(total)} processed</strong><span className="text-text-muted" data-percent>{percent}%</span></div>
      <div role="progressbar" aria-label="Processed requests" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}
        aria-valuetext={`${done} of ${total} processed: ${completed} successful, ${failed} errors`} data-progress
        className="flex h-2 overflow-hidden rounded-sm bg-surface-sunken">
        <div className="bg-highlight" data-completed-bar style={{ width: share(completed) }} />
        <div className="bg-danger" data-failed-bar style={{ width: share(failed) }} />
      </div>
      <div className="mt-1 flex justify-between gap-2 text-sm">
        <span className="text-text-muted" data-success-label>{count(completed)} successful</span>
        <span className={failed ? 'text-danger' : 'text-text-muted'} data-error-label>{failed ? `${count(failed)} errors` : 'No errors'}</span>
      </div>
    </div>
  );
}

function Actions({ batch }: { batch: Batch }) {
  return (
    <div className="flex flex-wrap items-center gap-2" data-actions>
      {batch.may_download && batch.output_file_id && <ButtonLink href={`/batches/${encodeURIComponent(batch.output_file_id)}`}>Answers</ButtonLink>}
      {batch.may_download && batch.error_file_id && <ButtonLink href={`/batches/${encodeURIComponent(batch.error_file_id)}`}>Errors</ButtonLink>}
      {batch.may_cancel && (
        <TwoClickSubmit action="/batches" label="Cancel" confirm="Cancel this batch?" ariaLabel={`Cancel ${titleOf(batch)}`} name="do" value="cancel"
          fields={{ batch: batch.id, ...(batch.node ? { node: batch.node } : {}), return_to: here() }} />
      )}
      {!batch.may_download ? <Sub>Files visible to owner</Sub>
        : !batch.output_file_id && !batch.error_file_id && <Sub>{['in_progress', 'paused', 'cancelling'].includes(batch.status) ? 'Files available when finished' : 'No result files'}</Sub>}
    </div>
  );
}

function Inspector({ batch, preferences }: { batch: Batch; preferences: TimePreferences }) {
  const [copied, setCopied] = useState('');
  const { total, completed, failed } = batch.request_counts;
  const copy = async () => {
    try { await navigator.clipboard.writeText(batch.id); setCopied('Batch ID copied.'); } catch { setCopied('Clipboard unavailable; select the ID to copy it.'); }
  };
  return (
    <div id="batch-inspector" className="flex flex-col gap-3">
      <div className="flex flex-wrap justify-between gap-2"><State batch={batch} /><span className="text-sm text-text-muted" data-owner>{batch.user}</span></div>
      <h3 id="detail-name" className="m-0 text-lg font-semibold break-words">{titleOf(batch)}</h3>
      <div className="flex items-start gap-2">
        <code className="flex-1 break-all" data-id>{batch.id}</code>
        <Button onClick={() => void copy()}>Copy ID</Button>
      </div>
      {copied && <p className="m-0 text-sm text-text-muted" role="status">{copied}</p>}
      <Progress batch={batch} />
      <p className="m-0 text-sm text-text-muted" id="detail-outcome">{batch.status === 'cancelled'
        ? 'Cancelled. Completed answers are kept; unprocessed requests will not run.' : 'Live requests take priority. Progress survives restarts.'}</p>
      <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
        <dt className="font-semibold">Submitted</dt><dd className="m-0" data-created>{formatInstant(batch.created_at, preferences)}</dd>
        <dt className="font-semibold">Endpoint</dt><dd className="m-0"><code data-endpoint>{batch.endpoint}</code></dd>
        <dt className="font-semibold">Input file</dt><dd className="m-0"><code className="break-all" data-input-file>{batch.input_file_id ?? '—'}</code></dd>
        <dt className="font-semibold">Finished</dt><dd className="m-0" data-finished>{formatInstant(batch.completed_at || batch.cancelled_at, preferences)}</dd>
        <dt className="font-semibold">Unprocessed</dt><dd className="m-0" data-remaining>{count(total - completed - failed)}</dd>
      </dl>
      <section className="flex flex-col gap-2 border-t border-border pt-3" aria-labelledby="batch-results-heading">
        <h4 id="batch-results-heading" className="m-0 font-semibold">Results &amp; actions</h4>
        <Actions batch={batch} />
        {batch.may_history && <a href={`/log?trace=${encodeURIComponent(batch.id)}`}>View history →</a>}
        <p className="m-0 text-sm text-text-muted">Answers and errors are downloadable by the batch owner. Files remain available until the configured retention period ends.</p>
      </section>
      <details>
        <summary className="cursor-pointer text-text-muted">Batch API record</summary>
        <pre id="batch-record" className="mt-2 mb-0 max-h-80 overflow-auto rounded-md border border-border bg-surface-sunken p-3 text-sm whitespace-pre-wrap break-words">
          {JSON.stringify(Object.fromEntries(Object.entries(batch).filter(([name]) => !name.startsWith('may_'))), null, 2)}
        </pre>
      </details>
    </div>
  );
}

function Code({ id, caption, text }: { id: string; caption: string; text: string }) {
  const [said, setSaid] = useState('');
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setSaid('Copied.'); } catch { setSaid('Clipboard unavailable.'); }
  };
  return (
    <figure id={id} className="m-0 flex flex-col gap-1">
      <figcaption className="flex items-center justify-between gap-2 text-sm text-text-muted">{caption}
        <span className="flex items-center gap-2"><span role="status">{said}</span><Button variant="ghost" onClick={() => void copy()} aria-label={`Copy ${caption}`}>Copy</Button></span>
      </figcaption>
      <pre className="m-0 overflow-x-auto rounded-md border border-border bg-surface-sunken p-3 text-sm"><code>{text}</code></pre>
    </figure>
  );
}

const EXAMPLE = '{"custom_id":"ticket-001","method":"POST","url":"/v1/chat/completions","body":{"model":"YOUR_MODEL","messages":[{"role":"user","content":"Classify this support ticket."}]}}';

/** The Jinja `guide()`: how to submit a batch through the OpenAI-compatible API. */
function Guide() {
  return (
    <div className="flex flex-col gap-3">
      <p className="m-0">Submit a JSONL file to the control node’s OpenAI-compatible Batch API using your own API key. Each line contains one request.</p>
      <p className="m-0">Responses lines use <code>/v1/responses</code> with <code>input</code> instead of messages. They are stateless: omit <code>stream</code> and <code>previous_response_id</code>; <code>store</code> defaults to false. These lines may share a file with chat completions.</p>
      <Code id="batch-example-input" caption="requests.jsonl" text={EXAMPLE} />
      <h3 className="m-0 text-base font-semibold">1. Upload your requests</h3>
      <Code id="batch-example-upload" caption="Shell" text={'curl CONTROL_NODE/v1/files \\\n  -H "Authorization: Bearer KEY" \\\n  -F purpose=batch -F file=@requests.jsonl'} />
      <h3 className="m-0 text-base font-semibold">2. Create the batch</h3>
      <Code id="batch-example-create" caption="Shell" text={'curl CONTROL_NODE/v1/batches \\\n  -H "Authorization: Bearer KEY" \\\n  -H "content-type: application/json" \\\n  -d \'{"input_file_id":"FILE_ID","endpoint":"/v1/chat/completions","completion_window":"24h","metadata":{"name":"Support ticket classification"}}\''} />
      <h3 className="m-0 text-base font-semibold">3. Check progress and retrieve results</h3>
      <Code id="batch-example-results" caption="Shell" text={'curl CONTROL_NODE/v1/batches/BATCH_ID -H "Authorization: Bearer KEY"\ncurl CONTROL_NODE/v1/files/OUTPUT_FILE_ID/content -H "Authorization: Bearer KEY"'} />
      <p className="m-0 text-sm text-text-muted">Replace CONTROL_NODE, KEY, YOUR_MODEL and the file and batch IDs with your own values. Live requests take priority; batch progress survives restarts.</p>
    </div>
  );
}

function Filters({ ledger, asked, onDirty }: { ledger: Ledger; asked: URLSearchParams; onDirty: (dirty: boolean) => void }) {
  const applied = Object.fromEntries(FILTERS.map((key) => [key, key === 'sort' ? ledger.filters.sort : asked.get(key) ?? ''])) as Record<Filter, string>;
  const appliedKey = JSON.stringify(applied);
  const [draft, setDraft] = useState(applied);
  useEffect(() => { setDraft(JSON.parse(appliedKey)); }, [appliedKey]);
  const dirty = JSON.stringify(draft) !== appliedKey;
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  const apply = (values: Record<Filter, string>) =>
    setAddress(shown({ ...values, q: values.q.trim(), ...(asked.get('limit') ? { limit: asked.get('limit')! } : {}) }));
  // A search applies once typing pauses and a choice at once, as the Jinja page did; Apply sends it now.
  const typing = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(typing.current), []);
  const search = (value: string) => {
    const next = { ...draft, q: value };
    setDraft(next);
    window.clearTimeout(typing.current);
    typing.current = window.setTimeout(() => apply(next), 350);
  };
  const choose = (key: Filter, value: string) => { window.clearTimeout(typing.current); const next = { ...draft, [key]: value }; setDraft(next); apply(next); };
  const submit = (event: FormEvent) => { event.preventDefault(); window.clearTimeout(typing.current); apply(draft); };
  const owners: Choice[] = [{ value: '', label: 'Everyone' }, ...ledger.owners.map((owner) => ({ value: owner, label: owner === ledger.person ? 'My batches' : owner })),
    ...(draft.owner && !ledger.owners.includes(draft.owner) ? [{ value: draft.owner, label: `${draft.owner} (unavailable)` }] : [])];
  return (
    <form id="batch-filters" role="search" onSubmit={submit} className="grid grid-cols-[minmax(0,1fr)] items-end gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,2fr)_repeat(3,minmax(0,1fr))_auto]">
      <Labelled id="batch-search" label="Find a batch">
        <Input id="batch-search" name="q" type="search" value={draft.q} placeholder="Name, batch ID or endpoint…" onChange={(event) => search(event.target.value)} />
      </Labelled>
      <Labelled id="batch-status" label="Status">
        <NativeSelect id="batch-status" name="status" value={draft.status} choices={STATUS_CHOICES} onChange={(event) => choose('status', event.target.value)} />
      </Labelled>
      <Labelled id="batch-owner" label="Owner">
        <NativeSelect id="batch-owner" name="owner" value={draft.owner} choices={owners} onChange={(event) => choose('owner', event.target.value)} />
      </Labelled>
      <Labelled id="batch-sort" label="Sort by">
        <NativeSelect id="batch-sort" name="sort" value={draft.sort} choices={SORT_CHOICES} onChange={(event) => choose('sort', event.target.value)} />
      </Labelled>
      <div className="flex gap-2">
        <Button type="submit" variant="primary">Apply</Button>
        <ButtonLink href="/batches" onClick={(event) => { event.preventDefault(); setAddress({}); }}>Clear</ButtonLink>
      </div>
    </form>
  );
}

/** Batches (`/batches`): the background batches in scope, their progress, results and cancellation, and how to submit one. */
export function Batches() {
  const address = useAddress();
  const query = ledgerQuery(address);
  const asked = new URLSearchParams(address);
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const [held, setHeld] = useState(false);
  const result = useQuery({ ...batchesQuery(query), placeholderData: keepPreviousData, refetchInterval: usePolling(5000, held) });
  const ledger = result.data;
  const [guide, setGuide] = useState(false);
  const [notes, setNotes] = useState(false);
  const said = asked.get('said');
  const failed = asked.get('failed') === '1';
  const inspected = ledger?.batches.find((batch) => batch.id === asked.get('inspect')) ?? null;
  const openGuide = () => { setGuide(true); requestAnimationFrame(() => document.getElementById('batch-submission')?.scrollIntoView?.({ block: 'start' })); };
  const filtered = ledger && (ledger.filters.q || ledger.filters.status || ledger.filters.owner);
  const link = (number: number) => {
    const values = shown({ ...Object.fromEntries(asked), page: String(number) });
    delete values.said; delete values.failed;
    return { href: '/batches?' + new URLSearchParams(values), go: () => setAddress(values) };
  };
  const exportUrl = `/api/v1/batches?${new URLSearchParams([...new URLSearchParams(query)].filter(([name]) => FILTERS.includes(name as Filter)).concat([['export', 'csv']]))}`;
  return (
    <div id="batch-workspace" className="flex flex-col gap-4">
      <PageHeader title="Batches" actions={<Button variant="primary" onClick={openGuide} data-batch-guide>Submit via API →</Button>} />
      {said && <div data-said><Alert tone={failed ? 'danger' : 'success'} title={said} action={<Button variant="ghost" onClick={() => keepInAddress({ said: null, failed: null })}>Dismiss</Button>} /></div>}
      {result.isError && <Alert tone="danger" title={result.error instanceof ApiError ? result.error.message : 'The batch ledger is not answering.'} />}
      {!ledger && !result.isError && <Skeleton className="h-64" />}
      {ledger && (
        <div id="batches" className="flex flex-col gap-4">
          <div aria-label="Batch overview" className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <div id="active-count"><StatTile label="Active batches" value={ledger.overview.active} /><Sub>Running, paused or cancelling</Sub></div>
            <div id="processed-count"><StatTile label="Requests processed" value={count(ledger.overview.processed)} /><Sub>of {count(ledger.overview.total)} submitted requests</Sub></div>
            <div id="error-count"><StatTile label="Batches with errors" value={ledger.overview.errors} /><Sub>Review the error count below</Sub></div>
            <div id="ready-count"><StatTile label="Your result files" value={ledger.overview.ready} /><Sub>Batches with answers to download</Sub></div>
          </div>
          <Filters ledger={ledger} asked={asked} onDirty={setHeld} />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div><strong id="batch-visible-count">{ledger.total} {ledger.total === 1 ? 'batch' : 'batches'}</strong>
              <span className="ml-2 text-sm text-text-muted">{filtered ? 'Filtered' : 'All visible batches'} · times in {zoneOf(preferences)}</span></div>
            <div className="flex flex-wrap gap-2">
              <ButtonLink href={exportUrl} download>Export list</ButtonLink>
              {ledger.can_stop
                ? <TwoClickSubmit action="/batches" label="Stop all running" confirm="Stop all running batches?" name="do" value="cancel-all" fields={{ return_to: here() }} />
                : <Button disabled>Stop all running</Button>}
            </div>
          </div>
          <Card className="min-w-0">
            <div role="region" aria-label="Batch ledger" tabIndex={0}>
              <Table id="batches-table" className="min-w-[980px]" label="Batches with status, processed requests, ownership, submission time, endpoint and results"
                head={['Batch', 'Status', 'Request progress', 'Owner / submitted', 'Endpoint', 'Results & actions']}
                empty={ledger.count
                  ? <>No matching batches. <a href="/batches" onClick={(event) => { event.preventDefault(); setAddress({}); }}>Clear filters</a>.</>
                  : <>No batches. <button type="button" className="text-highlight underline" onClick={openGuide}>Submit a batch through the API</button>.</>}>
                {ledger.batches.map((batch) => (
                  <Tr key={batch.id} data-batch={batch.id}>
                    <Td>
                      <button type="button" className="flex flex-col text-left" data-open aria-label={`Inspect ${titleOf(batch)}`} onClick={() => keepInAddress({ inspect: batch.id })}>
                        <strong data-name>{titleOf(batch)}</strong><code className="text-xs text-text-muted break-all" data-id>{batch.id}</code>
                      </button>
                      {batch.may_history && <a className="mt-1 inline-block text-sm" href={`/log?trace=${encodeURIComponent(batch.id)}`}>View history</a>}
                    </Td>
                    <Td><State batch={batch} /></Td>
                    <Td><Progress batch={batch} /></Td>
                    <Td><span data-owner>{batch.user}</span><Sub><span data-created>{formatInstant(batch.created_at, preferences)}</span></Sub></Td>
                    <Td><code data-endpoint>{batch.endpoint}</code></Td>
                    <Td><Actions batch={batch} /></Td>
                  </Tr>
                ))}
              </Table>
            </div>
          </Card>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2 text-sm text-text-muted" htmlFor="batch-limit">Per page
              <NativeSelect id="batch-limit" name="limit" className="w-auto" value={String(ledger.limit)}
                choices={ledger.sizes.map((size) => ({ value: String(size), label: String(size) }))}
                onChange={(event) => keepInAddress({ limit: event.target.value, page: null })} />
            </label>
            <Pager total={ledger.total} page={ledger.page} pages={ledger.pages} link={link} />
          </div>
        </div>
      )}
      <DisclosureCard id="batch-submission" title="Submit a batch / API guide" open={guide} onToggle={setGuide}><Guide /></DisclosureCard>
      <DisclosureCard title="How background batches work" open={notes} onToggle={setNotes}>
        <p className="m-0 text-sm text-text-muted">Live requests go first. Requests are routed to eligible compute nodes, and progress survives restarts. Cancelling keeps completed answers and stops requests that have not started. Input and result files remain available until the configured retention period ends.</p>
      </DisclosureCard>
      <Modal open={inspected !== null} onOpenChange={(open) => { if (!open) keepInAddress({ inspect: null }); }} title="Batch details" wide>
        {inspected && <Inspector batch={inspected} preferences={preferences} />}
      </Modal>
    </div>
  );
}
