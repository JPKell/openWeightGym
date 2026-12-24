/**
 * The fingerprint archive's view rules (once weightroom/fingerprint_views.py): which records a search
 * finds, when a search opens one record, which record the preview shows, and the return link a record
 * keeps. Everything is worked out in the browser from the whole archive, which the page loads once.
 */

/** One recorded file: what it was, where it was, and what it said about itself. */
export interface RecordedFile { path: string; size: number | null; sha256: string; says?: Record<string, unknown> | null }

/** One fingerprint on one node (`GET /api/v1/fingerprints`); `first` is an ISO instant in UTC. */
export interface Fingerprint {
  fingerprint: string;
  node?: string;
  model?: string | null;
  first: string | null;
  files: Record<string, RecordedFile>;
  settings: Record<string, unknown> & { flags?: Record<string, unknown> };
}

/** What a return link keeps of the archive's view: its filters and the rows, page and sort chosen (QA-028). */
export const VIEW = ['start', 'model', 'context', 'view', 'rows', 'page', 'sort'] as const;

/** The archive's address with `values`, leaving out empty ones. */
export function archiveUrl(values: Record<string, string>): string {
  const query = new URLSearchParams(Object.entries(values).filter(([, value]) => value)).toString();
  return `/fingerprints${query ? `?${query}` : ''}`;
}

/** A record's return link, kept within this archive and without nested return links; it always opens the archive. */
export function directoryUrl(value: string | null): string {
  let parsed: URL;
  try {
    parsed = new URL(value ?? '/fingerprints', 'http://archive.invalid');
  } catch {
    return '/fingerprints?view=directory';
  }
  if (parsed.origin !== 'http://archive.invalid' || parsed.pathname !== '/fingerprints' || /^[a-z]+:|^\/\//i.test(value ?? '')) {
    return '/fingerprints?view=directory';
  }
  const kept: Record<string, string> = {};
  for (const key of VIEW) {
    const item = parsed.searchParams.get(key);
    if (item) kept[key] = item;
  }
  kept.view = 'directory';
  return archiveUrl(kept);
}

/** The recorded context size, as text ('' when there is none). */
export const contextOf = (record: Fingerprint) => String(record.settings?.flags?.['ctx-size'] ?? '');

/** The records a search, model and context find: a fingerprint's start, or part of the model's name or of a file's path. */
export function matching(records: Fingerprint[], params: URLSearchParams): Fingerprint[] {
  const query = (params.get('start') ?? '').trim().toLowerCase();
  const model = params.get('model') ?? '';
  const context = params.get('context') ?? '';
  return records.filter((one) =>
    (!query || one.fingerprint.toLowerCase().startsWith(query) || (one.model ?? '').toLowerCase().includes(query)
      || Object.values(one.files ?? {}).some((file) => (file.path ?? '').toLowerCase().includes(query)))
    && (!model || one.model === model) && (!context || contextOf(one) === context));
}

/**
 * The one record a search opens: exactly one match (on the named node, when a link names one), a
 * search, and not the archive's own view. Each node keeps a fingerprint once, so the same snapshot
 * on several nodes is several records, and a link names the node to open one of them (QA-027).
 */
export function opened(found: Fingerprint[], params: URLSearchParams): Fingerprint | null {
  const node = params.get('node') ?? '';
  const exact = found.filter((record) => !node || (record.node ?? '') === node);
  return exact.length === 1 && (params.get('start') ?? '').trim() && params.get('view') !== 'directory' ? exact[0] : null;
}

/** The record the preview shows: the chosen one (`peek`, on `peek_node`), or the first match. */
export function previewed(records: Fingerprint[], found: Fingerprint[], params: URLSearchParams): Fingerprint | null {
  const peek = params.get('peek') ?? '';
  const node = params.get('peek_node') ?? '';
  if (!peek) return found[0] ?? null;
  return records.find((record) => record.fingerprint === peek && (!node || (record.node ?? '') === node)) ?? null;
}

/** A record's own address, keeping the way back to the archive view it was opened from. */
export function recordUrl(record: Fingerprint, back: string): string {
  return archiveUrl({ start: record.fingerprint, node: record.node ?? '', return: back });
}

/** The archive view as a return link: its filters, rows, page and sort, as the archive. */
export function currentDirectory(params: URLSearchParams): string {
  const kept: Record<string, string> = {};
  for (const key of VIEW) kept[key] = params.get(key) ?? '';
  kept.view = 'directory';
  return archiveUrl(kept);
}

/** The archive's columns, numbered from 1 as `sort` names them (`-N` sorts that column down). */
const KEYS: ((record: Fingerprint) => string | number)[] = [
  (record) => record.fingerprint,
  (record) => (record.model ?? '').toLowerCase(),
  (record) => record.first ?? '',
  (record) => (record.files?.model?.path ?? '').split('/').pop()!.toLowerCase(),
  (record) => Number(contextOf(record)) || 0,
];

/** The sorted column (1–5) and whether it runs down; `null` keeps the archive's own order. */
export function sortOf(value: string | null): { column: number; down: boolean } | null {
  const first = (value ?? '').split(',')[0];
  const column = Math.abs(Number(first));
  return Number.isInteger(column) && column >= 1 && column <= KEYS.length ? { column, down: first.startsWith('-') } : null;
}

export function sorted(records: Fingerprint[], value: string | null): Fingerprint[] {
  const sort = sortOf(value);
  if (!sort) return records;
  const key = KEYS[sort.column - 1];
  return [...records].sort((a, b) => {
    const [x, y] = [key(a), key(b)];
    const order = x < y ? -1 : x > y ? 1 : 0;
    return sort.down ? -order : order;
  });
}
