import type { Mode } from '../../components/ModelFields';
import type { Profiles, Values } from './profiles';

/**
 * The model setup dialog's form and the settings it sends, as mirrorwall/static/models.js built them:
 * `fromModel` fills the form from one copy of a model, `settingsOf` is the profile `POST /mirrorwall-models`
 * (or `/video-models`) takes, and `checked` reads the parts check of `POST …/check`.
 */

export interface FileRef { path: string; machine: string }
export interface StoredFile { path: string; moving?: boolean; facts?: { what?: string; image_component?: unknown; image_identity?: { kind?: string }; kind?: string; [more: string]: unknown } }
export interface FileNode { name: string; files?: StoredFile[] }
export interface Listed extends StoredFile { machine: string }

export interface Sdcpp {
  family?: string; mode?: string; split_mode?: string; components?: Record<string, string>; host_ram_mib?: number; reference_megapixels?: number;
  threads?: number; staged?: boolean; defaults?: Values; limits?: Values; loras?: Record<string, { file: string; scale?: number; is_high_noise?: boolean | string }>;
  upscaler?: string; vram_limit_gib?: number[]; recipe?: string; runtime_capabilities?: unknown; layer_weights?: unknown; [more: string]: unknown;
}
/** One copy of a model on one node, as `GET /mirrorwall-models` lists it. */
export interface Copy {
  name: string; node: string; model_id?: string; workflow_model?: string; workflow_model_id?: string; alone?: boolean;
  gpus?: number | string[]; flags?: { model?: string; [flag: string]: unknown }; sdcpp: Sdcpp;
  measured?: { mib: number[]; at: string }; image_profile?: { gpu_peak_mib: number[]; rss_peak_mib: number };
}
export interface InventoryNode { name: string; state?: string; accepting_work?: boolean; lifecycle?: string }
export interface Inventory {
  models: Copy[]; cards: string[]; node_cards?: Record<string, string[]>; default_node?: string; nodes: InventoryNode[];
  engines?: Engines; node_engines?: Record<string, Engines>;
}
export interface Engines { engines?: { id: string; available?: boolean; why?: string }[] }

export interface LoraRow { key: number; name: string; file: FileRef; scale: string; high: boolean }
export interface SetupForm {
  name: string; family: string; files: Record<string, FileRef>; split: string; mode: Mode; pins: string[]; automatic: number; alone: boolean;
  ram: string; threads: string; staged: boolean; refMp: string; vram: string; recipe: string;
  defaults: Record<string, string>; defaultsRest: string; limits: Record<string, string>; limitsRest: string;
  loras: LoraRow[]; lorasText: string | null; targets: string[];
}

export const EMPTY: FileRef = { path: '', machine: '' };
export const componentsOf = (video: boolean) => (video
  ? ['text_encoder', 'vae', 'high_noise_diffusion_model', 'audio_vae', 'embeddings_connectors', 'byt5', 'clip_vision', 'latent_upscaler', 'tae']
  : ['text_encoder', 'vae', 'clip_l', 'clip_g', 'tokenizer', 'control_net']);
export const slotsOf = (video: boolean) => ['diffusion', ...componentsOf(video), ...(video ? [] : ['upscaler'])];
/** The file choices in the order the dialog shows them, with their labels. */
export const slotLabels = (video: boolean): [string, string][] => [['diffusion', 'Diffusion weights'], ['text_encoder', 'Text encoder'], ['vae', 'VAE'],
  ...(video ? [['high_noise_diffusion_model', 'High-noise diffusion weights'], ['audio_vae', 'Audio VAE'], ['embeddings_connectors', 'Embeddings connector'],
    ['byt5', 'ByT5 GlyphXL'], ['clip_vision', 'CLIP Vision'], ['latent_upscaler', 'Latent upscaler'], ['tae', 'Preview decoder']] as [string, string][]
    : [['clip_l', 'CLIP L'], ['clip_g', 'CLIP G'], ['upscaler', 'Image upscaler'], ['tokenizer', 'Tokenizer JSON'], ['control_net', 'ControlNet']] as [string, string][])];

export interface NumberSpec { key: string; label: string; unit: string; min: number; max: number; step: string }
const spec = (key: string, label: string, unit: string, min: number, max: number, step = '1'): NumberSpec => ({ key, label, unit, min, max, step });
export const defaultFields = (video: boolean): NumberSpec[] => [spec('width', 'Width', 'px', 256, 4096), spec('height', 'Height', 'px', 256, 4096),
  spec('steps', 'Steps', '', 1, 200), spec('guidance', 'Guidance', '', 0, 30, 'any'), spec('seed', 'Seed', '', -1, 2147483647),
  ...(video ? [spec('seconds', 'Length', 'seconds', 0.1, 10, 'any'), spec('fps', 'Frame rate', 'fps', 1, 60)]
    : [spec('cfg_scale', 'CFG scale', '', 0, 30, 'any'), spec('n', 'Images per request', '', 1, 64), spec('upscale', 'Upscale', '×', 1, 4)])];
export const limitFields = (video: boolean): NumberSpec[] => [spec('max_width', 'Maximum width', 'px', 256, 4096), spec('max_height', 'Maximum height', 'px', 256, 4096),
  spec('max_steps', 'Maximum steps', '', 1, 200),
  ...(video ? [spec('max_seconds', 'Maximum length', 'seconds', 0.1, 10, 'any'), spec('max_frames', 'Maximum frames', '', 5, 601),
    spec('max_pixel_frames', 'Pixel × frame budget', '', 327680, 553881600), spec('max_job_seconds', 'Job timeout', 'seconds', 30, 7200)]
    : [spec('max_images', 'Maximum images', '', 1, 64), spec('max_references', 'Reference images', '', 0, 8), spec('max_pixels', 'Pixel budget', 'px', 65536, 16777216),
      spec('max_upscale', 'Maximum upscale', '×', 1, 4)])];
const CHOICES = ['sampler', 'scheduler'];

/** Files the dialog lists: model storage on every node, without files being moved. */
export function listed(nodes: FileNode[]): Listed[] {
  return nodes.flatMap((source) => (source.files ?? []).filter((file) => !file.moving).map((file) => ({ ...file, machine: source.name })));
}
const image = (file: Listed) => file.facts?.what === 'image' || Boolean(file.facts?.image_component);
// Any language model can be a text encoder, so that list keeps every model file; the check says whether it fits.
const encoder = (file: Listed) => image(file) || file.facts?.what === 'model' || file.facts?.image_identity?.kind === 'text_encoder';
export const choicesFor = (slot: string, files: Listed[]) => files.filter(slot === 'text_encoder' ? encoder : image);
export const loraFiles = (files: Listed[]) => files.filter((file) => file.facts?.image_identity?.kind === 'lora' || file.facts?.kind === 'lora');
/** `node · folder · file`, as the Jinja page labelled each choice. */
export function fileLabel(path: string, machine: string): string {
  const parts = path.split('/').filter(Boolean);
  return `${machine} · ${parts.at(-2) || '/'} · ${parts.at(-1) || path}`;
}

/** Labelled values and the rest of an object (the Advanced JSON). */
function split(value: Values | undefined, keys: string[]): [Record<string, string>, string] {
  const rest: Record<string, unknown> = { ...value };
  const shown = Object.fromEntries(keys.map((key) => { const one = rest[key]; delete rest[key]; return [key, one === undefined || one === null ? '' : String(one)]; }));
  return [shown, JSON.stringify(rest, null, 2)];
}
/** The labelled values over the Advanced JSON; a key in both is refused (QA-065). */
export function joined(rest: string, shown: Record<string, string>): Values {
  const value = JSON.parse(rest || '{}') as unknown;
  if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('Advanced settings must be a JSON object.');
  const result = value as Values;
  for (const [key, one] of Object.entries(shown)) {
    if (Object.hasOwn(result, key)) throw new Error(`Use the labelled field for ${key}.`);
    if (one !== '') result[key] = CHOICES.includes(key) ? one : Number(one);
  }
  return result;
}

export const withDefaults = (form: SetupForm, video: boolean, values: Values): SetupForm => {
  const [defaults, defaultsRest] = split(values, [...defaultFields(video).map((one) => one.key), ...CHOICES]);
  return { ...form, defaults, defaultsRest };
};
export const withLimits = (form: SetupForm, video: boolean, values: Values): SetupForm => {
  const [limits, limitsRest] = split(values, limitFields(video).map((one) => one.key));
  return { ...form, limits, limitsRest };
};
/** The limits as the form shows them, Advanced JSON included; unreadable JSON gives the labelled values alone. */
export function limitsNow(form: SetupForm): Values {
  try { return joined(form.limitsRest, form.limits); } catch { return Object.fromEntries(Object.entries(form.limits).filter(([, one]) => one !== '').map(([key, one]) => [key, Number(one)])); }
}

let rows = 0;
export const loraRow = (name = '', entry: { file?: string; scale?: number; is_high_noise?: boolean | string } = {}, machine = ''): LoraRow => ({
  key: ++rows, name, file: { path: entry.file ?? '', machine: entry.file ? machine : '' }, scale: String(entry.scale ?? 1),
  high: entry.is_high_noise === true || entry.is_high_noise === 'true',
});
/** The LoRAs JSON's rows; a value that is not an object is refused. */
export function lorasFrom(text: string, machine: string): LoraRow[] {
  const values = JSON.parse(text || '{}') as unknown;
  if (!values || Array.isArray(values) || typeof values !== 'object') throw new Error('LoRAs must be a JSON object.');
  return Object.entries(values as Record<string, { file?: string; scale?: number; is_high_noise?: boolean }>).map(([name, entry]) => loraRow(name, entry, machine));
}
/** The rows as the profile's `loras`: a row needs a name and a file, and names are unique. */
export function lorasOf(form: SetupForm, video: boolean): NonNullable<Sdcpp['loras']> {
  const values: NonNullable<Sdcpp['loras']> = {};
  for (const row of form.loras) {
    if (!row.name && !row.file.path) continue;
    if (!row.name || !row.file.path) throw new Error('Each LoRA needs a name and a file.');
    if (Object.hasOwn(values, row.name)) throw new Error('LoRA names must be unique.');
    values[row.name] = { file: row.file.path, scale: Number(row.scale), ...(video ? { is_high_noise: row.high } : {}) };
  }
  return values;
}
export const lorasJson = (form: SetupForm, video: boolean) => {
  try { return JSON.stringify(lorasOf(form, video), null, 2); } catch { return form.lorasText ?? '{}'; }
};

const IMAGE_LIMITS = { max_width: 1024, max_height: 1024, max_pixels: 1048576, max_steps: 50, max_images: 8, max_references: 2 };

/** The form for one copy of a model on `node`, or for a new model (`model` null) installed on `targets`. */
export function fromModel(model: Copy | null, profiles: Profiles, node: string, targets: string[]): SetupForm {
  const profile = model?.sdcpp ?? {};
  const family = profile.family || (profiles.video ? 'wan2.1' : 'flux2-klein');
  const at = (path?: string): FileRef => (path ? { path, machine: node } : EMPTY);
  const gpus = model?.gpus ?? 1;
  const pins = Array.isArray(gpus) ? gpus : [];
  const blank: SetupForm = {
    name: model?.name ?? '', family, files: Object.fromEntries(slotsOf(profiles.video).map((slot) => [slot, EMPTY])), split: profile.split_mode || 'single',
    mode: gpus === 0 ? 'cpu' : pins.length ? 'pin' : 'auto', pins, automatic: typeof gpus === 'number' && gpus > 0 ? gpus : 0,
    alone: profiles.video || Boolean(model?.alone), ram: String(profile.host_ram_mib || 8192), threads: String(profile.threads || 4), staged: profile.staged !== false,
    refMp: String(profile.reference_megapixels || 1), vram: profile.vram_limit_gib?.join(',') ?? '', recipe: profile.recipe ?? '',
    defaults: {}, defaultsRest: '{}', limits: {}, limitsRest: '{}', loras: [], lorasText: null, targets,
  };
  blank.files.diffusion = at(model?.flags?.model);
  for (const name of componentsOf(profiles.video)) blank.files[name] = at(profile.components?.[name]);
  if (!profiles.video) blank.files.upscaler = at(profile.upscaler);
  blank.loras = Object.entries(profile.loras ?? {}).map(([name, entry]) => loraRow(name, entry, node));
  const spec = profiles.spec(family);
  return withLimits(withDefaults(blank, profiles.video, profile.defaults || spec.defaults), profiles.video,
    profile.limits || (profiles.video ? spec.limits ?? {} : IMAGE_LIMITS));
}

/** A new model's family: its defaults, and the references the family allows. */
export function withFamily(form: SetupForm, family: string, profiles: Profiles, isNew: boolean): SetupForm {
  let next = { ...form, family };
  if (!isNew) return next;
  const spec = profiles.spec(family);
  next = withDefaults(next, profiles.video, spec.defaults);
  if (family === 'sdxl') next = withLimits(next, profiles.video, { ...limitsNow(next), max_references: 1 });
  if (spec.textOnly) next = withLimits(next, profiles.video, { ...limitsNow(next), max_references: 0 });
  return next;
}

/** Video models and an SDXL ControlNet are admitted alone; why, or ''. */
export function exclusiveWhy(form: SetupForm, video: boolean): string {
  return video ? 'Video models always keep their GPUs to themselves.'
    : form.files.control_net?.path.trim() ? 'A ControlNet adds memory beside the model, so the model keeps its GPUs to itself.' : '';
}

/** The GPUs the form asks for: 0 (CPU), the pinned cards, or an automatic count. */
export function gpusOf(form: SetupForm): number | string[] {
  if (form.mode === 'cpu') return 0;
  if (form.mode === 'pin') {
    if (!form.pins.length) throw new Error('Choose at least one GPU.');
    return form.pins;
  }
  return form.automatic || (form.split === 'single' ? 1 : 2);
}

export interface Settings { engine: 'sdcpp'; flags: { model: string; 'ctx-size': 0 }; sdcpp: Sdcpp; gpus: number | string[]; alone: boolean }

/** The profile the form describes; `strict` refuses unreadable JSON, otherwise it is left out so the files can still be checked. */
export function settingsOf(form: SetupForm, model: Copy | null, video: boolean, strict = true): Settings {
  const parsed = <T>(read: () => T, name: string, fallback: T): T => {
    try { return read(); } catch (error) {
      // Only unreadable JSON is a syntax error; a key that belongs in a labelled field says which one (QA-065).
      if (strict) throw error instanceof SyntaxError ? new Error(`The ${name} field is not valid JSON.`) : error;
      return fallback;
    }
  };
  const profile: Sdcpp = {
    ...model?.sdcpp, family: form.family, split_mode: form.split, components: {}, host_ram_mib: Number(form.ram),
    ...(!video ? { reference_megapixels: Number(form.refMp) } : { mode: 'vid_gen' }), threads: Number(form.threads), staged: form.staged,
    defaults: parsed(() => joined(form.defaultsRest, form.defaults), 'defaults', {}), limits: parsed(() => joined(form.limitsRest, form.limits), 'limits', {}),
    loras: parsed(() => (form.lorasText === null ? lorasOf(form, video) : lorasOf({ ...form, loras: lorasFrom(form.lorasText, '') }, video)), 'loras', {}),
  };
  if (video) { if (form.recipe) profile.recipe = form.recipe; else delete profile.recipe; }
  for (const name of componentsOf(video)) if (form.files[name]?.path.trim()) profile.components![name] = form.files[name].path.trim();
  if (!video && form.files.upscaler?.path.trim()) profile.upscaler = form.files.upscaler.path.trim(); else delete profile.upscaler;
  if (form.vram.trim()) profile.vram_limit_gib = form.vram.split(',').map(Number); else delete profile.vram_limit_gib;
  delete profile.layer_weights;
  const gpus = gpusOf(form);
  if (gpus === 0) profile.split_mode = 'single';
  return { engine: 'sdcpp', flags: { model: form.files.diffusion.path.trim(), 'ctx-size': 0 }, sdcpp: profile, gpus, alone: video || Boolean(profile.components!.control_net) || form.alone };
}

/** Placement as it changes: CPU and one card take one GPU's split; several cards a component split. */
export function placed(form: SetupForm, change: Partial<SetupForm>): SetupForm {
  const next = { ...form, ...change };
  if ('mode' in change) next.automatic = 0;
  if ('split' in change) next.automatic = 0;
  if (next.mode === 'cpu' || (next.mode === 'pin' && next.pins.length === 1)) next.split = 'single';
  if (next.mode === 'pin' && next.pins.length > 1 && next.split === 'single') next.split = 'components';
  return next;
}

/** What `POST …/check` says about each part. */
export interface Slot { slot: string; need: 'required' | 'optional' | 'unused'; status: 'ok' | 'missing' | 'wrong' | 'optional' | 'unused'; message: string;
  why?: string; found?: unknown; candidates?: string[]; choices?: { path: string; machine?: string; tier?: string }[]; get?: { file: string; repository: string } }
export interface Found {
  ready: boolean; slots: Slot[]; loras: { name: string; status: string; message: string }[]; get_diffusion: { label: string; repository: string; file: string }[];
  detected_family?: string; family_matches?: boolean; variant_label?: string;
}
export const ICONS: Record<string, string> = { ok: '✓', missing: '✗', wrong: '✗', optional: '○', unused: '!' };
export const NEEDS: Record<string, string> = { required: 'Required', optional: 'Optional', unused: 'Not used' };
/** How many parts must change before the model can run. */
export const missingCount = (found: Found) => found.slots.filter((one) => ['missing', 'wrong'].includes(one.status) || (one.status === 'unused' && Boolean(one.found))).length
  + found.loras.filter((one) => one.status !== 'ok').length;
