import { Badge, Button, Card, cn, Input } from '@jpkell/ui';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Labelled } from '../../components/Labelled';
import { NumberField } from '../../components/ModelFields';
import { NativeSelect } from '../../components/NativeSelect';
import { TwoClickButton } from '../../components/TwoClickButton';
import { More } from '../settings/SettingField';
import type { Profiles } from './profiles';
import { enabled, type Draft, type StudioModel, type Version, type Workflow } from './workflows';

const NOTE = 'm-0 text-sm text-text-muted';

interface Field { key: string; label: string; min: number; max: number; step: string }
const field = (key: string, label: string, min: number, max: number, step = '1'): Field => ({ key, label, min, max, step });

/** One workflow's settings: output, sampling, references, negative prompt, LoRA scales, sharing and its versions. */
export function Editor({ profiles, model, row, draft, status, canManage, available, busy, samplers, schedulers, graphs, versions, versionsSaid,
  saveError, onDraft, onSave, onDelete, onDiscard, onDuplicate, onRestore, onHelp }: {
  profiles: Profiles; model: StudioModel | null; row?: Workflow; draft: Draft; status: string; canManage: boolean; available: boolean; busy: boolean;
  samplers: string[]; schedulers: string[]; graphs: boolean; versions?: Version[]; versionsSaid: string; saveError: string;
  onDraft: (draft: Draft) => void; onSave: () => void; onDelete: () => void; onDiscard: () => void; onDuplicate: () => void;
  onRestore: (version: Version) => void; onHelp: (values: Record<string, number | string>) => void;
}) {
  const video = profiles.video;
  const profile = model?.image_workflow ?? {};
  const rules = profiles.spec(profile.family);
  const limits = profile.limits ?? {};
  const [version, setVersion] = useState('');
  const chosen = versions?.find((one) => String(one.version) === version) ?? versions?.[0];
  const set = (key: string, value: unknown) => onDraft({ ...draft, settings: { ...draft.settings, [key]: value } });
  const value = (key: string) => (draft.settings[key] === undefined || draft.settings[key] === null ? '' : String(draft.settings[key]));
  const shown = (key: string) => enabled(profiles, profile, key);
  const most = (limit: string, fallback: number) => Number(limits[limit]) || fallback;
  const numbers = (fields: Field[]) => fields.filter((one) => shown(one.key)).map((one) => (
    <NumberField key={one.key} id={`workflow-${one.key}`} label={one.label} min={one.min} max={one.max} step={one.step} value={value(one.key)} disabled={busy || !model}
      onChange={(next) => set(one.key, next)} />
  ));
  const output: Field[] = [
    { ...field('width', 'Width (px)', 256, most('max_width', 4096)), step: String(rules.alignment) },
    { ...field('height', 'Height (px)', 256, most('max_height', 4096)), step: String(rules.alignment) },
    ...(video ? [field('seconds', 'Length (seconds)', 0.1, most('max_seconds', 10), 'any'), field('fps', 'Frames per second', 1, 60)]
      : [field('n', 'Image count', 1, most('max_images', 64)), field('upscale', 'Output enlargement (×)', 1, most('max_upscale', 1), '0.5')]),
  ];
  const choice = (key: 'sampler' | 'scheduler', names: string[]) => {
    const current = value(key);
    return (
      <Labelled id={`workflow-${key}`} label={key === 'sampler' ? 'Sampler' : 'Scheduler'}>
        <NativeSelect id={`workflow-${key}`} name={`workflow-${key}`} value={current} disabled={busy || !model} onChange={(event) => set(key, event.target.value)}
          choices={[...names, ...(current && !names.includes(current) ? [current] : [])].map((one) => ({ value: one, label: one }))} />
      </Labelled>
    );
  };
  const references = limits.max_references === 0 ? 'This profile generates from text only.'
    : `Up to ${limits.max_references ?? (rules.strength ? 1 : 2)} references. ` + (rules.strength ? 'Strength controls how much the starting image changes.' : 'References guide the composition.');
  const help = profiles.help(profile.family);
  const submit = (event: FormEvent) => { event.preventDefault(); onSave(); };
  const loras = Object.entries(profile.loras ?? {});
  const loraValues = (draft.settings.loras ?? {}) as Record<string, unknown>;

  return (
    <Card title={<span id="studio-editor-title">{row ? 'Edit workflow' : 'Create workflow'}</span>}>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <span id="studio-version"><Badge tone="info">{row ? `Version ${row.version}` : 'New workflow'}</Badge></span>
        <span id="studio-draft" role="status" className="text-sm text-text-muted">{status}</span>
        <Button type="button" variant="secondary" id="studio-duplicate" className="ml-auto" disabled={!model || !row || busy} onClick={onDuplicate}>Duplicate</Button>
      </div>
      <form id="studio-workflow-form" onSubmit={submit} className="m-0">
        <fieldset id="studio-workflow-fields" disabled={!model || busy} className="m-0 flex flex-col gap-4 border-0 p-0">
          <Labelled id="workflow-name" label="Workflow name">
            <Input id="workflow-name" name="workflow-name" required maxLength={100} value={draft.name} onChange={(event) => onDraft({ ...draft, name: event.target.value })} />
          </Labelled>
          <p id="studio-owner" className={NOTE}>{model ? `Uses ${model.id}` : ''}</p>
          <div id="studio-workflow-helper" hidden={!help} className="flex flex-col gap-2">
            {help?.lines.map((line) => <p key={line} className={NOTE}>{line}</p>)}
            {help && (help.link || help.suggestions.length > 0) && (
              <div className="flex flex-wrap items-center gap-2">
                {help.link && <a className="text-sm" href={help.link.href}>{help.link.label}</a>}
                {help.suggestions.map((one) => <Button key={one.label} type="button" variant="secondary" onClick={() => onHelp(one.values)}>{one.label}</Button>)}
              </div>
            )}
          </div>
          <Group title="Output">{numbers(output)}</Group>
          <Group title="Sampling">
            {numbers([field('steps', 'Steps', 1, most('max_steps', 200)), field('seed', 'Seed · −1 is random', -1, 2147483647)])}
            {choice('sampler', samplers)}
            {choice('scheduler', schedulers)}
            {numbers([field('guidance', 'Guidance', 0, 20, '0.1'), field('cfg_scale', 'CFG scale', 0, 30, '0.1')])}
          </Group>
          {!video && (
            <Group title="Reference images">
              <p id="studio-reference-note" className={cn(NOTE, 'md:col-span-2')}>{references}</p>
              {numbers([field('reference_megapixels', 'Reference size (MP)', 0.1, profile.reference_megapixels || 1, '0.01'), field('strength', 'Image-to-image strength', 0, 1, '0.05')])}
            </Group>
          )}
          {rules.negative && (
            <div id="studio-negative">
              <Labelled id="workflow-negative_prompt" label="Negative prompt">
                <textarea id="workflow-negative_prompt" rows={2} maxLength={24000} className="w-full rounded-sm border border-border-strong bg-surface-raised px-2 py-1.5 text-sm"
                  value={value('negative_prompt')} onChange={(event) => set('negative_prompt', event.target.value)} />
              </Labelled>
            </div>
          )}
          <Group title="LoRAs">
            <div id="studio-loras" className="contents">
              {loras.map(([name, definition]) => (
                <NumberField key={name} id={`workflow-lora-${name}`} label={`${name} · LoRA scale`} min={-4} max={4} step=".05"
                  value={String(loraValues[name] ?? definition.scale ?? 0)} onChange={(next) => set('loras', { ...loraValues, [name]: next })} />
              ))}
            </div>
            {!loras.length && <p id="studio-no-loras" className={cn(NOTE, 'md:col-span-2')}>No adapters configured. Add LoRAs in model setup.</p>}
          </Group>
          <div>
            <label className="inline-flex items-center gap-2 text-sm">
              <input id="workflow-shared" type="checkbox" checked={draft.published} disabled={Boolean(row) || !canManage} onChange={(event) => onDraft({ ...draft, published: event.target.checked })} />
              <span>Share this workflow with other users</span>
            </label>
            <p id="studio-sharing-note" className={cn(NOTE, 'mt-2')}>{row ? 'Duplicate this workflow to change its visibility.' : canManage ? 'Shared workflows can be used by other authorized users.' : 'Personal workflows are visible only to you.'}</p>
          </div>
          <More summary="Version history">
            <div className="flex flex-col gap-2 text-text">
              <label className="text-sm font-semibold" htmlFor="studio-history">Saved version</label>
              <select id="studio-history" className="h-control rounded-sm border border-border-strong bg-surface-raised px-2" value={chosen ? String(chosen.version) : ''} onChange={(event) => setVersion(event.target.value)}>
                {(versions ?? []).map((one) => <option key={one.version} value={one.version}>{`Version ${one.version} · ${one.name}`}</option>)}
              </select>
              <p id="studio-history-detail" className={NOTE}>
                {!row ? 'Save a workflow to start its history.' : versionsSaid || (chosen ? `${chosen.settings.width || 'Model default'} × ${chosen.settings.height || 'Model default'} · ${chosen.settings.steps || 'Default'} steps`
                  : 'Earlier revisions saved before version history was introduced are unavailable.')}
              </p>
              <div><Button type="button" variant="secondary" id="studio-restore" disabled={!chosen || busy} onClick={() => chosen && onRestore(chosen)}>Use settings as draft</Button></div>
            </div>
          </More>
        </fieldset>
        <div role="alert" id="studio-save-error" hidden={!saveError} className="mt-3 rounded-md border border-danger px-3 py-2 text-sm text-danger">{saveError}</div>
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-3">
          <Button type="submit" id="studio-save" disabled={!model || !available || busy}>{row?.published && !canManage ? 'Save personal copy' : row ? 'Save new version' : 'Save workflow'}</Button>
          {row && !(row.published && !canManage) && (
            <TwoClickButton id="studio-delete" label="Delete workflow" confirm="Delete this workflow and all its versions? Saved jobs and outputs stay available." disabled={busy} onConfirm={onDelete} />
          )}
          <Button type="button" variant="secondary" id="studio-discard" disabled={status !== 'Unsaved changes' || busy} onClick={onDiscard}>Discard changes</Button>
          {graphs && row && !video && <a id="studio-advanced" className="text-sm" href={`/models/image-workflows?preset=${encodeURIComponent(row.id)}`}>Open as advanced</a>}
          <small className="text-text-muted">Previous versions stay available.</small>
        </div>
      </form>
    </Card>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <h3 className="m-0 text-base font-semibold">{title}</h3>
      <div className="grid gap-3 md:grid-cols-2">{children}</div>
    </section>
  );
}
