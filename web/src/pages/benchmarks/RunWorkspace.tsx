import { Badge, Button, Card, Input, Modal } from '@jpkell/ui';
import { useEffect, useRef, useState } from 'react';
import { Labelled } from '../../components/Labelled';
import { NativeSelect } from '../../components/NativeSelect';
import { SessionForm } from '../../components/SessionForm';
import { Sub, Td, Tr } from '../../components/Table';
import { TwoClickSubmit } from '../../components/TwoClickSubmit';
import { nodeName } from '../requests/api';
import { Flags, number, type ResultRun } from './format';

/** A queued or running run (`benchmark_views.run_view`). */
export interface QueuedRun {
  id: string; model: string; location: string; benchmark: string; version: number; state: string;
  samples_count: number; reason: string; may_control: boolean;
}
/** A running run's progress, log and live measurements (`benchmark_views.live_view`). */
export interface Live {
  progress: { completed?: number; total?: number | null; percent?: number | null; adaptive?: boolean;
    elapsed_seconds?: number | null; eta_seconds?: number | null; eta_overdue?: boolean };
  metrics: Record<string, number | null>;
  messages: { at: string | null; text: string }[];
}
/** One model at one node in Start a run: its exact target, saved result and why it cannot be chosen. */
export interface Target {
  node: string; target: { model: string; machine: string }; result: ResultRun | null;
  reason: string; active: boolean; missing: boolean; context?: number | null;
}
/** The shared run workspace (`benchmark_views.workspace_payload`). */
export interface Workspace {
  benchmarks: { id: string; name: string; enabled: boolean }[];
  benchmark: { id: string; name: string; summary: string; enabled: boolean };
  may_run: boolean; may_stop: boolean; paused: boolean;
  nodes: { name: string; state: string; hostname: string; selectable: number; running: number; queued: number; models: number }[];
  models: { id: string; kind: string; engines: string[]; targets: Target[] }[];
  picked: { model: string; node: string } | null;
  running: { run: QueuedRun; live: Live | null }[];
  queue: QueuedRun[];
}

/** Where a form in the workspace sends its answer back to: the page and its view (`run_return` in the Jinja parts). */
export type Return = Record<string, string>;

const key = (target: Target) => `${target.target.model}\u0000${target.node}`;
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** A checkbox that also shows "some" (indeterminate), as the select-all boxes of Start a run do. */
function TriCheck({ checked, some, ...rest }: { checked: boolean; some: boolean; disabled?: boolean; onChange: (on: boolean) => void; 'aria-label': string }) {
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => { if (box.current) box.current.indeterminate = some && !checked; }, [some, checked]);
  return <input ref={box} type="checkbox" className="size-4 accent-highlight" checked={checked} disabled={rest.disabled}
    aria-label={rest['aria-label']} onChange={(event) => rest.onChange(event.target.checked)} />;
}

/** Why a target cannot be chosen, in a word (the Jinja `target_choice`). */
function blocked(target: Target): string {
  if (target.active) return 'Active';
  if (target.reason.toLowerCase().includes('disabled')) return 'Disabled';
  if (target.reason === 'Benchmark ability required') return 'View only';
  return 'Unavailable';
}

/** Start a run: what to measure, the models and their nodes, and a reviewed batch of one to 100 exact targets. */
function StartRun({ workspace, back, action, onBenchmark, onReview }: {
  workspace: Workspace; back: Return; action: string; onBenchmark: (id: string) => void; onReview: (open: boolean) => void;
}) {
  const { benchmark, models, nodes } = workspace;
  // Selections are kept per benchmark, so switching what to measure and back keeps each batch being built.
  const [drafts, setDrafts] = useState<Map<string, Set<string>>>(() => {
    const picked = workspace.picked;
    const first = new Set<string>();
    if (picked) for (const model of models) for (const target of model.targets)
      if (target.target.model === picked.model && target.node === picked.node && !target.reason) first.add(key(target));
    return new Map([[benchmark.id, first]]);
  });
  const [search, setSearch] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const chosen = drafts.get(benchmark.id) ?? new Set<string>();
  const query = search.trim().toLocaleLowerCase();
  const visible = models.filter((model) => model.id.toLocaleLowerCase().includes(query));
  const eligible = (targets: Target[]) => targets.filter((target) => !target.reason);
  const shownTargets = eligible(visible.flatMap((model) => model.targets));
  // Only targets that still exist and may still be chosen count: polling can retire one that was picked. They are
  // reviewed and sent in the list's order (model, then node), whatever order they were ticked in.
  const selected = eligible(models.flatMap((model) => model.targets)).filter((target) => chosen.has(key(target)));
  const hidden = selected.filter((target) => !shownTargets.includes(target)).length;
  const mayQueue = workspace.may_run && benchmark.enabled;

  const change = (targets: Target[], on: boolean) => setDrafts((before) => {
    const next = new Set(before.get(benchmark.id) ?? []);
    for (const target of targets) { if (on) next.add(key(target)); else next.delete(key(target)); }
    return new Map(before).set(benchmark.id, next);
  });
  const state = (targets: Target[]) => {
    const picked = targets.filter((target) => chosen.has(key(target))).length;
    return { checked: !!targets.length && picked === targets.length, some: picked > 0, disabled: !targets.length || !workspace.may_run };
  };
  const review = (open: boolean) => { setReviewing(open); onReview(open); };
  useEffect(() => { if (list.current) list.current.scrollTop = 0; }, [query]);

  const note = selected.length > 100 ? 'Choose at most 100 runs for this batch.'
    : hidden ? `${hidden} selected outside this search. Review includes all selections.`
      : 'Exact targets · active pairs excluded · one to 100 runs per batch';
  const modelsIn = new Set(selected.map((target) => target.target.model)).size;
  const nodesIn = new Set(selected.map((target) => target.node)).size;

  return (
    <Card title="Start a run">
      <div id="benchmark-start" className="flex flex-col gap-3">
        <p className="m-0 text-sm text-text-muted">Build a batch while following live work alongside it.</p>
        <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2">
          <Labelled id="benchmark" label="What to measure">
            <NativeSelect id="benchmark" value={benchmark.id} onChange={(event) => onBenchmark(event.target.value)}
              choices={workspace.benchmarks.map((item) => ({ value: item.id, label: item.name + (item.enabled ? '' : ' (disabled)') }))} />
          </Labelled>
          <Labelled id="benchmark-search" label="Find a model">
            <Input id="benchmark-search" type="search" placeholder="Search models…" value={search} onChange={(event) => setSearch(event.target.value)} />
          </Labelled>
        </div>
        {benchmark.summary && <p className="m-0 text-sm text-text-muted">{benchmark.summary}</p>}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm text-text-muted" data-model-count>{visible.length} of {models.length} models</span>
          <div className="flex flex-wrap gap-2">
            <Button data-select-gaps disabled={!workspace.may_run} onClick={() => change(shownTargets.filter((target) => target.missing), true)}>Select missing & changed</Button>
            <Button variant="ghost" data-clear-targets onClick={() => setDrafts((before) => new Map(before).set(benchmark.id, new Set()))}>Clear</Button>
          </div>
        </div>
        <fieldset className="m-0 border-0 p-0">
          <legend className="mb-2 text-sm font-semibold">Choose nodes · applies to visible models</legend>
          <div className="flex flex-wrap gap-2">
            {nodes.map((node) => {
              const targets = shownTargets.filter((target) => target.node === node.name);
              return (
                <label key={node.name} className="flex items-center gap-2 rounded-md border border-border px-2 py-1 text-sm" data-machine-lane={node.name}
                  title={`${node.state} · ${node.selectable} eligible models`}>
                  <TriCheck {...state(targets)} aria-label={`Select all models on ${node.name}`} onChange={(on) => change(targets, on)} />
                  <span>{nodeName(node.name)}</span><small className="text-text-muted" data-node-count>{targets.length}</small>
                </label>
              );
            })}
          </div>
        </fieldset>
        {!workspace.may_run && <p className="m-0 text-sm text-warning">The benchmark ability and a reachable compute service are required to start runs.</p>}
        <div ref={list} id="benchmark-models" className="max-h-[28rem] overflow-auto rounded-md border border-border" tabIndex={0} role="region"
          aria-label="Models and node targets" aria-describedby="benchmark-list-hint">
          <table className="w-full border-collapse text-sm">
            <thead className="sticky top-0 z-10 bg-surface"><tr className="border-b border-border text-left">
              <th scope="col" className="px-2 py-2"><label className="flex items-center gap-2">
                <TriCheck {...state(shownTargets)} aria-label="Select all visible models" onChange={(on) => change(shownTargets, on)} />Model</label></th>
              <th scope="col" className="px-2 py-2">Run on / saved score</th>
            </tr></thead>
            <tbody>
              {visible.map((model) => (
                <Tr key={model.id} data-model-row={model.id}>
                  <th scope="row" className="px-2 py-2 text-left align-middle font-normal">
                    <label className="flex min-w-0 items-center gap-2">
                      <TriCheck {...state(eligible(model.targets))} aria-label={`Select eligible nodes for ${model.id}`} onChange={(on) => change(eligible(model.targets), on)} />
                      <span className="min-w-0"><strong className="block break-words">{model.id}</strong>
                        <Sub>{model.kind === 'llm' ? 'LLM' : model.kind[0].toUpperCase() + model.kind.slice(1)}{model.engines.length ? ` · ${model.engines.join(', ')}` : ''}</Sub></span>
                    </label>
                  </th>
                  <Td><div className="flex flex-wrap gap-1">{model.targets.map((target) => (
                    <label key={target.node} data-target-choice className="inline-flex items-center gap-1 rounded-md border border-border px-1.5 py-0.5"
                      title={`${target.node} · ${target.reason || (target.result && target.missing ? 'Settings or environment changed' : target.missing ? 'Missing evidence' : 'Current evidence')}${target.context ? ` · ${target.context} context` : ''}`}>
                      <input type="checkbox" className="size-4 accent-highlight" aria-label={`Select ${model.id} at ${target.node}`} disabled={!!target.reason}
                        checked={chosen.has(key(target))} onChange={(event) => change([target], event.target.checked)} data-missing={String(target.missing)} />
                      <span className="text-sm">{nodeName(target.node)}</span>
                      {target.result
                        ? <><a className="text-sm" href={`/benchmarks/run/${encodeURIComponent(target.result.id)}`} aria-label={`${model.id} at ${target.node}: saved score ${number(target.result.score)}`}>{number(target.result.score)}</a><Flags run={target.result} /></>
                        : !target.reason && <small className="text-text-muted">· Not run</small>}
                      {target.reason && <small className="text-text-muted" title={target.reason}>· {blocked(target)}</small>}
                    </label>
                  ))}</div></Td>
                </Tr>
              ))}
              {!visible.length && <tr><td colSpan={2} className="px-2 py-4 text-text-muted">{models.length
                ? 'No models match this search. Clear the search to see all compatible models.'
                : 'No compatible models available here. Choose another test or add a model to a compute node.'}</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="m-0 text-sm text-text-muted" id="benchmark-list-hint">Scroll the model list for more. Selections stay included across searches.</p>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
          <div><strong data-selected-count>{plural(selected.length, 'run')} selected</strong><Sub><span data-selection-note>{note}</span></Sub></div>
          <Button variant="primary" data-queue-selected disabled={!selected.length || selected.length > 100 || !mayQueue} onClick={() => review(true)}>Review & queue</Button>
        </div>
      </div>
      <Modal open={reviewing} onOpenChange={review} title="Review this batch" wide>
        <div id="benchmark-review" className="flex flex-col gap-3">
          <p className="m-0" data-review-summary>{plural(selected.length, 'run')} · {plural(modelsIn, 'model')} · {plural(nodesIn, 'node')} · {benchmark.name}</p>
          <div className="max-h-80 overflow-auto"><table className="w-full border-collapse text-sm" aria-label="Exact run targets">
            <thead><tr className="border-b border-border text-left"><th scope="col" className="px-2 py-1">Model</th><th scope="col" className="px-2 py-1">Node</th></tr></thead>
            <tbody>{selected.map((target) => <Tr key={key(target)}><Td className="font-semibold">{target.target.model}</Td><Td>{target.node}</Td></Tr>)}</tbody>
          </table></div>
          <p className="m-0 text-sm text-text-muted">Runs use the current settings on each selected node. Admission and permissions are rechecked before execution. Global pause applies to running work too.</p>
          <SessionForm action={action} fields={{ ...back, benchmark: benchmark.id }} repeated={selected.map((target) => ['run-target', JSON.stringify(target.target)])}>
            {(ready) => <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="primary" data-confirm-batch disabled={!ready || !selected.length || selected.length > 100}>Queue reviewed runs</Button>
              <Button variant="ghost" onClick={() => review(false)}>Back to setup</Button>
            </div>}
          </SessionForm>
        </div>
      </Modal>
    </Card>
  );
}

/** Pause or resume, and stop, one run: posted to `/benchmarks/control`, which answers back to this page. */
function Controls({ run, back }: { run: QueuedRun; back: Return }) {
  if (!run.may_control) return null;
  const at = `${run.model} at ${run.location}`;
  const fields = { ...back, run: run.id };
  return (
    <div className="flex gap-1">
      {run.state !== 'creating' && (
        <SessionForm action="/benchmarks/control" fields={fields}>
          {(ready) => <Button type="submit" name="action" value={run.state === 'paused' ? 'resume' : 'pause'} disabled={!ready}
            aria-label={`${run.state === 'paused' ? 'Resume' : 'Pause'} ${at}`}>{run.state === 'paused' ? 'Resume' : 'Pause'}</Button>}
        </SessionForm>
      )}
      <TwoClickSubmit action="/benchmarks/control" fields={fields} name="action" value="stop" label="Stop" confirm="Confirm stop" ariaLabel={`Stop ${at}`} />
    </div>
  );
}

const clock = (seconds: number | null | undefined) => {
  if (typeof seconds !== 'number') return 'Estimating…';
  const whole = Math.trunc(seconds);
  return [Math.trunc(whole / 3600), Math.trunc(whole / 60) % 60, whole % 60].map((part) => String(part).padStart(2, '0')).join(':');
};

/** What a running run has done: its progress, time spent and left, its newest log lines and live measurements. */
function Progress({ live, zone }: { live: Live; zone: (at: string | null) => string }) {
  const { progress } = live;
  const log = useRef<HTMLPreElement>(null);
  useEffect(() => { if (log.current) log.current.scrollTop = log.current.scrollHeight; }, [live.messages.length]);
  const percent = typeof progress.percent === 'number' ? progress.percent : null;
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-2 sm:grid-cols-[minmax(0,2fr)_1fr_1fr]">
        <div className="relative overflow-hidden rounded-md border border-border bg-surface-sunken p-2" role="progressbar" aria-label="Benchmark progress"
          aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined}>
          <span className="absolute inset-y-0 left-0 bg-highlight-soft" style={{ width: `${percent ?? 0}%` }} aria-hidden="true" />
          <strong className="relative text-sm">{progress.completed ?? 0}{typeof progress.total === 'number'
            ? ` / ${progress.total} samples · ${Math.round(percent ?? 0)}%` : ` probes completed${progress.adaptive ? ' · adaptive search' : ''}`}</strong>
        </div>
        <div><Sub>Time elapsed</Sub><strong>{clock(progress.elapsed_seconds)}</strong></div>
        <div><Sub>Estimated time remaining</Sub><strong>{progress.eta_overdue ? 'Taking longer than estimated'
          : typeof progress.eta_seconds === 'number' ? `~ ${clock(progress.eta_seconds)}` : 'Estimating…'}</strong></div>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <div className="min-w-0"><h3 className="m-0 mb-1 text-sm font-semibold">Log</h3>
          <pre ref={log} className="m-0 max-h-48 overflow-auto rounded-md border border-border bg-surface-sunken p-2 text-xs whitespace-pre-wrap" tabIndex={0}
            aria-label="Latest benchmark log">{live.messages.map((message) => `${zone(message.at)} ${message.text}`).join('\n')}</pre></div>
        <div className="min-w-0"><h3 className="m-0 mb-1 text-sm font-semibold">Live measurements</h3>
          <table className="w-full border-collapse text-sm"><tbody>
            {Object.entries(live.metrics).map(([name, value]) => <Tr key={name}><th scope="row" className="px-2 py-1 text-left font-normal break-all">{name}</th>
              <Td className="text-right">{number(value, name.endsWith('_seconds') ? 's' : '')}</Td></Tr>)}
            {!Object.keys(live.metrics).length && <tr><td className="px-2 py-1 text-text-muted">Measurements appear after each completed sample.</td></tr>}
          </tbody></table></div>
      </div>
    </div>
  );
}

/** Running now: each running run with its controls and progress. */
function Running({ workspace, back, zone }: { workspace: Workspace; back: Return; zone: (at: string | null) => string }) {
  return (
    <Card title="Running now" actions={<Badge tone="info">{workspace.running.length} active</Badge>}>
      <div id="benchmark-active" className="flex flex-col gap-4">
        {workspace.running.map(({ run, live }) => (
          <article key={run.id} aria-label={`${run.model} at ${run.location}`} className="flex flex-col gap-2 border-b border-border pb-4 last:border-0 last:pb-0">
            <div className="flex flex-wrap justify-between gap-2"><a href={`/benchmarks/run/${encodeURIComponent(run.id)}`}><strong>{run.model}</strong></a><Badge tone="info">{run.location}</Badge></div>
            <p className="m-0 text-sm text-text-muted">{run.benchmark} · v{run.version} · {run.state}</p>
            <Controls run={run} back={back} />
            {live ? <Progress live={live} zone={zone} /> : <p className="m-0 text-sm text-warning">Live details could not be refreshed. Last known run is retained; retrying shortly.</p>}
          </article>
        ))}
        {!workspace.running.length && <p className="m-0 text-sm text-text-muted">No benchmark is running.</p>}
      </div>
    </Card>
  );
}

/** Benchmark queue: oldest first, with Pause all / Resume all and Clear queue for those who may stop work. */
function Queue({ workspace, back }: { workspace: Workspace; back: Return }) {
  const actions = workspace.may_run && workspace.may_stop && (
    <span className="flex gap-2">
      <SessionForm action="/benchmarks/control" fields={back}>
        {(ready) => <Button type="submit" name="action" value={workspace.paused ? 'resume' : 'pause'} disabled={!ready}>{workspace.paused ? 'Resume all' : 'Pause all'}</Button>}
      </SessionForm>
      <TwoClickSubmit action="/benchmarks/control" fields={back} name="action" value="clear" label="Clear queue" confirm="Confirm clear" />
    </span>
  );
  return (
    <Card title={`Benchmark queue${workspace.paused ? ' · Paused' : ''}`} actions={actions || undefined}>
      <div id="benchmark-queue" className="flex flex-col gap-2">
        <div className="max-h-[26rem] overflow-auto" tabIndex={0} role="region" aria-label="Benchmark queue">
          <table className="w-full border-collapse text-sm">
            <thead><tr className="border-b border-border text-left">{['Model', 'Node', 'Benchmark', 'Progress', 'State', 'Controls'].map((name) =>
              <th key={name} scope="col" className="px-2 py-2 font-semibold">{name}</th>)}</tr></thead>
            <tbody>
              {workspace.queue.map((run) => (
                <Tr key={run.id} data-queued-run={run.id}>
                  <th scope="row" className="px-2 py-2 text-left font-semibold"><a href={`/benchmarks/run/${encodeURIComponent(run.id)}`}>{run.model}</a><Sub>{run.id}</Sub></th>
                  <Td>{run.location}</Td>
                  <Td>{run.benchmark}<Sub>v{run.version}</Sub></Td>
                  <Td>{run.samples_count} samples</Td>
                  <Td>{run.state}{run.state === 'creating' && <Sub>Checking task acceptance before retrying.</Sub>}{run.reason && <Sub>{run.reason}</Sub>}</Td>
                  <Td><Controls run={run} back={back} /></Td>
                </Tr>
              ))}
              {!workspace.queue.length && <tr><td colSpan={6} className="px-2 py-4 text-text-muted">No benchmark runs queued.</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="m-0 text-sm text-text-muted">Oldest first · one benchmark at a time · yields to user requests. Pause all also yields running work; completed samples are kept.</p>
      </div>
    </Card>
  );
}

/**
 * The run workspace shared by Node measurements and (in wave 3) Runs: Start a run beside Running now and the
 * Benchmark queue. Queueing and the run controls are the existing POST forms; `back` says where they answer to.
 * `onHold` tells the page to hold its polling while a batch is being reviewed.
 */
export function RunWorkspace({ workspace, back, action, onBenchmark, onHold, zone }: {
  workspace: Workspace; back: Return; action: string; onBenchmark: (id: string) => void; onHold: (held: boolean) => void;
  zone: (at: string | null) => string;
}) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
      <div id="benchmark-choice" className="min-w-0"><StartRun workspace={workspace} back={back} action={action} onBenchmark={onBenchmark} onReview={onHold} /></div>
      <aside className="flex min-w-0 flex-col gap-4" aria-label="Running benchmarks and queue">
        <Running workspace={workspace} back={back} zone={zone} />
        <Queue workspace={workspace} back={back} />
      </aside>
    </div>
  );
}
