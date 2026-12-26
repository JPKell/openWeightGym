import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Badge, Button, Card, Input, PageHeader, Skeleton, StatTile } from '@jpkell/ui';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { shellQuery } from '../api';
import { Labelled } from '../components/Labelled';
import { ChoicePills } from '../components/links';
import { NativeSelect } from '../components/NativeSelect';
import { Sub, Td } from '../components/Table';
import { keepInAddress, useAddress } from '../hooks/address';
import { formatInstant } from '../time';
import { number } from './benchmarks/format';
import { More } from './settings/SettingField';
import {
  COLUMNS, columnsOf, evidenceViews, filterRecords, samplesCsv, shownFields, viewKey,
  type Briefing, type Columns, type Detail, type Outcome, type Record_, type RunPayload, type Sample,
} from './benchmark-run/run';

const tokens = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value).toLocaleString('en-US') : '—';
const json = (value: unknown) => JSON.stringify(value, null, 2);
const STATE_TONES: Record<string, 'success' | 'danger' | 'neutral'> = { completed: 'success', failed: 'danger' };
const OUTCOMES: Outcome[] = ['all', 'pass', 'fail', 'ungraded', 'unscored', 'regression'];

/** The run's page address (`/benchmarks/run/ID`) with the API it reads. */
export const runQueryOptions = (id: string, baseline: string) => ({
  queryKey: ['benchmark-run', id, baseline] as const,
  queryFn: () => apiFetch<RunPayload>(`/api/v1/benchmarks/run/${encodeURIComponent(id)}${baseline ? `?baseline=${encodeURIComponent(baseline)}` : ''}`),
});

/** A short message that goes after a few seconds (copied, exported). */
function useFeedback(): [string, (text: string) => void] {
  const [text, setText] = useState('');
  const timer = useRef<number | undefined>(undefined);
  return [text, (next: string) => { window.clearTimeout(timer.current); setText(next); timer.current = window.setTimeout(() => setText(''), 5000); }];
}

/** The saved measurements across the recorded budgets as a line, missing values breaking it. */
export function BudgetChart({ briefing }: { briefing: Briefing }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  useEffect(() => {
    if (!box.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(270, entry.contentRect.width)));
    observer.observe(box.current);
    return () => observer.disconnect();
  }, []);
  const { chart: points, chart_unit: unit, chart_label: label } = briefing;
  const format = (value: number | null) => value == null || !Number.isFinite(value) ? '—'
    : unit === 's' && value > 0 && value < 1 ? (value < 0.001 ? '<0.001' : value.toFixed(3)) : value.toLocaleString('en-US', { maximumFractionDigits: 1 });
  if (!points.length) return <div ref={box}><p className="m-0 p-3 text-text-muted">No chart measurements recorded.</p></div>;
  const finite = points.map((point) => point.value).filter((value): value is number => value != null && Number.isFinite(value));
  const max = unit === '%' ? Math.max(100, ...finite) : Math.max(1, ...finite) * 1.12;
  const x = (index: number) => points.length === 1 ? (width + 35) / 2 : 55 + index * (width - 85) / (points.length - 1);
  const y = (value: number) => 170 - value / max * 136;
  const segments: string[][] = [[]];
  points.forEach((point, index) => {
    if (point.value != null && Number.isFinite(point.value)) segments[segments.length - 1].push(`${x(index)},${y(point.value)}`);
    else if (segments[segments.length - 1].length) segments.push([]);
  });
  const every = Math.max(1, Math.ceil(points.length / 5));
  return (
    <div ref={box} role="img" data-budget-chart aria-label={`${label}. ${points.map((point) => `${point.budget} tokens: ${format(point.value)} ${unit}`).join('; ')}`}>
      <svg viewBox={`0 0 ${width} 208`} className="w-full text-xs" aria-hidden="true">
        {[0, 1, 2, 3, 4].map((step) => (
          <g key={step}>
            <line x1={44} x2={width - 20} y1={170 - step * 34} y2={170 - step * 34} className="stroke-border" />
            <text x={36} y={174 - step * 34} textAnchor="end" className="fill-text-muted">{format(max * step / 4)}</text>
          </g>
        ))}
        {segments.filter((segment) => segment.length).map((segment, index) => <polyline key={index} points={segment.join(' ')} className="fill-none stroke-highlight stroke-2" />)}
        {points.map((point, index) => (
          <g key={point.budget}>
            {point.value != null && Number.isFinite(point.value) && <>
              <circle cx={x(index)} cy={y(point.value)} r={4} className="fill-highlight"><title>{`${point.budget.toLocaleString('en-US')} tokens: ${format(point.value)} ${unit}`}</title></circle>
              {points.length <= 6 && <text x={x(index)} y={y(point.value) - 12} textAnchor="middle" className="fill-text">{format(point.value)}</text>}
            </>}
            {(index === points.length - 1 || index % every === 0) && <text x={x(index)} y={198} textAnchor="middle" className="fill-text-muted">
              {point.budget >= 1024 ? `${+(point.budget / 1024).toFixed(1)}K` : point.budget}</text>}
          </g>
        ))}
      </svg>
    </div>
  );
}

/** One name and value in the run passport. */
const Fact = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex justify-between gap-3 border-b border-border py-1 last:border-0">
    <dt className="text-text-muted">{label}</dt><dd className="m-0 text-right break-all">{children}</dd>
  </div>
);

/** A block of saved text or JSON, kept as it was. */
const Kept = ({ children }: { children: ReactNode }) => (
  <pre className="m-0 max-h-96 overflow-auto rounded-md border border-border bg-surface-sunken p-2 text-xs whitespace-pre-wrap" tabIndex={0}>{children}</pre>
);

/** The check table of a graded case: each field, whether it passed, and what was expected and given. */
function Checks({ checks }: { checks: Record<string, unknown>[] }) {
  return (
    <div className="overflow-x-auto"><table className="w-full border-collapse text-sm">
      <caption className="sr-only">Expected and actual values for each field</caption>
      <thead><tr className="border-b border-border text-left">{['Field', 'Check', 'Expected', 'Actual'].map((name) => <th key={name} scope="col" className="px-2 py-1">{name}</th>)}</tr></thead>
      <tbody>{checks.map((check, index) => (
        <tr key={index} className="border-b border-border">
          <th scope="row" className="px-2 py-1 text-left font-normal" data-field>{String(check.field ?? 'Check')}</th>
          <Td><span data-result><Badge tone={check.passed === true ? 'success' : check.passed === false ? 'danger' : 'neutral'}>{check.passed === true ? 'Pass' : check.passed === false ? 'Fail' : 'Not recorded'}</Badge></span></Td>
          <Td><code data-expected>{'expected' in check ? JSON.stringify(check.expected) : 'Not recorded'}</code></Td>
          <Td><code data-actual>{'actual' in check ? JSON.stringify(check.actual) : 'Not recorded'}</code></Td>
        </tr>
      ))}</tbody>
    </table></div>
  );
}

/** One view of a sample's evidence (the Jinja `sample_evidence` sections). */
function EvidenceView({ sample, view }: { sample: Sample; view: string }) {
  const evidence = sample.evidence ?? {};
  const answer = sample.evidence ? evidence.answer as string | undefined : sample.output;
  const checks = (evidence.checks as Record<string, unknown>[] | undefined) ?? [];
  switch (view) {
    case 'Embedding receipt': return <Kept>{json(sample.evidence)}</Kept>;
    case 'Exact rendered input': return sample.evidence
      ? <><Kept>{String(evidence.prompt ?? 'Probe unavailable before input preparation.')}</Kept><Sub>Token digest: {String(evidence.prompt_tokens_sha256 ?? 'unavailable')}</Sub></>
      : <p className="m-0 text-sm text-text-muted">This probe did not save rendered input.</p>;
    case 'Graded final answer': return answer ? <Kept>{answer}</Kept> : checks.length
      ? <><p className="m-0 mb-2 text-sm text-text-muted">This model returns labels rather than text. The graded labels:</p><Kept>{checks.map((check) => `${String(check.name)}: ${String(check.actual)}`).join('\n')}</Kept></>
      : <p className="m-0 text-sm text-text-muted">No answer text was recorded. Raw output keeps the model's response.</p>;
    case 'Checks and answer key': return <div className="flex flex-col gap-2"><Checks checks={checks} />
      <More summary="Recorded checks JSON"><Kept>{json(checks)}</Kept></More><Kept>{json(evidence.case)}</Kept></div>;
    case 'Native conversation response': return (
      <div className="flex flex-col gap-2">
        <p className="m-0 text-sm text-text-muted">Server-parsed assistant text, reasoning and calls; no model-generated tool or code is executed by this probe.</p>
        <Kept>{json(evidence.native_message)}</Kept>
        <h3 className="m-0 text-sm font-semibold">Native usage and timings</h3>
        <Kept>{json(evidence.native_usage ?? {})}</Kept><Kept>{json(evidence.native_timings ?? {})}</Kept>
        {!!evidence.response_format && <><h3 className="m-0 text-sm font-semibold">Requested response format</h3><Kept>{json(evidence.response_format)}</Kept></>}
        {!!evidence.native_error && <p className="m-0 text-warning">Unavailable at {String(evidence.unavailable_stage)}: {String(evidence.native_error)}</p>}
      </div>);
    case 'Tool conversation and actual responses': return (
      <div className="flex flex-col gap-2">
        <p className="m-0 text-sm text-text-muted">Tokens and request/load durations above sum every turn. Each turn below keeps its exact native input, output, token counts and tool responses.</p>
        <Kept>{json(evidence.conversation)}</Kept><Kept>{json(evidence.tool_exchanges)}</Kept>
      </div>);
    case 'Server log': return <Kept>{sample.log}</Kept>;
    case 'Measurements': return <Kept>{json(sample.values)}</Kept>;
    default: return <Kept>{sample.output}</Kept>;
  }
}

/** Results by category: tool use's accuracy and completion, or quality's checks by input size (and retrieval's positions). */
function Breakdown({ detail }: { detail: Detail }) {
  const groups = detail.breakdown;
  const n = (value: unknown) => number(value);
  if (detail.transport === 'native chat completions with function calls') return (
    <>
      <h3 className="m-0 mb-2 text-sm font-semibold">Tool results by category</h3>
      <div className="overflow-x-auto"><table className="w-full border-collapse text-sm">
        <thead><tr className="border-b border-border text-left">{['Category', 'Selection', 'Arguments', 'Completed tasks', 'Recovery', 'Executed / recorded', 'Unsupported'].map((name) => <th key={name} scope="col" className="px-2 py-1">{name}</th>)}</tr></thead>
        <tbody>{groups.map((group, index) => <tr key={index} className="border-b border-border">
          <Td>{String(group.category)}</Td><Td>{n(group.selection_accuracy)}</Td><Td>{n(group.argument_accuracy)}</Td><Td>{n(group.task_completion)}</Td>
          <Td>{n(group.recovery_accuracy)}</Td><Td>{String(group.available_cases)} / {String(group.cases)}</Td><Td>{String(group.unsupported_cases)}</Td></tr>)}</tbody>
      </table></div>
      <p className="m-0 mt-2 text-sm text-text-muted">Accuracy and completion values are percentages. Unsupported configurations receive no score. Input/output tokens and load/request durations sum all turns in a case; they include repeated history. Every turn's input and counts are retained below.</p>
    </>
  );
  const retrieval = ['retrieval-v2', 'retrieval-v3'].includes(detail.dataset);
  const unsupported = Number(detail.metrics.unsupported_cases ?? 0) > 0;
  return (
    <>
      <h3 className="m-0 mb-2 text-sm font-semibold">Results by input size and category</h3>
      <div className="overflow-x-auto"><table className="w-full border-collapse text-sm">
        <thead><tr className="border-b border-border text-left">
          {['Input budget', 'Category', 'Correct checks', 'All-correct cases', 'Executed / recorded', ...(unsupported ? ['Unsupported'] : []),
            ...(retrieval ? ['Invented / absent', 'Start', 'Middle', 'End'] : [])].map((name) => <th key={name} scope="col" className="px-2 py-1">{name}</th>)}
        </tr></thead>
        <tbody>{groups.map((group, index) => <tr key={index} className="border-b border-border">
          <Td>{group.input_tokens ? n(group.input_tokens) : 'Unpadded'}</Td><Td>{String(group.category)}</Td>
          <Td>{n(group.accuracy)}{typeof group.accuracy === 'number' ? '%' : ''}</Td>
          <Td>{String(group.passed_cases ?? 0)} / {String(group.cases)}</Td><Td>{String(group.available_cases)} / {String(group.cases)}</Td>
          {unsupported && <Td>{String(group.unsupported_cases ?? 0)} / {String(group.cases)}</Td>}
          {retrieval && <><Td>{String(group.invented_fields ?? 0)} / {String(group.absent_fields ?? 0)} ({n(group.invention)}%)</Td>
            {['start', 'middle', 'end'].map((region) => <Td key={region}>{n(group[`${region}_accuracy`])}%</Td>)}</>}
        </tr>)}</tbody>
      </table></div>
      {retrieval && <p className="m-0 mt-2 text-sm text-text-muted">Start, middle and end show field accuracy by supporting evidence block: the first, three interior and last blocks. Combined fields may count in several positions; absent fields have no position. Exact token offsets are kept with each sample. Invention counts non-null values supplied for absent fields; missing answers receive no null credit. Each native gap reuses the archive prefix and includes only what fits.</p>}
    </>
  );
}

/** Classifier accuracy and calibration: the saved quality figures and probability bins. */
function Calibration({ metrics }: { metrics: Record<string, unknown> }) {
  const bins = (metrics.reliability_bins as { lower: number; upper: number; count: number; confidence_sum: number; correct: number }[] | undefined) ?? [];
  const four = (value: unknown) => typeof value === 'number' ? String(Math.round(value * 10000) / 10000) : '—';
  return (
    <Card title="Classifier accuracy and calibration">
      <div className="flex flex-col gap-3">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">{[['accuracy', 'Accuracy'], ['macro_f1', 'Macro-F1'], ['brier', 'Brier score'], ['ece', 'Calibration error']].map(([key, label]) =>
          <StatTile key={key} label={label} value={four(metrics[key])} />)}</div>
        <p className="m-0 text-sm text-text-muted">Saved probability bins compare mean confidence with observed accuracy. These probabilities are not calibrated for your data.</p>
        <div className="overflow-x-auto"><table className="w-full border-collapse text-sm">
          <caption className="sr-only">Saved reliability bins</caption>
          <thead><tr className="border-b border-border text-left">{['Confidence range', 'Questions', 'Mean confidence', 'Observed accuracy'].map((name) => <th key={name} scope="col" className="px-2 py-1">{name}</th>)}</tr></thead>
          <tbody>
            {bins.map((bin, index) => <tr key={index} className="border-b border-border">
              <th scope="row" className="px-2 py-1 text-left">{Math.trunc(100 * bin.lower)}–{Math.trunc(100 * bin.upper)}%</th><Td>{bin.count}</Td>
              <Td>{bin.count ? `${Math.round(1000 * bin.confidence_sum / bin.count) / 10}%` : '—'}</Td><Td>{bin.count ? `${Math.round(1000 * bin.correct / bin.count) / 10}%` : '—'}</Td></tr>)}
            {!bins.length && <tr><td colSpan={4} className="px-2 py-3 text-text-muted">No calibration bins have been saved.</td></tr>}
          </tbody>
        </table></div>
      </div>
    </Card>
  );
}

/** Case regressions: this run's frozen cases against a chosen completed run of the same benchmark (`baseline` in the address). */
function Regressions({ data, baseline, zone }: { data: RunPayload; baseline: string; zone: (at: string | null) => string }) {
  const [chosen, setChosen] = useState(baseline);
  useEffect(() => setChosen(baseline), [baseline]);
  const { regression } = data;
  return (
    <Card title="Case regressions">
      <div id="benchmark-regressions" className="flex flex-col gap-3">
        <p className="m-0 text-sm text-text-muted">Compare matching frozen cases.</p>
        <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => { event.preventDefault(); if (chosen) keepInAddress({ baseline: chosen }); }}>
          <Labelled id="case-baseline" label="Baseline run" className="min-w-0 flex-1 sm:min-w-64">
            <NativeSelect id="case-baseline" required value={chosen} onChange={(event) => setChosen(event.target.value)}
              choices={[{ value: '', label: 'Choose a completed run' }, ...data.baselines.map((run) => ({ value: run.id, label: `${run.model} · ${zone(run.created)} · version ${run.version} · ${run.id}` }))]} />
          </Labelled>
          <Button type="submit">Compare cases</Button>
        </form>
        <p className="m-0 text-sm text-text-muted">Compare matching frozen cases under the same dataset, protocol and grader. Missing, unsupported and unavailable cases are reported separately. A changed model fingerprint is allowed so you can compare model or settings changes.</p>
        {data.regression_error && <p role="alert" className="m-0 text-danger">{data.regression_error}</p>}
        {regression && <>
          {regression.warnings.map((warning) => <p key={warning} className="m-0 text-warning">{warning}</p>)}
          <p className="m-0 flex flex-wrap gap-2">{Object.entries(regression.counts).map(([status, count]) =>
            <Badge key={status} tone={status === 'new failure' ? 'danger' : status === 'improved' ? 'success' : 'neutral'}>{status}: {count}</Badge>)}</p>
          <div className="overflow-x-auto"><table className="w-full border-collapse text-sm" aria-label="Case regression comparison">
            <thead><tr className="border-b border-border text-left">{['Case', 'Baseline', 'This run', 'Change', 'Newly failing checks / reason'].map((name) => <th key={name} scope="col" className="px-2 py-1">{name}</th>)}</tr></thead>
            <tbody>{regression.rows.map((row) => <tr key={row.case} className="border-b border-border align-top">
              <th scope="row" className="px-2 py-1 text-left break-words">{row.case}</th><Td>{row.baseline}</Td><Td>{row.current}</Td><Td>{row.status}</Td>
              <Td className="break-words">{row.newly_failing_checks.join(', ')}{row.reason ?? ''}</Td></tr>)}</tbody>
          </table></div>
        </>}
      </div>
    </Card>
  );
}

/**
 * A benchmark run (`/benchmarks/run/ID`): its saved score and verdict, the run passport, the budget chart, what is worth
 * attention, case regressions against a baseline, results by category, every sample's measurements (searched, filtered,
 * sorted, column sets, CSV) and its evidence, and the recorded settings and log. The address holds the baseline, the
 * sample filters (`find`, `outcome`, `budget`), the column set and the order; `#sample-N` opens that sample's evidence.
 */
export function BenchmarkRun() {
  const id = decodeURIComponent(location.pathname.split('/').pop() ?? '');
  const search = useAddress();
  const asked = new URLSearchParams(search);
  const baseline = asked.get('baseline') ?? '';
  const shell = useQuery(shellQuery(location.pathname)).data;
  const preferences = shell?.preferences ?? {};
  const identity = shell?.person?.identity ?? '';
  const result = useQuery(runQueryOptions(id, baseline));
  const zone = (at: string | null) => formatInstant(at, preferences);
  const data = result.data;
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={data?.detail.model ?? 'Run details'} />
      {result.isError && <Alert tone="danger" title={result.error instanceof ApiError ? result.error.message : 'This run is not available.'} />}
      {!data ? !result.isError && <Skeleton className="h-96" /> : <Run data={data} asked={asked} zone={zone} identity={identity} />}
    </div>
  );
}

function Run({ data, asked, zone, identity }: { data: RunPayload; asked: URLSearchParams; zone: (at: string | null) => string; identity: string }) {
  const { detail, briefing } = data;
  const [feedback, notify] = useFeedback();
  const fields = columnsOf(briefing.embedding, detail.has_plan, briefing.cpu);
  const find = asked.get('find') ?? '';
  const outcomeAsked = asked.get('outcome') as Outcome | null;
  const outcome: Outcome = outcomeAsked && OUTCOMES.includes(outcomeAsked) ? outcomeAsked : 'all';
  const budget = asked.get('budget') ?? 'all';
  const columnsAsked = asked.get('columns') as Columns | null;
  const columns: Columns = columnsAsked && COLUMNS.includes(columnsAsked) ? columnsAsked : 'results';
  const orderAsked = asked.get('order') ?? '';
  const order = fields.some((field) => field.field === orderAsked.replace(/^-/, '')) ? orderAsked : '';
  const shown = shownFields(columns, briefing.embedding);
  const visibleFields = fields.filter((field) => !shown || shown.has(field.field));
  const records: Record_[] = useMemo(() => briefing.rows.map((row, index) => ({ ...row, values: detail.samples[index]?.values ?? {} })), [briefing.rows, detail.samples]);
  const changes = useMemo(() => new Map((data.regression?.rows ?? []).map((row) => [row.case, row.status])), [data.regression]);
  const filtered = filterRecords(records, { find, outcome, budget, order }, changes);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const selected = filtered.find((record) => record.index === selectedIndex) ?? filtered[0] ?? null;
  const position = selected ? filtered.indexOf(selected) : -1;
  const sample = selected ? detail.samples[selected.index - 1] : null;
  const views = sample ? evidenceViews(sample, briefing.embedding) : [];
  const key = viewKey(identity, detail.id);
  const [view, setView] = useState(() => { try { return sessionStorage.getItem(key) ?? ''; } catch { return ''; } });
  const shownView = views.includes(view) ? view : (views.includes(briefing.embedding ? 'Embedding receipt' : 'Graded final answer') ? (briefing.embedding ? 'Embedding receipt' : 'Graded final answer') : views[0]);
  const evidence = useRef<HTMLDivElement>(null);
  const samplesPanel = useRef<HTMLDivElement>(null);

  // `#sample-N` opens that sample's evidence, clearing filters that hide it.
  useEffect(() => {
    const open = () => {
      const match = /^#sample-(\d+)/.exec(location.hash);
      if (!match) return;
      const index = Number(match[1]);
      if (!records.some((record) => record.index === index)) return;
      if (!filterRecords(records, { find, outcome, budget, order }, changes).some((record) => record.index === index))
        keepInAddress({ find: null, outcome: null, budget: null });
      setSelectedIndex(index);
    };
    open();
    window.addEventListener('hashchange', open);
    return () => window.removeEventListener('hashchange', open);
  }, [records]); // eslint-disable-line react-hooks/exhaustive-deps

  const filter = (values: Record<string, string | null>) => keepInAddress(values, { outcome: 'all', budget: 'all', columns: 'results' });
  const choose = (record: Record_) => { setSelectedIndex(record.index); history.replaceState(history.state, '', `${location.pathname}${location.search}#sample-${record.index}`); };
  const copy = async (text: string) => {
    if (!text.trim()) { notify('This section has nothing to copy.'); return; }
    try { await navigator.clipboard.writeText(text); notify('Copied.'); } catch { notify('Clipboard unavailable. Select the evidence to copy it.'); }
  };
  const exportCsv = () => {
    const url = URL.createObjectURL(new Blob([samplesCsv(filtered, records)], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a'); link.href = url; link.download = 'benchmark-samples.csv'; link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    notify(`${filtered.length} filtered samples exported.`);
  };
  const inspect = (asked: Outcome) => {
    filter({ find: null, budget: null, outcome: asked, ...(briefing.quality ? {} : { columns: 'timing' }) });
    samplesPanel.current?.scrollIntoView?.({ block: 'start' });
    document.getElementById('outcome')?.focus({ preventScroll: true });
  };
  const sort = (field: string) => {
    const current = order.replace(/^-/, '') || 'id', ascending = !order.startsWith('-');
    const next = current === field ? (ascending ? `-${field}` : field) : field;
    keepInAddress({ order: next === 'id' ? null : next });
  };
  const cell = (record: Record_, field: string): ReactNode => {
    const values = record.values;
    const noAnswer = !!values.unsupported || !values.success;
    switch (field) {
      case 'id': return <><a href={`#sample-${record.index}`} onClick={(event) => { event.preventDefault(); choose(record); }}>{record.id}</a>{record.category && <Sub>{record.category}</Sub>}</>;
      case 'context_tokens': return tokens(values.context_tokens);
      case 'state': return values.unsupported ? 'unsupported' : values.success ? 'ok' : 'unavailable';
      case 'answer': return noAnswer ? '—' : record.state === 'passed' ? 'pass' : record.state === 'ungraded' ? 'not graded' : 'fail';
      case 'checks': return noAnswer ? '—' : `${String(values.correct ?? 0)} / ${String(values.checks ?? 0)}`;
      case 'input_tokens': case 'output_tokens': case 'embedding_dimensions': return tokens(values[field]);
      case 'ttft_seconds': case 'request_seconds': case 'load_seconds': return number(values[field], 's');
      case 'peak_ram_mib': return number(record.cpu_ram);
      default: return number(values[field]);
    }
  };
  const currentOrder = order.replace(/^-/, '') || 'id';
  const budgets = briefing.chart.map((point) => point.budget);
  const quality = briefing.quality;

  return (
    <div id="benchmark-run" className="flex flex-col gap-4" data-run-briefing>
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={STATE_TONES[detail.state] ?? 'neutral'}>{detail.state[0].toUpperCase() + detail.state.slice(1)}</Badge>
        <strong>{briefing.name}</strong>
        <span className="text-sm text-text-muted">Benchmark version {detail.version} · {detail.location || 'historical location'} · {zone(detail.created)}</span>
      </div>
      {detail.retired && <p className="m-0 text-sm text-text-muted">Removed model · saved evidence remains available.</p>}
      {detail.settings_changed && <p className="m-0 text-sm text-text-muted"><strong>Settings changed.</strong> This saved result remains available for its recorded configuration{detail.context_size ? ` (configured context: ${detail.context_size} tokens)` : ''}. It has not been rerun.</p>}
      {detail.model_at_run && detail.model_at_run !== detail.model && <p className="m-0 text-sm text-text-muted">Recorded model name: <code>{detail.model_at_run}</code>. Current name: <code>{detail.model}</code>.</p>}
      {detail.version !== detail.latest_version && <Alert tone="warning" title={`Made under version ${detail.version} of this benchmark, which is now at version ${detail.latest_version}. Rerun it to compare with newer results.`} />}
      {detail.rerun.length > 0 && <Alert tone="info" title={`Rerun recommended: ${detail.rerun.join(', ')}. This record retains its original configuration and environment.`} />}

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(18rem,1fr)]">
        <div className="flex min-w-0 flex-col gap-4">
          <section id="summary" aria-label="Run overview" className="flex flex-col gap-3">
            <div className="rounded-md border border-border bg-surface p-4">
              <span className="text-xs font-semibold tracking-wide text-text-muted uppercase">The result</span>
              <p className="m-0 mt-2 text-xl font-semibold">{briefing.summary}</p>
              <p className="m-0 mt-2 text-text-muted">{briefing.counts.executed} of {detail.samples_count} recorded attempts executed successfully.{quality && ` ${briefing.counts.passed} passed every check.`} The score uses this run's configured formula.</p>
            </div>
            <div role="group" aria-label="Run headline measurements" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <div><StatTile label="Saved score" value={<span id="run-score">{number(detail.score)}</span>} /><Sub>{briefing.unit} · formula: {detail.formula}</Sub></div>
              <div><StatTile label={quality ? 'All-correct cases' : 'Successful probes'} value={quality ? `${briefing.counts.passed} / ${briefing.counts.executed}` : `${briefing.counts.executed} / ${detail.samples_count}`} />
                <Sub>{quality ? 'among executed cases' : 'received a complete response'}</Sub></div>
              <div><StatTile label="Recorded samples" value={`${detail.samples_count}${briefing.planned ? ` / ${briefing.planned}` : ''}`} />
                <Sub>{briefing.counts.unsupported} unsupported · {briefing.counts.unavailable} unavailable</Sub></div>
              <div><StatTile label={briefing.timing_label} value={number(briefing.timing_value, 's')} /><Sub>{briefing.timing_note}</Sub></div>
            </div>
          </section>
          <Card title={briefing.chart_title}>
            <div id="chart-panel" className="flex flex-col gap-2">
              <p className="m-0 text-sm text-text-muted">{briefing.chart_budget_label}</p>
              <div className="flex flex-wrap justify-between gap-2 text-sm"><span>{briefing.chart_label} ({briefing.chart_unit})</span><span className="text-text-muted">From saved samples</span></div>
              <BudgetChart briefing={briefing} />
              <p className="m-0 text-sm text-text-muted">{briefing.chart_note}</p>
            </div>
          </Card>
          <Card title="Worth your attention">
            <div id="findings-panel" className="flex flex-col gap-3">
              <p className="m-0 text-sm text-text-muted">A short route to the evidence.</p>
              <div className="flex gap-3"><span className="font-semibold text-text-muted">01</span><div>
                <strong>{quality ? `${briefing.counts.failed} cases contain failed checks` : `${briefing.counts.executed} successful probes retained`}</strong>
                <p className="m-0 mb-1 text-sm text-text-muted">{quality ? `Inspect the answer and individual checks before drawing a conclusion.${briefing.counts.ungraded ? ` ${briefing.counts.ungraded} executed cases have no saved pass/fail grade.` : ''}`
                  : 'Compare measurements at the same input size and context capacity. Startup and request timing remain separate.'}</p>
                <Button variant="ghost" data-inspect={quality ? 'fail' : 'all'} onClick={() => inspect(quality ? 'fail' : 'all')}>{quality ? 'Inspect failing cases' : 'Inspect measurements'} →</Button>
              </div></div>
              <div className="flex gap-3"><span className="font-semibold text-text-muted">02</span><div>
                <strong>{briefing.counts.unsupported + briefing.counts.unavailable} attempts have no successful response</strong>
                <p className="m-0 mb-1 text-sm text-text-muted">{briefing.counts.unsupported} unsupported configurations; {briefing.counts.unavailable} requests unavailable. These remain separate from failed answer checks.</p>
                <Button variant="ghost" data-inspect="unscored" onClick={() => inspect('unscored')}>Review unscored samples →</Button>
              </div></div>
              <More summary="How this result is calculated">
                <p className="m-0">Saved score formula: <code>{detail.formula}</code>. This page displays the saved score without recalculating it.</p>
                <p className="m-0 mt-2">{briefing.method || 'The sample measurements and recorded protocol are retained below.'}</p>
              </More>
            </div>
          </Card>
        </div>
        <aside id="run-passport" aria-label="Run passport">
          <Card title="Run passport">
            <div className="flex flex-col gap-3">
              <p className="m-0 text-sm text-text-muted">The configuration behind this result.</p>
              <dl className="m-0 text-sm">
                <Fact label="Run">{detail.id}</Fact><Fact label="Node">{detail.location || 'historical location'}</Fact>
                <Fact label="Host">{String((detail.environment.machine as Record<string, unknown> | undefined)?.host ?? '') || 'Not recorded'}</Fact>
                <Fact label="Engine">{String(detail.environment.engine ?? '') || 'Not recorded'}</Fact>
                <Fact label="Build">{String(detail.environment.engine_hash ?? '').slice(0, 12) || 'Not recorded'}</Fact>
                <Fact label="Configured context">{tokens(detail.context_size)}</Fact>
                <Fact label="Reason">{detail.reason || 'Not recorded'}</Fact><Fact label="Started by">{detail.user || 'Not recorded'}</Fact>
                {detail.started && <Fact label="Started">{zone(detail.started)}</Fact>}{detail.ended && <Fact label="Finished">{zone(detail.ended)}</Fact>}
              </dl>
              <div><Sub>Model fingerprint</Sub>{detail.fingerprint
                ? <><a href={`/fingerprints?start=${encodeURIComponent(detail.fingerprint)}`}><code className="break-all">{detail.fingerprint}</code></a>
                  <div className="mt-2"><Button onClick={() => void copy(detail.fingerprint)}>Copy fingerprint</Button></div></>
                : <span className="text-sm text-text-muted">Not recorded</span>}</div>
              <nav aria-label="Run sections" className="flex flex-col gap-1 text-sm">
                <a href="#summary">01 Overview</a>{detail.breakdown.length > 0 && <a href="#breakdown">02 Category results</a>}
                <a href="#samples-panel">03 Sample measurements</a><a href="#evidence-panel">04 Sample evidence</a><a href="#provenance">05 Settings & logs</a>
              </nav>
            </div>
          </Card>
        </aside>
      </div>

      {detail.has_plan && <Regressions data={data} baseline={asked.get('baseline') ?? ''} zone={zone} />}
      {briefing.classifier && briefing.quality && <Calibration metrics={detail.metrics} />}
      {detail.breakdown.length > 0 && <Card title="Results by category"><div id="breakdown"><Breakdown detail={detail} /></div></Card>}

      <Card title="Sample measurements" actions={<span className="text-sm text-text-muted" id="visible-count" role="status" aria-live="polite">{filtered.length} of {records.length} samples</span>}>
        <div ref={samplesPanel} id="samples-panel" className="flex scroll-mt-4 flex-col gap-3">
          <p className="m-0 text-sm text-text-muted">Select a sample to read its exact input, answer and checks.</p>
          <div className="grid grid-cols-[minmax(0,1fr)] items-end gap-2 sm:grid-cols-[minmax(0,2fr)_1fr_1fr_auto]">
            <Labelled id="sample-search" label="Search samples">
              <Input id="sample-search" type="search" placeholder="Find a sample, case or category…" value={find} onChange={(event) => filter({ find: event.target.value })} />
            </Labelled>
            <Labelled id="outcome" label="Filter outcome">
              <NativeSelect id="outcome" value={outcome} onChange={(event) => filter({ outcome: event.target.value })} choices={[
                { value: 'all', label: 'All outcomes' }, { value: 'pass', label: quality ? 'Passed' : 'Available' },
                ...(quality ? [{ value: 'fail', label: 'Failed checks' }, { value: 'ungraded', label: 'Not graded' }] : []),
                { value: 'unscored', label: 'Unsupported / unavailable' }, ...(data.regression ? [{ value: 'regression', label: 'New failures' }] : [])]} />
            </Labelled>
            <Labelled id="budget" label="Filter input budget">
              <NativeSelect id="budget" value={budget} onChange={(event) => filter({ budget: event.target.value })}
                choices={[{ value: 'all', label: 'All input budgets' }, ...budgets.map((value) => ({ value: String(value), label: `${tokens(value)} tokens` }))]} />
            </Labelled>
            <Button id="clear-filters" onClick={() => filter({ find: null, outcome: null, budget: null })}>Reset</Button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <ChoicePills label="Measurement columns" value={columns} onChange={(value) => filter({ columns: value })}
              items={([['Results', 'results'], ['Timing & speed', 'timing'], ['Memory', 'memory'], ['All measurements', 'all']] as const).map(([label, value]) => ({ label, value, data: { columns: value } }))} />
            <Button variant="ghost" className="ml-auto" id="export-samples" disabled={!filtered.length} onClick={exportCsv}>Export filtered CSV ↓</Button>
          </div>
          <div className="max-h-[32rem] overflow-auto rounded-md border border-border" tabIndex={0} role="region" aria-label="Sample measurements">
            <table id="sample-table" className="w-full border-collapse text-sm">
              <caption className="sr-only">Saved sample measurements. Select a sample to inspect its evidence.</caption>
              <thead className="sticky top-0 z-10 bg-surface"><tr className="border-b border-border text-left">
                {visibleFields.map((field) => (
                  <th key={field.field} scope="col" className="px-2 py-2 whitespace-nowrap"
                    aria-sort={currentOrder === field.field ? (order.startsWith('-') ? 'descending' : 'ascending') : undefined}>
                    <button type="button" className="font-semibold" data-run-sort={field.field} onClick={() => sort(field.field)}>{field.title} ↕</button>
                  </th>
                ))}
              </tr></thead>
              <tbody>
                {filtered.map((record) => (
                  <tr key={record.index} data-sample-row={record.index} data-outcome={record.state} aria-selected={record === selected}
                    className={`cursor-pointer border-b border-border ${record === selected ? 'bg-highlight-soft' : 'hover:bg-surface-sunken'}`} onClick={() => choose(record)}>
                    {visibleFields.map((field) => <Td key={field.field}>{cell(record, field.field)}</Td>)}
                  </tr>
                ))}
                {!filtered.length && <tr><td colSpan={visibleFields.length} className="px-2 py-4 text-text-muted">{records.length
                  ? 'No matching samples. Reset filters to see all saved evidence.' : 'No samples recorded for this run.'}</td></tr>}
              </tbody>
            </table>
          </div>
          <p className="m-0 text-sm text-text-muted">{briefing.embedding ? 'Context is allocated capacity. Input tokens form one pooled vector.' : 'Context is allocated capacity; input and output are actual token counts.'}</p>
        </div>
      </Card>

      <section id="evidence-panel" aria-label="Sample evidence" className="flex scroll-mt-4 flex-col gap-3">
        <h2 className="m-0 text-lg font-semibold">Sample evidence</h2>
        {!selected || !sample ? <p className="m-0 text-text-muted" data-evidence-empty>No sample selected. Choose a sample from the measurements.</p> : (
          <div ref={evidence} className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="mr-auto text-sm text-text-muted" data-selected-label>{selected.id} · {position + 1} of {filtered.length} filtered samples</span>
              <Button aria-label="Previous filtered sample" disabled={position <= 0} onClick={() => choose(filtered[position - 1])}>←</Button>
              <Button aria-label="Next filtered sample" disabled={position >= filtered.length - 1} onClick={() => choose(filtered[position + 1])}>→</Button>
              <Button onClick={() => void copy(evidence.current?.querySelector<HTMLElement>('[data-evidence-view]')?.innerText ?? '')}>Copy this evidence</Button>
            </div>
            <ChoicePills label="Sample evidence views" value={shownView} onChange={(next) => { setView(next); try { sessionStorage.setItem(viewKey(identity, detail.id), next); } catch { /* the view stays for this page */ } }}
              items={views.map((name) => ({ label: name, value: name }))} />
            <div id={`sample-${selected.index}`} data-evidence-view className="flex flex-col gap-2">
              <h3 className="m-0 text-sm font-semibold">{sample.id} · {shownView}</h3>
              <EvidenceView sample={sample} view={shownView} />
              {!!sample.values.error && <p className="m-0 text-sm text-warning">{String(sample.values.error)}</p>}
            </div>
          </div>
        )}
      </section>

      <section id="provenance" aria-label="Recorded configuration and run log" className="flex flex-col gap-3">
        <h2 className="m-0 text-lg font-semibold">Reproduce & investigate <span className="text-sm font-normal text-text-muted">As recorded</span></h2>
        <div className="grid gap-3 lg:grid-cols-2">
          <details className="rounded-md border border-border bg-surface p-3"><summary className="cursor-pointer font-semibold">Recorded model settings & environment</summary>
            <p className="m-0 my-2 text-sm text-text-muted">Frozen at run time. Current settings may differ.</p><Kept>{json({ subject: detail.subject, environment: detail.environment })}</Kept></details>
          <details className="rounded-md border border-border bg-surface p-3"><summary className="cursor-pointer font-semibold">Run log</summary>
            <div className="mt-2"><Kept>{detail.messages.length ? detail.messages.map((message) => `${zone(message.at)} ${message.text}`).join('\n') : 'No log messages recorded.'}</Kept></div></details>
        </div>
        <p className="m-0 text-sm text-text-muted">{briefing.classifier
          ? 'Classifier throughput counts answered questions per second. Request time covers the complete native response and excludes startup. Only input tokens are counted; no text is generated.'
          : briefing.embedding
            ? 'Context is the capacity allocated for each attempt. Input is the complete token sequence processed into one pooled vector. Throughput and request time cover the local embedding request through receiving the vector, excluding tokenization, warm-up and model startup. Load-only samples request no vector.'
            : 'Context is the capacity allocated for each attempt; input and output counts show the tokens actually processed and generated. Load measures model startup. First-token time starts after loading and includes reading the prompt; request time also includes generating the answer. Read and write rates measure these two phases separately.'}</p>
        {briefing.cpu && <p className="m-0 text-sm text-text-muted">CPU peak RAM is the highest measured resident memory of the probe process and its children; <code>rss_mib</code> in Measurements is the final resident sample. GPU MiB remains assigned-card VRAM only.</p>}
        {detail.has_plan && <p className="m-0 text-sm text-text-muted">{detail.samples_count} / {briefing.planned} case results recorded. Each case keeps its question, expected answers and individual checks. Input sizes include the model's chat template.</p>}
      </section>
      {feedback && <p id="run-feedback" role="status" aria-live="polite" className="m-0 text-sm">{feedback}</p>}
    </div>
  );
}
