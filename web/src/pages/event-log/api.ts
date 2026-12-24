import { apiFetch } from '@jpkell/auth-client';

/** One recorded event as `GET /api/v1/log` shows it (weightroom/log_views.py `event_view`). */
export interface LogEvent {
  id: number;
  kind: string;
  what: string;
  user: string;
  model: string | null;
  machine?: string | null;
  caller?: string | null;
  trace?: string | null;
  level?: string | null;
  instant: string | null;
  node: string;
  outcome: 'Failed' | 'Denied' | 'Completed' | 'Activity';
  badge: 'red' | 'orange' | 'green' | 'secondary';
  title: string;
  summary: string;
  context_trace: string | null;
  record_url: string;
  record_label: string;
  request_id: number | string | null;
  details: Record<string, string>;
  raw: Record<string, unknown>;
}

/** A trace, or an untraced event, in the Trace workspace's list. */
export interface TraceChoice { event: LogEvent; label: string; count: number; active: boolean }

/** A retained batch that has no event history left (a `batch_…` or `task_…` trace with nothing on record). */
export interface BatchRecord {
  id: string; name: string; status: string; state: string; node: string; owner: boolean;
  counts: { completed: number; failed: number; total: number };
  submitted: string | null; finished: string | null;
  output_file: string | null; error_file: string | null; may_cancel: boolean;
}

/** `GET /api/v1/log?…`: the result window, the selected event and its trace, for the page's own address. */
export interface LogPage {
  view: 'traces' | 'table';
  period: string;
  filters: Record<string, string>;
  limit: number;
  sizes: number[];
  going_back: boolean;
  older: number | null;
  instants: { start: string; end: string };
  batch: BatchRecord | null;
  events: LogEvent[];
  traces: TraceChoice[];
  selected: LogEvent | null;
  timeline: LogEvent[];
  context_error: boolean;
  context_capped: boolean;
  context_matches: number;
  counts: { events: number; failed: number; denied: number; traces: number; untraced: number };
  quick_views: { label: string; filters: Record<string, string> }[];
  export: { csv: string; json: string };
}

/** `GET /api/v1/log/choices`: what each filter offers, within what the caller may see. */
export interface LogChoices {
  nodes: string[]; models: string[]; kinds: string[]; whats: string[];
  groups: string[]; user_groups: Record<string, string | string[]>;
  may_choose_user: boolean;
  search_fields: [string, [string, string][]][];
}

export const logQuery = (search: string) => ({
  queryKey: ['log', search] as const,
  queryFn: () => apiFetch<LogPage>(`/api/v1/log${search}`),
});

export const choicesQuery = {
  queryKey: ['log-choices'] as const,
  queryFn: () => apiFetch<LogChoices>('/api/v1/log/choices'),
  staleTime: 60_000,
};

/** The filters a form applies, in the address's own names (weightroom/log_views.py `FILTERS`, plus the window). */
export const FILTERS = ['q', 'q_field', 'kind', 'what', 'user', 'group', 'model', 'trace', 'start', 'end', 'node'] as const;
