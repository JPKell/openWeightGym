import { Badge, Button, Card, cn, Input } from '@jpkell/ui';
import { useState, type ReactNode } from 'react';
import { shown } from '../../format';
import { stateWords } from '../compute-nodes/api';
import { ModeChoice } from '../Models';
import { More } from '../settings/SettingField';
import {
  gives, INTEGER_FLAGS, labelOf, PRESET_FLAGS, type Column, type Draft, type FlagRow, type GroupKey, type LlmView, type NodeDraft, type Part, type SharedDraft,
} from './draft';

/** Change one node's column; with several nodes shown, the change is made in each of them (model-matrix.js `spread`). */
export type EditNode = (machine: string, change: (node: NodeDraft, column: Column) => NodeDraft) => void;
export type EditShared = (change: (shared: SharedDraft) => SharedDraft) => void;

const BOX = 'size-4 accent-highlight';
const SMALL = 'h-8 text-sm';
const HINT = 'block text-xs font-normal text-text-muted';

interface Ctx {
  view: LlmView; draft: Draft; visible: Set<string>; onlyDiffer: boolean; editNode: EditNode; editShared: EditShared;
}

/** One row of node cells: the setting's label, then each node's field; it says whether the nodes' values differ. */
function Row({ ctx, label, value, cell, anchor }: {
  ctx: Ctx; label: ReactNode; value?: (node: NodeDraft) => string; cell: (column: Column, node: NodeDraft) => ReactNode; anchor?: boolean;
}) {
  const { view, draft, visible, onlyDiffer } = ctx;
  const values = value ? view.columns.map((column) => value(draft.nodes[column.machine])) : [];
  const lead = values[view.columns.findIndex((column) => column.selected)] ?? values[0];
  const differs = new Set(values).size > 1;
  return (
    <tr className="align-top" data-matrix-row={value ? '' : undefined} data-row-anchor={anchor ? '' : undefined}
      data-differs={value ? String(differs) : undefined} hidden={Boolean(value) && onlyDiffer && !differs}>
      <th scope="row" className="w-56 border-t border-border p-2 text-left text-sm font-semibold">{label}</th>
      {view.columns.map((column, index) => (
        <td key={column.machine} data-node={column.machine} hidden={!visible.has(column.machine)}
          className={cn('min-w-52 border-t border-border p-2', column.selected && 'bg-surface-sunken/40', value && view.columns.length > 1 && values[index] !== lead && 'differs bg-warning-soft/40')}>
          {cell(column, draft.nodes[column.machine])}
        </td>
      ))}
    </tr>
  );
}

/** A row of settings every copy shares: they span the node columns, two to a row. */
function SharedRow({ ctx, children }: { ctx: Ctx; children: ReactNode }) {
  return (
    <tr data-matrix-shared><td colSpan={ctx.view.columns.length + 1} className="border-t border-border p-2">
      <div className="grid gap-3 md:grid-cols-2">{children}</div>
    </td></tr>
  );
}

function SharedItem({ label, htmlFor, flag, children, wide, added }: { label: string; htmlFor?: string; flag?: string; children: ReactNode; wide?: boolean; added?: boolean }) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-1', wide && 'md:col-span-2')} data-model-added={added ? '' : undefined}>
      <div className="flex items-baseline gap-2 text-sm font-semibold">
        {htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <span>{label}</span>}
        {flag && <code className="matrix-flag text-xs text-text-muted">{flag}</code>}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function Suppress({ name, flag, checked, onChange, follow }: { name: string; flag: string; checked: boolean; onChange: (on: boolean) => void; follow?: boolean }) {
  return (
    <label className="mt-1 flex items-center gap-1 text-xs text-text-muted">
      <input type="checkbox" className={BOX} name={name} value={flag} checked={checked} data-suppress-follow={follow ? '' : undefined}
        onChange={(event) => onChange(event.target.checked)} />
      <span>Ignore inherited default{follow ? null : <span className="sr-only"> for {flag}</span>}</span>
    </label>
  );
}

function Toggle({ id, name, checked, onChange, label, disabled, controls }: {
  id: string; name: string; checked: boolean; onChange: (on: boolean) => void; label: ReactNode; disabled?: boolean; controls?: string;
}) {
  return (
    <label htmlFor={id} className="inline-flex items-center gap-2 text-sm">
      <input id={id} name={name} value="yes" type="checkbox" role="switch" className={BOX} checked={checked} disabled={disabled} aria-controls={controls}
        onChange={(event) => onChange(event.target.checked)} />
      {label}
    </label>
  );
}

/** A projector or adapter file: those whose metadata name this model's file first (the Jinja `part_choice`). */
export function PartChoice({ parts, what, name, value, label, id, onChange }: {
  parts: Part[]; what: string; name: string; value: string; label: string; id?: string; onChange: (value: string) => void;
}) {
  const own = parts.filter((part) => part.what === what);
  return (
    <select id={id} name={name} aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}
      className="h-9 w-full rounded-md border border-border bg-surface px-2 text-sm">
      <option value="">none</option>
      {own.filter((part) => part.fits).map((part) => <option key={part.path} value={part.path}>{part.path} · metadata names agree</option>)}
      {own.filter((part) => !part.fits).map((part) => <option key={part.path} value={part.path}>{part.path} · says it is for {part.made_for || 'no model it names'}</option>)}
      {value && !own.some((part) => part.path === value) && <option value={value}>{value} · in none of the places</option>}
    </select>
  );
}

function NodeHead({ column, visible }: { column: Column; visible: boolean }) {
  return (
    <th scope="col" className={cn('matrix-node border-b border-border p-2 text-left', column.selected && 'is-selected')} data-node={column.machine} hidden={!visible}>
      <a href={column.link} className="font-semibold text-text" aria-current={column.selected ? 'true' : undefined}>{column.machine}</a>
      {column.name !== column.logical && <code className={HINT}>{column.name}</code>}
      <span className={HINT}>{stateWords(column.state)} · {column.enabled ? 'enabled' : 'disabled'}</span>
    </th>
  );
}

/** A group of settings: a card with its summary, and its matrix behind Edit (model_matrix_parts.html `group`). */
function Group({ ctx, id, title, shared, open, onOpen, changed, summary, children, note }: {
  ctx: Ctx; id: GroupKey; title: string; shared?: boolean; open: boolean; onOpen: (open: boolean) => void; changed: boolean;
  summary: [string, string][]; children: ReactNode; note?: ReactNode;
}) {
  const { view, visible, onlyDiffer } = ctx;
  const showing = view.columns.filter((column) => visible.has(column.machine));
  const badge = id === 'model' ? 'Shared identity · node-local files' : shared ? 'Shared · all nodes' : showing.map((column) => column.machine).join(' · ');
  return (
    <section id={`model-group-${id}`} data-model-group={id} data-shared={String(Boolean(shared))} aria-label={title}
      className={cn('model-config-group min-w-0', open && 'is-open lg:col-span-2', changed && 'is-changed')}>
      <Card title={title} className={cn('min-w-0', changed && 'border-highlight')}
        actions={<Button variant="secondary" data-model-edit aria-expanded={open} aria-controls={`model-editor-${id}`}
          aria-label={`${open ? 'Done editing' : 'Edit'} ${title}`} onClick={() => onOpen(!open)}>{open ? 'Done' : 'Edit'}</Button>}>
        <Badge tone={shared ? 'info' : 'neutral'} data-model-scope>{badge}</Badge>
        {!open && (
          <dl className="mt-2 grid gap-1 text-sm" data-model-summary>
            {summary.map(([term, value]) => (
              <div key={term} className="grid grid-cols-[8rem_1fr] gap-2"><dt className="text-text-muted">{term}</dt><dd className="m-0 break-words">{value}</dd></div>
            ))}
          </dl>
        )}
        <div id={`model-editor-${id}`} data-model-group-editor hidden={!open} className="group/editor mt-2">
          <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={`${title} settings`}>
            <table className={cn('model-matrix w-full border-collapse', showing.length === 1 && 'is-single', onlyDiffer && 'only-differences')} aria-label={`${title} by node`} data-model-matrix>
              <thead><tr><th scope="col" className="border-b border-border p-2 text-left text-sm">Setting</th>
                {view.columns.map((column) => <NodeHead key={column.machine} column={column} visible={visible.has(column.machine)} />)}</tr></thead>
              <tbody data-matrix-group={id}>{children}</tbody>
            </table>
          </div>
          {note}
        </div>
      </Card>
    </section>
  );
}

/** The flag rows of one node: a known flag keeps its name; an added row names its own. */
function FlagCell({ column, row, fixed, onChange }: { column: Column; row: FlagRow; fixed: boolean; onChange: (row: FlagRow) => void }) {
  const { prefix, on } = column;
  return (
    <div>
      <div className="flex gap-1">
        {fixed ? <input type="hidden" name={`${prefix}flag`} value={row.flag} />
          : <Input className={SMALL} name={`${prefix}flag`} list="flags" placeholder="another flag" aria-label={`another flag${on}`} autoCapitalize="none" spellCheck={false}
            value={row.flag} onChange={(event) => onChange({ ...row, flag: event.target.value })} />}
        <Input className={SMALL} name={`${prefix}value`} value={row.value} autoCapitalize="none" spellCheck={false}
          placeholder={!fixed ? 'its value' : row.present ? '' : 'not set'} aria-label={`${fixed ? `value of ${row.flag}` : 'its value'}${on}`}
          onChange={(event) => onChange({ ...row, value: event.target.value })} />
      </div>
      <Suppress name={`${prefix}suppress_flag`} flag={row.flag.trim().replace(/^-+/, '')} checked={row.suppress} follow={!fixed}
        onChange={(suppress) => onChange({ ...row, suppress })} />
    </div>
  );
}

/** A llama.cpp copy's placement (the Jinja `hardware` macro): automatic, pinned GPUs or the CPU, splitting and sharing. */
function Hardware({ column, node, edit }: { column: Column; node: NodeDraft; edit: EditNode }) {
  const { prefix, idp, machine } = column;
  const cards = [...new Set([...column.cards, ...node.pins])];
  const set = (patch: Partial<NodeDraft>) => edit(machine, (one) => ({ ...one, ...patch }));
  return (
    <div data-hardware data-hardware-prefix={`${idp}model`} className="flex flex-col gap-2">
      <div role="radiogroup" aria-label="Hardware placement" className="flex flex-wrap gap-2">
        {([['auto', 'Automatic GPU'], ['pin', 'Pin to GPUs'], ['cpu', 'CPU only']] as const).map(([mode, label]) => (
          <label key={mode} className="inline-flex items-center gap-1 text-sm">
            <input type="radio" className={BOX} name={`${idp}model-mode`} value={mode} data-hardware-mode checked={node.mode === mode}
              onChange={() => edit(machine, (one) => ({ ...one, mode, keep: '' }))} />{label}
          </label>
        ))}
      </div>
      <input type="hidden" name={`${prefix}placement_controls`} value="yes" />
      {node.mode === 'cpu' ? <input type="hidden" name={`${prefix}cpu`} value="yes" /> : <input type="hidden" name={`${prefix}gpu`} value="yes" />}
      {node.keep.startsWith('count:') && <input type="hidden" name={`${prefix}keep_gpu_count`} value={node.keep.slice(6)} />}
      {node.keep === 'default' && <input type="hidden" name={`${prefix}keep_default_gpus`} value="yes" />}
      <fieldset id={`${idp}gpu-placement`} data-hardware-pins hidden={node.mode !== 'pin'} disabled={node.mode !== 'pin'}>
        <legend className="text-sm font-semibold">GPUs</legend>
        <div className="flex flex-wrap gap-3">
          {cards.map((card, index) => (
            <label key={card} className="inline-flex items-center gap-1 text-sm">
              <input type="checkbox" className={BOX} name={`${prefix}gpu_card`} value={card} data-gpu-card checked={node.pins.includes(card)}
                ref={index === 0 ? (box) => box?.setCustomValidity(node.mode === 'pin' && !node.pins.length ? 'Choose at least one GPU.' : '') : undefined}
                onChange={(event) => {
                  const wanted = event.target.checked;
                  edit(machine, (one, other) => (other.cards.includes(card) || one.pins.includes(card)
                    ? { ...one, pins: wanted ? [...new Set([...one.pins, card])] : one.pins.filter((pin) => pin !== card) } : one));
                }} />{card}
            </label>
          ))}
        </div>
        {!cards.length && <p className="m-0 text-sm text-text-muted" data-hardware-empty>No enabled GPUs reported for this node.</p>}
      </fieldset>
      {node.mode === 'auto' && (
        <div data-hardware-split><Toggle id={`${idp}allow-split`} name={`${prefix}allow_split`} checked={node.allow_split} label="Allow split across GPUs"
          onChange={(allow_split) => set({ allow_split })} /></div>
      )}
      <Toggle id={`${idp}alone`} name={`${prefix}alone`} checked={node.alone} label="Keep GPUs to itself" onChange={(alone) => set({ alone })} />
    </div>
  );
}

const REASONING = ['', 'on', 'off', 'auto'];
const EFFORT = ['', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh'];

function GenerationItem({ ctx, row, index }: { ctx: Ctx; row: SharedDraft['generation'][number]; index: number }) {
  const { view, editShared } = ctx;
  const id = `generation-${row.flag}`;
  const change = (patch: Partial<FlagRow>) => editShared((shared) => ({ ...shared, generation: shared.generation.map((one, at) => (at === index ? { ...one, ...patch } : one)) }));
  const preset = PRESET_FLAGS.includes(row.flag);
  let control: ReactNode;
  if (row.flag === 'reasoning' || row.flag === 'reasoning-effort') {
    let choices = row.flag === 'reasoning' ? REASONING : [...EFFORT];
    if (row.flag === 'reasoning-effort') choices = [...choices, ...(view.model.chat_template_caps?.reasoning_effort_levels ?? []).filter((level) => !choices.includes(level))];
    control = (
      <select id={id} name="value" aria-label={`value of ${row.flag}`} value={row.value} onChange={(event) => change({ value: event.target.value })}
        className="h-9 w-full rounded-md border border-border bg-surface px-2 text-sm">
        {row.value && !choices.includes(row.value) && <option value={row.value}>{row.value}</option>}
        {choices.map((choice) => <option key={choice} value={choice}>{choice === 'none' ? 'No reasoning' : choice ? choice[0].toUpperCase() + choice.slice(1) : 'Runtime default'}</option>)}
      </select>
    );
  } else {
    control = <Input id={id} name="value" aria-label={`value of ${row.flag}`} value={row.value} autoCapitalize="none" spellCheck={false}
      {...(preset ? { type: 'number', step: INTEGER_FLAGS.includes(row.flag) ? '1' : 'any', placeholder: 'Runtime default',
        ...(['temp', 'top-p', 'top-k', 'min-p'].includes(row.flag) ? { min: row.flag === 'top-k' ? -1 : 0 } : {}) } : {})}
      onChange={(event) => change({ value: event.target.value })} />;
  }
  return (
    <SharedItem label={row.added ? row.flag.replace(/-/g, ' ') : labelOf(row.flag)} htmlFor={id} flag={`--${row.flag}`} added={row.added}>
      <input type="hidden" name="flag" value={row.flag} />
      {control}
      <Suppress name="suppress_flag" flag={row.flag} checked={row.suppress} onChange={(suppress) => change({ suppress })} />
    </SharedItem>
  );
}

function Generation({ ctx }: { ctx: Ctx }) {
  const { view, draft, editShared } = ctx;
  const [adding, setAdding] = useState('');
  const add = () => {
    if (!adding) return;
    if (draft.shared.generation.some((row) => row.flag === adding)) {
      document.getElementById(`generation-${adding}`)?.focus();
      return;
    }
    editShared((shared) => ({ ...shared, generation: [...shared.generation, { flag: adding, value: '', present: false, suppress: false, added: true }] }));
    const flag = adding;
    setAdding('');
    requestAnimationFrame(() => document.getElementById(`generation-${flag}`)?.focus());
  };
  return (
    <SharedRow ctx={ctx}>
      {draft.shared.generation.map((row, index) => <GenerationItem key={row.flag} ctx={ctx} row={row} index={index} />)}
      <div className="flex flex-wrap items-end gap-2 md:col-span-2" data-generation-add>
        <div className="min-w-52 flex-1">
          <label htmlFor="add-generation-flag" className="text-sm font-semibold">Additional generation default</label>
          <select id="add-generation-flag" value={adding} onChange={(event) => setAdding(event.target.value)}
            className="h-9 w-full rounded-md border border-border bg-surface px-2 text-sm">
            <option value="">Choose a setting…</option>
            {view.global_flags.filter((flag) => !PRESET_FLAGS.includes(flag)).sort().map((flag) => <option key={flag} value={flag}>{flag}</option>)}
          </select>
        </div>
        <Button type="button" variant="secondary" data-add-generation onClick={add}>Add default</Button>
      </div>
    </SharedRow>
  );
}

function Adapters({ ctx }: { ctx: Ctx }) {
  const { view, draft, editShared } = ctx;
  const rows = draft.shared.adapters;
  const change = (index: number, patch: Partial<SharedDraft['adapters'][number]>) =>
    editShared((shared) => ({ ...shared, adapters: shared.adapters.map((row, at) => (at === index ? { ...row, ...patch } : row)) }));
  const remove = (index: number) => {
    editShared((shared) => ({ ...shared, adapters: shared.adapters[index].added ? shared.adapters.filter((_, at) => at !== index)
      : shared.adapters.map((row, at) => (at === index ? { ...row, name: '', file: '', scale: '', removed: true } : row)) }));
    document.querySelector<HTMLButtonElement>('[data-add-row="adapter"]')?.focus();
  };
  const shownRows = rows.filter((row) => !row.removed);
  return (
    <tr data-matrix-shared><td colSpan={view.columns.length + 1} className="border-t border-border p-2">
      <div className="overflow-x-auto">
        <table className="w-full text-sm" aria-label="Adapters">
          <thead><tr>{['Name', 'File', 'Strength', 'Action'].map((head) => <th key={head} scope="col" className="p-1 text-left">{head}</th>)}</tr></thead>
          <tbody data-adapter-rows>
            {rows.map((row, index) => (
              <tr key={index} hidden={row.removed} data-model-added={row.added ? '' : undefined} data-adapter-removed={row.removed ? '' : undefined}>
                <td className="p-1"><Input className={SMALL} name="adapter" value={row.name} placeholder="Adapter name" aria-label="adapter name" onChange={(event) => change(index, { name: event.target.value })} /></td>
                <td className="p-1"><PartChoice parts={view.parts} what="adapter" name="adapter_file" value={row.file} label="adapter file" onChange={(file) => change(index, { file })} /></td>
                <td className="p-1"><Input className={SMALL} name="adapter_scale" type="number" step="any" value={row.scale} placeholder="1" aria-label="adapter strength" onChange={(event) => change(index, { scale: event.target.value })} /></td>
                <td className="p-1"><Button type="button" variant="secondary" data-remove-adapter onClick={() => remove(index)}>Remove from draft</Button></td>
              </tr>
            ))}
            {!shownRows.length && <tr><td colSpan={4} className="p-2 text-text-muted">No adapters. Select Add adapter to configure one.</td></tr>}
          </tbody>
        </table>
      </div>
      <Button type="button" variant="secondary" data-add-row="adapter"
        onClick={() => editShared((shared) => ({ ...shared, adapters: [...shared.adapters, { name: '', file: '', scale: '', removed: false, added: true }] }))}>Add adapter</Button>
      <p className="mt-2 text-sm text-text-muted">Remove from draft takes the adapter out on Save; its file stays on disk. Discard changes restores saved rows.</p>
    </td></tr>
  );
}

function EveryFlag({ view }: { view: LlmView }) {
  const [open, setOpen] = useState(false);
  const [find, setFind] = useState('');
  const taken = new Set([...view.every.ours, 'model', 'ctx-size', 'parallel', 'kv-unified', 'kv-unified-per-slot', 'no-kv-unified', ...view.global_flags, 'mmproj']);
  const listed = view.every.flags.filter((flag) => !PRESET_FLAGS.includes(flag.name));
  const words = find.trim().toLowerCase();
  const rows = listed.filter((flag) => !words || [flag.name, ...(flag.also ?? []), flag.takes, flag.says, flag.group].join(' ').toLowerCase().includes(words));
  return (
    <details className="mt-3 rounded-md border border-border p-3" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer font-semibold">Every flag this llama-server knows</summary>
      {listed.length ? (
        <div className="mt-2">
          <div className="mb-2 flex items-center gap-3">
            <Input type="search" placeholder="Find a flag: a name, a value, or a word of what it does" aria-label="Find a flag" autoCapitalize="none" spellCheck={false}
              value={find} onChange={(event) => setFind(event.target.value)} />
            <small className="whitespace-nowrap text-text-muted">{rows.length} of {listed.length}</small>
          </div>
          <div className="overflow-x-auto"><table id="every-flag" className="w-full text-sm">
            <thead><tr>{['Flag', 'Takes', 'What llama-server says it does', 'Group'].map((head) => <th key={head} scope="col" className="p-1 text-left">{head}</th>)}</tr></thead>
            <tbody>{rows.map((flag) => (
              <tr key={flag.name} className={cn('align-top', taken.has(flag.name) && 'text-text-muted')}>
                <td className="p-1"><code>{flag.name}</code>{flag.also?.length ? <small className={HINT}>{flag.also.join(', ')}</small> : null}</td>
                <td className="p-1">{view.every.ours.includes(flag.name) ? <small>set by the compute service</small> : taken.has(flag.name) ? <small>has its own box above</small>
                  : flag.takes ? <code>{flag.takes}</code> : <small>nothing: a switch</small>}</td>
                <td className="p-1">{flag.says}</td>
                <td className="p-1"><small>{(flag.group ?? '').replace(' params', '')}</small></td>
              </tr>
            ))}</tbody>
          </table></div>
        </div>
      ) : <p className="m-0 mt-2 text-text-muted">The list could not be had from compute. {view.every.why}</p>}
    </details>
  );
}

const COMMON_FLAGS = ['gpu-layers', 'split-mode', 'tensor-split', 'cache-type-k', 'cache-type-v', 'flash-attn', 'threads', 'embedding'];

/** The node matrix of a llama.cpp or Strata model: its groups, each a card that opens to its settings by node. */
export function Matrix({ view, draft, visible, onlyDiffer, editNode, editShared, open, setOpen, changed, summary, flags, rename, onRename, addFlag }: Ctx & {
  open: GroupKey | null; setOpen: (key: GroupKey | null) => void; changed: Record<GroupKey, boolean>; summary: Record<GroupKey, [string, string][]>;
  flags: string[]; rename: string; onRename: (value: string) => void; addFlag: () => void;
}) {
  const ctx: Ctx = { view, draft, visible, onlyDiffer, editNode, editShared };
  const strata = view.engine.id === 'strata';
  const classifier = view.model.capabilities?.classifier;
  const lead = view.columns.find((column) => column.selected) ?? view.columns[0];
  const trained = view.told?.facts.trained_context;
  const set = (machine: string, patch: Partial<NodeDraft>) => editNode(machine, (node) => ({ ...node, ...patch }));
  const group = (id: GroupKey, title: string, rows: ReactNode, shared = false) => (
    <Group ctx={ctx} id={id} title={title} shared={shared} open={open === id} onOpen={(now) => setOpen(now ? id : null)} changed={changed[id]} summary={summary[id]}
      note={onlyDiffer ? <p className="mt-2 text-sm text-text-muted group-has-[tr[data-differs=true]]/editor:hidden" data-model-no-differences>No differences in this group. Turn off “Only rows that differ” to see its settings.</p> : null}>
      {rows}
    </Group>
  );
  const name = (
    <SharedItem label="Name" htmlFor="to">
      <div className="flex gap-2">
        <Input id="to" name="to" form="rename" required autoCapitalize="none" spellCheck={false} value={rename} onChange={(event) => onRename(event.target.value)} />
        <Button type="submit" form="rename" variant="secondary">Rename</Button>
      </div>
    </SharedItem>
  );
  const order = (
    <SharedItem label="List position" htmlFor="order">
      <Input id="order" name="order" type="number" step="1" value={draft.shared.order} aria-describedby="order-help"
        onChange={(event) => editShared((shared) => ({ ...shared, order: event.target.value }))} />
      <p id="order-help" className="m-0 text-xs text-text-muted">Lower numbers appear first; matching positions sort by name.</p>
    </SharedItem>
  );
  const fileRow = (label: string, hint?: string) => (
    <Row ctx={ctx} label={<><label htmlFor={`${lead.idp}file`}>{label}</label>{hint && <small className={HINT}>{hint}</small>}</>} value={(node) => node.file}
      cell={(column, node) => <Input id={`${column.idp}file`} name={`${column.prefix}file`} className={cn(SMALL, 'font-mono')} required autoCapitalize="none" spellCheck={false}
        aria-label={`${label === 'File' ? 'file' : 'prepared GGUF weights'}${column.on}`} value={node.file} onChange={(event) => set(column.machine, { file: event.target.value })} />} />
  );

  if (strata) {
    return (
      <>
        <div className="grid gap-4 lg:grid-cols-2">
          {group('context', 'Context', <>
            <Row ctx={ctx} label={<><label htmlFor={`${lead.idp}ctx`}>Context tokens</label><small className={HINT}>512 qualified</small></>} value={(node) => node.ctx}
              cell={(column, node) => <Input id={`${column.idp}ctx`} name={`${column.prefix}ctx`} type="number" min={256} max={8192} required className={SMALL}
                aria-label={`context tokens${column.on}`} value={node.ctx} onChange={(event) => set(column.machine, { ctx: event.target.value })} />} />
            <Row ctx={ctx} label={<><label htmlFor={`${lead.idp}min-context`}>Minimum context</label><small className={HINT}>blank keeps the maximum fixed</small></>} value={(node) => node.min_context}
              cell={(column, node) => <Input id={`${column.idp}min-context`} name={`${column.prefix}min_context`} type="number" min={256} max={8192} className={SMALL}
                aria-label={`minimum context${column.on}`} value={node.min_context} onChange={(event) => set(column.machine, { min_context: event.target.value })} />} />
          </>)}
          {group('hardware', 'Hardware', <>
            <Row ctx={ctx} label={<label htmlFor={`${lead.idp}strata-gpu`}>GPU</label>} value={(node) => node.gpu_card}
              cell={(column, node) => (
                <select id={`${column.idp}strata-gpu`} name={`${column.prefix}gpu_card`} aria-label={`GPU${column.on}`} value={node.gpu_card}
                  onChange={(event) => set(column.machine, { gpu_card: event.target.value })} className="h-8 w-full rounded-md border border-border bg-surface px-2 text-sm">
                  <option value="">Any single enabled GPU</option>
                  {[...new Set([...column.cards, ...(Array.isArray(column.showing.gpus) ? column.showing.gpus : [])])].map((card) => <option key={card} value={card}>{card}</option>)}
                </select>
              )} />
            <Row ctx={ctx} label="Keep GPUs to itself" value={(node) => String(node.alone)}
              cell={(column, node) => <Toggle id={`${column.idp}alone`} name={`${column.prefix}alone`} checked={node.alone}
                label={<>Keep GPUs to itself<span className="sr-only">{column.on}</span></>} onChange={(alone) => set(column.machine, { alone })} />} />
          </>)}
          {group('model', 'Model', <>
            <SharedRow ctx={ctx}>{name}{order}<SharedItem label="Engine"><Badge tone="neutral">{view.engine.label}</Badge></SharedItem></SharedRow>
            {fileRow('Prepared GGUF weights')}
            <Row ctx={ctx} label={<label htmlFor={`${lead.idp}tokenizer`}>Prepared tokenizer directory</label>} value={(node) => node.tokenizer}
              cell={(column, node) => <Input id={`${column.idp}tokenizer`} name={`${column.prefix}tokenizer`} className={cn(SMALL, 'font-mono')} required
                aria-label={`prepared tokenizer directory${column.on}`} value={node.tokenizer} onChange={(event) => set(column.machine, { tokenizer: event.target.value })} />} />
          </>, true)}
        </div>
        <p className="mt-3 text-sm text-text-muted">Strata uses one GPU and its explicitly configured hybrid host RAM budget. Text chat and streaming only; tools, images, adapters, GPU splitting, reasoning and native benchmarks are unsupported. No llama.cpp flags are inherited.</p>
      </>
    );
  }

  const taken = new Set([...view.every.ours, 'model', 'ctx-size', 'parallel', 'kv-unified', 'kv-unified-per-slot', 'no-kv-unified', ...view.global_flags, 'mmproj']);
  const offered = view.every.flags.map((flag) => flag.name).filter((flag) => !taken.has(flag));
  const suggestions = view.columns.some((column) => column.suggestions.length);
  return (
    <>
      {classifier && (
        <Card title="Classifier">
          <p className="m-0 mb-1">Decision type: {classifier} · up to {view.model.capabilities?.limits?.choices ?? 255} choices per question.</p>
          <p className="m-0 text-sm text-text-muted">{['laya', 'clef'].includes(classifier) ? 'The whole prompt must fit in ubatch; LoadCoach sizes batch and ubatch to the context budget. ' : ''}Probabilities use the model’s stored temperatures and are not calibrated for your data.</p>
        </Card>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        {group('context', 'Context and requests', <>
          <Row ctx={ctx} label={<>Context{trained ? <small className={HINT}>trained for {trained.toLocaleString('en-US')}</small> : null}</>}
            value={(node) => `${node.min_context}\u0000${node.ctx}`}
            cell={(column, node) => (
              <div className="flex items-center gap-1 text-sm">
                <span className="text-text-muted">min</span>
                <Input id={`${column.idp}min-context`} name={`${column.prefix}min_context`} type="number" min={1} step={1} inputMode="numeric" className={SMALL}
                  aria-label={`minimum context${column.on}`} value={node.min_context} onChange={(event) => set(column.machine, { min_context: event.target.value })} />
                <span className="text-text-muted">max</span>
                <Input id={`${column.idp}ctx`} name={`${column.prefix}ctx`} type="number" min={1} step={1} inputMode="numeric" required className={SMALL}
                  aria-label={`maximum context${column.on}`} value={node.ctx} onChange={(event) => set(column.machine, { ctx: event.target.value })} />
              </div>
            )} />
          <Row ctx={ctx} label={<>Parallel requests<small className={HINT}>answer more than one at a time</small></>} value={(node) => String(node.parallel_enabled)}
            cell={(column, node) => (
              <>
                <input type="hidden" name={`${column.prefix}parallel_controls`} value="yes" />
                <Toggle id={`${column.idp}parallel-enabled`} name={`${column.prefix}parallel_enabled`} checked={node.parallel_enabled}
                  controls={`${column.idp}parallel-count ${column.idp}parallel-context ${column.idp}parallel-shared`}
                  label={<>Enable parallel requests{view.columns.length > 1 && <span className="sr-only">{column.on}</span>}</>}
                  onChange={(parallel_enabled) => set(column.machine, { parallel_enabled })} />
              </>
            )} />
          <Row ctx={ctx} label={<><label htmlFor={`${lead.idp}parallel-count`}>Requests at once</label><small className={HINT}>-1 lets the server choose</small></>}
            value={(node) => (node.parallel_enabled ? node.parallel_count : '')}
            cell={(column, node) => <Input id={`${column.idp}parallel-count`} name={`${column.prefix}parallel_count`} type="number" min={-1} step={1} required className={SMALL}
              aria-label={`requests at once${column.on}`} data-parallel-field disabled={!node.parallel_enabled} value={node.parallel_count}
              ref={(field: HTMLInputElement | null) => field?.setCustomValidity(node.parallel_enabled && Number(node.parallel_count) === 0 ? 'Choose a positive count, or -1 for server auto.' : '')}
              onChange={(event) => set(column.machine, { parallel_count: event.target.value })} />} />
          <Row ctx={ctx} label={<><label htmlFor={`${lead.idp}parallel-context`}>Context limit per request</label><small className={HINT}>0 adds no per-request cap; prompt, history, tools and output share the pool</small></>}
            value={(node) => (node.parallel_enabled ? node.parallel_context : '')}
            cell={(column, node) => (
              <>
                <Input id={`${column.idp}parallel-context`} name={`${column.prefix}parallel_context`} type="number" min={0} step={1} required className={SMALL}
                  aria-label={`context limit per request${column.on}`} data-parallel-field disabled={!node.parallel_enabled} value={node.parallel_context}
                  onChange={(event) => set(column.machine, { parallel_context: event.target.value })} />
                {Number(node.parallel_context) > Number(node.ctx) && Number(node.ctx) > 0 && <p className="m-0 text-xs text-warning">This limit exceeds the total context; the total pool remains the upper limit.</p>}
              </>
            )} />
          <Row ctx={ctx} label={<>Share the context pool<More summary="More">Sharing allocates context dynamically up to each request's limit. Without sharing, each request gets a fixed slot, even while it is idle.</More></>}
            value={(node) => (node.parallel_enabled ? String(node.parallel_shared) : '')}
            cell={(column, node) => <Toggle id={`${column.idp}parallel-shared`} name={`${column.prefix}parallel_shared`} checked={node.parallel_shared} disabled={!node.parallel_enabled}
              label={<>Shared<span className="sr-only">{column.on}</span></>} onChange={(parallel_shared) => set(column.machine, { parallel_shared })} />} />
          <Row ctx={ctx} label="What this gives you"
            cell={(_, node) => <p className="m-0 text-sm text-text-muted" data-context-summary aria-live="polite">{gives(node)}</p>} />
        </>)}
        {!classifier && group('generation', 'Generation defaults', <Generation ctx={ctx} />, true)}
        {group('hardware', 'Hardware', <>
          <Row ctx={ctx} label={<>Placement<small className={HINT}>GPUs, splitting and sharing</small></>}
            value={(node) => JSON.stringify([node.mode, node.mode === 'pin' ? node.pins : [], node.mode === 'auto' && node.allow_split, node.alone, node.keep])}
            cell={(column, node) => <Hardware column={column} node={node} edit={editNode} />} />
          <Row ctx={ctx} label={<><label htmlFor={`${lead.idp}host-ram-mib`}>Host RAM budget (MiB)</label><small className={HINT}>GPU models only: reserves and caps CPU experts and buffers. CPU-only models use measured RAM admission. Blank keeps existing admission.</small></>}
            value={(node) => node.host_ram_mib}
            cell={(column, node) => <Input id={`${column.idp}host-ram-mib`} name={`${column.prefix}host_ram_mib`} type="number" min={0} max={2147483648} step={1} className={SMALL}
              aria-label={`host RAM budget in MiB${column.on}`} value={node.host_ram_mib} onChange={(event) => set(column.machine, { host_ram_mib: event.target.value })} />} />
        </>)}
        {group('model', 'Model', <>
          <SharedRow ctx={ctx}>
            {name}
            <SharedItem label="Projector" htmlFor="projector">
              <PartChoice parts={view.parts} what="projector" name="projector" id="projector" label="projector" value={draft.shared.projector}
                onChange={(projector) => editShared((shared) => ({ ...shared, projector }))} />
              <Suppress name="suppress_flag" flag="mmproj" checked={draft.shared.projector_suppress} onChange={(projector_suppress) => editShared((shared) => ({ ...shared, projector_suppress }))} />
            </SharedItem>
            {order}
            {!classifier && (
              <>
                <SharedItem label="Embedding model" htmlFor="embedding" flag="--embedding">
                  <input type="hidden" name="embedding_controls" value={draft.shared.embedding_marker} />
                  <ModeChoice id="embedding" flag="embedding" label="Serve embeddings instead of chat" help="Offered as a Collections embedder and for /v1/embeddings."
                    checked={draft.shared.embedding} onChange={(embedding) => editShared((shared) => ({ ...shared, embedding }))} />
                </SharedItem>
                <SharedItem label="Reranker" htmlFor="reranking" flag="--reranking">
                  <input type="hidden" name="reranking_controls" value={draft.shared.reranking_marker} />
                  <ModeChoice id="reranking" flag="reranking" label="Serve reranking instead of chat" help="Query/document relevance through /v1/rerank. Mutually exclusive with embedding mode."
                    checked={draft.shared.reranking} onChange={(reranking) => editShared((shared) => ({ ...shared, reranking }))} />
                </SharedItem>
              </>
            )}
            <SharedItem label="Engine"><Badge tone="neutral">{view.engine.label}</Badge></SharedItem>
          </SharedRow>
          {fileRow('File', "each node's own copy")}
        </>, true)}
        {!classifier && group('adapters', 'Adapters', <Adapters ctx={ctx} />, true)}
        {group('advanced', 'Advanced loading flags', <>
          {flags.map((flag, index) => (
            <Row key={flag} ctx={ctx} label={<code>--{flag}</code>} value={(node) => JSON.stringify([node.flags[index].value, node.flags[index].suppress])}
              cell={(column, node) => <FlagCell column={column} row={node.flags[index]} fixed
                onChange={(row) => editNode(column.machine, (one) => ({ ...one, flags: one.flags.map((old, at) => (at === index ? { ...old, value: row.value, suppress: row.suppress } : old)) }))} />} />
          ))}
          {(draft.nodes[lead.machine]?.extra ?? []).map((_, index) => (
            <tr key={`extra-${index}`} className="matrix-add-flag align-top" data-model-added={index ? '' : undefined}>
              <th scope="row" className="border-t border-border p-2 text-left text-sm font-semibold">Add a flag{index ? null : <small className={HINT}>a blank value takes a flag away</small>}</th>
              {view.columns.map((column) => (
                <td key={column.machine} data-node={column.machine} hidden={!visible.has(column.machine)} className="border-t border-border p-2">
                  <FlagCell column={column} row={draft.nodes[column.machine].extra[index]} fixed={false}
                    onChange={(row) => editNode(column.machine, (one) => ({ ...one, extra: one.extra.map((old, at) => (at === index ? row : old)) }))} />
                </td>
              ))}
            </tr>
          ))}
          {suggestions && (
            <Row ctx={ctx} anchor label="Suggested" cell={(column, node) => column.suggestions.length ? column.suggestions.map((one) => {
              const value = `${one.flag}=${shown(one.value)}`;
              return (
                <div key={one.flag} className="text-sm">
                  <label htmlFor={`${column.idp}suggested-${one.flag}`} className="inline-flex items-center gap-1">
                    <input type="checkbox" className={BOX} name={`${column.prefix}suggested`} value={value} id={`${column.idp}suggested-${one.flag}`} checked={node.suggested.includes(value)}
                      onChange={(event) => editNode(column.machine, (other, otherColumn) => (otherColumn.suggestions.some((each) => each.flag === one.flag)
                        ? { ...other, suggested: event.target.checked ? [...new Set([...other.suggested, value])] : other.suggested.filter((each) => each !== value) } : other))} />
                    <code>{one.flag} = {shown(one.value)}</code>
                  </label>
                  <More summary="Why">{one.why}</More>
                </div>
              );
            }) : <span className="text-sm text-text-muted">None</span>} />
          )}
          <tr data-matrix-shared><td colSpan={view.columns.length + 1} className="border-t border-border p-2">
            <Button type="button" variant="secondary" data-add-row="flag" onClick={addFlag}>Add flag</Button>
            <datalist id="flags">{(offered.length ? offered : COMMON_FLAGS).map((flag) => <option key={flag} value={flag} />)}</datalist>
            <More summary="Inherited node defaults">
              {view.columns.map((column) => (
                <div key={column.machine} className="mb-2" data-model-defaults-list><strong>{column.machine}</strong>: {Object.keys(column.defaults).length
                  ? Object.entries(column.defaults).map(([flag, value], at, all) => <span key={flag}><code>{flag} = {shown(value)}</code>{at < all.length - 1 ? ', ' : ''}</span>) : 'No node defaults.'}</div>
              ))}
              <p className="m-0">Blank values inherit node or runtime defaults. Numbers, true, false and lists are accepted. Ignore inherited default omits that flag for this model.</p>
            </More>
            <EveryFlag view={view} />
          </td></tr>
        </>)}
      </div>
    </>
  );
}
