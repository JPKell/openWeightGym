import { apiFetch, getSession } from '@jpkell/auth-client';
import { Alert, Badge, Button, Card, cn, Input, PageHeader, TextArea } from '@jpkell/ui';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState, type CSSProperties, type DragEvent, type FormEvent, type ReactNode } from 'react';
import { shellQuery } from '../api';
import { ButtonLink, ChoicePills } from '../components/links';
import { NativeSelect } from '../components/NativeSelect';
import { TwoClickButton } from '../components/TwoClickButton';
import { useAddressState } from '../hooks/address';
import { imageHelp, imageSpec } from './media-models/profiles';
import {
  applied, base64, blank, cfgLocked, downloadJSON, exported, factsOf, imageURL, referenceProblem, referenceRules, requestFor, resizePlan,
  STYLES, sweepSettings, tooSmall, type Asset, type Job, type Settings, type State, type Tool, type Values, type View,
} from './images/api';
import { Compare } from './images/Compare';
import { QueueRow } from './images/Queue';

interface Sweep { json: string; enabled: boolean; axis: string; list: string }
interface Draft { values: Values; loras: Record<string, string>; references: string[]; mask: string | null; preset: string; sweep: Sweep }
interface Resize { scale: string; width: string; height: string; lock: boolean; strength: string; prompt: string }
type Dialog = 'toolkit' | 'guide' | 'tips' | 'save' | 'references' | 'resize-references';

const VIEWS: { value: View; label: string; aria?: string }[] = [
  { value: 'generate', label: 'Generate', aria: 'Generation workspace' }, { value: 'gallery', label: 'Gallery' }, { value: 'compare', label: 'Compare' },
  { value: 'library', label: 'Library' }, { value: 'queue', label: 'Queue' },
];
const TOOLS = [
  ['generate', 'Create image', 'Prompt to picture', '✧'], ['reference', 'Reference & remix', 'Use visual direction', '▧'],
  ['mask', 'Masked composite', 'Keep selected pixels', '◩'], ['sweep', 'Explore variations', 'Seeds & parameter sweeps', '⊞'],
  ['resize', 'Resize & add detail', 'Upload, enlarge & refine', '↗'],
] as const;
const RATIOS = ['1:1', '4:3', '3:4', '16:9', '9:16'];
const PROPOSED = [
  ['Paint & native inpaint', 'Brush, erase, invert, feather and protect regions using a compatible inpainting model.'],
  ['Expand canvas', 'Outpaint to a larger frame with anchors and overlap controls.'],
  ['Structure & pose', 'ControlNet depth, edges, pose and control strength with start/end timing.'],
  ['Identity & style', 'Compatible image adapters, character references and separate style influence.'],
  ['Edit with Qwen', 'Instruction-based editing with a qualified vision encoder, ordered images and an edit profile.'],
  ['Remove & isolate', 'Background removal, transparent export and object selection.'],
  ['Refine & restore', 'Dedicated detail passes, face restoration and tiled high-resolution refinement.'],
  ['Prompt assistance', 'Model-aware rewrite, image captioning and saved prompt fragments, with explicit review before use.'],
];
const BLANK_SWEEP: Sweep = { json: '', enabled: false, axis: 'seed', list: '42, 43, 44' };
const BLANK_RESIZE: Resize = { scale: '2', width: '', height: '', lock: true, strength: '0.25', prompt: '' };
const field = 'h-control rounded-sm border border-border-strong bg-surface-raised px-2 text-text disabled:opacity-50 read-only:bg-surface-sunken';
const overline = 'text-xs font-semibold uppercase tracking-wide text-text-faint';
const post = <T,>(path: string, json: unknown) => apiFetch<T>(`/mirrorwall-api/${path}`, { method: 'POST', json });

/** The window width band the workspace is laid out for: wide (three columns), medium (two) or narrow (one). */
function useBand() {
  const read = () => (innerWidth > 1200 ? 'wide' : innerWidth > 750 ? 'medium' : 'narrow');
  const [band, setBand] = useState(read);
  useEffect(() => {
    const changed = () => setBand(read());
    addEventListener('resize', changed);
    return () => removeEventListener('resize', changed);
  }, []);
  return band as 'wide' | 'medium' | 'narrow';
}

/** Which regions each view shows, and where: a grid's columns and areas for the window's band. */
function layout(view: View, band: 'wide' | 'medium' | 'narrow', sweep: boolean): { columns: string; areas: string[][]; filler?: boolean } {
  if (view === 'compare') return { columns: 'minmax(0,1fr)', areas: [['compare']] };
  if (view === 'queue') return { columns: 'minmax(0,1fr)', areas: [['viewer'], ['queue']] };
  if (view === 'library') return band === 'narrow' ? { columns: 'minmax(0,1fr)', areas: [['viewer'], ['history']] } : { columns: 'minmax(0,1fr) minmax(0,1fr)', areas: [['viewer', 'history']] };
  if (view === 'gallery') return { columns: band === 'narrow' ? 'minmax(0,1fr) 76px' : 'minmax(0,1fr) 140px', areas: [['viewer', 'history']] };
  // A last flexible row under the middle column takes the height a taller settings column adds, so its regions stay together.
  const swept = sweep ? [['sweep']] : [];
  if (band === 'wide') return { columns: '180px minmax(0,1fr) 300px', areas: [['viewer'], ['compose'], ['history'], ...swept, ['queue'], ['.']].map(([one]) => ['tools', one, 'settings']), filler: true };
  if (band === 'medium') return { columns: 'minmax(0,1fr) 290px', areas: [['tools', 'tools'], ...[['viewer'], ['compose'], ['history'], ...swept, ['.']].map(([one]) => [one, 'settings']), ['queue', 'queue']], filler: true };
  return { columns: 'minmax(0,1fr)', areas: [['tools'], ['compose'], ['settings'], ...swept, ['viewer'], ['history'], ['queue']] };
}

/**
 * Image generation (`/chat/images`): a private image workspace over the account's own assets and
 * the ordinary image job contract (`/mirrorwall-api/…`). Five views (Generate, Gallery, Compare,
 * Library, Queue; the view is kept in the address); per-model and per-tool drafts kept in page memory;
 * reference images, an edit mask, LoRA strengths, sweeps, detail resizing, live previews and
 * temporary (no-log) runs; a library with favourites, selection, ZIP download and two-click deletion.
 */
export function ImageStudio() {
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const [viewValue, setViewValue] = useAddressState('view', 'generate');
  const view = (VIEWS.some((one) => one.value === viewValue) ? viewValue : 'generate') as View;
  const band = useBand();

  const [data, setData] = useState<State | null>(null);
  const [message, setMessage] = useState('');
  const [modelName, setModelName] = useState('');
  const [tool, setToolValue] = useState<Tool>('generate');
  const [values, setValues] = useState<Values>(blank);
  const [loras, setLoras] = useState<Record<string, string>>({});
  const [references, setReferences] = useState<string[]>([]);
  const [mask, setMask] = useState<string | null>(null);
  const [preset, setPreset] = useState('');
  const [sweep, setSweep] = useState<Sweep>(BLANK_SWEEP);
  const [resize, setResize] = useState<Resize>(BLANK_RESIZE);
  const [resizeSource, setResizeSource] = useState<Asset | null>(null);
  const [preview, setPreview] = useState(true);
  const [temporary, setTemporary] = useState(false);
  const [referencesOpen, setReferencesOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [imageText, setImageText] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [viewerMode, setViewerMode] = useState<'preview' | 'images'>('preview');
  const [favorites, setFavorites] = useState<string[]>([]);
  const [filter, setFilter] = useState<'all' | 'favorites'>('all');
  const [picked, setPicked] = useState<string[]>([]);
  const [older, setOlder] = useState<Asset[]>([]);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [uploading, setUploading] = useState(0);
  const [sizes, setSizes] = useState<Record<string, { width: number; height: number }>>({});
  const [original, setOriginal] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [compareWith, setCompareWith] = useState('');
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [escapes, setEscapes] = useState(0);
  const [compareAsk, setCompareAsk] = useState<{ id: string } | null>(null);
  const [galleryTop, setGalleryTop] = useState(0);

  const drafts = useRef(new Map<string, Draft>());
  const deleted = useRef(new Set<string>());
  const problemShown = useRef(false);
  const polling = useRef(false);
  const previewJob = useRef('');
  const owner = useRef('');
  owner.current = `${modelName}:${tool}`;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const rail = useRef<HTMLDivElement>(null);

  // What the page shows.
  const models = data?.models ?? [];
  const model = models.find((one) => one.id === modelName);
  const profile = model?.image_workflow ?? {};
  const spec = imageSpec(profile.family);
  const locked = cfgLocked(profile);
  const resizing = tool === 'resize';
  const rules = referenceRules(profile, values.reference_megapixels);
  const plan = resizePlan(profile, resizeSource, resize, temporary, data?.image_max_megapixels ?? 64);
  const problem = resizing ? plan.error : referenceProblem(rules, references, sizes, mask);
  const known = new Set((data?.assets ?? []).map((row) => row.id));
  const assets = [...(data?.assets ?? []), ...older.filter((row) => !known.has(row.id))].filter((row) => !deleted.current.has(row.id));
  const images = assets.filter((row) => filter === 'all' || favorites.includes(row.id));
  const current = images.some((row) => row.id === selected) ? selected : images[0]?.id ?? null;
  const jobs = data?.jobs ?? [];
  const live = preview ? jobs.find((row) => row.status === 'in_progress' && row.progress?.b64_json) : undefined;
  const showing = viewerMode === 'preview' && live?.progress ? live : undefined;
  const one = showing ? undefined : assets.find((row) => row.id === current);
  const chosen = picked.filter((id) => images.some((row) => row.id === id));
  const presets = (data?.presets ?? []).filter((row) => (row.model_id && model?.model_id ? row.model_id === model.model_id : row.model === modelName));
  const shownWidth = resizing && plan.width ? String(plan.width) : values.width;
  const shownHeight = resizing && plan.height ? String(plan.height) : values.height;
  const n = resizing ? 1 : Number(values.n);
  const sweepShown = !resizing && (sweep.enabled || Boolean(sweep.json.trim()));
  useEffect(() => { if (showing) previewJob.current = showing.id; }, [showing]);

  const safe = (action: () => Promise<void> | void) => async () => {
    try { await action(); setMessage(''); } catch (error) { setMessage((error as Error).message); }
  };

  // Polling: the state every 1.5 seconds while the tab is shown; a failure is shown until a read succeeds.
  const refresh = useCallback(async () => {
    if (polling.current || document.hidden) return;
    polling.current = true;
    try {
      const next = await apiFetch<State>('/mirrorwall-api/state');
      if (problemShown.current) { setMessage(''); problemShown.current = false; }
      setData(next);
      setSizes((now) => ({ ...now, ...Object.fromEntries(next.references.filter((row) => row.width).map((row) => [row.id, { width: row.width, height: row.height }])) }));
      setOlder((now) => { if (!now.length) setMore(next.assets.length === 100); return now; });
    } catch (error) {
      problemShown.current = true;
      setMessage((error as Error).message);
    } finally { polling.current = false; }
  }, []);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => { if (!busyRef.current) void refresh(); }, 1500);
    const shown = () => { if (!document.hidden) void refresh(); };
    document.addEventListener('visibilitychange', shown);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', shown); };
  }, [refresh]);

  // A finished live preview gives way to the image its run made.
  useEffect(() => {
    if (viewerMode !== 'preview' || !previewJob.current || jobs.some((row) => row.id === previewJob.current && row.status === 'in_progress')) return;
    const made = assets.find((row) => row.metadata?.job === previewJob.current);
    if (made) setSelected(made.id);
    previewJob.current = '';
  });

  /** Keep the open model's and tool's draft, to come back to. */
  const remember = () => {
    if (modelName) drafts.current.set(`${modelName}:${tool}`, { values, loras, references, mask, preset, sweep });
  };

  /**
   * Open a model for a tool: its family's and workflow's defaults, then the draft kept for that model
   * and tool, if any. A shared model locked at CFG 1 keeps CFG 1 (and its LoRA strengths, QA-077).
   */
  const load = (id: string, nextTool: Tool) => {
    const next = models.find((row) => row.id === id);
    if (!next) return;
    const workflow = next.image_workflow ?? {}, family = imageSpec(workflow.family);
    let shown = applied(values, { ...family.defaults, ...workflow.defaults, prompt: '', negative_prompt: '' });
    shown.reference_megapixels = String(workflow.reference_megapixels || 1);
    if (!modelName) shown.prompt = values.prompt;  // typed before the models arrived
    let strengths = Object.fromEntries(Object.entries(workflow.loras ?? {}).map(([name, definition]) => [name, String(definition.scale ?? 0)]));
    const draft = drafts.current.get(`${id}:${nextTool}`);
    let refs: string[] = [], edit: string | null = null, nextSweep: Sweep = { ...sweep, json: '', enabled: false };
    if (draft) {
      shown = applied(shown, draft.values);
      strengths = { ...strengths, ...Object.fromEntries(Object.entries(draft.loras).filter(([name, value]) => name in strengths && value !== '')) };
      refs = draft.references; edit = draft.mask; nextSweep = draft.sweep;
    }
    if (cfgLocked(workflow)) shown.cfg_scale = '1';
    if ((nextSweep.axis === 'guidance' && !family.guidance) || (nextSweep.axis === 'cfg_scale' && (!family.negative || cfgLocked(workflow)))) nextSweep = { ...nextSweep, axis: 'seed' };
    const offered = (data?.presets ?? []).filter((row) => (row.model_id && next.model_id ? row.model_id === next.model_id : row.model === id));
    setModelName(id); setToolValue(nextTool); setValues(shown); setLoras(strengths); setReferences(refs); setMask(edit); setSweep(nextSweep);
    setPreset(draft && offered.some((row) => row.id === draft.preset) ? draft.preset : '');
  };
  const chooseModel = (id: string) => { remember(); load(id, tool); };

  // The first model opens when the list arrives; one that is no longer offered gives way to the first that is.
  useEffect(() => {
    if (!data?.models.length || data.models.some((row) => row.id === modelName)) return;
    load(data.models[0].id, tool);
  });
  useEffect(() => { if (data && !data.can_unlogged) setTemporary(false); }, [data]);

  const setView = (next: View) => setViewValue(next);
  const setTool = (asked: (typeof TOOLS)[number][0]) => {
    setMessage('');  // an instruction for the tool before, such as the mask's, does not belong to this one (QA-074)
    const mode: Tool = asked === 'resize' ? 'resize' : 'generate';
    let id = modelName;
    if (mode === 'resize' && profile.family !== 'sdxl') {
      id = models.find((row) => row.image_workflow?.family === 'sdxl' && row.image_workflow.exclusive && (row.image_workflow.limits?.max_references ?? 1) > 0)?.id ?? id;
    }
    if (mode !== tool || id !== modelName) { remember(); load(id, mode); }
    setView('generate');
    if (asked === 'reference' || asked === 'mask') {
      setReferencesOpen(true);
      if (!rules.most) setMessage('This model supports text-to-image only. Select a model with reference support.');
      else if (asked === 'mask' && !references.length) setMessage('Add a reference first, then upload its composite mask.');
      requestAnimationFrame(() => document.getElementById('mw-reference-box')?.scrollIntoView({ block: 'nearest' }));
    }
    if (asked === 'sweep') {
      setSweep((now) => ({ ...now, enabled: true }));
      requestAnimationFrame(() => document.getElementById('mw-sweep-panel')?.scrollIntoView({ block: 'nearest' }));
    }
  };
  const change = (name: keyof Values, value: string) => setValues((now) => ({ ...now, [name]: value }));

  const choosePreset = (id: string) => {
    setPreset(id);
    const found = presets.find((row) => row.id === id);
    if (found) {
      setValues((now) => applied(now, found.settings));
      if (found.settings.loras) setLoras((now) => ({ ...now, ...Object.fromEntries(Object.entries(found.settings.loras as Record<string, number>).map(([name, value]) => [name, String(value)])) }));
      return;
    }
    const workflow = profile, family = imageSpec(workflow.family);
    setValues((now) => ({ ...applied(now, { ...family.defaults, ...workflow.defaults }), ...(locked ? { cfg_scale: '1' } : {}) }));
    setLoras(Object.fromEntries(Object.entries(workflow.loras ?? {}).map(([name, definition]) => [name, String(definition.scale ?? 0)])));
  };

  // Uploads: references, a mask and a resize source, each to the account's private assets.
  const upload = async (file: File, kind = 'reference') => {
    if (file.size > 20 * 1024 * 1024) throw new Error('Reference files must be 20 MiB or smaller.');
    const row = await post<Asset>('assets', { filename: file.name, kind, b64_json: await base64(file), temporary });
    if (row.width) setSizes((now) => ({ ...now, [row.id]: { width: row.width, height: row.height } }));
    return row;
  };
  const addReferences = async (files: File[]) => {
    if (uploading) throw new Error('Wait for the current image upload to finish.');
    if (files.length + references.length > rules.most) throw new Error(`This workflow accepts at most ${rules.most} reference images.`);
    const asked = owner.current, uploaded: string[] = [];
    setUploading((count) => count + 1);
    try {
      for (const file of files) uploaded.push((await upload(file)).id);
      if (owner.current === asked) setReferences((now) => [...now, ...uploaded.filter((id) => !now.includes(id))]);
      else {
        const draft = drafts.current.get(asked);
        if (draft) draft.references = [...draft.references, ...uploaded.filter((id) => !draft.references.includes(id))];
      }
      await refresh();
    } finally { setUploading((count) => count - 1); }
  };
  const chooseResizeSource = (row: Asset) => {
    setResizeSource(row);
    if (row.temporary && data?.can_unlogged) setTemporary(true);
    setResize((now) => { const scale = Number(now.scale) || 2; return { ...now, width: String(row.width * scale), height: String(row.height * scale) }; });
  };
  const resizeUpload = async (files: File[]) => {
    if (uploading) throw new Error('Wait for the current image upload to finish.');
    if (files.length !== 1) throw new Error('Choose one source image for resizing.');
    setUploading((count) => count + 1);
    try { chooseResizeSource(await upload(files[0])); await refresh(); } finally { setUploading((count) => count - 1); }
  };
  const uploadMask = async (file: File) => {
    const asked = owner.current;
    setUploading((count) => count + 1);
    try {
      const row = await upload(file, 'mask');
      if (owner.current === asked) setMask(row.id);
      else { const draft = drafts.current.get(asked); if (draft) draft.mask = row.id; }
    } finally { setUploading((count) => count - 1); }
  };
  const resizeSide = (side: 'width' | 'height', value: string) => setResize((now) => {
    const next = { ...now, [side]: value, scale: 'custom' };
    if (resizeSource && now.lock) {
      const other = side === 'width' ? 'height' : 'width';
      next[other] = String(Math.round(Number(value) * resizeSource[other] / resizeSource[side]));
    }
    return next;
  });

  // Generating: the form's own validation first, then the references, resize plan and sweep.
  const generate = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting || uploading) return;
    try {
      if (problem) throw new Error(problem);
      setSubmitting(true);
      const asked = sweepSettings(resizing ? '' : sweep.json, !resizing && sweep.enabled, sweep.axis, sweep.list, n);
      await post('jobs', {
        request: requestFor({ model: modelName, values, loras, profile, preview, references, tool, plan, resize }),
        references: resizing ? [resizeSource!.id] : references, mask: resizing ? null : mask, sweep: asked, temporary,
      });
      setViewerMode('preview');
      setMessage('');
      await refresh();
    } catch (error) { setMessage((error as Error).message); } finally { setSubmitting(false); }
  };

  // The library: favourites, selection, ZIP download and deletion one image at a time.
  const forget = (id: string) => {
    setSelected((now) => {
      if (now !== id && current !== id) return now;
      const index = images.findIndex((row) => row.id === id);
      return (images[index + 1] ?? images[index - 1])?.id ?? null;
    });
    deleted.current.add(id);
    setPicked((now) => now.filter((one) => one !== id));
    setFavorites((now) => now.filter((one) => one !== id));
    setOlder((now) => now.filter((row) => row.id !== id));
  };
  const deleteImages = async (ids: string[]) => {
    if (busy || !ids.length) return;
    setBusy(true);
    const failures: string[] = [];
    try {
      for (const id of ids) {
        try { await apiFetch(`/mirrorwall-api/assets/${encodeURIComponent(id)}`, { method: 'DELETE' }); forget(id); }
        catch (error) { failures.push((error as Error).message); }
      }
    } finally { setBusy(false); polling.current = false; await refresh(); }
    if (failures.length) throw new Error(`${ids.length - failures.length} deleted; ${failures.length} could not be deleted. ${failures[0]}`);
  };
  const downloadImages = async (ids: string[]) => {
    if (busy || !ids.length) return;
    setBusy(true);
    try {
      const session = await getSession() as { csrf_token?: string } | null;
      const answer = await fetch('/mirrorwall-api/assets/download', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'content-type': 'application/json', ...(session?.csrf_token ? { 'x-csrf-token': session.csrf_token } : {}) }, body: JSON.stringify({ ids }),
      });
      if (!answer.ok) throw new Error(((await answer.json().catch(() => ({}))) as { error?: { message?: string } }).error?.message || 'The image download failed.');
      const url = URL.createObjectURL(await answer.blob()), link = document.createElement('a');
      link.href = url; link.download = 'images.zip'; document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } finally { setBusy(false); }
  };
  const step = (direction: number) => {
    const index = images.findIndex((row) => row.id === current);
    setSelected(images[(index + direction + images.length) % images.length]?.id ?? null);
    setViewerMode('images');
  };
  const choose = (id: string) => { setSelected(id); setViewerMode('images'); };
  const olderImages = async () => {
    const last = assets[assets.length - 1];
    if (!last) return;
    const page = await apiFetch<{ assets: Asset[] }>(`/mirrorwall-api/assets?kind=output&before=${encodeURIComponent(String(last.created))}`);
    setOlder((now) => [...now, ...page.assets]);
    setMore(page.assets.length === 100);
  };
  const removeReference = async (row: Asset) => {
    await apiFetch(`/mirrorwall-api/assets/${encodeURIComponent(row.id)}`, { method: 'DELETE' });
    setReferences((now) => now.filter((id) => id !== row.id));
    if (resizeSource?.id === row.id) setResizeSource(null);
    await refresh();
  };
  const reuse = () => {
    if (!one) return;
    const settings: Settings = one.metadata?.settings ?? {};
    const found = models.find((row) => (one.metadata?.model_id ? row.model_id === one.metadata.model_id : row.id === settings.model));
    if (!found) { setMessage('The original image model is unavailable. Choose a model and workflow manually.'); return; }
    const mode: Tool = settings.detail_resize ? 'resize' : 'generate';
    remember(); load(found.id, mode); setView('generate'); setMessage('');
    setValues((now) => applied(now, { ...settings, seed: one.metadata?.seed }));
    if (settings.loras) setLoras((now) => ({ ...now, ...Object.fromEntries(Object.entries(settings.loras as Record<string, number>).map(([name, value]) => [name, String(value)])) }));
    const job = jobs.find((row) => row.id === one.metadata?.job);
    const refs = job?.settings?.references ?? [];
    setReferences(refs); setMask(job?.settings?.mask ?? null);
    if (settings.detail_resize) {
      const id = refs[0] ?? job?.references?.[0];
      setResizeSource(data?.references.find((row) => row.id === id) ?? assets.find((row) => row.id === id) ?? null);
      setResize((now) => ({ ...now, scale: 'custom', width: String(settings.detail_resize.width), height: String(settings.detail_resize.height), strength: String(settings.strength), prompt: settings.prompt || '' }));
    }
  };
  const act = (job: Job) => (action: 'pause' | 'resume' | 'cancel') => void safe(async () => {
    await post(`jobs/${encodeURIComponent(job.id)}`, { action }); await refresh();
  })();

  // Keys: Ctrl/⌘ + Enter generates; the arrows step through images and Delete arms (then confirms) deletion.
  const keys = useRef<(event: KeyboardEvent) => void>(() => undefined);
  keys.current = (event: KeyboardEvent) => {
    if (dialog || document.querySelector('dialog[open]')) return;
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); setView('generate'); form.current?.requestSubmit(); return; }
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (event.key === 'Escape') { setEscapes((count) => count + 1); return; }
    if (view === 'compare') return;  // the comparison grid has its own keys: arrows move the shared zoom
    const target = event.target as Element;
    if (target.closest('input,textarea,select,[contenteditable]:not([contenteditable=false]),summary')) return;
    if (target.closest('button,a') && !target.closest('.ig-viewer,.mw-thumb,[data-mw-view]')) return;
    const gallery = view === 'gallery';
    if (event.key === 'ArrowLeft' || (gallery && event.key === 'ArrowUp')) { event.preventDefault(); step(-1); }
    if (event.key === 'ArrowRight' || (gallery && event.key === 'ArrowDown')) { event.preventDefault(); step(1); }
    if (event.key === 'Delete' && !event.repeat) {
      const button = document.getElementById('mw-delete') as HTMLButtonElement | null;
      if (button && !button.disabled) { event.preventDefault(); button.click(); }
    }
  };
  useEffect(() => {
    const listen = (event: KeyboardEvent) => keys.current(event);
    document.addEventListener('keydown', listen);
    return () => document.removeEventListener('keydown', listen);
  }, []);

  // In the gallery the selected thumbnail stays in view within its rail.
  useEffect(() => {
    if (view !== 'gallery' || !rail.current || !current) return;
    const button = rail.current.querySelector<HTMLElement>(`.mw-thumb[data-id="${CSS.escape(current)}"]`);
    if (!button) return;
    const top = button.getBoundingClientRect().top - rail.current.getBoundingClientRect().top + rail.current.scrollTop;
    if (top < rail.current.scrollTop) rail.current.scrollTop = top;
    else if (top + button.offsetHeight > rail.current.scrollTop + rail.current.clientHeight) rail.current.scrollTop = top + button.offsetHeight - rail.current.clientHeight;
  }, [view, current]);
  // The gallery's image fills the window below the console's header and notices (which can grow as the shell loads).
  useEffect(() => {
    if (view !== 'gallery') return undefined;
    const main = document.getElementById('page-content'), header = document.querySelector('header'), studio = document.getElementById('mw-studio');
    const measure = () => {
      const padding = main ? parseFloat(getComputedStyle(main).paddingBottom) : 16;
      setGalleryTop((studio ? studio.getBoundingClientRect().top + scrollY : 0) + padding);
    };
    measure();
    const watcher = new ResizeObserver(measure);
    for (const node of [header, main?.firstElementChild ?? null]) if (node) watcher.observe(node);
    addEventListener('resize', measure);
    return () => { watcher.disconnect(); removeEventListener('resize', measure); };
  }, [view]);
  useEffect(() => { if (view === 'gallery') window.scrollTo({ top: 0 }); }, [view]);

  useEffect(() => {
    if (dialog && !dialogRef.current?.open) dialogRef.current?.showModal();
    if (!dialog && dialogRef.current?.open) dialogRef.current.close();
  }, [dialog]);

  const drop = (receive: (files: File[]) => Promise<void>) => ({
    onDragOver: (event: DragEvent) => event.preventDefault(),
    onDrop: (event: DragEvent) => { event.preventDefault(); void safe(() => receive([...event.dataTransfer.files]))(); },
  });

  const { columns, areas, filler } = layout(view, band, sweepShown);
  const placed = new Set(areas.flat());
  const region = (name: string): { hidden: boolean; style: CSSProperties } => ({ hidden: !placed.has(name), style: { gridArea: name } });
  const gallery = view === 'gallery';
  const galleryHeight = `max(240px, calc(100dvh - ${galleryTop}px))`;
  const compareChoices = assets.filter((row) => row.id !== current);
  if (resizeSource && !compareChoices.some((row) => row.id === resizeSource.id) && resizeSource.id !== current) compareChoices.unshift(resizeSource);
  const compareId = compareChoices.some((row) => row.id === compareWith) ? compareWith : compareChoices[0]?.id ?? '';
  const sideBySide = comparing && !showing && Boolean(one) && compareChoices.length > 0;
  const largeSrc = showing ? `data:image/png;base64,${showing.progress!.b64_json}` : one ? imageURL(one.id, 'content') : undefined;
  const width = Number(shownWidth), height = Number(shownHeight), scale = resizing ? 1 : Number(values.upscale);
  const promptHelp = spec.textOnly ? 'Put exact text in quotes and describe its placement. This profile generates from text only.'
    : spec.negative ? 'Describe the subject and style. Use the negative prompt for exclusions.' : 'Describe the subject, action, style and setting. Flux does not use negative prompts.';
  const sweepCount = sweep.list.split(',').filter((value) => value.trim()).length;
  const actions = (
    <div data-page-actions className="flex flex-wrap gap-2">
      <Button id="mw-toolkit" variant="secondary" onClick={() => setDialog('toolkit')}>Toolkit</Button>
      <Button id="mw-model-guide" variant="secondary" onClick={() => setDialog('guide')}>Model guide</Button>
      <Button id="mw-save-preset" variant="secondary" disabled={!model} onClick={() => setDialog('save')}>Save workflow</Button>
      <ButtonLink href="/models/images/workflows">Workflows</ButtonLink>
    </div>
  );
  const header = (
    <div id="mw-page-header" className={cn(gallery && 'order-2')}>
      {gallery ? actions : <PageHeader title="Image generation" actions={actions} />}
    </div>
  );
  const subnav = (
    <div className={cn('flex flex-wrap items-center justify-between gap-2', gallery && 'order-1')} data-subnav>
      <ChoicePills label="Image workspace views" value={view} onChange={setView}
        items={VIEWS.map((one) => ({ value: one.value, label: <span aria-label={one.aria}>{one.label}</span>, data: { 'mw-view': one.value } }))} />
      <span className={cn('text-sm text-text-muted', (gallery || band === 'narrow') && 'hidden')}>● Private image workspace</span>
    </div>
  );

  const tools = (
    <aside className="ig-tools min-w-0" aria-label="Model and creative tools" {...region('tools')}>
      <div className={cn(band === 'medium' && 'grid grid-cols-[1fr_2fr] items-center gap-x-3.5 gap-y-1.5')}>
        <span className={cn(overline, 'col-span-full')}>01 / Your model</span>
        <label htmlFor="mw-model" className="mt-2 block text-sm font-semibold">Image model</label>
        <NativeSelect id="mw-model" name="model" form="mw-form" required value={modelName} onChange={(event) => chooseModel(event.target.value)}
          choices={models.map((row) => ({ value: row.id, label: row.id }))} />
        <span id="mw-model-description" className="col-span-full mt-1 block text-sm text-text-muted">
          {model ? spec.label + (profile.exclusive ? ' · exclusive workflow' : ' · shared residency') : 'No model available'}
        </span>
        <p className="col-span-full text-xs text-text-muted">Runs use the model’s configured compute nodes.</p>
        <label htmlFor="mw-preset" className="mt-2 block text-sm font-semibold">Workflow</label>
        <NativeSelect id="mw-preset" value={preset} onChange={(event) => choosePreset(event.target.value)}
          choices={[{ value: '', label: 'Model defaults' }, ...presets.map((row) => ({ value: row.id, label: `${row.name} · v${row.version}${row.published ? ' · shared' : ''}` }))]} />
      </div>
      <div className={cn('mt-6 flex gap-1.5', band === 'wide' ? 'flex-col' : 'mt-4 flex-wrap')}>
        {band === 'wide' && <span className={overline}>Creative tools</span>}
        {TOOLS.map(([name, label, hint, symbol]) => {
          const active = (name === 'resize') === resizing && (name === 'generate' || name === 'resize');
          return (
            <button key={name} type="button" data-mw-tool={name} aria-pressed={active}
              className={cn('flex items-center gap-2 rounded-md border px-2.5 py-2 text-left text-sm transition-ui',
                active ? 'border-transparent bg-highlight-soft text-highlight' : 'border-border hover:bg-surface-sunken')}
              onClick={() => setTool(name)}>
              <span aria-hidden="true">{symbol}</span>
              <span>{label}{band === 'wide' && <small className="block text-xs text-text-muted">{hint}</small>}</span>
            </button>
          );
        })}
      </div>
      {band === 'wide' && <a href="/docs/modules/mirrorwall" className="mt-4 block text-sm">Image generation guide ↗</a>}
    </aside>
  );

  const facts = one ? factsOf(one) : [];
  const viewer = (
    <section className={cn('ig-viewer flex min-w-0 flex-col overflow-hidden', !gallery && 'rounded-lg border border-border bg-surface')} aria-label="Image canvas" {...region('viewer')}>
      <div className={cn('flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2', gallery && 'order-3 border-0')} data-viewer-bar>
        <div className="flex items-center gap-2">
          <span id="mw-viewer-heading" className={cn(overline, gallery && 'hidden')}>Output canvas</span>
          <span id="mw-result-counter" className="rounded-full bg-surface-sunken px-2 text-xs font-semibold">
            {showing ? 'Live' : one ? `${images.indexOf(one) + 1} / ${images.length}` : `0 / ${images.length}`}
          </span>
        </div>
        <div className="flex flex-wrap gap-1">
          <Button id="mw-toggle-preview" variant="secondary" aria-pressed={Boolean(showing)} disabled={!live}
            onClick={() => setViewerMode(viewerMode === 'preview' && live ? 'images' : 'preview')}>{showing ? 'View images' : 'View preview'}</Button>
          <Button id="mw-compare" variant="secondary" aria-pressed={sideBySide} disabled={!one || !compareChoices.length} onClick={() => setComparing(!comparing)}>Compare</Button>
          <Button id="mw-zoom" variant="secondary" disabled={!one && !showing} onClick={() => setOriginal(!original)}>{original ? 'Fit to view' : 'Original size'}</Button>
          <Button id="mw-fullscreen" variant="secondary" aria-label="Expand image canvas" disabled={!one && !showing}
            onClick={() => {
              if (document.fullscreenElement) void document.exitFullscreen?.();
              else document.getElementById('mw-canvas')?.requestFullscreen?.().catch(() => setMessage('Expanded viewing is unavailable in this browser.'));
            }}>⛶</Button>
        </div>
      </div>
      <div id="mw-canvas" hidden={!(one || showing)} tabIndex={-1} data-preview={String(Boolean(showing))}
        style={gallery ? { height: galleryHeight } : undefined}
        className={cn('relative flex items-center justify-center overflow-hidden bg-surface-sunken', gallery ? 'order-0 shrink-0 rounded-lg' : band === 'narrow' ? 'h-[310px] min-h-60' : 'h-[clamp(300px,35vw,510px)] min-h-80',
          original && !showing && 'items-start justify-start overflow-auto')}>
        <img id="mw-large" hidden={!(one || showing)} src={largeSrc} alt={showing ? 'Current generation preview' : 'Selected generated image'}
          className={cn(original && !showing ? 'max-w-none' : 'size-full object-contain', sideBySide && 'w-1/2')} />
        {sideBySide && (
          <div id="mw-compare-pane" className="relative h-full w-1/2">
            <img src={imageURL(compareId, 'content')} alt="Image selected for comparison" className="size-full object-contain" />
            <span className="absolute bottom-2 left-2 rounded bg-surface px-2 text-xs">Comparison image</span>
          </div>
        )}
        <span className={cn('ig-art-label absolute bottom-2 right-2 rounded bg-surface px-2 text-xs text-text-muted', (gallery || showing) && 'hidden')}>Private image</span>
        <span id="mw-preview-label" hidden={!showing} className="absolute left-0 top-0 m-3 rounded bg-surface px-2 py-0.5 text-xs font-semibold">
          {showing?.progress ? `Live preview · step ${showing.progress.step} of ${showing.progress.total_steps}` : 'Live preview'}
        </span>
      </div>
      <div id="mw-empty" hidden={Boolean(one || showing)} style={gallery ? { height: galleryHeight } : undefined}
        className={cn('flex flex-col items-center justify-center gap-1 bg-surface-sunken p-8 text-center', gallery ? 'order-0 rounded-lg' : 'min-h-80')}>
        <span aria-hidden="true" className="text-2xl">✧</span>
        <strong>Your next idea starts here.</strong>
        <p className="m-0 text-text-muted">Describe an image, then choose Generate.</p>
      </div>
      <div className={cn('flex gap-2 px-3 pt-3', gallery && 'order-2 px-0')}>
        <Button id="mw-prev" variant="secondary" aria-label="Previous image" disabled={!images.length} onClick={() => step(-1)}>←</Button>
        <Button id="mw-next" variant="secondary" aria-label="Next image" disabled={!images.length} onClick={() => step(1)}>→</Button>
        <label htmlFor="mw-compare-with" className="sr-only">Compare with image</label>
        <NativeSelect id="mw-compare-with" aria-label="Compare with image" disabled={!one || !compareChoices.length} value={compareId}
          onChange={(event) => setCompareWith(event.target.value)}
          choices={compareChoices.map((row) => ({ value: row.id, label: row.filename || `Image · seed ${row.metadata?.seed ?? 'unknown'}` }))} />
      </div>
      <div className={cn('flex flex-wrap items-center justify-between gap-2 px-3 py-3', gallery && 'order-1 px-0')} data-result-bar>
        <div className={cn('min-w-0', band === 'narrow' && 'w-full')}>
          <strong id="mw-result-title">{showing ? 'Live generation preview' : one ? (one.metadata?.settings?.detail_resize ? 'Resized with AI detail' : 'Generated image') : 'No image selected'}</strong>
          <span id="mw-image-info" className="block text-sm text-text-muted">
            {showing?.progress ? `${showing.model || 'Image job'} · step ${showing.progress.step} of ${showing.progress.total_steps}`
              : one ? `${one.width} × ${one.height} · seed ${one.metadata?.seed ?? 'unknown'}${one.temporary ? ' · temporary' : ''}` : ''}
          </span>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button id="mw-reuse" variant="secondary" disabled={!one} onClick={reuse}>Reuse</Button>
          <Button id="mw-favorite" variant="secondary" aria-label="Favorite image" aria-pressed={Boolean(one && favorites.includes(one.id))} disabled={!one}
            onClick={() => { if (one) setFavorites((now) => (now.includes(one.id) ? now.filter((id) => id !== one.id) : [...now, one.id])); }}>
            {one && favorites.includes(one.id) ? '★' : '☆'}
          </Button>
          {one && <ButtonLink id="mw-download" href={`${imageURL(one.id, 'content')}?download=1`} download>Download</ButtonLink>}
          <TwoClickButton id="mw-delete" label="Delete image" confirm="Delete this image?" variant="secondary" disabled={!one || busy}
            reset={`${one?.id}:${escapes}`} onConfirm={() => { if (one) void safe(() => deleteImages([one.id]))(); }} />
        </div>
      </div>
      <details className={cn('ig-result-details px-3 pb-3', gallery && 'order-4 px-0')} hidden={Boolean(showing)}>
        <summary className="cursor-pointer text-sm">Image details & reproducibility</summary>
        <dl id="mw-result-settings" className="mb-2 mt-3 grid grid-cols-2 gap-x-3 gap-y-1.5 text-sm [overflow-wrap:anywhere] min-[751px]:grid-cols-3">
          {facts.map(([key, value]) => (
            <div key={key} className={cn('min-w-0', /prompt/i.test(key) && 'ig-fact-wide col-span-full')}>
              <dt className="text-xs font-medium text-text-muted">{key}</dt><dd className="m-0">{value}</dd>
            </div>
          ))}
        </dl>
        <Button id="mw-export-settings" variant="secondary" disabled={!one} onClick={() => { if (one) downloadJSON(exported(one), 'image-settings.json'); }}>Export settings JSON</Button>
      </details>
    </section>
  );

  const compose = (
    <section className="ig-compose min-w-0 rounded-lg border border-border bg-surface p-4 min-[751px]:p-5" aria-label="Prompt editor" {...region('compose')}>
      <div id="mw-prompt-editor" hidden={resizing}>
        <div className="mb-3 flex items-center justify-between gap-2">
          <span className={overline}>02 / Describe your image</span>
          <button id="mw-prompt-tips" type="button" className="text-sm text-highlight" onClick={() => setDialog('tips')}>Prompt tips ↗</button>
        </div>
        <label htmlFor="mw-prompt" className="sr-only">Prompt</label>
        <TextArea id="mw-prompt" form="mw-form" name="prompt" rows={3} required={!resizing} disabled={resizing} maxLength={24000}
          value={values.prompt} onChange={(event) => change('prompt', event.target.value)} />
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <span id="mw-prompt-count" className="text-sm text-text-muted">{values.prompt.length.toLocaleString()} characters</span>
          <div className="flex flex-wrap gap-1">
            {Object.keys(STYLES).map((name) => (
              <Button key={name} variant="secondary" data-mw-style={name}
                onClick={() => change('prompt', `${values.prompt.trim()} ${STYLES[name]}`.trim())}>+ {name[0].toUpperCase() + name.slice(1)}</Button>
            ))}
          </div>
        </div>
        <div id="mw-negative-wrap" className="mt-3" hidden={!spec.negative}>
          <label htmlFor="mw-negative" className="mb-1 block text-sm font-semibold">Negative prompt</label>
          <TextArea id="mw-negative" form="mw-form" name="negative_prompt" rows={2} maxLength={24000} placeholder="What should be excluded?"
            disabled={resizing || !spec.negative} value={values.negative_prompt} onChange={(event) => change('negative_prompt', event.target.value)} />
        </div>
        <div id="mw-text-wrap" className="mt-3" hidden={!spec.textOnly}>
          <label htmlFor="mw-image-text" className="mb-1 block text-sm font-semibold">Text to include in the image</label>
          <div className="flex gap-2">
            <Input id="mw-image-text" placeholder="e.g. Into the wild" value={imageText} onChange={(event) => setImageText(event.target.value)} />
            <Button id="mw-insert-text" variant="secondary" onClick={() => {
              if (imageText.trim()) change('prompt', `${values.prompt} Include the exact text ${JSON.stringify(imageText.trim())} with clear, readable lettering.`);
            }}>Insert in prompt</Button>
          </div>
          <p className="mt-1 text-xs text-text-muted">Added in quotation marks to your prompt; no separate model setting.</p>
        </div>
        <p id="mw-prompt-help" className="mb-0 mt-3 text-sm text-text-muted">{promptHelp}</p>
      </div>
      <div id="mw-resize-panel" hidden={!resizing}>
        <h3 className="mb-2 text-base font-semibold">Resize & add detail</h3>
        <p className="text-sm text-text-muted">Upload an image, choose its final size, then refine its detail with SDXL. Lower detail strength preserves more of the source; the result can change fine features.</p>
        <div id="mw-resize-dropzone" className="rounded-md border border-dashed border-border-strong p-3" {...drop(resizeUpload)}>
          <label htmlFor="mw-resize-upload" className="mb-1 block text-sm font-semibold">Source image · PNG, JPEG or WebP</label>
          <input id="mw-resize-upload" type="file" accept="image/png,image/jpeg,image/webp" disabled={uploading > 0} className="w-full text-sm"
            onChange={(event) => { const files = [...(event.target.files ?? [])]; event.target.value = ''; if (files.length) void safe(() => resizeUpload(files))(); }} />
        </div>
        <div className="mt-2 flex flex-wrap gap-2">
          <Button id="mw-resize-library" variant="secondary" disabled={uploading > 0} onClick={() => { void refresh(); setDialog('resize-references'); }}>Saved references</Button>
          <Button id="mw-resize-selected" variant="secondary" disabled={!one} onClick={() => { if (one) chooseResizeSource(one); }}>Use selected result</Button>
        </div>
        {resizeSource && (
          <div id="mw-resize-source" className="mt-3 flex items-center gap-4">
            <img id="mw-resize-image" src={imageURL(resizeSource.id)} alt="Source for AI detail resizing" className="h-[75px] w-[90px] rounded-md bg-surface-sunken object-contain" />
            <div><strong id="mw-resize-name" className="text-sm">{resizeSource.filename || 'Selected image'}</strong>
              <p id="mw-resize-source-size" className="m-0 text-sm text-text-muted">{resizeSource.width} × {resizeSource.height}</p></div>
          </div>
        )}
        <div className="mt-3 grid grid-cols-[minmax(0,1fr)] gap-2 min-[576px]:grid-cols-3">
          <div>
            <label htmlFor="mw-resize-scale" className="mb-1 block text-sm font-semibold">Resize</label>
            <select id="mw-resize-scale" className={cn(field, 'w-full')} value={resize.scale} onChange={(event) => {
              const next = event.target.value;
              setResize((now) => (resizeSource && next !== 'custom' ? { ...now, scale: next, width: String(resizeSource.width * Number(next)), height: String(resizeSource.height * Number(next)) } : { ...now, scale: next }));
            }}>
              <option value="2">2× larger</option><option value="4">4× larger</option><option value="1">Same size · refine</option><option value="custom">Custom size</option>
            </select>
          </div>
          {(['width', 'height'] as const).map((side) => (
            <div key={side}>
              <label htmlFor={`mw-resize-${side}`} className="mb-1 block text-sm font-semibold">{side === 'width' ? 'Final width · px' : 'Final height · px'}</label>
              <input id={`mw-resize-${side}`} type="number" min={16} max={8192} step={1} form="mw-form" className={cn(field, 'w-full')} disabled={!resizing}
                value={resize[side]} onChange={(event) => resizeSide(side, event.target.value)} />
            </div>
          ))}
        </div>
        <label className="my-3 flex items-center gap-2 text-sm">
          <input id="mw-resize-lock" type="checkbox" className="size-4 accent-highlight" checked={resize.lock} onChange={(event) => setResize((now) => ({ ...now, lock: event.target.checked }))} />
          Keep source proportions
        </label>
        <label htmlFor="mw-resize-strength" className="block text-sm font-semibold">New detail strength <output id="mw-resize-strength-value">{resize.strength}</output></label>
        <input id="mw-resize-strength" form="mw-form" type="range" min={0.05} max={0.75} step={0.05} className="w-full accent-highlight" disabled={!resizing}
          value={resize.strength} onChange={(event) => setResize((now) => ({ ...now, strength: event.target.value }))} />
        <label htmlFor="mw-resize-prompt" className="mb-1 mt-3 block text-sm font-semibold">Detail instructions <span className="font-normal text-text-muted">· optional</span></label>
        <TextArea id="mw-resize-prompt" form="mw-form" rows={2} maxLength={24000} disabled={!resizing} placeholder="e.g. retain the composition, refine natural textures and fine edges"
          value={resize.prompt} onChange={(event) => setResize((now) => ({ ...now, prompt: event.target.value }))} />
        <p id="mw-resize-help" role="status" className="mb-0 mt-1 text-xs text-text-muted">
          {plan.error || `Detail pass: ${plan.width} × ${plan.height} → final ${plan.targetWidth} × ${plan.targetHeight} px. AI enlargement is used wherever the source or result needs enlarging.`}
        </p>
      </div>
    </section>
  );

  const referenceList = (
    <div id="mw-references" className="mt-2 grid gap-2">
      {references.map((id, index) => {
        const used = index < rules.most, size = sizes[id], tiny = tooSmall(size, rules.pixels);
        const bad = !used || (tiny && !rules.upscaler);
        return (
          <div key={id} className={cn('mw-reference flex items-center gap-2 rounded-md border p-1.5', bad ? 'border-danger' : 'border-border', !used && 'opacity-60')}>
            <img src={imageURL(id)} alt={`Reference ${index + 1}`} className="size-11 rounded object-cover" />
            <span className="min-w-0 flex-1">
              <strong data-name className="block truncate text-sm">{index + 1}. {data?.references.find((row) => row.id === id)?.filename || 'Reference image'}</strong>
              <small data-detail className="text-text-muted">{size ? `${size.width} × ${size.height}` : 'Saved reference'}</small>
              <span data-reference-state className={cn('mt-1 block w-fit rounded-full px-2 text-xs font-semibold', bad ? 'bg-danger-soft text-danger' : 'bg-surface-sunken text-text-muted')}>
                {!used ? 'Not used' : tiny && !rules.upscaler ? 'Too small' : tiny ? 'AI enlargement' : rules.editing ? 'Start image' : 'Conditioning'}
              </span>
            </span>
            <div className="flex">
              <Button variant="secondary" data-up aria-label="Move reference earlier" disabled={!index}
                onClick={() => { setReferences((now) => { const next = [...now]; [next[index - 1], next[index]] = [next[index], next[index - 1]]; return next; }); setMask(null); }}>↑</Button>
              <Button variant="secondary" data-remove aria-label="Remove reference" onClick={() => { setReferences((now) => now.filter((one) => one !== id)); setMask(null); }}>×</Button>
            </div>
          </div>
        );
      })}
    </div>
  );
  const off = rules.known && rules.most === 0, full = references.length >= rules.most;
  const settings = (
    <aside className="ig-settings-panel min-w-0" aria-label="Settings inspector" {...region('settings')}>
      <Card title="Generation settings">
        <div id="mw-family-caption" className={cn(overline, 'mb-3')}>{model ? spec.label : ''}</div>
        <form id="mw-form" ref={form} onSubmit={(event) => void generate(event)} className="flex flex-col gap-4">
          <div className="flex flex-col gap-2 border-b border-border pb-4">
            <div className="flex items-center justify-between"><strong className="text-sm">Image size</strong>
              <output id="mw-pixel-count" className="text-sm text-text-muted">{(width * height / 1e6).toFixed(2)} MP</output></div>
            <div role="group" aria-label="Aspect ratio" className="flex flex-wrap gap-1">
              {RATIOS.map((ratio) => {
                const [w, h] = ratio.split(':').map(Number), active = Math.abs(width / height - w / h) < 0.015;
                return (
                  <button key={ratio} type="button" data-mw-ratio={ratio} aria-pressed={active} disabled={resizing}
                    className={cn('rounded-full border px-2.5 py-0.5 text-xs font-semibold disabled:opacity-50', active ? 'border-transparent bg-highlight-soft text-highlight' : 'border-border text-text-muted')}
                    onClick={() => change('height', String(Math.round(Number(values.width) * h / w / spec.alignment) * spec.alignment))}>{ratio}</button>
                );
              })}
            </div>
            <div className="grid grid-cols-2 gap-2">
              {([['width', 'Width · px', shownWidth, profile.limits?.max_width || 2048, 256], ['height', 'Height · px', shownHeight, profile.limits?.max_height || 2048, 256],
                ['n', 'Images', resizing ? '1' : values.n, profile.limits?.max_images || 8, 1]] as const).map(([name, label, shown, max, min]) => (
                <div key={name}>
                  <label htmlFor={`mw-${name}`} className="mb-1 block text-sm font-semibold">{label}</label>
                  <input id={`mw-${name}`} name={name} type="number" required min={min} max={max} step={name === 'n' ? 1 : spec.alignment} readOnly={resizing}
                    className={cn(field, 'w-full')} value={shown} onChange={(event) => change(name, event.target.value)} />
                </div>
              ))}
              <div>
                <label htmlFor="mw-upscale" className="mb-1 block text-sm font-semibold">Output upscale</label>
                <select id="mw-upscale" name="upscale" className={cn(field, 'w-full')} disabled={resizing} value={values.upscale} onChange={(event) => change('upscale', event.target.value)}>
                  {['1', '2', '4'].map((value) => <option key={value} value={value} disabled={Number(value) > (profile.limits?.max_upscale || (profile.upscaling ? 4 : 1))}>{value}</option>)}
                </select>
              </div>
            </div>
            <p id="mw-output-size" className="m-0 text-xs text-text-muted">
              {resizing ? 'Working size for the detail pass; final dimensions are set beside the source.' : `Final output: ${Math.round(width * scale)} × ${Math.round(height * scale)} px`}
            </p>
          </div>
          <div className="flex flex-col gap-2 border-b border-border pb-4">
            <div className="flex items-center justify-between">
              <label htmlFor="mw-steps" className="text-sm font-semibold">Sampling steps</label><output id="mw-steps-value" htmlFor="mw-steps">{values.steps}</output>
            </div>
            <input id="mw-steps" name="steps" type="range" min={1} max={profile.limits?.max_steps || 100} className="w-full accent-highlight"
              value={values.steps} onChange={(event) => change('steps', event.target.value)} />
            <p id="mw-steps-help" className="m-0 text-xs text-text-muted">
              {profile.family === 'flux2-klein' ? 'Distilled guidance is fixed. Use the selected workflow’s step count.' : 'Start with the workflow default; more steps increase render time.'}
            </p>
            <div id="mw-guidance-wrap" hidden={!spec.guidance}>
              <label htmlFor="mw-guidance" className="mb-1 block text-sm font-semibold">Prompt guidance</label>
              <input id="mw-guidance" name="guidance" type="number" min={0} max={20} step={0.1} className={cn(field, 'w-full')} disabled={!spec.guidance}
                value={values.guidance} onChange={(event) => change('guidance', event.target.value)} />
              <p className="m-0 mt-1 text-xs text-text-muted">Higher values follow the description more closely.</p>
            </div>
            <div id="mw-cfg-wrap" hidden={!spec.negative}>
              <label htmlFor="mw-cfg" className="mb-1 block text-sm font-semibold">CFG scale</label>
              <input id="mw-cfg" name="cfg_scale" type="number" min={0} max={30} step={0.1} className={cn(field, 'w-full')} disabled={locked}
                value={values.cfg_scale} onChange={(event) => change('cfg_scale', event.target.value)} />
            </div>
            <label htmlFor="mw-seed" className="mt-1 text-sm font-semibold">Seed</label>
            <div className="flex gap-1">
              <input id="mw-seed" name="seed" type="number" min={-1} max={2147483647} className={cn(field, 'w-full')} value={values.seed} onChange={(event) => change('seed', event.target.value)} />
              <Button id="mw-random-seed" variant="secondary" aria-label="Random seed" onClick={() => change('seed', '-1')}>↻</Button>
            </div>
            <p className="m-0 text-xs text-text-muted">−1 explores a new seed for each image.</p>
          </div>
          <details id="mw-reference-box" hidden={resizing} open={referencesOpen} onToggle={(event) => setReferencesOpen(event.currentTarget.open)}
            className={cn('border-b border-border pb-4', off && 'opacity-70')}>
            <summary className="cursor-pointer text-sm font-semibold">Reference images{' '}
              <span id="mw-reference-count" className={cn('ml-2 rounded-full px-2 text-xs', references.length > rules.most ? 'bg-danger-soft text-danger' : references.length ? 'bg-success-soft text-success' : 'border border-border')}>
                {rules.known ? `${references.length} / ${rules.most}` : String(references.length)}
              </span>
            </summary>
            <div className="pt-3">
              <p id="mw-reference-help" className={cn('mb-2 text-sm', off ? 'text-danger' : rules.known ? 'text-success' : 'text-text-muted')}>
                {!rules.known ? 'Choose a model to see whether it uses reference images.' : off ? '✗ This model does not use reference images.'
                  : (rules.editing ? 'Optional: add one starting image to redraw it. Strength controls how much changes; without a reference, generation uses the prompt.'
                    : `✓ Up to ${rules.most} image${rules.most === 1 ? '' : 's'}${rules.most > 1 ? '. Image 1 is the main one; say what to take from each, as in “the person from image 1 in the jacket from image 2”.' : '.'}`)
                  + (rules.upscaler ? ' Small reference images are enlarged first.' : ` No upscaler: each reference image needs at least ${(rules.pixels / 1e6).toFixed(1)} MP.`)}
              </p>
              <div id="mw-dropzone" className="rounded-md border border-dashed border-border-strong p-3" {...drop(addReferences)}>
                <label htmlFor="mw-upload" className="mb-1 block text-sm font-semibold">Drop images or choose files</label>
                <input id="mw-upload" type="file" accept="image/png,image/jpeg,image/webp" multiple className="w-full text-sm" disabled={off || (rules.known && full) || uploading > 0}
                  onChange={(event) => { const files = [...(event.target.files ?? [])]; event.target.value = ''; if (files.length) void safe(() => addReferences(files))(); }} />
              </div>
              <button id="mw-library" type="button" className="mt-2 text-sm text-highlight disabled:opacity-50" disabled={off || (rules.known && full) || uploading > 0}
                onClick={() => { void refresh(); setDialog('references'); }}>Saved references</button>
              {referenceList}
              <div id="mw-reference-options" hidden={!references.length}>
                <label htmlFor="mw-reference-mp" className="mb-1 mt-3 block text-sm font-semibold">Reference preparation · MP</label>
                <input id="mw-reference-mp" name="reference_megapixels" type="number" min={0.1} max={profile.reference_megapixels || 1} step={0.01} className={cn(field, 'w-full')}
                  value={values.reference_megapixels} onChange={(event) => change('reference_megapixels', event.target.value)} />
              </div>
              <div id="mw-strength-wrap" hidden={!(rules.editing && references.length)}>
                <label htmlFor="mw-strength" className="mt-3 block text-sm font-semibold">Image strength <output id="mw-strength-value">{Number(values.strength).toFixed(2)}</output></label>
                <input id="mw-strength" name="strength" type="range" min={0.05} max={1} step={0.05} className="w-full accent-highlight" value={values.strength} onChange={(event) => change('strength', event.target.value)} />
                <p className="m-0 text-xs text-text-muted">Lower preserves the source; higher changes it more.</p>
              </div>
              <div id="mw-mask-wrap" hidden={!references.length}>
                <label htmlFor="mw-mask" className="mb-1 mt-3 block text-sm font-semibold">Composite mask · PNG</label>
                <input id="mw-mask" type="file" accept="image/png" className="w-full text-sm" disabled={!references.length || uploading > 0}
                  onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void safe(() => uploadMask(file))(); }} />
                <p className="m-0 mt-1 text-xs text-text-muted">White or transparent areas are replaced; other pixels are preserved. Match the first reference’s size and output aspect. This blends the result after generation.</p>
                {mask && <button id="mw-clear-mask" type="button" className="text-sm text-highlight" onClick={() => setMask(null)}>Remove mask</button>}
              </div>
            </div>
          </details>
          <details id="mw-advanced" open={advancedOpen} onToggle={(event) => setAdvancedOpen(event.currentTarget.open)} className="border-b border-border pb-4">
            <summary className="cursor-pointer text-sm font-semibold">Advanced sampling & adapters</summary>
            <div className="grid grid-cols-2 gap-2 pt-3">
              {(['sampler', 'scheduler'] as const).map((name) => (
                <div key={name}>
                  <label htmlFor={`mw-${name}`} className="mb-1 block text-sm font-semibold">{name === 'sampler' ? 'Sampler' : 'Scheduler'}</label>
                  <select id={`mw-${name}`} name={name} className={cn(field, 'w-full')} value={values[name]} onChange={(event) => change(name, event.target.value)}>
                    {(name === 'sampler' ? data?.samplers ?? [] : data?.schedulers ?? []).map((value) => <option key={value} value={value}>{value}</option>)}
                  </select>
                </div>
              ))}
              <div id="mw-loras" className="col-span-full flex flex-col gap-2">
                {Object.entries(profile.loras ?? {}).map(([name, definition]) => (
                  <label key={name} className="block text-sm font-semibold">{name} · LoRA scale (0 = off)
                    <input type="number" min={-4} max={4} step={0.05} className={cn(field, 'mt-1 w-full')} data-lora={name} data-default={String(definition.scale ?? 0)}
                      placeholder={`Profile default: ${definition.scale ?? 0}`} value={loras[name] ?? ''} onChange={(event) => setLoras((now) => ({ ...now, [name]: event.target.value }))} />
                  </label>
                ))}
              </div>
              <Button id="mw-open-sweep" variant="secondary" className="col-span-full" onClick={() => setTool('sweep')}>Set up a parameter sweep</Button>
            </div>
          </details>
          <div className="flex flex-col gap-2 border-b border-border pb-4">
            <label className="flex items-center gap-2 text-sm">
              <input id="mw-preview" type="checkbox" className="size-4 accent-highlight" checked={preview} onChange={(event) => setPreview(event.target.checked)} />Live previews
            </label>
            <label id="mw-temporary-wrap" className="flex items-center gap-2 text-sm" hidden={!data?.can_unlogged}>
              <input id="mw-temporary" type="checkbox" className="size-4 accent-highlight" checked={temporary} onChange={(event) => setTemporary(event.target.checked)} />Temporary · no retained history
            </label>
            <p className="m-0 text-xs text-text-muted">No-log assets follow the existing temporary retention policy.</p>
          </div>
          <div>
            <div className="mb-2 flex justify-between text-sm">
              <span id="mw-run-summary">{resizing ? '1 image · AI detail resize' : `${n} image${n === 1 ? '' : 's'} · ${width} × ${height}`}</span>
              <span className="text-text-muted">Private run</span>
            </div>
            <Button id="mw-generate" type="submit" variant="primary" className="w-full" disabled={!models.length || Boolean(problem) || submitting || uploading > 0}>
              {resizing ? 'Resize & add detail' : 'Generate'}
            </Button>
            <span className="mt-1 block text-center text-xs text-text-muted">Ctrl / ⌘ + Enter to generate</span>
          </div>
          <p id="mw-availability" role="status" className={cn('m-0 text-xs', problem ? 'text-danger' : 'text-text-muted')}>
            {problem || (data && !models.length ? 'No available image model. An administrator can install the optional runtime and add a model under Models → Images.' : '')}
          </p>
        </form>
      </Card>
    </aside>
  );

  const sweepPanel = (
    <section id="mw-sweep-panel" className="min-w-0" {...region('sweep')} hidden={!placed.has('sweep')}>
      <Card title="Explore variations">
        <p className="mb-3 text-sm text-text-muted">Compare one setting at a time. Keep the seed fixed for useful comparisons.</p>
        <label className="mb-3 flex items-center gap-2 text-sm">
          <input id="mw-sweep-enabled" type="checkbox" className="size-4 accent-highlight" checked={sweep.enabled} onChange={(event) => setSweep((now) => ({ ...now, enabled: event.target.checked }))} />
          Enable parameter sweep
        </label>
        <div className="grid grid-cols-[minmax(0,1fr)] gap-2 min-[576px]:grid-cols-[5fr_7fr]">
          <div>
            <label htmlFor="mw-sweep-axis" className="mb-1 block text-sm font-semibold">Vary</label>
            <select id="mw-sweep-axis" className={cn(field, 'w-full')} value={sweep.axis} onChange={(event) => setSweep((now) => ({ ...now, axis: event.target.value }))}>
              <option value="seed">Seed</option><option value="steps">Steps</option>
              <option value="guidance" data-sweep-guidance disabled={!spec.guidance}>Guidance</option>
              <option value="cfg_scale" data-sweep-cfg disabled={!spec.negative || locked}>CFG scale</option>
            </select>
          </div>
          <div>
            <label htmlFor="mw-sweep-values" className="mb-1 block text-sm font-semibold">Values · comma separated</label>
            <input id="mw-sweep-values" className={cn(field, 'w-full')} placeholder="42, 43, 44" value={sweep.list} onChange={(event) => setSweep((now) => ({ ...now, list: event.target.value }))} />
          </div>
        </div>
        <p id="mw-sweep-summary" className="m-0 mt-1 text-xs text-text-muted">{sweepCount} values × {n} image{n === 1 ? '' : 's'} = {sweepCount * n} images</p>
        <details className="mt-3">
          <summary className="cursor-pointer text-sm">Multiple axes · JSON</summary>
          <label htmlFor="mw-sweep" className="mb-1 mt-2 block text-sm font-semibold">Parameter lists</label>
          <TextArea id="mw-sweep" rows={2} className="font-mono" placeholder='{"seed":[42,43],"steps":[20,28]}' value={sweep.json}
            onChange={(event) => setSweep((now) => ({ ...now, json: event.target.value }))} />
          <p className="text-xs text-text-muted">Overrides the simple sweep. Maximum 128 images per job; a sampler or scheduler sweep allows up to 512.</p>
          <p id="mw-sweep-keys-label" className="mb-1 text-xs text-text-muted">Valid keys · each a list of 1–32 different values</p>
          <ul aria-labelledby="mw-sweep-keys-label" className="m-0 list-none p-0 text-xs text-text-muted">
            {(data?.sweep_fields ?? []).map(([key, what]) => <li key={key}><code>{key}</code> {what}</li>)}
          </ul>
        </details>
      </Card>
    </section>
  );

  const history = (
    <section className={cn('ig-history min-w-0', gallery && 'flex flex-col')} aria-label="Private image library" {...region('history')}>
      <div className={cn('mb-3 flex flex-wrap justify-between gap-2', gallery && 'order-1 mb-0 mt-2')}>
        <h3 className={cn('m-0 text-base font-semibold', gallery && 'hidden')} data-section-title>Your images</h3>
        <label htmlFor="mw-library-filter" className="sr-only">Filter your images</label>
        <select id="mw-library-filter" className={cn(field, gallery ? 'w-full text-xs' : 'w-auto')} disabled={busy} value={filter}
          onChange={(event) => { setFilter(event.target.value as 'all' | 'favorites'); setPicked([]); }}>
          <option value="all">All images</option><option value="favorites">Session favorites</option>
        </select>
      </div>
      <form id="mw-library-actions" aria-busy={busy} className={cn('mb-3 flex flex-wrap items-center gap-2', gallery && 'hidden')} onSubmit={(event) => event.preventDefault()}>
        <span id="mw-selected-count" role="status" className="text-sm text-text-muted">{chosen.length} selected{busy ? ' · Working…' : ''}</span>
        <Button id="mw-select-all" variant="secondary" disabled={busy || !images.length} onClick={() => setPicked(images.map((row) => row.id))}>Select all shown</Button>
        <Button id="mw-clear-selection" variant="secondary" disabled={busy || !chosen.length} onClick={() => setPicked([])}>Clear selection</Button>
        <Button id="mw-download-selected" variant="secondary" disabled={busy || !chosen.length} onClick={() => void safe(() => downloadImages(chosen))()}>Download selected</Button>
        <TwoClickButton id="mw-delete-selected" label="Delete selected" confirm="Delete selected images?" variant="secondary" disabled={busy || !chosen.length}
          reset={`${chosen.join()}:${escapes}`} onConfirm={() => void safe(() => deleteImages(chosen))()} />
      </form>
      <div id="mw-thumbnails" ref={rail} role="list" aria-label="Generated images" style={gallery ? { maxHeight: galleryHeight } : undefined}
        className={cn('grid gap-3', gallery ? 'grid-cols-[minmax(0,1fr)] gap-2 overflow-y-auto p-0.5' : band === 'narrow' ? 'grid-cols-2' : 'grid-cols-4')}>
        {images.map((row) => {
          const title = `${row.filename || 'Generated image'} · ${row.width} × ${row.height} · seed ${row.metadata?.seed ?? 'unknown'}`;
          const pressed = !showing && row.id === current;
          return (
            <div key={row.id} role="listitem" className="ig-library-item relative">
              <button type="button" className={cn('mw-thumb flex w-full flex-col gap-1 rounded-md border border-border bg-surface p-1 text-left', pressed && 'outline outline-2 outline-offset-2 outline-highlight')}
                data-id={row.id} title={title} aria-label={title} aria-pressed={pressed} onClick={() => choose(row.id)}>
                <img src={imageURL(row.id)} alt={`Image, seed ${row.metadata?.seed ?? 'unknown'}`} loading="lazy"
                  className={cn('w-full rounded object-cover', gallery ? 'aspect-square' : 'aspect-[4/3]')} />
                <span data-title className={cn('truncate text-xs font-semibold', gallery && 'hidden')}>
                  {(favorites.includes(row.id) ? '★ ' : '') + (row.metadata?.settings?.detail_resize ? 'AI detail resize' : 'Generated image')}
                </span>
                <small data-detail className={cn('truncate text-xs text-text-muted', gallery && 'hidden')}>{row.width} × {row.height} · seed {row.metadata?.seed ?? 'unknown'}</small>
              </button>
              <input type="checkbox" data-select-image data-id={row.id} aria-label={`Select ${row.filename || row.id} · seed ${row.metadata?.seed ?? 'unknown'}`}
                className={cn('absolute right-0 top-0 m-2 size-4 accent-highlight', gallery && 'hidden')} disabled={busy} checked={chosen.includes(row.id)}
                onChange={(event) => setPicked((now) => (event.target.checked ? [...now, row.id] : now.filter((id) => id !== row.id)))} />
            </div>
          );
        })}
      </div>
      <p id="mw-library-empty" className="text-sm text-text-muted" hidden={images.length > 0}>No images match this view.</p>
      <Button id="mw-older" variant="ghost" hidden={!more} className={cn(gallery && 'order-2')} onClick={() => void safe(olderImages)()}>Load older images</Button>
    </section>
  );

  const queue = (
    <section className="ig-queue min-w-0" aria-label="Generation queue" {...region('queue')}>
      <Card title="Run queue">
        <div className="overflow-x-auto py-1">
          <div id="mw-jobs">
            {jobs.map((job) => <QueueRow key={job.id} job={job} act={act(job)} compare={() => { setCompareAsk({ id: job.id }); setView('compare'); }} />)}
          </div>
        </div>
        <p id="mw-queue-empty" className="m-0 text-sm text-text-muted" hidden={jobs.length > 0}>Your next run will appear here.</p>
      </Card>
    </section>
  );

  const libraryDialog = (resizeChoice: boolean) => (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(130px,1fr))] gap-3.5">
      {(data?.references ?? []).map((row) => (
        <div key={row.id} className="flex flex-col gap-1">
          <button type="button" className="rounded-md border border-border p-1 text-left hover:bg-surface-sunken" onClick={() => {
            if (resizeChoice) chooseResizeSource(row);
            else {
              if (!references.includes(row.id) && references.length >= rules.most) { setMessage('This workflow’s reference slots are full.'); return; }
              if (!references.includes(row.id)) setReferences((now) => [...now, row.id]);
            }
            setDialog(null);
          }}>
            <img src={imageURL(row.id)} alt={row.filename} className="h-[90px] w-full object-contain" />
            <span className="block truncate text-sm">{row.filename}</span>
          </button>
          <a href={`${imageURL(row.id, 'content')}?download=1`} className="text-sm">Download</a>
          <span data-delete-reference><TwoClickButton label="Delete" confirm="Delete this image?" variant="ghost" reset={escapes} onConfirm={() => void safe(() => removeReference(row))()} /></span>
        </div>
      ))}
      {!data?.references.length && <p className="m-0">No saved references yet.</p>}
    </div>
  );
  const guide = imageHelp(profile.family);
  const dialogs: Record<Dialog, [string, ReactNode]> = {
    toolkit: ['Creative toolkit', (
      <>
        <p className="text-sm text-text-muted">Additional tools planned for this workspace. They will appear when their model and runtime support is available.</p>
        <div className="grid grid-cols-[minmax(0,1fr)] gap-3 min-[751px]:grid-cols-2">
          {PROPOSED.map(([name, description]) => (
            <div key={name} className="rounded-md border border-border p-3">
              <div className="flex justify-between gap-2"><strong>{name}</strong><Badge>Proposed</Badge></div>
              <p className="mb-0 mt-2 text-sm text-text-muted">{description}</p>
            </div>
          ))}
        </div>
      </>
    )],
    guide: ['Model guide', (
      <>
        <p>{spec.label} · {spec.guidance ? 'Prompt guidance' : spec.negative ? 'CFG and negative prompts' : 'Distilled guidance'} · {profile.limits?.max_references ?? 0} reference images.</p>
        {guide && <div className="mb-3">{guide.lines.map((line) => <p key={line} className="mb-2 text-sm text-text-muted">{line}</p>)}
          {guide.link && <a href={guide.link.href} className="text-sm">{guide.link.label}</a>}</div>}
        <ButtonLink href="/docs/modules/mirrorwall">Open image generation guide</ButtonLink>
      </>
    )],
    tips: ['Prompt tips', <p key="tips">{promptHelp}</p>],
    save: ['Save workflow', <SaveWorkflow key="save" manage={Boolean(data?.can_manage)} onSave={async (name, published) => {
      const kept: Settings = requestFor({ model: modelName, values, loras, profile, preview, references, tool, plan, resize });
      delete kept.model; delete kept.prompt; delete kept.partial_images; delete kept.detail_resize;
      await post('presets', { name, model: modelName, settings: kept, published });
      setDialog(null); await refresh();
    }} />],
    references: ['Saved references', libraryDialog(false)],
    'resize-references': ['Saved references', libraryDialog(true)],
  };

  return (
    <div id="mw-studio" className={cn('flex flex-col gap-4', gallery && 'gap-3')} data-view={view}>
      {!gallery && header}
      {subnav}
      <div id="mw-message" hidden={!message} aria-live="polite" className={cn(gallery && 'order-1')}>{message && <Alert tone="danger" title={message} />}</div>
      <div className={cn('grid items-start', gallery ? 'order-0 gap-4' : 'gap-5', band === 'narrow' && 'gap-4', gallery && band === 'narrow' && 'gap-2')}
        style={{
          gridTemplateColumns: columns, gridTemplateAreas: areas.map((row) => `'${row.join(' ')}'`).join(' '),
          gridTemplateRows: filler ? areas.map((row) => (row.includes('.') ? '1fr' : 'auto')).join(' ') : undefined,
        }}>
        {tools}{viewer}{compose}{settings}{history}{queue}{sweepPanel}
        <section id="mw-compare-view" className="min-w-0" aria-label="Compare a run" {...region('compare')}>
          <Compare jobs={jobs} shown={view === 'compare'} asked={compareAsk} preferences={preferences} />
        </section>
      </div>
      {gallery && header}
      <dialog id="mw-dialog" ref={dialogRef} aria-labelledby="mw-dialog-title" onClose={() => setDialog(null)}
        className="m-auto max-h-[90dvh] w-[min(780px,calc(100vw-2rem))] rounded-lg border border-border bg-surface p-4 text-text backdrop:bg-black/50">
        <div className="flex items-start justify-between gap-2">
          <h3 id="mw-dialog-title" className="m-0 text-base font-semibold">{dialog ? dialogs[dialog][0] : ''}</h3>
          <Button variant="ghost" aria-label="Close" onClick={() => setDialog(null)}>×</Button>
        </div>
        <div id="mw-dialog-content" className="mt-3">{dialog ? dialogs[dialog][1] : null}</div>
      </dialog>
    </div>
  );
}

/** The Save workflow form: a name and, for model managers, whether other users may use it. */
function SaveWorkflow({ manage, onSave }: { manage: boolean; onSave: (name: string, published: boolean) => Promise<void> }) {
  const [name, setName] = useState('');
  const [published, setPublished] = useState(false);
  const [problem, setProblem] = useState('');
  return (
    <form className="flex flex-col gap-3" onSubmit={(event) => {
      event.preventDefault();
      onSave(name, published).catch((error: Error) => setProblem(error.message));
    }}>
      <label htmlFor="mw-preset-name" className="text-sm font-semibold">Workflow name</label>
      <Input id="mw-preset-name" required maxLength={120} autoFocus value={name} onChange={(event) => setName(event.target.value)} />
      {manage && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="size-4 accent-highlight" checked={published} onChange={(event) => setPublished(event.target.checked)} />Share with other users
        </label>
      )}
      {problem && <Alert tone="danger" title={problem} />}
      <div><Button type="submit" variant="primary">Save workflow</Button></div>
    </form>
  );
}
