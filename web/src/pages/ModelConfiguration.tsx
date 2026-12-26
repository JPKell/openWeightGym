import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Badge, Button, Card, cn, Input, PageHeader, Skeleton, StatTile } from '@jpkell/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react';
import { shellQuery } from '../api';
import { ButtonLink, ChoicePills, Pills } from '../components/links';
import { NativeSelect } from '../components/NativeSelect';
import { TwoClickButton } from '../components/TwoClickButton';
import { count, isoOf, memoryMib, shown, size } from '../format';
import { useAddressState } from '../hooks/address';
import { useLeaveWarning, usePolling } from '../hooks/polling';
import { formatInstant, type TimePreferences } from '../time';
import { number } from './benchmarks/format';
import { stateWords } from './compute-nodes/api';
import {
  figures, groupPart, initialDraft, loadingFlags, sent, summaries, type Column, type Draft, type GroupKey, type LlmView, type MediaView, type ModelEntry,
  type ModelView, type NodeDraft, type Scores, type SharedDraft,
} from './model-configuration/draft';
import { Matrix } from './model-configuration/Matrix';

type Said = { said: string; href?: string; view?: LlmView };
type Notice = { text: string; failed?: boolean } | null;
type ViewName = 'configuration' | 'nodes' | 'presets' | 'facts' | 'maintenance';
const VIEWS: { value: ViewName; label: string }[] = [
  { value: 'configuration', label: 'Configuration' }, { value: 'nodes', label: 'Compute nodes' }, { value: 'presets', label: 'Presets' },
  { value: 'facts', label: 'File & benchmarks' }, { value: 'maintenance', label: 'Maintenance' },
];
const GROUPS: GroupKey[] = ['context', 'generation', 'hardware', 'model', 'adapters', 'advanced'];

const failure = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);
const subscribe = (listener: () => void) => { addEventListener('popstate', listener); return () => removeEventListener('popstate', listener); };
/** The model's name: everything after /models/ in the address (a name may hold a slash or a colon). */
const useName = () => useSyncExternalStore(subscribe, () => decodeURIComponent(location.pathname.replace(/^\/models\//, '').replace(/\/+$/, '')), () => '');
export const modelPath = (name: string) => `/api/v1/models/${name.split('/').map(encodeURIComponent).join('/')}`;

/** Ask for a change to the model (`POST /api/v1/models/NAME`); the answer, or why it was refused. */
async function change(name: string, node: string, what: string, form: Record<string, string | string[]> = {}): Promise<Said> {
  return apiFetch<Said>(`${modelPath(name)}${node ? `?node=${encodeURIComponent(node)}` : ''}`, { method: 'POST', json: { do: what, form } });
}

/**
 * A model's Configuration page (Models → a model, `/models/NAME?node=`): its settings on every node that has a copy, as
 * grouped summaries that open to a node matrix; its compute nodes with copy and move; presets; what its file says and
 * its benchmark results; and removal. The draft stays in page memory across views and node choices; only Save sends
 * it. An image or audio model shows its profile, read only, with its compute locations.
 */
export function ModelConfiguration() {
  const name = useName();
  const [node] = useAddressState('node', '');
  const queryClient = useQueryClient();
  const preferences = useQuery(shellQuery('/models')).data?.preferences ?? {};
  const key = ['model', name, node];
  const found = useQuery({
    queryKey: key,
    queryFn: () => apiFetch<ModelView>(`${modelPath(name)}${node ? `?node=${encodeURIComponent(node)}` : ''}`),
  });
  const state = useQuery({
    queryKey: ['model-state', name, node],
    queryFn: () => apiFetch<{ model: ModelEntry; build?: string; file_href: string }>(`${modelPath(name)}?${new URLSearchParams({ ...(node ? { node } : {}), part: 'state' })}`),
    refetchInterval: usePolling(5000), enabled: found.isSuccess,
  });
  const [version, setVersion] = useState(0);
  const [loaded, setLoaded] = useState<LlmView | null>(null);
  // What another page did here comes in the address (`said`): a model made from a file's page, for one.
  const [notice, setNotice] = useState<Notice>(() => {
    const said = new URLSearchParams(location.search).get('said');
    return said ? { text: said, failed: new URLSearchParams(location.search).has('failed') } : null;
  });
  const refresh = async () => { await queryClient.invalidateQueries({ queryKey: key }); };

  /** Send a change: go where the answer says, or say what was done and read the page again. */
  const act = async (what: string, form: Record<string, string | string[]> = {}, keepDraft = false): Promise<boolean> => {
    try {
      const answer = await change(name, node, what, form);
      if (answer.href) { location.assign(answer.href); return true; }
      setNotice({ text: answer.said });
      if (answer.view) { setLoaded(answer.view); setVersion((now) => now + 1); return true; }
      await refresh();
      if (!keepDraft) { setLoaded(null); setVersion((now) => now + 1); }
      return true;
    } catch (error) {
      setNotice({ text: failure(error, 'The change could not be made. Try again.'), failed: true });
      return false;
    }
  };

  const view = loaded ?? found.data;
  const model = state.data?.model ?? view?.model;
  const back = view?.kind === 'multimedia' ? `/models?kind=${view.model.engine === 'sdcpp' ? 'image' : 'audio'}` : '/models';
  return (
    <div className="flex flex-col gap-4">
      <nav><a href={back}>Models</a></nav>
      {!view ? (
        found.isError ? <Alert tone="danger" title={failure(found.error, 'The model could not be loaded. Try again.')}><Button onClick={() => void found.refetch()}>Retry loading</Button></Alert>
          : <><PageHeader title={name} /><Skeleton lines={6} /></>
      ) : view.kind === 'multimedia' ? (
        <MediaModel view={view} notice={notice} act={act} preferences={preferences} />
      ) : (
        <LlmModel key={version} view={view} model={model ?? view.model} build={state.data?.build ?? view.build} fileHref={state.data?.file_href ?? view.file_href}
          notice={notice} setNotice={setNotice} act={act} preferences={preferences} loaded={Boolean(loaded)} />
      )}
    </div>
  );
}

function NoticeBox({ notice }: { notice: Notice }) {
  return <div id="model-said" role="status" aria-live="polite">{notice && <Alert tone={notice.failed ? 'danger' : 'success'} title={notice.text} />}</div>;
}

/** A model's state in a few words (model_now.html). */
export function now(model: ModelEntry): ReactNode {
  const on = model.cards?.join(' + ') || 'the CPU';
  const parts: ReactNode[] = [];
  if (model.unavailable) parts.push(<Badge key="state" tone="neutral">node unavailable</Badge>);
  else if (model.size === null || model.size === undefined) parts.push(<Badge key="state" tone="danger">its file is missing</Badge>);
  else if (model.loaded === 'ready') parts.push(<span key="state"><Badge tone="success">loaded</Badge> on {on}</span>);
  else if (model.loaded === 'probing') parts.push(<span key="state">running isolated probe on {on}</span>);
  else if (model.loaded) parts.push(<span key="state">loading onto {on}</span>);
  else parts.push(<Badge key="state" tone="neutral">not loaded</Badge>);
  if (model.stale) parts.push(<span key="stale" className="text-danger">old settings</span>);
  if (model.running) parts.push(<span key="running">{model.running} answering</span>);
  if (model.waiting) parts.push(<span key="waiting">{model.waiting} waiting</span>);
  if (model.context_loaded) parts.push(<span key="context">{model.context_loaded.toLocaleString('en-US')} context</span>);
  return parts.map((part, index) => <span key={index}>{index ? ' · ' : ''}{part}</span>);
}

/** The top of the page: the model's state, when it was last used and its file; it reads itself again every 5 seconds. */
function StateLine({ model, node, fileHref, preferences }: { model: ModelEntry; node: string; fileHref: string; preferences: TimePreferences }) {
  const caps = model.chat_template_caps ?? {};
  const file = String(model.flags.model ?? '');
  return (
    <div id="state" className="text-sm">
      <div className="flex flex-col gap-x-4 md:flex-row md:justify-end">
        <span>{now(model)}</span>
        <span><span className="text-text-muted">Last used</span> {model.last_used ? formatInstant(isoOf(model.last_used), preferences) : 'never'}</span>
        <span className="break-all">{model.size === null || model.size === undefined ? <>{file} <b className="text-danger">its file is missing</b></>
          : <><a href={fileHref}>{file}</a> <span className="text-text-muted">{size(model.size)}</span></>}</span>
      </div>
      {(model.engine ?? 'llama_cpp') === 'llama_cpp' && (
        <p className="m-0 mt-1 text-text-muted">Reasoning effort on {node}:{' '}
          {'reasoning_effort_levels' in caps ? (caps.reasoning_effort_levels?.length ? `${caps.reasoning_effort_levels.join(', ')} (lowest to highest).` : 'The running template reports no distinct levels.')
            : caps.supports_reasoning_effort === false ? 'The running template does not support configurable reasoning effort.'
              : 'Unavailable: requires a running model and an engine that reports template levels.'}
        </p>
      )}
    </div>
  );
}

/** The text model's page: the node matrix, its nodes, presets, file facts and maintenance, with the save bar. */
function LlmModel({ view, model, build, fileHref, notice, setNotice, act, preferences, loaded }: {
  view: LlmView; model: ModelEntry; build?: string | null; fileHref: string; notice: Notice; setNotice: (notice: Notice) => void;
  act: (what: string, form?: Record<string, string | string[]>, keepDraft?: boolean) => Promise<boolean>; preferences: TimePreferences; loaded: boolean;
}) {
  const flags = useMemo(() => loadingFlags(view), [view]);
  const baseline = useMemo(() => initialDraft(view), [view]);
  const [draft, setDraft] = useState<Draft>(baseline);
  const lead = view.columns.find((column) => column.selected) ?? view.columns[0];
  const [visible, setVisible] = useState<Set<string>>(new Set([lead.machine]));
  const [open, setOpen] = useState<GroupKey | null>(loaded ? 'context' : null);
  const [panel, setPanel] = useState<ViewName>('configuration');
  const [onlyDiffer, setOnlyDiffer] = useState(false);
  const [rename, setRename] = useState(view.name);
  const [preset, setPreset] = useState('');
  const [replace, setReplace] = useState(false);
  const [failed, setFailed] = useState(false);
  const [sending, setSending] = useState(false);
  const offline = view.offline.includes(view.node);

  const dirty = loaded || JSON.stringify(draft) !== JSON.stringify(baseline);
  useLeaveWarning(dirty && !sending);
  const shownColumns = view.columns.filter((column) => visible.has(column.machine));
  const top = figures(draft, view, shownColumns);
  const summary = summaries(draft, view, shownColumns);
  const changed = Object.fromEntries(GROUPS.map((group) => [group, JSON.stringify(groupPart(draft, group)) !== JSON.stringify(groupPart(baseline, group))])) as Record<GroupKey, boolean>;

  const editNode = (machine: string, edit: (node: NodeDraft, column: Column) => NodeDraft) => setDraft((now) => {
    const targets = visible.size > 1 && visible.has(machine) ? [...visible] : [machine];
    const nodes = { ...now.nodes };
    for (const target of targets) {
      const column = view.columns.find((one) => one.machine === target);
      if (column) nodes[target] = edit(nodes[target], column);
    }
    return { ...now, nodes };
  });
  const editShared = (edit: (shared: SharedDraft) => SharedDraft) => setDraft((now) => ({ ...now, shared: edit(now.shared) }));
  const addFlag = () => setDraft((now) => ({
    ...now, nodes: Object.fromEntries(Object.entries(now.nodes).map(([machine, one]) => [machine, { ...one, extra: [...one.extra, { flag: '', value: '', suppress: false, present: false }] }])),
  }));
  const pick = (machine: string, on: boolean) => setVisible((now) => {
    const next = new Set(now);
    if (on) next.add(machine); else next.delete(machine);
    return next.size ? next : now;
  });
  const discard = () => {
    if (loaded) { location.reload(); return; }
    setDraft(baseline); setFailed(false);
  };
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const what = submitter?.value || 'save-settings';
    if (what === 'save-preset' && !preset.trim()) { setNotice({ text: 'Give the preset a name.', failed: true }); return; }
    setSending(true);
    const done = await act(what, sent(event.currentTarget), what === 'save-preset');
    setSending(false);
    setFailed(!done);
    if (done && what === 'save-preset') setPanel('presets');
  };
  // A field the browser refuses opens its group, and its node, so it can be seen (model-configuration.js `invalid`).
  const invalid = (event: FormEvent<HTMLFormElement>) => {
    const target = event.target as HTMLElement;
    const group = target.closest<HTMLElement>('[data-model-group]')?.dataset.modelGroup as GroupKey | undefined;
    if (!group) return;
    setOnlyDiffer(false); setPanel('configuration'); setOpen(group);
    const cell = target.closest<HTMLElement>('[data-node]')?.dataset.node;
    if (cell) pick(cell, true);
  };

  const family = model.family ?? view.model.family;
  return (
    <>
      <PageHeader title={view.name} actions={<div className="flex flex-wrap gap-2">
        <ButtonLink href="#model-view-presets" onClick={(event) => { event.preventDefault(); setPanel('presets'); }}>Presets</ButtonLink>
        <ButtonLink href="#model-view-nodes" onClick={(event) => { event.preventDefault(); setPanel('nodes'); }}>Copy or move…</ButtonLink>
      </div>} />
      <StateLine model={model} node={view.node} fileHref={fileHref} preferences={preferences} />
      <NoticeBox notice={notice} />
      <section aria-label="Model configuration" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Figure label="Context window" kpi="context" value={top.context} note={top.contextNote} />
        <Figure label="Requests at once" kpi="requests" value={top.requests} note={top.requestsNote} />
        <Figure label="Placement" kpi="placement" value={top.placement} note={top.placementNote} />
        <Figure label="Model file size" value={model.size === null || model.size === undefined ? 'Unavailable' : size(model.size)} note={`Weights on ${view.node}`} />
      </section>
      <ChoicePills label="Model workspace" value={panel} onChange={setPanel} items={VIEWS.map((one) => ({ ...one, controls: `model-view-${one.value}` }))} />

      <form id="rename" onSubmit={(event) => { event.preventDefault(); void act('rename', { to: rename }); }} />
      <section id="model-view-configuration" aria-label="Configuration" hidden={panel !== 'configuration'} className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-border p-2">
          <strong className="text-sm" id="model-node-label">Editing on</strong>
          <div role="group" aria-labelledby="model-node-label" className="flex flex-wrap gap-1">
            {view.columns.map((column) => (
              <label key={column.machine} className={cn('inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-1 text-sm',
                visible.has(column.machine) ? 'border-transparent bg-highlight-soft text-highlight' : 'border-border text-text-muted')}>
                <input type="checkbox" className="sr-only" value={column.machine} data-model-node checked={visible.has(column.machine)} onChange={(event) => pick(column.machine, event.target.checked)} />
                {column.machine}{column.state !== 'ready' && <small className="text-text-muted"> {stateWords(column.state)}</small>}
              </label>
            ))}
          </div>
          <span className="text-sm text-text-muted md:ml-auto" data-model-scope-note>
            Node settings: {[...visible].join(', ')} · shared settings: all copies · applies on next load.{visible.size > 1 ? ' Edits apply to all selected nodes.' : ''}
          </span>
          {view.columns.length > 1 && (
            <label className="inline-flex items-center gap-1 text-sm"><input type="checkbox" role="switch" className="size-4 accent-highlight" data-matrix-differences checked={onlyDiffer}
              onChange={(event) => setOnlyDiffer(event.target.checked)} />Only rows that differ</label>
          )}
        </div>
        {family && (
          <Alert tone="info" title={family.label} data-model-family={family.architecture}>
            {family.why}{' '}
            {family.flags && Object.keys(family.flags).length > 0 && <>Added at launch: {Object.entries(family.flags).map(([flag, value], index, all) => (
              <span key={flag}><code>--{flag} {Array.isArray(value) ? value.join(',') : String(value)}</code>{index < all.length - 1 ? ', ' : ''}</span>))}. Set a flag below to replace it. </>}
            Recommended sampling is in <button type="button" className="text-link underline" onClick={() => setPanel('presets')}>Presets</button>.
          </Alert>
        )}
        <form id="model-settings" data-model-settings noValidate={false} onSubmit={(event) => void submit(event)} onInvalidCapture={invalid}>
          <input type="hidden" name="engine" value={view.engine.id} />
          <Matrix view={view} draft={draft} visible={visible} onlyDiffer={onlyDiffer} editNode={editNode} editShared={editShared} open={open} setOpen={setOpen}
            changed={changed} summary={summary} flags={flags} rename={rename} onRename={setRename} addFlag={addFlag} />
        </form>
      </section>
      <section id="model-view-nodes" aria-label="Compute nodes" hidden={panel !== 'nodes'}>
        <Nodes view={view} act={act} offline={view.offline} />
      </section>
      <section id="model-view-presets" aria-label="Presets" hidden={panel !== 'presets'}>
        <Presets view={view} act={act} offline={offline} />
      </section>
      <section id="model-view-facts" aria-label="File facts and benchmarks" hidden={panel !== 'facts'} className="flex flex-col gap-4">
        <Card title="File facts" actions={
          <Button variant="secondary" disabled={!view.measure.nodes.length || view.measure.busy || offline} onClick={() => void act('measure', {}, true)}
            title={view.measure.busy ? 'Measuring is under way; see the Models list.' : !view.measure.nodes.length ? 'Every copy has its memory measured at its minimum and maximum context.'
              : `Loads it in turn at its minimum and maximum context on ${view.measure.nodes.join(', ')}, unloading idle models as needed. A live request pauses measuring.`}>Measure memory</Button>}>
          <FileFacts view={view} model={model} />
          <dl className="grid gap-x-4 gap-y-1 text-sm md:grid-cols-label-12rem-fr">
            <dt className="text-text-muted">Fingerprint</dt>
            <dd className="m-0 break-all">{view.model.fingerprint ? <a href={`/fingerprints?start=${view.model.fingerprint}`}><code>{view.model.fingerprint}</code></a> : 'Not available'}</dd>
            {view.model.sha256 && <><dt className="text-text-muted">File SHA-256</dt><dd className="m-0 break-all"><code>{view.model.sha256}</code></dd></>}
            {build && view.engine.id === 'llama_cpp' && <><dt className="text-text-muted">llama-server</dt><dd className="m-0">{build}</dd></>}
          </dl>
        </Card>
        <Benchmarks scores={view.scores} preferences={preferences} />
      </section>
      <section id="model-view-maintenance" aria-label="Maintenance" hidden={panel !== 'maintenance'}>
        <Card title="Danger zone">
          {view.model.measurements?.length ? (
            <div className="mb-3"><TwoClickButton label="Forget measurements" confirm="Are you sure?" ariaLabel="Forget measurements" variant="danger" disabled={offline}
              onConfirm={() => void act('forget-measure', {}, true)} /></div>
          ) : null}
          <p className="text-sm text-text-muted">It stops being offered at once. Requests already being answered or waiting for it are completed, and then it is unloaded. Its file is left where it is.</p>
          <TwoClickButton label="Remove" confirm="Are you sure?" ariaLabel={`Remove ${view.name}`} variant="danger" disabled={offline} onConfirm={() => void act('remove')} />
        </Card>
      </section>

      <div className={cn('sticky bottom-0 z-10 flex flex-wrap items-center gap-2 rounded-md border border-border bg-surface p-2 shadow-sm', dirty && 'border-highlight')}>
        <Button type="submit" form="model-settings" name="do" value="save-settings" disabled={offline || sending} title={offline ? `${view.node} is unavailable` : undefined}>Save</Button>
        <Button type="button" variant="secondary" disabled={!dirty} data-model-discard onClick={discard}>Discard changes</Button>
        <span className="text-sm text-text-muted" data-model-dirty role="status" aria-live="polite">
          {failed ? 'Save failed. Your draft is kept; review the error above.' : dirty ? 'Unsaved changes · applies on next load' : 'No unsaved changes.'}
        </span>
        <div className="flex flex-wrap items-center gap-2 md:ml-auto">
          <div className="flex gap-1">
            <Input form="model-settings" id="preset-name" name="preset" maxLength={80} placeholder="Preset name" aria-label="Preset name" className="h-8 text-sm" value={preset}
              onChange={(event) => setPreset(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return;
                event.preventDefault();
                const form = document.getElementById('model-settings') as HTMLFormElement;
                form.requestSubmit(document.getElementById('save-preset') as HTMLButtonElement);
              }} />
            <Button type="submit" form="model-settings" id="save-preset" name="do" value="save-preset" variant="secondary" disabled={offline || sending}>Save preset</Button>
          </div>
          <label className="inline-flex items-center gap-1 text-sm"><input form="model-settings" id="replace-preset" type="checkbox" className="size-4 accent-highlight" name="replace" value="on"
            checked={replace} onChange={(event) => setReplace(event.target.checked)} />Replace</label>
        </div>
      </div>
    </>
  );
}

/** One figure at the top of the page, with a line under it saying what it counts. */
function Figure({ label, value, note, kpi }: { label: string; value: string; note: string; kpi?: string }) {
  return (
    <div className="flex flex-col gap-1">
      <StatTile label={label} value={<span data-model-kpi={kpi}>{value}</span>} />
      <p className="m-0 px-1 text-xs text-text-muted" data-model-kpi-note={kpi}>{note}</p>
    </div>
  );
}

/** What the model file says about itself, and the memory its copy measured (what the Jinja file_says.html drew). */
function FileFacts({ view, model }: { view: LlmView; model: ModelEntry }) {
  const told = view.told;
  const facts = told?.facts ?? {};
  const said = (value: unknown) => (value ? String(value) : 'not said');
  const rows: [string, ReactNode][] = told ? [
    ...(facts.conversion ? [['Conversion', `${String(facts.conversion)}${facts.parity?.reason ? ` · ${facts.parity.reason}` : ''}`] as [string, ReactNode]] : []),
    ['Name', said(facts.name)], ['Size', said(facts.size_label)], ['Built as', said(facts.architecture)], ['Layers', said(facts.layers)],
    ['Trained context', facts.trained_context ? facts.trained_context.toLocaleString('en-US') : 'not said'], ['Licence', said(facts.license)],
    ...(facts.decision_type ? [['Classifier', `${String(facts.decision_type)} · systemone ${facts.systemone ? 'available' : 'missing'}`],
      ['Head token budget', String(facts.decision_max_head_tokens ?? '') || 'Runtime default']] as [string, ReactNode][] : []),
    ['Chat template', facts.chat_template ? 'yes' : 'none'], ['Tool calls', facts.takes_tools ? 'its template handles them' : 'its template does not mention them'],
    ['Thinking', facts.thinking_switch ? 'has a switch (enable_thinking)' : 'no switch in its template'],
  ] : [];
  const ctx = model.flags['ctx-size'];
  for (const [which, context] of [['min', model.min_context ?? ctx], ['max', ctx]] as const) {
    const point = (model.measurements ?? []).find((one) => one.context === context);
    rows.push([`Memory at ${which}`, point?.mib?.length ? <>{point.mib.map((mib) => memoryMib(mib)).join(' + ')} <small className="text-text-muted">at {typeof context === 'number' ? context.toLocaleString('en-US') : String(context)} tokens</small></>
      : point ? <span className="text-danger">load failed: {point.error}</span> : <span className="text-text-muted">not measured yet</span>]);
  }
  const entries = Object.entries(told?.metadata ?? {});
  return (
    <div className="mb-3">
      {!told && <p className="text-danger">{view.unread || 'The file could not be read.'}</p>}
      <dl className="grid gap-x-4 gap-y-1 text-sm md:grid-cols-model-configuration-1">
        {rows.map(([term, value]) => <div key={term} className="contents"><dt className="text-text-muted">{term}</dt><dd className="m-0">{value}</dd></div>)}
      </dl>
      {told && (
        <details id="file-metadata" className="mt-2">
          <summary className="cursor-pointer">Everything it says, {entries.length} entries</summary>
          <div className="overflow-x-auto"><table id="metadata" className="w-full text-sm">
            <thead><tr><th scope="col" className="p-1 text-left">Name</th><th scope="col" className="p-1 text-left">Value</th></tr></thead>
            <tbody>{entries.map(([key, value]) => <tr key={key} className="align-top"><td className="p-1"><code>{key}</code></td><td className="break-all p-1">{value}</td></tr>)}</tbody>
          </table></div>
        </details>
      )}
    </div>
  );
}

/** One model's figures on one benchmark, under a choice of every benchmark it can run (model_benchmark.html). */
function Benchmarks({ scores, preferences, note }: { scores: Scores; preferences: TimePreferences; note?: string }) {
  const [asked, setAsked] = useAddressState('benchmark', '');
  const ids = scores.benchmarks.map((bench) => bench.id);
  const chosen = ids.includes(asked) ? asked : scores.chosen;
  const bench = scores.benchmarks.find((one) => one.id === chosen);
  const result = scores.results[chosen];
  const cells: [string, string, string][] = bench ? [['', 'Score', bench.score_unit], ...bench.kpis] : [];
  const pairs: [string, string, string][][] = [];
  for (let index = 0; index < cells.length; index += 2) pairs.push(cells.slice(index, index + 2));
  return (
    <Card title="Benchmark results">
      <div id="benchmark">
        {note && <p className="text-sm text-text-muted">{note}</p>}
        {scores.unscored ? <p className="m-0 text-text-muted">The results could not be had. {scores.unscored}</p> : (
          <>
            <Pills label="Model benchmark" items={scores.benchmarks.map((one) => ({
              label: <span className={cn(one.id !== chosen && !(one.id in scores.results) && 'text-text-muted')}>{one.name}</span>,
              href: `?${new URLSearchParams({ ...Object.fromEntries(new URLSearchParams(location.search)), benchmark: one.id })}`, current: one.id === chosen, go: () => setAsked(one.id),
            }))} />
            {!result ? <p className="m-0 mt-3 text-text-muted">No completed saved run. <a href={`/benchmarks/runs?benchmark=${chosen}`}>Set up a run</a></p> : (
              <div className="mt-3">
                {result.current_fingerprint === false && (
                  <p className="text-sm text-text-muted"><strong>Settings changed.</strong> This saved result remains available for its recorded configuration{result.context_size ? ` (configured context: ${result.context_size} tokens)` : ''}. It has not been rerun.</p>
                )}
                <table className="mb-2 w-full text-sm"><tbody>
                  {pairs.map((pair, row) => (
                    <tr key={row}>{pair.map(([metric, label, unit]) => (
                      <FragmentCells key={label} label={label} unit={unit}
                        value={<>{number(metric ? result.metrics[metric] : result.score, unit)}{!metric && result.rerun?.length ? <span title={`Rerun recommended: ${result.rerun.join(', ')}`}>*</span> : null}</>} />
                    ))}{pair.length === 1 && <><th className="w-1/4" /><td className="w-1/4" /></>}</tr>
                  ))}
                </tbody></table>
                <a className="text-sm" href={`/benchmarks/run/${result.id}`}>Run of {formatInstant(isoOf(result.ended), preferences)}</a>
              </div>
            )}
          </>
        )}
      </div>
    </Card>
  );
}

function FragmentCells({ label, unit, value }: { label: string; unit: string; value: ReactNode }) {
  return (
    <>
      <th scope="row" className="w-1/4 p-1 text-left font-normal text-text-muted">{label} <small>{unit}</small></th>
      <td className="w-1/4 p-1">{value}</td>
    </>
  );
}

/** Enable and disable each copy, and copy or move the model to another node (the Compute nodes view). */
function Nodes({ view, act, offline }: { view: LlmView; act: (what: string, form?: Record<string, string | string[]>, keepDraft?: boolean) => Promise<boolean>; offline: string[] }) {
  return (
    <Card title="Compute nodes">
      <p className="text-sm text-text-muted">Enabled copies can answer requests. Disabling keeps their settings and files.</p>
      <div className="overflow-x-auto"><table className="w-full text-sm" aria-label="Compute nodes for this model">
        <thead><tr>{['Node', 'Local model', 'State', 'Offered', 'Actions'].map((head) => <th key={head} scope="col" className="p-2 text-left">{head}</th>)}</tr></thead>
        <tbody>{view.columns.map((column) => (
          <tr key={column.machine} className="border-t border-border">
            <th scope="row" className="p-2 text-left"><a href={column.link}>{column.machine}</a></th>
            <td className="p-2"><code>{column.name}</code></td>
            <td className="p-2">{stateWords(column.state)}</td>
            <td className="p-2">{column.enabled ? 'Enabled' : 'Disabled'}</td>
            <td className="p-2">{column.model_id && (
              <TwoClickButton label={column.enabled ? 'Disable' : 'Enable'} confirm="Are you sure?" ariaLabel={`${column.enabled ? 'Disable' : 'Enable'} on ${column.machine}`}
                variant={column.enabled ? 'danger' : 'secondary'} disabled={offline.includes(column.machine)}
                onConfirm={() => void act(column.enabled ? 'location-disable' : 'location-enable', { machine: column.machine, model_id: column.model_id ?? '' }, true)} />
            )}</td>
          </tr>
        ))}</tbody>
      </table></div>
      <Transfer view={view} act={act} offline={offline.includes(view.node)} />
    </Card>
  );
}

function Transfer({ view, act, offline }: { view: LlmView; act: (what: string, form?: Record<string, string | string[]>) => Promise<boolean>; offline: boolean }) {
  const [move, setMove] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);
  const [device, setDevice] = useState('gpu');
  const toggle = (name: string, on: boolean) => setChosen((now) => (on ? (move ? [name] : [...now, name]) : now.filter((one) => one !== name)));
  const problem = !chosen.length ? 'Choose a node.' : move && chosen.length > 1 ? 'A move takes the model to one node.' : '';
  return (
    <form id="copy-model" data-model-transfer className="mt-4 flex flex-col gap-3 border-t border-border pt-4" aria-labelledby="copy-model-title"
      onSubmit={(event) => { event.preventDefault(); void act('location-add', { transfer: move ? 'move' : 'copy', machine: chosen, device }); }}>
      <div className="flex items-baseline justify-between"><h3 id="copy-model-title" className="m-0 text-base font-semibold">Copy or move</h3><span className="text-sm text-text-muted">From {view.node}</span></div>
      {view.targets.length ? (
        <>
          <ChoicePills label="Action" value={move ? 'move' : 'copy'} onChange={(value) => { setMove(value === 'move'); if (value === 'move') setChosen((now) => now.slice(0, 1)); }}
            items={[{ value: 'copy', label: 'Copy' }, { value: 'move', label: 'Move' }]} />
          <fieldset><legend className="text-sm font-semibold">To</legend><div className="flex flex-wrap gap-3">
            {view.targets.map((one, index) => (
              <label key={one.name} className="inline-flex items-center gap-1 text-sm">
                <input type="checkbox" className="size-4 accent-highlight" name="machine" value={one.name} data-transfer-target checked={chosen.includes(one.name)}
                  ref={index === 0 ? (box) => box?.setCustomValidity(problem) : undefined} onChange={(event) => toggle(one.name, event.target.checked)} />
                {one.name} · {stateWords(one.state)}
              </label>
            ))}
          </div></fieldset>
          <div className="flex flex-wrap items-end gap-3">
            <div><label htmlFor="add-device" className="block text-sm font-semibold">Device on destination</label>
              <NativeSelect id="add-device" name="device" value={device} onChange={(event) => setDevice(event.target.value)}
                choices={[{ value: 'gpu', label: 'GPU · automatic' }, ...(view.model.engine !== 'strata' ? [{ value: 'cpu', label: 'CPU' }] : [])]} /></div>
            <Button type="submit" variant="secondary" data-transfer-submit disabled={offline}>{move ? 'Move' : 'Copy'} to {chosen.length > 1 ? `${chosen.length} nodes` : 'node'}</Button>
          </div>
          <p className="m-0 text-sm text-text-muted" data-transfer-note>Copy places the complete model bundle after cache space and hashes are checked, with this model's shared settings. Move does the same to one node, then removes the copy on {view.node} once the new one is verified; if anything fails, the original stays.</p>
        </>
      ) : <p className="m-0 text-sm text-text-muted">Every compute node already has a copy of this model.</p>}
    </form>
  );
}

/** Saved and built-in presets: load one into the draft, delete a saved one, or undo the last change (model_setup.html). */
function Presets({ view, act, offline }: { view: LlmView; act: (what: string, form?: Record<string, string | string[]>, keepDraft?: boolean) => Promise<boolean>; offline: boolean }) {
  const { setup } = view;
  const group = setup.preset_group ?? {};
  return (
    <Card title="Model presets">
      <p className="m-0 mb-1 text-sm text-text-muted">Save and reuse settings across compatible versions of this model.</p>
      <details className="mb-2 text-sm"><summary className="cursor-pointer text-text-muted">More</summary>
        <p className="text-text-muted">Shared presets for {group.name || view.name}. Models with the same GGUF name, architecture and parameter size share these settings across quants; incomplete metadata shares only the same file. Built-in presets come with the file's architecture; they change only the flags they name, and a saved preset of the same name replaces one. The target keeps its model file, projector and adapters. Replacing or deleting a shared preset affects every model in this group. Presets marked Same file only or This entry only keep that narrower scope. Loading a preset fills in the settings; Save applies them.</p>
      </details>
      {setup.why && <p className="text-warning">{setup.why}</p>}
      <div className="overflow-x-auto"><table className="w-full text-sm" aria-label="Model presets">
        <thead><tr>{['Preset', 'Context', 'Actions'].map((head) => <th key={head} scope="col" className="p-2 text-left">{head}</th>)}</tr></thead>
        <tbody>
          {setup.presets.map((one) => (
            <tr key={one.name} className="border-t border-border">
              <th scope="row" className="p-2 text-left">{one.name}
                {one.builtin ? <small className="block font-normal text-text-muted">Built in · {one.why}</small>
                  : one.scope && one.scope !== group.key ? <small className="block font-normal text-text-muted">{one.scope.startsWith('entry:') ? 'This entry only' : 'Same file only'}</small> : null}</th>
              <td className="p-2">{shown(one.configuration.settings.flags['ctx-size'] ?? '')}</td>
              <td className="p-2"><div className="flex flex-wrap gap-1">
                <Button variant="secondary" disabled={offline} onClick={() => void act('load-preset', { preset: one.name })}>Load preset</Button>
                {!one.builtin && <TwoClickButton label="Delete preset" confirm="Are you sure?" ariaLabel="Delete preset" variant="danger" disabled={offline}
                  onConfirm={() => void act('delete-preset', { preset: one.name }, true)} />}
              </div></td>
            </tr>
          ))}
          {!setup.presets.length && <tr><td colSpan={3} className="p-2 text-text-muted">No saved presets. Name the current settings in the save bar and select Save preset.</td></tr>}
        </tbody>
      </table></div>
      {setup.can_undo && setup.undo ? (
        <TwoClickButton label="Undo last change" confirm="Are you sure?" ariaLabel="Undo last change" disabled={offline} onConfirm={() => void act('undo', { undo: setup.undo?.receipt ?? '' })} />
      ) : setup.undo ? <p className="m-0 text-sm text-text-muted">The model was edited after its last saved change. That undo cannot overwrite these settings.</p> : null}
    </Card>
  );
}

function Values({ items }: { items: Record<string, unknown> }) {
  const entries = Object.entries(items).sort(([a], [b]) => a.localeCompare(b));
  if (!entries.length) return <p className="m-0 text-text-muted">Runtime defaults</p>;
  return (
    <dl className="grid gap-x-4 gap-y-1 text-sm md:grid-cols-2">
      {entries.map(([key, value]) => (
        <div key={key} className="contents">
          <dt className="text-text-muted">{key.replace(/_/g, ' ').replace(/^./, (first) => first.toUpperCase())}</dt>
          <dd className="m-0 break-words">{value && typeof value === 'object' && !Array.isArray(value) ? <Values items={value as Record<string, unknown>} />
            : typeof value === 'boolean' ? (value ? 'On' : 'Off') : Array.isArray(value) ? value.join(', ') || '—' : value === null || value === undefined || value === '' ? '—' : String(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** An image or audio model: its profile on this node, read only (its studio edits it), its compute locations and removal. */
function MediaModel({ view, notice, act, preferences }: {
  view: MediaView; notice: Notice; act: (what: string, form?: Record<string, string | string[]>, keepDraft?: boolean) => Promise<boolean>; preferences: TimePreferences;
}) {
  const studio = view.model.engine === 'sdcpp' ? '/models/images' : '/models/audio';
  const profile = view.profile;
  const gpus = view.model.gpus;
  const offline = view.offline.includes(view.node);
  const [target, setTarget] = useState(view.targets[0]?.name ?? '');
  const [device, setDevice] = useState('gpu');
  const places = view.model.locations?.length ? view.model.locations
    : [{ machine: view.node, name: view.name, flags: view.model.flags, gpus: view.model.gpus, enabled: true, model_id: undefined }];
  return (
    <>
      <PageHeader title={view.name} description={`Review this model and its settings on ${view.node}.`}
        actions={<a className="inline-flex h-9 items-center rounded-md bg-highlight px-3 font-semibold text-on-highlight no-underline" href={`${studio}?${new URLSearchParams({ node: view.node, model: view.name })}`}>Edit settings</a>} />
      <NoticeBox notice={notice} />
      <Card title="Settings">
        <nav className="mb-3 flex flex-wrap gap-2" aria-label="Configure node"><span className="text-text-muted">Viewing {view.node}</span>
          {(view.model.locations ?? []).map((place) => <a key={place.machine} className="rounded-full border border-border px-2 text-sm no-underline" href={`/models/${encodeURIComponent(place.name)}?node=${encodeURIComponent(place.machine)}`}>{place.machine}</a>)}
        </nav>
        <div className="grid gap-4 md:grid-cols-2">
          <section aria-label="Model"><h3 className="text-base font-semibold">Model <small className="font-normal text-text-muted">All nodes</small></h3>
            <p className="m-0"><span className="text-text-muted">Family</span> {String(profile.family ?? '')}</p>
            {profile.kind && <p className="m-0"><span className="text-text-muted">Kind</span> {String(profile.kind).replace(/^./, (first) => first.toUpperCase())}</p>}
            <p className="m-0 break-all"><span className="text-text-muted">File</span> {String(view.model.flags.model ?? '')}</p>
            {profile.components && <Values items={profile.components} />}
            {profile.files?.length ? <><span className="text-sm font-semibold">Companion files</span><ul className="break-all text-sm">{profile.files.map((file) => <li key={file}>{file}</li>)}</ul></> : null}
          </section>
          <section aria-label="Hardware"><h3 className="text-base font-semibold">Hardware <small className="font-normal text-text-muted">This node</small></h3>
            <p className="m-0"><span className="text-text-muted">Placement</span> {gpus === 0 ? 'CPU only' : Array.isArray(gpus) ? gpus.join(', ') : 'Automatic GPU'}</p>
            <p className="m-0"><span className="text-text-muted">Keep GPUs to itself</span> {view.model.alone ? 'On' : 'Off'}</p>
            <p className="m-0"><span className="text-text-muted">Host RAM budget</span> {count(profile.host_ram_mib)} MiB</p>
            {profile.split_mode && <p className="m-0"><span className="text-text-muted">Split mode</span> {String(profile.split_mode).replace(/^./, (first) => first.toUpperCase())}</p>}
          </section>
          <section aria-label="Generation defaults" className="md:col-span-2"><h3 className="text-base font-semibold">Generation defaults <small className="font-normal text-text-muted">All nodes</small></h3>
            <Values items={view.global_options} /></section>
        </div>
      </Card>
      <Card title="Compute locations">
        <p className="text-text-muted">The gateway may place this model on any enabled node. Disabling a location keeps its model configuration and file in place.</p>
        <div className="overflow-x-auto"><table className="w-full text-sm">
          <thead><tr>{['Node', 'Local model', 'Model file', 'Device / context / parallel', 'Placement'].map((head) => <th key={head} scope="col" className="p-2 text-left">{head}</th>)}</tr></thead>
          <tbody>{places.map((place) => {
            const enabled = place.enabled ?? true;
            return (
              <tr key={place.machine} className="border-t border-border">
                <td className="p-2"><strong>{place.machine}</strong></td>
                <td className="p-2"><a href={`/models/${encodeURIComponent(place.name)}?node=${encodeURIComponent(place.machine)}`}><code>{place.name}</code></a></td>
                <td className="break-all p-2"><code>{String(place.flags.model ?? '')}</code></td>
                <td className="p-2">{place.gpus === 0 ? 'CPU' : shown(place.gpus ?? 'default')} · {String(place.flags['ctx-size'] || 'N/A')} · {String(place.flags.parallel ?? 1)}</td>
                <td className="p-2"><div className="flex items-center gap-2"><Badge tone={enabled ? 'success' : 'neutral'}>{enabled ? 'Enabled' : 'Disabled'}</Badge>
                  {place.model_id && <TwoClickButton label={enabled ? 'Disable' : 'Enable'} confirm="Are you sure?" ariaLabel={`${enabled ? 'Disable' : 'Enable'} on ${place.machine}`}
                    variant={enabled ? 'danger' : 'secondary'} disabled={view.offline.includes(place.machine)}
                    onConfirm={() => void act(enabled ? 'location-disable' : 'location-enable', { machine: place.machine, model_id: place.model_id ?? '' })} />}</div></td>
              </tr>
            );
          })}</tbody>
        </table></div>
        <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(event) => { event.preventDefault(); void act('location-add', { machine: target, device }); }}>
          <div><label htmlFor="add-node" className="block text-sm font-semibold">Add model to node</label>
            <NativeSelect id="add-node" name="machine" required value={target} onChange={(event) => setTarget(event.target.value)}
              choices={view.targets.map((one) => ({ value: one.name, label: `${one.name} · ${one.state}` }))} /></div>
          <div><label htmlFor="add-device" className="block text-sm font-semibold">Device on destination</label>
            <NativeSelect id="add-device" name="device" value={device} onChange={(event) => setDevice(event.target.value)} choices={[{ value: 'gpu', label: 'GPU · automatic' }, { value: 'cpu', label: 'CPU' }]} /></div>
          <Button type="submit" variant="secondary" disabled={!target || offline}>Add to node</Button>
        </form>
        <p className="m-0 mt-2 text-sm text-text-muted">Copies the complete model bundle after cache space and hashes are checked. Configure context, parallel requests and loading flags separately on each node.</p>
      </Card>
      <Benchmarks scores={view.scores} preferences={preferences} note="Load-time measurements only." />
      {view.may_manage && (
        <Card title="Danger zone">
          <p className="text-sm text-text-muted">Removes this model's configuration on {view.node}. It stops being offered at once; requests already being answered or waiting for it are completed, and then it is unloaded. Its files are left where they are.</p>
          <TwoClickButton label="Remove" confirm="Are you sure?" ariaLabel={`Remove ${view.name}`} variant="danger" disabled={offline}
            onConfirm={() => void act('remove', { engine: view.model.engine ?? '' })} />
        </Card>
      )}
    </>
  );
}
