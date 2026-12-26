/**
 * Image generation's data: what `GET /mirrorwall-api/state` holds and the rules the studio applies
 * before it sends a job (`POST /mirrorwall-api/jobs`): field values, references, detail resizing and sweeps.
 * The family rules are `imageSpec` in ../media-models/profiles.ts.
 */
import { imageSpec } from '../media-models/profiles';

export interface Workflow {
  family?: string; exclusive?: boolean; upscaling?: boolean; reference_megapixels?: number;
  defaults?: Record<string, number | string>; loras?: Record<string, { scale?: number }>;
  limits?: { max_width?: number; max_height?: number; max_pixels?: number; max_steps?: number; max_images?: number; max_references?: number; max_upscale?: number };
}
export interface ImageModel { id: string; model_id?: string; image_workflow?: Workflow }
export interface Metadata {
  seed?: number; job?: string; model_id?: string; settings?: Settings; workflow?: { id?: string; api_name?: string; version?: number; draft?: boolean };
  output?: string; step?: string; source?: string; stages?: Record<string, Settings>; [key: string]: unknown;
}
export interface Asset { id: string; filename?: string; width: number; height: number; temporary?: boolean; created?: number; metadata?: Metadata }
export interface Job {
  id: string; model?: string; status: string; created?: number; error?: string | null; references?: string[];
  settings?: { request?: Settings; sweep?: Record<string, unknown>; references?: string[]; mask?: string | null } | null;
  request_counts?: { total?: number; completed?: number; failed?: number } | null;
  progress?: { stage?: string; step?: number; total_steps?: number; b64_json?: string; error?: { message?: string } } | null;
}
export interface Preset { id: string; name: string; version: number; published?: boolean; model?: string; model_id?: string; settings: Settings }
export interface State {
  models: ImageModel[]; assets: Asset[]; references: Asset[]; presets: Preset[]; jobs: Job[];
  can_manage: boolean; can_unlogged: boolean; image_max_megapixels: number; samplers: string[]; schedulers: string[]; sweep_fields: [string, string][];
}
export type Settings = Record<string, any>;  // eslint-disable-line @typescript-eslint/no-explicit-any -- a request as the image API takes it

/** The form's fields, as text, and the numeric ones among them. */
export const FIELDS = ['width', 'height', 'steps', 'n', 'seed', 'guidance', 'cfg_scale', 'sampler', 'scheduler', 'upscale', 'reference_megapixels', 'strength'] as const;
export type Values = Record<(typeof FIELDS)[number] | 'prompt' | 'negative_prompt', string>;
export type Tool = 'generate' | 'resize';
export type View = 'generate' | 'gallery' | 'compare' | 'library' | 'queue';

export const imageURL = (id: string, kind: 'thumbnail' | 'content' = 'thumbnail') => `/mirrorwall-api/assets/${encodeURIComponent(id)}/${kind}`;
export const STYLES: Record<string, string> = {
  cinematic: 'Cinematic lighting, deliberate composition, subtle film grain.',
  editorial: 'Editorial photography, natural texture, considered color palette.',
  illustration: 'Handcrafted illustration, expressive shapes, subtle paper texture.',
};
export const DETAIL_PROMPT = 'Preserve the original composition, colors and identity. Refine natural textures and fine edges with faithful high-resolution detail.';

export const blank = (): Values => ({
  width: '1024', height: '1024', steps: '28', n: '1', seed: '-1', guidance: '4', cfg_scale: '7', sampler: 'euler', scheduler: 'discrete',
  upscale: '1', reference_megapixels: '0.5', strength: '0.75', prompt: '', negative_prompt: '',
});

/** Values laid over the form's: only those the source names, as text. */
export function applied(values: Values, from: Settings): Values {
  const next = { ...values };
  for (const key of Object.keys(next) as (keyof Values)[]) if (from[key] !== undefined && from[key] !== null) next[key] = String(from[key]);
  return next;
}

/** Each LoRA's strength: a value the source names, else (when it names no LoRAs) the one entered, else the profile's. */
export function appliedLoras(loras: Record<string, string>, profile: Workflow, from?: Record<string, number>): Record<string, string> {
  return Object.fromEntries(Object.entries(profile.loras ?? {}).map(([name, definition]) => {
    if (from === undefined && loras[name] !== undefined && loras[name] !== '') return [name, loras[name]];
    return [name, String(from?.[name] ?? definition.scale ?? 0)];
  }));
}

/** A shared model measured at CFG 1 has no negative-prompt pass measured, so its CFG stays 1; any other may change it. */
export const cfgLocked = (profile: Workflow) => !profile.exclusive && Number(profile.defaults?.cfg_scale ?? imageSpec(profile.family).defaults.cfg_scale) === 1;

/** The settings an image was made with: an ordinary job's own, or for a workflow output the step that made its image. */
export function settingsOf(metadata?: Metadata): Settings {
  if (metadata?.settings && Object.keys(metadata.settings).length) return metadata.settings;
  const stages = metadata?.stages ?? {};
  return stages[metadata?.source ?? ''] ?? stages[metadata?.step ?? ''] ?? {};
}

/** The details shown for an image: its workflow, model, seed, size, sampling and prompts. */
export function factsOf(one: Asset): [string, string][] {
  const values = settingsOf(one.metadata), workflow = one.metadata?.workflow;
  const facts: [string, unknown][] = [];
  if (workflow) {
    facts.push(['Workflow', 'workflow:' + workflow.api_name + (workflow.draft ? ' · unsaved draft' : workflow.version ? ' · version ' + workflow.version : '')]);
    facts.push(['Output', one.metadata?.output || 'Output']);
  }
  facts.push(['Model', values.model || (workflow && !one.metadata?.stages?.[one.metadata?.source ?? ''] ? 'None (no model step)' : 'Unavailable')]);
  facts.push(['Seed', one.metadata?.seed ?? 'Unknown'], ['Size', `${one.width} × ${one.height}`], ['Steps', values.steps ?? 'Unknown'],
    ['Sampler', values.sampler || 'Unknown'], ['Scheduler', values.scheduler || 'Unknown']);
  if (values.cfg_scale !== undefined && values.cfg_scale !== null) facts.push(['CFG', values.cfg_scale]);
  if (values.guidance !== undefined && values.guidance !== null) facts.push(['Guidance', values.guidance]);
  if (values.detail_resize) facts.push(['Detail strength', values.strength]);
  if (values.upscale > 1) facts.push(['Upscale', values.upscale + '×']);
  facts.push(['Prompt', values.prompt || 'Not retained']);
  if (values.negative_prompt) facts.push(['Negative prompt', values.negative_prompt]);
  return facts.map(([key, value]) => [key, String(value)]);
}

/** What an exported settings file holds: the seed, settings and size, and a workflow output's workflow and steps (QA-078). */
export function exported(one: Asset) {
  const kept = Object.fromEntries(['workflow', 'output', 'step', 'source', 'item', 'stages', 'model_id', 'fingerprint', 'build', 'request_id']
    .filter((key) => one.metadata?.[key] !== undefined && one.metadata?.[key] !== null).map((key) => [key, one.metadata![key]]));
  return { seed: one.metadata?.seed, settings: settingsOf(one.metadata), width: one.width, height: one.height, ...kept };
}

/** What the chosen model does with reference images: how many, how, and whether small ones can be enlarged. */
export function referenceRules(profile: Workflow, megapixels: string) {
  return {
    most: profile.limits?.max_references ?? 2, editing: profile.family === 'sdxl', upscaler: Boolean(profile.upscaling),
    pixels: Number(megapixels || profile.reference_megapixels || 1) * 1e6, known: Boolean(profile.family),
  };
}
export type Rules = ReturnType<typeof referenceRules>;

/** True when a reference is below the size it is prepared at, as the server computes it (aspect kept, multiples of 16). */
export function tooSmall(size: { width: number; height: number } | undefined, pixels: number) {
  if (!size) return false;
  const factor = Math.sqrt(pixels / (size.width * size.height));
  return size.width * size.height < Math.max(16, Math.round(size.width * factor / 16) * 16) * Math.max(16, Math.round(size.height * factor / 16) * 16);
}

/** A reason generation cannot start with these references, or ''. */
export function referenceProblem(rules: Rules, references: string[], sizes: Record<string, { width: number; height: number }>, mask: string | null) {
  if (!rules.known) return '';
  if (references.length > rules.most) {
    return rules.most ? `This model uses at most ${rules.most} reference image${rules.most === 1 ? '' : 's'}; remove ${references.length - rules.most}.`
      : 'This model does not use reference images; remove them to generate.';
  }
  const small = references.findIndex((id) => tooSmall(sizes[id], rules.pixels));
  if (small >= 0 && !rules.upscaler) return `Reference ${small + 1} is smaller than this model’s reference size and the model has no upscaler: use a larger image or a lower reference size.`;
  if (mask && !references.length) return 'An edit mask needs a reference image.';
  return '';
}

export interface Plan { width?: number; height?: number; targetWidth: number; targetHeight: number; error: string }

/** The working size of a detail resize and its final size, or why it cannot run. */
export function resizePlan(profile: Workflow, source: Asset | null, target: { width: string; height: string }, temporary: boolean, maximum: number): Plan {
  const limits = profile.limits ?? {}, targetWidth = Number(target.width), targetHeight = Number(target.height);
  const failed = (error: string): Plan => ({ error, targetWidth, targetHeight });
  if (profile.family !== 'sdxl' || !profile.exclusive || (limits.max_references ?? 1) < 1) return failed('Choose an exclusive SDXL workflow that accepts a source image.');
  if (!source) return failed('Upload an image or choose a saved source first.');
  if (![targetWidth, targetHeight].every((value) => Number.isInteger(value) && value >= 16 && value <= 8192)) return failed('Choose whole-number output dimensions from 16 to 8192 pixels.');
  if (targetWidth * targetHeight > maximum * 2 ** 20) return failed(`The final image must be at most ${maximum} Mi pixels.`);
  const maxWidth = limits.max_width || 2048, maxHeight = limits.max_height || 2048, maxPixels = limits.max_pixels || 2097152;
  const factor = Math.min(1, maxWidth / targetWidth, maxHeight / targetHeight, Math.sqrt(maxPixels / (targetWidth * targetHeight)));
  let width = Math.max(256, Math.floor(targetWidth * factor / 16) * 16), height = Math.max(256, Math.floor(targetHeight * factor / 16) * 16);
  const ceilWidth = Math.max(256, Math.ceil(targetWidth / 16) * 16), ceilHeight = Math.max(256, Math.ceil(targetHeight / 16) * 16);
  if (ceilWidth <= maxWidth && ceilHeight <= maxHeight && ceilWidth * ceilHeight <= maxPixels) { width = ceilWidth; height = ceilHeight; }
  if (width > maxWidth || height > maxHeight || width * height > maxPixels) return failed('This aspect ratio exceeds the workflow’s working-size limits. Choose a less extreme shape.');
  const largest = Math.max(targetWidth / width, targetHeight / height), maxScale = limits.max_upscale ?? (profile.upscaling ? 4 : 1);
  if (largest > Math.min(4, maxScale)) return failed('The requested size exceeds this workflow’s AI upscale limit. Choose a smaller final size.');
  if (!profile.upscaling && (largest > 1 || source.width * source.height < width * height)) {
    return failed('This size needs a configured AI upscaler. Add one under Models → Images, or choose a compatible workflow.');
  }
  if (source.temporary && !temporary) return failed('This source is temporary; enable Temporary to keep the run unlogged.');
  return { width, height, targetWidth, targetHeight, error: '' };
}

/** The sweep a job asks for: the JSON lists when given, else the simple one-setting sweep when enabled. */
export function sweepSettings(json: string, enabled: boolean, axis: string, list: string, n: number): Record<string, unknown> {
  if (json.trim()) return JSON.parse(json) as Record<string, unknown>;
  if (!enabled) return {};
  const parts = list.split(',').map((value) => value.trim());
  if (!parts.length || parts.length > 32 || parts.some((value) => !value)) throw new Error('Enter 1–32 comma-separated sweep values.');
  const values = parts.map(Number);
  if (values.some((value) => !Number.isFinite(value))) throw new Error('Sweep values must be finite numbers.');
  if (values.length * n > 128) throw new Error('A sweep can produce at most 128 images.');
  return { [axis]: values };
}

/**
 * The request a form sends, as the old form's FormData did: numbers as numbers; a field the model does not
 * use (a disabled control) left out; LoRA strengths that are set; for a detail resize, its plan and prompt.
 */
export function requestFor({ model, values, loras, profile, preview, references, tool, plan, resize }: {
  model: string; values: Values; loras: Record<string, string>; profile: Workflow; preview: boolean; references: string[]; tool: Tool;
  plan: Plan; resize: { strength: string; prompt: string };
}): Settings {
  const spec = imageSpec(profile.family), resizing = tool === 'resize';
  const asked: Settings = { model };
  for (const name of FIELDS) {
    if (name === 'guidance' && !spec.guidance) continue;
    if (name === 'cfg_scale' && (!spec.negative || cfgLocked(profile))) continue;
    if (name === 'upscale' && resizing) continue;
    if (name === 'strength' && !(spec.strength && references.length)) continue;
    asked[name] = name === 'sampler' || name === 'scheduler' ? values[name] : Number(values[name]);
  }
  if (!resizing) asked.prompt = values.prompt;
  if (!resizing && spec.negative && values.negative_prompt) asked.negative_prompt = values.negative_prompt;
  asked.live_previews = preview;
  const strengths = Object.fromEntries(Object.entries(loras).filter(([, value]) => value !== '').map(([name, value]) => [name, Number(value)]));
  if (Object.keys(strengths).length) asked.loras = strengths;
  if (resizing) {
    Object.assign(asked, {
      width: plan.width, height: plan.height, n: 1, upscale: 1, strength: Number(resize.strength),
      detail_resize: { width: plan.targetWidth, height: plan.targetHeight }, prompt: resize.prompt.trim() || DETAIL_PROMPT,
    });
  }
  return asked;
}

/** Download a value as a JSON file. */
export function downloadJSON(value: unknown, name: string) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url; link.download = name; document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** A file's contents as base64, for `POST /mirrorwall-api/assets`. */
export const base64 = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
  reader.onerror = () => reject(new Error('The file could not be read.'));
  reader.readAsDataURL(file);
});
