/** Image extraction's records and the pure rules the page applies to them (`/chat/extraction/api/…`). */

/** The page's own proxy to the control node's extraction API. */
export const API = '/chat/extraction/api/';

/** A permitted vision model with JSON Schema output, or a role routed to one (`GET models`). */
export interface VisionModel { id: string; hosted?: boolean; role?: boolean; provider?: string }
/** `GET models`; `max_mib` is the account's upload limit, added by the page's proxy. */
export interface Models { models: VisionModel[]; max_mib?: number }
/** An owner-private source image (`POST assets`). */
export interface Asset { id: string; name: string; width: number; height: number }
/** What a job was asked to do, as the server stored it. */
export interface Spec {
  asset_id?: string; task: Task; model: string; output_format: Format; detail?: string; instructions?: string;
  keep_breaks?: boolean; mark_unclear?: boolean; temporary?: boolean; schema?: unknown; retry_of?: string;
}
/** An extraction job and, once it has finished, its result (`GET jobs/ID`). */
export interface Job {
  id: string; asset_id: string; asset?: Asset | null; status: string; spec: Spec; task: Task; output_format: Format;
  data: Record<string, unknown> & { items?: ReceiptItem[]; columns?: string[]; rows?: unknown[][] };
  text: string; warnings: { code: string; path?: string }[]; error?: { message?: string } | null;
  provenance: { model?: string; node?: string; hosted?: boolean }; usage: { total_tokens?: number | null };
  revision: number; reviewed: boolean; created: number;
}
/** One line of a receipt. */
export interface ReceiptItem { description?: string; quantity?: unknown; amount?: unknown }
/** A saved set of settings (`GET presets`). */
export interface Preset { id: string; name: string; spec: Spec }

export type Task = 'describe' | 'text' | 'receipt' | 'table' | 'custom';
export type Format = 'plain' | 'layout' | 'markdown' | 'json' | 'csv';
/** One image's settings as typed: kept per image while the page is open. */
export interface Draft {
  task: Task; format: Format; model: string; detail: string; instructions: string; schema: string;
  keepBreaks: boolean; markUnclear: boolean; temporary: boolean;
}
/** One image on the page: its settings, latest job and any unsaved correction. */
export interface Item {
  asset: Asset; settings: Draft; selected: boolean; job: Job | null;
  correction: Record<string, unknown> | null; rawDraft: string | null; submitting?: boolean;
  pending?: { fingerprint: string; token: string } | null;
}

export const SCHEMA = '{"type":"object","properties":{"merchant":{"type":["string","null"]},"total":{"type":["string","null"]}},"required":["merchant","total"],"additionalProperties":false}';
export const TASKS: { value: Task; label: string }[] = [
  { value: 'describe', label: 'Describe image' }, { value: 'text', label: 'Extract text' }, { value: 'receipt', label: 'Extract receipt' },
  { value: 'table', label: 'Extract table' }, { value: 'custom', label: 'Custom fields' },
];
export const FORMATS: { value: Format; label: string; hint: string }[] = [
  { value: 'plain', label: 'Plain string', hint: 'A Unicode string in reading order.' },
  { value: 'layout', label: 'Layout text', hint: 'Approximate columns and spacing in monospace.' },
  { value: 'markdown', label: 'Formatted Markdown', hint: 'Semantic headings and Markdown tables.' },
  { value: 'json', label: 'JSON', hint: 'Schema-validated fields; unknown values stay null.' },
  { value: 'csv', label: 'CSV · tables and receipts', hint: 'Spreadsheet rows with safe quoting and formula protection.' },
];
export const MEDIA: Record<Format, string> = { json: 'application/json', csv: 'text/csv', markdown: 'text/markdown', plain: 'text/plain', layout: 'text/plain' };
const TABULAR: Task[] = ['receipt', 'table'];

/** Settings for a new image before anything is chosen. */
export const blank = (model = ''): Draft => ({
  task: 'text', format: 'plain', model, detail: 'concise', instructions: '', schema: SCHEMA, keepBreaks: true, markUnclear: true, temporary: true,
});
/** Whether CSV can be chosen for a task. */
export const csvAllowed = (task: Task) => TABULAR.includes(task);
/** A draft after a change: CSV falls back to JSON for a task that cannot have it. */
export const settled = (draft: Draft): Draft => (draft.format === 'csv' && !csvAllowed(draft.task) ? { ...draft, format: 'json' } : draft);
/** Whether a job has stopped. */
export const terminal = (job: Job | null | undefined) => Boolean(job && ['completed', 'needs_review', 'failed', 'cancelled'].includes(job.status));
/** Whether a job has a result to show. */
export const successful = (job: Job | null | undefined): job is Job => Boolean(job && ['completed', 'needs_review'].includes(job.status));
/** Whether an image is being submitted or has a job still running. */
export const busy = (item: Item | undefined) => Boolean(item?.submitting || (item?.job && !terminal(item.job)));
/** A value with its object keys sorted, for comparing settings. */
export const canonical = (value: unknown): unknown => (Array.isArray(value) ? value.map(canonical)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical((value as Record<string, unknown>)[key])])) : value);

/** The job request for an image's settings; throws when a custom schema is not JSON. */
export function specFor(assetId: string, value: Draft): Spec {
  const spec: Spec = {
    asset_id: assetId, task: value.task, model: value.model, output_format: value.format, detail: value.detail,
    instructions: value.instructions, keep_breaks: value.keepBreaks, mark_unclear: value.markUnclear, temporary: value.temporary,
  };
  if (value.task === 'custom') {
    try { spec.schema = JSON.parse(value.schema); } catch { throw new Error('Enter a valid JSON field schema.'); }
  }
  return spec;
}

/** The settings a stored job or preset was made with. */
export function draftFrom(spec: Spec, base: Draft): Draft {
  return {
    ...base, task: spec.task, format: spec.output_format, model: spec.model, detail: spec.detail ?? base.detail,
    instructions: spec.instructions ?? '', schema: JSON.stringify(spec.schema ?? JSON.parse(base.schema), null, 2),
    keepBreaks: spec.keep_breaks ?? base.keepBreaks, markUnclear: spec.mark_unclear ?? base.markUnclear, temporary: spec.temporary ?? base.temporary,
  };
}

/** Whether an image's settings differ from those its result was made with (an unreadable schema counts as changed). */
export function stale(item: Item): boolean {
  if (!successful(item.job)) return false;
  try {
    const draft = specFor(item.asset.id, item.settings) as unknown as Record<string, unknown>;
    const made = item.job.spec as unknown as Record<string, unknown>;
    return Object.keys(draft).some((key) => JSON.stringify(canonical(draft[key])) !== JSON.stringify(canonical(made[key])));
  } catch { return true; }
}

/** A correction typed as JSON, or a message saying why it cannot be one. */
export function parseCorrection(text: string): Record<string, unknown> | string {
  try {
    const data: unknown = JSON.parse(text);
    if (!data || typeof data !== 'object' || Array.isArray(data)) return 'Corrections must be a JSON object.';
    return data as Record<string, unknown>;
  } catch { return 'Enter a valid JSON object before saving.'; }
}

/** What the badge over the result says. */
export function resultState(item: Item | undefined): string {
  const job = item?.job;
  if (item?.correction) return 'Unsaved corrections';
  if (item && stale(item)) return 'Settings changed';
  if (job?.reviewed) return 'Reviewed';
  return (job?.status ?? 'No result yet').replaceAll('_', ' ');
}

/** The receipt check under its items. */
export function reconciliation(job: Job): string {
  if (job.warnings.some((warning) => /mismatch/.test(warning.code))) return 'Needs review · receipt amounts do not agree.';
  if (job.warnings.some((warning) => /unreadable/.test(warning.code))) return 'Unknown fields need review. No missing amount was inferred.';
  return 'Line items and available totals were checked independently.';
}

/** A fresh idempotency key for one submission. */
export const token = () => crypto.randomUUID?.() ?? [...crypto.getRandomValues(new Uint8Array(24))].map((value) => value.toString(16).padStart(2, '0')).join('');
