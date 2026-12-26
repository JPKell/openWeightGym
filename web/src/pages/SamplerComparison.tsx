import { apiFetch } from '@jpkell/auth-client';
import { Alert, Button, Card, cn, Input, PageHeader, TextArea } from '@jpkell/ui';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { shellQuery } from '../api';
import { ComparisonGrid } from '../components/ComparisonGrid';
import { running, summary, type Lines } from '../components/comparison';
import { NativeSelect } from '../components/NativeSelect';
import { TwoClickButton } from '../components/TwoClickButton';
import { formatInstant } from '../time';
import { base64, cfgLocked, referenceProblem, referenceRules, type Asset, type ImageModel, type Job, type State } from './images/api';
import { movedEarlier, ReferenceRow } from './images/References';
import { imageSpec } from './media-models/profiles';

/** The form as typed, per model. */
interface Form {
  prompt: string; negative_prompt: string; width: string; height: string; steps: string; cfg_scale: string; guidance: string;
  seed: string; n: string; reference_megapixels: string; strength: string;
}
interface Draft { values: Form; references: string[] }
type Kind = 'scheduler' | 'sampler';

const STORE = 'sampler-comparison';
const randomSeed = () => String(Math.floor(Math.random() * 2147483647));
const blank = (): Form => ({ prompt: '', negative_prompt: '', width: '1024', height: '1024', steps: '', cfg_scale: '', guidance: '', seed: randomSeed(),
  n: '1', reference_megapixels: '1', strength: '0.75' });
const keptWide = () => { try { return JSON.parse(localStorage.getItem(`${STORE}:wide`) ?? 'null') === true; } catch { return false; } };
const mirrorwall = <T,>(path: string, init?: { method?: string; json?: unknown }) => apiFetch<T>(`/mirrorwall-api/${path}`, init);
const sweptRuns = (jobs: Job[]) => jobs.filter((row) => row.settings?.sweep?.sampler || row.settings?.sweep?.scheduler);
const listed = (value: unknown) => (Array.isArray(value) ? value.length : '—');

/** A model's defaults for the fields its family uses, kept on top of what was typed (the prompt stays). */
function defaultsFor(model: ImageModel | undefined, now: Form): Form {
  const workflow = model?.image_workflow ?? {}, defaults = { ...imageSpec(workflow.family).defaults, ...(workflow.defaults ?? {}) };
  const text = (value: unknown, fallback: string) => (value === undefined || value === null ? fallback : String(value));
  return { ...now, width: text(defaults.width, now.width), height: text(defaults.height, now.height), steps: text(defaults.steps, now.steps),
    cfg_scale: cfgLocked(workflow) ? '1' : text(defaults.cfg_scale, now.cfg_scale), guidance: text(defaults.guidance, now.guidance),
    reference_megapixels: String(workflow.reference_megapixels || 1) };
}

/**
 * Models → Sampler comparison: one prompt through every chosen scheduler × sampler as one ordinary
 * image job (`POST /mirrorwall-api/jobs` with a scheduler-then-sampler sweep, one seed), its lines read
 * from `/mirrorwall-api/jobs/ID/lines` into the shared comparison grid. Each model keeps its unsent
 * form and references; models that take reference images get them on every combination.
 */
export function SamplerComparison() {
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const [data, setData] = useState<(State & { comparison_images?: number }) | null>(null);
  const [modelId, setModelId] = useState('');
  const [values, setValues] = useState<Form>(blank);
  const [references, setReferences] = useState<string[]>([]);
  const [sizes, setSizes] = useState<Record<string, { width: number; height: number }>>({});
  const [chosen, setChosen] = useState<Record<Kind, string[]>>({ scheduler: [], sampler: [] });
  const [job, setJob] = useState<{ id: string; status: string } | null>(null);
  const [found, setFound] = useState<Lines | null>(null);
  const [runs, setRuns] = useState<Job[]>([]);
  const [earlier, setEarlier] = useState('');
  const [message, setMessage] = useState({ text: 'Loading image models…', problem: false });
  const [wide, setWideValue] = useState(keptWide);
  const [uploading, setUploading] = useState(false);
  const drafts = useRef(new Map<string, Draft>());
  const form = useRef<HTMLFormElement>(null);
  const timer = useRef<number>(0);
  const openRef = useRef('');

  const say = (text: string, problem = false) => setMessage({ text, problem });
  const models = data?.models ?? [];
  const model = models.find((one) => one.id === modelId);
  const workflow = model?.image_workflow ?? {}, spec = imageSpec(workflow.family), limits = workflow.limits ?? {};
  const locked = cfgLocked(workflow);
  const rules = referenceRules(workflow, values.reference_megapixels);
  const limit = data?.comparison_images || 512;

  // Every change is kept as this model's draft at once; choosing another model restores that one's (QA-075).
  useEffect(() => { if (modelId) drafts.current.set(modelId, { values, references }); }, [modelId, values, references]);
  const change = (name: keyof Form, value: string) => setValues((now) => ({ ...now, [name]: value }));
  const switchModel = (id: string, list = models) => {
    const draft = drafts.current.get(id);
    setModelId(id);
    setValues((now) => draft?.values ?? defaultsFor(list.find((one) => one.id === id), now));
    setReferences(draft?.references ?? []);
  };

  const setWide = (next: boolean) => { setWideValue(next); try { localStorage.setItem(`${STORE}:wide`, JSON.stringify(next)); } catch { /* storage blocked */ } };
  const statusOf = (id: string) => (id === job?.id ? job.status : runs.find((row) => row.id === id)?.status);

  const reloadRuns = async () => {
    try { setRuns(sweptRuns((await mirrorwall<State>('state')).jobs ?? [])); } catch (error) { say((error as Error).message, true); }
  };

  /** Read the open run's lines; poll while it still makes images. */
  const refresh = async (id: string) => {
    window.clearTimeout(timer.current);
    let lines: Lines;
    try { lines = await mirrorwall<Lines>(`jobs/${encodeURIComponent(id)}/lines`); } catch (error) {
      if (openRef.current !== id) return;
      say((error as Error).message, true);
      timer.current = window.setTimeout(() => void refresh(id), 4000);
      return;
    }
    if (openRef.current !== id) return;
    setFound(lines);
    setJob({ id, status: lines.status });
    setRuns((now) => now.map((row) => (row.id === id ? { ...row, status: lines.status } : row)));
    const done = summary(lines.lines);
    if (running(lines.status)) {
      say((lines.status === 'paused' ? 'Paused · ' : lines.status === 'cancelling' ? 'Stopping · ' : 'Running · ') + done + (lines.progress?.stage === 'queued' ? ' · waiting for the GPU' : ''));
      timer.current = window.setTimeout(() => void refresh(id), lines.status === 'paused' ? 4000 : 1500);
    } else {
      say(`Comparison ${lines.status === 'completed' ? 'complete' : lines.status}: ${done}.` + (lines.lines.some((line) => line.state === 'failed')
        ? ' Failed combinations show the reason; a sampler or scheduler this model’s runtime does not offer is refused.' : ''));
    }
  };
  const open = (id: string) => {
    openRef.current = id;
    setEarlier(id); setJob({ id, status: 'in_progress' }); setFound(null);
    void refresh(id);
  };
  const closeRun = (ids: string[]) => {
    if (!job || !ids.includes(job.id)) return;
    window.clearTimeout(timer.current);
    openRef.current = ''; setJob(null); setFound(null); setEarlier('');
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);

  useEffect(() => {
    void (async () => {
      try {
        const state = await mirrorwall<State & { comparison_images?: number }>('state');
        setData(state);
        setChosen({ scheduler: state.schedulers, sampler: state.samplers });
        setSizes(Object.fromEntries(state.references.filter((row) => row.width).map((row) => [row.id, { width: row.width, height: row.height }])));
        const swept = sweptRuns(state.jobs ?? []);
        setRuns(swept);
        if (!state.models.length) { say('No image models are available to you. Add one under Models → Images.'); return; }
        switchModel(state.models[0].id, state.models);
        say('Choose the prompt and settings, untick samplers or schedulers you do not want, then Run comparison.');
        const latest = swept.find((row) => running(row.status));
        if (latest) open(latest.id);
      } catch (error) { say((error as Error).message, true); }
    })();
  }, []);  // eslint-disable-line react-hooks/exhaustive-deps -- loaded once

  const n = Math.max(1, Number(values.n) || 1);
  const totalImages = chosen.scheduler.length * chosen.sampler.length * n;
  const problem = model ? referenceProblem(rules, references, sizes, null) : '';
  const count = `${chosen.scheduler.length} scheduler${chosen.scheduler.length === 1 ? '' : 's'} × ${chosen.sampler.length} sampler${chosen.sampler.length === 1 ? '' : 's'}`
    + `${n > 1 ? ` × ${n}` : ''} = ${totalImages} image${totalImages === 1 ? '' : 's'}` + (totalImages > limit ? ` · at most ${limit}; untick some` : '') + (problem ? ` · ${problem}` : '');
  const busy = Boolean(job && running(job.status));
  const showReferences = Boolean(model) && rules.most > 0;
  const referenceFields = references.length > 0;
  const strengthShown = rules.editing && referenceFields;

  /** The request the job runs: the settings once, with the scheduler as the outer sweep so each scheduler tries every sampler. */
  const run = async (event: FormEvent) => {
    event.preventDefault();
    if (!model) return;
    if (!values.prompt.trim()) { say('Write a prompt first.', true); document.getElementById('sc-prompt')?.focus(); return; }
    if (!form.current?.reportValidity()) { say('Check the highlighted settings.', true); return; }
    const asked: Record<string, unknown> = { model: model.id, prompt: values.prompt, width: Number(values.width), height: Number(values.height),
      steps: Number(values.steps), seed: Number(values.seed), n: Number(values.n) };
    if (spec.negative) { asked.cfg_scale = Number(values.cfg_scale); if (values.negative_prompt.trim()) asked.negative_prompt = values.negative_prompt; }
    if (spec.guidance) asked.guidance = Number(values.guidance);
    const body: Record<string, unknown> = { request: asked, sweep: { scheduler: chosen.scheduler, sampler: chosen.sampler } };
    if (references.length) {
      body.references = [...references];
      asked.reference_megapixels = Number(values.reference_megapixels);
      if (rules.editing) asked.strength = Number(values.strength);
    }
    try {
      const started = await mirrorwall<{ id: string }>('jobs', { method: 'POST', json: body });
      say(`Started ${totalImages} images. They are saved to your image library as they finish; you can leave this page and open the comparison again later.`);
      open(started.id);
      void reloadRuns();
    } catch (error) { say((error as Error).message, true); }
  };

  const control = async (action: string) => {
    if (!job) return;
    try { await mirrorwall(`jobs/${encodeURIComponent(job.id)}`, { method: 'POST', json: { action } }); } catch (error) { say((error as Error).message, true); }
    void refresh(job.id);
  };
  const deleteRun = async () => {
    if (!earlier) return;
    try {
      await mirrorwall(`jobs/${encodeURIComponent(earlier)}`, { method: 'DELETE' });
      closeRun([earlier]); say('Deleted the comparison and its images.');
    } catch (error) { say((error as Error).message, true); }
    void reloadRuns();
  };
  const clearRuns = async () => {
    try {
      const cleared = await mirrorwall<{ deleted: string[]; running?: number }>('comparisons', { method: 'DELETE' });
      closeRun(cleared.deleted);
      say(`Deleted ${cleared.deleted.length} comparison${cleared.deleted.length === 1 ? '' : 's'} and their images.`
        + (cleared.running ? ` ${cleared.running} still running ${cleared.running === 1 ? 'was' : 'were'} kept.` : ''));
    } catch (error) { say((error as Error).message, true); }
    void reloadRuns();
  };

  const upload = async (files: File[]) => {
    setUploading(true);
    try {
      let list = [...references];
      for (const file of files) {
        if (list.length >= rules.most) break;
        if (file.size > 20 * 1024 * 1024) throw new Error('Reference files must be 20 MiB or smaller.');
        const row = await mirrorwall<Asset>('assets', { method: 'POST', json: { filename: file.name, kind: 'reference', b64_json: await base64(file) } });
        if (row.width) setSizes((now) => ({ ...now, [row.id]: { width: row.width, height: row.height } }));
        setData((now) => (now ? { ...now, references: [row, ...now.references] } : now));
        list = [...list, row.id];
        setReferences(list);
      }
      if (message.problem) say('');
    } catch (error) { say((error as Error).message, true); } finally { setUploading(false); }
  };

  const field = (name: keyof Form, label: string, more: Record<string, unknown> = {}) => (
    <div>
      <label htmlFor={`sc-${name === 'cfg_scale' ? 'cfg' : name === 'reference_megapixels' ? 'reference-mp' : name}`} className="mb-1 block text-sm font-semibold">{label}</label>
      <Input id={`sc-${name === 'cfg_scale' ? 'cfg' : name === 'reference_megapixels' ? 'reference-mp' : name}`} name={name} type="number"
        value={values[name]} onChange={(event) => change(name, event.target.value)} {...more} />
    </div>
  );
  const choices = (kind: Kind, title: string, hint: string, all: string[]) => (
    <Card title={title} actions={(
      <div className="flex gap-1">
        <Button variant="secondary" data-sc-all={kind} onClick={() => setChosen((now) => ({ ...now, [kind]: all }))}>All</Button>
        <Button variant="secondary" data-sc-none={kind} onClick={() => setChosen((now) => ({ ...now, [kind]: [] }))}>None</Button>
      </div>
    )}>
      <p className="mb-2 mt-0 text-sm text-text-muted">{hint}</p>
      <fieldset id={`sc-${kind}s`} className="m-0 grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-x-3 gap-y-1 border-0 p-0">
        <legend className="sr-only">{title} to try</legend>
        {all.map((value) => (
          <label key={value} className="flex items-center gap-1.5 font-mono text-[13px] [overflow-wrap:anywhere]">
            <input type="checkbox" className="size-4 accent-highlight" name={kind} value={value} checked={chosen[kind].includes(value)}
              onChange={(event) => setChosen((now) => ({ ...now, [kind]: event.target.checked ? all.filter((one) => now[kind].includes(one) || one === value) : now[kind].filter((one) => one !== value) }))} />
            <span>{value}</span>
          </label>
        ))}
      </fieldset>
    </Card>
  );

  const lines = found?.lines ?? [];
  const paused = found?.status === 'paused';
  const next = found && running(found.status) && !paused ? lines.find((line) => line.state === 'waiting')?.line ?? null : null;
  const earlierStatus = earlier ? statusOf(earlier) : undefined;
  const label = (row: Job) => {
    const sweep = row.settings?.sweep ?? {};
    return `${row.model || row.settings?.request?.model || 'Image run'} · ${listed(sweep.scheduler)}×${listed(sweep.sampler)} · `
      + (row.created ? formatInstant(new Date(row.created * 1000).toISOString(), preferences) : '');
  };

  return (
    <div id="samplers" className="flex flex-col gap-4">
      <PageHeader title="Sampler comparison" breadcrumbs={[{ label: 'Images', href: '/models/images' }, { label: 'Sampler comparison' }]} actions={(
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="sc-earlier" className="sr-only">Earlier comparisons</label>
          <NativeSelect id="sc-earlier" className="max-w-80" value={runs.some((row) => row.id === earlier) ? earlier : ''}
            choices={[{ value: '', label: 'Earlier comparisons…' }, ...runs.map((row) => ({ value: row.id, label: label(row) }))]}
            onChange={(event) => { const id = event.target.value; setEarlier(id); if (id) open(id); }} />
          <TwoClickButton id="sc-delete-run" label="Delete run" confirm="Delete this run and its images?" reset={earlier}
            disabled={!earlier || running(earlierStatus)} onConfirm={() => void deleteRun()} />
          <TwoClickButton id="sc-clear-runs" label="Clear all" confirm="Delete every finished comparison and its images?"
            disabled={!runs.some((row) => !running(statusOf(row.id)))} onConfirm={() => void clearRuns()} />
          <a href="/docs/model-guides/sampler-comparison" className="text-sm text-highlight">Help</a>
        </div>
      )} />
      {message.problem && <div id="sc-error" role="alert"><Alert tone="danger" title="Sampler comparison">{message.text}</Alert></div>}
      <p id="sc-status" role="status" aria-live="polite" className="m-0 text-sm text-text-muted">{message.problem ? '' : message.text}</p>
      <div id="sc-layout" data-wide={wide ? '' : undefined}
        className={cn('grid items-start gap-4', wide ? 'grid-cols-1' : 'grid-cols-1 min-[1001px]:grid-cols-[minmax(300px,380px)_minmax(0,1fr)]')}>
        <form id="sc-form" ref={form} hidden={wide} noValidate className="flex min-w-0 flex-col gap-4" onSubmit={(event) => void run(event)}>
          <Card title="Prompt and settings">
            <p className="mb-3 mt-0 text-sm text-text-muted">Every combination uses these settings and the same seed, so only the sampler and scheduler differ.</p>
            <div className="flex flex-col gap-3">
              <h4 className="m-0 text-sm font-semibold uppercase tracking-wide text-text-muted">Model and prompt</h4>
              <div>
                <label htmlFor="sc-model" className="mb-1 block text-sm font-semibold">Image model</label>
                <NativeSelect id="sc-model" name="model" required value={modelId} choices={models.map((one) => ({ value: one.id, label: one.id }))}
                  onChange={(event) => switchModel(event.target.value)} />
                <small id="sc-model-note" className="text-xs text-text-muted">{model ? spec.label + (workflow.exclusive ? ' · exclusive model entry' : ' · shared residency') : ''}</small>
              </div>
              <div>
                <label htmlFor="sc-prompt" className="mb-1 block text-sm font-semibold">Prompt</label>
                <TextArea id="sc-prompt" name="prompt" rows={4} maxLength={24000} required value={values.prompt} onChange={(event) => change('prompt', event.target.value)} />
              </div>
              <div id="sc-negative-wrap" hidden={!spec.negative}>
                <label htmlFor="sc-negative" className="mb-1 block text-sm font-semibold">Negative prompt</label>
                <TextArea id="sc-negative" name="negative_prompt" rows={2} maxLength={24000} value={values.negative_prompt}
                  onChange={(event) => change('negative_prompt', event.target.value)} />
              </div>
              <h4 className="m-0 mt-1 text-sm font-semibold uppercase tracking-wide text-text-muted">Settings</h4>
              <div className="grid grid-cols-2 gap-3">
                {field('width', 'Width', { min: 256, max: limits.max_width || 2048, step: spec.alignment, required: true })}
                {field('height', 'Height', { min: 256, max: limits.max_height || 2048, step: spec.alignment, required: true })}
                {field('steps', 'Steps', { min: 1, max: limits.max_steps || 100, step: 1, required: true })}
                <div id="sc-cfg-wrap" hidden={!spec.negative}>{field('cfg_scale', 'CFG scale', { min: 0, max: 30, step: 0.1, required: spec.negative, disabled: locked })}</div>
                <div id="sc-guidance-wrap" hidden={!spec.guidance}>{field('guidance', 'Distilled guidance', { min: 0, max: 20, step: 0.1, required: spec.guidance })}</div>
                <div>
                  <label htmlFor="sc-seed" className="mb-1 block text-sm font-semibold">Seed</label>
                  <div className="flex gap-1">
                    <Input id="sc-seed" name="seed" type="number" min={0} max={2147483647} step={1} required value={values.seed} onChange={(event) => change('seed', event.target.value)} />
                    <Button id="sc-new-seed" variant="secondary" aria-label="Choose a new random seed" onClick={() => change('seed', randomSeed())}>New</Button>
                  </div>
                </div>
                <div>
                  {field('n', 'Images per combination', { min: 1, max: 4, step: 1, required: true })}
                  <small className="text-xs text-text-muted">More than one adds the next seeds.</small>
                </div>
              </div>
              <small id="sc-cfg-note" hidden={!(locked && spec.negative)} className="text-xs text-text-muted">
                This shared-residency model was measured at CFG 1, so its CFG stays 1. An exclusive model entry may change it.
              </small>
              <div id="sc-reference-box" hidden={!showReferences} className="flex flex-col gap-2">
                <h4 className="m-0 mt-1 text-sm font-semibold uppercase tracking-wide text-text-muted">Reference images</h4>
                <p id="sc-reference-help" className="m-0 text-sm text-text-muted">
                  {(rules.editing ? 'Optional: one starting image that every combination redraws.'
                    : `Optional: up to ${rules.most} image${rules.most === 1 ? '' : 's'}, used by every combination.`) + (rules.upscaler ? ' Small images are enlarged first.' : '')}
                </p>
                <label htmlFor="sc-upload" className="text-sm font-semibold">Add images</label>
                <input id="sc-upload" type="file" accept="image/png,image/jpeg,image/webp" multiple disabled={uploading || references.length >= rules.most}
                  className="text-sm" onChange={(event) => { const files = [...(event.target.files ?? [])]; event.target.value = ''; void upload(files); }} />
                <label htmlFor="sc-saved" className="sr-only">Saved references</label>
                <NativeSelect id="sc-saved" value="" disabled={references.length >= rules.most}
                  choices={[{ value: '', label: 'Add a saved reference…' }, ...(data?.references ?? []).filter((row) => !references.includes(row.id)).map((row) => ({ value: row.id, label: row.filename || row.id }))]}
                  onChange={(event) => { const id = event.target.value; if (id) setReferences((now) => [...now, id]); }} />
                <div id="sc-references" className="grid gap-2">
                  {references.map((id, index) => (
                    <ReferenceRow key={id} id={id} index={index} className="ig-reference" name={data?.references.find((row) => row.id === id)?.filename} size={sizes[id]}
                      onUp={() => setReferences((now) => movedEarlier(now, index))} onRemove={() => setReferences((now) => now.filter((one) => one !== id))} />
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div id="sc-reference-mp-wrap" hidden={!referenceFields}>
                    {field('reference_megapixels', 'Reference size (MP)', { min: 0.1, max: workflow.reference_megapixels || 1, step: 0.01, required: referenceFields })}
                  </div>
                  <div id="sc-strength-wrap" hidden={!strengthShown}>
                    {field('strength', 'Image strength', { min: 0.05, max: 1, step: 0.05, required: strengthShown })}
                    <small className="text-xs text-text-muted">Lower keeps more of the source.</small>
                  </div>
                </div>
              </div>
            </div>
          </Card>
          {choices('scheduler', 'Schedulers', 'Each scheduler is tried with every sampler.', data?.schedulers ?? [])}
          {choices('sampler', 'Samplers', 'Untick the ones you do not want.', data?.samplers ?? [])}
          <Card>
            <div className="flex flex-wrap items-center gap-2">
              <Button id="sc-run" type="submit" disabled={!totalImages || totalImages > limit || !model || Boolean(problem) || busy}>Run comparison</Button>
              <Button id="sc-pause" variant="secondary" hidden={!busy} onClick={() => void control(paused ? 'resume' : 'pause')}>{paused ? 'Resume' : 'Pause'}</Button>
              <Button id="sc-stop" variant="danger" hidden={!busy} onClick={() => void control('cancel')}>Stop</Button>
              <span id="sc-count" aria-live="polite" className="text-sm text-text-muted">{count}</span>
            </div>
          </Card>
        </form>
        <div className={cn('min-w-0', !wide && 'min-[1001px]:sticky min-[1001px]:top-3')}>
          <ComparisonGrid prefix="sc" store={STORE} run={job?.id ?? ''} varied={['scheduler', 'sampler']} captions={['sampler', 'scheduler']}
            lines={lines} active={next} progress={found?.progress} title="Results" help="Run a comparison or open an earlier one."
            tools={(
              <Button id="sc-hide-settings" variant="secondary" aria-controls="sc-form" aria-pressed={wide} onClick={() => setWide(!wide)}>
                {wide ? 'Show settings' : 'Hide settings'}
              </Button>
            )} />
        </div>
      </div>
    </div>
  );
}
