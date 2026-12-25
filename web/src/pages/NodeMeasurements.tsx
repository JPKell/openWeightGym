import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Button, Card, PageHeader, Skeleton, StatTile } from '@jpkell/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { shellQuery } from '../api';
import { Labelled } from '../components/Labelled';
import { ButtonLink, Pills } from '../components/links';
import { NativeSelect } from '../components/NativeSelect';
import { Sub } from '../components/Table';
import { keepInAddress, setAddress, useAddress } from '../hooks/address';
import { usePolling } from '../hooks/polling';
import { formatInstant } from '../time';
import { Flags, type ResultRun } from './benchmarks/format';
import { RunWorkspace, type Workspace } from './benchmarks/RunWorkspace';

/** One model at one compute node (`benchmark_views.measurements_payload`): its state, value and score, and the saved run. */
export interface Cell {
  node: string; state: string; note: string; value: number | null; score: number | null;
  value_text: string; score_text: string; best_value: boolean; best_score: boolean; run: ResultRun | null;
}
export interface Matrix {
  nodes: { id: string; state: string; state_label: string; hardware: string; models: number; current: number; total: number }[];
  rows: { id: string; engine: string; quant: string; placements: number; cells: Cell[] }[];
  unit: string; score_unit: string; higher: boolean; score_higher: boolean; current: number; total: number; coverage: string;
}
/** `GET /api/v1/benchmarks/node-measurements`. */
export interface MeasurementsPayload {
  kind: string; kinds: string[]; type_benchmarks: Record<string, string>; catalogue_warning: string; inventory_warning: string;
  resource_benchmarks: { id: string; name: string }[]; measured: { id: string; name: string };
  matrix: Matrix; workspace: Workspace;
}

export const KINDS: Record<string, string> = { llm: 'LLM', rerank: 'Reranker', embedding: 'Embedders', image: 'Image', audio: 'Audio', classifier: 'Classifier' };
const PAGE = '/benchmarks/node-measurements';

/** The address's parameters as the API takes them: the model type and the benchmark. */
export function measurementsQuery(search: string): string {
  const asked = new URLSearchParams(search);
  return new URLSearchParams(['kind', 'benchmark'].flatMap((name) => asked.get(name) ? [[name, asked.get(name)!]] : [])).toString();
}
export const measurementsQueryOptions = (query: string) => ({
  queryKey: ['node-measurements', query] as const,
  queryFn: () => apiFetch<MeasurementsPayload>('/api/v1/benchmarks/node-measurements' + (query ? `?${query}` : '')),
});

/** Rows ordered by one node's current evidence, best first (lower is better for load times), then by model name. */
export function sortRows(rows: Matrix['rows'], column: number | null, scores: boolean, higher: boolean): Matrix['rows'] {
  const rank = (row: Matrix['rows'][number]) => {
    const cell = column === null ? undefined : row.cells[column];
    const value = cell && cell.state === 'current' ? (scores ? cell.score : cell.value) : null;
    return value === null || value === undefined ? -Infinity : higher ? value : -value;
  };
  return [...rows].sort((a, b) => (column !== null ? rank(b) - rank(a) : 0) || a.id.localeCompare(b.id));
}

function NodeChoice({ node, column, onInspect }: { node: Matrix['nodes'][number]; column: number; onInspect: (column: number) => void }) {
  return (
    <a href={`#measurement-column-${column}`} aria-label={`Inspect ${node.id} column`} data-node={node.id}
      onClick={(event) => { event.preventDefault(); onInspect(column); }}
      className="flex min-w-48 flex-1 flex-col rounded-md border border-border bg-surface p-3 text-text no-underline hover:bg-surface-sunken">
      <span className="flex items-center justify-between gap-2"><strong>{node.id}</strong><span className="text-sm">{node.state_label}</span></span>
      <small className="mt-1 text-text-muted">{node.hardware}</small>
      <span className="mt-3 flex justify-between gap-2 text-sm"><span>{node.models} models</span><span className="text-text-muted">{node.current}/{node.total} current</span></span>
      <progress className="mt-2 h-1.5 w-full accent-highlight" max={100} value={node.total ? (100 * node.current) / node.total : 0} aria-label={`Current evidence on ${node.id}`} />
    </a>
  );
}

function Value({ cell, model, benchmark, scores, unit, scoreUnit }: { cell: Cell; model: string; benchmark: string; scores: boolean; unit: string; scoreUnit: string }) {
  const best = scores ? cell.best_score : cell.best_value;
  if (!cell.run) return <span className="text-sm text-text-muted" data-unavailable>{cell.note}</span>;
  const value = scores ? (cell.score !== null ? cell.score_text : cell.note) : cell.value !== null ? cell.value_text : cell.score !== null ? 'Not recorded' : cell.note;
  const shownUnit = scores ? (cell.score !== null ? scoreUnit : 'View evidence') : cell.value !== null ? unit : 'View evidence';
  const label = `${model}, ${cell.node}, ${benchmark}: ${cell.value !== null ? `${cell.value_text} ${unit}; ` : ''}${cell.score !== null ? `score ${cell.score_text} ${scoreUnit}; ` : ''}${cell.note}. View evidence`;
  return (
    <a href={`/benchmarks/run/${encodeURIComponent(cell.run.id)}`} aria-label={label} data-status={cell.state}
      className="block rounded-md px-2 py-1 text-text no-underline hover:bg-surface-sunken">
      <strong className="block">{value}<Flags run={cell.run} /></strong>
      <small className="block text-text-muted">{shownUnit}{['stale', 'rerun'].includes(cell.state) && ` · ${cell.note.toLowerCase()}`}{best && ' · best'}</small>
    </a>
  );
}

/** Recorded measurements: one row per model, one column per compute node, sortable by a node's evidence. */
function Fleet({ data, scores, controls }: { data: MeasurementsPayload; scores: boolean; controls: ReactNode }) {
  const { matrix, measured } = data;
  const [column, setColumn] = useState<number | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const higher = scores ? matrix.score_higher : matrix.higher;
  const rows = sortRows(matrix.rows, column, scores, higher);
  useEffect(() => setColumn(null), [measured.id, data.kind]);
  const inspect = (index: number) => {
    const area = viewport.current;
    const heading = area?.querySelector<HTMLElement>(`#measurement-column-${index}`);
    if (!area || !heading) return;
    const first = area.querySelector('thead th')!.getBoundingClientRect().width;
    area.scrollLeft += heading.getBoundingClientRect().left - area.getBoundingClientRect().left - first;
    heading.querySelector('button')?.focus({ preventScroll: true });
    area.scrollIntoView?.({ block: 'nearest' });
  };
  return (
    <>
      <section id="measurement-nodes" aria-label="Compute nodes" className="flex flex-wrap gap-3">
        {matrix.nodes.map((node, index) => <NodeChoice key={node.id} node={node} column={index} onInspect={inspect} />)}
      </section>
      {controls}
      <Card title="Recorded measurements" actions={<span className="text-sm text-text-muted" data-matrix-count>{matrix.rows.length} models</span>}>
        <div ref={viewport} id="benchmark-resource-table" className="max-h-[40rem] overflow-auto" role="region" aria-label="Scrollable fleet measurements" tabIndex={0}>
          <table className="w-max min-w-full border-collapse text-sm">
            <caption className="sr-only">{measured.name} by model and compute node</caption>
            <thead><tr className="text-left">
              <th scope="col" className="sticky top-0 left-0 z-20 bg-surface px-2 py-2">Model</th>
              {matrix.nodes.map((node, index) => (
                <th key={node.id} scope="col" id={`measurement-column-${index}`} className="sticky top-0 z-10 bg-surface px-2 py-2"
                  aria-sort={column === index ? (higher ? 'descending' : 'ascending') : 'none'}>
                  <button type="button" className="font-semibold" title={`Sort ${node.id} best to worst`} data-matrix-column={index} onClick={() => setColumn(index)}>{node.id}</button>
                  <small className="block font-normal text-text-muted">{node.state_label}</small>
                </th>
              ))}
            </tr></thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} data-measurement-row data-model={row.id} className="border-t border-border">
                  <th scope="row" className="sticky left-0 z-10 max-w-[16rem] bg-surface px-2 py-2 text-left font-semibold break-words">
                    <a href={`/models/${encodeURIComponent(row.id)}`}>{row.id}</a>
                    <Sub>{row.engine && `${row.engine} · `}{row.quant && `${row.quant} · `}{row.placements} node{row.placements === 1 ? '' : 's'}</Sub>
                  </th>
                  {row.cells.map((cell) => {
                    const best = scores ? cell.best_score : cell.best_value;
                    return (
                      <td key={cell.node} data-state={cell.state} data-node={cell.node} data-best={best ? '' : undefined}
                        className={`min-w-32 p-1 align-top ${best ? 'bg-success-soft' : ''}`}>
                        <Value cell={cell} model={row.id} benchmark={measured.name} scores={scores} unit={matrix.unit} scoreUnit={matrix.score_unit} />
                      </td>
                    );
                  })}
                </tr>
              ))}
              {!rows.length && (
                <tr><td colSpan={matrix.nodes.length + 1} className="px-2 py-4">
                  <strong className="block">No local models are available to your account.</strong>
                  <span className="text-text-muted">Choose another model type or add an authorized model.</span>
                </td></tr>
              )}
            </tbody>
          </table>
        </div>
        <p className="m-0 mt-2 flex flex-wrap justify-between gap-2 text-sm text-text-muted">
          <span>Open a saved value to inspect its score, settings and evidence.</span><span>All models · scroll to browse</span>
        </p>
      </Card>
      <p className="m-0 flex flex-wrap gap-x-4 gap-y-1 text-sm text-text-muted" aria-label="Legend">
        <span>† Settings changed</span><span>* Rerun recommended</span><span>Not run</span><span>Failed</span><span>Not on node</span><span>Inventory unavailable</span>
      </p>
    </>
  );
}

/**
 * Node measurements (`/benchmarks/node-measurements`): one resource benchmark for one model type on every compute
 * node, then the run workspace to measure more. The address holds the type (`kind`), the benchmark and the display;
 * the page refreshes every two seconds, held while a batch is being reviewed.
 */
export function NodeMeasurements() {
  const search = useAddress();
  const asked = new URLSearchParams(search);
  const query = measurementsQuery(search);
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const [held, setHeld] = useState(false);
  const result = useQuery({ ...measurementsQueryOptions(query), placeholderData: keepPreviousData, refetchInterval: usePolling(2000, held) });
  const data = result.data;
  const display = asked.get('display') === 'scores' ? 'scores' : 'values';
  const said = asked.get('said');
  const tone = asked.has('failed') ? 'danger' : asked.has('partial') ? 'warning' : 'success';
  const jumped = useRef(false);

  // Queueing answers back to `#measurement-runs`: bring the workspace into view once it is drawn.
  useEffect(() => {
    if (data && !jumped.current && location.hash) {
      jumped.current = true;
      document.getElementById(location.hash.slice(1))?.scrollIntoView();
    }
  }, [data]);

  const go = useCallback((kind: string, benchmark: string) => setAddress({ kind, benchmark, display: display === 'scores' ? 'scores' : '' }), [display]);
  const address = (kind: string, benchmark: string) => `${PAGE}?${new URLSearchParams({ kind, benchmark, ...(display === 'scores' ? { display } : {}) })}`;
  const onBenchmark = useCallback((id: string) => go(data?.kind ?? 'llm', id), [go, data?.kind]);
  const zone = useCallback((at: string | null) => formatInstant(at, preferences), [preferences]);
  const back = { return_page: 'node-measurements', kind: data?.kind ?? 'llm', benchmark: data?.workspace.benchmark.id ?? '' };

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Node measurements" actions={<ButtonLink primary href="#measurement-runs">Set up runs</ButtonLink>} />
      {said && <div data-said><Alert tone={tone} title={said} action={<Button variant="ghost" onClick={() => keepInAddress({ said: null, failed: null, partial: null })}>Dismiss</Button>} /></div>}
      {result.isError && <Alert tone="danger" title={result.error instanceof ApiError ? result.error.message : 'The saved measurements are not available.'} />}
      {!data ? !result.isError && <Skeleton className="h-96" /> : (
        <>
          {data.catalogue_warning && <Alert tone="warning" title={data.catalogue_warning} />}
          {data.inventory_warning && <Alert tone="warning" title={data.inventory_warning} />}
          <section aria-label="Node measurement summary" className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-3">
            <div id="node-total"><StatTile label="Compute nodes" value={data.matrix.nodes.length} /></div>
            <div id="model-total"><StatTile label="Unique models" value={data.matrix.rows.length} /><Sub>This model type</Sub></div>
            <div id="coverage-total" title={`${data.matrix.current} of ${data.matrix.total} model + node + test combinations have current evidence`}>
              <StatTile label="Current tests" value={data.matrix.coverage} /><Sub>Evidence coverage</Sub></div>
          </section>
          <p className="m-0 text-sm text-text-muted">Current evidence matches saved settings and benchmark requirements. Each result belongs to one model + node.</p>
          <div id="node-measurements" className="flex flex-col gap-4">
            <Fleet data={data} scores={display === 'scores'} controls={<>
            <Pills label="Model type" items={data.kinds.map((kind) => ({
              label: KINDS[kind] ?? kind, href: address(kind, data.type_benchmarks[kind] ?? ''), current: kind === data.kind,
              go: () => go(kind, data.type_benchmarks[kind] ?? ''),
            }))} />
            <div className="flex flex-wrap items-end justify-between gap-3">
              <Pills label="Resource benchmark" items={data.resource_benchmarks.map((bench) => ({
                label: bench.name, href: address(data.kind, bench.id), current: bench.id === data.measured.id, go: () => go(data.kind, bench.id),
              }))} />
              <Labelled id="matrix-display" label="Display" className="w-48">
                <NativeSelect id="matrix-display" value={display} onChange={(event) => keepInAddress({ display: event.target.value }, { display: 'values' })}
                  choices={[{ value: 'values', label: 'Measured values' }, { value: 'scores', label: 'Benchmark scores' }]} />
              </Labelled>
            </div>
            </>} />
          </div>
          <section id="measurement-runs" aria-label="Measurement runs" className="mt-4 scroll-mt-4">
            <RunWorkspace workspace={data.workspace} back={back} action={PAGE} onBenchmark={onBenchmark} onHold={setHeld} zone={zone} />
          </section>
        </>
      )}
    </div>
  );
}
