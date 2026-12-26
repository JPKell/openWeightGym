/**
 * The Audio models page's rules, apart from drawing it: which stored files are audio model files, which
 * families and tasks a file can have, the form a model fills in, and the settings a save sends
 * (the same envelope `POST /soundroom-models` has always taken).
 */

export interface ComputeNode { name: string; state?: string; accepting_work?: boolean; lifecycle?: string }
export interface StudioStart { nodes: ComputeNode[]; audio: boolean; speech: boolean }
export interface Facts { what?: string; family?: string; kinds?: string[]; architecture?: string }
export interface StoredFile { path: string; place?: string; moving?: unknown; facts?: Facts }
/** A file in model storage with the node it is on: a choice for **Model file in storage**. */
export interface FileChoice extends StoredFile { machine: string }
export interface FileNode { name: string; answering?: boolean; files?: StoredFile[] }
export interface Limits { max_seconds?: number; max_takes?: number; max_text_chars?: number; max_audio_mib?: number; [more: string]: unknown }
export interface Profile {
  family: string; kind: string; path: string; package?: string; files?: string[]; host_ram_mib?: number;
  defaults?: Record<string, unknown>; session_options?: Record<string, unknown>; limits?: Limits; [more: string]: unknown;
}
/** One audio model on one node, as `GET /soundroom-models` lists it (a whisper.cpp model is shown as an audio profile). */
export interface AudioRow {
  name: string; engine: string; flags: { model: string; [flag: string]: unknown }; gpus?: number | string[] | string; alone?: boolean;
  loaded?: string | null; running?: number; enabled?: boolean; audiocpp: Profile; whispercpp?: Record<string, unknown>; [more: string]: unknown;
}
export interface RequestOption { name: string; type?: string; values?: unknown[]; min?: number; max?: number; description?: string }
export interface Family { family: string; name?: string; kinds: string[]; description?: string; note?: string; options?: { request?: RequestOption[] } }
export interface Engine { id: string; label?: string; available?: boolean; why?: string }
export interface Inventory {
  models?: AudioRow[]; cards?: string[]; engine_cards?: Record<string, string[]>; engines?: { engines?: Engine[] };
  catalogue?: { families?: Family[]; error?: string };
}
export interface Job { id: string; name: string; machine?: string; destination: string; state: string; done?: number; of?: number; why?: string; kind?: string }

export const ALL_KINDS: Record<string, string> = {
  music: 'Music', sound: 'Sound effects', speech: 'Speech', clone: 'Voice cloning', design: 'Voice design',
  transcription: 'Transcription', alignment: 'Alignment', diarization: 'Speaker detection',
};
/** The tasks Platform services offer: music and sound with audio, the others with speech. */
export function kindsOf(start: Pick<StudioStart, 'audio' | 'speech'>): Record<string, string> {
  return Object.fromEntries(Object.entries(ALL_KINDS).filter(([kind]) => (['music', 'sound'].includes(kind) ? start.audio : start.speech)));
}
export const TASKS: [string, string][] = [['all', 'All tasks'], ['music', 'Music'], ['voice', 'Voices'], ['sound', 'Sound effects'], ['understand', 'Understanding']];
export const kindGroup = (kind: string) => (['speech', 'clone', 'design'].includes(kind) ? 'voice' : ['transcription', 'alignment', 'diarization'].includes(kind) ? 'understand' : kind);
export const terminal = (job: Pick<Job, 'state'>) => ['complete', 'failed'].includes(job.state);

/** A whisper.cpp model as an audio profile, so one editor shows both engines. */
export function audioView(row: AudioRow): AudioRow {
  if (row.engine !== 'whispercpp') return row;
  const options = (row.whispercpp ?? {}) as { host_ram_mib?: number; max_audio_mib?: number; max_seconds?: number };
  return { ...row, audiocpp: { family: 'whispercpp', kind: 'transcription', path: row.flags.model, host_ram_mib: options.host_ram_mib || 8192,
    limits: { max_audio_mib: options.max_audio_mib || 32, max_seconds: options.max_seconds || 600 } } };
}

export const fileKey = (file: Pick<FileChoice, 'machine' | 'path'>) => `${file.machine}\n${file.path}`;
export const audioFamily = (file?: FileChoice | null) => (file?.facts?.what === 'audio' ? file.facts.family ?? '' : '');
const filename = (path: string) => path.split('/').filter(Boolean).at(-1) || path;
export const folderOf = (path: string) => path.slice(0, path.lastIndexOf('/'));

/** Everything the page knows at once: the nodes' files, each node's last inventory and which nodes did not answer. */
export interface World {
  computeNodes: ComputeNode[]; fileNodes: FileNode[]; inventories: Record<string, Inventory>; failures: string[]; kinds: Record<string, string>;
}
export const available = (world: World, node: string) => node in world.inventories && !world.failures.includes(node);
export const accepting = (world: World, node: string) => available(world, node) && world.computeNodes.find((one) => one.name === node)?.accepting_work !== false;
export const installedOn = (world: World, node: string, name?: string) => Boolean(name) && (world.inventories[node]?.models ?? []).some((model) => model.name === name);

/** The GPUs a node offers this engine (`audiocpp` unless whisper.cpp). */
export function cardsOf(known: Inventory | undefined, engine: string): string[] {
  return known?.engine_cards?.[engine] ?? known?.cards ?? [];
}

function looksAudio(world: World, file: StoredFile, source: string): boolean {
  return file.facts?.what === 'audio' || file.facts?.architecture === 'audiocpp' || file.place?.replace(/^storage_/, '') === 'audio'
    || file.path.split('/').includes('audio') || (world.inventories[source]?.models ?? []).some((model) => model.flags.model === file.path);
}

/** The tasks a file can do: what it says, else what its family declares, else what the models made from it do. */
export function fileKinds(world: World, file: FileChoice): string[] {
  if (file.facts?.kinds?.length) return file.facts.kinds;
  const profiles = (world.inventories[file.machine]?.models ?? []).filter((row) => row.flags.model === file.path);
  const family = audioFamily(file) || profiles[0]?.audiocpp.family;
  const declared = Object.values(world.inventories).flatMap((known) => known.catalogue?.families ?? []).find((one) => one.family === family)?.kinds ?? [];
  return declared.length ? declared : profiles.map((row) => row.audiocpp.kind);
}

/** The audio model files in storage, on every node; the selected model's own file always among them. */
export function fileChoices(world: World, selected: AudioRow | null, node: string): FileChoice[] {
  const found = world.fileNodes.flatMap((source) => (source.files ?? [])
    .filter((file) => looksAudio(world, file, source.name) && !file.moving && /\.(gguf|safetensors|pth|pt|bin|onnx)$/i.test(file.path))
    .map((file) => ({ ...file, machine: source.name })))
    .filter((file) => { const tasks = fileKinds(world, file); return !tasks.length || tasks.some((kind) => kind in world.kinds); });
  if (selected && !found.some((file) => file.machine === node && file.path === selected.flags.model)) {
    found.push({ path: selected.flags.model, machine: node, facts: { what: 'audio', family: selected.audiocpp.family, kinds: [selected.audiocpp.kind] } });
  }
  return found;
}

/** The families the node's runtime offers, with any a file or the selected model names. */
export function families(world: World, node: string, choices: FileChoice[], selected: AudioRow | null): Family[] {
  const list = [...(world.inventories[node]?.catalogue?.families ?? [])];
  for (const file of choices) {
    const family = audioFamily(file);
    if (family && !list.some((one) => one.family === family)) {
      list.push({ family, name: family, kinds: file.facts?.kinds ?? [], description: 'Contract embedded in this model file; the runtime must implement its architecture.' });
    }
  }
  if (selected && !list.some((one) => one.family === selected.audiocpp.family)) {
    list.push({ family: selected.audiocpp.family, name: selected.audiocpp.family, kinds: [selected.audiocpp.kind], description: 'Current model family; runtime catalogue unavailable.' });
  }
  return list;
}

/** What one model's editor holds: each field as typed, the hardware choice and, for a new model, where to install it. */
export interface Form {
  kind: string; file: string; name: string; family: string; root: string; companions: string[];
  mode: 'auto' | 'pin' | 'cpu'; pins: string[]; automatic: number; alone: boolean;
  ram: string; seconds: string; takes: string; text: string; audio: string;
  /** Each declared request option's typed value, and the defaults key it is kept under. */
  options: Record<string, string>; optionKeys: Record<string, string>;
  /** The other generation defaults as JSON (Advanced), and the session options. */
  defaults: string; session: string; targets: string[];
}

export function hardware(gpus: AudioRow['gpus']): Pick<Form, 'mode' | 'pins' | 'automatic'> {
  const pins = Array.isArray(gpus) ? gpus : [];
  return { mode: gpus === 0 ? 'cpu' : pins.length ? 'pin' : 'auto', pins, automatic: typeof gpus === 'number' && gpus > 0 ? gpus : 0 };
}
/** The `gpus` a save sends, or why it cannot be sent. */
export function gpusOf(form: Form): number | string[] {
  if (form.mode === 'cpu') return 0;
  if (form.mode === 'pin') {
    if (!form.pins.length) throw new Error('Choose at least one GPU.');
    return form.pins;
  }
  return form.automatic || 1;
}

/** The family's declared request options, each with the defaults key it reads: `FAMILY.NAME` when saved so. */
export function optionFields(family: Family | undefined, values: Record<string, unknown>): Pick<Form, 'options' | 'optionKeys' | 'defaults'> {
  const options: Record<string, string> = {}, optionKeys: Record<string, string> = {}, rest = { ...values };
  for (const option of family?.options?.request ?? []) {
    const key = Object.hasOwn(values, `${family!.family}.${option.name}`) ? `${family!.family}.${option.name}` : option.name;
    optionKeys[option.name] = key;
    options[option.name] = values[key] === undefined || values[key] === null ? '' : String(values[key]);
    delete rest[key];
  }
  return { options, optionKeys, defaults: JSON.stringify(rest, null, 2) };
}

/** The generation defaults a save sends: Advanced's JSON with each labelled field's value, typed as declared. */
export function readDefaults(form: Form, family: Family | undefined): Record<string, unknown> {
  const value = JSON.parse(form.defaults || '{}') as unknown;
  if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('Advanced settings must be a JSON object.');
  const read = value as Record<string, unknown>;
  for (const option of family?.options?.request ?? []) {
    const key = form.optionKeys[option.name] ?? option.name;
    if (Object.hasOwn(read, key)) throw new Error(`Use the labelled field for ${key}.`);
    const typed = form.options[option.name] ?? '';
    if (typed === '') continue;
    read[key] = isBoolean(option) ? typed === 'true' : isNumber(option) && !option.values?.length ? Number(typed) : typed;
  }
  return read;
}
export const isBoolean = (option: RequestOption) => ['bool', 'boolean'].includes(option.type ?? '');
export const isNumber = (option: RequestOption) => ['int', 'integer', 'float', 'number'].includes(option.type ?? '');

/** Everything the editor shows that follows from the form: the visible files, families, companions and the task. */
export interface Derived {
  choices: FileChoice[]; chosen: FileChoice | null; visible: FileChoice[]; families: Family[]; familyChoices: Family[]; family?: Family;
  companions: string[]; kinds: string[]; kind: string; exclusive: boolean;
}
export function derive(world: World, node: string, selected: AudioRow | null, form: Form): Derived {
  const choices = fileChoices(world, selected, node);
  const chosen = choices.find((file) => fileKey(file) === form.file) ?? null;
  const visible = choices.filter((file) => !form.kind || fileKinds(world, file).includes(form.kind));
  const all = families(world, node, choices, selected);
  const known = audioFamily(chosen), declared = chosen ? fileKinds(world, chosen) : [];
  // whisper.cpp loads only native ggml .bin weights; never offer it for a GGUF or other package file.
  const familyChoices = all.filter((one) => one.kinds.length && (one.family !== 'whispercpp' || /\.bin$/i.test(chosen?.path ?? ''))
    && (!known || one.family === known) && (!form.kind || one.kinds.includes(form.kind)) && (!declared.length || one.kinds.some((kind) => declared.includes(kind))));
  const family = all.find((one) => one.family === form.family);
  const kinds = (family?.kinds ?? []).filter((kind) => kind in world.kinds && (!declared.length || declared.includes(kind)));
  const kind = form.kind || (selected && kinds.includes(selected.audiocpp.kind) ? selected.audiocpp.kind : kinds[0]) || '';
  return { choices, chosen, visible, families: all, familyChoices, family, companions: companionChoices(world, selected, form, chosen), kinds, kind, exclusive: ['music', 'sound'].includes(kind) };
}

/** The files a package folder holds besides the model file, the saved companions and those chosen: the Companion files list. */
export function companionChoices(world: World, selected: AudioRow | null, form: Form, chosen: FileChoice | null): string[] {
  const root = form.root.replace(/\/$/, '');
  const source = world.fileNodes.find((one) => one.name === chosen?.machine);
  const nearby = (source?.files ?? []).filter((one) => !one.moving && one.path !== chosen?.path && one.path.startsWith(root + '/')).map((one) => one.path);
  const profile = selected?.audiocpp;
  const saved = profile ? (profile.files ?? []).map((path) => `${savedRoot(profile)}/${path}`) : [];
  return [...new Set([...nearby, ...saved, ...form.companions])].filter((path) => path.startsWith(root + '/') && path !== chosen?.path);
}
/** A profile's package folder: the folder of a single-file model, or its path. */
export const savedRoot = (profile: Profile) => (/\.(gguf|bin)$/i.test(profile.path) ? folderOf(profile.path) : profile.path);

/** A new model's family: the file's own, else the one chosen if it still fits, else none. */
export function fittingFamily(world: World, node: string, selected: AudioRow | null, form: Form): string {
  const { chosen, familyChoices } = derive(world, node, selected, form);
  return audioFamily(chosen) || (familyChoices.some((one) => one.family === form.family) ? form.family : '');
}

/** The form a model opens with: its saved settings, or an empty new model's. */
export function initialForm(world: World, node: string, selected: AudioRow | null, targets: string[]): Form {
  const engine = selected?.engine ?? 'audiocpp';
  const blank: Form = {
    kind: '', file: '', name: '', family: '', root: '', companions: [], ...hardware(cardsOf(world.inventories[node], engine).length ? 1 : 0), alone: false,
    ram: '8192', seconds: '600', takes: '8', text: '20000', audio: '32', options: {}, optionKeys: {}, defaults: '{}', session: '{}', targets,
  };
  if (!selected) return blank;
  const profile = selected.audiocpp, root = savedRoot(profile);
  const form: Form = {
    ...blank, ...hardware(selected.gpus ?? (cardsOf(world.inventories[node], engine).length ? 1 : 0)), kind: profile.kind,
    file: fileKey({ machine: node, path: selected.flags.model }), name: selected.name, family: profile.family, root,
    companions: (profile.files ?? []).map((path) => `${root}/${path}`), alone: selected.alone ?? true,
    seconds: String(profile.limits?.max_seconds ?? 600), takes: String(profile.limits?.max_takes ?? 8), text: String(profile.limits?.max_text_chars ?? 20000),
    audio: String(profile.limits?.max_audio_mib ?? 32), ram: String(profile.host_ram_mib ?? 8192), session: JSON.stringify(profile.session_options ?? {}, null, 2),
  };
  const family = families(world, node, fileChoices(world, selected, node), selected).find((one) => one.family === profile.family);
  return { ...form, ...optionFields(family, profile.defaults ?? {}) };
}

/** The settings a save sends for this form, or why it cannot be saved (`section` names the part to show). */
export class Refusal extends Error { constructor(message: string, readonly section = '') { super(message); } }
export function settingsFor(world: World, node: string, selected: AudioRow | null, form: Form): { settings: Record<string, unknown>; source: string } {
  const found = derive(world, node, selected, form);
  const file = found.chosen, family = form.family, kind = found.kind, root = form.root.trim().replace(/\/$/, '');
  if (!file || !family) throw new Refusal('Choose an audio model file and its compatible runtime family.');
  if (!found.kinds.includes(kind)) throw new Refusal('Choose an audio task supported by this model file and family.');
  if (!file.path.startsWith(root + '/')) throw new Refusal('The model file must be inside its package folder.');
  let session: Record<string, unknown>, defaults: Record<string, unknown>;
  try {
    const parsed = JSON.parse(form.session || '{}') as unknown;
    if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') throw new Error('session must be a JSON object.');
    session = parsed as Record<string, unknown>;
    defaults = readDefaults(form, found.family);
  } catch (error) {
    throw new Refusal(`Advanced JSON: ${(error as Error).message}`, 'advanced');
  }
  const gpus = gpusOf(form);
  const companions = found.companions.filter((path) => form.companions.includes(path));
  const numbers = { seconds: Number(form.seconds), takes: Number(form.takes), text: Number(form.text), audio: Number(form.audio), ram: Number(form.ram) };
  if (family === 'whispercpp') {
    if (Object.keys(session).length || Object.keys(defaults).length || companions.length) throw new Refusal('Whisper profiles use no session options, generation defaults or companion files.');
    return { source: file.machine, settings: { engine: 'whispercpp', flags: { model: file.path, 'ctx-size': 0 }, gpus, alone: form.alone,
      whispercpp: { ...selected?.whispercpp, host_ram_mib: numbers.ram, max_audio_mib: numbers.audio, max_seconds: numbers.seconds } } };
  }
  const kept = Object.fromEntries(['allow_split', 'adapters', 'min_context', 'order'].filter((name) => selected && Object.hasOwn(selected, name)).map((name) => [name, selected![name]]));
  return { source: file.machine, settings: { ...kept, engine: 'audiocpp', flags: { ...selected?.flags, model: file.path, 'ctx-size': 0 }, gpus,
    alone: found.exclusive || form.alone,
    audiocpp: { ...selected?.audiocpp, family, kind, package: selected?.audiocpp.package || '', path: file.path.endsWith('.gguf') ? file.path : root,
      files: companions.map((path) => path.slice(root.length + 1)), session_options: session, defaults,
      limits: { ...selected?.audiocpp.limits, max_seconds: numbers.seconds, max_takes: numbers.takes, max_text_chars: numbers.text, max_audio_mib: numbers.audio },
      host_ram_mib: numbers.ram } } };
}

/** A name for a new model from its file: the file name without its extension, in lower case. */
export const nameFrom = (path: string) => filename(path).replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9._-]/g, '-');
export const fileLabel = (file: FileChoice) => `${filename(file.path)} · ${file.machine}`;

/** What a copy is doing, for its node chip. */
export function copyState(world: World, row: AudioRow, node: string): string {
  return !available(world, node) ? 'offline' : row.running ? 'in-use' : row.loaded === 'ready' ? 'loaded' : row.loaded ? 'loading' : row.enabled === false ? 'disabled' : 'installed';
}
export const STATE_LABELS: Record<string, string> = { offline: 'Node unavailable', loaded: 'Loaded', 'in-use': 'In use', loading: 'Loading', disabled: 'Disabled', installed: 'Installed' };

/** Which nodes' GPUs a pin may name: the selected node's, or those every chosen destination has. */
export function targetCards(world: World, node: string, selected: AudioRow | null, form: Form): string[] {
  const engine = selected?.engine || (form.family === 'whispercpp' ? 'whispercpp' : 'audiocpp');
  if (selected) return cardsOf(world.inventories[node], engine);
  const [first, ...more] = form.targets;
  return cardsOf(world.inventories[first], engine).filter((card) => more.every((one) => cardsOf(world.inventories[one], engine).includes(card)));
}

/** Why the chosen hardware does not fit every destination, or ''. */
export function hardwareError(world: World, selected: AudioRow | null, form: Form): string {
  if (selected || !form.targets.length) return '';
  const engine = form.family === 'whispercpp' ? 'whispercpp' : 'audiocpp';
  const misfits = form.targets.filter((one) => (form.mode === 'auto' ? !cardsOf(world.inventories[one], engine).length
    : form.mode === 'pin' && form.pins.some((card) => !cardsOf(world.inventories[one], engine).includes(card))));
  return misfits.length ? `Choose CPU only or GPUs available on every selected node. Incompatible nodes: ${misfits.join(', ')}.` : '';
}
