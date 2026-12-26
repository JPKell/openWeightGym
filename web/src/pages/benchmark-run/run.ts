/** What a run's page knows (`benchmark_views.run_payload`): the saved run, its briefing and the runs it may be compared with. */
export interface Sample {
  id: string; values: Record<string, unknown>; evidence: Record<string, unknown> | null; log: string; output: string;
}
export interface Row { index: number; id: string; state: string; category: string; budget: number | null; cpu_ram: number | null; cpu: boolean }
export interface Briefing {
  name: string; unit: string; method: string; quality: boolean; embedding: boolean; classifier: boolean;
  rows: Row[]; counts: { passed: number; failed: number; unsupported: number; unavailable: number; ungraded: number; executed: number };
  cpu: boolean; planned: number; chart: { budget: number; value: number | null }[]; chart_label: string; chart_unit: string;
  chart_title: string; chart_budget_label: string; chart_note: string; summary: string;
  timing_value: number | null; timing_label: string; timing_note: string;
}
export interface Detail {
  id: string; model: string; model_at_run: string; state: string; benchmark: string; version: number; latest_version: number;
  location: string; created: string | null; started: string | null; ended: string | null; retired: boolean;
  settings_changed: boolean; context_size: number | null; rerun: string[]; score: number | null; formula: string;
  samples_count: number; reason: string; user: string; fingerprint: string; has_plan: boolean;
  environment: Record<string, unknown>; subject: Record<string, unknown>; metrics: Record<string, unknown>;
  breakdown: Record<string, unknown>[]; transport: string; dataset: string;
  samples: Sample[]; messages: { at: string | null; text: string }[];
}
export interface Regression {
  baseline: string; warnings: string[]; counts: Record<string, number>;
  rows: { case: string; baseline: string; current: string; status: string; newly_failing_checks: string[]; reason?: string }[];
}
export interface RunPayload {
  detail: Detail; briefing: Briefing; baselines: { id: string; model: string; created: string | null; version: number }[];
  regression: Regression | null; regression_error: string;
}

/** A sample row with its measurements: what the table filters, sorts and exports. */
export interface Record_ extends Row { values: Record<string, unknown> }

export type Outcome = 'all' | 'pass' | 'fail' | 'ungraded' | 'unscored' | 'regression';
export type Columns = 'results' | 'timing' | 'memory' | 'all';
export const COLUMNS: Columns[] = ['results', 'timing', 'memory', 'all'];

/** The sample table's columns, in order, for a run's kind: a heading and the field it shows and sorts by. */
export function columnsOf(embedding: boolean, plan: boolean, cpu: boolean): { title: string; field: string }[] {
  return [
    { title: 'Sample', field: 'id' }, { title: 'Context tokens', field: 'context_tokens' }, { title: 'Probe', field: 'state' },
    ...(plan ? [{ title: 'Answer', field: 'answer' }, { title: 'Correct checks', field: 'checks' }] : []),
    { title: 'Input tokens', field: 'input_tokens' },
    ...(embedding
      ? [{ title: 'Input tokens/s', field: 'embedding_tokens_per_second' }, { title: 'Embeddings/s', field: 'embeddings_per_second' }, { title: 'Dimensions', field: 'embedding_dimensions' }]
      : [{ title: 'Output tokens', field: 'output_tokens' }, { title: 'Read tokens/s', field: 'prompt_tokens_per_second' },
        { title: 'Write tokens/s', field: 'generation_tokens_per_second' }, { title: 'First token (s)', field: 'ttft_seconds' }]),
    { title: 'Request (s)', field: 'request_seconds' }, { title: 'Load (s)', field: 'load_seconds' }, { title: 'GPU MiB', field: 'peak_gpu_mib' },
    ...(cpu ? [{ title: 'CPU peak RAM (MiB)', field: 'peak_ram_mib' }] : []),
  ];
}

/** Which fields a column set shows (benchmark-run.js `applyColumns`): the basics, then results, timing or memory; all shows every one. */
export function shownFields(columns: Columns, embedding: boolean): Set<string> | null {
  if (columns === 'all') return null;
  const basic = ['id', 'context_tokens', 'state', 'answer', 'checks'];
  const results = embedding ? ['input_tokens', 'embedding_tokens_per_second', 'embeddings_per_second', 'embedding_dimensions'] : ['input_tokens', 'output_tokens'];
  const timing = embedding ? ['embedding_tokens_per_second', 'embeddings_per_second', 'request_seconds', 'load_seconds']
    : ['prompt_tokens_per_second', 'generation_tokens_per_second', 'ttft_seconds', 'request_seconds', 'load_seconds'];
  return new Set([...basic, ...(columns === 'results' ? results : columns === 'timing' ? timing : ['peak_gpu_mib', 'peak_ram_mib'])]);
}

/** A record's value for a field: its id and state, its CPU peak RAM, its answer's grade, else its saved measurement. */
export function valueOf(record: Record_, field: string): unknown {
  if (field === 'id' || field === 'state') return record[field];
  if (field === 'peak_ram_mib') return record.cpu_ram;
  if (field === 'answer') return record.state;
  return record.values[field];
}

/** The records a search, outcome and budget leave, in the order asked for (missing values last). */
export function filterRecords(records: Record_[], { find, outcome, budget, order }: { find: string; outcome: Outcome; budget: string; order: string },
  changes: Map<string, string>): Record_[] {
  const query = find.toLocaleLowerCase().trim();
  const state = outcome === 'pass' ? 'passed' : outcome === 'fail' ? 'failed' : outcome;
  const key = order.replace(/^-/, '') || 'id', ascending = !order.startsWith('-');
  return records.filter((record) => `${record.id} ${record.category}`.toLocaleLowerCase().includes(query)
    && (budget === 'all' || String(record.budget) === budget)
    && (outcome === 'all' || record.state === state || (outcome === 'unscored' && ['unsupported', 'unavailable'].includes(record.state))
      || (outcome === 'regression' && changes.get(record.id) === 'new failure')))
    .sort((a, b) => {
      const av = valueOf(a, key), bv = valueOf(b, key);
      if (av == null) return bv == null ? 0 : 1;
      if (bv == null) return -1;
      return (typeof av === 'number' && typeof bv === 'number' ? av - bv : String(av).localeCompare(String(bv), undefined, { numeric: true })) * (ascending ? 1 : -1);
    });
}

/** The filtered samples as CSV: id, state and every saved measurement; a cell that a spreadsheet would run as a formula is quoted. */
export function samplesCsv(records: Record_[], all: Record_[]): string {
  const keys = ['id', 'state', ...new Set(all.flatMap((record) => Object.keys(record.values))),
    ...(all.some((record) => record.cpu) && !all.some((record) => 'peak_ram_mib' in record.values) ? ['peak_ram_mib'] : [])];
  const rows = [keys, ...records.map((record) => keys.map((key) => valueOf(record, key) ?? ''))];
  return rows.map((row) => row.map((cell) => {
    const text = typeof cell === 'object' ? JSON.stringify(cell) : String(cell);
    const safe = typeof cell === 'string' && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
    return `"${safe.replaceAll('"', '""')}"`;
  }).join(',')).join('\r\n');
}

/** The evidence a sample keeps, as named views (the Jinja `sample_evidence`): only those it has. */
export function evidenceViews(sample: Sample, embedding: boolean): string[] {
  const evidence = sample.evidence ?? {};
  return [
    ...(embedding ? ['Embedding receipt'] : ['Exact rendered input', 'Graded final answer']),
    ...(sample.evidence && evidence.case ? ['Checks and answer key'] : []),
    ...(sample.evidence && evidence.native_dialogue ? ['Native conversation response'] : []),
    ...(sample.evidence && evidence.tool_exchanges ? ['Tool conversation and actual responses'] : []),
    'Server log', 'Measurements', 'Raw output',
  ];
}

/** Where a run's chosen evidence view is kept for this tab. */
export const viewKey = (identity: string, run: string) => `weightroom-run-evidence:${identity || 'anonymous'}:${run}`;
