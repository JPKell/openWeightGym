import { apiFetch } from '@jpkell/auth-client';
import { Alert, Badge, Button, Card, cn, Input, PageHeader, StatTile } from '@jpkell/ui';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Labelled } from '../components/Labelled';
import { NumberField, Placement } from '../components/ModelFields';
import { ButtonLink, ChoicePills } from '../components/links';
import { NativeSelect } from '../components/NativeSelect';
import { keepInAddress } from '../hooks/address';
import { useLeaveWarning } from '../hooks/polling';
import { More } from './settings/SettingField';
import {
  accepting, audioView, available, cardsOf, copyState, derive, fileKey, fileLabel, fittingFamily, folderOf, gpusOf, hardwareError,
  initialForm, installedOn, isBoolean, isNumber, kindGroup, kindsOf, nameFrom, optionFields, readDefaults, Refusal, settingsFor,
  STATE_LABELS, TASKS, targetCards, terminal, type AudioRow, type ComputeNode, type FileNode, type Form, type Inventory, type Job,
  type StudioStart, type World,
} from './audio-models/studio';

type Section = 'files' | 'hardware' | 'output' | 'advanced';
const SECTIONS: [Section, string][] = [['files', '01 · Model & files'], ['hardware', '02 · Hardware'], ['output', '03 · Output'], ['advanced', 'Advanced']];
const FIELD = 'flex flex-col gap-1.5';
const TEXTAREA = 'w-full rounded-sm border border-border-strong bg-surface-raised px-2 py-1.5 font-mono text-sm text-text';
const RAM_HELP = "Main memory (not GPU memory) for this model's engine, whether it runs on a GPU or the CPU. A GPU model still uses system RAM for its process, CUDA buffers, audio processing and file cache. The engine cannot use more than this, and the whole amount is reserved when the model loads, so other models must fit in what is left. Too low and the engine slows down or is stopped; too high and fewer models can be loaded at once. GPU memory is measured automatically.";
const draftKey = (name: string, node: string) => JSON.stringify([name ? node : '', name]);
const failureOf = (error: unknown) => (error instanceof Error && error.message ? error.message : 'The operation failed.');

/**
 * The Audio models page (`/models/audio`): the installed audio models on every compute node, and one
 * model's editor for the chosen node, or a new model's for the nodes it goes to. Unsaved edits to a new
 * model are kept while you look at others; switching away from an installed model forgets its edits.
 */
export function AudioModels() {
  const start = useQuery({ queryKey: ['audio-models'], queryFn: () => apiFetch<StudioStart>('/api/v1/audio-models') });
  if (start.isError) {
    return (
      <div className="flex flex-col gap-4">
        <PageHeader title="Audio models" />
        <Alert tone="danger" title={failureOf(start.error)}><Button onClick={() => void start.refetch()}>Retry loading</Button></Alert>
      </div>
    );
  }
  return <Studio start={start.data} />;
}

function Studio({ start }: { start?: StudioStart }) {
  const params = useMemo(() => new URLSearchParams(location.search), []);
  const kinds = useMemo(() => kindsOf(start ?? { audio: true, speech: true }), [start]);
  const computeNodes: ComputeNode[] = useMemo(() => start?.nodes ?? [], [start]);
  const [world, setWorld] = useState<World>({ computeNodes: [], fileNodes: [], inventories: {}, failures: [], kinds });
  const [loaded, setLoaded] = useState(false);
  const [warning, setWarning] = useState('');
  const [node, setNode] = useState('');
  const [name, setName] = useState('');
  const [form, setForm] = useState<Form | null>(null);
  const [dirty, setDirty] = useState(false);
  const drafts = useRef(new Map<string, Form>());
  const [, setDraftCount] = useState(0);
  const [section, setSection] = useState<Section>('files');
  const [task, setTask] = useState('all');
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [message, setMessage] = useState('');
  const [saved, setSaved] = useState('');
  const [jobs, setJobs] = useState<Job[]>([]);
  const [progressError, setProgressError] = useState('');
  const refreshNeeded = useRef(false);
  const soon = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const targetsRef = useRef<HTMLFieldSetElement>(null);
  const worldRef = useRef(world);
  worldRef.current = world;

  const selected: AudioRow | null = (name && world.inventories[node]?.models?.find((row) => row.name === name)) || null;
  useLeaveWarning(dirty || drafts.current.size > 0);

  /** Keep a changed form as this model's draft, so a refresh or a look at another model keeps it. */
  const keep = (next: Form, model = name, at = node) => {
    drafts.current.set(draftKey(model, at), next);
    setDraftCount(drafts.current.size);
  };
  const forget = (model = name, at = node) => {
    drafts.current.delete(draftKey(model, at));
    setDraftCount(drafts.current.size);
  };
  /** Open a model (or a new one, `''`) on a node: its draft if it has one, else what is saved. */
  const open = useCallback((model: string, at: string, known: World = worldRef.current, targets?: string[]) => {
    const row = (model && known.inventories[at]?.models?.find((one) => one.name === model)) || null;
    const draft = drafts.current.get(draftKey(row ? model : '', at));
    setNode(at);
    setName(row ? model : '');
    setForm(draft ?? initialForm(known, at, row, targets ?? [at]));
    setDirty(Boolean(draft));
    setMessage('');
    setSaved('');
    keepInAddress(row ? { node: at, model, new: null } : { node: at || null, model: null, new: '1' });
  }, []);
  /** Leave the model shown: an installed model's edits are forgotten; a new model's are kept. */
  const leave = () => {
    if (selected) forget();
    else if (form && dirty) keep(form);
    setDirty(false);
  };

  const refresh = useCallback(async (background = false) => {
    if (!start) return false;
    setRefreshing(true);
    try {
      const outcomes = await Promise.allSettled([
        apiFetch<{ nodes?: FileNode[] }>('/model-files'),
        ...start.nodes.map((one) => apiFetch<Inventory>(`/soundroom-models?node=${encodeURIComponent(one.name)}`)),
      ]);
      const prior = worldRef.current;
      const inventories = { ...prior.inventories };
      const failures = new Set(prior.failures);
      start.nodes.forEach((one, index) => {
        const result = outcomes[index + 1];
        if (result.status === 'fulfilled') {
          const value = result.value as Inventory;
          inventories[one.name] = { ...value, models: (value.models ?? []).map(audioView).filter((row) => row.audiocpp?.kind in kinds) };
          failures.delete(one.name);
        } else failures.add(one.name);
      });
      const files = outcomes[0];
      const known: World = { computeNodes: start.nodes, kinds, inventories, failures: [...failures],
        fileNodes: files.status === 'fulfilled' ? files.value.nodes ?? [] : prior.fileNodes };
      setWorld(known);
      worldRef.current = known;
      setWarning([files.status === 'rejected' ? `Managed files could not be refreshed. ${failureOf(files.reason)}` : '',
        failures.size ? `Unavailable nodes: ${[...failures].join(', ')}. Last known configurations remain visible.` : '',
        !start.nodes.length ? 'No compute nodes are configured. Add one under Compute nodes first.' : ''].filter(Boolean).join(' '));
      if (!background) {
        if (!loaded) {
          const asked = params.get('model') ?? '';
          let at = params.get('node') || start.nodes[0]?.name || '';
          if (!params.get('node') && asked) at = start.nodes.find((one) => known.inventories[one.name]?.models?.some((row) => row.name === asked))?.name || at;
          if (!params.get('node') && !available(known, at)) at = start.nodes.find((one) => available(known, one.name))?.name || at;
          const first = known.inventories[at]?.models?.[0]?.name ?? '';
          open(params.has('new') ? '' : asked || first, at, known);
          setLoaded(true);
        }
      }
      return true;
    } finally {
      setRefreshing(false);
    }
  }, [start, kinds, loaded, open, params]);
  useEffect(() => { if (start && !loaded) void refresh(); }, [start, loaded, refresh]);

  /** Retry: read every node again; the form shown keeps what is typed. */
  const retry = async () => {
    if (busy) return;
    if (form && dirty) keep(form);
    await refresh();
    open(name, node, worldRef.current);
  };

  // Installations under way are asked about every second; a finished one refreshes the list, never the form.
  const checking = useRef(false);
  const check = useCallback(async () => {
    if (checking.current) return;
    const pending = jobs.filter((job) => !terminal(job));
    if (!pending.length && !refreshNeeded.current) return;
    checking.current = true;
    try {
      if (pending.length) {
        const query = new URLSearchParams(pending.map((job) => ['install', job.id]));
        const answer = await apiFetch<{ installations?: Job[] }>(`/soundroom-installations?${query}`);
        const found = new Map((answer.installations ?? []).map((job) => [job.id, job]));
        if (pending.some((job) => !found.has(job.id))) throw new Error('Some jobs could not be found. Retry to check their status.');
        if ([...found.values()].some((job) => job.state === 'complete')) refreshNeeded.current = true;
        setJobs((now) => now.map((job) => (found.has(job.id) ? { ...job, ...found.get(job.id), destination: job.destination, name: job.name } : job)));
      }
      setProgressError('');
      if (refreshNeeded.current && !busy) refreshNeeded.current = !(await refresh(true));
    } catch (error) {
      setProgressError(failureOf(error));
    } finally {
      checking.current = false;
    }
  }, [jobs, busy, refresh]);
  useEffect(() => {
    if (progressError || !(jobs.some((job) => !terminal(job)) || refreshNeeded.current)) return;
    const timer = setTimeout(() => void check(), soon.current ? 0 : 1000);  // at once after a submit, then every second
    soon.current = false;
    return () => clearTimeout(timer);
  }, [jobs, check, progressError]);

  if (!form) {
    return (
      <div className="flex flex-col gap-4" id="soundroom-models">
        <PageHeader title="Audio models" actions={<ButtonLink href="/models?kind=audio">Catalogue</ButtonLink>} />
        <p className="text-sm text-text-muted" role="status">Loading audio models…</p>
      </div>
    );
  }

  const found = derive(world, node, selected, form);
  const reachable = available(world, node);
  const installing = !selected && jobs.some((job) => !terminal(job) && job.name === form.name.trim() && form.targets.includes(job.destination));
  const controlsOff = busy || (!selected && !reachable);
  const destinations = selected ? [node] : form.targets;

  /** Change fields of the form, keeping it as this model's draft. */
  const change = (patch: Partial<Form>) => {
    const next = { ...form, ...patch };
    setForm(next);
    setDirty(true);
    setSaved('');
    keep(next);
  };
  /** A family change rebuilds the labelled options from the values the old family's fields held. */
  const withFamily = (next: Form, family: string): Form => {
    if (family === form.family && next.optionKeys === form.optionKeys) return { ...next, family };
    const all = derive(world, node, selected, next).families;
    let values: Record<string, unknown>;
    try { values = readDefaults(next, all.find((one) => one.family === form.family)); } catch { return { ...next, family }; }
    return { ...next, family, ...optionFields(all.find((one) => one.family === family), values) };
  };
  const chooseKind = (kind: string) => {
    let next: Form = { ...form, kind };
    const after = derive(world, node, selected, next);
    if (found.chosen && !after.visible.some((file) => fileKey(file) === form.file)) next = { ...next, file: '', root: '', companions: [] };
    change(withFamily(next, fittingFamily(world, node, selected, next)));
  };
  const chooseFile = (key: string) => {
    const file = found.choices.find((one) => fileKey(one) === key);
    let next: Form = { ...form, file: key };
    if (file) {
      next = { ...next, root: folderOf(file.path) };
      if (!selected && !form.name) next = { ...next, name: nameFrom(file.path) };
    }
    change(withFamily(next, fittingFamily(world, node, selected, next)));
  };
  const toggleTarget = (target: string, on: boolean) => {
    const targets = on ? [...form.targets.filter((one) => one !== target), target] : form.targets.filter((one) => one !== target);
    const ordered = computeNodes.map((one) => one.name).filter((one) => targets.includes(one));
    let next: Form = { ...form, targets: ordered };
    const engine = form.family === 'whispercpp' ? 'whispercpp' : 'audiocpp';
    if (form.mode === 'auto' && ordered.some((one) => !cardsOf(world.inventories[one], engine).length)) next = { ...next, mode: 'cpu', automatic: 0 };
    setMessage('');
    change(next);
  };
  const pick = (model: string, at: string) => {
    if (busy) return;
    leave();
    open(model, at);
  };
  const startNew = () => {
    if (busy) return;
    leave();
    const at = (accepting(world, node) ? node : computeNodes.find((one) => accepting(world, one.name))?.name) || node;
    setSection('files');
    open('', at);
    requestAnimationFrame(() => targetsRef.current?.querySelector<HTMLInputElement>('input:not(:disabled)')?.focus());
  };
  const discard = () => {
    forget();
    open(name, node, world);
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setMessage('');
    try {
      if (installing) throw new Error('This model is already being installed on a selected node.');
      if (!selected && (!form.targets.length || form.targets.some((one) => !accepting(world, one)))) throw new Error('Choose at least one available destination node.');
      const misfit = hardwareError(world, selected, form);
      if (misfit) throw new Refusal(misfit, 'hardware');
      for (const input of formRef.current?.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input, select, textarea') ?? []) {
        if (!input.checkValidity()) {
          const panel = input.closest<HTMLElement>('[data-panel]')?.dataset.panel as Section | undefined;
          if (panel) setSection(panel);
          requestAnimationFrame(() => input.reportValidity());
          return;
        }
      }
      const { settings, source } = settingsFor(world, node, selected, form);
      const modelName = form.name.trim(), machines = form.targets, kindFilter = form.kind, device = gpusOf(form);
      setBusy(true);
      try {
        const answer = await apiFetch<{ jobs?: Job[]; kind?: string; name?: string; id?: string; state?: string }>(`/soundroom-models?node=${encodeURIComponent(node)}`, {
          method: 'POST', json: { name: modelName, settings, new: !selected, source_machine: source, ...(!selected ? { machines } : {}) },
        });
        if (Array.isArray(answer.jobs) || answer.kind === 'model-install') {
          const started = (answer.jobs ?? [answer]) as Job[];
          if (!started.length) throw new Error('The server did not return an installation job.');
          setJobs((now) => [...now, ...started.map((job, index) => ({ ...job, name: job.name || modelName, destination: machines[index] || job.machine || node, state: job.state || 'queued' }))]);
          if (started.some((job) => job.state === 'complete')) refreshNeeded.current = true;
          soon.current = true;
          setProgressError('');
          forget();
          const fresh = initialForm(world, node, null, machines);
          setForm({ ...fresh, kind: kindFilter, mode: device === 0 ? 'cpu' : Array.isArray(device) ? 'pin' : 'auto', pins: Array.isArray(device) ? device : [], automatic: typeof device === 'number' ? device : 0 });
          setDirty(false);
          setName('');
          keepInAddress({ node, model: null, new: '1' });
          return;
        }
        forget();
        const savedName = answer.name || modelName;
        const known = world.inventories[node] ?? {};
        const models = [...(known.models ?? [])];
        const at = models.findIndex((one) => one.name === savedName);
        if (at >= 0) models[at] = { ...models[at], ...settings } as AudioRow;
        else models.push(audioView({ ...settings, name: savedName } as unknown as AudioRow));
        const next: World = { ...world, inventories: { ...world.inventories, [node]: { ...known, models } } };
        setWorld(next);
        worldRef.current = next;
        open(savedName, node, next);
        setSaved('Saved.');
      } finally {
        setBusy(false);
      }
    } catch (error) {
      if (error instanceof Refusal && error.section) setSection(error.section as Section);
      setMessage(failureOf(error));
    }
  };

  // The model list: every model by name, each with a chip for each node it is on.
  const grouped = new Map<string, { node: string; row: AudioRow }[]>();
  for (const [at, known] of Object.entries(world.inventories)) {
    for (const row of known.models ?? []) grouped.set(row.name, [...(grouped.get(row.name) ?? []), { node: at, row }]);
  }
  const all = [...grouped];
  const shown = all.map(([model, places]) => [model, places.filter((place) => task === 'all' || kindGroup(place.row.audiocpp.kind) === task)] as const)
    .filter(([, places]) => places.length).sort(([a], [b]) => a.localeCompare(b));
  const failed = world.failures.length > 0;
  const reachableNodes = Object.keys(world.inventories).filter((at) => available(world, at));
  const totals = {
    models: all.length || (failed || !loaded ? '—' : '0'),
    installations: all.reduce((sum, [, places]) => sum + places.length, 0) || (failed || !loaded ? '—' : '0'),
    loaded: reachableNodes.length ? reachableNodes.reduce((sum, at) => sum + (world.inventories[at].models ?? []).filter((row) => ['loaded', 'in-use'].includes(copyState(world, row, at))).length, 0) : '—',
    kinds: new Set(all.flatMap(([, places]) => places.map((place) => place.row.audiocpp.kind))).size || (failed || !loaded ? '—' : '0'),
  };

  const engine = selected?.engine || (form.family === 'whispercpp' ? 'whispercpp' : 'audiocpp');
  const runtime = (world.inventories[node]?.engines?.engines ?? []).find((one) => one.id === engine);
  const runtimeNote = !reachable ? 'This node is unavailable. Saved settings and drafts remain visible; retry to reconnect.'
    : runtime?.available ? `${runtime.label || runtime.id} is installed on ${node}.` : runtime?.why || world.inventories[node]?.catalogue?.error || '';
  const cards = [...new Set([...targetCards(world, node, selected, form), ...form.pins])];
  const device = form.mode === 'cpu' ? 'CPU' : form.mode === 'pin' ? form.pins.join(', ') || 'Choose GPUs' : 'Automatic GPU';
  const misfit = hardwareError(world, selected, form);
  const targetNote = selected ? 'Choose a node to configure this model.' : misfit || (!destinations.length ? 'Select at least one destination node.'
    : destinations.some((one) => !accepting(world, one)) ? 'A selected node is unavailable. Deselect it or retry to reconnect.'
      : destinations.some((one) => !cardsOf(world.inventories[one], 'audiocpp').length) ? 'CPU only is the default when a selected node has no audio GPUs. The same configuration applies to every selected node.'
        : 'Select one or more nodes. The same configuration applies to every selected node.');
  const submitLabel = busy ? 'Saving…' : installing ? 'Installing…' : selected ? 'Save model' : destinations.length > 1 ? `Install on ${destinations.length} nodes` : 'Add model';
  const submitOff = busy || installing || !reachable || (!selected && (!destinations.length || destinations.some((one) => !accepting(world, one))));
  const fileNote = found.chosen ? `${found.chosen.machine} · model storage. Another node's file is copied into this node's storage, after space checks, when the model is added.`
    : form.kind ? `Showing files for ${kinds[form.kind]}. Choose All tasks to include files with unknown task metadata.` : 'Choose an audio task to filter model files in storage.';
  const spec = found.family?.options?.request ?? [];
  const statusOf = (target: string) => (!available(world, target) ? ' unavailable' : selected && !installedOn(world, target, selected.name) ? ' not installed'
    : computeNodes.find((one) => one.name === target)?.accepting_work === false ? ' disabled' : '');
  const jobTone = progressError ? 'warning' : jobs.some((job) => job.state === 'failed') ? 'danger' : jobs.every(terminal) ? 'success' : 'info';
  const jobWords: Record<string, string> = { queued: 'Queued', copying: 'Copying files', complete: 'Installed', failed: 'Failed' };

  return (
    <div id="soundroom-models" data-audio-studio className="flex flex-col gap-4">
      <PageHeader title="Audio models" actions={<div className="flex flex-wrap gap-2">
        <ButtonLink href="/models?kind=audio">Catalogue</ButtonLink>
        <Button id="am-add" variant="primary" disabled={!computeNodes.some((one) => accepting(world, one.name))} onClick={startNew}>Add audio model</Button>
      </div>} />
      <section aria-label="Audio inventory" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Installed models" value={<span id="am-total-models">{totals.models}</span>} />
        <StatTile label="Installations" value={<span id="am-total-installations">{totals.installations}</span>} />
        <StatTile label="In memory" value={<span id="am-total-loaded">{totals.loaded}</span>} />
        <StatTile label="Audio tasks" value={<span id="am-total-kinds">{totals.kinds}</span>} />
      </section>
      <div id="am-load-error" hidden={!warning}>
        <Alert tone="warning" title={warning || 'Unavailable'}>
          <Button id="am-retry" disabled={refreshing} onClick={() => void retry()}>Retry</Button>
        </Alert>
      </div>
      <div id="am-install-status" hidden={!jobs.length}>
        <Alert tone={jobTone} title="Installations">
          <span id="am-install-text" className="break-words">{jobs.map((job) => `${job.name} on ${job.destination}: ${jobWords[job.state] || job.state}`
            + (job.state === 'copying' && job.of ? ` (${Math.round((100 * (job.done || 0)) / job.of)}%)` : '') + (job.why ? ` · ${job.why}` : '')).join('; ')
            + (progressError ? `. Progress unavailable: ${progressError}` : '')}</span>
          <Button id="am-install-retry" hidden={!progressError} onClick={() => { setProgressError(''); void check(); }}>Retry progress</Button>
        </Alert>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ChoicePills label="Audio task" value={task} onChange={setTask}
          items={TASKS.filter(([key]) => key === 'all' || (['voice', 'understand'].includes(key) ? start?.speech : start?.audio))
            .map(([key, label]) => ({ label, value: key, data: { 'audio-task': key } }))} />
        <span className="text-sm text-text-muted" id="am-result-count" role="status" aria-live="polite">
          {loaded ? `${shown.length} of ${all.length} models${failed ? ' · inventory incomplete' : ''}` : 'Loading audio models…'}</span>
      </div>
      <p className="m-0 text-sm text-text-muted" id="am-runtime" role="status" hidden={!runtimeNote}>{runtimeNote}</p>

      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(15rem,20rem)_minmax(0,1fr)]">
        <aside aria-label="Installed audio models" className="flex min-w-0 flex-col gap-2">
          <Card title="Your models" className="min-w-0">
            <div id="am-profiles" className="flex max-h-[32rem] flex-col gap-2 overflow-y-auto">
              {!loaded ? <p className="m-0 p-3 text-sm text-text-muted">Loading installed audio models…</p>
                : !shown.length ? <p className="m-0 p-3 text-sm text-text-muted">{all.length ? 'No models for this task. Choose All tasks or add a model.'
                  : failed ? 'Inventory is unavailable. Retry to reconnect to your compute nodes.' : 'No audio models yet. Choose a file to add your first model.'}</p>
                  : shown.map(([model, places]) => {
                    const place = places.find((one) => one.node === node) ?? places[0];
                    const active = selected?.name === model && places.some((one) => one.node === node);
                    return (
                      <div key={model} data-model={model} className={cn('rounded-md border p-2', active ? 'border-highlight bg-highlight-soft' : 'border-border')}>
                        <button type="button" data-identity aria-pressed={active} onClick={() => pick(model, place.node)} className="flex w-full min-w-0 items-center gap-2 text-left">
                          <span aria-hidden="true" data-initial className="grid size-8 shrink-0 place-items-center rounded-full bg-surface-sunken font-semibold">{model[0]?.toUpperCase()}</span>
                          <span className="min-w-0"><strong className="block truncate" data-name>{model}</strong>
                            <small className="block text-text-muted"><span data-family>{place.row.audiocpp.family}</span> <Badge tone="neutral"><span data-kind>{kinds[place.row.audiocpp.kind] || place.row.audiocpp.kind}</span></Badge></small></span>
                        </button>
                        <div data-placements className="mt-2 flex flex-wrap gap-1">
                          {places.map((one) => {
                            const status = copyState(world, one.row, one.node), label = STATE_LABELS[status];
                            return (
                              <button key={one.node} type="button" data-state={status} title={`${one.node} · ${label}`} aria-label={`Configure ${model} on ${one.node}: ${label}`}
                                onClick={() => pick(model, one.node)}
                                className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-xs">
                                <span aria-hidden="true" className={cn('size-2 rounded-full', status === 'offline' ? 'bg-danger' : ['loaded', 'in-use'].includes(status) ? 'bg-success' : 'bg-text-muted')} />
                                <span data-node-name>{one.node}</span><span className="sr-only" data-status> · {label}</span>
                              </button>
                            );
                          })}
                        </div>
                        <small className="text-text-muted" data-draft>{places.some((one) => drafts.current.has(draftKey(model, one.node))) ? 'Unsaved draft' : ''}</small>
                      </div>
                    );
                  })}
            </div>
          </Card>
          <p className="m-0 text-sm text-text-muted">Unsaved drafts stay on this page as you switch models and compute nodes.</p>
        </aside>

        <fieldset id="am-controls" disabled={controlsOff} className="m-0 min-w-0 border-0 p-0">
          <section id="audio-editor" className="min-w-0">
            <Card className="min-w-0" title={<span id="am-heading">{selected?.name || 'Add audio model'}</span>}
              actions={<Badge tone={!reachable ? 'warning' : 'neutral'}><span id="am-editor-state">{!reachable ? 'Node unavailable' : selected ? 'Installed' : 'New model'}</span></Badge>}>
              <p id="am-editor-context" className="mt-0 text-sm text-text-muted">{selected ? `Editing ${selected.name} on ${node}. Hardware applies to this node; output settings are shared.`
                : 'Choose a managed file, assign hardware and review the output defaults.'}</p>
              <form id="am-form" ref={formRef} noValidate onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
                <div>
                  <p className="m-0 mb-2 text-sm font-semibold" id="am-target-label">{selected ? 'Compute node' : 'Install on compute nodes'}</p>
                  <fieldset id="am-install-targets" ref={targetsRef} aria-labelledby="am-target-label" role={selected ? 'radiogroup' : 'group'} className="m-0 border-0 p-0">
                    <div data-target-choices className="flex flex-wrap gap-2">
                      {computeNodes.map((one) => {
                        const checked = selected ? one.name === node : form.targets.includes(one.name);
                        const off = busy || (selected ? !installedOn(world, one.name, selected.name) : !checked && !accepting(world, one.name));
                        return (
                          <label key={one.name} className={cn('inline-flex cursor-pointer items-center gap-2 rounded-md border px-2 py-1 text-sm', checked ? 'border-highlight bg-highlight-soft' : 'border-border', off && 'opacity-60')}>
                            <input type={selected ? 'radio' : 'checkbox'} name={selected ? 'am-configuration-node' : 'node'} value={one.name} data-model-node checked={checked} disabled={off}
                              onChange={(event) => {
                                if (busy) return;
                                if (selected) { if (installedOn(world, one.name, selected.name)) pick(selected.name, one.name); }
                                else toggleTarget(one.name, event.target.checked);
                              }} />
                            <span><span data-node-name>{one.name}</span><small className="text-text-muted" data-node-state>{statusOf(one.name)}</small></span>
                          </label>
                        );
                      })}
                    </div>
                  </fieldset>
                  <p className="mb-0 mt-2 text-sm text-text-muted" id="am-target-note">{targetNote}</p>
                </div>

                <ChoicePills label="Configuration sections" value={section} onChange={setSection}
                  items={SECTIONS.map(([key, label]) => ({ label, value: key, controls: `panel-${key}`, data: { section: key } }))} />

                <section id="panel-files" data-panel="files" hidden={section !== 'files'} className="grid gap-3 sm:grid-cols-2">
                  <Labelled id="am-kind" label="Audio task">
                    <NativeSelect id="am-kind" name="kind" value={form.kind} onChange={(event) => chooseKind(event.target.value)}
                      choices={[{ value: '', label: 'All tasks' }, ...Object.entries(kinds).map(([value, label]) => ({ value, label }))]} />
                  </Labelled>
                  <Labelled id="am-file" label="Model file in storage">
                    <NativeSelect id="am-file" name="file" required value={found.visible.some((file) => fileKey(file) === form.file) ? form.file : ''} onChange={(event) => chooseFile(event.target.value)}
                      choices={[{ value: '', label: found.visible.length ? 'Choose an audio model file' : form.kind ? 'No model files for this task' : 'No audio model files available' },
                        ...found.visible.map((file) => ({ value: fileKey(file), label: fileLabel(file), disabled: Boolean(selected && file.machine !== node && file.path !== selected.flags.model),
                          data: { path: file.path, machine: file.machine } }))]} />
                  </Labelled>
                  <p className="m-0 text-sm text-text-muted sm:col-span-2" id="am-file-note">{fileNote}</p>
                  <Labelled id="am-name" label="Model name">
                    <Input id="am-name" name="name" value={form.name} readOnly={Boolean(selected)} required maxLength={128} autoCapitalize="none" spellCheck={false}
                      pattern="[A-Za-z0-9][A-Za-z0-9._:\/\-]{0,127}" onChange={(event) => change({ name: event.target.value })} />
                  </Labelled>
                  <Labelled id="am-family" label="Model family">
                    <NativeSelect id="am-family" name="family" required value={form.family} onChange={(event) => change(withFamily(form, event.target.value))}
                      choices={[{ value: '', label: 'Choose a compatible model family' },
                        ...[...found.familyChoices, ...(form.family && !found.familyChoices.some((one) => one.family === form.family) && found.family ? [found.family] : [])]
                          .map((one) => ({ value: one.family, label: one.name || one.family }))]} />
                  </Labelled>
                  <p className="m-0 text-sm text-text-muted sm:col-span-2" id="am-family-note">{[found.family?.description, found.family?.note].filter(Boolean).join(' ')}</p>
                  <Labelled id="am-root" label="Package folder" className="sm:col-span-2">
                    <Input id="am-root" name="root" value={form.root} required onChange={(event) => change({ root: event.target.value })} />
                  </Labelled>
                  <div className={cn(FIELD, 'sm:col-span-2')}>
                    <label htmlFor="am-companions" className="text-sm font-semibold">Companion files <span className="font-normal text-text-muted">(optional)</span></label>
                    <select id="am-companions" name="companions" multiple size={4} className={TEXTAREA}
                      value={found.companions.filter((path) => form.companions.includes(path))}
                      onChange={(event) => change({ companions: [...event.target.selectedOptions].map((option) => option.value) })}>
                      {found.companions.map((path) => <option key={path} value={path}>{path.slice(form.root.replace(/\/$/, '').length + 1)}</option>)}
                    </select>
                    <p className="m-0 text-sm text-text-muted">Paths are relative to the package folder; standalone GGUF files usually need none.</p>
                  </div>
                </section>

                <section id="panel-hardware" data-panel="hardware" hidden={section !== 'hardware'} className="flex flex-col gap-3">
                  <Placement prefix="am" mode={form.mode} cards={cards} pins={form.pins} single alone={form.alone} aloneLocked={found.exclusive}
                    onMode={(mode) => change({ mode, automatic: 0 })} onPins={(pins) => change({ pins })} onAlone={(alone) => change({ alone })} />
                  <NumberField id="am-ram" label="System RAM budget" unit="MiB" min={1024} max={131072} value={form.ram} help={RAM_HELP} onChange={(ram) => change({ ram })} />
                  <p className="m-0 text-sm text-text-muted" id="am-exclusive-hint" hidden={!found.exclusive}>Music and sound models require exclusive GPUs.</p>
                </section>

                <section id="panel-output" data-panel="output" hidden={section !== 'output'} className="grid gap-3 md:grid-cols-2">
                  <NumberField id="am-seconds" label="Longest output" unit="s" min={1} max={3600} value={form.seconds} onChange={(seconds) => change({ seconds })} />
                  <NumberField id="am-takes" label="Takes per request" min={1} max={16} value={form.takes} onChange={(takes) => change({ takes })} />
                  <NumberField id="am-text" label="Input text limit" unit="characters" min={1} max={200000} value={form.text} onChange={(text) => change({ text })} />
                  <NumberField id="am-audio" label="Input audio limit" unit="MiB" min={1} max={64} value={form.audio} onChange={(audio) => change({ audio })} />
                  <div className="md:col-span-2">
                    <div id="am-default-fields" className="grid gap-3 md:grid-cols-2">
                      {spec.map((option) => {
                        const id = `am-option-${option.name}`, value = form.options[option.name] ?? '';
                        const set = (typed: string) => change({ options: { ...form.options, [option.name]: typed } });
                        const choices = option.values?.length ? option.values.map(String) : isBoolean(option) ? ['true', 'false'] : null;
                        return (
                          <div key={option.name} className={FIELD}>
                            <label htmlFor={id} className="text-sm font-semibold">{option.name.replace(/_/g, ' ')}</label>
                            {choices ? (
                              <NativeSelect id={id} value={value} data-json-field={form.optionKeys[option.name] ?? option.name} onChange={(event) => set(event.target.value)}
                                choices={[{ value: '', label: 'Runtime default' }, ...(value && !choices.includes(value) ? [value] : []).concat(choices).map((one) => ({ value: one, label: one }))]} />
                            ) : (
                              <Input id={id} value={value} data-json-field={form.optionKeys[option.name] ?? option.name} onChange={(event) => set(event.target.value)}
                                {...(isNumber(option) ? { type: 'number', step: ['int', 'integer'].includes(option.type ?? '') ? '1' : 'any', min: option.min, max: option.max } : {})} />
                            )}
                            {option.description && <More summary="Why?"><p className="m-0">{option.description}</p></More>}
                          </div>
                        );
                      })}
                    </div>
                    <p className="m-0 text-sm text-text-muted" id="am-defaults-empty" hidden={spec.length > 0}>
                      {form.family ? 'No request options are declared; additional defaults remain in Advanced.' : 'Choose a model family to see its options.'}</p>
                  </div>
                </section>

                <section id="panel-advanced" data-panel="advanced" hidden={section !== 'advanced'} className="flex flex-col gap-3">
                  <div className={FIELD}>
                    <label htmlFor="am-defaults" className="text-sm font-semibold">Additional generation defaults (JSON)</label>
                    <textarea id="am-defaults" rows={4} className={TEXTAREA} value={form.defaults} spellCheck={false} onChange={(event) => change({ defaults: event.target.value })} />
                    <p className="m-0 text-sm text-text-muted">Use the labelled output fields for declared options. Other saved keys are preserved here.</p>
                  </div>
                  <div className={FIELD}>
                    <label htmlFor="am-session" className="text-sm font-semibold">Session options (JSON)</label>
                    <textarea id="am-session" name="session" rows={6} className={TEXTAREA} value={form.session} spellCheck={false} title={found.family?.note || undefined}
                      onChange={(event) => change({ session: event.target.value })} />
                    <p className="m-0 text-sm text-text-muted" id="am-session-note">{found.family?.note || 'Optional runtime-specific session settings. Saved keys are preserved.'}</p>
                  </div>
                </section>

                <div className="flex gap-3 rounded-md bg-surface-sunken p-3">
                  <span aria-hidden="true">↳</span>
                  <div><strong id="am-save-summary">{`${form.name || 'New audio model'} → ${destinations.join(', ') || 'Choose nodes'}`}</strong>
                    <small id="am-save-detail" className="block text-text-muted">{[device, `${Number(form.ram || 0).toLocaleString()} MiB host RAM`, kinds[found.kind] || 'Choose a task'].join(' · ')}</small></div>
                </div>
                <div id="am-message" role="alert" hidden={!message}>{message && <Alert tone="danger" title={message} />}</div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button id="am-submit" type="submit" variant="primary" disabled={submitOff}>{submitLabel}</Button>
                  <Button id="am-reset" type="button" onClick={discard}>Discard changes</Button>
                  <span id="am-draft-status" className="ms-auto text-sm text-text-muted" role="status">{dirty ? 'Unsaved draft' : selected ? 'Saved configuration' : 'Review setup, then add model'}</span>
                </div>
                <span id="am-saved" className="block text-sm text-success" role="status">{saved}</span>
              </form>
            </Card>
          </section>
        </fieldset>
      </div>
    </div>
  );
}

/** A number with its unit beside it and, when given, why it matters (model_form.html `number`). */
