import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Badge, Button, Card, cn, Input, Modal, PageHeader, Skeleton, StatTile } from '@jpkell/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { shellQuery } from '../api';
import { Labelled } from '../components/Labelled';
import { LineChart, reading, type ChartLine } from '../components/LineChart';
import { ChoicePills, ViewLink } from '../components/links';
import { NativeSelect } from '../components/NativeSelect';
import { SessionForm } from '../components/SessionForm';
import { keepInAddress, useAddress } from '../hooks/address';
import { usePolling } from '../hooks/polling';
import { size } from '../format';
import { formatInstant, fromLocalInput, toLocalInput, zoneOf, type TimePreferences } from '../time';

/** One GPU of a host (weightroom/telemetry_workspace.py `hosts_view`); a reading is null when it is not known now. */
export interface Gpu {
  card: number; model: string; load: number | null; memory_used: number | null; memory_total: number | null;
  temperature: number | null; power: number | null; power_limit: number | null; fan: number | null;
}
export interface Disk { path: string; total: number | null; free: number | null; used: number | null }
export interface HostComponent { id: string; kind: string; node: string; name: string; unit: string; state: string; label: string; tone: string }
export interface Host {
  identity: string; fingerprint?: string | null; hostname: string; machines: string[]; machine_labels: string[];
  label: string; fresh: boolean; age: number | null; uptime: number | null; cpu: number | null; temperature: number | null;
  ram: number | null; ram_total: number | null; disk_percent: number | null; gpus: Gpu[]; disks: Disk[];
  has_inventory: boolean; gpu_inventory_known: boolean; retained_only?: boolean; href: string;
  loaded?: { model: string; machine?: string; state?: string }[]; models_unknown?: boolean;
  wake_nodes?: string[]; disabled_nodes?: string[]; components?: HostComponent[] | null;
}
export interface SensorChart {
  name: string; title: string; unit: string; current_value: number | null;
  told: { values: (number | null)[]; unit: string; top: number | null; heat: [number, number] | null } | null;
}
export interface ChartGroup { id: string; title: string; charts: SensorChart[] }

/** `GET /api/v1/telemetry`. */
export interface TelemetryPage {
  hosts: Host[]; host: Host | null;
  summary: { total: number; reporting: number; gpus: number; vram: number; partial: boolean; attention: number };
  history: { begin: number; end: number; step: number; groups: ChartGroup[] } | null;
  history_error: string | null; hours: number; until: string; poll: number; snapshot_at: string; may_wake: boolean;
}

/** The host an address names: `/telemetry/FINGERPRINT`, or `/telemetry?node=…` for one without a fingerprint. */
export function identityOf(path: string, search: string): string {
  return /^\/telemetry\/([0-9a-f]{64})\/?$/.exec(path)?.[1] ?? new URLSearchParams(search).get('node') ?? '';
}

export const telemetryQuery = (identity: string, hours: string, until: string) => ({
  queryKey: ['telemetry', identity, hours, until] as const,
  queryFn: () => apiFetch<TelemetryPage>('/api/v1/telemetry?' + new URLSearchParams(
    Object.entries({ identity, hours, until }).filter(([, value]) => value))),
});

/** A host's reading in its unit, as the Jinja `worded` filter wrote it. */
export function amount(value: number | null | undefined, unit: 'load' | 'memory' | 'temperature' = 'load'): string {
  if (value == null) return '—';
  return unit === 'memory' ? size(value) : unit === 'temperature' ? `${Math.round(value)}°` : `${Math.round(value)}%`;
}

/** "1d 1h 1m" from seconds, or Unknown. */
export function uptime(seconds: number | null | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return 'Unknown';
  const minutes = Math.floor(seconds / 60);
  return `${minutes >= 1440 ? `${Math.floor(minutes / 1440)}d ` : ''}${minutes >= 60 ? `${Math.floor(minutes / 60) % 24}h ` : ''}${minutes % 60}m`;
}

/** One chart as it is drawn: its lines, and whether it compares devices. */
export interface Drawn { title: string; unit: string; current: number | null; compare: boolean; lines: (ChartLine & { unit: string })[] }
export interface DrawnGroup { id: string; title: string; charts: Drawn[] }

/** The server's groups, with "Compare GPUs" (one line per GPU for each sensor) before Storage when there are several GPUs. */
export function drawnGroups(groups: ChartGroup[]): DrawnGroup[] {
  const line = (name: string, chart: SensorChart) => ({
    name, values: chart.told?.values ?? [], heat: chart.told?.heat ?? null, top: chart.told?.top ?? null, unit: chart.unit,
  });
  const drawn: DrawnGroup[] = groups.map((group) => ({
    id: group.id, title: group.title,
    charts: group.charts.map((chart) => ({ title: chart.title, unit: chart.unit, current: chart.current_value, compare: false, lines: [line(group.title, chart)] })),
  }));
  const gpus = groups.filter((group) => group.id.startsWith('gpu-'));
  if (gpus.length > 1) {
    const titles = [...new Set(gpus.flatMap((group) => group.charts.map((chart) => chart.title)))];
    const charts = titles.map((title) => {
      const pairs = gpus.flatMap((group) => group.charts.filter((chart) => chart.title === title).map((chart) => line(group.title, chart)));
      // Each GPU keeps its own ceiling, so comparisons draw no heat: one colour and dash per device.
      return { title, unit: pairs[0]?.unit ?? '', current: null, compare: true, lines: pairs.map((pair) => ({ ...pair, heat: null })) };
    });
    const storage = drawn.findIndex((group) => group.id === 'storage');
    drawn.splice(storage < 0 ? drawn.length : storage, 0, { id: 'compare', title: 'Compare GPUs', charts });
  }
  return drawn;
}

const subscribe = (listener: () => void) => { addEventListener('popstate', listener); return () => removeEventListener('popstate', listener); };
const usePath = () => useSyncExternalStore(subscribe, () => location.pathname, () => '/telemetry');

/** Go to a host (or the fleet) as a new history entry, so Back returns. */
function open(href: string) {
  history.pushState(history.state, '', href);
  dispatchEvent(new PopStateEvent('popstate'));
}

const toneOf = (percent: number | null) => percent == null ? 'bg-text-muted' : percent < 60 ? 'bg-success' : percent < 85 ? 'bg-warning' : 'bg-danger';

/** A bar for a reading out of 100 (the label is beside it already): green, amber from 60, red from 85; empty when unknown. */
function Gauge({ label, percent, valueText }: { label: string; percent: number | null; valueText: string }) {
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent == null ? undefined : Math.round(percent)}
      aria-valuetext={valueText} className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-sunken">
      {percent != null && <div className={cn('h-full rounded-full', toneOf(percent))} style={{ width: `${percent.toFixed(1)}%` }} />}
    </div>
  );
}
const STATE: Record<string, 'success' | 'warning' | 'neutral'> = { Reporting: 'success', Stale: 'warning' };
const PILL: Record<string, 'success' | 'neutral' | 'danger' | 'info' | 'warning'> = { green: 'success', secondary: 'neutral', red: 'danger', blue: 'info', yellow: 'warning' };

function State({ host }: { host: Host }) {
  return <Badge tone={STATE[host.label] ?? 'neutral'}>{host.label}</Badge>;
}

const snapshot = (host: Host) => host.age != null ? `Reading ${Math.round(host.age)}s ago` : 'No readings yet';

function Meter({ label, value, maximum = 100, unit = 'load', note }: { label: string; value: number | null; maximum?: number | null; unit?: 'load' | 'memory' | 'temperature'; note?: string }) {
  const percent = value != null && maximum ? Math.max(0, Math.min(100, 100 * value / maximum)) : null;
  return (
    <div className="tw-total min-w-0 rounded-lg border border-border bg-surface-raised p-3">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm text-text-muted">{label}{note ? ` ${note}` : ''}</span>
        <strong className="text-lg tabular-nums">{amount(value, unit)}</strong>
      </div>
      <Gauge label={label} percent={percent} valueText={amount(value, unit)} />
    </div>
  );
}

function GpuTable({ host, inspect, selected }: { host: Host; inspect?: (card: number) => void; selected?: string }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-sm" aria-label={`Individual GPU readings for ${host.hostname}`}>
        <thead><tr className="border-b border-border text-left">{['GPU', 'Load', 'VRAM used', 'Temp'].map((head) => <th key={head} scope="col" className="px-2 py-1">{head}</th>)}</tr></thead>
        <tbody>
          {host.gpus.map((gpu) => (
            <tr key={gpu.card} data-device={`${host.identity}:${gpu.card}`} data-selected={selected === `gpu-${gpu.card}` ? 'true' : undefined}
              className="border-b border-border last:border-0 data-[selected=true]:bg-highlight-soft">
              <th scope="row" className="px-2 py-1 text-left font-normal">
                {inspect
                  ? <button type="button" className="font-semibold text-highlight underline-offset-2 hover:underline" aria-pressed={selected === `gpu-${gpu.card}`}
                    aria-label={`Inspect ${host.hostname} GPU ${gpu.card}`} onClick={() => inspect(gpu.card)}>GPU {gpu.card}</button>
                  : <ViewLink href={`${host.href}${host.href.includes('?') ? '&' : '?'}gpu=${gpu.card}`} go={() => open(`${host.href}${host.href.includes('?') ? '&' : '?'}gpu=${gpu.card}`)}
                    aria-label={`Inspect ${host.hostname} GPU ${gpu.card}`} className="font-semibold text-highlight underline-offset-2 hover:underline">GPU {gpu.card}</ViewLink>}
                <small className="block text-text-muted">{gpu.model}</small>
              </th>
              <td className="min-w-16 px-2 py-1">{amount(gpu.load)}<Gauge label={`GPU ${gpu.card} load`} percent={gpu.load == null ? null : Math.max(0, Math.min(100, gpu.load))} valueText={amount(gpu.load)} /></td>
              <td className="whitespace-nowrap px-2 py-1">{amount(gpu.memory_used, 'memory')}<small className="block text-text-muted">/ {amount(gpu.memory_total, 'memory')}</small></td>
              <td className="whitespace-nowrap px-2 py-1">{amount(gpu.temperature, 'temperature')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function HostTile({ host }: { host: Host }) {
  return (
    <article className="min-w-0 rounded-lg border border-border bg-surface-raised" data-host={host.identity}>
      <div className="flex items-center justify-between gap-2 p-3 pb-2">
        <div className="min-w-0">
          <ViewLink href={host.href} go={() => open(host.href)} className="font-bold text-highlight underline-offset-2 hover:underline">{host.hostname}</ViewLink>
          <small className="block text-text-muted">{host.machine_labels.join(' · ')}</small>
        </div>
        <State host={host} />
      </div>
      <div className="flex flex-wrap gap-x-3 px-3 pb-2 text-sm text-text-muted">
        <span>CPU {amount(host.cpu)}</span><span>RAM {amount(host.ram, 'memory')}</span><span>Disk {amount(host.disk_percent)}</span><span>Uptime {uptime(host.uptime)}</span>
      </div>
      {host.gpus.length ? <GpuTable host={host} />
        : <p className="px-3 py-2 text-sm text-text-muted">{host.has_inventory ? 'No GPU devices reported' : 'No telemetry is available from this host yet.'}</p>}
      <div className="flex justify-between gap-2 border-t border-border px-3 py-2 text-sm text-text-muted"><span>{host.gpus.length} known GPUs</span><span>{snapshot(host)}</span></div>
    </article>
  );
}

function Heading({ children }: { children: ReactNode }) {
  return <h3 className="mb-2 text-sm font-semibold">{children}</h3>;
}

/** The right column: models, installed services and engines, devices, memory and disks, and Wake. */
function Inventory({ host, mayWake, selected, inspect }: { host: Host; mayWake: boolean; selected: string; inspect: (card: number) => void }) {
  const here = location.pathname + location.search.replace(/([?&])(said|failed)=[^&]*/g, '$1').replace(/[?&]+$/, '').replace(/\?&+/, '?');
  return (
    <aside id="host-inventory" aria-label="Device capacity" className="flex min-w-0 flex-col gap-4">
      <div className="host-models flex flex-wrap items-center gap-1 text-sm" aria-label={`Models on ${host.hostname}`}>
        <strong className="mr-1">Models</strong>
        {(host.loaded ?? []).map((one, index) => (
          <Badge key={index} tone="neutral">{one.model}{host.machines.length > 1 && one.machine ? ` · ${one.machine}` : ''}{one.state && one.state !== 'ready' ? ` · ${one.state}` : ''}</Badge>
        ))}
        {!host.loaded?.length && <span className="text-text-muted">{host.models_unknown ? 'Unavailable' : 'Empty'}</span>}
        {!!host.loaded?.length && host.models_unknown && <span className="text-text-muted">Other compute state unavailable</span>}
      </div>
      <div>
        <Heading>Services and engines</Heading>
        <div className="flex flex-wrap gap-1" role="list" aria-label="Installed services and engines">
          {host.components?.length ? host.components.map((one) => (
            <span key={`${one.kind}-${one.id}-${one.node}-${one.label}`} role="listitem" data-component={one.id} data-component-kind={one.kind}
              title={`${one.unit || one.name}${one.state ? ` · ${one.state}` : ''}`}>
              <Badge tone={PILL[one.tone] ?? 'neutral'}>{one.name} · {one.label}</Badge>
            </span>
          )) : <span className="text-sm text-text-muted">{host.components == null ? 'Component status unavailable' : 'No installed components reported'}</span>}
        </div>
      </div>
      <div>
        <Heading>Device capacity</Heading>
        <p className="mb-2 text-sm text-text-muted">{host.gpus.length} known GPU devices</p>
        {host.gpus.length ? <GpuTable host={host} inspect={inspect} selected={selected} />
          : <p className="text-sm text-text-muted">{host.has_inventory ? 'No GPU devices reported' : 'Device inventory unavailable'}</p>}
      </div>
      <div className="flex flex-col gap-2 text-sm">
        <div className="rounded-md border border-border p-2"><strong>System RAM</strong><span className="block text-text-muted">{amount(host.ram_total, 'memory')} installed</span></div>
        {host.disks.map((disk) => (
          <div key={disk.path} className="rounded-md border border-border p-2"><strong>{disk.path}</strong><span className="block text-text-muted">{amount(disk.free, 'memory')} / {amount(disk.total, 'memory')} free</span></div>
        ))}
      </div>
      {mayWake && !host.retained_only && (
        <div className="flex flex-wrap gap-2">
          {host.machines.map((name) => {
            const ready = (host.wake_nodes ?? []).includes(name);
            const why = (host.disabled_nodes ?? []).includes(name) ? 'Enable this node in Compute nodes before waking it' : 'Configure Wake-on-LAN for this node';
            return (
              <SessionForm key={name} action={`/telemetry/nodes/${encodeURIComponent(name)}/wake`} fields={{ return_to: here }}>
                {(session) => <span title={ready ? undefined : why}><Button type="submit" variant="secondary" icon="wake" disabled={!session || !ready}>Wake {name}</Button></span>}
              </SessionForm>
            );
          })}
        </div>
      )}
    </aside>
  );
}

const PRESETS: [string, number][] = [['1 hour', 1], ['6 hours', 6], ['1 day', 24], ['1 week', 168], ['4 weeks', 672]];

/** Hours and Until: sent with Show; a preset is sent at once. Until is read in the account's zone. */
function RangeForm({ hours, until, preferences, onEditing }: { hours: number; until: string; preferences: TimePreferences; onEditing: (editing: boolean) => void }) {
  const [draftHours, setDraftHours] = useState(String(hours));
  const [draftUntil, setDraftUntil] = useState(toLocalInput(until, preferences));
  useEffect(() => { setDraftHours(String(hours)); }, [hours]);
  useEffect(() => { setDraftUntil(toLocalInput(until, preferences)); }, [until, preferences.timezone]);
  const changed = Number(draftHours) !== hours || draftUntil !== toLocalInput(until, preferences);
  useEffect(() => { onEditing(changed); }, [changed, onEditing]);
  const show = (event: FormEvent) => {
    event.preventDefault();
    keepInAddress({ hours: draftHours === '1' ? null : draftHours, until: fromLocalInput(draftUntil, preferences) || null });
  };
  return (
    <form id="history-range" onSubmit={show} className="mb-3 flex flex-wrap items-end gap-2">
      <Labelled id="hours" label="Hours" className="w-28">
        <Input id="hours" name="hours" type="number" min={1 / 60} max={672} step="any" required value={draftHours} onChange={(event) => setDraftHours(event.target.value)} />
      </Labelled>
      <Labelled id="until" label={<>Until <span className="font-normal text-text-muted">(empty = now)</span></>}>
        <Input id="until" name="until" type="datetime-local" step={1} value={draftUntil} onChange={(event) => setDraftUntil(event.target.value)} />
      </Labelled>
      <Button type="submit" variant="primary">Show</Button>
      <div className="w-36"><NativeSelect id="history-preset" aria-label="History range" value={PRESETS.some(([, value]) => value === hours) && !until ? String(hours) : ''}
        onChange={(event) => {
          if (!event.target.value) return;
          setDraftHours(event.target.value); setDraftUntil('');
          keepInAddress({ hours: event.target.value === '1' ? null : event.target.value, until: null });
        }} choices={[{ value: '', label: 'Range…' }, ...PRESETS.map(([label, value]) => ({ value: String(value), label }))]} /></div>
    </form>
  );
}

/** Resource history: a tab per device group, a choice of sensor, its chart, Expand and Reset zoom. */
function History({ data, host, group, setGroup, preferences, onHold }: {
  data: TelemetryPage; host: Host; group: string; setGroup: (group: string) => void; preferences: TimePreferences; onHold: (key: string, held: boolean) => void;
}) {
  const history = data.history!;
  const groups = useMemo(() => drawnGroups(history.groups), [history.groups]);
  const active = groups.find((one) => one.id === group) ?? groups[0];
  const [metric, setMetric] = useState('');
  const [zoom, setZoom] = useState<[number, number]>([0, 100]);
  const [expanded, setExpanded] = useState(false);
  const range = `${host.identity}:${data.hours}:${data.until}`;
  useEffect(() => { setZoom([0, 100]); }, [range]);
  useEffect(() => { onHold('dialog', expanded); }, [expanded, onHold]);
  const chart = active?.charts.find((one) => one.title === metric) ?? active?.charts[0];
  const values = chart ? chart.lines.flatMap((line) => line.values).filter((value): value is number => value != null) : [];
  const unavailable = chart ? chart.lines.filter((line) => !line.values.some((value) => value != null)).map((line) => line.name) : [];
  const zone = zoneOf(preferences);
  const draw = (height: number, label: string) => chart && (
    <LineChart lines={chart.lines} begin={history.begin} end={history.end} step={history.step} unit={chart.unit} zoom={zoom} onZoom={setZoom}
      label={label} timeZone={zone} clock12={preferences.clock === '12'} height={height} onDragging={(dragging) => onHold('drag', dragging)} />
  );
  const current = chart ? (chart.compare ? `${chart.lines.length} devices` : reading(chart.current, chart.unit)) : '';
  const tabKeys = (event: KeyboardEvent, index: number) => {
    if (!['Home', 'End', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? groups.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + groups.length) % groups.length;
    setGroup(groups[next]!.id);
    document.getElementById(`telemetry-tab-${groups[next]!.id}`)?.focus();
  };
  return (
    <section className="min-w-0" aria-label="Resource graphs">
      <Heading>Resource history</Heading>
      <RangeForm hours={data.hours} until={data.until} preferences={preferences} onEditing={(editing) => onHold('range', editing)} />
      {data.history_error && <div className="mb-3"><Alert tone="warning" title={data.history_error} /></div>}
      <div id="viz-tabs" role="tablist" aria-label="Hardware graphs" className="mb-2 flex flex-wrap gap-1 border-b border-border">
        {groups.map((one, index) => (
          <button key={one.id} id={`telemetry-tab-${one.id}`} type="button" role="tab" aria-selected={one.id === active?.id} aria-controls="graph-panel"
            tabIndex={one.id === active?.id ? 0 : -1} onClick={() => setGroup(one.id)} onKeyDown={(event) => tabKeys(event, index)}
            className={`-mb-px rounded-t-md border px-3 py-1.5 text-sm font-semibold ${one.id === active?.id ? 'border-border border-b-surface-raised bg-surface-raised text-text' : 'border-transparent text-text-muted hover:text-text'}`}>
            {one.title}
          </button>
        ))}
      </div>
      {active && chart && (
        <div id="graph-panel" role="tabpanel" aria-labelledby={`telemetry-tab-${active.id}`} tabIndex={0} className="flex flex-col gap-3">
          <ChoicePills label="Graph metric" value={chart.title} onChange={setMetric} items={active.charts.map((one) => ({ label: one.title, value: one.title }))} />
          <figure id="graph-grid" className="m-0 rounded-md border border-border p-2">
            <figcaption className="flex items-center justify-between gap-2 text-sm"><span data-title>{active.title} · {chart.title}</span><strong data-current>{current}</strong></figcaption>
            {values.length ? draw(180, `${active.title} ${chart.title}: current ${chart.compare ? 'multiple devices' : current}`)
              : <p className="p-3 text-sm text-text-muted" data-no-history>No readings were retained for this sensor in this time range.</p>}
            <div className="flex items-center justify-between gap-2">
              <small className="text-text-muted" data-extents>
                {values.length ? `${reading(Math.min(...values), chart.unit)} – ${reading(Math.max(...values), chart.unit)}${unavailable.length ? ` · ${unavailable.join(', ')} unavailable` : ''}` : 'No history in this range'}
              </small>
              <Button variant="ghost" disabled={!values.length} aria-label={`Expand ${chart.title}`} onClick={() => setExpanded(true)}>Expand</Button>
            </div>
          </figure>
        </div>
      )}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <p id="chart-context" className="m-0 text-sm text-text-muted">Times in {zone}. Drag across a graph to zoom.</p>
        <Button id="reset-zoom" variant="secondary" disabled={!values.length || (zoom[0] === 0 && zoom[1] === 100)} onClick={() => setZoom([0, 100])}>Reset zoom</Button>
      </div>
      {chart && (
        <Modal open={expanded} onOpenChange={setExpanded} title={`${host.hostname} · ${active!.title} · ${chart.title}`} wide>
          <div id="expanded-chart">{expanded && draw(400, `${host.hostname} · ${active!.title} · ${chart.title}`)}</div>
        </Modal>
      )}
    </section>
  );
}

function HostView({ data, host, preferences, onHold }: { data: TelemetryPage; host: Host; preferences: TimePreferences; onHold: (key: string, held: boolean) => void }) {
  const address = useAddress();
  const asked = new URLSearchParams(address).get('gpu');
  const [group, setGroup] = useState(asked && /^\d+$/.test(asked) ? `gpu-${asked}` : 'processor');
  useEffect(() => { setGroup(asked && /^\d+$/.test(asked) ? `gpu-${asked}` : 'processor'); }, [host.identity]);
  const inspect = (card: number) => {
    setGroup(`gpu-${card}`);
    document.getElementById(`telemetry-tab-gpu-${card}`)?.focus({ preventScroll: true });
  };
  return (
    <Card className="min-w-0">
      <div id="host-view" className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h2 id="host-title" className="m-0 text-lg font-semibold">{host.hostname}</h2>
            <span id="host-subtitle" className="text-sm text-text-muted">{snapshot(host)}</span>
            <span id="host-uptime" className="text-sm text-text-muted">Uptime <span id="host-uptime-value">{uptime(host.uptime)}</span></span>
          </div>
          <div className="ml-auto flex items-center gap-2"><State host={host} /><ViewLink href="/telemetry" go={() => open('/telemetry')} className="text-sm">All hosts</ViewLink></div>
        </div>
        {host.retained_only
          ? <Alert tone="warning" title="This physical host is outside the current telemetry inventory. Only retained history is shown; current readings and controls are unavailable." />
          : !host.fresh && <Alert tone="warning" title="Current readings are unknown. Retained history and known device capacity remain available." />}
        <div id="host-totals" aria-label="Selected host readings" className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-4">
          <Meter label="CPU load" value={host.cpu} />
          <Meter label="CPU temperature" value={host.temperature} maximum={110} unit="temperature" />
          <Meter label="Memory used" value={host.ram} maximum={host.ram_total} unit="memory" note={`of ${amount(host.ram_total, 'memory')}`} />
          <Meter label="Disk used" value={host.disk_percent} />
        </div>
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
          {data.history && <History data={data} host={host} group={group} setGroup={setGroup} preferences={preferences} onHold={onHold} />}
          <Inventory host={host} mayWake={data.may_wake} selected={group} inspect={inspect} />
        </div>
      </div>
    </Card>
  );
}

function Fleet({ hosts }: { hosts: Host[] }) {
  return (
    <Card title="Fleet overview" actions={<span className="text-sm text-text-muted">Select a host or GPU</span>}>
      {hosts.length
        ? <div id="host-grid" className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(min(100%,20rem),1fr))]">{hosts.map((host) => <HostTile key={host.identity} host={host} />)}</div>
        : <div id="fleet-empty"><strong>No hosts registered</strong><p className="mt-1 text-text-muted">Telemetry appears when a host reports its hardware.</p></div>}
    </Card>
  );
}

function Sidebar({ hosts, chosen }: { hosts: Host[]; chosen: string }) {
  const link = 'flex items-center justify-between gap-2 rounded-md px-3 py-2 no-underline hover:bg-surface-sunken aria-[current=page]:bg-highlight-soft';
  return (
    <aside aria-label="Host navigation" className="min-w-0">
      <Card title="Physical hosts">
        <nav className="flex flex-col gap-1">
          <ViewLink href="/telemetry" go={() => open('/telemetry')} aria-current={chosen ? undefined : 'page'} className={link}>
            <span><strong className="text-text">All hosts</strong><small className="block text-text-muted">Fleet overview</small></span><Badge tone="info">{hosts.length}</Badge>
          </ViewLink>
          <div id="host-list" className="flex flex-col gap-1">
            {hosts.map((host) => (
              <ViewLink key={host.identity} href={host.href} go={() => open(host.href)} data-host={host.identity} aria-current={chosen === host.identity ? 'page' : undefined} className={link}>
                <span className="min-w-0"><strong className="block truncate text-text">{host.hostname}</strong><small className="block text-text-muted">{host.gpus.length} known GPUs · {host.label}</small></span>
                <span aria-hidden="true" data-state={host.fresh ? 'reporting' : 'offline'} className={`size-2.5 shrink-0 rounded-full ${host.fresh ? 'bg-success' : 'bg-text-faint'}`} />
              </ViewLink>
            ))}
          </div>
        </nav>
        <p className="mt-3 border-t border-border pt-3 text-sm text-text-muted"><span id="host-count">{hosts.length}</span> hosts</p>
      </Card>
    </aside>
  );
}

export function Telemetry() {
  const path = usePath();
  const address = useAddress();
  const params = new URLSearchParams(address);
  const identity = identityOf(path, address);
  const hours = params.get('hours') ?? '';
  const until = params.get('until') ?? '';
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const [holds, setHolds] = useState<Record<string, boolean>>({});
  const onHold = useMemo(() => (key: string, held: boolean) => setHolds((current) => current[key] === held ? current : { ...current, [key]: held }), []);
  const [poll, setPoll] = useState(10);
  const query = useQuery({
    ...telemetryQuery(identity, hours, until), placeholderData: keepPreviousData,
    refetchInterval: usePolling(poll * 1000, Object.values(holds).some(Boolean)),
  });
  const data = query.data;
  useEffect(() => { if (data?.poll) setPoll(data.poll); }, [data?.poll]);
  const said = params.get('said');
  const host = data?.host && data.host.identity === identity ? data.host : null;
  useEffect(() => { document.title = `${host ? `${host.hostname} telemetry` : 'Telemetry'} · openWeightGym`; }, [host?.hostname]);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Telemetry" actions={
        <div className="flex flex-wrap items-center gap-2">
          {data && <span className="text-sm text-text-muted">Snapshot {formatInstant(data.snapshot_at, preferences)}</span>}
          <Button variant="secondary" icon="refresh" onClick={() => void query.refetch()}>Refresh</Button>
        </div>
      } />
      {said && <Alert tone={params.get('failed') ? 'danger' : 'info'} title={said}
        action={<Button variant="ghost" onClick={() => keepInAddress({ said: null, failed: null })}>Dismiss</Button>} />}
      {query.isError && data && (
        <div id="telemetry-refresh-error"><Alert tone="warning" title="Refresh failed. Values shown are from the previous snapshot. Retrying automatically." /></div>
      )}
      {query.isError && !data && (
        <Alert tone="danger" title={query.error instanceof ApiError ? query.error.message : 'Telemetry is not answering; retrying.'} />
      )}
      {!data && !query.isError && <Skeleton className="h-64" />}
      {data && (
        <>
          <div id="fleet-totals" aria-label="Fleet hardware summary" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatTile label="Hosts reporting" value={`${data.summary.reporting} / ${data.summary.total}`} />
            <div><StatTile label="Known GPU devices" value={data.summary.gpus} />{data.summary.partial && <small className="text-text-muted">Some inventory unavailable</small>}</div>
            <StatTile label="Known VRAM installed" value={amount(data.summary.vram, 'memory')} />
            <StatTile label="Needs attention" value={data.summary.attention} />
          </div>
          <div className="grid gap-4 lg:grid-cols-[16rem_minmax(0,1fr)]">
            <Sidebar hosts={data.hosts} chosen={identity} />
            <section id="main-view" aria-label="Telemetry workspace" className="min-w-0">
              {!identity ? <Fleet hosts={data.hosts} />
                : host ? <HostView data={data} host={host} preferences={preferences} onHold={onHold} />
                  : <Skeleton className="h-64" />}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
