import { ApiError } from '@jpkell/auth-client';
import { Alert, Badge, Button, Card, Switch } from '@jpkell/ui';
import { useState, type FormEvent, type ReactNode } from 'react';
import { TwoClickButton } from '../../components/TwoClickButton';
import { formatInstant, type TimePreferences } from '../../time';
import { dirty, draftKey, saveBody, saveProgram, type Drafts, type SettingRow, type Value } from '../settings/api';
import { SettingField } from '../settings/SettingField';
import { post, stateWords, type Engine, type NodeChoice, type NodeControls } from './api';

/** A save's outcome beside its button. */
export type Outcome = { tone: 'success' | 'danger' | 'muted'; text: string };

export const failure = (error: unknown, fallback = 'The node did not answer. Try again.') => (error instanceof ApiError ? error.message : fallback);

export function OutcomeText({ outcome }: { outcome?: Outcome }) {
  if (!outcome) return null;
  return <span role="status" className={outcome.tone === 'danger' ? 'text-sm text-danger' : outcome.tone === 'success' ? 'text-sm text-success' : 'text-sm text-text-muted'}>{outcome.text}</span>;
}

/** What every panel is given: the node, its drafts (kept per node by the page) and a way to read it again. */
export interface PanelProps {
  machine: string;
  drafts: Drafts;
  change: (key: string, value: Value) => void;
  /** Clear these drafts once saved; with `sent`, only those still holding what was sent (an edit made during the save stays). */
  forget: (keys: string[], sent?: Drafts) => void;
  saved: () => Promise<unknown>;
  preferences: TimePreferences;
  /** The node is not answering: saves that must reach it now are held (Wake and lifecycle are the control node's). */
  offline: boolean;
}

/** Programs whose saves must reach the node itself. */
export const LIVE = ['loadcoach', 'spotter'];
const held = (panel: PanelProps) => (panel.offline ? `${panel.machine} is unavailable` : undefined);

/**
 * Rows of LoadCoach settings saved together on this node (GPU & RAM policy, Model defaults & KV cache), through
 * `POST /api/v1/settings/loadcoach` with the node.
 */
export function NodeRows({ rows, title, button, panel }: { rows: SettingRow[]; title?: string; button: string; panel: PanelProps }) {
  const [outcome, setOutcome] = useState<Outcome>();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const body = saveBody(rows, panel.drafts);
    const sent = { ...panel.drafts };
    setBusy(true);
    try {
      const answer = Object.keys(body.values).length ? await saveProgram('loadcoach', { ...body, node: panel.machine }) : { said: 'Nothing was changed.' };
      panel.forget(rows.map(draftKey), sent);
      await panel.saved();
      setOutcome({ tone: 'success', text: answer.said });
    } catch (error) {
      if (error instanceof ApiError) setErrors(Object.fromEntries(Object.entries((error.details.fields ?? {}) as Record<string, string>).map(([name, why]) => [`loadcoach:${name}`, why])));
      setOutcome({ tone: 'danger', text: failure(error) });
    } finally { setBusy(false); }
  };
  const revert = async (row: SettingRow) => {
    setBusy(true);
    try {
      const answer = await saveProgram(row.program, { reset: row.name, node: panel.machine });
      panel.forget([draftKey(row)]);
      await panel.saved();
      setOutcome({ tone: 'success', text: answer.said });
    } catch (error) { setOutcome({ tone: 'danger', text: failure(error) }); } finally { setBusy(false); }
  };
  return (
    <form noValidate onSubmit={(event) => void submit(event)} className="mt-4" aria-label={title ?? button}>
      {title && <h3 className="mb-2 text-base font-semibold">{title}</h3>}
      <div className="grid gap-x-6 md:grid-cols-2">
        {rows.map((row) => (
          <SettingField key={row.name} row={row} drafts={panel.drafts} onChange={(key, value) => { panel.change(key, value); setErrors(({ [key]: _, ...rest }) => rest); }}
            preferences={panel.preferences} onRevert={(target) => void revert(target)} reverting={busy} error={errors[draftKey(row)]} hidden={false} />
        ))}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" disabled={busy || panel.offline} title={held(panel)}>{button}</Button>
        <OutcomeText outcome={outcome ?? (rows.some((row) => dirty(row, panel.drafts)) ? { tone: 'muted', text: 'Unsaved changes.' } : undefined)} />
      </div>
    </form>
  );
}

/** GPUs & host RAM: which cards to leave out, which runtime may use each, and the node's GPU and RAM policy. */
export function Gpus({ node, panel }: { node: NodeControls; panel: PanelProps }) {
  const gpu = node.gpu!;
  const [outcome, setOutcome] = useState<Outcome>();
  const [busy, setBusy] = useState(false);
  const off = (card: string) => `gpu:disabled:${card}`;
  const allow = (engine: string, card: string) => `gpu:${engine}:${card}`;
  const assigned = (engine: string, card: { id: string; key: string }) =>
    !(engine in gpu.engine_gpus) || gpu.engine_gpus[engine].includes(card.id) || gpu.engine_gpus[engine].includes(card.key);
  const checked = (key: string, saved: boolean) => (key in panel.drafts ? panel.drafts[key] === true : saved);
  const keys = [...gpu.cards.map((card) => off(card.key)), ...gpu.engines.flatMap((engine) => gpu.cards.map((card) => allow(engine.id, card.key)))];
  const changed = gpu.cards.some((card) => checked(off(card.key), card.disabled) !== card.disabled
    || gpu.engines.some((engine) => checked(allow(engine.id, card.key), assigned(engine.id, card)) !== assigned(engine.id, card)));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const sent = { ...panel.drafts };
    setBusy(true);
    try {
      const answer = await post('gpus', {
        machine: panel.machine,
        disabled: gpu.cards.filter((card) => checked(off(card.key), card.disabled)).map((card) => card.key),
        engines: Object.fromEntries(gpu.engines.map((engine) => [engine.id, gpu.cards
          .filter((card) => card.compatible_engines.includes(engine.id) && checked(allow(engine.id, card.key), assigned(engine.id, card))).map((card) => card.key)])),
      });
      panel.forget(keys, sent);
      await panel.saved();
      setOutcome({ tone: 'success', text: answer.said });
    } catch (error) { setOutcome({ tone: 'danger', text: failure(error) }); } finally { setBusy(false); }
  };
  return (
    <section id="manage-gpus" aria-label="GPUs & host RAM"><Card title="GPUs & host RAM">
      {gpu.error ? <Alert tone="warning" title={gpu.error} /> : (
        <form onSubmit={(event) => void submit(event)} aria-label="GPU assignments form">
          <div className="overflow-x-auto">
            <table className="w-full text-sm" aria-label="GPU assignments">
              <thead><tr className="border-b border-border text-left">
                <th className="py-2 pr-3">Card</th><th className="py-2 pr-3">Device / loaded models</th><th className="py-2 pr-3">Disable</th>
                {gpu.engines.map((engine) => <th key={engine.id} className="py-2 pr-3">{engine.label}</th>)}
              </tr></thead>
              <tbody>
                {gpu.cards.map((card) => (
                  <tr key={card.key} className="border-b border-border/60 align-middle">
                    <td className="py-2 pr-3"><code>{card.id}</code></td>
                    <td className="py-2 pr-3">{card.description || 'Configured device'}
                      {card.vendor && <small className="block text-text-muted">{card.vendor} · {card.pci}</small>}
                      <small className="block text-text-muted">{card.models.join(', ') || 'No loaded models'}</small></td>
                    <td className="py-2 pr-3"><input type="checkbox" aria-label={`Disable ${card.id}`} checked={checked(off(card.key), card.disabled)}
                      onChange={(event) => panel.change(off(card.key), event.target.checked)} /></td>
                    {gpu.engines.map((engine) => (
                      <td key={engine.id} className="py-2 pr-3">{card.compatible_engines.includes(engine.id)
                        ? <input type="checkbox" aria-label={`Allow ${card.id} for ${engine.label}`} checked={checked(allow(engine.id, card.key), assigned(engine.id, card))}
                          onChange={(event) => panel.change(allow(engine.id, card.key), event.target.checked)} />
                        : <span className="text-sm text-text-muted">Unsupported backend</span>}</td>
                    ))}
                  </tr>
                ))}
                {!gpu.cards.length && <tr><td colSpan={3 + gpu.engines.length} className="py-3 text-text-muted">No NVIDIA, AMD or Intel GPUs were detected. CPU inference is still available. Check hardware and driver access on this node, then restart compute.</td></tr>}
              </tbody>
            </table>
          </div>
          {gpu.missing_disabled.length > 0 && <p className="text-text-muted">Excluded cards currently missing: {gpu.missing_disabled.join(', ')}. Their exclusions are kept if they return.</p>}
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Button type="submit" variant="primary" disabled={busy || panel.offline} title={held(panel)}>Save GPUs</Button>
            <OutcomeText outcome={outcome ?? (changed ? { tone: 'muted', text: 'Unsaved changes.' } : undefined)} />
          </div>
        </form>
      )}
      {(node.resources ?? []).length > 0 && <NodeRows rows={node.resources!} title="GPU & RAM policy" button="Save GPU and RAM policy" panel={panel} />}
    </Card></section>
  );
}

/** One runtime's paths and limits: saved on the node and applied when its compute service restarts. */
function Runtime({ engine, panel }: { engine: Engine; panel: PanelProps }) {
  const key = (field: string) => `engine:${engine.id}:${field}`;
  const value = (field: string) => (key(field) in panel.drafts ? panel.drafts[key(field)] : engine.configured[field] ?? '');
  const [outcome, setOutcome] = useState<Outcome>();
  const [busy, setBusy] = useState(false);
  const enabled = value('enabled') === true;
  const [open, setOpen] = useState(enabled || engine.pending);
  const keys = engine.fields.map((field) => key(field.name));
  const send = async (reset: boolean) => {
    const sent = { ...panel.drafts };
    setBusy(true);
    try {
      const answer = await post('engines', reset ? { machine: panel.machine, engine: engine.id, do: 'reset' }
        : { machine: panel.machine, engine: engine.id, options: Object.fromEntries(engine.fields.map((field) => [field.name, value(field.name)])) });
      panel.forget(keys, reset ? undefined : sent);
      await panel.saved();
      setOutcome({ tone: 'success', text: answer.said });
    } catch (error) { setOutcome({ tone: 'danger', text: failure(error) }); } finally { setBusy(false); }
  };
  const unsent = keys.some((name) => name in panel.drafts && String(panel.drafts[name]) !== String(engine.configured[name.split(':')[2]] ?? ''));
  return (
    <section aria-label={`${engine.label} runtime`} className="border-b border-border pb-4 last:border-0">
      <form aria-label={`${engine.label} engine settings`} onSubmit={(event) => { event.preventDefault(); void send(false); }}>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <h3 className="m-0 text-base font-semibold">{engine.label}</h3>
          <Badge tone={engine.available && engine.enabled ? 'success' : 'neutral'}>{engine.available && engine.enabled ? 'Available' : 'Unavailable'}</Badge>
          {engine.pending && <Badge tone="warning">Changes pending restart</Badge>}
          <span className="ml-auto"><Switch id={`engine-${engine.id}-enabled`} label="Enabled" aria-label={`Enable ${engine.label}`} checked={enabled}
            onCheckedChange={(on) => { panel.change(key('enabled'), on); if (on) setOpen(true); }} /></span>
        </div>
        <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)} data-runtime-options="">
          <summary className="cursor-pointer text-sm font-semibold text-text-muted">Paths & limits</summary>
          {engine.why && <p className="text-sm text-text-muted">{engine.why}</p>}
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            {engine.fields.filter((field) => field.name !== 'enabled').map((field) => {
              const id = `engine-${engine.id}-${field.name}`;
              if (field.type === 'boolean') {
                return <Switch key={field.name} id={id} label={field.label} checked={value(field.name) === true} onCheckedChange={(on) => panel.change(key(field.name), on)} />;
              }
              return (
                <div key={field.name} className={field.type === 'string' ? 'flex flex-col gap-1 sm:col-span-2' : 'flex flex-col gap-1'}>
                  <label htmlFor={id} className="text-sm font-semibold">{field.label}{field.name.endsWith('_mib') ? ' (MiB)' : ''}</label>
                  <input id={id} type={field.type === 'integer' ? 'number' : 'text'} min={field.minimum} max={field.maximum} autoCapitalize="none" spellCheck={false}
                    value={String(value(field.name) ?? '')} onChange={(event) => panel.change(key(field.name), field.type === 'integer' ? event.target.value : event.target.value)}
                    className={`h-control min-w-0 rounded-md border border-border-strong bg-surface-raised px-3 text-text${field.type === 'string' ? ' font-mono' : ''}`} />
                </div>
              );
            })}
          </div>
        </details>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button type="submit" variant="primary" disabled={busy || panel.offline} title={held(panel)}>Save {engine.label}</Button>
          <Button type="button" disabled={busy || panel.offline} title={held(panel)} onClick={() => void send(true)}>Revert to file</Button>
          <OutcomeText outcome={outcome ?? (unsent ? { tone: 'muted', text: 'Unsaved changes.' } : undefined)} />
        </div>
      </form>
    </section>
  );
}

/** Inference runtimes, with llama.cpp's inherited loading defaults beneath it. */
export function Runtimes({ node, panel }: { node: NodeControls; panel: PanelProps }) {
  const engines = node.engines ?? [];
  const defaults = (node.llama ?? []).length > 0 && (
    <section aria-label="llama.cpp loading defaults">
      <NodeRows rows={node.llama!} title="Model defaults & KV cache" button="Save model defaults" panel={panel} />
      <p className="text-sm text-text-muted">Inherited loading flags, including K/V cache types, used when loading a model. Per-model flags override these defaults.</p>
    </section>
  );
  return (
    <section id="inference-engines" aria-label="Inference runtimes"><Card title="Inference runtimes">
      {node.engine_error && <p className="text-sm text-text-muted">{node.engine_error}</p>}
      <div className="flex flex-col gap-4">
        {engines.map((engine) => <div key={engine.id}><Runtime engine={engine} panel={panel} />{engine.id === 'llama_cpp' && defaults}</div>)}
        {!engines.length && <p className="m-0 text-sm text-text-muted">No inference runtimes reported by this node.</p>}
        {!engines.some((engine) => engine.id === 'llama_cpp') && defaults}
      </div>
      <p className="mb-0 mt-3 text-sm text-text-muted">Runtime paths and limits apply after the compute service restarts. Saving paths does not install a runtime or stop loaded models.</p>
    </Card></section>
  );
}

/** Security & lifecycle: the machine key and its rotation, then enable, disable or retire. */
export function Lifecycle({ node, controls, panel, said }: { node: NodeChoice; controls: NodeControls; panel: PanelProps; said: (text: string, failed: boolean) => void }) {
  const key = controls.machine_key;
  const daysKey = 'key:rotation_days';
  const days = daysKey in panel.drafts ? String(panel.drafts[daysKey]) : String(key?.rotation_days ?? 0);
  const [busy, setBusy] = useState(false);
  const act = async (path: string, json: object, forget: string[] = []) => {
    const sent = { ...panel.drafts };
    setBusy(true);
    try {
      const answer = await post(path, { machine: node.name, ...json });
      panel.forget(forget, sent);
      await panel.saved();
      said(answer.said, false);
    } catch (error) { said(failure(error), true); } finally { setBusy(false); }
  };
  const editable = controls.editable;
  return (
    <section id="node-lifecycle" aria-label="Security & lifecycle"><Card title="Security & lifecycle">
      {key && editable && (
        <section id="machine-key" aria-label="Machine key" className="mb-3 border-b border-border pb-3">
          <h3 className="mb-1 text-base font-semibold">Machine key</h3>
          <p className="mb-2 text-sm text-text-muted">Last rotated {key.changed ? formatInstant(key.changed, panel.preferences) : 'never'}.</p>
          {key.last_error && <Alert tone="warning" title={`Scheduled rotation: ${key.last_error}`} />}
          <form className="mb-2 flex flex-wrap items-end gap-2" onSubmit={(event) => { event.preventDefault(); void act('machine-key', { rotation_days: Number(days) }, [daysKey]); }}>
            <div className="flex flex-col gap-1">
              <label htmlFor="rotation-days" className="text-sm font-semibold">Rotate every (days)</label>
              <input id="rotation-days" type="number" min={0} max={3650} step={1} required value={days} onChange={(event) => panel.change(daysKey, event.target.value)}
                className="h-control w-40 rounded-md border border-border-strong bg-surface-raised px-3 text-text" />
            </div>
            <Button type="submit" variant="primary" disabled={busy || panel.offline} title={held(panel)}>Save schedule</Button>
          </form>
          <div className="flex flex-wrap items-center gap-2">
            <TwoClickButton label="Rotate now" confirm={`Replace ${node.name}'s machine key now?`} variant="secondary" disabled={busy || panel.offline} title={held(panel)} onConfirm={() => void act('machine-key', {})} />
            <span className="text-sm text-text-muted">0 disables the schedule.{key.next_rotation ? ` Next: ${formatInstant(key.next_rotation, panel.preferences)}.` : ''}</span>
          </div>
          <details className="mt-2"><summary className="cursor-pointer text-sm font-semibold text-text-muted">Rotation & key recovery</summary>
            <p className="text-sm text-text-muted">The gateway sends the replacement key to {node.name} first, sealed with the current key. The old key remains valid for ten minutes. If the two sides fall out of step, run <code>loadcoach --replace-key</code> on that node.</p>
          </details>
        </section>
      )}
      <h3 className="mb-1 text-base font-semibold">Node lifecycle</h3>
      <p className="mb-2 text-sm"><strong>{node.name}</strong> is {node.lifecycle}. Reachability: {stateWords(node.state)}.</p>
      <p className="text-sm text-text-muted">Disable stops new work and wake requests while keeping telemetry visible. Retire stops monitoring and hides the node from telemetry. Historical logs are preserved. Existing work can finish.</p>
      <div className="flex flex-wrap gap-2">
        {node.lifecycle !== 'active' && node.configured && <Button variant="primary" disabled={busy} onClick={() => void act('lifecycle', { state: 'active' })}>Enable node</Button>}
        {node.lifecycle === 'active' && <TwoClickButton label="Disable node" confirm={`Disable ${node.name} for new work?`} disabled={busy} onConfirm={() => void act('lifecycle', { state: 'disabled' })} />}
        {node.lifecycle !== 'retired' && <TwoClickButton label="Retire node" confirm={`Retire ${node.name}?`} disabled={busy} onConfirm={() => void act('lifecycle', { state: 'retired' })} />}
      </div>
      {node.lifecycle_changed && <p className="mb-0 mt-2 text-sm text-text-muted">Changed by {node.lifecycle_changed.by}{node.lifecycle_changed.at ? ` · ${formatInstant(node.lifecycle_changed.at, panel.preferences)}` : ''}.</p>}
      {!node.configured && <p className="mb-0 mt-2 text-sm text-text-muted">This is a retained registration. Pair or configure the node again before enabling it.</p>}
    </Card></section>
  );
}

/** The node avatar: its first letter. */
export const Avatar = ({ name }: { name: string }): ReactNode => (
  <span aria-hidden="true" className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-highlight-soft font-semibold text-highlight">{name.slice(0, 1).toUpperCase()}</span>
);
