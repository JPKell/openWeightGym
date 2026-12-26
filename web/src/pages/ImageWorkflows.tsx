import { apiFetch } from '@jpkell/auth-client';
import { Alert, Badge, Button, cn, Input, PageHeader } from '@jpkell/ui';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { shellQuery } from '../api';
import { NativeSelect } from '../components/NativeSelect';
import { TwoClickButton } from '../components/TwoClickButton';
import { formatInstant } from '../time';
import { Editor, type Asset, type View } from './image-workflows/Editor';
import * as G from './image-workflows/graph';
import type { Catalogue, Graph, Model, Upscaler } from './image-workflows/graph';

interface Version { version: number; published?: boolean; updated?: number; document: Graph }
interface Saved { id: string; version: number; published?: number; document: Graph; problems?: G.Problem[] }
interface Library { workflows: Saved[]; templates?: Graph[]; catalogue: Catalogue; upscalers?: Upscaler[] | null; models?: Model[]; can_manage: boolean }
/** A workflow in the chooser: saved, a draft not saved yet, or a read-only sample. */
interface Entry {
  key: string; kind: 'saved' | 'draft' | 'template'; id?: string; version?: number; published?: number; graph: Graph; problems?: G.Problem[];
  dirty: boolean; versions?: Version[] | null;
}
interface Step { state: 'waiting' | 'running' | 'done' | 'failed'; status: string; value: number }
interface Output { asset_id: string; output: string; seed?: number | null; width: number; height: number }
interface RunState {
  status: string; error?: string; outputs?: Output[]; steps?: Record<string, { step: string; state: string; width?: number; height?: number; node?: string }>;
  events?: { type: string; step?: string; step_index?: number; total_steps?: number; stage?: string }[];
}
interface Run { id: string | null; order: string[]; titles: Record<string, string>; steps: Record<string, Step>; outputs: Output[] }

const mirrorwall = <T,>(path: string, init?: { method?: string; json?: unknown }) => apiFetch<T>(`/mirrorwall-api/${path}`, init);
const clone = G.clone;
// Callers keep the API name a workflow was first saved under; renaming it changes only its title (QA-079).
const apiName = (one: Entry) => String(one.graph.api_name || G.slug(one.graph.name));
const savedEntry = (row: Saved): Entry => ({ key: `saved:${row.id}`, kind: 'saved', id: row.id, version: row.version, published: row.published,
  graph: clone(row.document), problems: row.problems ?? [], dirty: false });
const narrow = () => window.matchMedia('(max-width: 700px)').matches;
/** A test run that is starting or running (its id is '' until the server answers, null once it ends). */
const live = (one: Run | null) => Boolean(one) && one!.id !== null;

/**
 * Models → Image workflows: the Stage lanes editor over `/mirrorwall-api/graphs`. Saved workflows,
 * unsaved drafts and read-only samples share one chooser; drafts stay in page memory across switches.
 * Saves make versions; Publish chooses the one callers run; a test run (`graphs/ID/run`, or
 * `graphs/draft/run` with unsaved changes) shows each step and its saved outputs.
 */
export function ImageWorkflows() {
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const library = useRef<Library | null>(null);
  const models = useRef<Model[]>([]);
  const entries = useRef<Entry[]>([]);
  const current = useRef(-1);
  const drafts = useRef(0);
  const [, setTick] = useState(0);
  const render = () => setTick((value) => value + 1);
  const [loaded, setLoaded] = useState('');
  const [assets, setAssets] = useState<Asset[]>([]);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [message, setMessage] = useState({ text: 'Loading workflows…', problem: false });
  const [run, setRun] = useState<Run | null>(null);
  const runRef = useRef<Run | null>(null);
  const timer = useRef(0);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [language, setLanguage] = useState<'curl' | 'python'>('curl');

  const say = (text: string, problem = false) => setMessage({ text, problem });
  const entry = (): Entry | undefined => entries.current[current.current];
  const updateRun = (next: Run | null) => { runRef.current = next; setRun(next); };

  /** Read the library; unsaved drafts and edited saved workflows stay as they are. */
  const load = async (prefer: string | null = null) => {
    const found = await mirrorwall<Library>('graphs');
    library.current = found;
    models.current = (found.models ?? []).map((one) => ({ id: one.id, label: one.id, family: one.family, control: Boolean(one.control), exclusive: one.exclusive !== false }));
    const kept = new Map(entries.current.filter((one) => one.dirty || one.kind === 'draft').map((one) => [one.key, one]));
    const next = found.workflows.map((row) => {
      const before = kept.get(`saved:${row.id}`);
      return before ? { ...before, version: row.version, published: row.published, problems: row.problems ?? [] } : savedEntry(row);
    });
    entries.current.filter((one) => one.kind === 'draft').forEach((one) => next.push(one));
    (found.templates ?? []).forEach((graph, index) => next.push(kept.get(`template:${index}`) ?? { key: `template:${index}`, kind: 'template', graph: clone(graph), dirty: false }));
    const key = prefer ?? entry()?.key;
    entries.current = next;
    return Math.max(0, next.findIndex((one) => one.key === key));
  };

  const versions = async (one: Entry) => {
    if (one.kind !== 'saved' || one.versions) return;
    try { one.versions = (await mirrorwall<{ versions: Version[] }>(`graphs/${encodeURIComponent(one.id!)}`)).versions; } catch (error) { one.versions = []; say((error as Error).message, true); }
    render();
  };

  const open = (index: number, { quiet = false } = {}) => {
    current.current = index;
    const one = entry();
    if (!one) return;
    setLoaded(`${one.key}#${Date.now()}`);
    if (!live(runRef.current)) updateRun(null);
    if (!quiet) say(one.kind === 'template' ? 'Samples are read-only templates. Saving creates your own copy.' : '');
    const address = new URL(location.href);
    if (one.kind === 'saved') address.searchParams.set('workflow', one.id!); else address.searchParams.delete('workflow');
    address.searchParams.delete('preset');
    history.replaceState(history.state, '', address);
    render();
    void versions(one);
  };

  const addDraft = (graph: Graph, text: string) => {
    delete graph.api_name;  // a new workflow is named for callers by its own name, as the server names it on its first save
    drafts.current += 1;
    entries.current.push({ key: `draft:${drafts.current}`, kind: 'draft', graph, dirty: true });
    open(entries.current.length - 1, { quiet: true }); say(text);
  };

  /** A new workflow starts with the usual steps, connected automatically. */
  const blank = () => {
    const graph: Graph = { schema: 1, name: 'Untitled workflow', summary: '', family: '', media: 'image', nodes: [], links: [] };
    const catalogue = library.current!.catalogue, list = models.current;
    G.add(graph, catalogue, 'prompt', { models: list });
    G.add(graph, catalogue, 'model', { values: { model: list[0]?.id ?? '' }, models: list });
    G.add(graph, catalogue, 'seed', { models: list }); G.add(graph, catalogue, 'size', { models: list });
    const values: Record<string, unknown> = { ...(list[0] ? catalogue.defaults[list[0].family ?? ''] ?? {} : {}) };
    delete values.basis;
    G.add(graph, catalogue, 'sampler', { values, models: list }); G.add(graph, catalogue, 'output', { values: { label: 'Final' }, models: list });
    return graph;
  };

  const act = async (work: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true);
    try { await work(); } catch (error) { say((error as Error).message, true); } finally { busyRef.current = false; setBusy(false); }
  };
  const documentOf = (one: Entry) => { const document: Graph = { ...clone(one.graph), name: one.graph.name, summary: one.graph.summary ?? '' }; delete document.id; return document; };

  const save = async () => {
    const one = entry()!;
    const row = await mirrorwall<Saved>('graphs', { method: 'POST', json: one.kind === 'saved' ? { id: one.id, version: one.version, document: documentOf(one) } : { document: documentOf(one) } });
    // A saved draft leaves the drafts; an edited sample returns to its shipped state when the library reloads.
    if (one.kind === 'draft') entries.current.splice(current.current, 1); else one.dirty = false;
    open(await load(`saved:${row.id}`), { quiet: true });
    const errors = (row.problems ?? []).filter((problem) => problem.level === 'error').length;
    say(`Saved version ${row.version}.` + (errors ? ` Fix ${errors} problem${errors === 1 ? '' : 's'} before publishing.`
      : row.published ? ` Callers still run version ${row.published} until you publish this one.` : ' Publish it when callers should use it.'));
  };
  const publish = async (version: number) => {
    const one = entry()!;
    if (one.dirty && version) throw new Error('Save your changes as a version before publishing.');
    const row = await mirrorwall<{ published: number }>(`graphs/${encodeURIComponent(one.id!)}/publish`, { method: 'POST', json: { version, expected_version: one.version } });
    one.published = row.published; one.versions = null;
    open(await load(one.key), { quiet: true });
    say(version ? `Published version ${version}. Callers who may use every model it uses can run workflow:${apiName(one)}.` : 'Unpublished. Only workflow managers can see it.');
  };
  const remove = async () => {
    const one = entry()!;
    await mirrorwall(`graphs/${encodeURIComponent(one.id!)}?version=${one.version}`, { method: 'DELETE' });
    entries.current.splice(current.current, 1);
    open(await load(entries.current[0]?.key ?? null), { quiet: true });
    say(`Deleted “${one.graph.name}”. Images and job records it produced stay available.`);
  };

  // ---- Test runs ----
  const runInputs = (graph: Graph) => {
    const rows: { key: string; label: string; field: G.Field; value: unknown }[] = [];
    for (const node of graph.nodes) {
      const definition = G.spec(library.current!.catalogue, node.type);
      for (const name of node.exposed ?? []) {
        const field = (definition.fields ?? []).find((one) => one.name === name);
        if (field) rows.push({ key: node.id + (node.type === 'load_image' ? '' : '.' + name), label: node.title + (field.label === node.title ? '' : ' · ' + field.label), field, value: node.values[field.name] });
      }
      for (const [name, range] of Object.entries(node.overridable ?? {})) {
        const field = (definition.fields ?? []).find((one) => one.name === name);
        if (field) rows.push({ key: `${node.id}.${name}`, label: `${node.title} · ${field.label} (${range.join('–')})`, field: { ...field, min: Number(range[0]), max: Number(range[1]) }, value: node.values[field.name] });
      }
    }
    return rows;
  };
  /** Values typed into the test-run form, by caller key; an override outside its bounds raises with the reason. */
  const runValues = (graph: Graph) => {
    // Numbers go as numbers; an image or number left empty is left out, so the run says which one it needs or keeps
    // its saved value. Cleared text is sent as empty text: a cleared separator joins with nothing (QA-089).
    const values: Record<string, unknown> = {};
    for (const row of runInputs(graph)) {
      const value = typed[row.key] ?? String(row.value ?? ''), kind = row.field.kind;
      const text = kind === 'textarea' || !['number', 'choice', 'asset', 'upscaler'].includes(kind);
      if (value === '' && !text) continue;
      values[row.key] = kind === 'number' ? Number(value) : value;
    }
    for (const [key, value] of Object.entries(values)) {
      const [id, name] = key.split('.'), node = G.find(graph, id), range = name ? node?.overridable?.[name] : undefined;
      if (range && (Number(value) < Number(range[0]) || Number(value) > Number(range[1]))) throw new Error(`${node!.title} · ${name} must be from ${String(range[0])} to ${String(range[1])}.`);
    }
    return values;
  };

  const watch = async () => {
    const live = runRef.current;
    if (!live?.id) return;
    let state: RunState;
    try { state = await mirrorwall<RunState>(`graph-runs/${encodeURIComponent(live.id)}`); } catch { timer.current = window.setTimeout(() => void watch(), 2000); return; }
    const steps = { ...live.steps };
    for (const one of Object.values(state.steps ?? {})) {
      const row = steps[one.step];
      if (!row) continue;
      steps[one.step] = one.state === 'completed'
        ? { state: 'done', value: 100, status: `done${one.width ? ` · ${one.width} × ${one.height}` : ''}${one.node ? ` · ${one.node}` : ''}` }
        : { state: 'running', value: Math.max(row.value, 5), status: 'running' };
    }
    const last = [...(state.events ?? [])].reverse().find((event) => event.type === 'workflow.progress');
    const active = last?.step ? steps[last.step] : undefined;
    if (last?.step && active?.state === 'running') {
      steps[last.step] = { ...active, status: last.stage || 'running', value: last.step_index !== undefined && last.total_steps ? Math.round(100 * last.step_index / last.total_steps) : active.value };
    }
    const outputs = state.outputs ?? [];
    if (state.status === 'running') {
      updateRun({ ...live, steps, outputs });
      timer.current = window.setTimeout(() => void watch(), 700);
      return;
    }
    for (const [key, row] of Object.entries(steps)) {
      if (row.state !== 'done') steps[key] = { ...row, state: state.status === 'completed' ? 'done' : 'failed', status: state.status === 'completed' ? 'not needed' : state.status };
    }
    updateRun({ ...live, id: null, steps, outputs });
    if (state.status === 'completed') say(`Test run complete: ${outputs.length} image${outputs.length === 1 ? '' : 's'} saved to your library.`);
    else if (state.status === 'stopped') say('Stopped. Images already finished stay in your library.');
    else say(state.error || 'The test run failed.', true);
  };
  /** Start a test run: the saved version as it is, or the workflow on screen when it has unsaved changes. */
  const startRun = async (event: FormEvent) => {
    event.preventDefault();
    // While a save, publish or deletion settles, the workflow on screen is being replaced; wait for it (QA-080).
    const one = entry();
    if (live(runRef.current) || busyRef.current || !one || !library.current) return;
    let inputs: Record<string, unknown>;
    try { inputs = runValues(one.graph); } catch (error) { say((error as Error).message, true); return; }
    const saved = one.kind === 'saved' && !one.dirty;
    const stages = G.stages(one.graph, library.current.catalogue, models.current);
    const started: Run = { id: '', order: stages.map((stage) => stage.id),
      titles: Object.fromEntries(stages.map((stage) => [stage.id, stage.node.title + (stage.model ? ` · ${String(stage.model.label ?? stage.model.id)}` : '')])),
      steps: Object.fromEntries(stages.map((stage) => [stage.id, { state: 'waiting', status: stage.load ? 'loads model' : 'waiting', value: 0 }])), outputs: [] };
    updateRun(started);
    try {
      const state = await mirrorwall<{ id: string }>(`graphs/${one.kind === 'saved' ? encodeURIComponent(one.id!) : 'draft'}/run`, {
        method: 'POST', json: saved ? { version: one.version, inputs } : { document: documentOf(one), inputs } });
      updateRun({ ...started, id: state.id });
      say(saved ? `Running version ${one.version}. Outputs are saved to your image library.` : 'Running the workflow as shown, unsaved changes included. Outputs are saved to your image library.');
      void watch();
    } catch (error) { updateRun(null); say((error as Error).message, true); }
  };
  const stop = async () => {
    const id = runRef.current?.id;
    if (!id) return;
    try { await mirrorwall(`graph-runs/${encodeURIComponent(id)}/stop`, { method: 'POST' }); } catch (error) { say((error as Error).message, true); }
    window.clearTimeout(timer.current); void watch();
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);

  useEffect(() => {
    const leaving = (event: BeforeUnloadEvent) => { if (entries.current.some((one) => one.dirty && one.kind !== 'template')) event.preventDefault(); };
    window.addEventListener('beforeunload', leaving);
    return () => window.removeEventListener('beforeunload', leaving);
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        let index = await load();
        if (!library.current!.can_manage) throw new Error('Your account may not manage image workflows.');
        const asked = new URLSearchParams(location.search);
        const opened = asked.get('workflow') ? entries.current.findIndex((one) => one.key === `saved:${asked.get('workflow')}`) : -1;
        if (opened >= 0) index = opened;
        // Your reference images, for Load image steps in test runs; the page still works without them.
        mirrorwall<{ assets?: { id: string; filename?: string }[] }>('assets?kind=reference')
          .then((found) => setAssets((found.assets ?? []).map((one) => ({ id: one.id, label: one.filename || one.id })))).catch(() => undefined);
        open(index, { quiet: true });
        say(entries.current.some((one) => one.kind === 'saved') ? '' : 'No saved workflows yet. Start from a sample or New workflow.');
        if (library.current!.upscalers === null) say('The upscaler inventory could not be read, so installed upscalers are not checked or offered.');
        const preset = asked.get('preset');
        if (preset) {
          const presets = (await mirrorwall<{ presets?: G.Preset[] }>('workflows')).presets ?? [], chosen = presets.find((one) => one.id === preset);
          if (!chosen) throw new Error('That simple workflow is not available to you.');
          const converted = G.fromPreset(chosen, library.current!.catalogue, models.current), notes = converted.nodes.filter((one) => one.type === 'note').length;
          addDraft(converted, `Converted “${chosen.name}” into a ${converted.nodes.some((one) => one.type === 'upscale') ? 'sampler and upscale' : 'one-sampler'} workflow.`
            + (notes ? ` Read its ${notes === 1 ? 'note' : `${notes} notes`} about settings it could not carry over.` : '') + ' Save it to keep it; the simple workflow is unchanged.');
        }
      } catch (error) { say((error as Error).message, true); } finally { render(); }
    })();
  }, []);  // eslint-disable-line react-hooks/exhaustive-deps -- loaded once

  const one = entry(), catalogue = library.current?.catalogue, ready = Boolean(one && catalogue);
  const disabled = busy || !ready;
  const change = (graph: Graph, how: { layout?: boolean } = {}) => {
    const now = entry();
    if (!now) return;
    now.graph = { ...now.graph, nodes: graph.nodes, links: graph.links };
    if (!how.layout) now.dirty = true;
    render();
  };
  const problems = one && catalogue ? G.validate(one.graph, catalogue, models.current, library.current?.upscalers ?? null) : [];
  const errors = problems.filter((problem) => problem.level === 'error').length;
  const stages = one && catalogue ? G.stages(one.graph, catalogue, models.current) : [];
  const loads = stages.filter((stage) => stage.load).length;
  const inputs = one && catalogue ? runInputs(one.graph) : [];
  const example = one ? G.examples(one.graph, { name: apiName(one), base: location.origin, version: null })[language] : '';
  const groups: [Entry['kind'], string][] = [['saved', 'Saved workflows'], ['draft', 'Not saved yet'], ['template', 'Samples · saving makes your own copy']];
  const isSaved = one?.kind === 'saved';

  return (
    <div id="graphs" className="flex flex-col gap-4">
      <PageHeader title="Image workflows" actions={(
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor="graph-choice">Workflow</label>
          <NativeSelect id="graph-choice" className="w-auto max-w-80 max-[800px]:w-full max-[800px]:max-w-full" disabled={disabled} value={String(current.current)}
            onChange={(event) => open(Number(event.target.value))}
            choices={groups.map(([kind, label]) => ({ group: label, choices: entries.current.map((row, index) => ({ row, index })).filter(({ row }) => row.kind === kind)
              .map(({ row, index }) => ({ value: String(index), label: row.graph.name + (row.dirty ? ' (unsaved)' : '') + (row.kind === 'saved' && row.published ? ` · published v${row.published}` : '') })) }))
              .filter((group) => group.choices.length)} />
          <Button id="graph-new" variant="secondary" disabled={disabled} onClick={() => addDraft(blank(), 'A new workflow starts with the usual steps, already connected.')}>New workflow</Button>
          <Button id="graph-duplicate" variant="secondary" disabled={disabled}
            onClick={() => addDraft({ ...clone(one!.graph), name: `${one!.graph.name} copy` }, 'Duplicated into a new workflow. Save it to keep it.')}>Duplicate</Button>
          <Button id="graph-save" disabled={disabled} onClick={() => void act(save)}>Save version</Button>
          <a href="/docs/model-guides/image-workflows" className="text-sm text-highlight">Help</a>
        </div>
      )} />
      {message.problem && <div id="graph-error" role="alert"><Alert tone="danger" title="Image workflows">{message.text}</Alert></div>}
      <p id="graph-status" role="status" aria-live="polite" className="m-0 text-sm text-text-muted">{message.problem ? '' : message.text}</p>
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto] items-end gap-x-4 gap-y-3 max-[800px]:grid-cols-1">
        <div>
          <label className="mb-1 block text-sm font-semibold" htmlFor="graph-name">Workflow name <small className="font-normal text-text-muted">API model name: <code id="graph-api-name">{one ? `workflow:${apiName(one)}` : ''}</code></small></label>
          <Input key={`name:${loaded}`} id="graph-name" maxLength={100} disabled={disabled} defaultValue={one?.graph.name ?? ''}
            onChange={(event) => { const now = entry(); if (!now) return; now.graph = { ...now.graph, name: event.target.value.trim() || 'Untitled workflow' }; now.dirty = true; render(); }} />
        </div>
        <div>
          <label className="mb-1 block text-sm font-semibold" htmlFor="graph-summary">Summary</label>
          <Input key={`summary:${loaded}`} id="graph-summary" maxLength={400} disabled={disabled} defaultValue={one?.graph.summary ?? ''}
            onChange={(event) => { const now = entry(); if (!now) return; now.graph = { ...now.graph, summary: event.target.value }; now.dirty = true; render(); }} />
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span id="graph-version"><Badge>{!one ? '' : one.kind === 'template' ? 'Sample · read-only' : one.kind === 'draft' ? 'New · not saved' : `Version ${one.version}${one.dirty ? ' · unsaved changes' : ''}`}</Badge></span>
          {isSaved && one.published ? <span id="graph-published"><Badge tone="success">{`Published · v${one.published}`}</Badge></span> : null}
          {isSaved && (one.versions?.length ?? 0) > 0 && (
            <>
              <label className="sr-only" htmlFor="graph-versions">Saved versions</label>
              <NativeSelect id="graph-versions" className="w-auto" value="" disabled={disabled} onChange={(event) => {
                const now = entry()!, row = now.versions?.find((item) => String(item.version) === event.target.value);
                if (!row) return;
                now.graph = clone(row.document); now.dirty = row.version !== now.version;
                setLoaded(`${now.key}#${Date.now()}`); render();
                say(row.version === now.version ? `Showing the latest version ${row.version}.` : `Opened version ${row.version}. Saving makes it version ${now.version! + 1}; version ${row.version} stays in the history.`);
              }} choices={[{ value: '', label: 'Versions…' }, ...(one.versions ?? []).map((row) => ({ value: String(row.version),
                label: `Version ${row.version}${row.published ? ' · published' : ''}${row.updated ? ' · ' + formatInstant(new Date(row.updated * 1000).toISOString(), preferences) : ''}` }))]} />
            </>
          )}
          {isSaved && one.published !== one.version && <Button id="graph-publish" variant="secondary" disabled={disabled} onClick={() => void act(() => publish(one.version!))}>{one.published ? `Publish v${one.version}` : 'Publish'}</Button>}
          {isSaved && Boolean(one.published) && <Button id="graph-unpublish" variant="secondary" disabled={disabled} onClick={() => void act(() => publish(0))}>Unpublish</Button>}
          {isSaved && <TwoClickButton id="graph-delete" label="Delete" disabled={disabled} reset={one.key}
            confirm="Delete this workflow and all its versions? Images and job records it produced stay available." onConfirm={() => void act(remove)} />}
        </div>
      </div>
      {one && catalogue && (
        <div id="graph-editor" data-wf-layout="lanes"
          className="grid grid-cols-[minmax(0,1fr)_380px] gap-4 [grid-template-areas:'toolbar_toolbar'_'palette_palette'_'surface_inspector'_'problems_inspector'_'run_run'] max-[1200px]:grid-cols-[minmax(0,1fr)_340px] max-[800px]:grid-cols-1 max-[800px]:[grid-template-areas:'toolbar'_'problems'_'surface'_'inspector'_'palette'_'run']">
          <Editor graph={one.graph} loaded={loaded} catalogue={catalogue} models={models.current} assets={assets} upscalers={library.current?.upscalers ?? null}
            onChange={change} initialView={(narrow() ? 'outline' : 'lanes') as View} />
          <section className="wf-area-run rounded-lg border border-border bg-surface p-3.5 [grid-area:run]" aria-labelledby="wf-run-title" data-wf-run>
            <h3 id="wf-run-title" className="m-0 mb-2 text-base font-semibold">Test run</h3>
            <p className="mt-0 text-sm text-text-muted">Callers set only the fields marked “Callers set this” or “Callers may override”.</p>
            <form data-wf-run-form noValidate onSubmit={(event) => void startRun(event)}>
              <div data-wf-run-inputs className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-x-3 gap-y-2.5">
                {!inputs.length && <p className="m-0 text-sm text-text-muted">This workflow exposes nothing; it always runs with its saved values.</p>}
                {inputs.map((row) => {
                  const id = 'run-' + row.key.replace(/\W/g, '-'), value = typed[row.key] ?? String(row.value ?? '');
                  const set = (next: string) => setTyped((now) => ({ ...now, [row.key]: next }));
                  const kind = row.field.kind;
                  return (
                    <div key={row.key} className={cn('min-w-0', kind === 'textarea' && 'col-span-full')}>
                      <label htmlFor={id} className="mb-1 block text-sm font-semibold">{row.label}</label>
                      {kind === 'textarea' ? (
                        <textarea id={id} data-key={row.key} rows={2} value={value} onChange={(event) => set(event.target.value)}
                          className="w-full rounded-md border border-border bg-surface px-2.5 py-1.5 text-sm" />
                      ) : ['choice', 'asset', 'upscaler'].includes(kind) ? (
                        <NativeSelect id={id} data-key={row.key} value={value} onChange={(event) => set(event.target.value)}
                          choices={kind === 'asset' ? [{ value: '', label: 'Choose an image' }, ...assets.map((asset) => ({ value: asset.id, label: asset.label }))]
                            : kind === 'upscaler' ? (library.current?.upscalers ?? []).map((up) => ({ value: up.id, label: String(up.label ?? up.id) }))
                              : (row.field.choices ?? []).map((choice) => ({ value: choice, label: choice }))} />
                      ) : (
                        <Input id={id} data-key={row.key} type={kind === 'number' ? 'number' : 'text'} value={value} onChange={(event) => set(event.target.value)}
                          {...(kind === 'number' ? { min: row.field.min, max: row.field.max, step: row.field.step ?? 'any' } : {})} />
                      )}
                    </div>
                  );
                })}
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Button type="submit" data-wf-run-button disabled={Boolean(errors) || live(run) || busy}>Run test</Button>
                {live(run) && <Button variant="secondary" data-wf-run-stop onClick={() => void stop()}>Stop</Button>}
                <span data-wf-run-plan className="text-sm text-text-muted">
                  {errors ? `Fix ${errors} problem${errors === 1 ? '' : 's'} before running or publishing.` : `Run plan: ${stages.length} step${stages.length === 1 ? '' : 's'} · ${loads} model load${loads === 1 ? '' : 's'}`}
                </span>
              </div>
            </form>
            <ol data-wf-stages aria-label="Run progress" className="mb-0 mt-3 grid list-none gap-1.5 p-0">
              {run?.order.map((id) => {
                const row = run.steps[id];
                return (
                  <li key={id} className={cn('wf-stage grid grid-cols-[minmax(0,1fr)_auto] gap-x-2.5 gap-y-0.5 rounded-md border px-2.5 py-1.5 text-[13px]',
                    row.state === 'done' ? 'border-success' : row.state === 'failed' ? 'border-danger' : 'border-border')} data-state={row.state} data-step={id}>
                    <span>{run.titles[id]}</span>
                    <span className="text-sm text-text-muted">{row.status}</span>
                    <progress max={100} value={row.value} aria-label={`${run.titles[id].split(' · ')[0]} progress`} className="col-span-full h-1.5 w-full accent-highlight" />
                  </li>
                );
              })}
            </ol>
            <div data-wf-results aria-label="Run outputs" className="mt-3 grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-2.5">
              {run?.outputs.map((output) => (
                <figure key={output.asset_id} className="m-0 text-xs">
                  <a href={`/mirrorwall-api/assets/${encodeURIComponent(output.asset_id)}/content`} target="_blank" rel="noopener noreferrer">
                    <img src={`/mirrorwall-api/assets/${encodeURIComponent(output.asset_id)}/thumbnail`} alt={output.output} loading="lazy"
                      className="block aspect-square h-auto w-full rounded-md border border-border object-contain" />
                  </a>
                  <figcaption>{output.output + (output.seed !== null && output.seed !== undefined ? ` · seed ${output.seed}` : '') + ` · ${output.width} × ${output.height}`}</figcaption>
                </figure>
              ))}
            </div>
            <details data-wf-api className="mt-3.5">
              <summary className="cursor-pointer font-semibold">Call this workflow from the API</summary>
              <div role="group" aria-label="API example language" className="mb-2 mt-2 flex gap-1">
                {(['curl', 'python'] as const).map((name) => (
                  <button key={name} type="button" data-wf-api-language={name} aria-pressed={language === name} onClick={() => setLanguage(name)}
                    className={cn('rounded-full border px-3 py-1 text-sm font-semibold', language === name ? 'border-transparent bg-highlight-soft text-highlight' : 'border-border text-text-muted')}>
                    {name === 'curl' ? 'curl' : 'Python'}
                  </button>
                ))}
              </div>
              <pre className="max-h-[300px] overflow-auto whitespace-pre rounded-md border border-border bg-surface-sunken p-2.5 text-xs"><code data-wf-api-code>{example}</code></pre>
              <Button variant="secondary" data-wf-api-copy onClick={() => void navigator.clipboard.writeText(example).then(() => say('Copied the API example.'), () => say('Copy is unavailable here; select the example text instead.'))}>Copy</Button>
              <p className="mb-0 mt-2 text-sm text-text-muted">The response’s <code>data</code> lists every Output, labelled. Add <code>@version</code> to the model name to pin this version.</p>
            </details>
          </section>
        </div>
      )}
    </div>
  );
}
