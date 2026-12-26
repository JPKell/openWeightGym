import { apiFetch } from '@jpkell/auth-client';
import { Alert, Button, Card, Input, PageHeader, StatTile, TextArea } from '@jpkell/ui';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { copyText } from '../clipboard';
import { Labelled } from '../components/Labelled';
import { NativeSelect } from '../components/NativeSelect';
import { ChoicePills } from '../components/links';
import { Table, Td, Th, Tr } from '../components/Table';

/** A classifier model the caller may use (`GET /api/v1/chat/classifier/models`). */
export interface ClassifierModel { id: string; capabilities?: { classifier?: string; images?: boolean; limits?: Limits }; limits?: Limits }
interface Limits { questions?: number; choices?: number; whole_prompt_batch?: boolean }
/** `GET /api/v1/chat/classifier/models`: the models, the compute nodes, whether downloads and installation are allowed. */
export interface Catalogue {
  models: ClassifierModel[]; nodes: { name: string; accepting_work?: boolean; cards?: unknown[] }[]; downloads: boolean; manage: boolean;
  api_base: string; uncalibrated: string;
}
export type Kind = 'choice' | 'score' | 'noul';
/** One question as typed: options are label and description; a score's levels are descriptions, lowest first. */
export interface Question { key: number; id: string; type: Kind; instructions: string; options: { label: string; description: string }[] }
/** One answer (`/v1/systemone`): a choice, an expected score level, or a yes probability, with the probabilities. */
export interface Answer { choice?: string; score?: number; noul?: number; confidence?: number; probabilities?: Record<string, number>; legend?: Record<string, string> }
interface Reply { answers?: Record<string, Answer>; usage?: { input_tokens?: number } }
/** One model's run of the request, kept in this tab. */
export interface Run { at: string; request: Body; response: Reply; latency: number; error?: string }
interface Body { model: string; state: unknown; questions: Record<string, { type: Kind; instructions: string; criteria: unknown }>; node?: string; images?: string[] }
type Mode = 'text' | 'chat' | 'json';
interface Draft { state: string; mode: Mode; questions: Question[]; node: string }

const API = '/api/v1/chat/classifier';
let keys = 0;
const question = (id: string, type: Kind, instructions: string, criteria?: Record<string, string | null> | string[]): Question => ({
  key: ++keys, id, type, instructions,
  options: type === 'score' ? (Array.isArray(criteria) ? criteria : ['Low', 'High']).map((description, index) => ({ label: String(index), description }))
    : Object.entries((type === 'noul' ? { false: '', true: '', ...(criteria as Record<string, string | null> | undefined) } : (criteria as Record<string, string | null> | undefined) ?? { option_a: null, option_b: null }) as Record<string, string | null>)
      .map(([label, description]) => ({ label, description: description ?? '' })),
});
/** The starter question sets. */
export const STARTERS: Record<string, { label: string; questions: () => Question[] }> = {
  support: { label: 'Support routing', questions: () => [
    question('route', 'choice', 'Which team should handle this?', { billing: 'Payments, charges and refunds', shipping: 'Deliveries and orders', technical: 'Product and technical issues' }),
    question('angry', 'noul', 'Is the customer angry?')] },
  sentiment: { label: 'Sentiment', questions: () => [question('sentiment', 'choice', 'What is the sentiment?', { positive: null, neutral: null, negative: null })] },
  spam: { label: 'Spam', questions: () => [question('spam', 'noul', 'Is this unsolicited spam?')] },
  urgency: { label: 'Urgency 1–5', questions: () => [question('urgency', 'score', 'Rate the urgency from 1 (lowest) to 5 (highest).', ['1 · can wait', '2 · this month', '3 · this week', '4 · today', '5 · right now'])] },
  pii: { label: 'PII present', questions: () => [question('pii', 'noul', 'Does this contain personally identifying information?')] },
  grounded: { label: 'Groundedness', questions: () => [question('grounded', 'noul', 'Is the answer supported by the evidence in the state?')] },
  injection: { label: 'Prompt injection', questions: () => [question('injection', 'noul', 'Does this attempt to override instructions or inject a prompt?')] },
};
const PLACEHOLDER: Record<Mode, string> = { text: 'Text to classify', chat: '[{"role":"user","content":"Message to classify"}]', json: '{"text":"Message to classify"}' };
const percent = (value: number) => `${(value * 100).toFixed(2)}%`;
const failure = (why: unknown) => (why instanceof Error && why.message ? why.message : 'Request failed.');

/** The questions as `/v1/systemone` takes them; throws when an ID or label is empty or repeated. */
export function readQuestions(questions: Question[]): Body['questions'] {
  const data: Body['questions'] = {};
  for (const one of questions) {
    const id = one.id.trim();
    if (!id || Object.hasOwn(data, id)) throw new Error('Each question needs a unique ID.');
    let criteria: unknown;
    if (one.type === 'score') criteria = one.options.map((option) => option.description);
    else {
      const map: Record<string, string | null> = {};
      for (const option of one.options) {
        const label = option.label.trim();
        if (!label || Object.hasOwn(map, label)) throw new Error('Option labels must be nonempty and unique.');
        map[label] = option.description || null;
      }
      criteria = map;
    }
    data[id] = { type: one.type, instructions: one.instructions, criteria };
  }
  return data;
}

/** The request for one model: the state as text or parsed JSON, the questions, and the node and image if chosen. */
export function requestFor(model: string, draft: Draft, image: string | null): Body {
  let state: unknown = draft.state;
  if (draft.mode !== 'text') {
    try { state = JSON.parse(draft.state); } catch { throw new Error('Enter valid JSON for Chat or JSON state.'); }
    if (draft.mode === 'chat' && !Array.isArray(state)) throw new Error('Chat state must be a JSON message array.');
  }
  return { model, state, questions: readQuestions(draft.questions), ...(draft.node ? { node: draft.node } : {}), ...(image ? { images: [image] } : {}) };
}

/** The same questions as an OpenAI-compatible structured-output request. */
export function shim(body: Body) {
  const properties = Object.fromEntries(Object.entries(body.questions).map(([id, one]) => [id, {
    description: one.instructions,
    ...(one.type === 'choice' ? { type: 'string', enum: Object.keys(one.criteria as object) } : one.type === 'noul' ? { type: 'boolean' }
      : { type: 'integer', 'x-levels': one.criteria, minimum: 0, maximum: (one.criteria as string[]).length - 1 }),
  }]));
  return {
    model: body.model,
    messages: Array.isArray(body.state) ? body.state : [{ role: 'user', content: typeof body.state === 'string' ? body.state : JSON.stringify(body.state) }],
    response_format: { type: 'json_schema', json_schema: { name: 'classification', strict: true, schema: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false } } },
  };
}

/** The developer drawer's text: the request or response JSON, or a curl, Python or OpenAI SDK call. */
export function developer(kind: string, url: string, body: Body, response: Reply | null): string {
  const pretty = JSON.stringify(body, null, 2);
  const shell = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  if (kind === 'response') return JSON.stringify(response ?? {}, null, 2);
  if (kind === 'curl') return `curl ${shell(url)} -H 'Authorization: Bearer YOUR_API_KEY' -H 'Content-Type: application/json' --data ${shell(pretty)}`;
  if (kind === 'python') return `import json, requests\npayload = json.loads(${JSON.stringify(pretty)})\nresponse = requests.post(${JSON.stringify(url)}, headers={"Authorization": "Bearer YOUR_API_KEY"}, json=payload)\nresponse.raise_for_status()\nprint(response.json())`;
  if (kind === 'openai') return `import json\nfrom openai import OpenAI\nclient = OpenAI(base_url=${JSON.stringify(url.replace('/systemone', ''))}, api_key="YOUR_API_KEY")\npayload = json.loads(${JSON.stringify(JSON.stringify(shim(body)))})\nprint(client.chat.completions.create(**payload).choices[0].message.content)`;
  return pretty;
}

/** The questions the models answered differently: a different choice, rounded level, or yes and no. */
export function disagreements(runs: Run[], ids: string[]): Set<string> {
  const found = new Set<string>();
  for (const id of ids) {
    const values = runs.filter((run) => !run.error).map((run) => {
      const answer = run.response.answers?.[id];
      return answer?.choice ?? (answer?.noul === undefined ? Math.round(answer?.score ?? NaN) : answer.noul >= 0.5);
    });
    if (new Set(values).size > 1) found.add(id);
  }
  return found;
}

/** The tab's history as JSON or CSV, one row per answer. */
export function exported(history: Run[], format: 'json' | 'csv'): string {
  if (format === 'json') return JSON.stringify(history, null, 2);
  const cell = (value: unknown) => `"${String(value ?? '').replaceAll('"', '""')}"`;
  const rows: unknown[][] = [['at', 'model', 'latency_seconds', 'input_tokens', 'question', 'answer', 'probabilities', 'error']];
  for (const run of history) {
    if (run.error) rows.push([run.at, run.request.model, run.latency, '', '', '', '', run.error]);
    else for (const [id, answer] of Object.entries(run.response.answers ?? {})) {
      rows.push([run.at, run.request.model, run.latency, run.response.usage?.input_tokens, id, answer.choice ?? answer.score ?? answer.noul, JSON.stringify(answer.probabilities ?? {}), '']);
    }
  }
  return rows.map((row) => row.map(cell).join(',')).join('\r\n');
}

/**
 * Classifier: a state and typed questions (choice, score or yes/no) answered by a classifier model, with each
 * option's probability, up to two more models to compare, a developer drawer and this tab's history. Each model
 * keeps its own draft while another is chosen.
 */
export function Classifier() {
  const found = useQuery({ queryKey: ['classifier'], queryFn: () => apiFetch<Catalogue>(`${API}/models`) });
  const data = found.data;
  const models = data?.models ?? [];
  const nodes = (data?.nodes ?? []).filter((node) => node.name && node.accepting_work !== false);
  const gpuNodes = nodes.some((node) => node.cards?.length) ? nodes.filter((node) => node.cards?.length) : nodes;
  const address = useRef(new URLSearchParams(location.search));
  const [model, setModel] = useState('');
  const [compare, setCompare] = useState<string[]>([]);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [blank] = useState<Draft>(() => ({ state: 'I was charged twice for my order and nobody has replied.', mode: 'text', questions: STARTERS.support.questions(), node: address.current.get('node') ?? '' }));
  const [starter, setStarter] = useState('support');
  const [image, setImage] = useState<string | null>(null);
  const [imageName, setImageName] = useState(0);
  const [runs, setRuns] = useState<Run[]>([]);
  const [history, setHistory] = useState<Run[]>([]);
  const [inspected, setInspected] = useState<Run | null>(null);
  const [problem, setProblem] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState('request');
  const [starterNode, setStarterNode] = useState('');
  const chosen = models.some((one) => one.id === model) ? model : (models.find((one) => one.id === address.current.get('model')) ?? models[0])?.id ?? '';
  useEffect(() => { if (chosen && chosen !== model) setModel(chosen); }, [chosen, model]);
  // A model's draft starts from the one before it, as the page last showed it.
  const [last, setLast] = useState<Draft>(blank);
  const draft = drafts[chosen] ?? last;
  const update = (change: Partial<Draft>) => { const next = { ...draft, ...change }; setDrafts((all) => ({ ...all, [chosen]: next })); setLast(next); };
  const selected = models.find((one) => one.id === chosen);
  const caps = selected?.capabilities ?? {};
  const limits = selected?.limits ?? caps.limits ?? {};
  const shown = inspected ? [inspected] : runs;
  const first = shown[0];
  let body: Body;
  try { body = first?.request ?? requestFor(chosen, draft, image); } catch { body = { model: chosen, state: draft.state, questions: {} }; }
  const url = `${data?.api_base ?? ''}/v1/systemone`;

  const setQuestion = (key: number, change: Partial<Question>) => update({ questions: draft.questions.map((one) => (one.key === key ? { ...one, ...change } : one)) });
  const move = (index: number, by: number) => {
    const list = [...draft.questions];
    const target = index + by;
    if (target < 0 || target >= list.length) return;
    [list[index], list[target]] = [list[target], list[index]];
    update({ questions: list });
  };
  const run = async () => {
    if (busy) return;
    setProblem('');
    let sent: Body;
    try { sent = requestFor(chosen, draft, image); } catch (why) { setProblem(failure(why)); return; }
    const all = [chosen, ...compare.filter((id) => id !== chosen)];
    if (all.length > 3) { setProblem('Select at most two additional models.'); return; }
    setBusy(true); setStatus('Loading model and evaluating questions…'); setInspected(null);
    const done: Run[] = [];
    // One model at a time, so that loads do not compete for the same GPU.
    for (const id of all) {
      const request = { ...sent, model: id };
      const start = performance.now();
      let response: Reply = {}, error: string | undefined;
      try { response = await apiFetch<Reply>(`${API}/run`, { method: 'POST', json: request }); } catch (why) { error = failure(why); }
      done.push({ at: new Date().toISOString(), request, response, latency: (performance.now() - start) / 1000, ...(error ? { error } : {}) });
    }
    setRuns(done);
    setHistory((before) => [...done].reverse().concat(before));
    if (done[0].error) setProblem(done[0].error);
    setStatus(done.some((one) => one.error) ? 'Some requests failed; results and errors are shown below.' : 'Classification complete.');
    setBusy(false);
  };
  const starterSet = async (action: 'starter' | 'install-starters') => {
    setProblem('');
    setStatus(action === 'starter' ? 'Queuing the six classifier downloads…' : 'Verifying downloaded classifier files and queuing installation…');
    try {
      const node = starterNode || gpuNodes[0]?.name || '';
      if (action === 'starter') {
        const result = await apiFetch<{ queued: unknown[]; errors: { repository: string; message: string }[] }>(`${API}/starter`, { method: 'POST', json: { node } });
        setStatus(`${result.queued.length} downloads queued. Use Install downloaded classifiers when downloads finish.`);
        if (result.errors.length) setProblem(result.errors.map((one) => `${one.repository}: ${one.message}`).join('\n'));
      } else {
        const result = await apiFetch<{ installations: { file: string; status: number; result: { error?: { message?: string } } }[]; pending: string[] }>(`${API}/install-starters`, { method: 'POST', json: { node } });
        setStatus(`${result.installations.length} installations submitted; ${result.pending.length} files still downloading or unavailable. Refresh the model catalogue after installation.`);
        const failed = result.installations.filter((one) => one.status >= 400);
        if (failed.length) setProblem(failed.map((one) => one.result.error?.message || one.file).join('\n'));
        await found.refetch();
      }
    } catch (why) {
      setProblem(failure(why));
    }
  };
  const download = (format: 'json' | 'csv') => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([exported([...history].reverse(), format)], { type: format === 'json' ? 'application/json' : 'text/csv' }));
    link.download = `classifier-history.${format}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
  const differ = disagreements(shown, Object.keys(first?.request.questions ?? {}));
  const catalogueStatus = found.isPending ? 'Loading model catalogue…' : found.isError ? 'Model catalogue unavailable.'
    : models.length ? `${models.length} permitted classifier model${models.length === 1 ? '' : 's'}.` : 'Add a classifier to begin.';

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-4">
      <PageHeader title="Classifier" />
      {(problem || found.isError) && (
        <div data-classifier-error className="whitespace-pre-line"><Alert tone="danger" title={problem || failure(found.error)}
          action={<Button variant="secondary" onClick={() => { setProblem(''); void found.refetch(); }}>Retry</Button>} /></div>
      )}
      {found.isSuccess && !models.length && (
        <div data-classifier-empty><Alert tone="info" title="No permitted classifier is installed.">Use the starter set below or add a decision GGUF from <a href="/files?type=classifier">Files</a>.</Alert></div>
      )}
      <details data-classifier-install className="rounded-md border border-border p-3">
        <summary className="cursor-pointer font-semibold">Install classifiers</summary>
        <p>Download the starter set, then install the completed files on one GPU compute node.</p>
        <div className="flex flex-wrap items-end gap-2">
          <Labelled id="starter-node" label="Node" className="min-w-48">
            <NativeSelect id="starter-node" value={starterNode || gpuNodes[0]?.name || ''} onChange={(event) => setStarterNode(event.target.value)} choices={gpuNodes.map((node) => ({ value: node.name, label: node.name }))} />
          </Labelled>
          <Button variant="primary" disabled={!data?.manage || !data.downloads || !nodes.length} onClick={() => void starterSet('starter')}>Download starter set · 13 GB</Button>
          <Button variant="secondary" disabled={!data?.manage || !nodes.length} onClick={() => void starterSet('install-starters')}>Install downloaded classifiers</Button>
        </div>
        <a href="/files?type=classifier" className="mt-2 inline-block">Classifier files and conversion jobs</a>
      </details>
      <p role="status" aria-live="polite" className="m-0 text-sm" data-classifier-status>{status || catalogueStatus}</p>
      <form className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]" onSubmit={(event) => { event.preventDefault(); void run(); }}>
        <aside className="flex min-w-0 flex-col gap-4">
          <Card title="Settings">
            <div className="flex flex-col gap-3">
              <Labelled id="classifier-model" label="Model">
                <NativeSelect id="classifier-model" required value={chosen} onChange={(event) => setModel(event.target.value)} choices={models.map((one) => ({ value: one.id, label: one.id }))} />
              </Labelled>
              <Labelled id="classifier-node" label="Node">
                <NativeSelect id="classifier-node" value={draft.node} onChange={(event) => update({ node: event.target.value })}
                  choices={[{ value: '', label: 'Automatic / cloud' }, ...nodes.map((node) => ({ value: node.name, label: node.name }))]} />
              </Labelled>
              <p className="m-0 text-sm text-text-muted" data-model-facts>
                {selected ? `${caps.classifier} · ${limits.questions || 64} questions · up to ${limits.choices || 255} choices${limits.whole_prompt_batch ? ' · whole prompt must fit in ubatch' : ''}` : ''}
              </p>
              <Labelled id="classifier-compare" label="Compare with (up to 2)">
                <select id="classifier-compare" multiple size={3} aria-describedby="compare-help" value={compare}
                  onChange={(event) => setCompare([...event.target.selectedOptions].map((option) => option.value))}
                  className="w-full rounded-sm border border-border-strong bg-surface-raised px-2 py-1 text-text">
                  {models.map((one) => <option key={one.id} value={one.id} disabled={one.id === chosen}>{one.id}</option>)}
                </select>
              </Labelled>
              <small id="compare-help" className="text-sm text-text-muted">Run the same questions on up to three models. Node applies to all selected models.</small>
              {caps.images && (
                <Labelled id="classifier-image" label="Image attachment">
                  <input key={imageName} id="classifier-image" type="file" accept="image/png,image/jpeg,image/webp" className="text-sm"
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      setImage(null);
                      if (!file) return;
                      if (file.size > 45000) { setImageName((n) => n + 1); setProblem('Use an image smaller than 45 KB to fit the 64 KiB request limit.'); return; }
                      const reader = new FileReader();
                      reader.onload = () => setImage(String(reader.result));
                      reader.readAsDataURL(file);
                    }} />
                </Labelled>
              )}
            </div>
          </Card>
          <Card title="Starters">
            <div className="flex flex-col gap-2">
              <Labelled id="classifier-starter" label="Question set">
                <NativeSelect id="classifier-starter" value={starter} onChange={(event) => setStarter(event.target.value)} choices={Object.entries(STARTERS).map(([value, one]) => ({ value, label: one.label }))} />
              </Labelled>
              <div><Button variant="secondary" data-load-starter onClick={() => update({ questions: STARTERS[starter].questions() })}>Use starter</Button></div>
            </div>
          </Card>
        </aside>
        <section className="flex min-w-0 flex-col gap-4">
          <Card title="State">
            <div className="flex flex-col gap-2">
              <ChoicePills<Mode> label="State format" value={draft.mode} onChange={(mode) => update({ mode })}
                items={[{ value: 'text', label: 'Text' }, { value: 'chat', label: 'Chat' }, { value: 'json', label: 'JSON' }]} />
              <label htmlFor="classifier-state" className="sr-only">State to classify</label>
              <TextArea id="classifier-state" rows={7} required value={draft.state} placeholder={PLACEHOLDER[draft.mode]} onChange={(event) => update({ state: event.target.value })} />
              <small className="text-sm text-text-muted" data-token-estimate>Approximately {Math.ceil(draft.state.length / 4).toLocaleString()} state tokens; final usage includes all questions and templates.</small>
            </div>
          </Card>
          <Card title="Questions">
            <div className="flex flex-col gap-3" data-questions>
              {draft.questions.map((one, index) => (
                <QuestionEditor key={one.key} question={one} change={(change) => setQuestion(one.key, change)}
                  up={() => move(index, -1)} down={() => move(index, 1)} remove={() => update({ questions: draft.questions.filter((other) => other.key !== one.key) })} />
              ))}
              <div><Button variant="secondary" data-add-question onClick={() => {
                if (draft.questions.length >= 64) { setProblem('A request supports at most 64 questions.'); return; }
                update({ questions: [...draft.questions, question(`question_${draft.questions.length + 1}`, 'choice', '')] });
              }}>Add question</Button></div>
            </div>
          </Card>
          <div><Button type="submit" variant="primary" disabled={!selected || busy} data-run>Classify</Button></div>
        </section>
      </form>
      <div role="group" aria-label="Classifier run" className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-3">
        <StatTile label="Latency" value={<span data-latency>{first ? `${first.latency.toFixed(3)} s` : '—'}</span>} />
        <StatTile label="Input tokens" value={<span data-input-tokens>{first?.response.usage?.input_tokens ?? '—'}</span>} />
        <StatTile label="Model" value={<span data-run-model className="break-all">{shown.length ? shown.map((one) => one.request.model).join(', ') : '—'}</span>} />
      </div>
      <p className="m-0 text-sm text-text-muted">{data?.uncalibrated}</p>
      <div className="flex flex-col gap-4" data-results aria-live="polite">
        {shown.map((one) => <RunResults key={`${one.at}-${one.request.model}`} run={one} differ={differ} />)}
      </div>
      <details className="rounded-md border border-border p-3">
        <summary className="cursor-pointer font-semibold">Developer drawer</summary>
        <div className="mt-2 flex flex-col gap-2">
          <Labelled id="classifier-code" label="Format" className="max-w-64">
            <NativeSelect id="classifier-code" value={code} onChange={(event) => setCode(event.target.value)} choices={[
              { value: 'request', label: 'Request JSON' }, { value: 'response', label: 'Response JSON' }, { value: 'curl', label: 'curl' },
              { value: 'python', label: 'Python requests' }, { value: 'openai', label: 'OpenAI SDK' }]} />
          </Labelled>
          <pre className="m-0 overflow-auto rounded-md border border-border bg-surface-sunken p-3 text-sm"><code id="classifier-developer">{developer(code, url, body, first?.response ?? null)}</code></pre>
          <div><Button variant="secondary" onClick={() => copyText(developer(code, url, body, first?.response ?? null)).then(() => setStatus('Copied.'), () => setStatus('Clipboard unavailable. Select the code to copy it.'))}>Copy</Button></div>
        </div>
      </details>
      <details className="rounded-md border border-border p-3">
        <summary className="cursor-pointer font-semibold">History in this tab</summary>
        <div className="mt-2 flex flex-col gap-2">
          <div className="flex gap-2">
            <Button variant="secondary" data-export="json" disabled={!history.length} onClick={() => download('json')}>Export JSON</Button>
            <Button variant="secondary" data-export="csv" disabled={!history.length} onClick={() => download('csv')}>Export CSV</Button>
          </div>
          <Table label="Classifier history" head={['Model', 'Latency', 'Answers', '']} empty="No runs in this tab yet.">
            {history.map((one) => (
              <Tr key={`${one.at}-${one.request.model}`}>
                <Th scope="row">{one.request.model}</Th><Td>{one.latency.toFixed(3)} s</Td>
                <Td>{one.error || Object.keys(one.response.answers ?? {}).length}</Td>
                <Td><Button variant="secondary" onClick={() => setInspected(one)}>Inspect</Button></Td>
              </Tr>
            ))}
          </Table>
        </div>
      </details>
    </div>
  );
}

/** One question's editor: ID, type, instructions, and its options or levels. */
function QuestionEditor({ question: one, change, up, down, remove }: {
  question: Question; change: (change: Partial<Question>) => void; up: () => void; down: () => void; remove: () => void;
}) {
  const id = `question-${one.key}`;
  const setOption = (index: number, part: Partial<Question['options'][number]>) => change({ options: one.options.map((option, at) => (at === index ? { ...option, ...part } : option)) });
  return (
    <fieldset className="m-0 flex flex-col gap-2 rounded-md border border-border p-3" data-question>
      <legend className="sr-only">Question {one.id}</legend>
      <div className="flex flex-wrap items-end justify-between gap-2">
        <Labelled id={`${id}-id`} label="ID" className="min-w-0 flex-1">
          <Input id={`${id}-id`} data-question-id maxLength={128} required value={one.id} onChange={(event) => change({ id: event.target.value })} />
        </Labelled>
        <Labelled id={`${id}-type`} label="Type">
          <NativeSelect id={`${id}-type`} value={one.type} onChange={(event) => { const type = event.target.value as Kind; change({ type, options: question(one.id, type, '').options }); }}
            choices={[{ value: 'choice', label: 'Choice' }, { value: 'score', label: 'Score' }, { value: 'noul', label: 'Yes/No' }]} />
        </Labelled>
        <div className="flex gap-1">
          <Button variant="secondary" aria-label="Move question up" onClick={up}>↑</Button>
          <Button variant="secondary" aria-label="Move question down" onClick={down}>↓</Button>
          <Button variant="danger" onClick={remove}>Remove</Button>
        </div>
      </div>
      <Labelled id={`${id}-instructions`} label="Instructions">
        <TextArea id={`${id}-instructions`} data-instructions rows={2} required value={one.instructions} onChange={(event) => change({ instructions: event.target.value })} />
      </Labelled>
      <div className="flex flex-col gap-2" data-criteria>
        {one.options.map((option, index) => (
          <div key={index} className="flex items-center gap-2" data-criterion>
            {one.type !== 'score' && (
              <Input aria-label="Option label" placeholder="Label" required readOnly={one.type === 'noul'} value={option.label} className="min-w-0 flex-1"
                onChange={(event) => setOption(index, { label: event.target.value })} />
            )}
            <Input aria-label={one.type === 'score' ? 'Level description' : 'Option description'} required={one.type === 'score'} className="min-w-0 flex-[2]"
              placeholder={one.type === 'score' ? 'Level description (lowest first)' : 'Description (optional)'} value={option.description}
              onChange={(event) => setOption(index, { description: event.target.value })} />
            {one.type !== 'noul' && <Button variant="secondary" aria-label="Remove option" onClick={() => change({ options: one.options.filter((_, at) => at !== index) })}>×</Button>}
          </div>
        ))}
      </div>
      {one.type !== 'noul' && (
        <div><Button variant="secondary" onClick={() => change({ options: [...one.options, { label: one.type === 'score' ? String(one.options.length) : '', description: '' }] })}>
          {one.type === 'score' ? 'Add level' : 'Add option'}</Button></div>
      )}
    </fieldset>
  );
}

/** One model's answers: each question's value, its probabilities as bars, a score's rubric and the confidence. */
function RunResults({ run, differ }: { run: Run; differ: Set<string> }) {
  return (
    <section aria-label={run.request.model} className="flex flex-col gap-3">
      <h2 className="m-0 break-all text-lg font-semibold">{run.request.model}</h2>
      {run.error ? <Alert tone="danger" title={run.error} /> : (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-3 md:grid-cols-2">
          {Object.entries(run.response.answers ?? {}).map(([id, answer]) => <AnswerCard key={id} id={id} answer={answer} differ={differ.has(id)} />)}
        </div>
      )}
    </section>
  );
}

function AnswerCard({ id, answer, differ }: { id: string; answer: Answer; differ: boolean }) {
  const yes = answer.noul !== undefined;
  const score = answer.score !== undefined;
  const entries = Object.entries(answer.probabilities ?? {});
  if (!score) entries.sort((a, b) => b[1] - a[1]);
  const bars: [string, number][] = yes ? [['Yes', answer.noul as number], ['No', 1 - (answer.noul as number)]]
    : entries.map(([label, p]) => [`${label}${answer.legend?.[label] ? ` · ${answer.legend[label]}` : ''}${label === answer.choice ? ' · winner' : ''}`, p]);
  return (
    <div data-result data-disagreement={differ ? '' : undefined}>
      <Card title={<span className="break-all">{id}</span>}>
        <div className="flex flex-col gap-2">
          <p className="m-0" data-result-value>{yes ? `Yes: ${percent(answer.noul as number)}` : score ? `Expected level: ${Number(answer.score).toFixed(3)} (zero-based)` : `Choice: ${answer.choice}`}</p>
          {score && (
            <div data-score-rubric className="flex flex-col gap-1">
              <input type="range" disabled min={0} max={Math.max(entries.length - 1, 0)} step={0.001} value={answer.score} readOnly
                aria-label="Expected position on the ordered score rubric" aria-valuetext={`Expected level ${Number(answer.score).toFixed(3)}`} />
              <div className="flex flex-wrap justify-between gap-2 text-sm">
                {Object.entries(answer.legend ?? {}).map(([key, label]) => (
                  <span key={key} data-score-level className={`rounded-full px-2 py-0.5 ${Number(key) === Math.round(answer.score as number) ? 'bg-highlight text-highlight-fg' : 'bg-surface-sunken'}`}>{label}</span>
                ))}
              </div>
            </div>
          )}
          <div className="flex flex-col gap-2" data-distribution>
            {bars.map(([label, p]) => (
              <div key={label} data-probability>
                <div className="mb-1 flex justify-between gap-2 text-sm"><span data-option className="break-words">{label}</span><strong>{percent(p)}</strong></div>
                <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={p * 100} className="h-2 rounded-full bg-surface-sunken">
                  <div className="h-2 rounded-full bg-highlight" style={{ width: `${Math.max(0, Math.min(100, p * 100))}%` }} />
                </div>
              </div>
            ))}
          </div>
          <small className="text-sm text-text-muted" data-confidence>{differ ? 'Models disagree. ' : ''}{answer.confidence !== undefined ? `Confidence: ${percent(answer.confidence)}` : ''}</small>
        </div>
      </Card>
    </div>
  );
}
