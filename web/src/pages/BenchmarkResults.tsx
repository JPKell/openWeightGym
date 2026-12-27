import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Badge, Card, Input, PageHeader, Skeleton, StatTile } from '@jpkell/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { shellQuery } from '../api';
import { Labelled } from '../components/Labelled';
import { ButtonLink, Pills } from '../components/links';
import { NativeSelect } from '../components/NativeSelect';
import { Sub } from '../components/Table';
import { keepInAddress, setAddress, useAddress } from '../hooks/address';
import { formatInstant } from '../time';
import { Flags, number, type ResultRun } from './benchmarks/format';

/** A benchmark definition (`benchmark_views.definition_view`): metrics are `[key, label, unit]`. */
export interface Definition {
  id: string; name: string; score_unit: string; green: string; version: number; method: string; formula: string; classifier: boolean;
  kpis: [string, string, string][]; metric_sections: { name: string; metrics: [string, string, string][] }[];
}
/** A node-specific resource measurement shown alongside quality benchmarks on the Results heatmap. */
export interface NodeMeasurement { id: string; name: string; unit: string; green: string }
export type NodeCell = ResultRun & { value?: number | null };
interface Leader { model: string; rank: number | null; delta: number | null; bar: number | null; run: ResultRun }
/** `GET /api/v1/benchmarks/results`. */
export interface ResultsPayload {
  kind: string; kinds: string[]; catalogue_warning: string;
  benchmarks: { id: string; name: string; metrics: number }[]; models: string[]; benchmark: Definition;
  heatmap: {
    models: string[]; benchmarks: Definition[]; cells: Record<string, Record<string, ResultRun>>;
    nodes?: string[]; node?: string; node_benchmarks?: NodeMeasurement[]; node_cells?: Record<string, Record<string, NodeCell>>;
  };
  results: {
    rows: { model: string; run: ResultRun | null }[]; search: string; evidence: string; baseline: string;
    model_count: number; benchmark_count: number; scored: number; total: number; coverage: number | null; review: number; gaps: number;
    leaders: Leader[]; leader: Leader | null; specialist: Leader | null; reasoning: { name: string; score_unit: string } | null; baseline_scored: boolean;
  };
}

export const FILTERS = ['kind', 'benchmark', 'q', 'baseline', 'evidence', 'node'] as const;
const EVIDENCE = [{ value: 'all', label: 'All saved evidence' }, { value: 'current', label: 'Current results only' },
  { value: 'review', label: 'Needs review' }, { value: 'gaps', label: 'Missing final scores' }];
const KINDS: Record<string, string> = { llm: 'LLM', classifier: 'Classifier' };

/** The address's Results parameters, as the API takes them. */
export function resultsQuery(search: string): string {
  const asked = new URLSearchParams(search);
  return new URLSearchParams(FILTERS.flatMap((name) => asked.get(name) ? [[name, asked.get(name)!]] : [])).toString();
}
export const benchmarkResultsQuery = (query: string) => ({
  queryKey: ['benchmark-results', query] as const,
  queryFn: () => apiFetch<ResultsPayload>('/api/v1/benchmarks/results' + (query ? `?${query}` : '')),
});

/** A heatmap cell: the theme's warning colour for the worst score here, its success colour for the best. */
const heat = (good: number) => ({ background: `color-mix(in oklab, var(--color-success) ${good}%, var(--color-warning))`, color: 'var(--color-success-fg)' });
const runLink = (run: ResultRun | null | undefined, benchmark: string) => run ? `/benchmarks/run/${encodeURIComponent(run.id)}` : `/benchmarks/runs?benchmark=${encodeURIComponent(benchmark)}`;
const nodeMeasureLink = (run: ResultRun | null | undefined, kind: string, benchmark: string) =>
  run ? `/benchmarks/run/${encodeURIComponent(run.id)}` : `/benchmarks/node-measurements?kind=${encodeURIComponent(kind)}&benchmark=${encodeURIComponent(benchmark)}`;

/** The complete heatmap: node measurements for the chosen compute node alongside every quality benchmark, each coloured within its column. */
function Heatmap({ data, focus, onFocus }: { data: ResultsPayload; focus: string; onFocus: (benchmark: string) => void }) {
  const { models, benchmarks, cells } = data.heatmap;
  const selectedNode = data.heatmap.node ?? '';
  const nodeBenchmarks = selectedNode ? (data.heatmap.node_benchmarks ?? []) : [];
  const nodeCells = data.heatmap.node_cells ?? {};
  return (
    <Card title="Model × benchmark">
      <div id="heatmap-panel" className="flex flex-col gap-2">
        <p className="m-0 flex flex-wrap justify-between gap-2 text-sm text-text-muted">
          <span>{models.length} models · {benchmarks.length} benchmarks{nodeBenchmarks.length > 0 && selectedNode ? ` · ${selectedNode} measurements` : ''}</span>
          <span>Select a column to focus it; select a score to inspect its saved run.</span></p>
        <div className="max-h-36rem overflow-auto" role="region" aria-label="Score table" tabIndex={0}>
          <table id="benchmark-score-table" className="w-max min-w-full border-collapse text-sm" aria-label="Saved scores by model and benchmark">
            <thead>
              <tr>
                <th scope="col" className="sticky top-0 left-0 z-20 bg-surface px-2 py-2 text-left">Model</th>
                {nodeBenchmarks.map((bench, index) => (
                  <th key={bench.id} scope="col" data-bench={bench.id} data-node-metric=""
                    className={`sticky top-0 z-10 min-w-75px bg-surface px-2 py-2 text-left align-bottom ${index === nodeBenchmarks.length - 1 ? 'border-r-2 border-border' : ''}`}>
                    <a href={`/benchmarks/node-measurements?kind=${encodeURIComponent(data.kind)}&benchmark=${encodeURIComponent(bench.id)}`}
                      className="font-semibold text-text no-underline hover:underline">{bench.name}</a>
                    <small className="block font-normal text-text-muted">{bench.unit}</small>
                  </th>
                ))}
                {benchmarks.map((bench) => (
                  <th key={bench.id} scope="col" data-bench={bench.id} className={`sticky top-0 z-10 min-w-75px bg-surface px-2 py-2 text-left align-bottom ${bench.id === focus ? 'text-highlight' : ''}`}>
                    <button type="button" className="text-left font-semibold" aria-pressed={bench.id === focus} onClick={() => onFocus(bench.id)}>{bench.name}</button>
                    <small className="block font-normal text-text-muted">{bench.score_unit}</small>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {models.map((model) => (
                <tr key={model} className="border-t border-border">
                  <th scope="row" className="sticky left-0 z-10 max-w-14rem bg-surface px-2 py-1 text-left font-semibold break-words">{model}</th>
                  {nodeBenchmarks.map((bench, index) => {
                    const run = nodeCells[model]?.[bench.id];
                    const measured = run && typeof run.value === 'number';
                    return (
                      <td key={bench.id} className={`p-0.5 ${index === nodeBenchmarks.length - 1 ? 'border-r-2 border-border' : ''}`}>
                        <a href={nodeMeasureLink(run, data.kind, bench.id)} data-score={measured ? run.value : ''}
                          aria-label={`${model}, ${bench.name} (${selectedNode}): ${number(run?.value, bench.unit)}${measured ? ` ${bench.unit}` : ''}`}
                          className={`block rounded px-2 py-1 text-center ${measured ? 'font-semibold' : 'text-text-muted'}`}
                          style={measured && typeof run.good === 'number' ? heat(run.good) : undefined}>
                          {number(run?.value, bench.unit)}<Flags run={run} />
                        </a>
                      </td>
                    );
                  })}
                  {benchmarks.map((bench) => {
                    const run = cells[model]?.[bench.id];
                    const scored = run && typeof run.score === 'number';
                    return (
                      <td key={bench.id} className="p-0.5">
                        <a href={runLink(run, bench.id)} data-score={scored ? run.score : ''} aria-label={`${model}, ${bench.name}: ${number(run?.score)}`}
                          className={`block rounded px-2 py-1 text-center ${scored ? 'font-semibold' : 'text-text-muted'}`}
                          style={scored && typeof run.good === 'number' ? heat(run.good) : undefined}>
                          {number(run?.score)}<Flags run={run} />
                        </a>
                      </td>
                    );
                  })}
                </tr>
              ))}
              {!models.length && <tr><td colSpan={nodeBenchmarks.length + benchmarks.length + 1} className="px-2 py-4 text-text-muted">No local models are available to your account.</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="m-0 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-text-muted">
          <span className="flex items-center gap-2">Bad <span aria-hidden="true" className="inline-block h-2 w-24 rounded-sm" style={{ background: 'linear-gradient(90deg, var(--color-warning), var(--color-success))' }} /> Good</span>
          <span>Scaled per benchmark · — not measured · † settings changed · * benchmark or environment changed</span>
        </p>
      </div>
    </Card>
  );
}

function Filters({ data, asked }: { data: ResultsPayload; asked: URLSearchParams }) {
  const kept = asked.get('q') ?? '';
  const [search, setSearch] = useState(kept);
  const typing = useRef<number | undefined>(undefined);
  useEffect(() => { setSearch(kept); }, [kept]);
  useEffect(() => () => window.clearTimeout(typing.current), []);
  const keep = (values: Record<string, string | null>) => { window.clearTimeout(typing.current); keepInAddress(values); };
  return (
    <form id="results-filters" aria-label="Filter measurements" onSubmit={(event) => { event.preventDefault(); keep({ q: search.trim() || null }); }}
      className="grid grid-cols-1 items-end gap-3 rounded-md border border-border bg-surface p-3 sm:grid-cols-2 lg:grid-cols-benchmark-results-1">
      <Labelled id="search-models" label="Find a model">
        <Input id="search-models" name="q" type="search" value={search} placeholder="Search model or family…" onChange={(event) => {
          const value = event.target.value;
          setSearch(value);
          window.clearTimeout(typing.current);
          typing.current = window.setTimeout(() => keepInAddress({ q: value.trim() || null }), 300);
        }} />
      </Labelled>
      <Labelled id="benchmark" label="Focus benchmark">
        <NativeSelect id="benchmark" name="benchmark" value={data.benchmark.id} onChange={(event) => keep({ benchmark: event.target.value })}
          choices={data.benchmarks.map((bench) => ({ value: bench.id, label: `${bench.name} · ${bench.metrics} metrics` }))} />
      </Labelled>
      <Labelled id="baseline" label="Compare against">
        <NativeSelect id="baseline" name="baseline" value={data.results.baseline} onChange={(event) => keep({ baseline: event.target.value || null })}
          choices={[{ value: '', label: 'No baseline' }, ...data.models.map((model) => ({ value: model, label: model }))]} />
      </Labelled>
      <Labelled id="evidence-filter" label="Evidence">
        <NativeSelect id="evidence-filter" name="evidence" value={data.results.evidence} onChange={(event) => keep({ evidence: event.target.value === 'all' ? null : event.target.value })} choices={EVIDENCE} />
      </Labelled>
      <ButtonLink id="reset" href={`/benchmarks/results?benchmark=${data.benchmark.id}`} onClick={(event) => {
        event.preventDefault(); window.clearTimeout(typing.current); setSearch('');
        setAddress({ benchmark: data.benchmark.id, ...(data.kind !== 'llm' ? { kind: data.kind } : {}), ...(asked.get('node') ? { node: asked.get('node')! } : {}) });
      }}>Reset</ButtonLink>
    </form>
  );
}

function Insight({ label, ordinal, value, note, id, first }: { label: string; ordinal: string; value: string; note: string; id: string; first?: boolean }) {
  return (
    <Card className={first ? 'border-t-4 border-t-highlight' : ''}>
      <div className="mb-3 flex justify-between gap-4 text-xs font-semibold tracking-widest"><span>{label}</span><span className="text-text-muted">{ordinal}</span></div>
      <strong className="mb-1 block text-2xl font-medium break-words" id={`insight-${id}-value`}>{value}</strong>
      <p className="m-0 text-sm text-text-muted" id={`insight-${id}-note`}>{note}</p>
    </Card>
  );
}

function Insights({ data }: { data: ResultsPayload }) {
  const { results, benchmark } = data;
  const ece = results.leader?.run.metrics.ece;
  return (
    <section aria-label="Benchmark findings" className="grid grid-cols-1 gap-4 md:grid-cols-3">
      <Insight first id="focus" label="LEADING THIS BENCHMARK" ordinal="01" value={results.leader ? `${number(results.leader.run.score)} ${benchmark.score_unit}` : 'No final scores'}
        note={results.leader ? `${results.leader.model} · ${benchmark.name}` : 'No completed current-protocol scores match this view.'} />
      {benchmark.classifier
        ? <Insight id="specialist" label="CALIBRATION ERROR" ordinal="02" value={typeof ece === 'number' ? ece.toFixed(4) : 'Not measured'} note="Leading model · held-out labels only" />
        : <Insight id="specialist" label="REASONING SPECIALIST" ordinal="02"
          value={results.specialist && results.reasoning ? `${number(results.specialist.run.score)} ${results.reasoning.score_unit}` : 'Not measured'}
          note={results.specialist && results.reasoning ? `${results.specialist.model} · ${results.reasoning.name}` : 'No comparable reasoning results in this view.'} />}
      <Insight id="coverage" label="COMPLETE THE PICTURE" ordinal="03" value={`${results.gaps} unscored pairs`} note="Missing final scores remain unmeasured." />
    </section>
  );
}

type Sort = { column: string; down: boolean };
/** The order of the measurement rows: the server's (score, best first) until a column is chosen. */
export function sortRows(rows: ResultsPayload['results']['rows'], sort: Sort | null) {
  if (!sort) return rows;
  const value = (row: ResultsPayload['results']['rows'][number]): number | string | null => sort.column === 'model' ? row.model
    : sort.column === 'score' ? row.run?.score ?? null : sort.column === 'ended' ? (row.run?.ended ? Date.parse(row.run.ended) : null) : row.run?.metrics[sort.column] ?? null;
  return [...rows].sort((a, b) => {
    const left = value(a), right = value(b);
    if (left === null || right === null) return left === right ? 0 : left === null ? 1 : -1;
    const order = typeof left === 'string' ? left.localeCompare(String(right)) : left - (right as number);
    return sort.down ? -order : order;
  });
}

function Measurements({ data }: { data: ResultsPayload }) {
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const { benchmark, results } = data;
  const [sort, setSort] = useState<Sort | null>(null);
  useEffect(() => { setSort(null); }, [benchmark.id]);
  const scroller = useRef<HTMLDivElement>(null);
  const header = (column: string, label: string, unit?: string) => {
    const current = sort?.column === column;
    return (
      <th key={column} scope="col" data-metric={['model', 'score', 'ended'].includes(column) ? undefined : column} data-column={column} aria-sort={current ? (sort.down ? 'descending' : 'ascending') : 'none'}
        className={`sticky top-30px z-10 min-w-110px max-w-155px bg-surface px-2 py-2 text-left align-bottom text-xs ${column === 'model' ? 'left-0 z-30 min-w-200px' : ''}`}>
        <button type="button" className="text-left font-semibold" aria-label={`Sort by ${label}`} onClick={() => setSort({ column, down: current ? !sort.down : column !== 'model' })}>
          {label}{current ? (sort.down ? ' ↓' : ' ↑') : ''}
        </button>
        {unit && <small className="mt-1 block font-normal text-text-muted">{unit}</small>}
      </th>
    );
  };
  const jump = (metric: string) => {
    const grid = scroller.current, heading = grid?.querySelector<HTMLElement>(`thead [data-metric="${metric}"]`);
    if (grid && heading) grid.scrollTo?.({ left: Math.max(0, heading.offsetLeft - 200), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  };
  const rows = sortRows(results.rows, sort);
  return (
    <Card className="min-w-0">
      <div id="measurements" className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><h2 className="m-0 text-lg font-semibold">{benchmark.name}</h2>
            <p className="m-0 text-sm text-text-muted">{benchmark.score_unit} · {benchmark.green === 'low' ? 'Lower' : 'Higher'} is better · protocol v{benchmark.version}</p></div>
          <Badge tone="neutral">{benchmark.kpis.length} metrics · {results.rows.length} models</Badge>
        </div>
        <nav id="metric-sections" aria-label="Jump to metric section" className="flex flex-wrap gap-2">
          {benchmark.metric_sections.map((section) => (
            <button key={section.name} type="button" className="rounded-md border border-border px-2 py-1 text-sm" onClick={() => jump(section.metrics[0][0])}>
              {section.name} · {section.metrics.length}
            </button>
          ))}
        </nav>
        <div ref={scroller} className="max-h-45rem overflow-auto" role="region" aria-label={`${benchmark.name} measurements, scrollable`} tabIndex={0}>
          <table id="benchmark-results" data-benchmark={benchmark.id} aria-label={`${benchmark.name} measurements`} className="w-max min-w-full border-collapse text-xs tabular-nums">
            <thead>
              <tr>
                <th scope="colgroup" colSpan={2} className="sticky top-0 left-0 z-30 h-30px bg-surface-sunken px-2 text-left text-highlight">Model result</th>
                {benchmark.metric_sections.map((section) => <th key={section.name} scope="colgroup" colSpan={section.metrics.length} className="sticky top-0 z-20 h-30px border-r border-border bg-surface-sunken px-2 text-left text-highlight">{section.name}</th>)}
                <th scope="col" className="sticky top-0 z-20 h-30px bg-surface-sunken px-2 text-left text-highlight">Evidence</th>
              </tr>
              <tr>
                {header('model', 'Model')}
                {header('score', 'Score')}
                {benchmark.kpis.map(([key, label, unit]) => header(key, label, unit))}
                {header('ended', 'Last run')}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ model, run }) => (
                <tr key={model} data-model={model} className={`border-t border-border ${model === results.baseline ? 'bg-surface-sunken' : ''}`}>
                  <th scope="row" className={`sticky left-0 z-10 max-w-200px min-w-200px border-r border-border bg-surface px-2 py-2 text-left break-words ${model === results.baseline ? 'shadow-edge' : ''}`}>
                    {run ? <a href={`/benchmarks/run/${encodeURIComponent(run.id)}`}>{model}</a> : model}
                  </th>
                  <td className="px-2 py-2 text-right whitespace-nowrap">{number(run?.score)}<Flags run={run} /></td>
                  {benchmark.kpis.map(([key, , unit]) => <td key={key} className="px-2 py-2 text-right whitespace-nowrap">{number(run?.metrics[key], unit)}</td>)}
                  <td className="px-2 py-2 whitespace-nowrap text-text-muted">{run ? formatInstant(run.ended, preferences) : 'Not run'}</td>
                </tr>
              ))}
              {!rows.length && <tr><td colSpan={benchmark.kpis.length + 3} className="px-2 py-4 text-text-muted">No models to show.</td></tr>}
            </tbody>
          </table>
        </div>
        <details>
          <summary className="cursor-pointer text-sm font-medium">Method & score definition</summary>
          <p className="mt-3 mb-0 text-sm text-text-muted">{benchmark.method}</p>
          <p className="mt-2 mb-0 text-sm text-text-muted">Saved score formula: <code>{benchmark.formula}</code></p>
        </details>
      </div>
    </Card>
  );
}

function Leaders({ data }: { data: ResultsPayload }) {
  const { benchmark, results } = data;
  const unit = benchmark.score_unit === '%' ? 'pp' : benchmark.score_unit;
  return (
    <Card title="Benchmark leaders">
      <p className="mt-0 text-sm text-text-muted">Ranked on the focused task, with full precision.</p>
      <h3 className="m-0 text-base font-semibold">{benchmark.name}</h3>
      <p className="mt-0 mb-3 text-sm text-text-muted">{benchmark.score_unit} · {benchmark.green === 'low' ? 'Lower' : 'Higher'} is better · protocol v{benchmark.version}</p>
      <ol id="results-leaderboard" className="m-0 grid list-none grid-cols-1 gap-x-10 gap-y-1 p-0 sm:grid-cols-2 lg:grid-cols-3">
        {results.leaders.map((row) => (
          <li key={row.model}>
            <a href={`/benchmarks/run/${encodeURIComponent(row.run.id)}`} data-baseline={row.model === results.baseline ? '' : undefined}
              className={`grid grid-cols-benchmark-results-2 items-center gap-2 rounded py-2 no-underline ${row.model === results.baseline ? 'bg-surface-sunken' : ''}`}>
              <span className="text-xs text-text-muted tabular-nums">{String(row.rank ?? '').padStart(2, '0')}</span>
              <span className="min-w-0"><strong className="block text-xs font-medium break-words">{row.model}<Flags run={row.run} /></strong>
                {row.bar != null && <span aria-hidden="true" className="mt-2 block h-3px rounded bg-surface-sunken"><span className="block h-full rounded bg-highlight opacity-70" style={{ width: `${row.bar}%` }} /></span>}</span>
              <span className="text-right text-sm font-semibold tabular-nums">{number(row.run.score)}</span>
              <span className="text-right text-xs text-text-muted tabular-nums">{row.delta != null ? `${row.delta > 0 ? '+' : ''}${number(row.delta)} ${unit}` : '—'}</span>
            </a>
          </li>
        ))}
        {!results.leaders.length && <li className="text-sm text-text-muted">No comparable final scores in this view.</li>}
      </ol>
      <p className="mt-3 mb-0 border-t border-border pt-3 text-sm text-text-muted">
        {results.baseline && <>Baseline: {results.baseline}. {results.baseline_scored ? 'Deltas use saved scores on the same protocol.' : 'No current-protocol baseline score; deltas unavailable.'} </>}
        Older protocols are excluded from ranks. † retains earlier model settings.
      </p>
    </Card>
  );
}

/** Results (`/benchmarks/results`): the complete heatmap of saved quality scores, one benchmark's measurements, findings and leaders. */
export function BenchmarkResults() {
  const address = useAddress();
  const asked = new URLSearchParams(address);
  const result = useQuery({ ...benchmarkResultsQuery(resultsQuery(address)), placeholderData: keepPreviousData });
  const data = result.data;
  const kind = asked.get('kind') === 'classifier' ? 'classifier' : 'llm';
  // Results are LLM or Classifier only: an older link's other `kind` or `family` leaves the address once it is answered.
  const stray = Boolean(data) && (asked.has('family') || (asked.has('kind') && asked.get('kind') !== 'classifier'));
  useEffect(() => { if (stray) keepInAddress({ kind: null, family: null }); }, [stray]);
  return (
    <div id="benchmark-results-page" className="flex flex-col gap-4">
      <PageHeader title="Results" />
      {(data?.kinds.length ?? 0) > 1 && (
        <Pills label="Model family" items={(data?.kinds ?? []).map((value) => ({
          label: KINDS[value] ?? value, href: `/benchmarks/results?kind=${value}`, current: kind === value, go: () => setAddress(value === 'llm' ? {} : { kind: value }),
        }))} />
      )}
      {data?.catalogue_warning && <p role="status" className="m-0"><Alert tone="warning" title={data.catalogue_warning} /></p>}
      {result.isError && <Alert tone="danger" title={result.error instanceof ApiError ? result.error.message : 'The saved benchmark results are not answering.'} />}
      {!data && !result.isError && <Skeleton className="h-64" />}
      {data && (
        <>
          <div aria-label="Quality result coverage" className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <div id="kpi-models"><StatTile label={data.benchmark.classifier ? 'Classifier models' : 'LLM models'} value={data.results.model_count} /><Sub>One result per model across nodes</Sub></div>
            <div id="kpi-benchmarks"><StatTile label="Quality benchmarks" value={data.results.benchmark_count} /><Sub>{data.benchmark.classifier ? 'Typed decisions and probability calibration' : 'Structured data, reasoning, context & tools'}</Sub></div>
            <div id="kpi-coverage"><StatTile label="Scored coverage" value={data.results.coverage != null ? `${data.results.coverage}%` : '—'} /><Sub>{data.results.scored} of {data.results.total} model / benchmark pairs</Sub></div>
            <div id="kpi-review"><StatTile label="Evidence to review" value={data.results.review} /><Sub>Changed settings or older protocols</Sub></div>
          </div>
          {(data.heatmap.nodes?.length ?? 0) > 0 && (data.heatmap.node_benchmarks?.length ?? 0) > 0 && (
            <Pills label="Compute node" items={(data.heatmap.nodes ?? []).map((name) => {
              const next = new URLSearchParams(asked);
              next.set('node', name);
              return { label: name, href: `/benchmarks/results?${next.toString()}`, current: (data.heatmap.node ?? '') === name, go: () => keepInAddress({ node: name }) };
            })} />
          )}
          {data.heatmap.benchmarks.length > 0 && <Heatmap data={data} focus={data.benchmark.id} onFocus={(benchmark) => keepInAddress({ benchmark })} />}
          <div id="benchmark-measurements" className="flex flex-col gap-4">
            <Filters data={data} asked={asked} />
            <Insights data={data} />
            <Measurements data={data} />
            <Leaders data={data} />
          </div>
        </>
      )}
    </div>
  );
}
