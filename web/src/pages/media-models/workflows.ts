import type { Profiles, Values } from './profiles';
import type { Copy } from './setup';

/**
 * Saved workflows and their drafts, as mirrorwall/static/workflows.js kept them. A workflow belongs to a
 * model's identity (`model_id`), so it follows a model across nodes and renames; `GET
 * /mirrorwall-api/workflows` (`?kind=video`) lists the catalogue's models and the workflows the account
 * may see, `POST …/presets` saves a new version and `GET …/presets/{id}` lists the versions.
 */

export interface Workflow { id: string; name: string; model: string; model_id?: string; version: number; published: boolean; settings: Values & { loras?: Record<string, number> } }
export interface WorkflowProfile {
  family?: string; defaults?: Values; limits?: Values; runtime_capabilities?: unknown; components?: Record<string, string>; reference_megapixels?: number;
  loras?: Record<string, { file?: string; scale?: number }>; upscaling?: boolean; exclusive?: boolean;
  qualification?: Qualification;
}
export interface Qualification { running?: boolean; failed?: string; pending?: boolean; stale?: boolean; carried?: boolean; last?: { ok?: boolean; at?: number; seconds?: number; frames?: string[] } }
export interface CatalogueModel { id: string; model_id?: string; image_workflow?: WorkflowProfile; video_workflow?: WorkflowProfile }
export interface Library { models: CatalogueModel[]; presets: Workflow[]; can_manage: boolean }
export interface Version { version: number; name: string; settings: Values }

/** A model the studio lists: one copy on a node (set-up accounts) or a catalogue model. */
export interface StudioModel { id: string; workflow_id: string; model_id?: string; node?: string; key: string; flags?: Copy['flags']; image_workflow: WorkflowProfile }

/** Draft settings hold what each field shows (text), read as numbers when saved or compared. */
export interface Draft { name: string; published: boolean; settings: Record<string, unknown> }

export const keysOf = (video: boolean) => (video ? ['width', 'height', 'seconds', 'fps', 'steps', 'seed', 'sampler', 'scheduler', 'guidance']
  : ['width', 'height', 'n', 'upscale', 'steps', 'seed', 'sampler', 'scheduler', 'guidance', 'cfg_scale', 'reference_megapixels', 'strength']);
const TEXT = ['sampler', 'scheduler'];

export function fromInventory(copies: Copy[]): StudioModel[] {
  return copies.map((one) => ({
    id: one.name, workflow_id: one.workflow_model || one.name, model_id: one.workflow_model_id || one.model_id, flags: one.flags, node: one.node,
    key: JSON.stringify([one.node, one.name]),
    image_workflow: {
      family: one.sdcpp.family, defaults: one.sdcpp.defaults, limits: one.sdcpp.limits, runtime_capabilities: one.sdcpp.runtime_capabilities,
      components: one.sdcpp.components, reference_megapixels: one.sdcpp.reference_megapixels, loras: one.sdcpp.loras, upscaling: Boolean(one.sdcpp.upscaler), exclusive: one.alone,
    },
  }));
}
export const fromCatalogue = (models: CatalogueModel[]): StudioModel[] => models.map((one) => ({ id: one.id, workflow_id: one.id, model_id: one.model_id, key: one.id, image_workflow: one.image_workflow ?? {} }));

/** The catalogue's entry for a model, by identity, else by name. */
export const catalogued = (library: Library, model: StudioModel) => library.models.find((row) => (model.model_id && row.model_id ? row.model_id === model.model_id : row.id === model.workflow_id));
export const identity = (model: StudioModel) => model.model_id || model.id;
export const belongs = (row: Workflow, model: StudioModel) => (row.model_id && model.model_id ? row.model_id === model.model_id : row.model === model.workflow_id);
export const countFor = (library: Library, model: StudioModel) => library.presets.filter((row) => (row.model_id && model.model_id ? row.model_id === model.model_id : row.model === model.id)).length;
export const draftKey = (model: StudioModel, workflow: string | null) => `${identity(model)}/${workflow || 'new'}`;

/** Which settings the model's family uses. */
export function shownFields(profiles: Profiles, profile: WorkflowProfile) {
  const rules = profiles.spec(profile.family);
  const references = profile.limits?.max_references !== 0;
  return {
    guidance: rules.guidance, cfg_scale: !profiles.video && rules.negative, strength: rules.strength && references,
    reference_megapixels: !profiles.video && references, upscale: Boolean(profile.upscaling), negative: rules.negative,
  } as Record<string, boolean>;
}
export function enabled(profiles: Profiles, profile: WorkflowProfile, key: string): boolean {
  return shownFields(profiles, profile)[key] ?? true;
}

/** A workflow's settings as the editor starts: the family's defaults, the model's, then the workflow's own. */
export function baseline(profiles: Profiles, profile: WorkflowProfile, row?: Workflow): Draft {
  const settings: Record<string, unknown> = {
    ...profiles.spec(profile.family).defaults, ...(!profiles.video ? { reference_megapixels: profile.reference_megapixels || 1, strength: 0.75 } : {}), negative_prompt: '',
    ...profile.defaults, ...row?.settings,
    loras: structuredClone(row?.settings.loras || Object.fromEntries(Object.entries(profile.loras || {}).map(([name, one]) => [name, one.scale ?? 0]))),
  };
  const rules = profiles.spec(profile.family);
  if (!rules.guidance) delete settings.guidance;
  if (!rules.negative) { delete settings.cfg_scale; delete settings.negative_prompt; }
  if (profiles.video) delete settings.cfg_scale;
  if (!rules.strength || profile.limits?.max_references === 0) delete settings.strength;
  if (profile.limits?.max_references === 0) delete settings.reference_megapixels;
  if (!profile.upscaling) delete settings.upscale;
  if (!Object.keys(profile.loras || {}).length) delete settings.loras;
  return { name: row?.name || '', published: Boolean(row?.published), settings };
}

/** The settings a draft saves: each shown field as a number (a choice as text), the negative prompt when the family takes one. */
export function settingsOf(profiles: Profiles, profile: WorkflowProfile, draft: Draft): Values {
  const settings: Record<string, unknown> = { ...draft.settings };
  for (const key of keysOf(profiles.video)) {
    const one = settings[key];
    delete settings[key];
    if (enabled(profiles, profile, key) && one !== undefined) settings[key] = TEXT.includes(key) ? String(one) : Number(one);
  }
  if (!enabled(profiles, profile, 'negative')) delete settings.negative_prompt;
  else settings.negative_prompt = String(settings.negative_prompt ?? '');
  const loras = Object.fromEntries(Object.keys(profile.loras || {}).map((name) => [name, Number((draft.settings.loras as Record<string, unknown> | undefined)?.[name] ?? profile.loras?.[name].scale ?? 0)]));
  if (Object.keys(loras).length) settings.loras = loras; else delete settings.loras;
  return settings as Values;
}

const sorted = (value: unknown): unknown => (value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted((value as Record<string, unknown>)[key])])) : value);
export const same = (a: unknown, b: unknown) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

/** Whether a draft differs from what it started from. */
export function changed(profiles: Profiles, profile: WorkflowProfile, draft: Draft | undefined, row?: Workflow): boolean {
  if (!draft) return false;
  const start = baseline(profiles, profile, row);
  const differs = !same(settingsOf(profiles, profile, draft), settingsOf(profiles, profile, start));
  if (!row) return Boolean(draft.name) || differs;
  return draft.name !== row.name || draft.published !== row.published || differs;
}

/** The size, steps and count (or length) a workflow sets. */
export function summary(profiles: Profiles, profile: WorkflowProfile, row: Workflow): string {
  const settings = { ...profiles.spec(profile.family).defaults, ...profile.defaults, ...row.settings };
  return `${settings.width} × ${settings.height} · ${settings.steps} steps · ` + (profiles.video ? `${settings.seconds} s · ${settings.fps} fps` : `${settings.n} image${settings.n === 1 ? '' : 's'}`);
}

const MONOGRAMS: Record<string, string> = { 'moss-image': 'M', krea2: 'K', 'ming-image': 'Mi', sdxl: 'SD' };
export const monogram = (family = '') => MONOGRAMS[family] ?? (family.startsWith('qwen') ? 'Q' : 'F');

/** What the last automatic qualification said, for a video model. */
export function qualified(q?: Qualification): { text: string; failed: boolean; frames: string[] } {
  if (!q) return { text: '', failed: false, frames: [] };
  const last = q.last;
  const when = last?.at ? new Date(last.at * 1000).toLocaleString() : '';
  const text = q.running ? 'Re-qualifying on this node now, after a runtime change.'
    : q.failed ? `${q.failed} Fix the cause, then run a qualification again.`
      : q.pending ? 'The runtime changed. The previous build’s evidence is used until this node re-qualifies the model while idle.'
        : q.stale ? 'The runtime changed. The previous build’s evidence is used; automatic re-qualification is off on this node.'
          : last?.ok ? `Qualified automatically ${when} in ${last.seconds} s.` : q.carried ? 'Evidence carried over unchanged from the earlier runtime identity.' : '';
  return { text, failed: Boolean(q.failed), frames: last?.ok && !q.stale ? last.frames ?? [] : [] };
}
