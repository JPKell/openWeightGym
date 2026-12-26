import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Badge, Button, Card, Input, PageHeader, Skeleton, StatTile } from '@jpkell/ui';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { DisclosureCard } from '../components/DisclosureCard';
import { Labelled } from '../components/Labelled';
import { NativeSelect } from '../components/NativeSelect';
import { Table, Td, Tr } from '../components/Table';
import { TwoClickButton } from '../components/TwoClickButton';
import { keepInAddress, useAddress } from '../hooks/address';

type Tone = 'neutral' | 'highlight' | 'success' | 'warning' | 'danger' | 'info';
/** One run in the navigator (`GET /api/v1/workflows`, `evaluation_views.workflow_summary`). */
export interface RunRow {
  id: string; title: string; question: string; collection: string; collection_title: string; group: string; state: string;
  state_label: string; tone: string; next_action: string; search: string;
}
/** One prompt version, built in or saved. */
export interface Prompt { id: string; name: string; kind: 'research' | 'draft'; version: number; body: string; digest: string }
/** `GET /api/v1/workflows`. */
export interface WorkflowsPayload {
  workflows: RunRow[]; counts: { count: number; review: number; attention: number; completed: number }; prompts: Prompt[];
  collections: { id: string; title: string; level: string }[]; models: string[]; unavailable: string;
}
interface StepModel { id: string; model_id: string; fingerprint: string; build: string }
interface Attempt { step: string; ordinal: number; state: string; error?: string; usage: { prompt_tokens?: number | null; output_tokens?: number | null; cost?: number | null }; receipts: { request: string }[] }
/** One run as its page shows it (`GET /api/v1/workflows/{workflow}`). */
export interface Run extends RunRow {
  step: number; active: boolean; error?: string; level: string; revision: number | string; minimum: number; research_accepted: boolean;
  research?: { answer?: string; source_ids?: string[] } | null; draft?: { answer?: string; source_ids?: string[] } | null;
  sources: { id: string; name: string; page?: number | null; line?: number | null }[];
  config: {
    temperature: number; models: Record<'research' | 'draft', StepModel>; prompts: Record<'research' | 'draft', Prompt>;
    outputs: Record<'research' | 'draft', number>; systems: Record<'research' | 'draft', { digest: string; content: string }>;
  };
  attempts: Attempt[];
}

const STEPS = ['research', 'draft'] as const;
const STAGES = [{ value: '', label: 'All stages' }, { value: 'ready', label: 'Ready' }, { value: 'running', label: 'Running' },
  { value: 'review', label: 'Awaiting review' }, { value: 'attention', label: 'Needs attention' }, { value: 'completed', label: 'Completed' }];
const STARTABLE = ['ready_research', 'paused_research', 'failed_research', 'ready_draft', 'paused_draft', 'failed_draft'];
const TONES: Record<string, Tone> = { success: 'success', orange: 'warning', azure: 'info' };
const failure = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);
const hint = 'text-sm text-text-muted';
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const idIn = (path: string) => decodeURIComponent(path.match(/^\/workflows\/([^/]+)/)?.[1] ?? '');
/** Whether a run matches the navigator's search (title, question, collection, models) and stage. */
export const matches = (row: RunRow, query: string, stage: string) => (!stage || row.group === stage) && row.search.includes(query.trim().toLowerCase());
const blank = { title: '', collection: '', question: '', research_model: '', draft_model: '', research_prompt: '', draft_prompt: '', minimum: '.65' };

/** Workflows: research from a private collection, review it, then draft; each run keeps its prompts and models. */
export function Workflows() {
  const queryClient = useQueryClient();
  const address = new URLSearchParams(useAddress());
  const query = address.get('q') ?? '', stage = address.get('state') ?? '';
  const [path, setPath] = useState(idIn(location.pathname));
  const found = useQuery({ queryKey: ['workflows'], queryFn: () => apiFetch<WorkflowsPayload>('/api/v1/workflows') });
  const data = found.data;
  const rows = data?.workflows.filter((row) => matches(row, query, stage)) ?? [];
  const [creating, setCreating] = useState<boolean | null>(null);
  const [library, setLibrary] = useState(address.has('prompts'));
  // Unsent plans and prompts stay in page memory while you move between runs.
  const [plan, setPlan] = useState({ ...blank, collection: address.get('collection') ?? '' });
  const [prompt, setPrompt] = useState({ name: '', kind: 'research', body: '' });
  const [said, setSaid] = useState<{ text: string; failed: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const open = creating ?? (address.has('new') || (!!data && !data.workflows.length));
  // Without a run in the address, the first one the filters show opens beside the navigator.
  const shown = path || (!open ? rows[0]?.id ?? '' : '');
  const run = useQuery({
    queryKey: ['workflow', shown], enabled: !!shown, placeholderData: keepPreviousData,
    queryFn: () => apiFetch<{ workflow: Run }>(`/api/v1/workflows/${encodeURIComponent(shown)}`),
    // A step in progress is checked every three seconds, so its output appears when it is ready.
    refetchInterval: (state) => (state.state.data?.workflow.active && !document.hidden ? 3000 : false),
  });
  const workflow = shown ? run.data?.workflow : undefined;

  useEffect(() => {
    const moved = () => setPath(idIn(location.pathname));
    addEventListener('popstate', moved);
    return () => removeEventListener('popstate', moved);
  }, []);
  useEffect(() => {
    const prompts = data?.prompts;
    if (!prompts) return;
    setPlan((now) => ({
      ...now,
      research_prompt: now.research_prompt || (prompts.find((one) => one.kind === 'research')?.id ?? ''),
      draft_prompt: now.draft_prompt || (prompts.find((one) => one.kind === 'draft')?.id ?? ''),
    }));
  }, [data?.prompts]);
  const choose = (id: string, keep = false) => {
    if (!keep) setSaid(null);
    const next = `/workflows/${encodeURIComponent(id)}${location.search}`;
    if (location.pathname + location.search !== next) history.pushState(null, '', next);
    setPath(id);
  };
  const send = async (target: string, body: Record<string, unknown>, done?: (answer: { said: string; id?: string }) => void) => {
    setBusy(true);
    try {
      const answer = await apiFetch<{ said: string; id?: string }>(target, { method: 'POST', json: body });
      setSaid({ text: answer.said, failed: false });
      done?.(answer);
      await queryClient.invalidateQueries({ queryKey: ['workflows'] });
      await queryClient.invalidateQueries({ queryKey: ['workflow'] });
    } catch (error) {
      setSaid({ text: failure(error, 'The workflow service did not answer. Try again.'), failed: true });
    } finally {
      setBusy(false);
    }
  };
  const create = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void send('/api/v1/workflows', { do: 'create', ...plan }, (answer) => { setPlan({ ...blank }); setCreating(false); if (answer.id) choose(answer.id, true); });
  };
  const savePrompt = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void send('/api/v1/workflows', { do: 'prompt', ...prompt }, () => setPrompt({ name: '', kind: 'research', body: '' }));
  };
  const act = (body: Record<string, unknown>, done?: () => void) => workflow && send(`/api/v1/workflows/${encodeURIComponent(workflow.id)}`, body, done);

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-4">
      <PageHeader title={path && workflow ? workflow.title : 'Workflows'} actions={<>
        <Button variant="secondary" onClick={() => { void found.refetch(); void run.refetch(); }}>Refresh status</Button>
        <Button variant="secondary" onClick={() => { setLibrary(true); setTimeout(() => document.getElementById('prompt-library')?.scrollIntoView({ block: 'nearest' })); }}>Prompt library</Button>
        <Button variant="primary" onClick={() => { setCreating(true); setTimeout(() => document.getElementById('workflow-title')?.focus()); }}>+ New workflow</Button>
      </>} />
      <div data-said data-failed={said?.failed ? 'true' : 'false'} role="status" aria-live="polite">
        {said && <Alert tone={said.failed ? 'danger' : 'success'} title={said.text} action={<Button variant="ghost" onClick={() => setSaid(null)}>Dismiss</Button>} />}
      </div>
      {found.isError && <Alert tone="danger" title={failure(found.error, 'Your workflows could not be loaded. Try again.')} />}
      {found.isPending && <Skeleton lines={8} />}
      {data?.unavailable && <Alert tone="warning" title={data.unavailable} />}
      {data && (
        <>
          {!path && <p className="m-0 text-text-muted">Research from your private collections, review and accept the research, then create a draft. Each run keeps its chosen prompt versions and models.</p>}
          <div role="group" aria-label="Workflow progress" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatTile label="Saved runs" value={data.counts.count} />
            <StatTile label="Awaiting review" value={data.counts.review} />
            <StatTile label="Need attention" value={data.counts.attention} />
            <StatTile label="Completed" value={data.counts.completed} />
          </div>
          <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
            <aside aria-label="Saved workflow runs" className="flex min-w-0 flex-col gap-3">
              <form role="search" className="flex flex-col gap-2" onSubmit={(event) => event.preventDefault()}>
                <Input id="workflow-search" type="search" aria-label="Search workflows" placeholder="Find a run, collection or model" value={query} onChange={(event) => keepInAddress({ q: event.target.value || null })} />
                <NativeSelect id="workflow-state" aria-label="Workflow stage" value={stage} choices={STAGES} onChange={(event) => keepInAddress({ state: event.target.value || null })} />
              </form>
              <p className={`m-0 ${hint}`} data-evaluation-count>{rows.length} of {data.workflows.length} runs</p>
              <nav aria-label="Choose a workflow" className="flex flex-col gap-2">
                {rows.map((row) => (
                  <a key={row.id} href={`/workflows/${row.id}${location.search}`} data-evaluation-row data-state={row.group} aria-current={row.id === shown ? 'page' : undefined}
                    onClick={(event) => { if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); choose(row.id); }}
                    className="flex flex-col gap-1 rounded-md border border-border bg-surface p-3 text-text no-underline hover:border-highlight aria-[current=page]:border-highlight aria-[current=page]:bg-highlight-soft">
                    <strong className="break-words">{row.title}</strong><span className={hint}>{row.collection_title}</span>
                    <span><Badge tone={TONES[row.tone] ?? 'neutral'}>{row.state_label}</Badge></span><span className={hint}>{row.next_action}</span>
                  </a>
                ))}
              </nav>
              {!rows.length && (
                <div data-evaluation-empty><Card title={data.workflows.length ? 'No matching runs' : 'No saved workflows yet'}>
                  <p className={`m-0 ${hint}`}>{data.workflows.length ? 'Clear the search or change the stage filter.' : 'Create a run using a collection and a business question.'}</p>
                </Card></div>
              )}
            </aside>
            <section aria-label="Selected workflow" className="flex min-w-0 flex-col gap-4">
              <DisclosureCard id="new-workflow" title="New research-to-draft run" open={open} onToggle={setCreating}>
                <form className="flex flex-col gap-3" onSubmit={create}>
                  <div className="grid grid-cols-[minmax(0,1fr)] gap-3 md:grid-cols-2">
                    <Labelled id="workflow-title" label="Name"><Input id="workflow-title" maxLength={120} required value={plan.title} onChange={(event) => setPlan({ ...plan, title: event.target.value })} /></Labelled>
                    <Labelled id="workflow-collection" label="Collection">
                      <NativeSelect id="workflow-collection" required value={plan.collection} onChange={(event) => setPlan({ ...plan, collection: event.target.value })}
                        choices={[{ value: '', label: 'Choose a collection' }, ...data.collections.map((item) => ({ value: item.id, label: `${item.title} · ${item.level}` }))]} />
                    </Labelled>
                  </div>
                  <Labelled id="workflow-question" label="Research question">
                    <textarea id="workflow-question" rows={2} maxLength={500} required value={plan.question} onChange={(event) => setPlan({ ...plan, question: event.target.value })}
                      className="w-full rounded-md border border-border bg-surface px-3 py-2 text-text" />
                  </Labelled>
                  <div className="grid grid-cols-[minmax(0,1fr)] gap-3 md:grid-cols-2">
                    {STEPS.map((step) => (
                      <Labelled key={step} id={`${step}-model`} label={`${capital(step)} model`}>
                        <NativeSelect id={`${step}-model`} required value={plan[`${step}_model`]} onChange={(event) => setPlan({ ...plan, [`${step}_model`]: event.target.value })}
                          choices={[{ value: '', label: 'Choose a local text model' }, ...data.models.map((model) => ({ value: model, label: model }))]} />
                      </Labelled>
                    ))}
                    {STEPS.map((step) => (
                      <Labelled key={step} id={`${step}-prompt`} label={`${capital(step)} prompt version`}>
                        <NativeSelect id={`${step}-prompt`} value={plan[`${step}_prompt`]} onChange={(event) => setPlan({ ...plan, [`${step}_prompt`]: event.target.value })}
                          choices={data.prompts.filter((one) => one.kind === step).map((one) => ({ value: one.id, label: `${one.name} · v${one.version}` }))} />
                      </Labelled>
                    ))}
                  </div>
                  <Labelled id="workflow-minimum" label="Minimum cosine similarity" className="max-w-48">
                    <Input id="workflow-minimum" type="number" min={0} max={1} step=".01" required value={plan.minimum} onChange={(event) => setPlan({ ...plan, minimum: event.target.value })} />
                  </Labelled>
                  <p className={`m-0 ${hint}`}>Create the plan, review its configuration, then select Start research. Evidence is limited to the collection's three best matching excerpts. Every generation uses your ordinary openWeightGym permissions and usage limits.</p>
                  <div><Button type="submit" variant="primary" disabled={busy}>Create workflow</Button></div>
                </form>
              </DisclosureCard>
              {workflow ? <RunView workflow={workflow} busy={busy} act={act} afterDelete={() => { history.pushState(null, '', `/workflows${location.search}`); setPath(''); }} />
                : shown && run.isError ? <Alert tone="danger" title={failure(run.error, 'The run could not be loaded. Try again.')} />
                  : shown ? <Skeleton lines={8} />
                    : data.workflows.length ? <Card title="Choose a run"><p className="m-0 text-text-muted">Select a workflow to inspect its research, sources, draft and attempts.</p></Card> : null}
            </section>
          </div>
          <DisclosureCard id="prompt-library" title="Prompt library" open={library} onToggle={setLibrary}>
            <div className="flex flex-col gap-3">
              <p className="m-0">Saving the same name and kind creates the next immutable version. Existing runs keep the version they selected.</p>
              <div>{data.prompts.map((one) => (
                <details key={one.id} className="border-b border-border py-2">
                  <summary className="cursor-pointer">{one.name} · {one.kind} · v{one.version}</summary>
                  <div className="my-2 whitespace-pre-wrap break-words text-sm">{one.body}</div>
                  <div className={`break-all ${hint}`}>SHA-256: {one.digest}</div>
                </details>
              ))}</div>
              <form className="flex flex-col gap-2" onSubmit={savePrompt}>
                <div className="grid grid-cols-[minmax(0,1fr)] gap-2 md:grid-cols-[2fr_1fr]">
                  <Labelled id="prompt-name" label="Prompt name"><Input id="prompt-name" maxLength={80} required value={prompt.name} onChange={(event) => setPrompt({ ...prompt, name: event.target.value })} /></Labelled>
                  <Labelled id="prompt-kind" label="Kind">
                    <NativeSelect id="prompt-kind" value={prompt.kind} onChange={(event) => setPrompt({ ...prompt, kind: event.target.value })} choices={[{ value: 'research', label: 'Research' }, { value: 'draft', label: 'Draft' }]} />
                  </Labelled>
                </div>
                <Labelled id="prompt-body" label="Writing instructions">
                  <textarea id="prompt-body" rows={4} maxLength={4000} required value={prompt.body} onChange={(event) => setPrompt({ ...prompt, body: event.target.value })}
                    className="w-full rounded-md border border-border bg-surface px-3 py-2 text-text" />
                </Labelled>
                <p className={`m-0 ${hint}`}>Instructions are plain text added to the source-and-citation rules. Use a collection to supply evidence. Up to 200 private prompt versions.</p>
                <div><Button type="submit" variant="secondary" disabled={busy}>Save new prompt version</Button></div>
              </form>
            </div>
          </DisclosureCard>
        </>
      )}
    </div>
  );
}

const usage = (value: number | null | undefined, cost = false) => (value === null || value === undefined ? 'Unavailable' : cost ? value.toFixed(6) : String(value));

/** One run: its progress and controls, its outputs with sources, its attempts and its frozen configuration. */
function RunView({ workflow, busy, act, afterDelete }: {
  workflow: Run; busy: boolean; act: (body: Record<string, unknown>, done?: () => void) => unknown; afterDelete: () => void;
}) {
  const [attemptsOpen, setAttemptsOpen] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  return (
    <>
      <div id="workflow-workspace"><Card title="Run workspace">
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-start justify-between gap-2"><h2 className="m-0 break-words text-xl font-semibold">{workflow.title}</h2><Badge tone={TONES[workflow.tone] ?? 'neutral'}>{workflow.state_label}</Badge></div>
          <p className="m-0 text-text-muted">{workflow.question}</p>
          <ol id="workflow-steps" aria-label="Research-to-draft progress" className="m-0 grid list-none grid-cols-2 gap-2 p-0 text-sm md:grid-cols-4">
            {['Research', 'Review research', 'Draft', 'Review draft'].map((label, index) => (
              <li key={label} aria-current={index === workflow.step ? 'step' : undefined} data-complete={index < workflow.step ? '' : undefined}
                className={`flex items-center gap-2 rounded-md p-2 ${index === workflow.step ? 'bg-highlight-soft font-semibold' : 'bg-surface-sunken'}`}>
                <span aria-hidden="true" className="flex size-6 shrink-0 items-center justify-center rounded-full border border-border">{index < workflow.step ? '✓' : index + 1}</span>{label}
              </li>
            ))}
          </ol>
          <p className={`m-0 flex flex-wrap gap-x-4 gap-y-1 ${hint}`}>
            <span>Collection <a href={`/collections/${workflow.collection}`}>{workflow.collection_title}</a></span>
            {STEPS.map((step) => <span key={step}>{capital(step)} model <strong>{workflow.config.models[step].id}</strong> · prompt <strong>{workflow.config.prompts[step].name} · v{workflow.config.prompts[step].version}</strong></span>)}
            <span>Collection revision <strong>{workflow.revision}</strong></span><span>Sensitivity <strong>{workflow.level}</strong></span>
          </p>
          {workflow.error && <Alert tone="warning" title={workflow.error} />}
          <div className="flex flex-wrap gap-2">
            {workflow.active ? <TwoClickButton label="Cancel current step" confirm="Confirm cancel" disabled={busy} onConfirm={() => void act({ do: 'cancel' })} />
              : STARTABLE.includes(workflow.state) && <Button variant="primary" disabled={busy} onClick={() => void act({ do: 'start' })}>{workflow.next_action}</Button>}
          </div>
          {STEPS.map((step) => {
            const output = workflow[step];
            // A step with no output yet is kept as an empty object.
            if (!output?.answer) return null;
            const accepted = step === 'research' ? workflow.research_accepted : workflow.state === 'completed';
            const reviewing = workflow.state === `review_${step}`;
            return (
              <section key={step} id={`${step}-output`} className="flex flex-col gap-2 border-t border-border pt-3">
                <div className="flex flex-wrap items-center gap-2"><h3 className="m-0 text-base font-semibold">{capital(step)}</h3>
                  {accepted ? <Badge tone="success">Accepted</Badge> : reviewing && <Badge tone="warning">Awaiting review</Badge>}</div>
                <p className="m-0 whitespace-pre-wrap break-words">{output.answer}</p>
                <p className="m-0 text-sm">Sources: {workflow.sources.filter((reference) => (output.source_ids ?? []).includes(reference.id)).map((reference, index) => (
                  <span key={reference.id}>{index ? ', ' : ''}<a href={`/collections/${workflow.collection}/sources/${reference.id}`}>{reference.name}{reference.page ? ` · page ${reference.page}` : ` · line ${reference.line}`}</a></span>
                ))}</p>
                {reviewing && !workflow.active && (
                  <>
                    <p className={`m-0 ${hint}`}>Check the answer against its sources before accepting. Acceptance is your review decision.</p>
                    <div><Button variant="primary" disabled={busy} onClick={() => void act({ do: 'accept', step })}>Accept {step}</Button></div>
                  </>
                )}
              </section>
            );
          })}
          {!workflow.research?.answer && <p className="m-0 text-text-muted">{workflow.state === 'no_evidence' ? 'No matching evidence was found. Inspect your collection before creating a new run.'
            : workflow.active ? 'Research is in progress. Its output appears here when it is ready.' : 'This plan keeps its chosen source revision, models and prompts. Start research when you are ready to retrieve evidence.'}</p>}
        </div>
      </Card></div>
      <DisclosureCard id="workflow-attempts" title="Attempts and usage" open={attemptsOpen} onToggle={setAttemptsOpen}>
        <div className="flex flex-col gap-2">
          <p className={`m-0 ${hint}`}>Every retry has its own record. Missing usage and unpriced costs remain unavailable. Request links use the existing diagnostics permissions.</p>
          <Table label="Workflow attempts" head={['Step', 'Attempt', 'Result', 'Input tokens', 'Output tokens', 'Recorded cost', 'Requests']} empty="No step has started.">
            {workflow.attempts.map((item) => (
              <Tr key={`${item.step}-${item.ordinal}`}>
                <Td>{item.step}</Td><Td>{item.ordinal}</Td>
                <Td>{item.state.replace(/_/g, ' ')}{item.error && <small className="block text-text-muted">{item.error}</small>}</Td>
                <Td>{usage(item.usage.prompt_tokens)}</Td><Td>{usage(item.usage.output_tokens)}</Td><Td>{usage(item.usage.cost, true)}</Td>
                <Td>{item.receipts.length ? item.receipts.map((receipt, index) => <span key={receipt.request}>{index ? ', ' : ''}<a href={`/requests/${receipt.request}`}>{receipt.request}</a></span>) : 'Unavailable'}</Td>
              </Tr>
            ))}
          </Table>
        </div>
      </DisclosureCard>
      <DisclosureCard id="workflow-configuration" title="Frozen configuration and prompt versions" open={configOpen} onToggle={setConfigOpen}>
        <div className="flex flex-col gap-3">
          <p className="m-0">Question, collection revision, source references, prompt text and model identities are fixed for this run. A renamed model can still be used; changed fingerprints/builds or deleted sources require a new run. Accepted output stays available.</p>
          <p className="m-0"><a href={`/collections/${workflow.collection}`}>Source collection</a> · revision {workflow.revision} · minimum similarity {workflow.minimum} · temperature {workflow.config.temperature}</p>
          {STEPS.map((step) => {
            const model = workflow.config.models[step], prompt = workflow.config.prompts[step];
            return (
              <section key={step} className="flex flex-col gap-2">
                <h3 className="m-0 text-base font-semibold">{capital(step)}</h3>
                <dl className="m-0 grid grid-cols-[minmax(0,1fr)] gap-x-4 gap-y-1 text-sm sm:grid-cols-[10rem_minmax(0,1fr)]">
                  <dt className="text-text-muted">Model at setup</dt><dd className="m-0 break-all">{model.id} · {model.model_id}</dd>
                  <dt className="text-text-muted">Fingerprint / build</dt><dd className="m-0 break-all">{model.fingerprint} / {model.build}</dd>
                  <dt className="text-text-muted">Output limit</dt><dd className="m-0">{workflow.config.outputs[step]} tokens</dd>
                  <dt className="text-text-muted">Prompt version</dt><dd className="m-0 break-all">{prompt.name} · v{prompt.version} · {prompt.digest}</dd>
                </dl>
                <div className="whitespace-pre-wrap break-words text-sm">{prompt.body}</div>
                <details className="text-sm"><summary className="cursor-pointer">Effective system prompt</summary>
                  <p className={`m-0 mt-1 break-all ${hint}`}>SHA-256: {workflow.config.systems[step].digest}</p>
                  <div className="whitespace-pre-wrap break-words">{workflow.config.systems[step].content}</div></details>
              </section>
            );
          })}
        </div>
      </DisclosureCard>
      <div><TwoClickButton label="Delete workflow and saved outputs" confirm="Confirm delete: outputs cannot be recovered here" variant="danger" disabled={busy}
        onConfirm={() => void act({ do: 'delete' }, afterDelete)} /></div>
      <p className={`m-0 ${hint}`}>Accepted research remains available through draft failures and retries. Runs and outputs remain owner-private until deletion. Request logs and recovery backups keep their existing retention rules.</p>
    </>
  );
}
