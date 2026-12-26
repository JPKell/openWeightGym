import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Badge, Button, Card, cn, Input, PageHeader, Skeleton, StatTile } from '@jpkell/ui';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState, type FormEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { shellQuery } from '../api';
import { Labelled } from '../components/Labelled';
import { ButtonLink, Pills } from '../components/links';
import { NativeSelect } from '../components/NativeSelect';
import { stateWords } from './compute-nodes/api';
import { Table, Td, Tr } from '../components/Table';
import { TwoClickButton } from '../components/TwoClickButton';
import { isoOf, size } from '../format';
import { keepInAddress, setAddressParams, useAddress, useAddressState } from '../hooks/address';
import { usePolling } from '../hooks/polling';
import { formatInstant, type TimePreferences } from '../time';

interface Measurement { context: number; mib?: number[]; error?: string }
/** One copy of a model on one node, as the node's catalogue keeps it. */
export interface Copy {
  name: string; machine?: string; engine?: string; size?: number | null; loaded?: string | null; cards?: string[]; stale?: boolean;
  running?: number; waiting?: number; context_loaded?: number; unavailable?: boolean; last_used?: number | string | null;
  min_context?: number; flags?: Record<string, unknown>; measurements?: Measurement[]; measured?: Measurement | null;
  capabilities?: { classifier?: string }; audiocpp?: { kind?: string; family?: string }; sdcpp?: { family?: string };
}
export interface Placement { node: string; state: string; label: string; href: string; disabled: boolean; copy: Copy }
export interface CatalogueRow {
  name: string; engine: string; vision: boolean; alone: boolean; adapters: string[]; kind: string; order: number | null;
  fingerprint: string; size: number | null | undefined; href: string; family: string; decision: string; contexts: number[];
  sizes: number[]; active: number; in_use: number; search: string; placements: Placement[];
}
interface Run { node: string; by: string; now?: string; done: string[]; left: string[]; failed: Record<string, string>; ended?: string; since?: number }
export interface Installation {
  id: string; name: string; machine: string; destination?: string; state: string; file?: string; working_machine?: string; why?: string;
  of?: number; done?: number; progress_available?: boolean; moved_from?: string; can_retry?: boolean; href: string;
}
interface NodeChoice { name: string; state?: string; accepting_work?: boolean; lifecycle?: string }
interface Adaptor { id: string; available: boolean; adaptor: { plugin: string; instance: string; profile: string } }
/** `GET /api/v1/models` (`models_api` in `weightroom/app.py`). */
export interface ModelsFound {
  kind: string; kinds: { value: string; label: string }[]; node: string; nodes: NodeChoice[];
  catalogue: { rows: CatalogueRow[]; installations: number; nodes: number; active: number; in_use: number; offline: string[] };
  installations: Installation[]; measuring: { models: string[]; running: Run[]; runs: Run[] };
  adaptor_models: Adaptor[]; manage_plugins: boolean; build: string; downloads: boolean;
}
interface StoredFile { path: string; machine: string; size: number; place?: string; facts?: { what?: string; trained_context?: number; context?: number; decision_type?: string; decision_max_choices?: number; conversion?: string } }
interface FileNode { name: string; answering?: boolean; files: StoredFile[]; places: { name: string; folder: string; free: number; filesystem?: string }[] }
interface Engine { id: string; label: string; enabled: boolean; nodes: string[] }
/** `GET /api/v1/models/editor` (`models_editor_api`). */
export interface EditorFound { engines: Engine[]; engine: string; cards: string[]; files: StoredFile[]; projectors: StoredFile[]; file_nodes: FileNode[] }

const STATUSES = [{ value: 'all', label: 'All installed' }, { value: 'active', label: 'In memory' }, { value: 'in-use', label: 'In use' },
  { value: 'loading', label: 'Loading' }, { value: 'offline', label: 'Node unavailable' }, { value: 'missing', label: 'File missing' },
  { value: 'disabled', label: 'Placement disabled' }];
const SORTS = [{ value: 'order', label: 'Configured order' }, { value: 'name', label: 'Name A–Z' }, { value: 'coverage', label: 'Most nodes' }, { value: 'size', label: 'Smallest file' }];
const LEGEND = [['in-use', 'In use'], ['loaded', 'Loaded'], ['installed', 'Installed'], ['loading', 'Loading'], ['offline', 'Node unavailable'], ['missing', 'File missing'], ['disabled', 'Disabled']];
const DOT: Record<string, string> = {
  'in-use': 'bg-highlight', loaded: 'bg-success', installed: 'bg-text-muted', loading: 'bg-warning', offline: 'bg-border-strong', missing: 'bg-danger', disabled: 'bg-border',
};
const INSTALL_STATES: Record<string, string> = {
  queued: 'Preparing and verifying model bundle', verifying: 'Verifying SHA-256', waiting: 'Waiting for shared file copy', copying: 'Copying files to node',
  creating: 'Registering model', complete: 'Installed', failed: 'Failed',
};
const CONVERSIONS: Record<string, string> = { verified: 'Verified conversion', unverified: 'Unverified conversion', failed: 'Failed conversion', refused: 'Refused (remote code)' };
const ADDED_HERE = ['all', 'llm', 'rerank', 'classifier'];
const SPARE = 2 ** 30;
/** A field of Add model's second row: four across a wide screen, two on a tablet. */
const FIELD = 'md:col-span-3 lg:col-span-3';

const failure = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);
export const nodeLabel = (name: string) => (name === 'front' ? 'Control node' : name);
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
const thousands = (value: number) => value.toLocaleString('en-US');
const mib = (values: number[]) => values.map((one) => size(one * 2 ** 20)).join(' + ');
/** The name a file gives a model: its own, without folders or extension, in lower case, as Files' Add gives it. */
export const named = (path: string) => (path.split('/').pop() ?? '').replace(/\.[^.]+$/, '').toLowerCase();

/** How Add model names a file: its node, its name (with its folder for a conversion), its size and any conversion state. */
export function fileLabel(file: StoredFile): string {
  const conversion = file.facts?.conversion;
  const shown = conversion && CONVERSIONS[conversion] ? file.path.split('/').slice(-2).join('/') : file.path.split('/').pop();
  return [nodeLabel(file.machine), shown, size(file.size), conversion && CONVERSIONS[conversion]].filter(Boolean).join(' · ');
}

/** The rows the filters keep, in the order the sort asks for. */
export function shownRows(rows: CatalogueRow[], find: string, status: string, sort: string): CatalogueRow[] {
  const query = find.trim().toLocaleLowerCase();
  const order = (row: CatalogueRow) => row.order ?? 10;
  const smallest = (row: CatalogueRow) => row.sizes[0] ?? Infinity;
  return rows.filter((row) => {
    const states = [...row.placements.map((place) => place.state), ...(row.placements.some((place) => place.disabled) ? ['disabled'] : [])];
    const matches = status === 'all' || (status === 'active' ? states.some((state) => state === 'loaded' || state === 'in-use') : states.includes(status));
    return matches && row.search.toLocaleLowerCase().includes(query);
  }).sort((a, b) => (sort === 'coverage' ? b.placements.length - a.placements.length : sort === 'size' ? smallest(a) - smallest(b) : sort === 'order' ? order(a) - order(b) : 0)
    || a.name.localeCompare(b.name, undefined, { numeric: true }));
}

/** One copy's state in a few words (the Jinja `model_now.html`). */
export function copyNow(copy: Copy): string {
  const on = copy.cards?.length ? copy.cards.join(' + ') : 'the CPU';
  const parts = [copy.unavailable ? 'node unavailable' : copy.size === null || copy.size === undefined ? 'its file is missing'
    : copy.loaded === 'ready' ? `loaded on ${on}` : copy.loaded === 'probing' ? `running isolated probe on ${on}` : copy.loaded ? `loading onto ${on}` : 'not loaded'];
  if (copy.stale) parts.push('old settings');
  if (copy.running) parts.push(`${copy.running} answering`);
  if (copy.waiting) parts.push(`${copy.waiting} waiting`);
  if (copy.context_loaded) parts.push(`${thousands(copy.context_loaded)} context`);
  return parts.join(' · ');
}

/**
 * Models (Models → Catalogue): every authorized model merged across compute nodes, or one node's own (`node`), of one
 * type (`kind`), with each copy's availability, the inventory summary, installations under way, Measure memory, and Add
 * model for text models. The filters (`search`, `status`, `sort`) are kept in the address; the list refreshes every five
 * seconds, keeping open details and scroll.
 */
export function Models() {
  const queryClient = useQueryClient();
  const address = useAddress();
  const [kind] = useAddressState('kind', 'llm');
  const [node] = useAddressState('node', '');
  const [find, setFind] = useAddressState('search', '');
  const [status, setStatus] = useAddressState('status', 'all');
  const [sort, setSort] = useAddressState('sort', 'order');
  const jobs = useMemo(() => new URLSearchParams(address).getAll('install'), [address]);
  const [said, setSaid] = useState<{ text: string; failed?: boolean } | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const preferences = useQuery(shellQuery('/models')).data?.preferences ?? {};
  const asked = new URLSearchParams({ ...(kind !== 'llm' ? { kind } : {}), ...(node ? { node } : {}) });
  for (const job of jobs) asked.append('install', job);
  const found = useQuery({
    queryKey: ['models', kind, node, jobs],
    queryFn: () => apiFetch<ModelsFound>(`/api/v1/models${asked.size ? `?${asked}` : ''}`),
    refetchInterval: usePolling(5000), placeholderData: keepPreviousData,
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['models'] });
  // A model's own page says what it did here, in the address (`said`, `failed`): after removing a model, for one.
  const params = new URLSearchParams(address);
  const notice = said ?? (params.get('said') ? { text: params.get('said') as string, failed: params.has('failed') } : null);
  const go = (values: Record<string, string | null>) => { setSaid(null); keepInAddress({ ...values, said: null, failed: null }, { kind: 'llm' }); };
  const watch = (ids: string[], text: string) => {
    const kept = new URLSearchParams(window.location.search);
    for (const name of ['install', 'said', 'failed']) kept.delete(name);
    for (const id of ids) kept.append('install', id);
    setAddressParams(kept);
    setSaid({ text });
    void refresh();
  };
  const measure = async (what: 'start' | 'stop') => {
    try {
      setSaid({ text: (await apiFetch<{ said: string }>('/api/v1/models/measure', { method: 'POST', json: { do: what, node } })).said });
    } catch (error) {
      setSaid({ text: failure(error, 'Measuring could not be changed. Try again.'), failed: true });
    }
    void refresh();
  };
  const retry = async (id: string) => {
    try {
      const again = await apiFetch<{ id: string }>(`/api/v1/model-installations/${encodeURIComponent(id)}/retry`, { method: 'POST' });
      watch([again.id], 'Installing again.');
    } catch (error) {
      setSaid({ text: failure(error, 'The installation could not be started again.'), failed: true });
    }
  };

  const data = found.data;
  const measuring = data?.measuring;
  const busy = Boolean(measuring?.running.length);
  const count = measuring?.models.length ?? 0;
  const addHref = ADDED_HERE.includes(kind) ? '#add-model' : kind === 'image' ? '/models/images?new=1' : '/models/audio?new=1';
  const kindQuery = (value: string, nodeName: string) => {
    const params = new URLSearchParams({ ...(value !== 'llm' ? { kind: value } : {}), ...(nodeName ? { node: nodeName } : {}) });
    return `/models${params.size ? `?${params}` : ''}`;
  };
  const rows = data ? shownRows(data.catalogue.rows, find, status, sort) : [];
  const toggle = (name: string) => setOpen((now) => { const next = new Set(now); if (next.has(name)) next.delete(name); else next.add(name); return next; });

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Models" description="Choose a model type to manage its files, settings and availability."
        actions={<div className="flex flex-wrap gap-2">
          {kind === 'llm' && (
            <Button id="measure-models" disabled={!measuring || !count || busy} onClick={() => void measure('start')}
              title={!measuring ? 'Finding the models still to measure…' : busy ? 'Measuring is under way; see the list below.' : !count
                ? 'Every model has its memory measured at its minimum and maximum context.'
                : 'Loads each of these models in turn, on every node it is on, unloading idle models as needed. A live request pauses measuring.'}>
              Measure memory{count ? ` · ${count}` : ''}
            </Button>
          )}
          <ButtonLink primary href={addHref}>Add model</ButtonLink>
        </div>} />
      <div id="models-said" role="status" aria-live="polite">{notice && <Alert tone={notice.failed ? 'danger' : 'success'} title={notice.text} />}</div>
      {found.isError && !data && (
        <Alert tone="danger" title={failure(found.error, 'The models could not be loaded. Try again.')}>
          <Button onClick={() => void found.refetch()}>Retry loading</Button>
        </Alert>
      )}

      <section aria-label="Model inventory" className="grid grid-cols-2 gap-3 lg:grid-cols-4" id="models-overview">
        <StatTile label="Unique models" value={data ? data.catalogue.rows.length : '—'} />
        <StatTile label="Installations" value={data ? data.catalogue.installations : '—'} />
        <StatTile label="Nodes with models" value={data ? data.catalogue.nodes : '—'} />
        <StatTile label="In memory" value={data ? data.catalogue.active : '—'} />
      </section>
      {data && <p className="m-0 -mt-2 text-sm text-text-muted">{data.catalogue.offline.length ? 'Live availability excludes unreachable nodes.'
        : `${data.catalogue.in_use} in use · ${data.catalogue.active - data.catalogue.in_use} loaded`}</p>}

      {data && data.nodes.length > 0 && (
        <Pills label="Compute node" items={[{ label: 'All', href: kindQuery(kind, ''), current: !node, go: () => go({ node: null }) },
          ...data.nodes.map((one) => ({ label: nodeLabel(one.name), href: kindQuery(kind, one.name), current: one.name === node, go: () => go({ node: one.name }) }))]} />
      )}
      <div className="grid gap-3 sm:grid-cols-3" data-catalogue-filters>
        <Labelled id="catalogue-search" label="Find a model">
          <Input id="catalogue-search" type="search" value={find} placeholder="Name, engine, family or node…" autoComplete="off" onChange={(event) => setFind(event.target.value)} />
        </Labelled>
        <Labelled id="catalogue-status" label="Availability">
          <NativeSelect id="catalogue-status" value={status} choices={STATUSES} onChange={(event) => setStatus(event.target.value)} />
        </Labelled>
        <Labelled id="catalogue-sort" label="Sort models">
          <NativeSelect id="catalogue-sort" value={sort} choices={SORTS} onChange={(event) => setSort(event.target.value)} />
        </Labelled>
      </div>
      {data && (
        <Pills label="Model type" items={data.kinds.map((one) => ({ label: one.label, href: kindQuery(one.value, node), current: one.value === kind, go: () => go({ kind: one.value }) }))} />
      )}

      {!data ? <Card title="Installed models"><Skeleton lines={4} /></Card> : (
        <div id="models" className="flex flex-col gap-3">
          {data.catalogue.offline.length > 0 && (
            <Alert tone="warning" title={`Unavailable nodes: ${data.catalogue.offline.join(', ')}. Live availability excludes these nodes; any retained installations remain listed.`} />
          )}
          {data.installations.map((job) => <InstallLine key={job.id} job={job} retry={() => void retry(job.id)} />)}
          {measuring && <Measuring runs={measuring.runs} kind={kind} stop={() => void measure('stop')} preferences={preferences} />}
          <Card title="Installed models" actions={<span className="text-sm text-text-muted" data-catalogue-count role="status" aria-live="polite">
            {rows.length} of {data.catalogue.rows.length} models</span>}>
            <div className="mb-2 flex flex-wrap gap-3 text-sm text-text-muted" aria-label="Availability legend">
              {LEGEND.map(([state, label]) => <span key={state} className="inline-flex items-center gap-1"><Dot state={state} />{label}</span>)}
            </div>
            <div className="max-h-[70vh] overflow-auto" data-catalogue-scroll role="region" tabIndex={0} aria-label="Installed models and compute nodes; scroll to browse all models">
              <Table id="models-table" label="Installed models" className="min-w-[44rem]"
                head={['Model', 'Installed on', kind === 'all' ? 'Context / family' : kind === 'llm' || kind === 'rerank' ? 'Max context' : 'Family', 'File size', 'In memory']}
                empty={data.catalogue.rows.length ? (
                  <div className="py-4 text-center" data-catalogue-empty><strong className="mb-2 block">No matching models</strong>
                    <p className="text-sm text-text-muted">Try another name, node or availability.</p>
                    <Button data-catalogue-clear onClick={() => { setFind(''); setStatus('all'); document.getElementById('catalogue-search')?.focus(); }}>Clear filters</Button></div>
                ) : <div className="py-4"><p className="mb-1 font-semibold">No models yet.</p><p className="m-0 text-text-muted">Add a model to see its availability here.</p></div>}>
                {rows.map((row) => <ModelRow key={row.name} row={row} open={open.has(row.name)} toggle={() => toggle(row.name)} preferences={preferences} />)}
              </Table>
            </div>
            <div className="mt-2 flex flex-wrap justify-between gap-2 text-sm text-text-muted">
              <span>Click a row or press Enter or Space for node details. Model and node links open settings.</span>
              <span>{plural(data.catalogue.rows.length, 'model')} · {plural(data.catalogue.installations, 'installation')}</span>
            </div>
          </Card>
          {data.adaptor_models.length > 0 && (
            <Card title="Adaptor models">
              <Table label="Adaptor models" head={['Model', 'Type', 'Plugin', 'Instance / profile', 'State']} empty="No adaptor models.">
                {data.adaptor_models.map((model) => (
                  <Tr key={model.id}><Td><code>{model.id}</code></Td><Td><Badge>Adaptor</Badge></Td><Td>{model.adaptor.plugin}</Td>
                    <Td>{data.manage_plugins ? <a href={`/plugins/${encodeURIComponent(model.adaptor.plugin)}/instances/${encodeURIComponent(model.adaptor.instance)}`}>{model.adaptor.instance}</a>
                      : model.adaptor.instance} / {model.adaptor.profile}</Td>
                    <Td>{model.available ? 'Available' : 'Settings pending or service unavailable'}</Td></Tr>
                ))}
              </Table>
            </Card>
          )}
        </div>
      )}

      {ADDED_HERE.includes(kind) ? (data && <AddModel nodes={data.nodes} shownNode={node} kind={kind} downloads={data.downloads}
        added={(text, ids, href) => { if (href) window.location.assign(href); else watch(ids, text); }} />) : (
        <Card title="Add model">
          <p className="mt-0 text-sm text-text-muted">Choose cached or stored files and configure the model on a compute node.</p>
          <ButtonLink primary href={`${kind === 'image' ? '/models/images' : '/models/audio'}?new=1`}>Add {kind} model</ButtonLink>
        </Card>
      )}
      {kind === 'llm' && data?.build && <p className="m-0 text-text-muted">llama-server on compute is {data.build}</p>}
    </div>
  );
}

function Dot({ state }: { state: string }) {
  return <span aria-hidden="true" className={cn('inline-block size-2 rounded-full', DOT[state] ?? 'bg-text-muted')} />;
}

function InstallLine({ job, retry }: { job: Installation; retry: () => void }) {
  const parts = [`${job.name} on ${job.destination ?? job.machine}: ${INSTALL_STATES[job.state] ?? job.state}`];
  if (job.file && job.state !== 'queued' && job.state !== 'complete') parts.push(job.file);
  if (job.working_machine && job.working_machine !== job.machine) parts.push(`on ${job.working_machine === 'front' ? 'the control node' : job.working_machine}`);
  if (job.why) parts.push(job.why);
  if (job.of && job.progress_available !== false) parts.push(`${size(job.done ?? 0)} / ${size(job.of)}`);
  if (job.moved_from) parts.push(`moved from ${job.moved_from}`);
  return (
    <div data-installation={job.id}>
      <Alert tone={job.state === 'failed' ? 'danger' : job.state === 'complete' ? 'success' : 'info'} title={parts.join(' · ')}>
        <div className="flex flex-wrap gap-2">
          {job.state === 'complete' && <a href={job.href}>Open model</a>}
          {job.can_retry && <Button onClick={retry}>Retry installation</Button>}
        </div>
      </Alert>
    </div>
  );
}

function Measuring({ runs, kind, stop, preferences }: { runs: Run[]; kind: string; stop: () => void; preferences: TimePreferences }) {
  if (kind !== 'llm') return null;
  const several = runs.length > 1;
  const running = runs.filter((run) => !run.ended);
  return (
    <>
      {running.length > 0 && (
        <div data-measuring>
          <Alert tone="info" title="Measuring the models">
            {running.map((run) => (
              <p key={run.node} className="m-0">{several || run.node ? <><b>{run.node}</b>: asked by </> : 'Asked by '}{run.by}: {run.now || 'between two'} now,{' '}
                {run.done.length} done, {run.left.length} left{Object.keys(run.failed ?? {}).length ? `, ${Object.keys(run.failed).length} would not load` : ''}.</p>
            ))}
            <p className="m-0">It gives way as soon as anyone asks for a model.</p>
            <div className="mt-2"><TwoClickButton label="Stop" confirm="Are you sure?" ariaLabel="Stop measuring" variant="danger" onConfirm={stop} /></div>
          </Alert>
        </div>
      )}
      {runs.filter((run) => run.ended).map((run) => (
        <div key={`ended-${run.node}`} data-measured>
          <Alert tone="info" title={`The last measuring${several || run.node ? ` on ${run.node}` : ''}, asked by ${run.by} at ${formatInstant(isoOf(run.since ?? null), preferences)}: ${run.done.length} measured, ${run.left.length} left. ${run.ended}`}>
            {Object.entries(run.failed ?? {}).map(([name, why]) => <p key={name} className="m-0"><b>{name}</b> would not load: {why}</p>)}
          </Alert>
        </div>
      ))}
    </>
  );
}

function ModelRow({ row, open, toggle, preferences }: { row: CatalogueRow; open: boolean; toggle: () => void; preferences: TimePreferences }) {
  const detailsId = `catalogue-details-${encodeURIComponent(row.name)}`;
  const clicked = (event: MouseEvent<HTMLTableRowElement>) => {
    if ((event.target as HTMLElement).closest('a, button, input, select, textarea, label, summary') || window.getSelection()?.toString()) return;
    toggle();
  };
  const pressed = (event: KeyboardEvent<HTMLTableRowElement>) => {
    if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return;
    event.preventDefault();
    toggle();
  };
  const contexts = row.contexts;
  return (
    <Tr data-catalogue-row={row.name} tabIndex={0} aria-expanded={open} aria-controls={detailsId} onClick={clicked} onKeyDown={pressed} className="cursor-pointer hover:bg-surface-sunken">
      <th scope="row" className="px-2 py-2 text-left align-top font-normal">
        <a href={row.href} className="inline-flex items-center gap-2 no-underline">
          <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-md bg-surface-sunken font-semibold text-text">{row.name[0]?.toUpperCase()}</span>
          <span className="min-w-0"><strong className="block break-words leading-5 text-text">{row.name}</strong>
            <small className="block leading-4 text-text-muted">{row.engine}{row.vision ? ' · vision' : ''}</small></span>
        </a>
        {row.alone && <small className="ml-1 text-text-muted">alone</small>}
        {row.adapters.length > 0 && <small className="ml-1 text-text-muted">with {row.adapters.join(', ')}</small>}
        <details id={detailsId} open={open} data-catalogue-details aria-label={`${row.name} installation details`}>
          {/* The row itself opens and closes the details (click, Enter or Space; aria-expanded), so the summary is not drawn. */}
          <summary className="hidden">Details</summary>
          {open && <CopyFacts row={row} preferences={preferences} />}
        </details>
      </th>
      <Td className="align-top" data-column="placements">
        <div className="flex flex-wrap gap-1">
          {row.placements.map((place) => (
            <a key={`${place.node}-${place.copy.name}`} href={place.href} data-state={place.state} title={`${place.node} · ${place.label}`}
              aria-label={`${place.node}: ${place.label}. Open model settings`}
              className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-sm text-text no-underline hover:bg-surface-sunken">
              <Dot state={place.state} />{nodeLabel(place.node)}
            </a>
          ))}
        </div>
      </Td>
      <Td className="align-top">{row.kind === 'llm' ? (contexts.length ? <>{thousands(contexts[0])}{contexts.length > 1 && <>–{thousands(contexts[contexts.length - 1])}
        <small className="block text-text-muted">Varies by node</small></>}</> : 'N/A') : row.kind === 'classifier' ? row.decision : row.family || 'Unknown'}</Td>
      <Td className="align-top">{row.sizes.length ? <>{size(row.sizes[0])}{row.sizes.length > 1 && `–${size(row.sizes[row.sizes.length - 1])}`}</> : <span className="text-text-muted">File missing</span>}</Td>
      <Td className="align-top">{row.active ? <><strong>{plural(row.active, 'node')}</strong><small className="block text-text-muted">{row.in_use} in use · {row.active - row.in_use} loaded</small></>
        : <span className="text-text-muted">—</span>}</Td>
    </Tr>
  );
}

function CopyFacts({ row, preferences }: { row: CatalogueRow; preferences: TimePreferences }) {
  const kind = row.kind;
  return (
    <div className="mt-2 flex flex-col gap-2 text-sm">
      <div>Order {row.order ?? '—'} · {row.fingerprint ? <a href={`/fingerprints?start=${row.fingerprint}`}><code>{row.fingerprint.slice(0, 12)}</code></a>
        : <span className="text-text-muted">{row.size === null || row.size === undefined ? 'no file' : 'Reading file metadata'}</span>}</div>
      {row.placements.map((place) => {
        const copy = place.copy;
        const maximum = typeof copy.flags?.['ctx-size'] === 'number' ? copy.flags['ctx-size'] as number : null;
        const minimum = copy.min_context ?? maximum;
        const at = (context: number | null) => copy.measurements?.find((one) => one.context === context);
        const point = copy.measured ?? at(0);
        return (
          <div key={`${place.node}-${copy.name}`} className="rounded-md border border-border p-2">
            <strong>{place.node}</strong>{copy.name !== row.name && <small className="block text-text-muted">{copy.name}</small>}
            <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3">
              {kind === 'llm' || kind === 'classifier' ? <>
                {kind === 'classifier' && <><dt>Decision type</dt><dd className="m-0">{copy.capabilities?.classifier}</dd></>}
                <dt>Min context</dt><dd className="m-0">{minimum ? thousands(minimum) : 'N/A'}</dd>
                <dt>Max context</dt><dd className="m-0">{maximum ? thousands(maximum) : 'N/A'}</dd>
                {[minimum, maximum].map((context, index) => {
                  const one = at(context);
                  return <Fact key={index} term={`Memory at ${index ? 'max' : 'min'}`}>{one?.mib?.length ? mib(one.mib) : one?.error ? <span className="text-danger">load failed</span>
                    : <span className="text-text-muted">Not measured</span>}</Fact>;
                })}
              </> : <>
                <dt>Family</dt><dd className="m-0">{copy.engine === 'whispercpp' ? 'whisper.cpp' : (copy.engine === 'sdcpp' ? copy.sdcpp?.family : copy.audiocpp?.family) ?? 'Unknown'}</dd>
                {kind === 'audio' && <><dt>Kind</dt><dd className="m-0">{copy.engine === 'whispercpp' ? 'transcription' : (copy.audiocpp?.kind ?? '').replace(/^./, (letter) => letter.toUpperCase())}</dd></>}
                <Fact term="Measured memory">{point?.mib?.length ? mib(point.mib) : <span className="text-text-muted">Not measured</span>}</Fact>
              </>}
              <dt>Now</dt><dd className="m-0">{copyNow(copy)}</dd>
              <dt>Last used</dt><dd className="m-0">{copy.last_used ? formatInstant(isoOf(copy.last_used), preferences) : 'never'}</dd>
            </dl>
          </div>
        );
      })}
    </div>
  );
}

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return <><dt>{term}</dt><dd className="m-0">{children}</dd></>;
}

/** Add model's typed fields, by their form names (the engine's own form parser reads them). */
interface Typed { engine: string; name: string; file: string; projector: string; min_context: string; ctx: string; embedding: boolean; reranking: boolean; tokenizer: string; gpu_card: string }

/** Why the chosen files do not fit the model storage they go to, or ''. A file already on a node needs no room there. */
export function room(nodes: FileNode[], chosen: string[], picks: { path: string; machine: string }[]): string {
  const needed = new Map<string, { node: string; free: number; bytes: number }>();
  for (const pick of picks) {
    const source = nodes.find((one) => one.name === pick.machine);
    const file = source?.files.find((one) => one.path === pick.path);
    if (!source || !file) continue;
    const kind = (file.place ?? '').replace(/^storage_/, '');
    const root = source.places.find((one) => one.name === file.place)?.folder ?? '';
    const relative = file.path.slice(root.length + 1);
    for (const target of new Set(chosen.map((each) => nodes.find((one) => one.name === each)))) {
      if (!target || target.files.some((one) => one.path === file.path)) continue;
      const place = target.places.find((one) => one.name === kind) ?? target.places.find((one) => one.name === `storage_${kind}`);
      if (!place) return `${target.name} has no ${kind} model storage folder.`;
      if (target.files.some((one) => one.path === `${place.folder}/${relative}`)) continue;
      const key = `${target.name}\n${place.filesystem || place.folder}`;
      const entry = needed.get(key) ?? { node: target.name, free: place.free, bytes: 0 };
      entry.bytes += file.size;
      needed.set(key, entry);
    }
  }
  for (const entry of needed.values()) {
    if (entry.free < entry.bytes + SPARE) {
      return `Not enough model storage space on ${entry.node}. The files need ${(entry.bytes / 2 ** 30).toFixed(2)} GiB plus 1 GiB spare. No action can start.`;
    }
  }
  return '';
}

/** What a chosen file suggests for the context boxes, and what it says of itself. */
function contextFrom(file: StoredFile | undefined) {
  const facts = file?.facts ?? {};
  const trained = facts.trained_context ?? facts.context;
  const valid = Number.isSafeInteger(trained) && (trained ?? 0) > 0;
  const classifier = Boolean(facts.decision_type);
  const context = valid ? (classifier ? Math.min(trained as number, 8192) : trained as number) : null;
  let note = valid ? `Trained context: ${thousands(trained as number)} tokens.` : '';
  if (classifier) note += ` Classifier: ${facts.decision_type}; up to ${facts.decision_max_choices || (facts.decision_type === 'openjev' ? 52 : 255)} choices. Context defaults to a bounded prompt budget.`;
  return { ctx: context === null ? '' : String(context), min: context === null ? '' : String(classifier ? context : Math.max(1, Math.floor(context / 2))), note: note.trim(), classifier };
}

function AddModel({ nodes, shownNode, kind, downloads, added }: {
  nodes: NodeChoice[]; shownNode: string; kind: string; downloads: boolean; added: (said: string, install: string[], href?: string) => void;
}) {
  const start = new URLSearchParams(window.location.search);
  const initialNodes = start.getAll('add_to').length ? start.getAll('add_to') : shownNode ? [shownNode] : nodes.length === 1 ? [nodes[0].name] : [];
  const [targets, setTargets] = useState<string[]>(initialNodes);
  const fresh = (): Typed => ({ engine: start.get('engine') || 'llama_cpp', name: start.get('name') || (start.get('file') ? named(start.get('file') as string) : ''), file: '',
    projector: start.get('projector') || '', min_context: '', ctx: '', embedding: false, reranking: kind === 'rerank', tokenizer: '', gpu_card: '' });
  const [typed, setTyped] = useState<Typed>(fresh);
  const [fromFile, setFromFile] = useState(typed.name);
  const [note, setNote] = useState(start.get('trained') ? `Trained context: ${thousands(Number(start.get('trained')))} tokens.` : '');
  const [classifier, setClassifier] = useState(false);
  const [refused, setRefused] = useState('');
  const [sending, setSending] = useState(false);
  const editorParams = new URLSearchParams({ engine: typed.engine });
  for (const target of targets) editorParams.append('add_to', target);
  const editor = useQuery({
    queryKey: ['models-editor', targets, typed.engine],
    queryFn: () => apiFetch<EditorFound>(`/api/v1/models/editor?${editorParams}`),
    placeholderData: keepPreviousData,
  });
  const found = editor.data;
  const engine = found?.engine || typed.engine;
  const asked = start.get('file');
  // A file named by Files' Add (`?file=`) is chosen once the editor lists it.
  useEffect(() => {
    if (!found || typed.file || !asked) return;
    const file = found.files.find((one) => one.path === asked);
    if (file) choose(JSON.stringify({ path: file.path, machine: file.machine }), file);
  }, [found]);
  const set = (values: Partial<Typed>) => { setRefused(''); setTyped((now) => ({ ...now, ...values })); };
  function choose(value: string, file?: StoredFile) {
    const picked = value ? JSON.parse(value) as { path: string; machine: string } : null;
    const facts = contextFrom(file ?? found?.files.find((one) => picked && one.path === picked.path && one.machine === picked.machine));
    const wanted = picked ? named(picked.path) : '';
    setNote(facts.note);
    setClassifier(facts.classifier);
    setTyped((now) => ({ ...now, file: value, ctx: facts.ctx, min_context: facts.min,
      name: picked && (!now.name || now.name === fromFile) ? wanted : now.name,
      ...(facts.classifier ? { embedding: false, reranking: false } : {}) }));
    if (picked && (!typed.name || typed.name === fromFile)) setFromFile(wanted);
  }
  const picked = typed.file ? JSON.parse(typed.file) as { path: string; machine: string } : null;
  const projectorFile = found?.projectors.find((one) => one.path === typed.projector);
  const chosenEngine = found?.engines.find((one) => one.id === engine);
  const lacking = chosenEngine ? targets.find((each) => !chosenEngine.nodes.includes(each)) : undefined;
  const away = targets.find((each) => !found?.file_nodes.some((one) => one.name === each && one.answering));
  const why = !found ? 'Loading node engines and model files…' : !targets.length ? 'Choose at least one compute node.' : !picked ? 'Choose a model file from model storage.'
    : away ? `${away} is not answering.` : lacking && chosenEngine ? `${chosenEngine.label} is not enabled on ${lacking}.`
    : room(found.file_nodes, targets, [picked, ...(projectorFile ? [{ path: projectorFile.path, machine: projectorFile.machine }] : [])]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (why || !picked) return;
    setSending(true);
    const fields: Record<string, string | boolean> = { engine, name: typed.name, prepare_files: 'yes', shown_node: shownNode };
    if (engine === 'strata') Object.assign(fields, { tokenizer: typed.tokenizer, ctx: typed.ctx || '512', gpu_card: typed.gpu_card });
    else Object.assign(fields, { projector: typed.projector, min_context: typed.min_context, ctx: typed.ctx, embedding: typed.embedding, reranking: typed.reranking });
    try {
      const answer = await apiFetch<{ said: string; install?: string[]; href?: string }>('/api/v1/models', { method: 'POST', json: { fields, nodes: targets, artifact: picked } });
      setTyped(fresh());
      setFromFile('');
      setNote('');
      added(answer.said, answer.install ?? [], answer.href);
    } catch (error) {
      setRefused(failure(error, 'The model could not be added. Try again.'));
    } finally {
      setSending(false);
    }
  };

  const targetBoxes = (
    <fieldset id="model-nodes" aria-label="Compute nodes" className="m-0 flex flex-wrap justify-end gap-2 border-0 p-0">
      {nodes.map((one) => {
        const accepting = one.accepting_work !== false;
        return (
          <label key={one.name} className={cn('inline-flex items-center gap-2 rounded-md border border-border px-2 py-1 text-sm', !accepting && 'opacity-60')}>
            <input type="checkbox" name="node" value={one.name} data-model-node disabled={!accepting} checked={accepting && targets.includes(one.name)}
              onChange={(event) => { setRefused(''); setTargets((now) => (event.target.checked ? [...now, one.name] : now.filter((each) => each !== one.name))); }} />
            <span>{nodeLabel(one.name)}{!accepting ? <small className="text-text-muted"> {one.lifecycle ?? 'disabled'}</small>
              : one.state && one.state !== 'ready' ? <small className="text-text-muted"> {stateWords(one.state)}</small> : null}</span>
          </label>
        );
      })}
    </fieldset>
  );
  return (
    <form onSubmit={(event) => void submit(event)} data-create-model className="m-0" aria-label="Add model">
      <div id="add-model" className="scroll-mt-36">
        <Card title="Add model" actions={targetBoxes}>
          {!found ? <p className="m-0 text-text-muted" role="status" id="model-editor">Loading node engines and model files…</p> : (
            <div id="model-editor" className="flex flex-col gap-3">
              <h3 className="m-0 text-base font-semibold">Model and files <small className="font-normal text-text-muted">Selected nodes</small></h3>
              <div className="grid gap-3 md:grid-cols-6 lg:grid-cols-12">
                <Labelled id="file" label="File" className="md:col-span-4 lg:col-span-8">
                  <NativeSelect id="file" name="artifact" required data-model-file value={typed.file} onChange={(event) => choose(event.target.value)}
                    choices={[{ value: '', label: 'Choose a model file' }, ...found.files.map((file) => ({ value: JSON.stringify({ path: file.path, machine: file.machine }), label: fileLabel(file) }))]} />
                  {!found.files.length && <p className="m-0 mt-1 text-sm text-text-muted">No available model files were found.{' '}
                    {downloads ? <>Download a model under <a href="/hub">Hugging Face</a> or check</> : 'Check'} <a href="/files">Files</a>.</p>}
                </Labelled>
                <Labelled id="model-engine" label="Engine" className="md:col-span-2 lg:col-span-4">
                  <NativeSelect id="model-engine" name="engine" data-engine-picker value={engine} onChange={(event) => set({ engine: event.target.value })}
                    choices={found.engines.filter((one) => one.enabled).map((one) => ({ value: one.id, label: one.label,
                      disabled: one.id !== engine && !targets.every((each) => one.nodes.includes(each)) }))} />
                </Labelled>
                <Labelled id="name" label="Model name" className={FIELD}>
                  <Input id="name" name="name" required autoCapitalize="none" spellCheck={false} value={typed.name} onChange={(event) => set({ name: event.target.value })} />
                </Labelled>
                {engine === 'strata' ? <>
                  <Labelled id="tokenizer" label="Prepared tokenizer directory on each node" className={FIELD}>
                    <Input id="tokenizer" name="tokenizer" required value={typed.tokenizer} onChange={(event) => set({ tokenizer: event.target.value })} />
                  </Labelled>
                  <Labelled id="ctx" label="Context tokens (512 qualified)" className={FIELD}>
                    <Input id="ctx" name="ctx" type="number" min={256} max={8192} required value={typed.ctx || '512'} onChange={(event) => set({ ctx: event.target.value })} />
                  </Labelled>
                  <Labelled id="strata-gpu" label="GPU" className={FIELD}>
                    <NativeSelect id="strata-gpu" name="gpu_card" value={typed.gpu_card} onChange={(event) => set({ gpu_card: event.target.value })}
                      choices={[{ value: '', label: 'Any single enabled GPU' }, ...found.cards.map((card) => ({ value: card, label: card }))]} />
                  </Labelled>
                </> : engine === 'llama_cpp' ? <>
                  <Labelled id="projector" label="Projector" className={FIELD}>
                    <NativeSelect id="projector" name="projector" data-model-projector value={typed.projector} onChange={(event) => set({ projector: event.target.value })}
                      choices={[{ value: '', label: 'None' }, ...found.projectors.map((file) => ({ value: file.path, label: fileLabel(file) }))]} />
                  </Labelled>
                  <Labelled id="min-context" label="Minimum context" className={FIELD}>
                    <Input id="min-context" name="min_context" type="number" min={1} placeholder="Tokens" value={typed.min_context} onChange={(event) => set({ min_context: event.target.value })} />
                  </Labelled>
                  <Labelled id="ctx" label="Maximum context" className={FIELD}>
                    <Input id="ctx" name="ctx" type="number" min={1} placeholder="Tokens" required value={typed.ctx} onChange={(event) => set({ ctx: event.target.value })} />
                  </Labelled>
                  {!classifier && <div className="col-span-full flex flex-col gap-2">
                    <ModeChoice id="model-embedding" label="Embedding model" flag="embedding" checked={typed.embedding} onChange={(on) => set({ embedding: on })}
                      help="Serves embeddings instead of chat; offered as a Collections embedder and for /v1/embeddings." />
                    <ModeChoice id="model-reranking" label="Reranker" flag="reranking" checked={typed.reranking} onChange={(on) => set({ reranking: on })}
                      help="Scores query/document relevance through /v1/rerank. Embedding and reranking modes are mutually exclusive." />
                  </div>}
                </> : <p className="col-span-full m-0 text-danger">No enabled engine is available on these nodes.</p>}
              </div>
              <div>
                <p className="m-0 text-sm text-text-muted" data-trained-note>{note}</p>
                <p id="model-add-reason" className="m-0 text-sm text-warning" role="status" data-file-warning hidden={!why}>{why}</p>
                {refused && <div id="model-add-refused" className="mt-2"><Alert tone="danger" title={refused} /></div>}
              </div>
              <div className="flex justify-end">
                <Button type="submit" variant="primary" aria-describedby="model-add-reason" data-file-submit disabled={Boolean(why) || sending || !found.engines.some((one) => one.enabled)}
                  title={why || 'Add this model to the chosen nodes'}>Add model</Button>
              </div>
            </div>
          )}
        </Card>
      </div>
    </form>
  );
}

/** A llama.cpp mode switch (`--embedding`, `--reranking`): the Jinja `model_mode_choice`. */
export function ModeChoice({ id, label, flag, help, checked, onChange }: { id: string; label: string; flag: string; help: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <div>
      <label htmlFor={id} className="inline-flex items-center gap-2">
        <input id={id} name={flag} value="yes" type="checkbox" checked={checked} aria-describedby={`${id}-help`} onChange={(event) => onChange(event.target.checked)} />
        {label} <code>--{flag}</code>
      </label>
      <p id={`${id}-help`} className="m-0 text-sm text-text-muted">{help}</p>
    </div>
  );
}
