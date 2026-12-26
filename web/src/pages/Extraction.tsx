import { apiFetch } from '@jpkell/auth-client';
import { Alert, Badge, Button, Card, Input, Markdown, PageHeader, TextArea, cn } from '@jpkell/ui';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { shellQuery } from '../api';
import { copyText } from '../clipboard';
import { DisclosureCard } from '../components/DisclosureCard';
import { Labelled } from '../components/Labelled';
import { NativeSelect } from '../components/NativeSelect';
import { ChoicePills } from '../components/links';
import { Table, Td } from '../components/Table';
import { TwoClickButton } from '../components/TwoClickButton';
import { formatInstant } from '../time';
import {
  API, FORMATS, MEDIA, TASKS, blank, busy, canonical, csvAllowed, draftFrom, parseCorrection, reconciliation, resultState, settled, specFor,
  stale, successful, terminal, token, type Asset, type Draft, type Item, type Job, type Models, type Preset, type ReceiptItem, type VisionModel,
} from './extraction/api';

const call = <T,>(path: string, init?: Parameters<typeof apiFetch>[1]) => apiFetch<T>(API + path, init);
const send = <T,>(path: string, method: string, json: unknown, headers?: Record<string, string>) => call<T>(path, { method, json, headers });
const message = (why: unknown) => (why instanceof Error && why.message ? why.message : String(why));
const TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const source = (id: string) => `${API}assets/${id}?prepared=1`;
const download = (href: string) => { const link = Object.assign(document.createElement('a'), { href, download: '' }); link.click(); };

/**
 * Image extraction: describe an image, read its text, a receipt, a table or custom fields with a
 * permitted vision model, then check and correct the result against the image. Each image keeps its
 * own settings while the page is open; the optional batch inbox runs several images, each as its own job.
 */
export function Extraction() {
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  // One mutable store for the images, their jobs and drafts, as the async runs update them; `refresh` redraws.
  const store = useRef({ records: new Map<string, Item>(), jobs: new Map<string, Job>(), defaults: blank(), active: '' });
  const [, setTick] = useState(0);
  const refresh = useCallback(() => setTick((tick) => tick + 1), []);
  const [models, setModels] = useState<VisionModel[]>([]);
  const [maxMib, setMaxMib] = useState<number | undefined>();
  const [loadingModels, setLoadingModels] = useState(true);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [preset, setPreset] = useState('');
  const [presetName, setPresetName] = useState('');
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [batch, setBatch] = useState(false);
  const [view, setView] = useState<'preview' | 'raw'>('preview');
  const [search, setSearch] = useState('');
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [open, setOpen] = useState({ presets: false, history: false, api: false });
  const file = useRef<HTMLInputElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const timer = useRef<number>(undefined);
  const alive = useRef(true);

  const { records, jobs } = store.current;
  const current = records.get(store.current.active);
  const draft = current?.settings ?? store.current.defaults;
  const job = current?.job ?? null;
  const ready = successful(job);
  const chosen = models.find((model) => model.id === draft.model);
  const failure = (why: unknown) => setError(message(why));

  /** Change the shown image's settings (or the settings new images start from). */
  const change = (part: Partial<Draft>) => {
    const next = settled({ ...draft, ...part });
    if (current) current.settings = next; else store.current.defaults = next;
    refresh();
  };
  const choose = (id: string) => { store.current.active = id; setError(''); refresh(); };

  const poll = useCallback(async function poll() {
    const { records, jobs } = store.current;
    try {
      await Promise.all([...jobs.values()].filter((one) => !terminal(one)).map(async (previous) => {
        const next = await call<Job>(`jobs/${previous.id}`);
        jobs.set(next.id, next);
        for (const item of records.values()) if (item.job?.id === next.id) item.job = next;
      }));
      if (!alive.current) return;
      if (![...records.values()].some(busy)) setStatus('Extraction finished. Review the result against its source.');
    } catch (why) { if (alive.current) failure(why); }
    refresh();
    schedule();
  }, [refresh]);

  function schedule() {
    window.clearTimeout(timer.current);
    const { records, jobs } = store.current;
    if (alive.current && ([...records.values()].some(busy) || [...jobs.values()].some((one) => !terminal(one)))) timer.current = window.setTimeout(() => { void poll(); }, 900);
  }

  async function loadModels() {
    setLoadingModels(true);
    try {
      const value = await call<Models>('models');
      setModels(value.models);
      setMaxMib(value.max_mib);
      const defaults = store.current.defaults;
      defaults.model ||= value.models.find((model) => !model.hosted && !model.role)?.id ?? value.models[0]?.id ?? '';
      setError('');
    } finally { setLoadingModels(false); }
  }
  async function loadPresets() { setPresets((await call<{ presets: Preset[] }>('presets')).presets); }
  async function history(older = false) {
    const listing = await call<{ data: Job[]; next_cursor: string | null }>(`jobs${older && cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);
    setCursor(listing.next_cursor);
    const { records, jobs, defaults } = store.current;
    for (const one of listing.data) {
      jobs.set(one.id, one);
      if (one.asset && !records.has(one.asset_id)) records.set(one.asset_id, { asset: one.asset, settings: draftFrom(one.spec, defaults), selected: false, job: one, correction: null, rawDraft: null });
    }
    if (!store.current.active && records.size) store.current.active = records.keys().next().value!;
    refresh();
    schedule();
  }
  const reload = () => loadModels().then(() => history()).catch(failure);

  useEffect(() => {
    alive.current = true;
    Promise.all([loadModels(), loadPresets()]).then(() => history()).catch(failure);
    return () => { alive.current = false; window.clearTimeout(timer.current); };
  }, []);

  async function upload(files: File[]) {
    if (uploading || !files.length) return;
    if (files.length > 20) { failure(new Error('Add at most twenty images at a time.')); return; }
    setUploading(true);
    try {
      for (const one of files) {
        if (!TYPES.includes(one.type) || (maxMib && one.size > maxMib * 1024 * 1024)) throw new Error(`Use PNG, JPEG or WebP images${maxMib ? ` of at most ${maxMib} MiB` : ''}.`);
        const form = new FormData();
        form.append('image', one);
        const asset = await call<Asset>('assets', { method: 'POST', body: form });
        const from = store.current.records.get(store.current.active)?.settings ?? store.current.defaults;
        store.current.records.set(asset.id, { asset, settings: structuredClone(from), selected: true, job: null, correction: null, rawDraft: null });
        if (!store.current.active) store.current.active = asset.id;
      }
      if (store.current.records.size > 1) setBatch(true);
      setStatus(`${files.length} image${files.length === 1 ? '' : 's'} uploaded. Choose a task and extract.`);
    } catch (why) { failure(why); } finally {
      setUploading(false);
      if (file.current) file.current.value = '';
      refresh();
    }
  }

  async function submit(item: Item) {
    if (busy(item)) return;
    item.submitting = true;
    refresh();
    try {
      const spec = specFor(item.asset.id, item.settings);
      if (item.job?.id) spec.retry_of = item.job.id;
      // A retry of the same request after a lost answer reuses its key, so the server starts it at most once.
      const fingerprint = JSON.stringify(canonical(spec));
      const key = item.pending?.fingerprint === fingerprint ? item.pending.token : token();
      item.pending = { fingerprint, token: key };
      const made = await send<Job>('jobs', 'POST', spec, { 'idempotency-key': key });
      item.pending = null;
      item.job = made; item.correction = null; item.rawDraft = null;
      store.current.jobs.set(made.id, made);
    } finally { item.submitting = false; }
  }
  async function run(selected: Item[]) {
    setError('');
    setStatus('Submitting extraction…');
    try {
      for (const item of selected) { await submit(item); refresh(); }
      setStatus('Submitted to the normal inference queue. Each image keeps its own task and result.');
    } catch (why) { failure(why); }
    refresh();
    schedule();
  }

  async function saveReview(reviewed: boolean) {
    const item = current;
    if (!item || !successful(item.job)) return;
    try {
      if (item.rawDraft != null) {
        const parsed = parseCorrection(item.rawDraft);
        if (typeof parsed === 'string') throw new Error(parsed);
        item.correction = parsed;
      }
      const saved = await send<Job>(`jobs/${item.job.id}/review`, 'PATCH', { revision: item.job.revision, data: item.correction ?? item.job.data, reviewed });
      item.job = saved; item.correction = null; item.rawDraft = null;
      store.current.jobs.set(saved.id, saved);
      setError('');
      setStatus(`Saved correction revision ${saved.revision}. Original output is retained.`);
    } catch (why) { failure(why); }
    refresh();
  }

  async function cancel(ids: string[]) {
    try {
      for (const id of ids) {
        const stopped = await send<Job>(`jobs/${id}/cancel`, 'POST', {});
        store.current.jobs.set(stopped.id, stopped);
        for (const item of records.values()) if (item.job?.id === stopped.id) item.job = stopped;
      }
      if (ids.length > 1 || !current?.job || current.job.id !== ids[0]) setStatus('Active extractions cancelled. Completed results are kept.');
    } catch (why) { failure(why); }
    refresh();
  }

  async function remove() {
    const item = current;
    if (!item || busy(item)) return;
    try {
      const owned: Job[] = [];
      let next = '';
      do {
        const listing = await call<{ data: Job[]; next_cursor: string | null }>(`jobs${next ? `?cursor=${encodeURIComponent(next)}` : ''}`);
        owned.push(...listing.data.filter((one) => one.asset_id === item.asset.id));
        next = listing.next_cursor ?? '';
      } while (next);
      if (owned.some((one) => !terminal(one))) throw new Error('Cancel this image’s active extractions before deleting it.');
      for (const one of owned) { await call(`jobs/${one.id}`, { method: 'DELETE' }); jobs.delete(one.id); }
      // An image with jobs goes with its last one; one without is deleted itself.
      if (!owned.length) await call(`assets/${item.asset.id}`, { method: 'DELETE' });
      records.delete(item.asset.id);
      store.current.active = records.keys().next().value ?? '';
      setStatus('Deleted this image and its results.');
    } catch (why) { failure(why); }
    refresh();
  }

  async function savePreset() {
    try {
      const spec = specFor('preset', draft);
      delete spec.asset_id;
      await send('presets', 'POST', { name: presetName, spec });
      await loadPresets();
      setStatus('Extraction settings saved.');
    } catch (why) { failure(why); }
  }
  async function deletePreset() {
    if (!preset) return;
    try { await call(`presets/${preset}`, { method: 'DELETE' }); setPreset(''); await loadPresets(); } catch (why) { failure(why); }
  }
  const applyPreset = (id: string) => {
    setPreset(id);
    const found = presets.find((one) => one.id === id);
    if (!found) return;
    const next = draftFrom(found.spec, store.current.defaults);
    if (current) current.settings = next; else store.current.defaults = next;
    setStatus('Preset applied to this image. Extract to create a new result.');
    refresh();
  };

  const openJob = (one: Job) => {
    if (!one.asset) return;
    const existing = records.get(one.asset_id);
    records.set(one.asset_id, { asset: one.asset, settings: draftFrom(one.spec, store.current.defaults), job: one, correction: null, rawDraft: null, selected: existing?.selected ?? false });
    choose(one.asset_id);
    schedule();
  };

  async function copy() {
    if (!job) return;
    try { await copyText(job.text); setStatus('Output copied.'); } catch {
      setView('raw');
      // Without a clipboard the output is selected for the reader to copy.
      requestAnimationFrame(() => {
        const raw = document.getElementById('raw-output');
        if (!raw) return;
        const range = document.createRange();
        range.selectNodeContents(raw);
        getSelection()?.removeAllRanges();
        getSelection()?.addRange(range);
        raw.focus();
      });
      setStatus('Output selected. Press Ctrl/⌘ C to copy.');
    }
  }

  useEffect(() => {
    const paste = (event: ClipboardEvent) => {
      const files = [...(event.clipboardData?.items ?? [])].filter((one) => one.kind === 'file').map((one) => one.getAsFile()).filter((one): one is File => Boolean(one));
      if (files.length) { event.preventDefault(); void upload(files); }
    };
    document.addEventListener('paste', paste);
    return () => document.removeEventListener('paste', paste);
  });

  // The correction editor says when its JSON cannot be saved; a correction typed in the fields supersedes it.
  const rawProblem = current?.rawDraft != null ? parseCorrection(current.rawDraft) : null;
  useEffect(() => { editor.current?.setCustomValidity(typeof rawProblem === 'string' ? 'Enter a valid JSON object before saving.' : ''); });

  const working = busy(current);
  const isStale = current ? stale(current) : false;
  const shownError = job?.status === 'failed' && !error ? job.error?.message ?? 'The extraction failed.' : error;
  const data = current?.correction ?? job?.data ?? {};
  const tabular = job ? ['receipt', 'table'].includes(job.task) : false;
  const markdown = ready && job.output_format === 'markdown' && !tabular;
  const anyActive = [...jobs.values()].some((one) => !terminal(one));
  const shownRecords = [...records.values()];
  const matching = shownRecords.filter((item) => item.asset.name.toLowerCase().includes(search.toLowerCase()));
  const warnings = isStale ? 'Settings changed. Extract to create a new result; the current output uses the previous settings.'
    : (job?.warnings ?? []).map((warning) => warning.code.replaceAll('_', ' ') + (warning.path ? `: ${warning.path}` : '')).join(' · ');

  const correctField = (key: string, value: string) => {
    if (!current?.job) return;
    current.correction = structuredClone(current.correction ?? current.job.data);
    current.correction[key] = value === '' ? null : value;
    current.rawDraft = null;
    refresh();
  };
  const correctRaw = (text: string) => {
    if (!current) return;
    current.rawDraft = text;
    const parsed = parseCorrection(text);
    if (typeof parsed !== 'string') current.correction = parsed;
    refresh();
  };
  const reviewButton = (id: string, hidden = false) => (
    <Button id={id} variant="secondary" className="shrink-0 whitespace-nowrap" aria-pressed={Boolean(job?.reviewed)} hidden={hidden} onClick={() => { if (job) void saveReview(!job.reviewed); }}>
      {job?.reviewed ? 'Reviewed ✓' : 'Mark reviewed'}
    </Button>
  );

  const actions = (
    <>
      <Button id="toggle-batch" variant="secondary" aria-expanded={batch} aria-controls="inbox-panel" onClick={() => setBatch(!batch)}>{batch ? 'Hide batch' : 'Batch inbox'}</Button>
      <Button id="refresh-history" variant="secondary" onClick={() => { void reload(); }}>Refresh history</Button>
    </>
  );

  return (
    <div id="extraction-workspace" data-batch={batch ? 'open' : 'closed'} className="flex flex-col gap-4">
      <PageHeader title="Image extraction" actions={actions} />
      <div id="error-notice" hidden={!shownError}>
        <Alert tone="danger" title="The extraction could not continue"
          action={<Button id="retry" variant="secondary" onClick={() => { if (!current || !models.length) void reload(); else void run([current]); }}>Retry extraction</Button>}>
          <span id="error-message">{shownError}</span>
        </Alert>
      </div>
      <div id="model-notice" hidden={loadingModels || models.length > 0}>
        <Alert tone="warning" title="No vision model">No permitted vision model supports JSON Schema output. Configure a projector in Models or confirm Vision + JSON Schema support for a Cloud APIs mapping.</Alert>
      </div>
      <div id="action-status" role="status" aria-live="polite" className={cn('text-sm', status && 'border-l-4 border-highlight bg-surface px-3 py-2')}>{status}</div>

      <div className={cn('grid items-start gap-4 min-[761px]:grid-cols-2 min-[1251px]:grid-cols-[minmax(220px,.85fr)_minmax(240px,1fr)_minmax(300px,1.3fr)]',
        batch && 'min-[1701px]:grid-cols-[minmax(210px,.7fr)_minmax(220px,.8fr)_minmax(240px,1fr)_minmax(300px,1.25fr)]')}>
        <section id="inbox-panel" hidden={!batch} className="-order-2 min-w-0 min-[761px]:order-none min-[761px]:col-span-2 min-[1251px]:col-span-3 min-[1701px]:col-span-1">
          <Card title="Image inbox" actions={<Badge tone="info"><span id="batch-count">{shownRecords.filter((item) => item.selected).length} selected</span></Badge>}>
            <label className="sr-only" htmlFor="inbox-search">Search images</label>
            <Input id="inbox-search" type="search" placeholder="Find an image…" value={search} onChange={(event) => setSearch(event.target.value)} />
            <div id="inbox-list" role="group" aria-label="Images" className={cn('mt-3 grid max-h-[600px] gap-1 overflow-auto min-[761px]:grid-cols-2 min-[1251px]:grid-cols-3', batch && 'min-[1701px]:grid-cols-1')}>
              {matching.map((item) => (
                <div key={item.asset.id} className="ex-inbox-item flex items-center gap-2">
                  <input type="checkbox" data-inbox-select className="size-4 accent-highlight" aria-label={`Select ${item.asset.name}`} checked={item.selected}
                    onChange={(event) => { item.selected = event.target.checked; refresh(); }} />
                  <button type="button" aria-current={item.asset.id === store.current.active} onClick={() => choose(item.asset.id)}
                    className={cn('flex min-w-0 flex-1 items-center gap-2 rounded-sm p-2 text-left hover:bg-highlight-soft', item.asset.id === store.current.active && 'bg-highlight-soft')}>
                    <img alt="" data-inbox-thumbnail src={source(item.asset.id)} className="h-12 w-9 border border-border object-cover" />
                    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                      <strong data-inbox-name className="block text-sm">{item.asset.name}</strong>
                      <small data-inbox-detail className="text-text-muted">{item.settings.task} → {item.settings.format.toUpperCase()}</small>
                      {' '}<span data-inbox-status className="whitespace-nowrap rounded-full bg-surface-sunken px-2 py-0.5 text-xs">{item.submitting ? 'Submitting' : item.job?.status.replaceAll('_', ' ') ?? 'Ready'}</span>
                    </span>
                  </button>
                </div>
              ))}
            </div>
            <p id="inbox-empty" hidden={matching.length > 0} className="text-sm text-text-muted">No matching images.</p>
            <Button id="run-batch" variant="secondary" className="mt-3 w-full"
              disabled={uploading || !shownRecords.some((item) => item.selected && !busy(item) && item.settings.model)}
              onClick={() => { void run(shownRecords.filter((item) => item.selected && !busy(item))); }}>Extract selected images</Button>
            <p className="mt-2 text-sm text-text-muted">Each image keeps its own task and result. Batch runs use each image’s settings.</p>
          </Card>
        </section>

        <section id="settings-panel" className="min-w-0 min-[761px]:col-span-2 min-[1251px]:col-span-1">
          <Card title="What do you need?">
            <form id="extraction-form" onSubmit={(event) => { event.preventDefault(); if (current && chosen && !working && !uploading) void run([current]); }}>
              <div className="grid gap-4 min-[761px]:max-[1250px]:grid-cols-2">
                <Labelled id="task" label="Task">
                  <NativeSelect id="task" name="task" value={draft.task} choices={TASKS} onChange={(event) => change({ task: event.target.value as Draft['task'] })} />
                </Labelled>
                <Labelled id="format" label="Output format">
                  <NativeSelect id="format" name="format" value={draft.format} onChange={(event) => change({ format: event.target.value as Draft['format'] })}
                    choices={FORMATS.map((one) => ({ value: one.value, label: one.label, disabled: one.value === 'csv' && !csvAllowed(draft.task) }))} />
                  <p id="format-hint" className="text-sm text-text-muted">{FORMATS.find((one) => one.value === draft.format)?.hint}</p>
                </Labelled>
                <Labelled id="model" label="Vision model">
                  <NativeSelect id="model" name="model" value={draft.model} onChange={(event) => change({ model: event.target.value })}
                    choices={[{ value: '', label: loadingModels && !models.length ? 'Loading permitted models…' : 'Choose a vision model…' },
                      ...models.map((model) => ({ value: model.id, label: `${model.id} · ${model.provider ?? 'Local'}` })),
                      ...(draft.model && !models.some((model) => model.id === draft.model) && !loadingModels ? [{ value: draft.model, label: `${draft.model} · unavailable` }] : [])]} />
                  <p id="model-hint" className="text-sm text-text-muted">
                    {chosen?.role ? 'This role can use its configured local or cloud candidates.' : chosen?.hosted ? `Sent to cloud account: ${chosen.provider}` : 'Processed on your configured local compute nodes.'}
                  </p>
                </Labelled>
                <Labelled id="detail" label="Description detail">
                  <NativeSelect id="detail" name="detail" value={draft.detail} disabled={draft.task !== 'describe'} onChange={(event) => change({ detail: event.target.value })}
                    choices={[{ value: 'concise', label: 'Concise' }, { value: 'detailed', label: 'Detailed' }]} />
                  <p className="text-sm text-text-muted">Text extraction keeps the original language.</p>
                </Labelled>
                <Labelled id="instructions" className="min-[761px]:max-[1250px]:col-span-2" label={<>Instructions <span className="font-normal text-text-muted">optional</span></>}>
                  <TextArea id="instructions" name="instructions" rows={2} placeholder="For example: keep line breaks; omit background text." value={draft.instructions}
                    onChange={(event) => change({ instructions: event.target.value })} />
                </Labelled>
              </div>
              <div id="schema-fields" className="mt-4" hidden={draft.task !== 'custom'}>
                <Labelled id="schema" label="Field schema · JSON Schema">
                  <TextArea id="schema" name="schema" rows={7} spellCheck={false} className="font-mono" value={draft.schema} onChange={(event) => change({ schema: event.target.value })} />
                  <p className="text-sm text-text-muted">Use a closed object schema. Require all fields and use nullable types for missing values.</p>
                </Labelled>
              </div>
              <fieldset className="mt-4 flex flex-col gap-2">
                <legend className="mb-1 text-sm font-semibold">Reading and layout</legend>
                <Check id="keep-breaks" checked={draft.keepBreaks} onChange={(on) => change({ keepBreaks: on })}>Preserve line breaks</Check>
                <Check id="mark-unclear" checked={draft.markUnclear} onChange={(on) => change({ markUnclear: on })}>Mark unreadable text with [unclear]</Check>
                <p className="text-sm text-text-muted">Layout text keeps approximate columns and spacing in a monospace view. Exact typography is outside this format.</p>
                <Check id="temporary" checked={draft.temporary} onChange={(on) => change({ temporary: on })}>Temporary · remove after 24 hours</Check>
                <p className="text-sm text-text-muted">Uncheck to retain for 30 days. Delete sources and results at any time.</p>
              </fieldset>
              <div className="mt-4 flex gap-2">
                <Button id="run" type="submit" className="flex-1" disabled={!current || !chosen || working || uploading}>{working ? 'Extracting…' : 'Extract image'}</Button>
                <Button id="cancel" variant="secondary" hidden={!job || terminal(job)} onClick={() => { if (job) void cancel([job.id]); }}>Cancel</Button>
              </div>
              <p id="run-hint" className="mt-2 text-sm text-text-muted">
                {working ? 'You can switch images while this runs. Closing this page keeps the job running.' : 'Uploads go only to your chosen model route. Temporary sources expire after 24 hours; retained sources after 30 days.'}
              </p>
            </form>
          </Card>
        </section>

        <section id="source-panel" className="-order-1 min-w-0 min-[761px]:order-none">
          <Card title="Source image" actions={<Button id="choose-image" variant="secondary" onClick={() => file.current?.click()}>Choose image</Button>}>
            <input ref={file} type="file" id="image-file" accept={TYPES.join(',')} multiple className="sr-only" aria-label="Upload image"
              onChange={(event) => { void upload([...(event.target.files ?? [])]); }} />
            <div id="drop-zone" tabIndex={0} role="group" aria-label="Image drop area. Drop or paste an image, or press Enter to choose one." data-dragging={dragging ? '' : undefined}
              className={cn('rounded-md border border-dashed border-border-strong bg-surface-sunken p-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus', dragging && 'outline-2 outline-focus')}
              onKeyDown={(event) => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); file.current?.click(); } }}
              onDragOver={(event) => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)}
              onDrop={(event) => { event.preventDefault(); setDragging(false); void upload([...event.dataTransfer.files]); }}>
              <div id="image-stage" hidden={!current} className="mx-auto w-full max-w-[355px]">
                {current && <img id="source-image" alt={current.asset.name} src={source(current.asset.id)} className="block h-auto w-full rounded-xs shadow-md" />}
              </div>
              <div id="source-empty" hidden={Boolean(current)} className="flex min-h-60 flex-col items-center justify-center p-4 text-center">
                <strong>Start with an image</strong>
                <p className="mb-2 text-text-muted">Drop a receipt, document or photo here.</p>
                <Button id="empty-choose" onClick={() => file.current?.click()}>Browse images</Button>
              </div>
            </div>
            <div className="mt-3 flex flex-wrap justify-between gap-2 text-sm">
              <strong id="source-name" className="break-all">{current?.asset.name ?? 'No image selected'}</strong>
              <span id="source-size" className="text-text-muted">{current ? `${current.asset.width} × ${current.asset.height}` : ''}</span>
            </div>
            <p className="mt-2 text-sm text-text-muted">PNG, JPEG or WebP{maxMib ? ` · up to ${maxMib} MiB` : ''}. Paste an image with Ctrl/⌘ V.</p>
            <p id="region-help" className="mt-2 text-sm text-text-muted">Compare the image directly. Qualified source coordinates are unavailable for this model.</p>
          </Card>
        </section>

        <section id="result-panel" className="min-w-0">
          <Card title="Extraction result" actions={<Badge tone="warning"><span id="result-state">{resultState(current)}</span></Badge>}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <ChoicePills label="Result view" value={view} onChange={setView}
                items={[{ label: 'Preview', value: 'preview', data: { 'result-view': 'preview' } }, { label: 'Raw output', value: 'raw', data: { 'result-view': 'raw' } }]} />
              <div className="flex gap-2">
                <Button id="copy" variant="secondary" disabled={!ready} onClick={() => { void copy(); }}>Copy</Button>
                <Button id="download" variant="secondary" disabled={!ready} onClick={() => { if (job) download(`${API}jobs/${job.id}/export`); }}>Download</Button>
              </div>
            </div>
            <div id="review-notice" hidden={!ready || !warnings} className="mt-3"><Alert tone="warning" title="Check before using">{warnings}</Alert></div>
            <div id="result-empty" hidden={ready} className="flex min-h-60 flex-col items-center justify-center p-4 text-center">
              <strong>No result yet</strong>
              <p className="text-text-muted">{working ? 'Waiting for the actual model result…' : 'Choose an image and run an extraction.'}</p>
            </div>
            <div id="result-preview" hidden={!ready || view !== 'preview'} className="mt-3">
              {ready && job.task === 'receipt' && (
                <div id="receipt-preview">
                  <div className="mb-3 flex items-start justify-between gap-2">
                    <div>
                      <span className="text-xs font-semibold tracking-wide text-text-muted">RECEIPT</span>
                      <p id="receipt-merchant" className="text-2xl font-semibold">{String(data.merchant ?? '') || 'Unknown merchant'}</p>
                      <span className="text-sm text-text-muted">Check fields against the original image</span>
                    </div>
                    {reviewButton('review-toggle')}
                  </div>
                  <div id="receipt-fields" className="grid gap-3 min-[761px]:grid-cols-2">
                    {Object.keys(data).filter((key) => key !== 'items').map((key) => (
                      <div key={key} className="min-w-0" data-unclear={data[key] == null ? '' : undefined}>
                        <label htmlFor={`field-${key}`} className="mb-1 block text-sm font-semibold">{key.replaceAll('_', ' ')}</label>
                        <Input id={`field-${key}`} placeholder="Not readable" value={data[key] == null ? '' : String(data[key])}
                          className={cn(data[key] == null && 'border-warning')} onChange={(event) => correctField(key, event.target.value)} />
                        <small className="text-text-muted">{data[key] == null ? 'Unknown · no value inferred' : job.revision > 1 ? `Correction revision ${job.revision}` : 'Model extraction · check source'}</small>
                      </div>
                    ))}
                  </div>
                  <div className="mt-3">
                    <Table label="Receipt items" head={['Item', 'Qty', 'Amount']} end={[1, 2]} empty="No receipt items found.">
                      {((data.items ?? []) as ReceiptItem[]).map((entry, index) => (
                        <tr key={index} data-output-row className="border-b border-border">
                          <Td>{String(entry.description ?? '')}</Td><Td className="text-right">{String(entry.quantity ?? '')}</Td><Td className="text-right">{String(entry.amount ?? '')}</Td>
                        </tr>
                      ))}
                    </Table>
                  </div>
                  <p id="reconciliation" className="text-sm text-text-muted">{reconciliation(job)}</p>
                </div>
              )}
              {ready && job.task === 'table' && (
                <div id="table-preview">
                  <Table label="Extracted table" head={job.data.columns ?? []} empty="No rows found.">
                    {(job.data.rows ?? []).map((row, index) => <tr key={index} data-output-row className="border-b border-border">{row.map((cell, at) => <Td key={at}>{String(cell ?? '')}</Td>)}</tr>)}
                  </Table>
                </div>
              )}
              {ready && !tabular && !markdown && <Output id="text-preview" label="Text output" format={job.output_format}>{job.text || 'No visible text.'}</Output>}
              {markdown && <div id="markdown-preview" className="min-w-0 break-words"><Markdown>{job.text}</Markdown></div>}
            </div>
            <Output id="raw-output" label="Raw extraction output" hidden={!ready || view !== 'raw'}>{ready ? job.text : ''}</Output>
            <div id="correction-editor" className="mt-3" hidden={!ready || view !== 'raw'}>
              <Labelled id="raw-editor" label="Correct extracted data · JSON">
                <textarea ref={editor} id="raw-editor" rows={10} spellCheck={false}
                  className="min-h-[230px] w-full rounded-sm border border-border-strong bg-surface-raised p-2 font-mono text-sm text-text"
                  value={current?.rawDraft ?? JSON.stringify(data, null, 2)} onChange={(event) => correctRaw(event.target.value)} />
                <p className="text-sm text-text-muted">Corrections save as a new revision. Original model output stays available.</p>
              </Labelled>
            </div>
            <div className="mt-3">{reviewButton('review-general', !ready || job?.task === 'receipt')}</div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
              <span id="result-provenance" className="text-sm text-text-muted">
                {ready ? `${job.provenance.model || job.spec.model} · ${job.provenance.node || (job.provenance.hosted ? 'cloud' : 'local')} · revision ${job.revision} · ${job.usage.total_tokens ?? 'unreported'} tokens`
                  : working ? 'Waiting for the actual model result…' : ''}
              </span>
              <Badge><span id="output-type">{MEDIA[job?.output_format ?? draft.format]}</span></Badge>
            </div>
          </Card>
        </section>
      </div>

      <div className="flex flex-wrap gap-2">
        <TwoClickButton id="delete-image" label="Delete image & results" confirm="Delete this image and its completed extractions?" disabled={!current || working}
          reset={store.current.active} onConfirm={() => { void remove(); }} />
        <Button id="cancel-batch" variant="secondary" hidden={!anyActive} onClick={() => { void cancel([...jobs.values()].filter((one) => !terminal(one)).map((one) => one.id)); }}>Cancel active batch</Button>
        <Button id="save-review" variant="secondary" hidden={!current?.correction && current?.rawDraft == null}
          onClick={() => { if (editor.current && !editor.current.checkValidity()) editor.current.reportValidity(); else void saveReview(false); }}>Save corrections</Button>
        <Button id="original-export" variant="secondary" hidden={!ready} onClick={() => { if (job) download(`${API}jobs/${job.id}/export?format=json&revision=original`); }}>Download original JSON</Button>
      </div>

      <DisclosureCard title="Extraction presets" open={open.presets} onToggle={(on) => setOpen({ ...open, presets: on })}>
        <div className="grid gap-3 min-[761px]:grid-cols-3">
          <Labelled id="preset" label="Saved settings">
            <NativeSelect id="preset" value={preset} onChange={(event) => applyPreset(event.target.value)}
              choices={[{ value: '', label: 'Choose a preset…' }, ...presets.map((one) => ({ value: one.id, label: one.name }))]} />
          </Labelled>
          <Labelled id="preset-name" label="Preset name">
            <Input id="preset-name" maxLength={80} value={presetName} onChange={(event) => setPresetName(event.target.value)} />
          </Labelled>
          <div className="flex flex-wrap items-end gap-2">
            <Button id="save-preset" variant="secondary" onClick={() => { void savePreset(); }}>Save settings</Button>
            <TwoClickButton id="delete-preset" label="Delete preset" confirm="Delete this preset?" disabled={!preset} reset={preset} onConfirm={() => { void deletePreset(); }} />
          </div>
        </div>
      </DisclosureCard>

      <DisclosureCard title="Result history" open={open.history} onToggle={(on) => setOpen({ ...open, history: on })}>
        <div id="history" className="grid max-h-[350px] gap-2 overflow-auto">
          {jobs.size ? [...jobs.values()].sort((a, b) => b.created - a.created).map((one) => (
            <Button key={one.id} variant="secondary" className="justify-start text-left" onClick={() => openJob(one)}>
              {`${one.asset?.name ?? one.asset_id} · ${one.task} · ${one.status.replaceAll('_', ' ')} · ${formatInstant(new Date(one.created * 1000).toISOString(), preferences)}`}
            </Button>
          )) : <p className="text-sm text-text-muted">No retained extractions yet.</p>}
        </div>
        <Button id="more-history" variant="secondary" className="mt-2" hidden={!cursor} onClick={() => { history(true).catch(failure); }}>Load older results</Button>
      </DisclosureCard>

      <DisclosureCard title="Use in API or tools" open={open.api} onToggle={(on) => setOpen({ ...open, api: on })}>
        <p className="mb-2">Use this private image ID with the extraction API or MCP tools. Each call requires your own account’s credentials.</p>
        <div className="flex flex-wrap items-center gap-2">
          <code id="asset-reference" className="break-all">{current?.asset.id ?? 'Upload an image first.'}</code>
          <Button variant="secondary" disabled={!current} onClick={() => { if (current) void copyText(current.asset.id).then(() => setStatus('Image ID copied.')); }}>Copy image ID</Button>
        </div>
      </DisclosureCard>

      <p className="text-sm text-text-muted">Compare results with the image before using them. Layout text approximates columns and spacing. Unknown fields remain explicit; source highlights appear only when the model provides qualified geometry.</p>
    </div>
  );
}

/** A labelled checkbox. */
function Check({ id, checked, onChange, children }: { id: string; checked: boolean; onChange: (on: boolean) => void; children: ReactNode }) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <input type="checkbox" id={id} name={id} className="size-4 accent-highlight" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      <span>{children}</span>
    </label>
  );
}

/** Output text in a scrolling block; plain and Markdown wrap, layout text keeps its columns. */
function Output({ id, label, format, hidden, children }: { id: string; label: string; format?: string; hidden?: boolean; children: ReactNode }) {
  return (
    <pre id={id} tabIndex={0} aria-label={label} data-format={format} hidden={hidden}
      className={cn('mt-3 max-h-[540px] min-h-[220px] max-w-full overflow-auto rounded-md border border-border bg-surface-sunken p-4 font-mono text-[0.82rem] leading-relaxed text-text',
        format === 'plain' || format === 'markdown' ? 'whitespace-pre-wrap break-words' : 'whitespace-pre')}>{children}</pre>
  );
}
