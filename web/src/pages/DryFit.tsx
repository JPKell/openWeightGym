import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Badge, Button, Card, Input, PageHeader, Skeleton } from '@jpkell/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { shellQuery } from '../api';
import { ChoicePills, Pills } from '../components/links';
import { NativeSelect } from '../components/NativeSelect';
import { useAddressState } from '../hooks/address';
import { More } from './settings/SettingField';
import { Loadouts, RolePreview, type Loadouts as LoadoutList, type Review } from './dry-fit/Loadouts';
import {
  allocation, autoFit, bounds, canAutoFit, colourOf, draftKey, gib, judge, keepDraft, KINDS, memoryText, overrideLimits, placementOf,
  restoreDraft, selectedOf, selectionCount, sliderRange, tokens, totalOf, typeContext, unknownOf,
  type FitModel, type Invalid, type Resource, type Verdict, type Workspace,
} from './dry-fit/plan';

/** What `GET /api/v1/dry-fit?machine=` answers. */
export type FitAnswer = { nodes: string[]; machine: string; workspace: Workspace; loadouts: LoadoutList; roles: boolean };

const failure = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);
const TYPES = [['all', 'All types'], ['llm', 'LLM'], ['rerank', 'Reranker'], ['audio', 'Audio'], ['image', 'Image'], ['video', 'Video'], ['classifier', 'Classifier']] as const;
const TONES: Record<string, 'info' | 'highlight' | 'warning' | 'success' | 'neutral'> = {
  llm: 'info', rerank: 'highlight', classifier: 'warning', audio: 'success', image: 'highlight', video: 'highlight',
};
type Plan = { machine: string; models: FitModel[]; invalid: Invalid };

/**
 * Dry fit (`/dry-fit`): plan which of one compute node's models fit in its memory together, at which contexts and on
 * which cards, without loading anything. The node is kept in the address. The selection is a browser-local draft for
 * each account and node, kept across reloads and node switches. A selection can be saved as a named load-out on the
 * node, reviewed, applied and requested (loaded and held for ten minutes); that part changes the node, after a review.
 */
export function DryFit() {
  const [machine, setMachine] = useAddressState('machine', '');
  const client = useQueryClient();
  const identity = useQuery(shellQuery(location.pathname)).data?.person?.identity ?? '';
  const found = useQuery({
    queryKey: ['dry-fit', machine],
    queryFn: () => apiFetch<FitAnswer>(`/api/v1/dry-fit${machine ? `?machine=${encodeURIComponent(machine)}` : ''}`),
  });
  const data = found.data;
  const [plan, setPlan] = useState<Plan | null>(null);
  const [said, setSaid] = useState<{ text: string; failed?: boolean } | null>(null);
  const [message, setMessage] = useState('');
  const [review, setReview] = useState<Review | null>(null);
  const key = data ? draftKey(identity, data.machine) : '';

  // A node's plan starts from what is loaded there, unless this tab kept a draft for it.
  useEffect(() => {
    if (!data || plan?.machine === data.machine) return;
    const restored = data.workspace.available ? restoreDraft(key, data.workspace.models) : null;
    setPlan({ machine: data.machine, models: restored?.models ?? data.workspace.models, invalid: restored?.invalid ?? {} });
    setMessage(restored?.said ?? '');
    setReview(null);
  }, [data, plan?.machine, key]);
  useEffect(() => {
    if (plan && data?.workspace.available && plan.machine === data.machine) keepDraft(key, plan.models, plan.invalid);
  }, [plan, data, key]);

  const workspace = data?.workspace;
  const models = plan?.models ?? [];
  const invalid = plan?.invalid ?? {};
  const change = (next: { models: FitModel[]; invalid?: Invalid }) => setPlan((was) => was && ({ ...was, models: next.models, invalid: next.invalid ?? was.invalid }));
  const update = (id: string, values: Partial<FitModel>) => change({ models: models.map((one) => one.id === id ? { ...one, ...values } : one) });
  const deselect = (id: string) => {
    const { [id]: _, ...rest } = invalid;
    change({ models: models.map((one) => one.id === id ? { ...one, selected: false } : one), invalid: rest });
  };

  const send = async (body: Record<string, unknown>) => {
    try {
      const answer = await apiFetch<{ said?: string; review?: Review }>('/api/v1/dry-fit', { method: 'POST', json: { machine: data?.machine, ...body } });
      if (answer.review) { setReview(answer.review); setSaid(null); } else { setReview(null); setSaid({ text: answer.said ?? 'Done.' }); }
      await client.invalidateQueries({ queryKey: ['dry-fit'] });
      return true;
    } catch (error) {
      setSaid({ text: failure(error, 'The operation failed.'), failed: true });
      await client.invalidateQueries({ queryKey: ['dry-fit'] });  // as the page was drawn again after a refusal
      return false;
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Dry fit" />
      <div id="fit-said" role="status" aria-live="polite">{said && <Alert tone={said.failed ? 'danger' : 'success'} title={said.text} />}</div>
      {data && data.nodes.length > 0 && (
        <Pills label="Compute node" items={data.nodes.map((name) => ({
          label: name, href: `/dry-fit?machine=${encodeURIComponent(name)}`, current: name === data.machine,
          go: () => { setSaid(null); setMachine(name); },
        }))} />
      )}
      {found.error && !data && <Alert tone="danger" title={failure(found.error, 'The node’s models could not be read. Try again.')} />}
      {!data && !found.error && <Skeleton className="h-64" aria-label="Loading the node’s models…" />}
      {data && workspace && plan?.machine === data.machine && (
        <div id="fit-workspace" className="flex flex-col gap-4">
          {!workspace.available && <Alert tone="warning" title={`Node ${data.machine} is unavailable. Capacity is unknown; reconnect before saving or loading a set.`} />}
          <p id="fit-message" className="text-sm" role="status" aria-live="polite">{message}</p>
          <Capacity models={models} workspace={workspace} invalid={invalid} />
          <div className="grid items-start gap-4 lg:grid-cols-[330px_minmax(0,1fr)]">
            <Catalogue machine={data.machine} models={models} resources={workspace.resources} onTick={(id, on) => on
              ? update(id, { selected: true }) : deselect(id)} />
            <Tuning models={models} workspace={workspace} invalid={invalid} change={change} update={update} deselect={deselect}
              onAuto={() => { const fitted = autoFit(models, workspace.resources, workspace.available); change({ models: fitted.models }); setMessage(fitted.said); }}
              onClear={() => change({ models: models.map((one) => ({ ...one, selected: false })), invalid: {} })} />
          </div>
          <p className="text-sm text-text-muted">Memory is a planning estimate. Fixed image/audio envelopes do not have a token context; LLM context is its total token pool, including prompt and reply. A saved set supports up to 16 models; actual loading requires a fresh review.</p>
          <Loadouts machine={data.machine} workspace={workspace} loadouts={data.loadouts} models={models} invalid={invalid} review={review} send={send}
            onSelect={(next, words) => { change({ models: next, invalid: {} }); setMessage(words); }} />
          {data.roles && <RolePreview machine={data.machine} on={selectedOf(models).map((one) => one.name)} />}
        </div>
      )}
    </div>
  );
}

/** The combined verdict and a bar for each memory pool, with each selected model's share in its colour. */
function Capacity({ models, workspace, invalid }: { models: FitModel[]; workspace: Workspace; invalid: Invalid }) {
  const verdict = judge(models, workspace.resources, workspace.available, invalid);
  const tone = verdict.state === 'fits' ? 'border-success/30 bg-success-soft text-success'
    : verdict.state === 'over' || verdict.state === 'blocked' ? 'border-danger/30 bg-danger-soft text-danger' : 'border-border bg-surface-sunken text-text-muted';
  const notes = workspace.resources.filter((one) => one.service_limit).map((one) =>
    `Service memory ceiling: ${gib(one.service_limit as number)}; current cgroup room: ${one.service_available === null || one.service_available === undefined ? 'unknown' : gib(one.service_available)}. RSS planning does not replace cgroup admission.`).join(' ');
  return (
    <section id="capacity" aria-label="Combined memory preview" className="lg:sticky lg:top-2 lg:z-10">
      <Card>
        <div className="grid gap-4 lg:grid-cols-[minmax(200px,.6fr)_minmax(0,1.4fr)]">
          <div id="verdict" data-state={verdict.state} role="status" aria-live="polite" className={`rounded border p-2 ${tone}`}>
            <strong id="verdict-title">{verdict.title}</strong>
            {verdict.state !== 'fits' && <p id="verdict-detail" className="mt-1 text-sm">{verdict.detail}</p>}
          </div>
          <div id="resources" className="flex flex-col gap-4 md:flex-row">
            {workspace.resources.map((resource) => <Pool key={resource.id} resource={resource} resources={workspace.resources} models={models} verdict={verdict} />)}
          </div>
          <div className="text-sm lg:col-span-2">
            <More summary="Memory accounting">
              <p>VRAM and system RAM are separate budgets. Integrated graphics do not add another memory pool. Host headroom, other use and the node’s model RAM limit are accounted for; service memory ceilings and protected work are rechecked when loading.</p>
              <p>{workspace.ram_offload ? 'CUDA RAM offload is enabled on this node. A measured host allocation is required before estimating its combined fit.' : 'GPU overflow is not assumed to spill into RAM. Hybrid engines count their full configured host reservation.'}</p>
              {notes && <p id="memory-notes">{notes}</p>}
              <p className="flex flex-wrap gap-3 text-text-muted">
                <span><i className="mr-1 inline-block size-2 rounded-sm bg-text-muted" />Other use</span>
                <span><i className="mr-1 inline-block size-2 rounded-sm bg-info" />Selected models</span>
                <span><i className="mr-1 inline-block size-2 rounded-sm border border-text-muted" />Kept free</span>
              </p>
            </More>
          </div>
        </div>
      </Card>
    </section>
  );
}

function Pool({ resource, resources, models, verdict }: { resource: Resource; resources: Resource[]; models: FitModel[]; verdict: Verdict }) {
  const used = verdict.used[resource.id] ?? 0;
  const free = resource.budget === null ? null : resource.budget - used;
  const other = resource.other || 0, kept = resource.reserve, policy = resource.policy_reserved || 0;
  const scale = Math.max(resource.total || 0, used + other + kept + policy, 1);
  const segments: { amount: number; label: string; colour?: string; className?: string }[] = [];
  if (resource.budget !== null) segments.push({ amount: other, label: 'Other use', className: 'bg-text-muted' });
  selectedOf(models).forEach((model) => {
    const amount = allocation(model, resources)[resource.id];
    if (amount) segments.push({ amount, label: model.name, colour: colourOf(models, model) });
  });
  if (resource.total) {
    segments.push({ amount: Math.max(0, resource.total - other - kept - policy - used), label: 'Unallocated model budget', colour: 'transparent' });
    segments.push({ amount: policy, label: 'Outside current model budget', className: 'bg-text-muted' });
    segments.push({ amount: kept, label: 'Kept free', className: 'bg-[repeating-linear-gradient(135deg,var(--color-text-muted)_0,var(--color-text-muted)_2px,transparent_2px,transparent_5px)]' });
  }
  const left = free === null ? 'budget unknown' : `${gib(Math.abs(free))} ${free < 0 ? 'over budget' : 'left'}`;
  return (
    <section className="min-w-0 flex-1" aria-label={resource.name} data-card={resource.id}>
      <div className="mb-2 flex justify-between gap-2"><strong>{resource.name}</strong>
        <span className="whitespace-nowrap text-xs text-text-muted">{resource.total ? `${gib(resource.total)} physical` : 'Capacity unknown'}</span></div>
      <div className="mb-2 flex flex-wrap items-baseline gap-2"><strong className="text-xl tabular-nums">{gib(used)}</strong>
        <span className="text-sm text-text-muted">{verdict.state === 'unknown' ? 'known allocations only' : free === null ? 'budget unknown' : `${gib(Math.abs(free))} ${free < 0 ? 'over budget' : 'left for models'}`}</span></div>
      {resource.budget !== null && (
        <div className="mb-2 flex h-2 overflow-hidden rounded bg-surface-sunken" role="img" aria-label={`${resource.name}: ${gib(used)} known selected allocations; ${left}`}>
          {segments.map((segment, index) => (
            <span key={index} title={`${segment.label}: ${gib(segment.amount)}`} className={segment.className}
              style={{ width: `${segment.amount / scale * 100}%`, ...(segment.colour ? { backgroundColor: segment.colour } : {}) }} />
          ))}
        </div>
      )}
      <p className="text-xs text-text-muted">{resource.budget === null ? 'Memory telemetry is unavailable; capacity is not assumed.'
        : `${gib(other)} other use · ${gib(kept)} kept free${resource.configured_limit ? ` · ${gib(resource.configured_limit)} model RAM limit` : ''}${policy ? ` · ${gib(policy)} outside current model budget` : ''}`}</p>
    </section>
  );
}

/** The node's models to choose from: search, type and order; ticking one adds it to the plan. */
function Catalogue({ machine, models, resources, onTick }: {
  machine: string; models: FitModel[]; resources: Resource[]; onTick: (id: string, on: boolean) => void;
}) {
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState('all');
  const [order, setOrder] = useState('name');
  const list = useRef<HTMLDivElement>(null);
  const shown = useMemo(() => models
    .filter((model) => (kind === 'all' || model.kind === kind) && `${model.name} ${model.engine}`.toLowerCase().includes(search.toLowerCase()))
    .sort((a, b) => (order === 'memory' ? totalOf(a, resources) - totalOf(b, resources) : order === 'selected' ? Number(b.selected) - Number(a.selected) : 0)
      || a.name.localeCompare(b.name)), [models, kind, search, order, resources]);
  const reset = () => { if (list.current) list.current.scrollTop = 0; };
  return (
    <aside id="catalogue" aria-label="Node model catalogue">
      <Card title={`Available on ${machine}`}>
        <div className="-mx-4 flex flex-col">
          <div className="flex flex-col gap-2 border-b border-border px-4 pb-3">
            <p className="text-sm text-text-muted">Choose models to tune together.</p>
            <Input id="catalogue-search" type="search" placeholder="Find a local model…" aria-label="Search model catalogue" value={search}
              onChange={(event) => { setSearch(event.target.value); reset(); }} />
            <div className="flex gap-2">
              <NativeSelect id="catalogue-kind" aria-label="Catalogue model type" value={kind} choices={TYPES.map(([value, label]) => ({ value, label }))}
                onChange={(event) => { setKind(event.target.value); reset(); }} />
              <NativeSelect id="catalogue-sort" aria-label="Sort model catalogue" value={order}
                choices={[{ value: 'name', label: 'Name A–Z' }, { value: 'memory', label: 'Smallest memory' }, { value: 'selected', label: 'Selected first' }]}
                onChange={(event) => { setOrder(event.target.value); reset(); }} />
            </div>
          </div>
          <div id="catalogue-list" ref={list} tabIndex={0} aria-label="Available model choices" className="max-h-[430px] overflow-auto lg:max-h-[430px] max-lg:max-h-[260px]">
            {shown.map((model) => (
              <label key={model.id} title={model.enabled ? `${model.engine} · ${memoryText(model, resources)}` : 'This model location is disabled.'}
                className={`fit-catalogue-item grid min-h-10 cursor-pointer grid-cols-[1rem_minmax(0,1fr)_auto] items-center gap-2 border-b border-border px-4 py-2 hover:bg-surface-sunken ${model.selected ? 'bg-highlight-soft' : ''}`}>
                <input type="checkbox" data-catalogue-select data-model-id={model.id} aria-label={`Select ${model.name}`} checked={model.selected}
                  disabled={!model.enabled || !model.placements.length} onChange={(event) => onTick(model.id, event.target.checked)} />
                <span className="min-w-0"><strong className="block font-medium [overflow-wrap:anywhere]">{model.name}</strong></span>
                <span data-catalogue-kind=""><Badge tone="neutral">{(KINDS[model.kind] ?? KINDS.llm).label}</Badge></span>
              </label>
            ))}
            {!shown.length && <p className="px-4 py-3 text-sm text-text-muted">{models.length ? 'No matches. Clear the search or change type.' : 'No local models. Add a model on this node first.'}</p>}
          </div>
          <p id="catalogue-count" className="border-t border-border px-4 pt-3 text-sm">{`${shown.length} of ${models.length} models · ${selectedOf(models).length} selected`}</p>
        </div>
      </Card>
    </aside>
  );
}

/** The selected models: placement, context with its slider, Lock and Override limits, and the memory each takes. */
function Tuning({ models, workspace, invalid, change, update, deselect, onAuto, onClear }: {
  models: FitModel[]; workspace: Workspace; invalid: Invalid;
  change: (next: { models: FitModel[]; invalid?: Invalid }) => void; update: (id: string, values: Partial<FitModel>) => void;
  deselect: (id: string) => void; onAuto: () => void; onClear: () => void;
}) {
  const [kind, setKind] = useState('all');
  const [search, setSearch] = useState('');
  const chosen = selectedOf(models);
  const hidden = (model: FitModel) => (kind !== 'all' && model.kind !== kind) || !model.name.toLowerCase().includes(search.toLowerCase());
  const shown = chosen.filter((model) => !hidden(model)).length;
  return (
    <section id="tuning" aria-label="Selected models and context tuning" className="min-w-0">
      <Card>
        <div className="-mx-4 flex flex-col">
          <div className="flex flex-col gap-2 border-b border-border px-4 pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <strong id="selection-count" className="text-sm">{selectionCount(models)}</strong>
              <Button id="fit-auto" type="button" variant="secondary" disabled={!canAutoFit(models, workspace.resources, workspace.available, invalid)}
                title="Automatically fit within configured context limits; lock custom values to keep them." onClick={onAuto}>Fit unlocked contexts</Button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <ChoicePills label="Selected model type" value={kind} onChange={setKind}
                items={TYPES.map(([value, label]) => ({ value, label: value === 'all' ? 'All' : label, data: { 'fit-kind': value } }))} />
              <Input id="search" type="search" placeholder="Filter selected rows…" aria-label="Filter selected models" value={search}
                className="ml-auto w-60 max-w-full" onChange={(event) => setSearch(event.target.value)} />
            </div>
          </div>
          <form id="fit-editor" aria-label="Dry fit selection" noValidate onSubmit={(event) => event.preventDefault()}>
            <div className="fit-row-scroll max-h-[430px] overflow-auto max-md:max-h-[55dvh]" tabIndex={0} aria-label="Model tuning rows">
              <table id="fit-table" aria-label="Selected model settings" className="w-full table-fixed border-collapse text-sm max-md:block">
                <thead className="sticky top-0 z-[2] bg-surface max-md:hidden">
                  <tr className="border-b border-border text-left">
                    <th scope="col" className="w-[29%] px-3 py-2">Model</th><th scope="col" className="w-[21%] px-3 py-2">Placement</th>
                    <th scope="col" className="w-[33%] px-3 py-2">Context · tokens / fixed profile</th><th scope="col" className="w-[17%] px-3 py-2">Memory</th>
                  </tr>
                </thead>
                <tbody id="fit-picks" className="max-md:block">
                  {chosen.map((model) => (
                    <Row key={model.id} model={model} models={models} resources={workspace.resources} typed={invalid[model.id]} hidden={hidden(model)}
                      onDeselect={() => deselect(model.id)} onChange={(values) => update(model.id, values)}
                      onType={(typed) => change(typeContext(models, invalid, model.id, typed))}
                      onOverride={(on) => change(overrideLimits(models, invalid, model.id, on))} />
                  ))}
                </tbody>
              </table>
            </div>
          </form>
          {!shown && <p id="fit-none" className="px-4 py-3 text-sm text-text-muted">{chosen.length ? 'No selected rows match this filter. The combined budget still includes every selected model.' : 'Choose models from this node’s catalogue to start tuning.'}</p>}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 pt-2 text-sm text-text-muted">
            <span id="visible-count">{`${shown} rows shown · ${chosen.length} selected across all types`}</span>
            <Button id="clear" type="button" variant="secondary" onClick={onClear}>Clear selection</Button>
          </div>
        </div>
      </Card>
    </section>
  );
}

function Row({ model, models, resources, typed, hidden, onDeselect, onChange, onType, onOverride }: {
  model: FitModel; models: FitModel[]; resources: Resource[]; typed?: string; hidden: boolean;
  onDeselect: () => void; onChange: (values: Partial<FitModel>) => void; onType: (typed: string) => void; onOverride: (on: boolean) => void;
}) {
  const prefix = `fit-${models.indexOf(model)}`;
  const type = KINDS[model.kind] ?? KINDS.llm;
  const place = placementOf(model);
  const [minimum, maximum] = bounds(model);
  const [low, high] = sliderRange(model);
  const configured = `Configured: ${tokens(model.min)}–${tokens(model.max)} total tokens${model.override_limits ? ' · limits overridden; enter a custom value in the number field' : ''}`;
  const number = useRef<HTMLInputElement>(null);
  useEffect(() => { number.current?.setCustomValidity(typed === undefined ? '' : `Enter ${minimum}–${maximum} whole tokens.`); }, [typed, minimum, maximum]);
  const detail = `${model.engine}${model.fixed ? '' : ` · ${model.shared_context ? 'shared' : 'fixed'} slots × ${Number.isInteger(model.parallel) && (model.parallel as number) > 0 ? model.parallel : 'auto'}`}`;
  const guessed = place?.guessed ?? model.guessed;
  return (
    <tr className="fit-model is-selected border-b border-border max-md:grid max-md:grid-cols-[minmax(0,1fr)_minmax(100px,.6fr)] max-md:gap-2 max-md:p-3"
      data-model={model.name} data-model-id={model.id} hidden={hidden}
      style={{ boxShadow: `inset 3px 0 ${colourOf(models, model)}` }}>
      <td className="px-3 py-2 max-md:col-span-2 max-md:block max-md:p-0">
        <div className="flex items-center gap-2">
          <input type="checkbox" id={`${prefix}-on`} data-select checked onChange={onDeselect} />
          <div className="min-w-0">
            <label htmlFor={`${prefix}-on`} className="block cursor-pointer font-semibold [overflow-wrap:anywhere]" data-name="">{model.name}</label>
            <span className="block text-xs text-text-muted">{detail}</span>
            {!model.fixed && (
              <label className="flex items-center gap-1 text-xs">
                <input type="checkbox" role="switch" id={`${prefix}-override`} data-context-override checked={Boolean(model.override_limits)}
                  aria-label={`Allow context outside limits for ${model.name}`} aria-describedby={`${prefix}-bounds`}
                  title={`Allow custom context outside ${tokens(model.min)}–${tokens(model.max)} tokens. Auto fit still uses configured limits; lock custom values to keep them.`}
                  onChange={(event) => onOverride(event.target.checked)} />
                <span>Override limits</span>
              </label>
            )}
          </div>
          <span className="ml-auto max-lg:hidden" data-kind=""><Badge tone={TONES[model.kind] ?? 'info'}>{type.label}</Badge></span>
        </div>
      </td>
      <td className="px-3 py-2 max-md:block max-md:p-0">
        <label htmlFor={`${prefix}-placement`} className="sr-only">{`Placement for ${model.name}`}</label>
        <NativeSelect id={`${prefix}-placement`} data-placement="" value={String(model.placement)}
          choices={model.placements.length ? model.placements.map((one, index) => ({ value: String(index), label: one.label })) : [{ value: '0', label: 'No eligible devices' }]}
          onChange={(event) => onChange({ placement: Number(event.target.value) })} />
      </td>
      <td className="px-3 py-2 max-md:col-span-2 max-md:row-start-3 max-md:block max-md:p-0">
        {model.fixed ? <span className="text-sm text-text-muted">{`${model.profile_label || model.kind} · fixed envelope`}</span> : (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <label htmlFor={`${prefix}-context`} className="sr-only">{`Context tokens for ${model.name}`}</label>
            <input type="range" step={1} min={low} max={high} value={model.context ?? low} data-slider="" className="fit-context h-3 min-w-12 basis-full"
              aria-label={`Context slider for ${model.name}`} title={configured} onChange={(event) => onType(event.target.value)} />
            <input ref={number} id={`${prefix}-context`} type="number" step={1} required min={minimum} max={maximum} data-context=""
              className={`${place?.cards.length ? 'fit-context-number' : 'fit-cpu-context'} w-28 rounded border border-border bg-surface px-2 py-1`}
              value={typed ?? model.context ?? ''} title={configured} aria-describedby={`${prefix}-bounds`} onChange={(event) => onType(event.target.value)} />
            <label className="flex items-center gap-1 whitespace-nowrap text-xs">
              <input type="checkbox" data-lock checked={model.locked} aria-label={`Lock context for ${model.name}`} onChange={(event) => onChange({ locked: event.target.checked })} />
              <span>Lock</span>
            </label>
            <span id={`${prefix}-bounds`} className="sr-only">{configured}</span>
          </div>
        )}
      </td>
      <td className="px-3 py-2 text-sm max-md:block max-md:p-0 max-md:text-right">
        <strong className="font-medium" data-memory="" title={model.ram_note + (guessed ? '; interpolated/estimated VRAM curve' : '')}>
          {unknownOf(model) ? 'Unknown / unqualified' : memoryText(model, resources)}</strong>
        <span className="sr-only">{[place?.note, model.ram_note].filter(Boolean).join(' · ')}</span>
      </td>
    </tr>
  );
}
