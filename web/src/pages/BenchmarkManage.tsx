import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Badge, Button, Card, Input, PageHeader, Skeleton, StatTile } from '@jpkell/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { DisclosureCard } from '../components/DisclosureCard';
import { Labelled } from '../components/Labelled';
import { NativeSelect } from '../components/NativeSelect';
import { Table, Td, Th, Tr } from '../components/Table';
import { keepInAddress, useAddress } from '../hooks/address';

/** One value a score formula may use, as Manage → Recorded values lists it. */
export interface RecordedValue { key: string; unit: string; description: string }
/** One benchmark definition with its saved settings (`benchmark_views.manage_payload`). */
export interface Definition {
  id: string; name: string; version: number; summary: string; method: string; formula: string; green: 'high' | 'low'; server: 'reuse' | 'fresh';
  enabled: boolean; quality: boolean; classifier: boolean; values: RecordedValue[]; values_note: string;
}
/** `GET /api/v1/benchmarks/manage`. */
export interface ManagePayload { catalogue_warning: string; benchmarks: Definition[] }
/** What the editor holds for one benchmark; `server` only for a quality benchmark. */
export interface Settings { formula: string; green: string; enabled: boolean; server?: string }

export const manageQuery = { queryKey: ['benchmarks', 'manage'], queryFn: () => apiFetch<ManagePayload>('/api/v1/benchmarks/manage') };
export const savedSettings = (bench: Definition): Settings => ({ formula: bench.formula, green: bench.green, enabled: bench.enabled, ...(bench.quality ? { server: bench.server } : {}) });
export const sameSettings = (a: Settings | undefined, b: Settings | undefined) => JSON.stringify(a) === JSON.stringify(b);
/** The catalogue's groups, in the order the page lists them. */
export const groupsOf = (benchmarks: Definition[]): [string, Definition[]][] => [
  ['Language quality', benchmarks.filter((bench) => bench.quality && !bench.classifier)],
  ['Node measurements', benchmarks.filter((bench) => !bench.quality && !bench.classifier)],
  ['Classifier', benchmarks.filter((bench) => bench.classifier)],
];
/** Whether a benchmark matches the catalogue search (its name, id and summary). */
export const matches = (bench: Definition, term: string) => `${bench.name} ${bench.id} ${bench.summary}`.toLowerCase().includes(term.trim().toLowerCase());

const MODEL_VALUES: [string, string, string][] = [
  ['parameter_count', 'parameters', 'Exact GGUF metadata or tensor count, saved at run creation'],
  ['trained_context', 'tokens', 'GGUF training context'],
  ['configured_context', 'tokens', 'Model’s configured context at run creation; probe sizes may differ'],
  ['layers', 'layers', 'GGUF layer count'],
  ['gpu_vram_mib', 'MiB', 'Peak summed GPU VRAM across assigned cards; maximum of completed successful probes'],
];
const failure = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);
const hint = 'text-sm text-text-muted';

/** Manage → the Scoring studio: each benchmark's score formula, heatmap direction, availability and model server mode. */
export function BenchmarkManage() {
  const found = useQuery(manageQuery);
  const queryClient = useQueryClient();
  const asked = new URLSearchParams(useAddress()).get('benchmark') ?? '';
  // Unsaved settings, the value search and the catalogue search stay in page memory across benchmark switches and saves.
  const [drafts, setDrafts] = useState<Record<string, Settings>>({});
  const [valueSearch, setValueSearch] = useState<Record<string, string>>({});
  const [search, setSearch] = useState('');
  const [said, setSaid] = useState<{ text: string; failed: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const data = found.data;
  const benchmarks = data?.benchmarks ?? [];
  const bench = benchmarks.find((one) => one.id === asked) ?? benchmarks[0];

  const change = (id: string, next: Settings) => {
    const saved = benchmarks.find((one) => one.id === id);
    setDrafts(({ [id]: _, ...rest }) => (saved && sameSettings(next, savedSettings(saved)) ? rest : { ...rest, [id]: next }));
  };
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!bench) return;
    const sent = drafts[bench.id] ?? savedSettings(bench);
    setSaving(true);
    try {
      const answer = await apiFetch<ManagePayload & { said: string }>('/api/v1/benchmarks/manage', { method: 'POST', json: { benchmark: bench.id, ...sent } });
      queryClient.setQueryData(manageQuery.queryKey, { catalogue_warning: answer.catalogue_warning, benchmarks: answer.benchmarks });
      // A draft changed again while the save was on its way is kept.
      setDrafts(({ [bench.id]: now, ...rest }) => (now === undefined || sameSettings(now, sent) ? rest : { ...rest, [bench.id]: now }));
      setSaid({ text: answer.said, failed: false });
    } catch (error) {
      setSaid({ text: failure(error, 'The settings could not be saved. Your changes are kept; try again.'), failed: true });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-4">
      <PageHeader title="Manage benchmarks" />
      <div data-said data-failed={said?.failed ? 'true' : 'false'} role="status" aria-live="polite">
        {said && <Alert tone={said.failed ? 'danger' : 'success'} title={said.text} action={<Button variant="ghost" onClick={() => setSaid(null)}>Dismiss</Button>} />}
      </div>
      {found.isError && <Alert tone="danger" title={failure(found.error, 'The benchmark settings could not be loaded. Try again.')} />}
      {found.isPending && <Skeleton lines={10} />}
      {data?.catalogue_warning && <Alert tone="warning" title={data.catalogue_warning} />}
      {data && (
        <section id="benchmark-definitions" aria-label="Benchmark settings" className="flex flex-col gap-4">
          <div role="group" aria-label="Benchmark inventory" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatTile label="Benchmarks" value={<span id="total-count">{benchmarks.length}</span>} />
            <StatTile label="Available" value={<span id="enabled-count">{benchmarks.filter((one) => one.enabled).length}</span>} />
            <StatTile label="Language quality" value={<span id="quality-count">{benchmarks.filter((one) => one.quality && !one.classifier).length}</span>} />
            <StatTile label="IFEval" value="Installed" />
          </div>
          {bench ? (
            <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
              <Catalogue benchmarks={benchmarks} selected={bench.id} drafts={drafts} search={search} setSearch={setSearch}
                choose={(id) => { setSaid(null); keepInAddress({ benchmark: id }); }} />
              <Editor key={bench.id} bench={bench} now={drafts[bench.id] ?? savedSettings(bench)} changed={bench.id in drafts} saving={saving}
                change={(next) => change(bench.id, next)} discard={() => change(bench.id, savedSettings(bench))} save={save}
                valueSearch={valueSearch[bench.id] ?? ''} setValueSearch={(term) => setValueSearch((all) => ({ ...all, [bench.id]: term }))} />
            </div>
          ) : (
            <Card title="No benchmark definitions"><p className="m-0 text-text-muted">There are no definitions to configure. Built-in definitions normally appear here automatically.</p></Card>
          )}
          <References />
        </section>
      )}
    </div>
  );
}

/** The benchmark list: grouped, searchable, with an unsaved mark and an availability dot on each. */
function Catalogue({ benchmarks, selected, drafts, search, setSearch, choose }: {
  benchmarks: Definition[]; selected: string; drafts: Record<string, Settings>; search: string; setSearch: (term: string) => void; choose: (id: string) => void;
}) {
  const groups = groupsOf(benchmarks).map(([name, items]) => [name, items, items.filter((bench) => matches(bench, search))] as const);
  const shown = groups.some(([, , visible]) => visible.length);
  return (
    <div id="catalogue" className="lg:sticky lg:top-4">
      <Card title="Benchmarks">
        <div className="flex flex-col gap-3">
          <Input id="benchmark-search" type="search" aria-label="Find a benchmark" placeholder="Find a benchmark…" value={search} onChange={(event) => setSearch(event.target.value)} />
          <nav aria-label="Choose a benchmark" className="flex max-h-[32rem] flex-col gap-3 overflow-y-auto">
            {groups.filter(([, , visible]) => visible.length).map(([name, items, visible]) => (
              <section key={name} data-benchmark-group className="flex flex-col gap-1">
                <h3 className="m-0 text-xs font-semibold uppercase tracking-wide text-text-muted">{name} <span className="font-normal">{items.length}</span></h3>
                {visible.map((bench) => (
                  <button key={bench.id} type="button" data-benchmark={bench.id} aria-pressed={bench.id === selected} onClick={() => choose(bench.id)}
                    className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left transition-ui hover:bg-surface-sunken aria-pressed:bg-highlight-soft">
                    <span className="flex min-w-0 flex-col"><span className="break-words">{bench.name}</span>
                      <small className="text-text-muted">Version {bench.version}{bench.id in drafts && <span data-draft> · Unsaved</span>}</small></span>
                    <span data-available data-enabled={bench.enabled ? 'true' : 'false'} role="img" aria-label={bench.enabled ? 'Available' : 'Disabled'}
                      className={`size-2.5 shrink-0 rounded-full ${bench.enabled ? 'bg-success' : 'bg-border'}`} />
                  </button>
                ))}
              </section>
            ))}
          </nav>
          {!shown && <p id="no-matches" className={`m-0 ${hint}`}>No matching benchmarks. Clear the search to see all tests.</p>}
        </div>
      </Card>
    </div>
  );
}

/** Puts a recorded value's name into the formula where its cursor was. */
function Insert({ name, insert }: { name: string; insert: (name: string) => void }) {
  return (
    <button type="button" data-insert={name} title="Insert into score formula" onClick={() => insert(name)}
      className="rounded-sm px-1 text-left font-mono text-sm text-highlight hover:bg-highlight-soft"><code>{name}</code></button>
  );
}

/** The selected benchmark's settings form and its save bar. */
function Editor({ bench, now, changed, saving, change, discard, save, valueSearch, setValueSearch }: {
  bench: Definition; now: Settings; changed: boolean; saving: boolean; change: (next: Settings) => void; discard: () => void;
  save: (event: FormEvent<HTMLFormElement>) => void; valueSearch: string; setValueSearch: (term: string) => void;
}) {
  const formula = () => document.getElementById('formula') as HTMLInputElement | null;
  const insert = (name: string) => {
    const field = formula();
    const start = field?.selectionStart ?? now.formula.length, end = field?.selectionEnd ?? start;
    change({ ...now, formula: now.formula.slice(0, start) + name + now.formula.slice(end) });
    requestAnimationFrame(() => { const after = formula(); after?.focus(); after?.setSelectionRange(start + name.length, start + name.length); });
  };
  const term = valueSearch.trim().toLowerCase();
  const fits = (...cells: string[]) => cells.join(' ').toLowerCase().includes(term);
  const recorded = bench.values.filter((value) => fits(value.key, value.unit, value.description));
  const model = MODEL_VALUES.filter((row) => fits(...row));
  const total = bench.values.length + MODEL_VALUES.length, count = recorded.length + model.length;
  const kind = bench.classifier ? 'Classifier' : bench.quality ? 'Language quality' : 'Node measurements';
  return (
    <form id="selected-workspace" className="flex min-w-0 flex-col gap-4" onSubmit={save}>
      <input type="hidden" name="benchmark" value={bench.id} />
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className={`mb-1 ${hint}`}>{kind} <span className="mx-1">/</span> <span className="font-mono">{bench.id}</span></div>
          <h2 id="selected-title" className="m-0 text-xl font-semibold">{bench.name}</h2>
          <p className="m-0 mt-1 text-text-muted">{bench.summary}</p>
        </div>
        <Badge tone="info">Version {bench.version}</Badge>
      </header>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 xl:grid-cols-2">
        <div id="scoring-panel"><Card title="Score calculation">
          <div className="flex flex-col gap-2">
            <p className={`m-0 ${hint}`}>Define what a strong result means.</p>
            <Labelled id="formula" label="Score calculation">
              <Input id="formula" name="formula" className="font-mono" required maxLength={500} value={now.formula} onChange={(event) => change({ ...now, formula: event.target.value })} />
            </Labelled>
            <p className={`m-0 ${hint}`}>Formula changes rescore saved measurements without rerunning models. Missing operands produce no score.</p>
            <p className={`m-0 ${hint}`}>Use recorded values, numbers, parentheses and <code>+ − * /</code>.</p>
            <p id="formula-validation" className={`m-0 ${hint}`} aria-live="polite">Formula is checked when saved. Missing operands produce no score.</p>
            <Labelled id="green" label="Green represents">
              <NativeSelect id="green" name="green" value={now.green} onChange={(event) => change({ ...now, green: event.target.value })}
                choices={[{ value: 'high', label: 'Higher values' }, { value: 'low', label: 'Lower values' }]} />
            </Labelled>
            <div className="rounded-md bg-surface-sunken p-3"><strong className="text-sm">Saved measurements → updated score</strong>
              <p className={`m-0 mt-1 ${hint}`}>Formula changes use existing evidence. No new inference run.</p></div>
          </div>
        </Card></div>
        <div id="execution-panel"><Card title="Availability & execution">
          <div className="flex flex-col gap-3">
            <label className="flex items-center gap-2"><input id="enabled" type="checkbox" name="enabled" className="size-4 accent-highlight" checked={now.enabled}
              onChange={(event) => change({ ...now, enabled: event.target.checked })} />Include in available benchmarks</label>
            {bench.quality ? (
              <>
                <Labelled id="server" label="Model server">
                  <NativeSelect id="server" name="server" value={now.server ?? bench.server} onChange={(event) => change({ ...now, server: event.target.value })}
                    choices={[{ value: 'reuse', label: 'Keep one server for all cases (faster)' }, { value: 'fresh', label: 'Load a fresh server for every case' }]} />
                </Labelled>
                <p className={`m-0 ${hint}`}>Applies to runs started after you save. Each case is still its own request with its prompt cache off; a fresh server also restarts the model between cases. Resource measurements always load a fresh server.</p>
              </>
            ) : <p className={`m-0 ${hint}`}>Resource measurements always load a fresh server. The server mode is fixed for repeatable measurements.</p>}
          </div>
        </Card></div>
        <div id="protocol-panel"><Card title="Measurement protocol">
          <p className={`m-0 ${hint}`}>{bench.method}</p>
          <p className={`m-0 mt-2 ${hint}`}>Example: <code>max_context_tokens * parameter_count</code>. GPU MiB is assigned-card VRAM; CPU peak RAM is measured separately. GPU generation probes require full layer and KV offload. Configured CPU embedders support Load and embedding resource probes; embedders keep their configured pooling and physical batch limits.</p>
        </Card></div>
        <div id="values-panel" className="xl:col-span-2"><Card title="Recorded values">
          <div className="flex flex-col gap-2">
            <p className={`m-0 ${hint}`}>Click a value to insert it at the formula cursor.</p>
            <Input id="value-search" type="search" aria-label="Find a recorded value" placeholder="Find a value or unit…" value={valueSearch} onChange={(event) => setValueSearch(event.target.value)} />
            <div className="flex max-h-[28rem] flex-col gap-3 overflow-y-auto">
              <Table id="benchmark-recorded-values" label="Recorded values" head={['Recorded value', 'Unit', 'Description']} empty="No matching recorded values.">
                {recorded.map((value) => <Tr key={value.key}><Th className="whitespace-nowrap"><Insert name={value.key} insert={insert} /></Th><Td className="whitespace-nowrap">{value.unit}</Td><Td>{value.description}</Td></Tr>)}
              </Table>
              <p className={`m-0 ${hint}`}>{bench.values_note}</p>
              <h3 className="m-0 text-base font-semibold">Model &amp; GPU values</h3>
              <Table label="Model and GPU values" head={['Model / GPU value', 'Unit', 'Source']} empty="No matching model values.">
                {model.map(([name, unit, source]) => <Tr key={name}><Td><Insert name={name} insert={insert} /></Td><Td>{unit}</Td><Td>{source}</Td></Tr>)}
              </Table>
            </div>
            <p id="value-count" className={`m-0 ${hint}`}>{count ? `${count} of ${total} values shown` : 'No matching values. Clear the search to see all measurements.'}</p>
          </div>
        </Card></div>
      </div>
      <footer className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-surface p-3 shadow-sm">
        <div><strong id="save-state">{changed ? 'Unsaved changes' : 'All changes saved'}</strong><small className={`block ${hint}`}>Applies to {bench.name} only</small></div>
        <div className="flex gap-2">
          <Button id="discard" type="button" variant="secondary" disabled={!changed} onClick={() => { discard(); formula()?.focus(); }}>Discard changes</Button>
          <Button id="save" type="submit" variant="primary" disabled={!changed || saving}>{saving ? 'Saving…' : 'Save settings'}</Button>
        </div>
      </footer>
    </form>
  );
}

const external = (href: string, children: ReactNode) => <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;

/** The third-party candidates and the rules that keep saved results useful. */
function References() {
  const [open, setOpen] = useState(false);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-2">
      <DisclosureCard id="benchmark-external" title="Third-party benchmarks" badge={<Badge tone="success">IFEval installed</Badge>} open={open} onToggle={setOpen}>
        <div className="flex flex-col gap-2">
          <p className={`m-0 ${hint}`}>The pinned IFEval dataset and official strict/loose checkers are included. Run it from Runs; no model judge or runtime download is needed. {external('https://github.com/google-research/google-research/tree/master/instruction_following_eval', 'Upstream source and dataset ↗')}</p>
          <p className="m-0 text-sm">Future candidates below are suggestions; they are not installed or runnable here. Setup effort is an estimate for openWeightGym.</p>
          <Table label="Third-party benchmark candidates" head={['Candidate', 'Value / limitations', 'Setup effort']} empty="">
            <Tr><Th>{external('https://github.com/TIGER-AI-Lab/MMLU-Pro', 'MMLU-Pro')}</Th><Td>Broad knowledge and reasoning; harder multiple-choice questions with up to ten options. Prompt protocol and dataset exposure affect comparisons.</Td><Td>Moderate: pin dataset and prompts, extract answer choices, budget for a long run. No generated-code execution needed.</Td></Tr>
            <Tr><Th>{external('https://github.com/evalplus/evalplus/blob/master/docs/cli.md', 'EvalPlus (HumanEval+ / MBPP+)')}</Th><Td>Coding correctness with expanded executable tests. A useful complement to text-answer checks; focuses on small programming tasks.</Td><Td>High: isolate generated code in containers with execution time and resource limits. Upstream recommends a sandbox.</Td></Tr>
            <Tr><Th>{external('https://github.com/ShishirPatil/gorilla/tree/main/berkeley-function-call-leaderboard', 'Berkeley Function Calling Leaderboard')}</Th><Td>Tool-call selection, arguments, and multi-turn behavior. Requires a consistent tool format and chosen evaluation subset.</Td><Td>Moderate for AST checks; high for executable or agentic subsets, which need controlled tools, dependencies and isolation.</Td></Tr>
          </Table>
        </div>
      </DisclosureCard>
      <Card title="Keeping results useful">
        <dl className="m-0 flex flex-col gap-2 text-sm">
          {[['Model settings or context changed †', 'Prefer a completed run for the current settings. Otherwise show the latest saved result with its recorded configuration and a settings-changed label. Results are retained; Queue outstanding benchmarks can submit the replacement run.'],
            ['Engine or machine changed *', 'Keep the result visible with a rerun recommendation. Queue outstanding benchmarks includes it.'],
            ['Benchmark version, implementation or server mode changed *', 'Older evidence is retained but queued again on request. Saved answers are still regraded without inference when only the grader changed.'],
            ['Score formula changed', 'Recalculate scores from saved measurements and model metadata. No new benchmark run.']].map(([term, rule]) => (
            <div key={term}><dt className="font-semibold">{term}</dt><dd className="m-0 text-text-muted">{rule}</dd></div>
          ))}
        </dl>
      </Card>
    </div>
  );
}
