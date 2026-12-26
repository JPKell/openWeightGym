import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Badge, Button, Card, Input, PageHeader, Skeleton } from '@jpkell/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { shellQuery } from '../api';
import { Labelled } from '../components/Labelled';
import { ButtonLink } from '../components/links';
import { NativeSelect } from '../components/NativeSelect';
import { Pager } from '../components/Pager';
import { SessionForm } from '../components/SessionForm';
import { Sub, Td, Tr } from '../components/Table';
import { keepInAddress, setAddress, useAddress } from '../hooks/address';
import { usePolling } from '../hooks/polling';
import { formatInstant } from '../time';
import { Flags, number, type ResultRun } from './benchmarks/format';
import { RunWorkspace, type Workspace } from './benchmarks/RunWorkspace';
import { nodeName } from './requests/api';
import { More } from './settings/SettingField';

/** A node as Runs shows it (`benchmark_views.runs_payload`): its state, compatible models and work. */
export interface RunNode { name: string; state: string; hostname: string; models: number; running: number; queued: number }
/** A finished run in Run history. */
export interface HistoryRun {
  id: string; state: string; model: string; location: string; benchmark: string; version: number;
  started: string | null; reason: string; result: ResultRun | null;
}
/** `GET /api/v1/benchmarks/runs`. */
export interface RunsPayload {
  catalogue_warning: string; inventory_warning: string; nodes: RunNode[]; outstanding: string[]; workspace: Workspace;
  history: { runs: HistoryRun[]; page: number; pages: number; per_page: number; total: number; all_total: number; q: string; node: string; outcome: string };
}

const PAGE = '/benchmarks/runs';
/** The parameters the API reads from the address: the benchmark, a target to start with, and the history's filters and page. */
export const ASKED = ['benchmark', 'pick_model', 'pick_node', 'q', 'history_node', 'outcome', 'per_page', 'page'];

/** The address's parameters as the API takes them. */
export function runsQuery(search: string): string {
  const asked = new URLSearchParams(search);
  return new URLSearchParams(ASKED.flatMap((name) => asked.get(name) ? [[name, asked.get(name)!]] : [])).toString();
}
export const runsQueryOptions = (query: string) => ({
  queryKey: ['benchmark-runs', query] as const,
  queryFn: () => apiFetch<RunsPayload>('/api/v1/benchmarks/runs' + (query ? `?${query}` : '')),
});

const STATES: Record<string, [string, 'success' | 'warning' | 'neutral']> = {
  ready: ['Ready', 'success'], unknown: ['Status unknown', 'warning'], unavailable: ['Unreachable', 'neutral'],
  disabled: ['Disabled', 'neutral'], front: ['Control node', 'neutral'],
};
const OUTCOMES: Record<string, 'success' | 'danger' | 'neutral'> = { completed: 'success', failed: 'danger', cancelled: 'neutral' };

/** Where "Set up again" goes: Start a run with this run's model and node already chosen. */
export function setupAgain(run: HistoryRun): string {
  return `${PAGE}?${new URLSearchParams({ benchmark: run.benchmark, pick_model: run.model, pick_node: run.location })}#benchmark-choice`;
}

/** Every configured node, with its state, compatible models and its running and queued work. */
function Nodes({ nodes, running }: { nodes: RunNode[]; running: number }) {
  return (
    <section id="benchmark-nodes" aria-label="All configured nodes" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong>{nodes.length} nodes visible · {running} running</strong>
        <ButtonLink primary href="#benchmark-choice">Set up a run</ButtonLink>
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-3">
        {nodes.map((node) => {
          const [label, tone] = STATES[node.state] ?? [node.state, 'neutral'];
          return (
            <div key={node.name} data-benchmark-node={node.name} className="rounded-md border border-border bg-surface p-3">
              <div className="flex flex-wrap items-center justify-between gap-2"><strong>{nodeName(node.name)}</strong><Badge tone={tone}>{label}</Badge></div>
              <div className="mt-2 text-sm text-text-muted">{node.hostname && node.hostname !== node.name && `${node.hostname} · `}{node.models} compatible model{node.models === 1 ? '' : 's'}</div>
              <div className="mt-1 text-sm">{node.running} running · {node.queued} queued</div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** Queue every outstanding benchmark for one model: the existing `action=outstanding` form. */
function Outstanding({ models, mayRun }: { models: string[]; mayRun: boolean }) {
  const [model, setModel] = useState(models[0] ?? '');
  const chosen = models.includes(model) ? model : models[0] ?? '';
  return (
    <More summary="Queue every outstanding benchmark for a model">
      <SessionForm action={PAGE} fields={{ action: 'outstanding' }}>
        {(ready) => (
          <div className="flex flex-wrap items-end gap-2">
            <Labelled id="outstanding-model" label="Model" className="min-w-64 flex-1">
              <NativeSelect id="outstanding-model" name="model" required value={chosen} onChange={(event) => setModel(event.target.value)}
                choices={models.map((id) => ({ value: id, label: id }))} />
            </Labelled>
            <Button type="submit" disabled={!ready || !mayRun || !models.length}>Queue outstanding benchmarks</Button>
          </div>
        )}
      </SessionForm>
      <p className="m-0 mt-2">Queues missing or outdated enabled tests. Resource measurements are node-specific; quality work is queued once. Current and active evidence is excluded.</p>
    </More>
  );
}

/** Run history: finished runs found by words, node and outcome, a page at a time; the filters and page live in the address. */
function History({ data, zone }: { data: RunsPayload; zone: (at: string | null) => string }) {
  const { history } = data;
  const [words, setWords] = useState(history.q);
  useEffect(() => setWords(history.q), [history.q]);
  const filter = (values: Record<string, string>) => keepInAddress({ ...values, page: null }, { per_page: '25' });
  const link = (page: number) => {
    const params = new URLSearchParams(location.search);
    if (page > 1) params.set('page', String(page)); else params.delete('page');
    return { href: `${PAGE}?${params}#benchmark-history`, go: () => keepInAddress({ page: page > 1 ? String(page) : null }) };
  };
  return (
    <Card title="Run history">
      <div id="benchmark-history" className="flex flex-col gap-3">
        <form className="grid grid-cols-[minmax(0,1fr)] items-end gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,2fr)_1fr_1fr_1fr_auto]"
          onSubmit={(event) => { event.preventDefault(); filter({ q: words.trim() }); }}>
          <Labelled id="history-search" label="Find a run">
            <Input id="history-search" type="search" placeholder="Model, test or reason…" value={words} onChange={(event) => setWords(event.target.value)} />
          </Labelled>
          <Labelled id="history-node" label="Node">
            <NativeSelect id="history-node" value={history.node} onChange={(event) => filter({ history_node: event.target.value })}
              choices={[{ value: '', label: 'All nodes' }, ...data.nodes.map((node) => ({ value: node.name, label: nodeName(node.name) }))]} />
          </Labelled>
          <Labelled id="history-outcome" label="Outcome">
            <NativeSelect id="history-outcome" value={history.outcome} onChange={(event) => filter({ outcome: event.target.value })}
              choices={[{ value: '', label: 'All outcomes' }, ...['completed', 'failed', 'cancelled'].map((state) => ({ value: state, label: state[0].toUpperCase() + state.slice(1) }))]} />
          </Labelled>
          <Labelled id="history-size" label="Runs per page">
            <NativeSelect id="history-size" value={String(history.per_page)} onChange={(event) => filter({ per_page: event.target.value })}
              choices={[10, 25, 50, 100].map((size) => ({ value: String(size), label: String(size) }))} />
          </Labelled>
          <Button type="submit">Filter history</Button>
        </form>
        <p className="m-0 text-sm text-text-muted" data-history-count>{history.total} matching / {history.all_total} retained runs · Page {history.page} / {history.pages}</p>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-sm" aria-label="Finished benchmark runs">
            <thead><tr className="border-b border-border text-left">{['Outcome', 'Model / run', 'Node', 'Benchmark', 'Score', 'Started', 'Reason', 'Action'].map((name) =>
              <th key={name} scope="col" className="px-2 py-2 font-semibold">{name}</th>)}</tr></thead>
            <tbody>
              {history.runs.map((run) => (
                <Tr key={run.id} data-history-run={run.id}>
                  <Td><Badge tone={OUTCOMES[run.state] ?? 'neutral'}>{run.state}</Badge></Td>
                  <Td><a href={`/benchmarks/run/${encodeURIComponent(run.id)}`}>{run.model}</a><Sub>{run.id}</Sub></Td>
                  <Td>{run.location}</Td>
                  <Td>{run.benchmark}<Sub>v{run.version}</Sub></Td>
                  <Td>{number(run.result?.score)}<Flags run={run.result} /></Td>
                  <Td className="whitespace-nowrap">{zone(run.started)}</Td>
                  <Td className="text-text-muted">{run.reason}</Td>
                  <Td><a className="whitespace-nowrap" href={setupAgain(run)} aria-label={`Set up ${run.model} at ${run.location || 'its node'} again`}>Set up again</a></Td>
                </Tr>
              ))}
              {!history.runs.length && <tr><td colSpan={8} className="px-2 py-4 text-text-muted">{history.all_total ? 'No finished runs match these filters.' : 'No finished runs yet.'}</td></tr>}
            </tbody>
          </table>
        </div>
        {history.pages > 1 && <Pager total={history.total} page={history.page} pages={history.pages} link={link} />}
      </div>
    </Card>
  );
}

/**
 * Runs (`/benchmarks/runs`): every node's work, the run workspace (Start a run beside Running now and the queue), and the
 * finished-run history. The address holds the benchmark, a chosen target and the history's filters and page; the page
 * refreshes every two seconds, held while a batch is being reviewed. Queueing and run controls post the existing forms.
 */
export function BenchmarkRuns() {
  const search = useAddress();
  const asked = new URLSearchParams(search);
  const query = runsQuery(search);
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const [held, setHeld] = useState(false);
  const result = useQuery({ ...runsQueryOptions(query), placeholderData: keepPreviousData, refetchInterval: usePolling(2000, held) });
  const data = result.data;
  const said = asked.get('said');
  const tone = asked.has('failed') ? 'danger' : asked.has('partial') ? 'warning' : 'success';
  const jumped = useRef(false);

  // "Set up again" and the history pager answer to a part of the page: bring it into view once it is drawn.
  useEffect(() => {
    if (data && !jumped.current && location.hash) {
      jumped.current = true;
      document.getElementById(location.hash.slice(1))?.scrollIntoView();
    }
  }, [data]);

  const onBenchmark = useCallback((id: string) => {
    const keep = Object.fromEntries(['q', 'history_node', 'outcome', 'per_page'].flatMap((name) => asked.get(name) ? [[name, asked.get(name)!]] : []));
    setAddress({ ...keep, benchmark: id });
  }, [search]); // eslint-disable-line react-hooks/exhaustive-deps
  const zone = useCallback((at: string | null) => formatInstant(at, preferences), [preferences]);
  const picked = `${asked.get('pick_model') ?? ''}\u0000${asked.get('pick_node') ?? ''}`;

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Runs" />
      {said && <div data-said><Alert tone={tone} title={said} action={<Button variant="ghost" onClick={() => keepInAddress({ said: null, failed: null, partial: null })}>Dismiss</Button>} /></div>}
      {result.isError && <Alert tone="danger" title={result.error instanceof ApiError ? result.error.message : 'The benchmark runs are not available.'} />}
      {!data ? !result.isError && <Skeleton className="h-96" /> : (
        <>
          {data.catalogue_warning && <Alert tone="warning" title={data.catalogue_warning} />}
          {data.inventory_warning && <Alert tone="warning" title={data.inventory_warning} />}
          <Nodes nodes={data.nodes} running={data.workspace.running.length} />
          <div className="flex flex-col gap-2">
            <RunWorkspace key={picked} workspace={data.workspace} back={{}} action={PAGE} onBenchmark={onBenchmark} onHold={setHeld} zone={zone} />
            <Outstanding models={data.outstanding} mayRun={data.workspace.may_run} />
          </div>
          <History data={data} zone={zone} />
        </>
      )}
    </div>
  );
}
