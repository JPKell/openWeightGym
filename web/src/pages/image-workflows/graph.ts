/**
 * Image workflow graphs: typed links, cycle checks, automatic binding, validation, stage order and
 * API examples. Pure functions over a graph document and the catalogue from mirrorwall/graph.py
 * (`GET /mirrorwall-api/graphs`, `catalogue`), whose server copy of `validate` judges saves and runs.
 * Functions that edit take the graph they change; the editor passes a copy (`clone`).
 */

/** One typed port of a component. */
export interface Port { name: string; label: string; type: string; required?: boolean; multiple?: boolean }
/** One setting of a component. */
export interface Field {
  name: string; label: string; kind: string; default?: unknown; min?: number; max?: number; step?: number;
  choices?: string[]; help?: string; advanced?: boolean; needs?: string; family?: string; overridable?: boolean; upscalers?: boolean;
}
/** A component as the catalogue describes it. */
export interface Component {
  label: string; group?: string; help?: string; phase?: number; stage?: boolean; inputs?: Port[]; outputs?: Port[]; fields?: Field[];
  exposed?: string[]; overridable?: string[];
}
/** What a model family can do in a workflow. */
export interface Family { label: string; init?: boolean; references: number; negative?: boolean; alignment: number; caches?: string[] }
/** The catalogue (`GET /mirrorwall-api/graphs`). */
export interface Catalogue {
  components: Record<string, Component>; families: Record<string, Family>; defaults: Record<string, Record<string, unknown>>;
  limits: { nodes: number; links: number; stages: number }; runnable_phase?: number; samplers: string[]; schedulers: string[];
  hires_upscalers?: string[]; sampler_aliases?: Record<string, string>; order?: string[];
}
/** A step of a graph. */
export interface Node {
  id: string; type: string; title: string; values: Record<string, unknown>; exposed?: string[]; overridable?: Record<string, unknown[]>;
  at: [number, number]; lane?: [number | null, number];
}
export interface Link { from: [string, string]; to: [string, string]; auto?: boolean }
/** A workflow document (schema 1). */
export interface Graph { schema: number; name: string; summary?: string; family?: string; media?: string; nodes: Node[]; links: Link[]; [key: string]: unknown }
/** An image model a step may use. */
export interface Model { id: string; family?: string; exclusive?: boolean; control?: boolean; [key: string]: unknown }
export interface Upscaler { id: string; [key: string]: unknown }
export interface Problem { node: string | null; level: 'error' | 'warning'; text: string }
export interface Stage { id: string; node: Node; model: Model | null; load: boolean }

export const clone = <T,>(value: T): T => structuredClone(value);
export const spec = (catalogue: Catalogue, type: string): Component => catalogue.components[type] ?? { label: type, inputs: [], outputs: [], fields: [] };
export const inputs = (catalogue: Catalogue, node: Node | undefined) => (node ? spec(catalogue, node.type).inputs ?? [] : []);
export const outputs = (catalogue: Catalogue, node: Node | undefined) => (node ? spec(catalogue, node.type).outputs ?? [] : []);
export const find = (graph: Graph, id: string) => graph.nodes.find((node) => node.id === id);
const same = (a: [string, string], b: [string, string]) => a[0] === b[0] && a[1] === b[1];
export const linksInto = (graph: Graph, id: string, port: string) => graph.links.filter((link) => link.to[0] === id && link.to[1] === port);
export const linksFrom = (graph: Graph, id: string, port?: string) => graph.links.filter((link) => link.from[0] === id && (!port || link.from[1] === port));
const portOf = (list: Port[], name: string) => list.find((port) => port.name === name);

/** True when `start` can already reach `goal`, so a link goal→start would close a loop. */
export function reaches(graph: Graph, start: string, goal: string): boolean {
  const seen = new Set<string>(), queue = [start];
  while (queue.length) {
    const id = queue.shift()!;
    if (id === goal) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    graph.links.filter((link) => link.from[0] === id).forEach((link) => queue.push(link.to[0]));
  }
  return false;
}

/** Every input a node's output could feed, with its state: linked, replaceable or refused and why. */
export function destinations(graph: Graph, catalogue: Catalogue, id: string, port: string) {
  const source = find(graph, id), type = portOf(outputs(catalogue, source), port)?.type;
  const rows: { node: Node; input: Port; linked: boolean; disabled: string; replaces: string }[] = [];
  for (const node of graph.nodes) {
    if (node.id === id) continue;
    for (const input of inputs(catalogue, node)) {
      if (input.type !== type) continue;
      const current = linksInto(graph, node.id, input.name);
      const linked = current.some((link) => same(link.from, [id, port]));
      const cycle = !linked && reaches(graph, node.id, id);
      const other = !input.multiple && !linked && current[0] ? find(graph, current[0].from[0]) : null;
      rows.push({ node, input, linked, disabled: cycle ? 'Would create a loop' : '', replaces: other ? other.title : '' });
    }
  }
  return rows;
}

/** Every output that could feed one input, excluding loops. */
export function sources(graph: Graph, catalogue: Catalogue, id: string, port: string) {
  const target = find(graph, id), type = portOf(inputs(catalogue, target), port)?.type;
  const rows: { node: Node; output: Port }[] = [];
  for (const node of graph.nodes) {
    if (node.id === id) continue;
    for (const output of outputs(catalogue, node)) if (output.type === type && !reaches(graph, id, node.id)) rows.push({ node, output });
  }
  return rows;
}

/** Link an output to an input; a single-source input drops its previous source. */
export function connect(graph: Graph, catalogue: Catalogue, from: [string, string], to: [string, string], auto = false): Graph {
  const input = portOf(inputs(catalogue, find(graph, to[0])), to[1]);
  const output = portOf(outputs(catalogue, find(graph, from[0])), from[1]);
  if (!input || !output || input.type !== output.type) throw new Error('Those ports carry different kinds of data.');
  if (from[0] === to[0] || reaches(graph, to[0], from[0])) throw new Error('That link would create a loop.');
  if (graph.links.some((link) => same(link.from, from) && same(link.to, to))) return graph;
  if (!input.multiple) graph.links = graph.links.filter((link) => !same(link.to, to));
  graph.links.push({ from: [...from], to: [...to], ...(auto ? { auto: true } : {}) });
  return graph;
}

export function disconnect(graph: Graph, from: [string, string], to: [string, string]): Graph {
  graph.links = graph.links.filter((link) => !(same(link.from, from) && same(link.to, to)));
  return graph;
}

function uniqueId(graph: Graph, type: string) {
  let index = 1;
  while (graph.nodes.some((node) => node.id === type + index)) index++;
  return type + index;
}

/** The model a step uses, through its Model input. */
export function modelOf(graph: Graph, id: string, models: Model[]): Model | null {
  const link = linksInto(graph, id, 'model')[0], source = link && find(graph, link.from[0]);
  return source ? models.find((model) => model.id === source.values.model) ?? null : null;
}

/** Bind a new node's empty inputs: required ones, seed and size from the only or earliest source,
    then one input from the `preferred` node, skipping inputs the step's model family cannot use. */
function autoBind(graph: Graph, catalogue: Catalogue, node: Node, preferred: string | null, models: Model[]) {
  for (const input of inputs(catalogue, node)) {
    if (!(input.required || ['seed', 'size', 'model'].includes(input.type)) || linksInto(graph, node.id, input.name).length) continue;
    const choices = sources(graph, catalogue, node.id, input.name);
    const pick = choices.find((one) => one.node.id === preferred) ?? (choices.length === 1 ? choices[0] : null)
      ?? choices.find((one) => !spec(catalogue, one.node.type).inputs?.length);
    if (pick) connect(graph, catalogue, [pick.node.id, pick.output.name], [node.id, input.name], true);
  }
  if (!preferred || linksFrom(graph, preferred).some((link) => link.to[0] === node.id)) return;
  const model = modelOf(graph, node.id, models), family = model ? catalogue.families[model.family ?? ''] : undefined;
  for (const input of inputs(catalogue, node)) {
    if (linksInto(graph, node.id, input.name).length) continue;
    if (family && ((input.name === 'init' && !family.init) || (input.name === 'references' && !family.references))) continue;
    const pick = sources(graph, catalogue, node.id, input.name).find((one) => one.node.id === preferred);
    if (pick) { connect(graph, catalogue, [pick.node.id, pick.output.name], [node.id, input.name], true); return; }
  }
}

/** Add a component with its default values and automatic links. */
export function add(graph: Graph, catalogue: Catalogue, type: string,
  { near = null, at = null, values = {}, models = [] }: { near?: string | null; at?: [number, number] | null; values?: Record<string, unknown>; models?: Model[] } = {}): Node {
  const definition = spec(catalogue, type), id = uniqueId(graph, type);
  const anchor = near ? find(graph, near) : undefined;
  const node: Node = {
    id, type, title: definition.label + (graph.nodes.some((one) => one.type === type) ? ' ' + id.replace(type, '') : ''),
    values: Object.fromEntries((definition.fields ?? []).map((field) => [field.name, field.default])),
    exposed: [...(definition.exposed ?? [])], overridable: {},
    at: at ?? (anchor ? [anchor.at[0] + 340, anchor.at[1] + 40] : [40 + 40 * (graph.nodes.length % 8), 40 + 30 * (graph.nodes.length % 8)]),
  };
  Object.assign(node.values, values);
  graph.nodes.push(node);
  autoBind(graph, catalogue, node, near, models);
  return node;
}

/** Insert a component after `id`: it takes `id`'s output and passes it on to `id`'s former destinations. */
export function insertAfter(graph: Graph, catalogue: Catalogue, id: string, type: string, models: Model[] = []): Node {
  const before = find(graph, id), node = add(graph, catalogue, type, { near: id, models });
  for (const output of outputs(catalogue, before)) {
    const into = inputs(catalogue, node).find((input) => input.type === output.type);
    const out = outputs(catalogue, node).find((one) => one.type === output.type);
    if (!into || !out) continue;
    const moved = linksFrom(graph, id, output.name).filter((link) => link.to[0] !== node.id);
    graph.links = graph.links.filter((link) => !moved.includes(link));
    connect(graph, catalogue, [id, output.name], [node.id, into.name]);
    moved.forEach((link) => graph.links.push({ from: [node.id, out.name], to: link.to }));
    for (const later of graph.nodes) {
      if (later.at[0] >= node.at[0] && later.id !== node.id && moved.some((link) => link.to[0] === later.id)) later.at = [later.at[0] + 340, later.at[1]];
    }
  }
  return node;
}

export function remove(graph: Graph, id: string): Graph {
  graph.nodes = graph.nodes.filter((node) => node.id !== id);
  graph.links = graph.links.filter((link) => link.from[0] !== id && link.to[0] !== id);
  return graph;
}

/** Give a step a new label, carrying every link into and out of it along (QA-099). */
export function rename(graph: Graph, id: string, next: string): Graph {
  const node = find(graph, id);
  if (!node || !next || next === id || find(graph, next)) return graph;
  node.id = next;
  graph.links.forEach((link) => { if (link.from[0] === id) link.from[0] = next; if (link.to[0] === id) link.to[0] = next; });
  return graph;
}

/** Topological order; nodes in a loop (which links refuse) are appended last. */
export function order(graph: Graph): string[] {
  const incoming = new Map(graph.nodes.map((node) => [node.id, 0]));
  graph.links.forEach((link) => incoming.set(link.to[0], (incoming.get(link.to[0]) ?? 0) + 1));
  const ready = graph.nodes.filter((node) => !incoming.get(node.id)).map((node) => node.id), result: string[] = [];
  while (ready.length) {
    const id = ready.shift()!; result.push(id);
    linksFrom(graph, id).forEach((link) => { incoming.set(link.to[0], (incoming.get(link.to[0]) ?? 0) - 1); if (!incoming.get(link.to[0])) ready.push(link.to[0]); });
  }
  return [...result, ...graph.nodes.map((node) => node.id).filter((id) => !result.includes(id))];
}

/** Lane and row of each node: a node stays in the lane its author chose (`lane[0]`), but never
    before or beside a source; rows follow the author's order (`lane[1]`), then run order. */
export function lanes(graph: Graph): Record<string, [number, number]> {
  const column: Record<string, number> = {}, ids = order(graph);
  for (const id of ids) {
    const earliest = Math.max(0, ...graph.links.filter((link) => link.to[0] === id).map((link) => (column[link.from[0]] ?? 0) + 1));
    const chosen = find(graph, id)?.lane?.[0];
    column[id] = Math.max(earliest, Number.isFinite(chosen) ? chosen! : 0);
  }
  const rank = Object.fromEntries(ids.map((id, index) => [id, index])), result: Record<string, [number, number]> = {}, byColumn: Record<number, string[]> = {};
  ids.forEach((id) => (byColumn[column[id]] ||= []).push(id));
  for (const [lane, members] of Object.entries(byColumn)) {
    const key = (id: string) => { const row = find(graph, id)?.lane?.[1]; return Number.isFinite(row) ? row! : rank[id]; };
    members.sort((a, b) => key(a) - key(b) || rank[a] - rank[b]).forEach((id, index) => { result[id] = [Number(lane), index]; });
  }
  return result;
}

/** The earliest lane a node may occupy: one after its deepest source. */
export function earliestLane(graph: Graph, id: string, placed = lanes(graph)) {
  return Math.max(0, ...graph.links.filter((link) => link.to[0] === id).map((link) => placed[link.from[0]][0] + 1));
}

/** Move a node to a lane and row; rows in that lane are renumbered so the order is explicit.
    Returns the lane actually used, which is never before the node's sources. */
export function moveToLane(graph: Graph, id: string, lane: number, row: number): number {
  const placed = lanes(graph), target = Math.max(earliestLane(graph, id, placed), Math.max(0, Math.round(lane)));
  const members = Object.keys(placed).filter((one) => one !== id && placed[one][0] === target).sort((a, b) => placed[a][1] - placed[b][1]);
  members.splice(Math.max(0, Math.min(members.length, Math.round(row))), 0, id);
  members.forEach((one, index) => { const node = find(graph, one)!; node.lane = [one === id ? target : node.lane?.[0] ?? null, index]; });
  return target;
}

export function clearLanes(graph: Graph): Graph { graph.nodes.forEach((node) => { delete node.lane; }); return graph; }

/** Run order of executable steps, keeping steps on one model together where dependencies allow. */
export function stages(graph: Graph, catalogue: Catalogue, models: Model[]): Stage[] {
  const executable = new Set(graph.nodes.filter((node) => spec(catalogue, node.type).stage).map((node) => node.id));
  const needs = (id: string) => {  // executable steps this one waits for, through any chain of plain nodes
    const found = new Set<string>(), queue = graph.links.filter((link) => link.to[0] === id).map((link) => link.from[0]);
    while (queue.length) {
      const one = queue.shift()!;
      if (found.has(one)) continue;
      found.add(one); queue.push(...graph.links.filter((link) => link.to[0] === one).map((link) => link.from[0]));
    }
    return [...found].filter((one) => executable.has(one));
  };
  const waiting = new Map([...executable].map((id) => [id, needs(id)])), done: string[] = [], result: Stage[] = [];
  const ranked = order(graph);
  let current: string | null = null;
  while (waiting.size) {
    const ready = [...waiting.keys()].filter((id) => waiting.get(id)!.every((one) => done.includes(one)));
    if (!ready.length) break;
    ready.sort((a, b) => ranked.indexOf(a) - ranked.indexOf(b));
    const next = ready.find((id) => (modelOf(graph, id, models)?.id ?? null) === current) ?? ready[0];
    const model = modelOf(graph, next, models);
    result.push({ id: next, node: find(graph, next)!, model, load: Boolean(model && model.id !== current) });
    if (model) current = model.id;
    done.push(next); waiting.delete(next);
  }
  return result;
}

const empty = (value: unknown) => value === null || value === undefined;

/** Problems that block a run (error) or deserve attention (warning), per node. */
export function validate(graph: Graph, catalogue: Catalogue, models: Model[], upscalers: Upscaler[] | null = null): Problem[] {
  const latent = catalogue.hires_upscalers ?? [];
  const problems: Problem[] = [], push = (node: Node | null, level: Problem['level'], text: string) => problems.push({ node: node?.id ?? null, level, text });
  if (graph.nodes.length > catalogue.limits.nodes) push(null, 'error', `Use at most ${catalogue.limits.nodes} components.`);
  if (graph.links.length > catalogue.limits.links) push(null, 'error', `Use at most ${catalogue.limits.links} links.`);
  if (!graph.nodes.some((node) => ['output', 'compare'].includes(node.type))) push(null, 'error', 'Add an Output so the run saves something.');
  if (graph.links.some((link) => !find(graph, link.from[0]) || !find(graph, link.to[0]))) push(null, 'error', 'A link names a component that does not exist. Reconnect it with Use from.');
  const labels = new Set<string>();
  for (const node of graph.nodes) {
    const definition = spec(catalogue, node.type), values = node.values ?? {};
    if (labels.has(node.id)) push(node, 'error', 'Two components share the label ' + node.id + '.');
    labels.add(node.id);
    // As the server judges it: a planned component is saved, but a run of it would only fail (QA-088).
    if ((definition.phase ?? 0) > (catalogue.runnable_phase ?? 4)) push(node, 'error', `${definition.label} is planned for Phase ${definition.phase}; it cannot run yet.`);
    for (const input of definition.inputs ?? []) {
      if (input.required && !linksInto(graph, node.id, input.name).length) push(node, 'error', `${input.label} needs a source.`);
    }
    // A number out of its field's range is refused on save, as the server's _value refuses it (QA-082).
    for (const field of definition.fields ?? []) {
      const value = values[field.name];
      if (field.kind !== 'number' || (empty(value) && field.default === null)) continue;
      if (typeof value !== 'number' || !Number.isFinite(value) || value < (field.min ?? -Infinity) || value > (field.max ?? Infinity)) {
        push(node, 'error', `${field.label} must be a number from ${field.min} to ${field.max}.`);
      }
    }
    if (node.type === 'model' && !models.some((model) => model.id === values.model)) push(node, 'error', 'Choose an installed image model.');
    if (node.type === 'upscale' && !values.upscaler) push(node, 'error', 'Choose an upscaler.');
    const wanted = node.type === 'upscale' ? values.upscaler : node.type === 'sampler' && values.hires ? values.hires_upscaler : '';
    if (upscalers && wanted && !latent.includes(String(wanted)) && !upscalers.some((one) => one.id === wanted)) push(node, 'error', 'That upscaler is not installed on any node.');
    if (node.type === 'sampler' && values.hires && !latent.includes(String(values.hires_upscaler))) push(node, 'error', 'A hires pass with an upscaler file cannot run yet; choose a latent method or add an Upscale step.');
    if (node.type === 'tiled_detail') {
      const model = modelOf(graph, node.id, models), family = model ? catalogue.families[model.family ?? ''] : undefined;
      if (family && !family.init) push(node, 'error', `${family.label} has no image-to-image pass here; tiled detail needs an SDXL model.`);
      else if (family && Number(values.tile) % family.alignment) push(node, 'error', `${family.label} needs a tile size in multiples of ${family.alignment}.`);
      if (Number(values.overlap) * 2 >= Number(values.tile)) push(node, 'error', 'The overlap must be less than half the tile size.');
    }
    if (node.type === 'sampler') {
      const model = modelOf(graph, node.id, models), family = model ? catalogue.families[model.family ?? ''] : undefined;
      if (!model || !family) continue;
      if (linksInto(graph, node.id, 'control').length && !model.control) push(node, 'error', 'This model has no ControlNet. Add one to an exclusive SDXL model entry under Models → Images, or remove the control image.');
      const references = linksInto(graph, node.id, 'references').length;
      if (references > family.references) push(node, 'error', family.references ? `${family.label} uses at most ${family.references} reference images.` : `${family.label} does not use reference images here.`);
      if (linksInto(graph, node.id, 'init').length && !family.init) push(node, 'error', `${family.label} has no start-image pass here; use reference images or an SDXL model.`);
      if (linksInto(graph, node.id, 'negative').length && (!family.negative || Number(values.cfg_scale) <= 1)) push(node, 'warning', 'The negative prompt has no effect at CFG 1 or with this family.');
      if (values.hires && linksInto(graph, node.id, 'init').length) push(node, 'warning', 'The hires pass applies to text-to-image passes only.');
      // As the server judges them (mirrorwall/graph.py): a family's caches, and advanced settings on a shared model (QA-093, QA-097).
      if (model.family === 'sdxl' && !empty(values.img_cfg) && values.img_cfg !== 1 && !linksInto(graph, node.id, 'init').length) push(node, 'error', 'On SDXL, Image CFG scale applies to a pass with a start image; leave it empty or 1 here.');
      const cache = String(values.cache_mode || 'off');
      if (cache !== 'off' && family.caches && !family.caches.includes(cache)) push(node, 'error', `The ${cache} cache does not apply to ${family.label}; choose ${['off', ...family.caches].join(' or ')}.`);
      const advanced = ['eta', 'flow_shift', 'img_cfg', 'shifted_timestep', 'clip_skip'].some((key) => !empty(values[key]))
        || Boolean(values.vae_tiling) || cache !== 'off' || Boolean(values.hires);
      if (model.exclusive === false && advanced) push(node, 'error', 'Advanced settings need an exclusive model entry; this one shares residency with a measured profile. Clear them, or choose an exclusive entry under Models → Images.');
      const size = linksInto(graph, node.id, 'size')[0], sized = size && find(graph, size.from[0]);
      if (sized && (Number(sized.values.width) % family.alignment || Number(sized.values.height) % family.alignment)) push(node, 'error', `${family.label} needs width and height in multiples of ${family.alignment}.`);
    }
  }
  if (stages(graph, catalogue, models).length > catalogue.limits.stages) push(null, 'error', `Use at most ${catalogue.limits.stages} steps.`);
  return problems;
}

/** A simple per-model workflow (preset), as `GET /mirrorwall-api/state` lists it. */
export interface Preset { id?: string; name?: string; model?: string; settings?: Record<string, unknown> }

/** A one-sampler graph from a simple per-model workflow (preset): its model, size, sampler settings and
    negative prompt. LoRA strengths stay with the model's configuration and are noted on the canvas. */
export function fromPreset(preset: Preset, catalogue: Catalogue, models: Model[]): Graph {
  const settings = preset.settings ?? {}, model = models.find((one) => one.id === preset.model) ?? null;
  const family = model?.family, defaults: Record<string, unknown> = { ...(catalogue.defaults[family ?? ''] ?? {}) };
  delete defaults.basis;
  const sampler = catalogue.sampler_aliases?.[String(settings.sampler)] ?? settings.sampler;
  const [width, height] = String(settings.size ?? '').split('x').map(Number);
  const graph: Graph = { schema: 1, name: (preset.name || 'Workflow') + ' (advanced)', summary: 'Converted from the simple workflow “' + (preset.name || '') + '”.',
    family: family || '', media: 'image', nodes: [], links: [] };
  const node = (type: string, values: Record<string, unknown> = {}, title: string | null = null) => {
    const one = add(graph, catalogue, type, { values, models });
    if (title) one.title = title;
    return one;
  };
  const known = (name: string, value: unknown) => !empty(value) && value !== '' && Boolean(catalogue.components.sampler?.fields?.find((field) => field.name === name));
  // A fixed seed stays fixed; -1 or none is the simple workflow's random seed (QA-092).
  const seed = Number(settings.seed);
  node('prompt'); node('model', { model: preset.model || '' });
  node('seed', Number.isInteger(seed) && seed >= 0 ? { mode: 'fixed', value: seed } : { mode: 'random' });
  node('size', { width: width || settings.width || 1024, height: height || settings.height || 1024 });
  if (settings.negative_prompt) node('negative', { text: settings.negative_prompt });
  const values: Record<string, unknown> = { ...defaults };
  for (const name of ['steps', 'scheduler', 'cfg_scale', 'guidance', 'strength']) if (known(name, settings[name])) values[name] = settings[name];
  if (sampler && catalogue.samplers.includes(String(sampler))) values.sampler = sampler;
  const base = node('sampler', values, 'Base');
  if (settings.negative_prompt) connect(graph, catalogue, ['negative1', 'text'], [base.id, 'negative']);
  // The simple workflow's enlargement used the model's configured AI upscaler, which an Upscale step names itself.
  const factor = Number(settings.upscale);
  const upscale = factor > 1 ? add(graph, catalogue, 'upscale', { near: base.id, values: { factor }, models }) : null;
  const output = node('output', { label: 'Final' });
  if (upscale) {
    for (const link of linksInto(graph, output.id, 'image')) disconnect(graph, link.from, link.to);
    connect(graph, catalogue, [upscale.id, 'image'], [output.id, 'image']);
    node('note', { text: `The simple workflow enlarged its images ${factor}× with the model's configured upscaler. Choose that upscaler in the Upscale step.` });
  }
  const count = Number(settings.n);
  if (count > 1) node('note', { text: `The simple workflow made ${count} images at a time. A workflow makes as many as its caller asks for: set n in the API call.` });
  const loras = settings.loras as Record<string, unknown> | undefined;
  if (loras && Object.keys(loras).length) {
    node('note', { text: 'The simple workflow set LoRA strengths (' + Object.entries(loras).map(([name, scale]) => name + ' ' + String(scale)).join(', ')
      + '). Advanced workflows do not set LoRA strengths yet, so the model\'s configured strengths apply.' });
  }
  graph.links.forEach((link) => { delete link.auto; });
  return graph;
}

export const slug = (name?: string) => (name || 'workflow').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'workflow';

/** The API request a caller would send for this workflow's exposed inputs and overridable fields. */
export function request(graph: Graph, { name = graph.name, version = null }: { name?: string; version?: number | null } = {}) {
  const body: Record<string, unknown> = { model: 'workflow:' + slug(name) + (version ? '@' + version : '') }, extra: Record<string, unknown> = {};
  for (const node of graph.nodes) {
    for (const field of node.exposed ?? []) {
      const value = node.values[field];
      if (node.type === 'prompt' && field === 'text' && !body.prompt) body.prompt = value || 'Describe the image';
      else if (node.type === 'negative' && field === 'text' && !body.negative_prompt) body.negative_prompt = value || '';
      else if (node.type === 'seed' && field === 'value' && body.seed === undefined) body.seed = Number(value);
      else if (node.type === 'load_image' && field === 'asset') extra[node.id] = '<image file or asset id>';
      else extra[node.id + '.' + field] = value;
    }
    for (const [field, range] of Object.entries(node.overridable ?? {})) extra[node.id + '.' + field] = node.values[field] ?? range[0];
  }
  const size = graph.nodes.find((node) => node.type === 'size' && (node.exposed ?? []).length);
  if (size) body.size = `${String(size.values.width)}x${String(size.values.height)}`;
  body.n = 1;
  if (Object.keys(extra).length) body.workflow_inputs = extra;
  return body;
}

/** The request as JSON, curl and Python, for `base` (the site's address). */
export function examples(graph: Graph, options: { name?: string; version?: number | null; base?: string } = {}) {
  const body = request(graph, options), base = options.base || 'https://your-site';
  const json = JSON.stringify(body, null, 2);
  return {
    body,
    curl: `curl ${base}/v1/images/generations \\\n  -H "Authorization: Bearer $API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '${json.replace(/'/g, "'\\''")}'`,
    python: `import requests\n\nanswer = requests.post(\n    "${base}/v1/images/generations",\n    headers={"Authorization": f"Bearer {API_KEY}"},\n    json=${json.replace(/\btrue\b/g, 'True').replace(/\bfalse\b/g, 'False').replace(/\bnull\b/g, 'None')},\n    timeout=None,\n)\nfor image in answer.json()["data"]:\n    print(image["output"], image["seed"])`,
  };
}

/** Column of each node for canvas arrangement: one more than its deepest source. */
export function depths(graph: Graph): Record<string, number> {
  const depth: Record<string, number> = {};
  for (const id of order(graph)) depth[id] = Math.max(0, ...graph.links.filter((link) => link.to[0] === id).map((link) => (depth[link.from[0]] ?? 0) + 1));
  return depth;
}
