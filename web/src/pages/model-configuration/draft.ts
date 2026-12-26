import { shown } from '../../format';

/**
 * The model Configuration page's draft: what is typed for each node holding a copy (one column of the node matrix
 * each) and the settings every copy shares. The page renders it as the fields of one form, named as
 * `engines/llama_cpp/form.py` and `engines/strata/config.py` read them (another node's are `n:NODE:` prefixed), so
 * what is sent is what the form holds.
 */

export interface Measurement { context: number; mib?: number[] | null; error?: string }
export interface Showing {
  engine?: string; flags: Record<string, unknown>; strata?: { tokenizer?: string }; gpus?: number | string | string[];
  alone?: boolean; allow_split?: boolean; adapters?: Record<string, { file: string; scale?: number }>;
  min_context?: number | null; host_ram_mib?: number | null; order?: number | null;
}
export interface Parallel { enabled: boolean; count: unknown; shared: boolean; context: unknown; exceeds_total?: boolean }
export interface Column {
  machine: string; selected: boolean; name: string; logical: string; model_id?: string; enabled: boolean; state: string;
  showing: Showing; cards: string[]; defaults: Record<string, unknown>; prefix: string; idp: string; on: string; link: string;
  parallel: Parallel; suggestions: { flag: string; value: unknown; why: string }[];
}
export interface Part { path: string; what: string; says: string; made_for: string; fits: boolean }
export interface Preset { name: string; builtin?: boolean; why?: string; scope?: string; configuration: { settings: { flags: Record<string, unknown> } } }
export interface Bench { id: string; name: string; score_unit: string; kpis: [string, string, string][] }
export interface BenchResult {
  id: string; score: number | null; metrics: Record<string, number | null>; ended: number | string | null; rerun?: string[];
  current_fingerprint?: boolean; context_size?: number | null;
}
export interface Scores { benchmarks: Bench[]; results: Record<string, BenchResult>; chosen: string; unscored: string }
export interface Location { machine: string; name: string; model_id?: string; enabled?: boolean; gpus?: unknown; flags: Record<string, unknown> }
export interface ModelEntry {
  name: string; engine?: string; size?: number | null; flags: Record<string, unknown>; fingerprint?: string; sha256?: string;
  measurements?: Measurement[]; min_context?: number; last_used?: number | string | null; loaded?: string | null; cards?: string[];
  unavailable?: boolean; stale?: boolean; running?: number; waiting?: number; context_loaded?: number; gpus?: unknown; alone?: boolean;
  capabilities?: { classifier?: string; limits?: { choices?: number } }; locations?: Location[];
  chat_template_caps?: { reasoning_effort_levels?: string[]; supports_reasoning_effort?: boolean };
  family?: { architecture: string; label: string; why: string; flags?: Record<string, unknown> };
}
interface Common {
  name: string; node: string; model: ModelEntry; build?: string | null; file_href: string; scores: Scores; may_manage: boolean; offline: string[];
}
export interface Told {
  facts: Record<string, unknown> & { trained_context?: number; parity?: { reason?: string } };
  metadata: Record<string, string>;
}
export interface EveryFlag { name: string; also?: string[]; takes?: string; says?: string; group?: string }
/** `GET /api/v1/models/NAME` for a text model (`model_view` in weightroom/app.py). */
export interface LlmView extends Common {
  kind: 'llm'; engine: { id: string; label: string }; columns: Column[]; targets: { name: string; state: string }[]; parts: Part[];
  told: Told | null; unread: string; every: { flags: EveryFlag[]; ours: string[]; why?: string };
  setup: { presets: Preset[]; undo: { receipt: string } | null; can_undo: boolean; why?: string; preset_group?: { name?: string; key?: string } };
  measure: { nodes: string[]; busy: boolean }; global_flags: string[]; unusable_flags: string[]; loaded: boolean;
}
/** The same for an image or audio model: its profile, read only here; its studio edits it. */
export interface MediaView extends Common {
  kind: 'multimedia'; profile: Record<string, unknown> & { family?: string; kind?: string; host_ram_mib?: number; split_mode?: string; components?: Record<string, unknown>; files?: string[] };
  global_options: Record<string, unknown>; targets: { name: string; state: string }[];
}
export type ModelView = LlmView | MediaView;

/** The generation defaults every copy shares, each with its own box (engines/llama_cpp/model_matrix.html). */
export const PRESET_FLAGS = ['temp', 'top-p', 'top-k', 'min-p', 'repeat-penalty', 'presence-penalty', 'frequency-penalty', 'repeat-last-n', 'seed', 'predict',
  'reasoning', 'reasoning-effort', 'reasoning-budget'];
export const LABELS: Record<string, string> = { temp: 'Temperature', 'top-p': 'Top-p', 'top-k': 'Top-k', 'min-p': 'Min-p', reasoning: 'Reasoning', 'reasoning-effort': 'Reasoning effort' };
/** Flags with fields of their own, never a loading-flag row. */
export const OWNED = ['model', 'ctx-size', 'mmproj', 'embedding', 'reranking', 'parallel', 'kv-unified', 'kv-unified-per-slot', 'no-kv-unified'];
export const INTEGER_FLAGS = ['top-k', 'repeat-last-n', 'seed', 'predict', 'reasoning-budget'];

export const labelOf = (flag: string) => LABELS[flag] ?? (flag.replace(/-/g, ' ').replace(/^./, (first) => first.toUpperCase()));
const text = (value: unknown) => (value === null || value === undefined ? '' : shown(value));

/** One flag row: a flag, its value, and whether an inherited default is ignored. `present` says it was saved. */
export interface FlagRow { flag: string; value: string; suppress: boolean; present: boolean }
export type Mode = 'auto' | 'pin' | 'cpu';
export interface NodeDraft {
  min_context: string; ctx: string; parallel_enabled: boolean; parallel_count: string; parallel_context: string; parallel_shared: boolean;
  mode: Mode; pins: string[]; allow_split: boolean; alone: boolean;
  /** A saved GPU count (`count:N`) or the node's default GPUs (`default`), kept until the placement is changed. */
  keep: string;
  host_ram_mib: string; file: string; tokenizer: string; gpu_card: string;
  /** One row for each loading flag any copy sets, in the same order on every node; then the rows added here. */
  flags: FlagRow[]; extra: FlagRow[]; suggested: string[];
}
export interface AdapterRow { name: string; file: string; scale: string; removed: boolean; added: boolean }
export interface SharedDraft {
  generation: (FlagRow & { added: boolean })[]; projector: string; projector_suppress: boolean; order: string;
  embedding: boolean; embedding_marker: string; reranking: boolean; reranking_marker: string; adapters: AdapterRow[];
}
export interface Draft { nodes: Record<string, NodeDraft>; shared: SharedDraft }

/** The loading flags some copy sets that have no field of their own: a matrix row each. */
export function loadingFlags(view: LlmView): string[] {
  const skip = new Set([...OWNED, ...PRESET_FLAGS, ...view.global_flags, ...view.unusable_flags]);
  const found: string[] = [];
  for (const column of view.columns) for (const flag of Object.keys(column.showing.flags)) if (!skip.has(flag) && !found.includes(flag)) found.push(flag);
  return found;
}

const blank = (): FlagRow => ({ flag: '', value: '', suppress: false, present: false });

function nodeDraft(column: Column, flags: string[]): NodeDraft {
  const { showing, parallel } = column;
  const gpus = showing.gpus;
  const pinned = Array.isArray(gpus) ? gpus : [];
  return {
    min_context: text(showing.min_context), ctx: text(showing.flags['ctx-size']),
    parallel_enabled: parallel.enabled, parallel_count: text(parallel.count), parallel_context: text(parallel.context), parallel_shared: Boolean(parallel.shared),
    mode: gpus === 0 ? 'cpu' : pinned.length ? 'pin' : 'auto', pins: pinned, allow_split: Boolean(showing.allow_split), alone: Boolean(showing.alone),
    keep: typeof gpus === 'number' && gpus > 0 ? `count:${gpus}` : gpus === undefined ? 'default' : '',
    host_ram_mib: text(showing.host_ram_mib), file: text(showing.flags.model), tokenizer: text(showing.strata?.tokenizer),
    gpu_card: pinned.length === 1 ? pinned[0] : '',
    flags: flags.map((flag) => {
      const present = flag in showing.flags;
      const value = showing.flags[flag];
      return { flag, value: text(value), present, suppress: present && value === null };
    }),
    extra: [blank()], suggested: [],
  };
}

const marker = (value: unknown) => (value === null ? 'none' : value === false ? 'false' : 'yes');

/** The draft as the page opens: what is kept, or a loaded preset. */
export function initialDraft(view: LlmView): Draft {
  const flags = loadingFlags(view);
  const lead = view.columns.find((column) => column.selected) ?? view.columns[0];
  const kept = lead.showing.flags;
  const globals = new Set(view.global_flags);
  const generation = [
    ...PRESET_FLAGS.map((flag) => ({ flag, value: text(kept[flag]), present: flag in kept, suppress: flag in kept && kept[flag] === null, added: false })),
    ...Object.entries(kept).filter(([flag]) => globals.has(flag) && !PRESET_FLAGS.includes(flag))
      .map(([flag, value]) => ({ flag, value: text(value), present: true, suppress: value === null, added: false })),
  ];
  return {
    nodes: Object.fromEntries(view.columns.map((column) => [column.machine, nodeDraft(column, flags)])),
    shared: {
      generation, projector: text(kept.mmproj), projector_suppress: 'mmproj' in kept && kept.mmproj === null, order: text(lead.showing.order),
      embedding: 'embedding' in kept && Boolean(kept.embedding), embedding_marker: marker(kept.embedding),
      reranking: 'reranking' in kept && Boolean(kept.reranking), reranking_marker: marker(kept.reranking),
      adapters: Object.entries(lead.showing.adapters ?? {}).map(([name, adapter]) => ({ name, file: adapter.file, scale: text(adapter.scale), removed: false, added: false })),
    },
  };
}

const counted = (value: string) => (value !== '' && Number.isFinite(Number(value)) ? Number(value).toLocaleString() : value || 'Not set');
const basename = (path: string) => path.split('/').pop() || 'Not set';

/** What one node's column comes to, for the summaries and the figures at the top (model-configuration.js `nodeSetup`). */
export function nodeSetup(node: NodeDraft, column: Column, engine: string) {
  const strata = engine === 'strata';
  const total = Number(node.ctx);
  const count = strata || !node.parallel_enabled ? 1 : Number(node.parallel_count);
  const cap = Number(node.parallel_context);
  const limit = Math.max(0, Math.min(total, cap > 0 && node.parallel_enabled ? cap : total,
    node.parallel_enabled && !node.parallel_shared && count > 0 ? Math.floor(total / count) : total));
  const pins = strata ? (node.gpu_card ? [node.gpu_card] : []) : node.mode === 'pin' ? node.pins : [];
  const cpu = !strata && node.mode === 'cpu';
  const fixed = node.keep.startsWith('count:') ? node.keep.slice(6) : '';
  const inherited = node.keep === 'default';
  const placement = strata ? (pins.length ? `GPU ${pins[0]}` : 'Any single GPU') : pins.length ? pins.join(' + ') : cpu ? 'CPU'
    : fixed ? `${fixed} GPU${fixed === '1' ? '' : 's'} · fixed count` : inherited ? `${column.cards.length} GPUs · node default` : 'Automatic GPU';
  return {
    node: column.machine, total, count, limit, placement,
    context: `${node.min_context ? `${counted(node.min_context)}–` : ''}${counted(String(total))} tokens${node.min_context ? '' : ' · fixed'}`,
    requests: count === -1 ? 'Server auto · concurrency determined at load' : `${counted(String(count))} at once · up to ${counted(String(limit))} tokens each`,
    sharing: cpu ? 'No GPU required' : node.alone ? 'Exclusive GPUs' : 'Shares GPUs',
    hostRam: Number(node.host_ram_mib) > 0 ? `${counted(node.host_ram_mib)} MiB reserved and capped` : 'Existing admission',
    split: cpu ? 'CPU only' : pins.length ? 'Pinned placement' : fixed || inherited ? 'Fixed device count' : node.allow_split ? 'May split across GPUs' : 'Single GPU preferred',
  };
}

/** "What this gives you" under a node's parallel settings (model-settings.js `updateParallel`). */
export function gives(node: NodeDraft): string {
  const count = node.parallel_enabled ? Number(node.parallel_count) : 1;
  const total = Math.max(1, Number(node.ctx));
  const cap = Number(node.parallel_context);
  const limit = node.parallel_enabled ? Math.min(total, cap > 0 ? cap : total, node.parallel_shared ? total : count > 0 ? Math.floor(total / count) : total) : total;
  return count === -1 ? 'Server auto · concurrency is determined when the model loads.'
    : `${count.toLocaleString()} request${count === 1 ? '' : 's'}, up to ${limit.toLocaleString()} tokens each`;
}

/** A flag as typed: its value, null when an inherited default is ignored; absent when the row says nothing. */
export function typedFlags(rows: FlagRow[]): Record<string, string | null> {
  const found: Record<string, string | null> = {};
  for (const row of rows) if (row.flag.trim() && row.value.trim()) found[row.flag.trim().replace(/^-+/, '')] = row.value.trim();
  for (const row of rows) if (row.suppress && row.flag.trim()) found[row.flag.trim().replace(/^-+/, '')] = null;
  return found;
}

/** A generation default in words: its own value, or what the nodes inherit. */
export function explainFlag(shared: SharedDraft, columns: Column[], flag: string): string {
  const own = typedFlags(shared.generation);
  if (flag in own) return own[flag] === null ? 'Inherited default ignored' : own[flag] as string;
  const inherited = columns.map((column) => column.defaults[flag]);
  if (inherited.every((item) => item === undefined)) return 'Runtime default';
  if (inherited.every((item) => JSON.stringify(item) === JSON.stringify(inherited[0]))) return `${inherited[0] == null ? 'Runtime default' : JSON.stringify(inherited[0])} · inherited`;
  return 'Varies by node · inherited';
}

export type GroupKey = 'context' | 'generation' | 'hardware' | 'model' | 'adapters' | 'advanced';

/** Each group's summary lines while its editor is closed (model-configuration.js `summarize`). */
export function summaries(draft: Draft, view: LlmView, visible: Column[]): Record<GroupKey, [string, string][]> {
  const engine = view.engine.id;
  const nodes = visible.map((column) => nodeSetup(draft.nodes[column.machine], column, engine));
  const perNode = (key: 'context' | 'requests' | 'placement' | 'sharing' | 'split' | 'hostRam') =>
    nodes.every((node) => node[key] === nodes[0][key]) ? nodes[0][key] : nodes.map((node) => `${node.node}: ${node[key]}`).join('; ');
  const globals = new Set(view.global_flags);
  const many = visible.length > 1;
  const adapters = draft.shared.adapters.filter((row) => !row.removed && row.name && row.file).map((row) => `${row.name} · strength ${row.scale || '1'}`);
  const found: Record<GroupKey, [string, string][]> = {
    context: [['Context', perNode('context')], ['Requests', perNode('requests')],
      ['Pool', visible.map((column) => { const node = draft.nodes[column.machine]; return `${column.machine}: ${node.parallel_shared && node.parallel_enabled ? 'shared' : 'fixed'}`; }).join(' · ')]],
    generation: [['Sampling', `Temperature ${explainFlag(draft.shared, visible, 'temp')} · top-p ${explainFlag(draft.shared, visible, 'top-p')}`],
      ['Reasoning', explainFlag(draft.shared, visible, 'reasoning')],
      ['Defaults', `${Object.keys(typedFlags(draft.shared.generation)).filter((flag) => globals.has(flag)).length} explicit flags · all copies`]],
    hardware: [['Placement', perNode('placement')], ['Sharing', perNode('sharing')], ['Splitting', engine === 'strata' ? 'Single GPU only' : perNode('split')],
      ...(engine === 'llama_cpp' ? [['Host RAM', perNode('hostRam')] as [string, string]] : [])],
    model: [['File', visible.map((column) => `${many ? `${column.machine}: ` : ''}${basename(draft.nodes[column.machine].file)}`).join('; ')],
      ['Engine', view.engine.label],
      engine === 'strata' ? ['Tokenizer', visible.map((column) => basename(draft.nodes[column.machine].tokenizer)).join(' · ')] : ['Projector', basename(draft.shared.projector)]],
    adapters: [['Adapters', adapters.length ? adapters.join('; ') : 'No adapters'], ['Scope', 'Shared across every copy']],
    advanced: [['Flags', visible.map((column) => {
      const node = draft.nodes[column.machine];
      return `${column.machine}: ${Object.keys(typedFlags([...node.flags, ...node.extra])).filter((flag) => !globals.has(flag)).length} explicit flags`;
    }).join(' · ')], ['Defaults', 'Inherited values and the installed runtime’s complete flag reference are inside.']],
  };
  if (engine === 'strata') found.context.pop();
  return found;
}

/** The figures at the top: context, requests at once and placement, or "Varies by node". */
export function figures(draft: Draft, view: LlmView, visible: Column[]) {
  const nodes = visible.map((column) => nodeSetup(draft.nodes[column.machine], column, view.engine.id));
  const same = (key: 'total' | 'count' | 'placement') => nodes.every((node) => node[key] === nodes[0][key]);
  const perNode = (key: 'context' | 'requests' | 'sharing') =>
    nodes.every((node) => node[key] === nodes[0][key]) ? nodes[0][key] : nodes.map((node) => `${node.node}: ${node[key]}`).join('; ');
  return {
    context: same('total') ? counted(String(nodes[0].total)) : 'Varies by node', contextNote: perNode('context'),
    requests: same('count') ? (nodes[0].count === -1 ? 'Server auto' : counted(String(nodes[0].count))) : 'Varies by node', requestsNote: perNode('requests'),
    placement: same('placement') ? nodes[0].placement : 'Varies by node', placementNote: perNode('sharing'),
  };
}

/** The part of the draft each group edits, to mark a group whose fields changed. */
export function groupPart(draft: Draft, key: GroupKey): unknown {
  const each = (pick: (node: NodeDraft) => unknown) => Object.fromEntries(Object.entries(draft.nodes).map(([machine, node]) => [machine, pick(node)]));
  const { shared } = draft;
  switch (key) {
    case 'context': return each((node) => [node.min_context, node.ctx, node.parallel_enabled, node.parallel_count, node.parallel_context, node.parallel_shared]);
    case 'generation': return shared.generation;
    case 'hardware': return each((node) => [node.mode, node.pins, node.allow_split, node.alone, node.keep, node.host_ram_mib, node.gpu_card]);
    case 'model': return [shared.projector, shared.projector_suppress, shared.order, shared.embedding, shared.reranking, each((node) => [node.file, node.tokenizer])];
    case 'adapters': return shared.adapters;
    default: return each((node) => [node.flags, node.extra, node.suggested]);
  }
}

/** The fields of the settings form, as the browser would send them: each name with its values in order. */
export function sent(form: HTMLFormElement): Record<string, string[]> {
  const fields: Record<string, string[]> = {};
  for (const [name, value] of new FormData(form)) (fields[name] ??= []).push(String(value));
  return fields;
}
