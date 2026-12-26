/**
 * Dry fit's planning rules, as static/fit.js had them: each selected model's memory on each pool
 * from its measured curve, the combined verdict, automatic context fitting, and the browser-local
 * draft. Planning only: nothing here loads a model or changes a setting.
 */

/** A measured point: the context and its MiB, one number per card for a GPU curve. */
export type Point = [number, number | number[]];

/** One way to place a model: its cards (none for System RAM) and, for an automatic model, its own curve. */
export type Placement = {
  cards: string[]; label: string; points?: Point[]; guessed?: boolean; exclusive?: boolean;
  whole?: boolean; note?: string; unknown?: boolean;
};

/** A model as `weightroom/fit.py` hands it over, with the choices the page changes. */
export type FitModel = {
  id: string; name: string; local_name: string; engine: string; kind: string; profile: unknown; fixed: boolean;
  min: number; max: number; context: number | null; selected: boolean; locked: boolean; placement: number;
  placements: Placement[]; points: Point[]; ram_points: Point[]; unknown: boolean; guessed: boolean; exclusive: boolean;
  observed_gpu_mib: number[]; ram_note: string; spill: boolean; enabled: boolean; profile_label: string;
  parallel: unknown; shared_context: boolean; override_limits?: boolean;
};

/** A memory pool: a card's VRAM or System RAM (`__cpu__`), with what is free for models (`budget`, null when unknown). */
export type Resource = {
  id: string; name: string; total: number | null; budget: number | null; other: number | null; reserve: number;
  configured_limit?: number | null; policy_reserved?: number; service_limit?: number | null; service_available?: number | null;
};

/** The planning data for one node. */
export type Workspace = {
  models: FitModel[]; resources: Resource[]; ram_offload: boolean; max_members: number;
  machine: string; api_path: string; available: boolean;
};

/** Each model type: its badge, its tone and its word in the selection summary. */
export const KINDS: Record<string, { label: string; count: string; optional?: boolean }> = {
  llm: { label: 'LLM', count: 'LLM' }, rerank: { label: 'Reranker', count: 'reranker', optional: true },
  classifier: { label: 'Classifier', count: 'classifier', optional: true }, audio: { label: 'Audio', count: 'audio' },
  image: { label: 'Image', count: 'image' }, video: { label: 'Video', count: 'video' },
};

export const CPU = '__cpu__';
const LARGEST = 2 ** 31 - 1;

/** MiB as GiB with one decimal. */
export const gib = (mib: number) => `${(mib / 1024).toFixed(1)} GiB`;
export const tokens = (value: number) => value.toLocaleString('en-US');

/** Typed context values that are not (yet) valid, by model id. */
export type Invalid = Record<string, string>;

export const selectedOf = (models: FitModel[]) => models.filter((model) => model.selected);
export const placementOf = (model: FitModel): Placement | undefined => model.placements[model.placement];
export const bounds = (model: FitModel): [number, number] => model.override_limits ? [1, LARGEST] : [model.min, model.max];
export const validContext = (model: FitModel, value: number) =>
  Number.isInteger(value) && value >= bounds(model)[0] && value <= bounds(model)[1];
/** An automatic model's placement brings its own curve; an unmeasured one reserves its cards whole, as admission does. */
export const unknownOf = (model: FitModel) => model.unknown || Boolean(placementOf(model)?.unknown);
const exclusiveOf = (model: FitModel) => model.exclusive || Boolean(placementOf(model)?.exclusive);
/** The slider's range: past the configured limits only with Override limits. */
export const sliderRange = (model: FitModel): [number, number] => model.override_limits
  ? [1, Math.min(LARGEST, Math.max(model.max * 2, model.context || 1))] : [model.min, model.max];
/** The theme's colours the models take in turn: each status colour, then each one blended with the next. */
const SOLID = ['info', 'success', 'warning', 'highlight', 'danger'].map((name) => `var(--color-${name})`);
const MODEL_COLOURS = [...SOLID, ...SOLID.map((colour, i) => `color-mix(in oklab, ${colour}, ${SOLID[(i + 1) % SOLID.length]})`)];
/** A colour for each model, the same in its row and its bar segments. */
export const colourOf = (models: FitModel[], model: FitModel) => MODEL_COLOURS[models.indexOf(model) % MODEL_COLOURS.length];

/** The value on a measured curve at `at`, straight between points and carried on past the last two. */
export function interpolate(points: Point[], at: number, index: number | null = null): number {
  if (!points.length) return 0;
  const value = (point: Point) => (index === null ? point[1] : (point[1] as number[])[index]) as number;
  if (points.length === 1) return value(points[0]) || 0;
  let end = points.findIndex((point) => point[0] >= at);
  end = end < 0 ? points.length - 1 : Math.max(1, end);
  const from = points[end - 1], to = points[end];
  return Math.max(0, value(from) + (value(to) - value(from)) * (at - from[0]) / (to[0] - from[0]));
}

/** What a model takes on each pool at its context, in MiB. */
export function allocation(model: FitModel, resources: Resource[]): Record<string, number> {
  const on: Record<string, number> = {};
  const place = placementOf(model), points = place?.points || model.points;
  (place?.cards || []).forEach((card, index) => {
    const resource = resources.find((one) => one.id === card);
    on[card] = place?.whole ? (resource?.budget ?? resource?.total ?? 0) : interpolate(points, model.context || 0, index);
  });
  if (model.ram_points.length) on[CPU] = interpolate(model.ram_points, model.context || 0);
  return on;
}

export const memoryText = (model: FitModel, resources: Resource[]) => unknownOf(model) ? 'Unknown / unqualified'
  : Object.entries(allocation(model, resources)).map(([id, amount]) =>
    `${gib(amount)} ${id === CPU ? 'RAM' : id}${id !== CPU && placementOf(model)?.whole ? ' (whole card)' : ''}`).join(' + ');

export const totalOf = (model: FitModel, resources: Resource[]) =>
  unknownOf(model) ? Infinity : Object.values(allocation(model, resources)).reduce((a, b) => a + b, 0);

export type Verdict = { state: 'fits' | 'over' | 'blocked' | 'unknown' | 'empty'; title: string; detail: string; used: Record<string, number> };

/** Whether the selection fits, and what it uses of each pool. */
export function judge(models: FitModel[], resources: Resource[], available: boolean, invalid: Invalid): Verdict {
  const chosen = selectedOf(models);
  const used = Object.fromEntries(resources.map((resource) => [resource.id, 0]));
  for (const model of chosen) for (const [id, amount] of Object.entries(allocation(model, resources))) used[id] = (used[id] ?? 0) + amount;
  const needed = (resource: Resource) => resource.id === CPU || chosen.some((model) => placementOf(model)?.cards.includes(resource.id));
  const over = resources.filter((resource) => resource.budget !== null && used[resource.id] > resource.budget + .001);
  const exclusive = resources.filter((resource) => resource.id !== CPU
    && chosen.filter((model) => placementOf(model)?.cards.includes(resource.id)).length > 1
    && chosen.some((model) => exclusiveOf(model) && placementOf(model)?.cards.includes(resource.id)));
  const verdict = (state: Verdict['state'], title: string, detail: string): Verdict => ({ state, title, detail, used });
  if (!available) return verdict('unknown', 'Node unavailable', 'Capacity is unknown. Your browser draft is retained until this node reconnects.');
  if (!chosen.length) return verdict('empty', 'Choose a combination', 'Select models from the catalogue to plan them together.');
  if (Object.keys(invalid).length) return verdict('blocked', 'Review context values', 'Use positive whole-number contexts. Enable Override limits for values outside a model’s configured range.');
  if (exclusive.length) return verdict('blocked', 'Exclusive placement conflict', `A selected model requires ${exclusive.map((resource) => resource.name).join(', ')} to itself.`);
  if (chosen.some(unknownOf) || resources.some((resource) => needed(resource) && resource.budget === null)) {
    return verdict('unknown', 'Combined fit is unknown', 'A selected profile or memory pool is unmeasured. Known reservations are shown without assuming missing values are zero.');
  }
  if (over.length) return verdict('over', 'Over the memory budget', over.map((resource) => `${resource.name}: ${gib(used[resource.id] - (resource.budget ?? 0))} over`).join(' · '));
  return verdict('fits', 'Known reservations fit the estimate', 'No model is loaded. A fresh server review checks actual resources, holds and protected work.');
}

/** Whether Fit unlocked contexts can run: something to move, and every needed pool measured. */
export function canAutoFit(models: FitModel[], resources: Resource[], available: boolean, invalid: Invalid): boolean {
  const chosen = selectedOf(models);
  const needed = (resource: Resource) => resource.id === CPU || chosen.some((model) => placementOf(model)?.cards.includes(resource.id));
  return available && !Object.keys(invalid).length && chosen.some((model) => !model.fixed && !model.locked)
    && !chosen.some(unknownOf) && !resources.some((resource) => needed(resource) && resource.budget === null);
}

/**
 * The largest unlocked contexts that fit within each model's configured limits: an even share
 * first, then each model as far as it goes. Returns the new models and what to say, or the
 * models unchanged when even the minimum contexts do not fit.
 */
export function autoFit(models: FitModel[], resources: Resource[], available: boolean): { models: FitModel[]; said: string } {
  const next = models.map((model) => ({ ...model }));
  const moving = next.filter((model) => model.selected && !model.fixed && !model.locked);
  const fits = () => judge(next, resources, available, {}).state === 'fits';
  moving.forEach((model) => { model.context = model.min; });
  if (!fits()) {
    return { models, said: 'Minimum contexts, locked models or fixed reservations cannot fit. Change placement or remove a model; contexts were not lowered below their minimum.' };
  }
  let low = 0, high = 1;
  for (let step = 0; step < 24; step++) {
    const share = (low + high) / 2;
    moving.forEach((model) => { model.context = Math.floor(model.min + share * (model.max - model.min)); });
    if (fits()) low = share; else high = share;
  }
  moving.forEach((model) => { model.context = Math.floor(model.min + low * (model.max - model.min)); });
  for (const model of moving) {
    let from = model.context ?? model.min, to = model.max;
    while (from < to) { model.context = Math.ceil((from + to) / 2); if (fits()) from = model.context; else to = model.context - 1; }
    model.context = from;
  }
  return { models: next, said: `Adjusted ${moving.length} unlocked LLM contexts. Locked values and fixed audio/image profiles stayed unchanged.` };
}

/** "N selected · 1 LLM · …": every type, rerankers and classifiers only once chosen (QA-052). */
export function selectionCount(models: FitModel[]): string {
  const chosen = selectedOf(models);
  const counts = Object.entries(KINDS).map(([kind, one]) => [one, chosen.filter((model) => model.kind === kind).length] as const)
    .filter(([one, count]) => count || !one.optional).map(([one, count]) => `${count} ${one.count}`);
  return [`${chosen.length} selected`, ...counts].join(' · ');
}

/** A typed context: valid values are taken, others are kept as typed and block saving. */
export function typeContext(models: FitModel[], invalid: Invalid, id: string, typed: string): { models: FitModel[]; invalid: Invalid } {
  const model = models.find((one) => one.id === id);
  if (!model) return { models, invalid };
  const value = Number(typed);
  if (!typed || !validContext(model, value)) return { models, invalid: { ...invalid, [id]: typed } };
  const { [id]: _, ...rest } = invalid;
  return { models: models.map((one) => one.id === id ? { ...one, context: value } : one), invalid: rest };
}

/** Override limits on or off: the typed value is taken if it is now valid, or kept to be corrected. */
export function overrideLimits(models: FitModel[], invalid: Invalid, id: string, on: boolean): { models: FitModel[]; invalid: Invalid } {
  const model = models.find((one) => one.id === id);
  if (!model) return { models, invalid };
  const changed = { ...model, override_limits: on };
  const raw = invalid[id] ?? String(model.context), value = Number(raw);
  const { [id]: _, ...rest } = invalid;
  if (raw && validContext(changed, value)) return { models: models.map((one) => one.id === id ? { ...changed, context: value } : one), invalid: rest };
  return { models: models.map((one) => one.id === id ? changed : one), invalid: { ...rest, [id]: raw } };
}

/** What a saved set's member says. */
export type Member = { model_id?: string; name?: string; label?: string; context?: number; profile?: unknown; cards: string[]; engine?: string };

/** The selection as a saved set's members. */
export const membersOf = (models: FitModel[]) => selectedOf(models).map((model) => ({
  model: model.local_name, cards: placementOf(model)?.cards ?? [],
  ...(model.fixed ? { profile: model.profile } : { context: model.context }),
}));

/** Select a saved set at its exact settings; members that changed or are gone are named. */
export function selectSaved(models: FitModel[], members: Member[]): { models: FitModel[]; warnings: string[] } {
  const warnings: string[] = [];
  const next = models.map((model) => {
    const entry = members.find((one) => one.model_id === model.id);
    if (!entry) return { ...model, selected: false };
    const override = !model.fixed && Number.isInteger(entry.context) && (entry.context as number) >= 1 && (entry.context as number) <= LARGEST
      && ((entry.context as number) < model.min || (entry.context as number) > model.max);
    const changed = { ...model, override_limits: override };
    const index = model.placements.findIndex((place) => JSON.stringify(place.cards) === JSON.stringify(entry.cards));
    if (index < 0 || (model.fixed ? JSON.stringify(entry.profile) !== JSON.stringify(model.profile) : !validContext(changed, entry.context as number))) {
      warnings.push(`${model.name}: placement, context bounds or fixed profile changed`);
      return { ...changed, selected: false };
    }
    return { ...changed, selected: true, placement: index, context: model.fixed ? model.context : entry.context as number };
  });
  members.forEach((entry) => { if (!models.some((model) => model.id === entry.model_id)) warnings.push(`${entry.label}: unavailable on this node`); });
  return { models: next, warnings };
}

/** The browser-local draft of one account's selection on one node, as fit.js kept it. */
export const draftKey = (identity: string, machine: string) => `weightroom-fit-v1:${identity || 'anonymous'}:${machine}`;

export function keepDraft(key: string, models: FitModel[], invalid: Invalid): void {
  const kept = selectedOf(models).map((model) => ({
    id: model.id, placement: placementOf(model)?.cards ?? [], context: model.context, locked: model.locked, override_limits: Boolean(model.override_limits),
  }));
  try { sessionStorage.setItem(key, JSON.stringify({ models: kept, invalid: Object.entries(invalid) })); } catch { /* Planning works without storage. */ }
}

/** The kept draft over the node's models; models whose placement or limits changed are dropped and named. */
export function restoreDraft(key: string, models: FitModel[]): { models: FitModel[]; invalid: Invalid; said: string } | null {
  let kept: { models?: unknown; invalid?: unknown } | null;
  try { kept = JSON.parse(sessionStorage.getItem(key) || 'null'); } catch { return null; }
  if (!kept || !Array.isArray(kept.models)) return null;
  const entries = kept.models as { id?: string; placement?: string[]; context?: number; locked?: boolean; override_limits?: boolean }[];
  const pending = (Array.isArray(kept.invalid) ? kept.invalid : []).filter((entry): entry is [string, string] =>
    Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'string');
  const warnings: string[] = [];
  const next = models.map((model) => {
    const one = entries.find((entry) => entry?.id === model.id);
    if (!one || !model.enabled) return { ...model, selected: false };
    const changed = { ...model, override_limits: one.override_limits === true };
    const index = model.placements.findIndex((place) => JSON.stringify(place.cards) === JSON.stringify(one.placement));
    const typedLater = pending.some((entry) => entry[0] === model.id);
    const context = Number(one.context);
    if (index < 0 || (!model.fixed && !validContext(changed, context)
        && !(typedLater && Number.isInteger(context) && context >= 1 && context < 2 ** 31))) {
      warnings.push(model.name);
      return { ...changed, selected: false };
    }
    return { ...changed, selected: true, placement: index, locked: Boolean(one.locked), context: model.fixed ? model.context : context };
  });
  const invalid = Object.fromEntries(pending.filter((entry) => next.some((model) => model.id === entry[0] && model.selected)));
  return { models: next, invalid, said: warnings.length ? `Review changed placement or context limits for: ${warnings.join(', ')}.` : '' };
}

/** The API example for a saved set: preview, then request with the returned token. */
export function apiExample(machine: string, path: string, name: string): string {
  const body = (action: string) => JSON.stringify({ action, name, ...(action === 'request' ? { token: 'TOKEN_FROM_PREVIEW' } : {}) });
  const command = (action: string) => `curl --fail-with-body "$OWG_URL${path}" -H "Authorization: Bearer $OWG_KEY" -H 'Content-Type: application/json' --data-binary @- <<'OWG_JSON'\n${body(action)}\nOWG_JSON`;
  return `# ${machine}: preview first and review all changes/warnings.\n${command('preview')}\n\n# Substitute the returned token after review.\n${command('request')}`;
}
