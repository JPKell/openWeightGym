import { apiFetch } from '@jpkell/auth-client';
import type { Choice } from '../../components/NativeSelect';

/** A recorded security tier, as the request was asked; none when it was not recorded. */
export const LEVELS: Record<string, { label: string; tone: 'success' | 'info' | 'warning' }> = {
  normal: { label: 'Public', tone: 'success' },
  sensitive: { label: 'Secure', tone: 'info' },
  restricted: { label: 'Restricted', tone: 'warning' },
};
export const LEVEL_CHOICES: Choice[] = [
  { value: '', label: 'All security levels' },
  ...Object.entries(LEVELS).map(([value, level]) => ({ value, label: level.label })),
  { value: 'unrecorded', label: 'Not recorded' },
];

/** One retained request in the ledger (`GET /api/v1/requests`). `at` is UTC with its offset. */
export interface LedgerRow {
  id: number; at: string | null; model: string | null; user: string; caller: string | null; node?: string | null;
  level?: string | null; outcome?: string | null; state?: string; server_error?: boolean; can_open: boolean;
  duration?: number | null; compute_total?: number | null; queue_seconds?: number | null; first_output_seconds?: number | null;
  prompt_tokens?: number | null; answer_tokens?: number | null; cost?: number | null; benchmark?: boolean;
}
export interface Span {
  id: string; parent_id?: string | null; parent_unavailable?: boolean; depth?: number; operation: string; service: string; machine: string;
  outcome: string; error_code?: string; uncertainty?: string; finished?: boolean; seconds?: number; request_number?: number | null;
  job_trace_id?: string; tool_executed?: boolean; truncated?: boolean;
}
export interface Observation { spans: Span[]; error?: string; truncated?: boolean }
export interface Operations {
  basis: string; since: number; until: number;
  groups: {
    service: string; operation: string; metric: string; count: number; total: number; p50: number | null; p95: number | null;
    per_second?: number; error_percent?: number; cancelled_percent?: number;
  }[];
  local?: { active: number; pending: number; dropped: number | Record<string, number> };
  sources?: {
    machine: string; fresh: boolean; received: string | null; recording?: boolean | null;
    backlog_count?: number; backlog_age_seconds?: number; dropped?: unknown;
  }[];
}
export interface Ledger {
  total: number; page: number; pages: number; limit: number; sizes: number[]; completed: boolean;
  filters: Record<string, string>; filter_error: string; timezone: string;
  choices: { model?: string[]; user?: string[]; ip?: string[]; status?: string[]; node?: string[]; level?: string[] };
  rows: LedgerRow[];
  stats: { shown: number; sample: number; endings: number; errors: number; unfinished: number; measured: number; error_percent: number | null; p95: number | null };
  accesses: { ip: string; user: string | null; first_at: string | null; last_at: string | null; accepted: number; failed: number }[];
  observation: Observation | null; operations: Operations | null;
}

/** The ledger's filters, as `loadcoach/request_filters.py` takes them; then the trace search and the page controls. */
export const FILTERS = ['q', 'level', 'status', 'node', 'model', 'user', 'ip', 'request_min', 'request_max', 'date_min', 'date_max', 'duration_min', 'duration_max'] as const;
export const TRACE = ['request_id', 'trace_id', 'service', 'machine', 'application', 'outcome', 'error_code', 'since', 'until'] as const;
export const PAGE = ['limit', 'page', 'completed', 'observe'] as const;

/** The address's ledger parameters, as the API takes them (the sort is the page's own). */
export function ledgerQuery(search: string): string {
  const asked = new URLSearchParams(search);
  return new URLSearchParams([...FILTERS, ...TRACE, ...PAGE].flatMap((name) => asked.get(name) ? [[name, asked.get(name)!]] : [])).toString();
}
export const ledgerQueryOptions = (query: string) => ({
  queryKey: ['requests', query] as const,
  queryFn: () => apiFetch<Ledger>('/api/v1/requests' + (query ? `?${query}` : '')),
});

export interface Phase { stage?: string; label: string; seconds: number; basis: string }
export interface Diagnostics {
  available?: boolean; truncated?: boolean; phases?: Phase[];
  metrics?: { label: string; seconds: number | null; basis: string }[];
  context?: {
    source?: string; images?: boolean; tools_offered?: number; vision_configured?: boolean; projector?: string;
    context_tokens?: number; cards?: string[];
  };
  tools?: { tool: string; offset: number }[];
}
export interface Part { tail: string; length: number }
/** A recorded fact, as LoadCoach keeps it: any JSON value. */
type Fact = string | number | boolean | null | undefined | Fact[] | { [name: string]: Fact };
/** `GET /api/v1/requests/NUMBER`. Instants are UTC with their offset. */
export interface RequestRecord {
  id: number; state: string | null; live_available: boolean; may_stop: boolean;
  asked: { [name: string]: Fact; at: string | null };
  ended: ({ [name: string]: Fact; at: string | null }) | null;
  text_kept: boolean; has_text: boolean;
  sent: {
    too_big: number | null; settings: [string, string][]; tools: string[];
    messages: { role: string; name: string; content: string; tool_calls: { name: string; arguments: string }[] }[];
  } | null;
  said: { reasoning: string; content: string; raw: string; calls: { tool: string; arguments: string }[] } | null;
  so_far: { reasoning: Part; content: Part; raw: Part } | null; unreadable: string;
  looked_at: { user: string; at: string | null }[];
  tools: { at: string | null; what: string; tool: string }[];
  diagnostics: Diagnostics;
  related: {
    truncated: boolean;
    events: { id: number; at: string | null; kind: string; what: string; href: string; took?: number; tool?: string; model?: string; why?: string }[];
  };
  distribution: {
    scope: string; examined: number; limit: number;
    groups: { dimension: string; value: string; requests: number; errors: number; error_percent: number; measured: number; p50: number | null; p95: number | null }[];
  } | null;
  observation: Observation | null;
  feedback: { may_feedback?: boolean; feedback?: number; explanation?: string; unavailable?: boolean };
  view: {
    title: string; note: string; error: boolean; active: boolean; total: number | null; total_basis: string;
    queue: number | null; first_output: number | null; rate: number | null; metadata: Record<string, unknown>;
  };
  links: { model: string; fingerprints: boolean; output: boolean };
}
export const requestQueryOptions = (number: string, summary: boolean) => ({
  queryKey: ['request', number, summary] as const,
  queryFn: () => apiFetch<RequestRecord>(`/api/v1/requests/${number}${summary ? '?summary=1' : ''}`),
});

/** Seconds as the ledger shows them; `—` when not recorded. */
export const seconds = (value: unknown, precision = 3) =>
  typeof value === 'number' && Number.isFinite(value) ? `${value.toFixed(precision)} s` : '—';
export const tokens = (value: unknown) => typeof value === 'number' ? Math.trunc(value).toLocaleString('en-US') : '—';
export const cost = (value: unknown) => typeof value === 'number' ? `$${value.toFixed(6)}` : '—';
/** A node's name as the console shows it; the control node's own requests have none. */
export const nodeName = (node: unknown) => !node || node === 'front' ? 'Control node' : String(node);
/** A recorded fact as text; `—` when there is none. */
export const fact = (value: unknown) => value === null || value === undefined || value === '' ? '—'
  : typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : JSON.stringify(value);

/** Where "Back to model requests" leads: the ledger as it was left, kept for this tab. */
const RETURN = 'weightroom-requests-return';
export function rememberLedger(): void {
  try { sessionStorage.setItem(RETURN, location.pathname + location.search); } catch { /* Browser storage is optional. */ }
}
export function ledgerReturn(): string {
  try {
    const saved = sessionStorage.getItem(RETURN);
    if (saved === '/requests' || saved?.startsWith('/requests?')) return saved;
  } catch { /* The unfiltered ledger remains reachable. */ }
  return '/requests';
}
