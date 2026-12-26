import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Badge, Button, Card, Input, PageHeader, Skeleton, StatTile } from '@jpkell/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { DisclosureCard } from '../components/DisclosureCard';
import { Labelled } from '../components/Labelled';
import { ButtonLink } from '../components/links';
import { NativeSelect } from '../components/NativeSelect';
import { Table, Td, Th, Tr } from '../components/Table';
import { TwoClickButton } from '../components/TwoClickButton';
import { keepInAddress, useAddress } from '../hooks/address';

type Tone = 'neutral' | 'highlight' | 'success' | 'warning' | 'danger' | 'info';
/** One collection in the inventory (`GET /api/v1/collections`, `evaluation_views.collection_summary`). */
export interface Summary {
  id: string; title: string; level: string; model_label: string; state: string; state_label: string; tone: string;
  document_count: number; ready_count: number; chunk_count: number;
}
/** `GET /api/v1/collections`. */
export interface Inventory {
  collections: Summary[]; limit: number; sources: number; ready: number; attention: number; embedders: string[]; levels: string[]; unavailable: string;
}
/** One source document of a collection, with its indexing state. */
export interface SourceDocument { id: string; name: string; mime: string; state: string; status: string; chunks: number; diagnostics?: { request?: string } | null }
/** One collection as LoadCoach keeps it. */
export interface CollectionRecord {
  id: string; title: string; level: string; model_label: string; model_id: string; fingerprint: string; build: string; dimensions: number | null;
  documents: SourceDocument[];
}
/** `GET /api/v1/collections/{collection}`. */
export interface CollectionPayload {
  collection: CollectionRecord; embedders: string[]; answer_models: string[]; unavailable: string; content_limits: Record<string, number>;
}
/** One retrieved excerpt in an answer. */
export interface Excerpt { id: string; name: string; similarity: number; text: string; page?: number | null; line?: number | null }
/** What a query answered: an optional answer, its excerpts, which were cited and the requests made. */
export interface QueryResult { answer?: string; sources: Excerpt[]; cited?: string[]; requests?: string[] }
/** `GET /api/v1/collections/{collection}/sources/{chunk}`. */
export interface SourcePayload {
  collection: { id: string; title: string; level: string };
  source: { id: string; name: string; text: string; page?: number | null; line?: number | null; ordinal: number; document: string; digest: string; generation: number | string };
}

const TONES: Record<string, Tone> = { success: 'success', orange: 'warning', azure: 'info' };
const failure = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);
const diagnosed = (error: unknown) => (error instanceof ApiError ? String((error.details?.diagnostics as { request?: string } | undefined)?.request ?? '') : '');
const hint = 'text-sm text-text-muted';
const STATES = [{ value: '', label: 'All statuses' }, { value: 'ready', label: 'Ready to retrieve' }, { value: 'indexing', label: 'Indexing' },
  { value: 'attention', label: 'Needs attention' }, { value: 'pending', label: 'Awaiting indexing' }, { value: 'empty', label: 'Add sources' }];
/** Where a document's state shows in its badge. */
export const documentTone = (state: string): Tone => (state === 'ready' ? 'success' : state === 'failed' ? 'warning' : state === 'indexing' ? 'info' : 'neutral');
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const where = (source: { page?: number | null; line?: number | null }) => (source.page ? `Page ${source.page}` : `Line ${source.line}`);
/** Whether a collection matches the inventory search (title, embedder, sensitivity) and status filter. */
export const matches = (item: Summary, query: string, state: string) =>
  (!state || item.state === state) && `${item.title} ${item.model_label} ${item.level}`.toLowerCase().includes(query.trim().toLowerCase());
/** The status line over a collection's sources. */
export function describe(documents: SourceDocument[]): string {
  const count = (state: string) => documents.filter((doc) => doc.state === state).length;
  const active = count('indexing'), ready = count('ready'), failed = count('failed'), stopped = count('stopped');
  const pending = documents.length - active - ready - failed - stopped;
  if (active) return `Indexing ${active} source(s)… Status updates automatically.`;
  if (!documents.length) return 'Upload a source to begin.';
  return `${ready} ready${failed ? ` · ${failed} failed; see the reason below` : ''}${stopped ? ` · ${stopped} stopped` : ''}${pending ? ` · ${pending} awaiting indexing or retry` : ''}.`;
}

/** A said line, with its request diagnostics when a refusal had some. */
function Said({ said, clear }: { said: { text: string; failed: boolean; request?: string } | null; clear: () => void }) {
  return (
    <div data-said data-failed={said?.failed ? 'true' : 'false'} role="status" aria-live="polite">
      {said && <Alert tone={said.failed ? 'danger' : 'success'} title={said.text} action={<Button variant="ghost" onClick={clear}>Dismiss</Button>}>
        {said.request && <RequestLinks requests={[said.request]} />}
      </Alert>}
    </div>
  );
}

/** Links to the requests behind an answer or a refusal. */
function RequestLinks({ requests }: { requests?: string[] }) {
  if (!requests?.length) return null;
  return <p className="m-0 mt-2 text-sm">Request diagnostics: {requests.map((entry, index) => <span key={entry}>{index ? ', ' : ''}<a href={`/requests/${entry}`}>{entry}</a></span>)}</p>;
}

const send = (path: string, body: Record<string, unknown>) => apiFetch<{ said?: string; id?: string; result?: QueryResult }>(path, { method: 'POST', json: body });

/** Collections: the caller's private source sets, how ready each is, and a new one. */
export function Collections() {
  const found = useQuery({ queryKey: ['collections'], queryFn: () => apiFetch<Inventory>('/api/v1/collections') });
  const address = new URLSearchParams(useAddress());
  const query = address.get('q') ?? '', state = address.get('state') ?? '';
  const [creating, setCreating] = useState<boolean | null>(null);
  const [draft, setDraft] = useState({ title: '', model: '', level: 'normal' });
  const [said, setSaid] = useState<{ text: string; failed: boolean } | null>(null);
  const data = found.data;
  const shown = data?.collections.filter((item) => matches(item, query, state)) ?? [];
  const open = creating ?? (!!address.get('new') || (!!data && !data.collections.length));
  const create = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    try {
      const answer = await send('/api/v1/collections', { do: 'create', ...draft });
      window.location.assign(`/collections/${encodeURIComponent(answer.id ?? '')}`);
    } catch (error) {
      setSaid({ text: failure(error, 'The collection could not be created. Try again.'), failed: true });
    }
  };
  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-4">
      <PageHeader title="Collections" actions={<>
        <Button variant="secondary" onClick={() => void found.refetch()}>Refresh status</Button>
        <Button variant="primary" onClick={() => { setCreating(true); setTimeout(() => document.getElementById('collection-title')?.focus()); }}>+ New collection</Button>
      </>} />
      <Said said={said} clear={() => setSaid(null)} />
      {found.isError && <Alert tone="danger" title={failure(found.error, 'Your collections could not be loaded. Try again.')} />}
      {found.isPending && <Skeleton lines={8} />}
      {data?.unavailable && <Alert tone="warning" title={data.unavailable} />}
      {data && (
        <>
          <div role="group" aria-label="Collection inventory" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatTile label="Collections" value={`${data.collections.length} / ${data.limit}`} />
            <StatTile label="Source documents" value={data.sources} />
            <StatTile label="Ready to retrieve" value={data.ready} />
            <StatTile label="Need attention" value={data.attention} />
          </div>
          <form role="search" className="flex flex-wrap items-end gap-2" onSubmit={(event) => event.preventDefault()}>
            <Input id="collection-search" type="search" aria-label="Search collections" placeholder="Search collections, embedders or sensitivity" className="min-w-0 flex-1"
              value={query} onChange={(event) => keepInAddress({ q: event.target.value || null })} />
            <NativeSelect id="collection-state" aria-label="Collection status" value={state} choices={STATES} onChange={(event) => keepInAddress({ state: event.target.value || null })} />
          </form>
          <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <section aria-label="Your collections" className="flex flex-col gap-3">
              <div className={`flex flex-wrap justify-between gap-2 ${hint}`}><span data-evaluation-count>{shown.length} of {data.collections.length} collections</span><span>Only your collections</span></div>
              <div className="grid grid-cols-[minmax(0,1fr)] gap-3 md:grid-cols-2">
                {shown.map((item) => (
                  <article key={item.id} data-evaluation-row data-state={item.state} className="flex flex-col gap-3 rounded-md border border-border bg-surface p-card shadow-sm">
                    <div className="flex items-start gap-3">
                      <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-full bg-highlight-soft font-semibold text-highlight">{item.title.slice(0, 1).toUpperCase()}</span>
                      <div className="min-w-0 flex-1">
                        <h2 className="m-0 break-words text-base font-semibold"><a href={`/collections/${item.id}`}>{item.title}</a></h2>
                        <p className={`m-0 ${hint}`}>{item.document_count} source{item.document_count !== 1 ? 's' : ''} · {item.ready_count} ready · {item.chunk_count} chunks</p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <Badge tone={TONES[item.tone] ?? 'neutral'}>{item.state_label}</Badge>
                      <span className="text-text-muted">{item.level}</span><span className="min-w-0 break-all text-text-muted">{item.model_label}</span>
                      <a className="ms-auto" href={`/collections/${item.id}`} aria-label={`Open ${item.title}`}>Open →</a>
                    </div>
                  </article>
                ))}
              </div>
              {!shown.length && (
                <div data-evaluation-empty><Card title={data.collections.length ? 'No collections match' : 'Start with a business use case'}>
                  <p className="m-0 text-text-muted">{data.collections.length ? 'Clear the search or change the status filter.' : 'Create a collection, add your source documents, then index them before searching.'}</p>
                </Card></div>
              )}
            </section>
            <aside aria-label="Build a useful test set">
              <Card title="Build a useful test set">
                <ol className="m-0 flex flex-col gap-2 ps-5">
                  <li><strong>Choose a business task</strong><p className={`m-0 ${hint}`}>Start with a real policy, process or document question.</p></li>
                  <li><strong>Add &amp; index sources</strong><p className={`m-0 ${hint}`}>Use the same source material across models.</p></li>
                  <li><strong>Inspect the evidence</strong><p className={`m-0 ${hint}`}>Check facts, citations and missing information.</p></li>
                </ol>
                <p className={`m-0 mt-3 ${hint}`}>Collections make human evaluation across multiple models repeatable. Sources remain private to their owner, including from administrators.</p>
              </Card>
            </aside>
          </div>
          <DisclosureCard id="new-collection" title="New collection" open={open} onToggle={setCreating}>
            <form className="flex flex-col gap-3" onSubmit={create}>
              <div className="grid grid-cols-[minmax(0,1fr)] gap-3 md:grid-cols-[5fr_4fr_3fr]">
                <Labelled id="collection-title" label="Name"><Input id="collection-title" name="title" required maxLength={120} value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} /></Labelled>
                <Labelled id="collection-embedder" label="Local embedder">
                  <NativeSelect id="collection-embedder" name="model" required value={draft.model} onChange={(event) => setDraft({ ...draft, model: event.target.value })}
                    choices={[{ value: '', label: 'Choose an embedder' }, ...data.embedders.map((model) => ({ value: model, label: model }))]} />
                </Labelled>
                <Labelled id="collection-level" label="Sensitivity">
                  <NativeSelect id="collection-level" name="level" value={draft.level} onChange={(event) => setDraft({ ...draft, level: event.target.value })} choices={data.levels.map((level) => ({ value: level, label: level }))} />
                </Labelled>
              </div>
              <p className={`m-0 ${hint}`}>Up to {data.limit} owner-private collections. Sensitivity is fixed. The embedding model identity, settings fingerprint and server build are pinned.</p>
              <div><Button type="submit" variant="primary">Create collection</Button></div>
            </form>
          </DisclosureCard>
        </>
      )}
    </div>
  );
}

const idOf = (prefix: string) => decodeURIComponent(location.pathname.split('/')[prefix === 'source' ? 4 : 2] ?? '');

/** One collection: its sources and their indexing, a question against them, the answer with its evidence, and maintenance. */
export function Collection() {
  const id = idOf('collection');
  const queryClient = useQueryClient();
  const found = useQuery({
    queryKey: ['collection', id], queryFn: () => apiFetch<CollectionPayload>(`/api/v1/collections/${encodeURIComponent(id)}`),
    // Sources being indexed are checked every two seconds, backing off after failures; nothing else on the page is replaced.
    refetchInterval: (query) => (query.state.data?.collection.documents.some((doc) => doc.state === 'indexing') && !document.hidden
      ? Math.min(2000 * 2 ** query.state.fetchFailureCount, 15000) : false),
    retry: false,
  });
  const [said, setSaid] = useState<{ text: string; failed: boolean; request?: string } | null>(null);
  const [asked, setAsked] = useState({ question: '', model: '', minimum: '.65' });
  const [result, setResult] = useState<QueryResult | null>(null);
  const [busy, setBusy] = useState(false);
  const data = found.data;
  const path = `/api/v1/collections/${encodeURIComponent(id)}`;
  const act = async (body: Record<string, unknown>, done?: (answer: { said?: string; result?: QueryResult }) => void) => {
    setBusy(true);
    try {
      const answer = await send(path, body);
      if (answer.said) setSaid({ text: answer.said, failed: false });
      done?.(answer);
      await queryClient.invalidateQueries({ queryKey: ['collection', id] });
    } catch (error) {
      setSaid({ text: failure(error, 'The collection service did not answer. Try again.'), failed: true, request: diagnosed(error) });
    } finally {
      setBusy(false);
    }
  };
  const record = data?.collection;
  const ready = record?.documents.some((doc) => doc.state === 'ready');
  const step = result ? 2 : ready ? 1 : 0;
  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-4">
      <PageHeader title={record?.title ?? 'Collection'} actions={<>
        <Button variant="secondary" onClick={() => void found.refetch()}>Refresh status</Button>
        <ButtonLink href={`/workflows?new=1&collection=${encodeURIComponent(id)}`} primary>Create workflow</ButtonLink>
      </>} />
      <Said said={said} clear={() => setSaid(null)} />
      {found.isError && !data && <Alert tone="danger" title={failure(found.error, 'The collection could not be loaded. Try again.')} />}
      {found.isPending && <Skeleton lines={10} />}
      {data?.unavailable && <Alert tone="warning" title={data.unavailable} />}
      {record && data && (
        <>
          <p className={`m-0 flex flex-wrap gap-x-4 gap-y-1 ${hint}`}>
            <strong>{record.level}</strong><span className="break-all">Embedder {record.model_label}</span>
            <span><span data-collection-dimensions>{record.dimensions ?? 'No'}</span> dimensions</span>
            <a href={`/log?trace=collection-${record.id}`}>View collection event log</a>
          </p>
          <ol id="collection-steps" aria-label="Collection evaluation steps" className="m-0 grid list-none grid-cols-3 gap-2 p-0 text-sm">
            {['Prepare sources', 'Retrieve evidence', 'Review answer'].map((label, index) => (
              <li key={label} aria-current={index === step ? 'step' : undefined} data-complete={index < step ? '' : undefined}
                className={`flex items-center gap-2 rounded-md p-2 ${index === step ? 'bg-highlight-soft font-semibold' : 'bg-surface-sunken'}`}>
                <span aria-hidden="true" className="flex size-6 shrink-0 items-center justify-center rounded-full border border-border">{index < step ? '✓' : index + 1}</span>{label}
              </li>
            ))}
          </ol>
          <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <Documents record={record} limits={data.content_limits} busy={busy} act={act} failed={found.isError} />
            <div className="flex min-w-0 flex-col gap-4">
              <div id="collection-query"><Card title="Search and ask">
                <form className="flex flex-col gap-3" onSubmit={(event) => { event.preventDefault(); void act({ do: 'query', ...asked }, (answer) => setResult(answer.result ?? null)); }}>
                  <Labelled id="collection-question" label="Question">
                    <textarea id="collection-question" name="question" rows={3} maxLength={500} required value={asked.question} onChange={(event) => setAsked({ ...asked, question: event.target.value })}
                      className="w-full rounded-md border border-border bg-surface px-3 py-2 text-text" />
                  </Labelled>
                  <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-[2fr_1fr]">
                    <Labelled id="collection-answer-model" label="Answer model">
                      <NativeSelect id="collection-answer-model" name="model" value={asked.model} onChange={(event) => setAsked({ ...asked, model: event.target.value })}
                        choices={[{ value: '', label: 'Retrieve excerpts only' }, ...data.answer_models.map((model) => ({ value: model, label: model }))]} />
                    </Labelled>
                    <Labelled id="collection-minimum" label="Minimum cosine similarity">
                      <Input id="collection-minimum" name="minimum" type="number" min={0} max={1} step=".01" required value={asked.minimum} onChange={(event) => setAsked({ ...asked, minimum: event.target.value })} />
                    </Labelled>
                  </div>
                  <p className={`m-0 ${hint}`}>Returns up to three excerpts. Similarity is a retrieval score, not answer confidence. No relevant hits means no answer-model request. Use an embedder configured for unprefixed text and check relevance on your own sources.</p>
                  <div><Button type="submit" variant="primary" disabled={busy}>Search sources</Button></div>
                </form>
              </Card></div>
              <div id="collection-result" data-has-result={result ? 'yes' : 'no'}><Card title="Answer & evidence">
                {result ? (
                  <div className="flex flex-col gap-3">
                    {result.answer && <p className="m-0 whitespace-pre-wrap break-words">{result.answer}</p>}
                    {result.sources.length ? result.sources.map((source) => (
                      <article key={source.id} className="flex flex-col gap-2 rounded-md border border-border p-3">
                        <div className="flex flex-wrap justify-between gap-2"><a href={`/collections/${record.id}/sources/${source.id}`}>{source.name}</a><Badge tone="neutral">Similarity {source.similarity.toFixed(3)}</Badge></div>
                        <p className="m-0 whitespace-pre-wrap break-words text-sm">{source.text}</p>
                        <span className={hint}>{where(source)}{result.cited?.includes(source.id) ? ' · cited' : ''}</span>
                      </article>
                    )) : <p className="m-0 text-text-muted">No indexed source passed this threshold. No answer-model request was made.</p>}
                    <RequestLinks requests={result.requests} />
                  </div>
                ) : (
                  <div className="flex flex-col gap-2">
                    <div><Badge tone="neutral">Ready to inspect</Badge></div>
                    <h3 className="m-0 text-base font-semibold">Can the answer be traced to the source?</h3>
                    <p className="m-0 text-text-muted">Ask the same business question across models using the same source material. Compare each answer with the facts you expect.</p>
                    <p className={`m-0 ${hint}`}>Check missing facts, unsupported claims, exceptions and cited pages or lines. A citation alone does not prove the answer is correct.</p>
                  </div>
                )}
              </Card></div>
            </div>
          </div>
          <Maintenance record={record} embedders={data.embedders} busy={busy} act={act} />
        </>
      )}
    </div>
  );
}

/** The sources table, their indexing controls and the upload form. */
function Documents({ record, limits, busy, act, failed }: {
  record: CollectionRecord; limits: Record<string, number>; busy: boolean; failed: boolean;
  act: (body: Record<string, unknown>, done?: () => void) => Promise<void>;
}) {
  const [file, setFile] = useState<{ name: string; data: string } | null>(null);
  const [upload, setUpload] = useState('Uploading does not start inference. PDF pages without text require a text copy or removal; no OCR is performed.');
  const [revision, setRevision] = useState(0);
  const mib = limits.document_max_mib ?? 0;
  const choose = async (chosen: File | undefined, current: number) => {
    setFile(null);
    if (!chosen) return;
    if (!chosen.size || chosen.size > mib * 1024 * 1024) { setUpload(`Choose a nonempty file of at most ${mib} MiB.`); return; }
    try {
      // Files are read as data: a name is never a path and a document's content is never run.
      const bytes = new Uint8Array(await chosen.arrayBuffer());
      let binary = '';
      for (let offset = 0; offset < bytes.length; offset += 16384) binary += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
      if (current !== revisionRef.value) return;
      setFile({ name: chosen.name, data: btoa(binary) });
      setUpload(`${chosen.name} is ready to upload. Select Index / retry afterward.`);
    } catch {
      setUpload('The file could not be read. Choose it again.');
    }
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!file) return;
    const form = event.currentTarget;
    setUpload('Uploading and checking the source…');
    void act({ do: 'upload', ...file }, () => { setFile(null); form.reset(); setUpload('Uploading does not start inference. PDF pages without text require a text copy or removal; no OCR is performed.'); });
  };
  return (
    <div id="collection-documents" data-collection-documents className="min-w-0"><Card title="Source documents">
      <div className="flex flex-col gap-3">
        <p className={`m-0 ${hint}`} role="status" aria-live="polite" data-index-status>
          {failed ? 'Status temporarily unavailable; retrying automatically. Refresh status is also available.' : describe(record.documents)}
        </p>
        <Table label="Collection documents" head={['Source', 'Status', 'Chunks', <span key="a" className="block text-right">Actions</span>]} empty="Upload a source, then select Index / retry.">
          {record.documents.map((doc) => (
            <Tr key={doc.id} data-document-id={doc.id} data-document-state={doc.state}>
              <Th className="break-all font-normal"><a href={`/collections/${record.id}/documents/${doc.id}/download`} download={doc.name}>{doc.name}</a>
                <small className="block text-text-muted">{doc.mime === 'application/pdf' ? 'Selectable PDF' : 'UTF-8 text'}</small></Th>
              <Td data-document-status><Badge tone={documentTone(doc.state)}>{capital(doc.state)}</Badge><small className="block text-text-muted">{doc.status}</small>
                {doc.diagnostics?.request && <RequestLinks requests={[doc.diagnostics.request]} />}</Td>
              <Td data-document-chunks>{doc.chunks}</Td>
              <Td><div className="flex flex-wrap justify-end gap-1">
                {doc.state === 'indexing'
                  ? <TwoClickButton label="Cancel" confirm="Confirm cancel" onConfirm={() => void act({ do: 'cancel', document: doc.id })} disabled={busy} />
                  : <Button variant="secondary" data-document-index disabled={busy} onClick={() => void act({ do: 'index', document: doc.id })}>{doc.state === 'ready' ? 'Reindex' : 'Index / retry'}</Button>}
                <TwoClickButton label="Delete" confirm="Confirm delete" ariaLabel={`Delete ${doc.name}`} variant="danger" disabled={busy} onConfirm={() => void act({ do: 'delete_document', document: doc.id })} />
              </div></Td>
            </Tr>
          ))}
        </Table>
        <form className="flex flex-col gap-2 border-t border-border pt-3" onSubmit={submit} data-collection-upload>
          <Labelled id="collection-file" label="Add a source">
            <div className="flex flex-wrap gap-2">
              <input id="collection-file" type="file" accept=".txt,.md,.csv,.json,.pdf" required className="min-w-0 flex-1 text-sm"
                onChange={(event) => { revisionRef.value += 1; setRevision(revisionRef.value); void choose(event.target.files?.[0], revisionRef.value); }} />
              <Button type="submit" variant="secondary" disabled={!file || busy}>{busy && file ? 'Uploading…' : 'Upload source'}</Button>
            </div>
          </Labelled>
          <p className={`m-0 ${hint}`}>UTF-8 text ≤ {limits.chat_max_text_kib} KiB · selectable PDF ≤ {mib} MiB / {limits.document_max_pages} pages · {limits.documents_per_collection} documents / {limits.chunks_per_collection} chunks per collection.</p>
          <p className={`m-0 ${hint}`} role="status" aria-live="polite" data-upload-status data-revision={revision}>{upload}</p>
        </form>
      </div>
    </Card></div>
  );
}
// The latest file chosen: a slower read of an earlier choice never replaces it.
const revisionRef = { value: 0 };

/** Rebuilding the embedding space, deleting the collection and its pinned identity. */
function Maintenance({ record, embedders, busy, act }: {
  record: CollectionRecord; embedders: string[]; busy: boolean; act: (body: Record<string, unknown>, done?: () => void) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [model, setModel] = useState('');
  return (
    <>
      <DisclosureCard id="collection-rebuild" title="Rebuild embedding space" open={open} onToggle={setOpen} className="border-danger">
        <div className="flex flex-col gap-3">
          <p className="m-0">Keep the uploaded originals, cancel indexing and clear every vector. Choose the replacement embedder, then explicitly index each source again. This also accepts a changed fingerprint or server build.</p>
          <Labelled id="rebuild-model" label="Local embedder">
            <NativeSelect id="rebuild-model" value={model} onChange={(event) => setModel(event.target.value)} choices={[{ value: '', label: 'Choose an embedder' }, ...embedders.map((one) => ({ value: one, label: one }))]} />
          </Labelled>
          <div><TwoClickButton label="Reset embedding space" confirm="Confirm reset: clears every vector" variant="danger" disabled={!model || busy}
            onConfirm={() => void act({ do: 'rebuild', model, confirmed: 'yes' })} /></div>
        </div>
      </DisclosureCard>
      <div><TwoClickButton label="Delete collection and sources" confirm="Confirm delete: sources cannot be recovered here" variant="danger" disabled={busy}
        onConfirm={() => void act({ do: 'delete_collection' }, () => window.location.assign('/collections'))} /></div>
      <p className={`m-0 ${hint}`}>Deleting a source removes its active original, text and vectors. Earlier answers, ordinary request logs and recovery backups follow their existing retention rules.</p>
      <details className="text-sm">
        <summary className="cursor-pointer">Embedding space</summary>
        <dl className="mt-2 grid grid-cols-[minmax(0,1fr)] gap-x-4 gap-y-1 sm:grid-cols-[10rem_minmax(0,1fr)]">
          <dt className="text-text-muted">Model identity</dt><dd className="m-0 break-all">{record.model_id}</dd>
          <dt className="text-text-muted">Fingerprint</dt><dd className="m-0 break-all">{record.fingerprint}</dd>
          <dt className="text-text-muted">Server build</dt><dd className="m-0 break-all">{record.build}</dd>
        </dl>
      </details>
    </>
  );
}

/** One retained excerpt of a collection, as an answer cited it. */
export function CollectionSource() {
  const parts = location.pathname.split('/');
  const collection = decodeURIComponent(parts[2] ?? ''), chunk = decodeURIComponent(parts[4] ?? '');
  const found = useQuery({
    queryKey: ['collection-source', collection, chunk],
    queryFn: () => apiFetch<SourcePayload>(`/api/v1/collections/${encodeURIComponent(collection)}/sources/${encodeURIComponent(chunk)}`),
  });
  const data = found.data;
  let body: ReactNode = <Skeleton lines={6} />;
  if (found.isError) body = <Alert tone="danger" title={failure(found.error, 'The excerpt could not be loaded. Try again.')} />;
  else if (data) {
    const { source } = data;
    body = (
      <>
        <p className="m-0">{where(source)} · chunk {source.ordinal + 1} · {data.collection.level}</p>
        <Card title="Excerpt"><div className="whitespace-pre-wrap break-words">{source.text}</div></Card>
        <div><ButtonLink href={`/collections/${data.collection.id}/documents/${source.document}/download`} download={source.name}>Download original</ButtonLink></div>
        <details className="text-sm"><summary className="cursor-pointer">Source identity</summary>
          <p className="m-0 mt-2 break-all">SHA-256: {source.digest}<br />Indexed generation: {source.generation}<br />Chunk: {source.id}</p></details>
      </>
    );
  }
  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-4">
      {data && <p className="m-0"><a href={`/collections/${data.collection.id}`}>{data.collection.title}</a></p>}
      <PageHeader title={data?.source.name ?? 'Source excerpt'} description="Read the source excerpt retained for this collection." />
      {body}
    </div>
  );
}
