import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Card, PageHeader, Skeleton } from '@jpkell/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { shellQuery } from '../api';
import { ChoicePills } from '../components/links';
import { Sub } from '../components/Table';
import { setAddressParams, useAddress } from '../hooks/address';
import { formatInstant } from '../time';
import { Flags, number, type ResultRun } from './benchmarks/format';

/** One column: a current model or a recorded result, with its rank per benchmark (`benchmark_views.compare_payload`). */
export interface Column {
  model: string; fingerprint: string | null; average_rank: number | null; rank_count: number; rank_missing: boolean;
  ranks: Record<string, number>; results: Record<string, ResultRun | null>;
}
/** `GET /api/v1/benchmarks/compare`. */
export interface ComparePayload {
  catalogue_warning: string;
  models: { id: string; fingerprint: string | null; selected: boolean }[];
  history_filter: string;
  history: { id: string; model: string; fingerprint: string; ended: string | null; selected: boolean }[];
  benchmarks: { id: string; name: string; score_unit: string; version: number; kpis: [string, string, string][] }[];
  comparisons: string[];
  columns: Column[];
}

const FILTERS = [{ value: 'all', label: 'All' }, { value: 'fingerprints', label: 'Other fingerprints' },
  { value: 'quants', label: 'Other quants' }, { value: 'retired', label: 'Removed models' }] as const;
type Filter = typeof FILTERS[number]['value'];
const NAMES = ['selection', 'model', 'run', 'bench', 'history_filter'];

/** The address's Compare parameters, as the API takes them (names repeat for each model, run and benchmark). */
export function compareQuery(search: string): string {
  const asked = new URLSearchParams(search);
  return new URLSearchParams([...asked].filter(([name]) => NAMES.includes(name))).toString();
}
export const compareQueryOptions = (query: string) => ({
  queryKey: ['benchmark-compare', query] as const,
  queryFn: () => apiFetch<ComparePayload>('/api/v1/benchmarks/compare' + (query ? `?${query}` : '')),
});

/**
 * What is chosen, read from the address so a tick shows at once rather than when the comparison comes back.
 * Until a benchmark is chosen (`selection`), every benchmark is compared, as the server does.
 */
export interface Picked { models: string[]; runs: string[]; benches: string[]; filter: string }
export function picked(data: ComparePayload, search: string): Picked {
  const asked = new URLSearchParams(search);
  return { models: asked.getAll('model'), runs: asked.getAll('run'), filter: asked.get('history_filter') || 'all',
    benches: asked.has('selection') ? asked.getAll('bench') : data.comparisons };
}

/** The choices as an address: what is ticked, the benchmarks and the recorded-results filter. */
export function choose(now: Picked, change: { model?: [string, boolean]; run?: [string, boolean]; bench?: [string, boolean]; filter?: string }) {
  const toggle = (ids: string[], next?: [string, boolean]) => next ? (next[1] ? [...new Set([...ids, next[0]])] : ids.filter((id) => id !== next[0])) : ids;
  const filter = change.filter ?? now.filter;
  const params = new URLSearchParams([['selection', '1'], ...toggle(now.models, change.model).map((id) => ['model', id]),
    ...toggle(now.runs, change.run).map((id) => ['run', id]), ...toggle(now.benches, change.bench).map((id) => ['bench', id]),
    ...(filter !== 'all' ? [['history_filter', filter]] : [])]);
  setAddressParams(params);
}

function Choice({ checked, onChange, title, note }: { checked: boolean; onChange: (on: boolean) => void; title: string; note: ReactNode }) {
  return (
    <label className="flex min-w-0 items-start gap-2 rounded-md border border-border bg-surface p-2 has-[:checked]:border-highlight has-[:checked]:bg-highlight-soft">
      <input type="checkbox" className="mt-1 size-4 accent-highlight" checked={checked} onChange={(event) => onChange(event.target.checked)} aria-label={title} />
      <span className="min-w-0"><strong className="block break-words">{title}</strong><Sub>{note}</Sub></span>
    </label>
  );
}

function Chooser({ data, now, zone }: { data: ComparePayload; now: Picked; zone: (at: string | null) => string }) {
  return (
    <Card title="Choose models">
      <div id="compare-choose" className="flex flex-col gap-3">
        <div className="grid max-h-88 grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-2 overflow-y-auto" role="group" aria-label="Current models">
          {data.models.map((model) => <Choice key={model.id} title={model.id} checked={now.models.includes(model.id)} onChange={(on) => choose(now, { model: [model.id, on] })}
            note={<code>{model.fingerprint ? model.fingerprint.slice(0, 12) : 'pending'}</code>} />)}
          {!data.models.length && <p className="m-0 text-text-muted">No local models are available to your account.</p>}
        </div>
        <details id="compare-recorded">
          <summary className="cursor-pointer font-semibold">Recorded fingerprints</summary>
          <div className="mt-2 flex flex-col gap-2">
            <ChoicePills<Filter> label="Recorded results filter" items={FILTERS.map((item) => ({ ...item }))} value={now.filter as Filter}
              onChange={(filter) => choose(now, { filter })} />
            <div className="grid max-h-88 grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-2 overflow-y-auto" role="group" aria-label="Recorded results">
              {data.history.map((run) => <Choice key={run.id} title={run.model} checked={now.runs.includes(run.id)} onChange={(on) => choose(now, { run: [run.id, on] })}
                note={<><code>{run.fingerprint.slice(0, 12)}</code> · {zone(run.ended)}</>} />)}
              {!data.history.length && <p className="m-0 text-sm text-text-muted">No matching recorded results{['fingerprints', 'quants'].includes(data.history_filter) ? '; select a current model first' : ''}.</p>}
            </div>
          </div>
        </details>
        <fieldset className="m-0 flex flex-wrap gap-3 border-0 p-0">
          <legend className="sr-only">Benchmarks to compare</legend>
          {data.benchmarks.map((bench) => (
            <label key={bench.id} className="flex items-center gap-1 text-sm">
              <input type="checkbox" className="size-4 accent-highlight" checked={now.benches.includes(bench.id)}
                onChange={(event) => choose(now, { bench: [bench.id, event.target.checked] })} />{bench.name}
            </label>
          ))}
        </fieldset>
      </div>
    </Card>
  );
}

function Comparison({ data }: { data: ComparePayload }) {
  const benches = data.benchmarks.filter((bench) => data.comparisons.includes(bench.id));
  const { columns } = data;
  const span = columns.length + 2;
  const label = 'px-2 py-1.5 text-left font-semibold';
  return (
    <Card title="Comparison">
      <div id="comparison" className="flex flex-col gap-2">
        {columns.length && benches.length ? (
          <>
            <nav className="flex flex-wrap gap-3 text-sm" aria-label="Jump to benchmark">
              {benches.map((bench) => <a key={bench.id} href={`#compare-${bench.id}`}>{bench.name}</a>)}
            </nav>
            <div className="overflow-x-auto">
              <table className="comparison w-full border-collapse text-sm" aria-label="Benchmarks side by side">
                <thead><tr className="border-b border-border text-left">
                  <th scope="col" className="px-2 py-2">Benchmark / KPI</th><th scope="col" className="px-2 py-2">Unit</th>
                  {columns.map((column, index) => (
                    <th key={index} scope="col" className="px-2 py-2">{column.model}
                      <small className="block font-normal">{column.fingerprint
                        ? <a href={`/fingerprints?start=${encodeURIComponent(column.fingerprint)}`}><code>{column.fingerprint.slice(0, 12)}</code></a> : 'pending'}</small>
                    </th>
                  ))}
                </tr></thead>
                <tbody>
                  <tr className="border-b border-border"><th scope="row" className={label}>Average rank</th><td />
                    {columns.map((column, index) => (
                      <td key={index} className="px-2 py-1.5">{number(column.average_rank)}
                        {column.rank_missing && <span title="Missing results that another selected model has">*</span>}
                        <Sub>{column.rank_count} / {data.comparisons.length} benchmarks</Sub></td>
                    ))}
                  </tr>
                  {benches.map((bench) => [
                    <tr key={`${bench.id}-head`} id={`compare-${bench.id}`} className="border-b border-border bg-surface-sunken">
                      <th colSpan={span} scope="colgroup" className="px-2 py-2 text-left">
                        <span className="flex justify-between gap-2"><span>{bench.name}</span><a className="text-sm font-normal" href="#compare-top">Back to top ↑</a></span>
                      </th>
                    </tr>,
                    <tr key={`${bench.id}-rank`} className="border-b border-border"><th scope="row" className={label}>Rank</th><td />
                      {columns.map((column, index) => {
                        const result = column.results[bench.id];
                        return <td key={index} className="px-2 py-1.5">{column.ranks[bench.id] ?? '—'}
                          {result && result.version !== bench.version && <small className="block text-danger">Older version · unranked</small>}</td>;
                      })}
                    </tr>,
                    <tr key={`${bench.id}-score`} className="border-b border-border"><th scope="row" className={label}>Score</th>
                      <td className="px-2 py-1.5 text-text-muted">{bench.score_unit}</td>
                      {columns.map((column, index) => {
                        const result = column.results[bench.id];
                        return <td key={index} className="px-2 py-1.5">{result
                          ? <a href={`/benchmarks/run/${encodeURIComponent(result.id)}`}>{number(result.score)}<Flags run={result} /></a> : '—'}</td>;
                      })}
                    </tr>,
                    ...bench.kpis.map(([key, name, unit]) => (
                      <tr key={`${bench.id}-${key}`} className="border-b border-border"><th scope="row" className={label}>{name}</th>
                        <td className="px-2 py-1.5 text-text-muted">{unit}</td>
                        {columns.map((column, index) => <td key={index} className="px-2 py-1.5">{number(column.results[bench.id]?.metrics[key] ?? null, unit)}</td>)}
                      </tr>
                    )),
                  ])}
                </tbody>
              </table>
            </div>
            <p className="m-0 text-sm text-text-muted">Ranks use each benchmark’s score and green direction across all models available to your account. Ties share a rank. Settings-changed results count; older benchmark versions do not. Average rank uses available selected benchmarks. * marks missing coverage another selected model has.</p>
          </>
        ) : <p className="m-0 text-text-muted">Choose at least one model and one benchmark to lay out their measurements side by side.</p>}
      </div>
    </Card>
  );
}

/**
 * Compare (`/benchmarks/compare`): current models and recorded results side by side over the chosen benchmarks,
 * with their ranks. Every choice is kept in the address, so a comparison can be bookmarked.
 */
export function BenchmarkCompare() {
  const search = useAddress();
  const query = compareQuery(search);
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const result = useQuery({ ...compareQueryOptions(query), placeholderData: keepPreviousData });
  const data = result.data;
  return (
    <div id="compare-top" className="flex flex-col gap-4">
      <PageHeader title="Compare" />
      {result.isError && <Alert tone="danger" title={result.error instanceof ApiError ? result.error.message : 'The saved benchmark results are not available.'} />}
      {!data ? !result.isError && <Skeleton className="h-96" /> : (
        <>
          {data.catalogue_warning && <Alert tone="warning" title={data.catalogue_warning} />}
          <Chooser data={data} now={picked(data, search)} zone={(at) => formatInstant(at, preferences)} />
          <Comparison data={data} />
        </>
      )}
    </div>
  );
}
