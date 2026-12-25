import { ApiError, apiFetch } from '@jpkell/auth-client';
import { Alert, Badge, Button, Card, cn, Input, PageHeader, Skeleton } from '@jpkell/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { shellQuery } from '../api';
import { BarChart, fillOf, type BarRow } from '../components/BarChart';
import { DisclosureCard } from '../components/DisclosureCard';
import { Labelled } from '../components/Labelled';
import { LineChart, type ChartLine } from '../components/LineChart';
import { ButtonLink } from '../components/links';
import { NativeSelect, type Choice } from '../components/NativeSelect';
import { keepInAddress, setAddress, useAddress } from '../hooks/address';
import { zoneOf } from '../time';

/** The figures of one report row (loadcoach/usage.py); costs in USD. */
export interface Figures {
  requests: number; input_tokens: number; output_tokens: number; total_tokens: number; missing_usage: number;
  recorded_cost: number; model_cost: number; fallback_cost: number; effective_cost: number;
  input_cost: number; output_cost: number; total_cost: number;
  fallback_input_tokens: number; fallback_output_tokens: number;
}
export interface Totals extends Figures {
  recorded_requests: number; model_requests: number; fallback_requests: number; inferred_group: number;
  video_clips?: number; video_seconds?: number; video_frames?: number; gpu_seconds?: number;
}
/** `GET /api/v1/usage`: the scoped report `/loadcoach/usage` answers. */
export interface Report {
  start: string; end: string; timezone: string; group_by: string;
  filters: Record<string, string>; mock_pricing: { input_rate: number; output_rate: number };
  choices: Record<string, string[]>; user_groups: Record<string, string[]>;
  totals: Totals; daily: (Figures & { date: string })[];
  breakdowns: Record<string, (Figures & { name: string })[]>;
  user_models: (Figures & { user: string; model: string })[];
  everyone: boolean; keep_days: number | null; oldest: string | null;
}

/** What narrows the report; with `timezone`, what the API is asked. Rates, the breakdown and the chart stay in the page. */
export const FILTERS = ['start', 'end', 'group', 'user', 'node', 'model', 'source', 'outcome', 'level'] as const;
const DIMENSIONS = ['model', 'user', 'group', 'source', 'outcome', 'level'] as const;
const VIEWS = [['trend', 'Over time'], ...DIMENSIONS.map((key) => [key, `By ${key}`])] as const;
const COLUMNS: [keyof Figures, string][] = [['requests', 'Requests'], ['input_tokens', 'Input tokens'], ['output_tokens', 'Output tokens'],
  ['total_tokens', 'Total tokens'], ['recorded_cost', 'Recorded USD'], ['model_cost', 'Model-rate USD'], ['fallback_cost', 'Mock fallback USD'],
  ['effective_cost', 'Total cost USD'], ['missing_usage', 'Missing counts']];
const SOURCES = [['recorded', 'Recorded cost'], ['model', 'Model-rate estimate'], ['fallback', 'Mock fallback']] as const;

/** The API's query: the address's filters, and calendar days in the address's zone or the account's. */
export function usageQuery(search: string, zone: string): string {
  const asked = new URLSearchParams(search);
  const query = new URLSearchParams(FILTERS.flatMap((key) => asked.get(key) ? [[key, asked.get(key)!]] : []));
  query.set('timezone', asked.get('timezone') || zone);
  return query.toString();
}

export const usageReportQuery = (query: string) => ({
  queryKey: ['usage', query] as const,
  queryFn: () => apiFetch<Report>(`/api/v1/usage?${query}`),
});

/** A rate the page may price with: a finite USD amount per million tokens from 0 to 1,000,000. */
export function rateOf(text: string | null, fallback: number): number {
  if (text == null || text.trim() === '') return fallback;
  const value = Number(text);
  return Number.isFinite(value) && value >= 0 && value <= 1_000_000 ? value : fallback;
}

/** The report priced again at other mock rates; recorded and model-rate costs stay as they were. */
export function priced(report: Report, input: number, output: number): Report {
  const again = <T extends Figures>(row: T): T => {
    const input_cost = (row.input_tokens * input) / 1e6, output_cost = (row.output_tokens * output) / 1e6;
    const fallback_cost = (row.fallback_input_tokens * input + row.fallback_output_tokens * output) / 1e6;
    return { ...row, input_cost, output_cost, total_cost: input_cost + output_cost, fallback_cost,
      effective_cost: row.recorded_cost + row.model_cost + fallback_cost };
  };
  return {
    ...report, totals: again(report.totals), daily: report.daily.map(again), user_models: report.user_models.map(again),
    breakdowns: Object.fromEntries(Object.entries(report.breakdowns).map(([key, rows]) => [key, rows.map(again)])),
    mock_pricing: { ...report.mock_pricing, input_rate: input, output_rate: output },
  };
}

/** 1.2K, 3.4M: a count shortened past a thousand. */
export function compact(value: number): string {
  let suffix = '';
  for (const next of ['K', 'M', 'B', 'T']) {
    if (Math.abs(value) < 999.95) break;
    value /= 1000; suffix = next;
  }
  return suffix ? `${value.toFixed(1)}${suffix}` : String(Math.round(value * 10) / 10);
}
export const count = (value: number) => value.toLocaleString();
export const money = (value: number) => '$' + value.toLocaleString(undefined, { minimumFractionDigits: 4, maximumFractionDigits: 4 });
const exact = (value: number) => `$${value.toFixed(6)} USD`;
const axisMoney = (value: number) => (Math.abs(value) >= 1000 ? '$' + compact(value) : '$' + value.toLocaleString(undefined, { maximumFractionDigits: Math.abs(value) < 1 ? 4 : 2 }));
const percent = (part: number, whole: number) => (whole ? `${(100 * part / whole).toFixed(part / whole < 0.1 ? 1 : 0)}%` : '—');
const written = (key: keyof Figures, value: number) => (key.endsWith('_cost') ? money(value) : count(value));

/** "All …" first; a value in the address that is no longer offered stays chosen, marked. */
function withChosen(all: string, values: string[], chosen: string, label: (v: string) => string = (v) => v): Choice[] {
  return [{ value: '', label: all }, ...(chosen && !values.includes(chosen) ? [{ value: chosen, label: `${label(chosen)} (unavailable)` }] : []),
    ...values.map((value) => ({ value, label: label(value) }))];
}
const nodeLabel = (name: string) => (name === 'front' ? 'Control node' : name);

function Spark({ values }: { values: number[] }) {
  const top = Math.max(...values, 1), step = values.length > 1 ? 120 / (values.length - 1) : 120;
  const points = values.map((value, index) => `${(index * step).toFixed(2)},${(30 - (28 * value) / top).toFixed(2)}`);
  return (
    <svg className="mt-3 block h-9 w-full overflow-visible" viewBox="0 0 120 32" preserveAspectRatio="none" aria-hidden="true" data-spark>
      <path d={`M0,32 L${points.join(' L')} L120,32 Z`} className="fill-highlight" fillOpacity="0.12" />
      <polyline points={points.join(' ')} fill="none" strokeWidth="1.6" vectorEffect="non-scaling-stroke" className="stroke-highlight" />
    </svg>
  );
}

function Figure({ label, value, title, figure, children }: { label: string; value: string; title: string; figure: string; children?: ReactNode }) {
  return (
    <div className="min-w-0 rounded-md border border-border bg-surface p-card shadow-sm" data-figure={figure}>
      <div className="text-xs font-semibold uppercase tracking-wide text-text-muted">{label}</div>
      <div className="text-2xl font-semibold tabular-nums" title={title} data-usage-total={figure}>{value}</div>
      {children}
    </div>
  );
}

/** A bar of the parts of a whole, each as wide as its share. */
function Composition({ parts, label }: { parts: { label: string; value: number; text: string }[]; label: string }) {
  const whole = parts.reduce((sum, part) => sum + part.value, 0);
  return (
    <div className="mt-3 flex h-2.5 gap-0.5 overflow-hidden rounded-full bg-surface-sunken" role="img" data-composition
      aria-label={whole ? `${label}: ${parts.map((part) => `${part.label} ${percent(part.value, whole)}`).join(', ')}` : 'Nothing to divide in this range'}>
      {parts.map((part, index) => part.value > 0 && (
        <span key={part.label} className={cn('min-w-[3px]', fillOf(index))} style={{ width: `${(100 * part.value) / whole}%` }}
          title={`${part.label}: ${part.text} · ${percent(part.value, whole)}`} />
      ))}
    </div>
  );
}

function Filters({ report, onApply }: { report: Report; onApply: (draft: Record<string, string>) => void }) {
  const start = () => ({ ...Object.fromEntries(FILTERS.map((key) => [key, report.filters[key] ?? ''])), start: report.start, end: report.end });
  const [draft, setDraft] = useState<Record<string, string>>(start);
  useEffect(() => setDraft(start()), [report]);
  const set = (key: string, value: string) => setDraft((current) => {
    const next = { ...current, [key]: value };
    // A group leaves out the users who are not in it.
    if (key === 'group' && value && next.user && !(report.user_groups[next.user] ?? []).includes(value)) next.user = '';
    return next;
  });
  const used = FILTERS.filter((key) => !['start', 'end'].includes(key) && report.filters[key] && !(key === 'user' && !report.everyone)).length;
  const users = Object.entries(report.user_groups).filter(([, groups]) => !draft.group || groups.includes(draft.group)).map(([name]) => name).sort();
  const select = (key: string, label: string, choices: Choice[]) => (
    <Labelled id={`usage-${key}`} label={label}>
      <NativeSelect id={`usage-${key}`} name={key} value={draft[key]} onChange={(event) => set(key, event.target.value)} choices={choices} />
    </Labelled>
  );
  const submit = (event: FormEvent) => { event.preventDefault(); onApply(draft); };
  return (
    <aside aria-label="Usage filters" className="min-w-0 lg:sticky lg:top-4">
      <form id="usage-filters" onSubmit={submit} className="rounded-md border border-border bg-surface shadow-sm">
        <div className="flex items-start justify-between gap-2 border-b border-border p-card">
          <div><h2 className="m-0 text-lg font-semibold">Filters</h2><p className="m-0 text-xs text-text-muted" data-range>{report.start} – {report.end} · {report.timezone}</p></div>
          <span data-filter-count title="Filters narrowing this report"><Badge tone={used ? 'info' : 'neutral'}>{used ? `${used} on` : 'No filters'}</Badge></span>
        </div>
        <div className="grid gap-3 p-card">
          <fieldset className="m-0 border-0 p-0">
            <legend className="mb-1 text-sm font-semibold">Date range</legend>
            <div className="grid gap-2">
              <Input type="date" id="usage-start" name="start" aria-label="From" required value={draft.start} onChange={(event) => set('start', event.target.value)} />
              <Input type="date" id="usage-end" name="end" aria-label="Through" required value={draft.end} onChange={(event) => set('end', event.target.value)} />
            </div>
          </fieldset>
          <div>
            <span className="mb-1 block text-sm font-semibold" id="usage-people">Users and Groups</span>
            <div className="grid gap-2" role="group" aria-labelledby="usage-people">
              <NativeSelect id="usage-group" name="group" aria-label="Group" value={draft.group} onChange={(event) => set('group', event.target.value)}
                choices={withChosen('All groups', report.choices.group ?? [], draft.group)} />
              {report.everyone && (
                <NativeSelect id="usage-user" name="user" aria-label="User" value={draft.user} onChange={(event) => set('user', event.target.value)}
                  choices={withChosen('All users', users, draft.user)} />
              )}
            </div>
          </div>
          {select('node', 'Node', withChosen('All nodes', report.choices.node ?? [], draft.node, nodeLabel))}
          {(['model', 'source', 'outcome', 'level'] as const).map((key) => (
            <div key={key}>{select(key, key[0].toUpperCase() + key.slice(1), withChosen('All', report.choices[key] ?? [], draft[key]))}</div>
          ))}
        </div>
        <div className="flex gap-2 border-t border-border p-card">
          <Button type="submit" variant="primary">Apply</Button>
          <ButtonLink href="/usage">Reset</ButtonLink>
        </div>
      </form>
    </aside>
  );
}

function Rates({ report, onRate }: { report: Report; onRate: (side: 'input' | 'output', text: string) => void }) {
  const [drafts, setDrafts] = useState({ input: String(report.mock_pricing.input_rate), output: String(report.mock_pricing.output_rate) });
  return (
    <fieldset className="m-0 rounded-md border border-border p-card">
      <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-text-muted">Pricing assumptions</legend>
      <div className="grid gap-3 sm:grid-cols-2">
        {(['input', 'output'] as const).map((side) => (
          <Labelled key={side} id={`usage-${side}-rate`} label={`Mock ${side} rate / M tokens`}>
            <Input type="number" id={`usage-${side}-rate`} name={`${side}_rate`} min={0} max={1000000} step="any" required value={drafts[side]}
              onChange={(event) => { setDrafts({ ...drafts, [side]: event.target.value }); if (event.target.checkValidity()) onRate(side, event.target.value); }} />
          </Labelled>
        ))}
      </div>
      <p className="mb-0 mt-2 text-sm text-text-muted">Prices requests with no recorded cost or model rate.</p>
    </fieldset>
  );
}

type Metric = 'tokens' | 'cost' | 'mock';
const METRIC_TITLE: Record<Metric, string> = { tokens: 'Tokens', cost: 'Cost (USD)', mock: 'All-mock comparison (USD)' };
const metricParts = (metric: Metric): [keyof Figures, string][] => (metric === 'cost'
  ? [['recorded_cost', 'Recorded'], ['model_cost', 'Model-rate estimate'], ['fallback_cost', 'Mock fallback']]
  : metric === 'mock' ? [['input_cost', 'Mock input cost'], ['output_cost', 'Mock output cost']]
    : [['input_tokens', 'Input tokens'], ['output_tokens', 'Output tokens']]);

/** The trend lines: total or input/output tokens, the cost sources, or the all-mock costs; per day or running. */
export function trendLines(report: Report, metric: Metric, split: boolean, cumulative: boolean): ChartLine[] {
  const fields: [keyof Figures, string][] = metric === 'tokens' && !split ? [['total_tokens', 'Total tokens']] : metricParts(metric);
  const lines = fields.map(([key, name]) => {
    let sum = 0;
    return { name, values: report.daily.map((day) => (cumulative ? (sum += day[key]) : day[key])) };
  });
  const top = Math.max(0, ...lines.flatMap((line) => line.values));
  return lines.map((line) => ({ ...line, top: top > 0 ? top * 1.05 : 1 }));
}

/** The ranked bars of one dimension; for users, optionally stacked by model. */
export function rankedBars(report: Report, view: string, metric: Metric, stacked: boolean): { rows: BarRow[]; series: string[] } {
  const key: keyof Figures = metric === 'cost' ? 'effective_cost' : metric === 'mock' ? 'total_cost' : 'total_tokens';
  const ranked = [...(report.breakdowns[view] ?? [])].sort((a, b) => b[key] - a[key] || a.name.localeCompare(b.name));
  if (stacked) {
    const models = (report.breakdowns.model ?? []).map((row) => row.name);
    const of = new Map(report.user_models.map((row) => [`${row.user}\u0000${row.model}`, row[key]]));
    return { series: models, rows: ranked.map((row) => ({ name: row.name, parts: models.map((model) => of.get(`${row.name}\u0000${model}`) ?? 0) })) };
  }
  const fields: [keyof Figures, string][] = metric === 'tokens' ? [['total_tokens', 'Total tokens']] : metricParts(metric);
  return { series: fields.map(([, name]) => name), rows: ranked.map((row) => ({ name: row.name, parts: fields.map(([field]) => row[field]) })) };
}

function Chart({ report, asked }: { report: Report; asked: URLSearchParams }) {
  const view = VIEWS.some(([key]) => key === asked.get('chart')) ? asked.get('chart')! : 'trend';
  const metric = (['cost', 'mock'].includes(asked.get('metric') ?? '') ? asked.get('metric') : 'tokens') as Metric;
  const split = asked.get('lines') === 'split', cumulative = asked.get('mode') === 'cumulative', stacked = view === 'user' && asked.get('stack') === '1';
  const [zoom, setZoom] = useState<[number, number]>([0, 100]);
  useEffect(() => setZoom([0, 100]), [report.start, report.end]);
  const format = metric === 'tokens' ? compact : axisMoney;
  const trend = view === 'trend';
  const title = trend ? `${METRIC_TITLE[metric]} over time` : `${METRIC_TITLE[metric]} by ${view}${stacked ? ' · stacked by model' : ''}`;
  const bars = trend ? null : rankedBars(report, view, metric, stacked);
  const control = (id: string, label: string, name: string, value: string, choices: Choice[], fallback: string) => (
    <label className="flex items-center gap-2 text-sm text-text-muted" htmlFor={id}>{label}
      <NativeSelect id={id} className="w-auto" value={value} choices={choices} onChange={(event) => keepInAddress({ [name]: event.target.value }, { [name]: fallback })} />
    </label>
  );
  return (
    <section className="rounded-md border border-border bg-surface p-card shadow-sm" aria-labelledby="usage-chart-heading">
      <h2 id="usage-chart-heading" className="mb-3 text-lg font-semibold">{title}</h2>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
        <div role="group" aria-label="Usage chart view" className="flex flex-wrap gap-1">
          {VIEWS.map(([key, label]) => (
            <button key={key} type="button" aria-pressed={key === view} aria-controls="usage-chart" data-usage-view={key}
              onClick={() => keepInAddress({ chart: key }, { chart: 'trend' })}
              className={cn('rounded-full border px-3 py-1 text-sm font-semibold transition-ui',
                key === view ? 'border-transparent bg-highlight-soft text-highlight' : 'border-border text-text-muted hover:bg-surface-sunken hover:text-text')}>
              {label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {control('usage-metric', 'Metric', 'metric', metric, [{ value: 'tokens', label: 'Tokens' }, { value: 'cost', label: 'Cost by source (USD)' }, { value: 'mock', label: 'All-mock comparison (USD)' }], 'tokens')}
          {trend && metric === 'tokens' && control('usage-lines', 'Lines', 'lines', split ? 'split' : 'total', [{ value: 'total', label: 'Total tokens' }, { value: 'split', label: 'Input / output' }], 'total')}
          {trend && control('usage-mode', 'View', 'mode', cumulative ? 'cumulative' : 'daily', [{ value: 'daily', label: 'Per day' }, { value: 'cumulative', label: 'Cumulative' }], 'daily')}
          {view === 'user' && (
            <label className="flex items-center gap-2 text-sm" htmlFor="usage-stack">
              <input type="checkbox" id="usage-stack" checked={stacked} onChange={(event) => keepInAddress({ stack: event.target.checked ? '1' : null })} />Stack by model
            </label>
          )}
          {trend && (zoom[0] > 0 || zoom[1] < 100) && <Button variant="secondary" onClick={() => setZoom([0, 100])} id="reset-zoom">Reset zoom</Button>}
        </div>
      </div>
      <div id="usage-chart">
        {trend ? (
          <LineChart lines={trendLines(report, metric, split, cumulative)} begin={0} step={1} end={Math.max(report.daily.length - 1, 0)} unit=""
            labels={report.daily.map((day) => day.date)} format={format} zoom={zoom} onZoom={setZoom} timeZone={report.timezone} height={300}
            label={`${cumulative ? 'Cumulative' : 'Daily'} ${metric === 'tokens' ? (split ? 'input and output tokens' : 'total tokens') : 'costs in USD'}; exact values in the daily totals table below.`} />
        ) : <BarChart rows={bars!.rows} series={bars!.series} label={`${title} for the selected date range.`} format={metric === 'tokens' ? count : money} />}
      </div>
    </section>
  );
}

function Breakdown({ report, groupBy }: { report: Report; groupBy: string }) {
  const [sort, setSort] = useState<{ key: string; down: boolean }>({ key: '', down: true });
  const rows = useMemo(() => {
    const found = [...(report.breakdowns[groupBy] ?? [])];
    if (!sort.key) return found;
    return found.sort((a, b) => {
      const order = sort.key === 'name' ? a.name.localeCompare(b.name) : (a[sort.key as keyof Figures] as number) - (b[sort.key as keyof Figures] as number);
      return sort.down ? -order : order;
    });
  }, [report, groupBy, sort]);
  const heading = (key: string, label: string, end = true) => (
    <th scope="col" key={key} aria-sort={sort.key === key ? (sort.down ? 'descending' : 'ascending') : undefined}
      className={cn('px-2 py-2 align-bottom text-xs font-semibold uppercase tracking-wide', end && 'text-right')}>
      <button type="button" className="uppercase" onClick={() => setSort({ key, down: sort.key === key ? !sort.down : key !== 'name' })}>{label}</button>
    </th>
  );
  const whole = report.totals.total_tokens;
  return (
    <section className="rounded-md border border-border bg-surface shadow-sm" aria-labelledby="usage-range-heading">
      <div className="flex flex-wrap items-center gap-2 p-card">
        <h2 id="usage-range-heading" className="m-0 text-lg font-semibold">Selected range by {groupBy}</h2>
        <label className="ml-auto flex items-center gap-2 text-sm text-text-muted" htmlFor="usage-group-by">Table breakdown
          <NativeSelect id="usage-group-by" name="group_by" className="w-auto" value={groupBy}
            onChange={(event) => keepInAddress({ group_by: event.target.value }, { group_by: 'model' })}
            choices={DIMENSIONS.map((key) => ({ value: key, label: key[0].toUpperCase() + key.slice(1) }))} />
        </label>
      </div>
      <div className="overflow-x-auto">
        <table id="usage-breakdown" className="w-full border-collapse text-sm tabular-nums">
          <thead><tr className="border-b border-border text-left">{heading('name', groupBy[0].toUpperCase() + groupBy.slice(1), false)}{COLUMNS.map(([key, label]) => heading(key, label))}</tr></thead>
          <tbody>
            {rows.length ? rows.map((row) => (
              <tr key={row.name} className="border-b border-border last:border-0">
                <th scope="row" className="px-2 py-2 text-left font-semibold">
                  {row.name}
                  <span className="mt-1 block h-[3px] max-w-40 overflow-hidden rounded-xs bg-surface-sunken" aria-hidden="true" data-share>
                    <span className="block h-full bg-highlight" style={{ width: whole ? `${(100 * row.total_tokens) / whole}%` : '0' }} />
                  </span>
                </th>
                {COLUMNS.map(([key]) => <td key={key} className="px-2 py-2 text-right" data-value={row[key]} title={key.endsWith('_cost') ? exact(row[key]) : undefined}>{written(key, row[key])}</td>)}
              </tr>
            )) : <tr><td colSpan={COLUMNS.length + 1} className="px-2 py-4 text-text-muted">No usage in this range.</td></tr>}
          </tbody>
          <tfoot><tr className="border-t-2 border-border font-semibold"><th scope="row" className="px-2 py-2 text-left">Total</th>
            {COLUMNS.map(([key]) => <td key={key} className="px-2 py-2 text-right" title={key.endsWith('_cost') ? exact(report.totals[key]) : undefined}>{written(key, report.totals[key])}</td>)}</tr></tfoot>
        </table>
      </div>
    </section>
  );
}

function Notes({ report }: { report: Report }) {
  const { totals } = report;
  return (
    <Card title="About these numbers">
      <div className="space-y-2 text-sm text-text-muted md:columns-2 md:gap-10" data-notes>
        <p>Costs use the recorded request cost first ({totals.recorded_requests} requests), then current model pricing ({totals.model_requests}), then mock rates ({totals.fallback_requests}). Recorded costs include provider-reported charges or estimates saved at request time; a recorded $0 is kept. The combined total includes estimates, not just billed spend. Mock rates are USD per million tokens and stay in this page’s bookmarkable address.</p>
        {!report.everyone && <p>Showing your usage only.</p>}
        {totals.missing_usage > 0 && <p className="text-warning">{totals.missing_usage} request(s) did not report complete token counts. Token-based estimates include only the counts received and may be understated; recorded costs are kept even without token counts.</p>}
        {totals.inferred_group > 0 && <p>Group membership for {totals.inferred_group} older request(s) uses current membership where available, or “unknown” for deleted accounts. New requests keep their original group.</p>}
        <p>Calendar days use {report.timezone}. Cumulative totals start at the selected range's beginning.
          {' '}Based on retained model-request logs{report.keep_days ? ` (${report.keep_days}-day retention)` : ''}{report.oldest ? `; earliest retained request in your access scope: ${report.oldest}` : ''}.
          {' '}Unlogged requests and isolated benchmark probes are excluded.</p>
      </div>
    </Card>
  );
}

function Dashboard({ report, asked }: { report: Report; asked: URLSearchParams }) {
  const { totals } = report;
  const [daily, setDaily] = useState(false);
  const days = report.daily.length || 1;
  const perRequest = (key: keyof Figures) => (totals.requests ? compact(totals[key] / totals.requests) : '—');
  const groupBy = DIMENSIONS.includes(asked.get('group_by') as never) ? asked.get('group_by')! : 'model';
  const tokens: [keyof Figures, string, string][] = [
    ['input_tokens', 'Input tokens', `${perRequest('input_tokens')} per request`],
    ['output_tokens', 'Output tokens', `${perRequest('output_tokens')} per request · ${percent(totals.output_tokens, totals.total_tokens)} of tokens`],
    ['total_tokens', 'Total tokens', `${compact(totals.total_tokens / days)} a day on average`],
    ['requests', 'Requests', `${compact(totals.requests / days)} a day · ${percent(totals.missing_usage, totals.requests)} missing counts`],
  ];
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
      {!totals.requests && <p className="m-0 rounded-md border border-dashed border-border bg-surface px-4 py-3" data-empty>No recorded requests match these filters.</p>}
      <section aria-label="Token totals" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {tokens.map(([key, label, said]) => (
          <Figure key={key} figure={key} label={label} value={compact(totals[key])} title={count(totals[key])}>
            <div className="mt-1 min-h-5 text-sm text-text-muted" data-derived={key}>{said}</div>
            <Spark values={report.daily.map((day) => day[key])} />
          </Figure>
        ))}
      </section>
      {!!totals.video_clips && (
        <section aria-label="Video resources" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" data-video>
          <Figure figure="video_clips" label="Clips" value={count(Math.round(totals.video_clips))} title="" />
          <Figure figure="video_seconds" label="Output seconds" value={(totals.video_seconds ?? 0).toFixed(2)} title="" />
          <Figure figure="video_frames" label="Frames" value={count(Math.round(totals.video_frames ?? 0))} title="" />
          <Figure figure="gpu_seconds" label="GPU seconds reserved" value={(totals.gpu_seconds ?? 0).toFixed(2)} title="" />
        </section>
      )}
      <section aria-label="Cost totals" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Figure figure="effective_cost" label="Total cost / estimate · USD" value={money(totals.effective_cost)} title={exact(totals.effective_cost)}>
          <Composition label="Share of the total from each cost source"
            parts={SOURCES.map(([key, label]) => ({ label, value: totals[`${key}_cost`], text: money(totals[`${key}_cost`]) }))} />
        </Figure>
        {SOURCES.map(([key, label]) => (
          <Figure key={key} figure={`${key}_cost`} label={`${label} · USD`} value={money(totals[`${key}_cost`])} title={exact(totals[`${key}_cost`])}>
            <div className="mt-1 text-sm text-text-muted" data-share={`${key}_cost`}>{percent(totals[`${key}_cost`], totals.effective_cost)} of total</div>
          </Figure>
        ))}
      </section>
      <Rates report={report} onRate={(side, text) => keepInAddress({ [`${side}_rate`]: text })} />
      <Chart report={report} asked={asked} />
      <Breakdown report={report} groupBy={groupBy} />
      <DisclosureCard title="Daily totals · counts and costs" open={daily} onToggle={setDaily}>
        <div className="max-h-[28rem] overflow-auto">
          <table id="usage-daily" className="w-full border-collapse text-sm tabular-nums">
            <thead><tr className="border-b border-border text-left"><th scope="col" className="px-2 py-2">Date</th>{COLUMNS.map(([key, label]) => <th key={key} scope="col" className="px-2 py-2 text-right">{label}</th>)}</tr></thead>
            <tbody>{report.daily.map((row) => (
              <tr key={row.date} className="border-b border-border last:border-0"><th scope="row" className="px-2 py-2 text-left">{row.date}</th>
                {COLUMNS.map(([key]) => <td key={key} className="px-2 py-2 text-right">{written(key, row[key])}</td>)}</tr>
            ))}</tbody>
          </table>
        </div>
      </DisclosureCard>
      <Notes report={report} />
    </div>
  );
}

/**
 * Usage: the caller's scoped token totals and recorded or estimated costs, with a filter rail beside
 * them. Filters, rates, the breakdown and the chart's view stay in the address; changing a rate, the
 * breakdown or the chart asks nothing of the server.
 */
export function Usage() {
  const search = useAddress();
  const asked = useMemo(() => new URLSearchParams(search), [search]);
  const shell = useQuery(shellQuery(location.pathname));
  const zone = zoneOf(shell.data?.preferences ?? {});
  const query = usageQuery(search, zone);
  const answer = useQuery({ ...usageReportQuery(query), enabled: !shell.isPending, placeholderData: keepPreviousData });
  const report = useMemo(() => answer.data && priced(answer.data, rateOf(asked.get('input_rate'), answer.data.mock_pricing.input_rate),
    rateOf(asked.get('output_rate'), answer.data.mock_pricing.output_rate)), [answer.data, asked]);
  const apply = (draft: Record<string, string>) => {
    const kept = Object.fromEntries([...asked.entries()].filter(([key]) => !(FILTERS as readonly string[]).includes(key)));
    setAddress({ ...kept, ...Object.fromEntries(FILTERS.map((key) => [key, draft[key] ?? ''])) });
  };
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <PageHeader title="Usage" />
      {answer.isError && (
        <Alert tone="danger" title="The report could not be loaded.">
          <span id="usage-error">{answer.error instanceof ApiError ? answer.error.message : 'Try again.'}</span>{' '}
          <a href="/usage" className="text-highlight underline">Clear filters</a>
        </Alert>
      )}
      {report ? (
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[18.5rem_minmax(0,1fr)]" id="usage-report">
          <Filters report={report} onApply={apply} />
          <Dashboard report={report} asked={asked} />
        </div>
      ) : !answer.isError && <Skeleton className="h-96" />}
    </div>
  );
}
