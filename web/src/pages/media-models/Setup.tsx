import { apiFetch } from '@jpkell/auth-client';
import { Badge, Button, Card, cn, Input, TextArea } from '@jpkell/ui';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { DisclosureCard } from '../../components/DisclosureCard';
import { Labelled } from '../../components/Labelled';
import { NodeTargets, NumberField, Placement } from '../../components/ModelFields';
import { NativeSelect } from '../../components/NativeSelect';
import { More } from '../settings/SettingField';
import { FileSelect } from './FileSelect';
import { VIDEO_FAMILIES, VIDEO_RECIPES, type Profiles } from './profiles';
import {
  defaultFields, EMPTY, exclusiveWhy, ICONS, limitFields, loraFiles, loraRow, lorasFrom, lorasJson, missingCount, NEEDS, placed, settingsOf, slotLabels,
  choicesFor, withFamily, type Copy, type Found, type Inventory, type Listed, type SetupForm,
} from './setup';

const NOTE = 'text-sm text-text-muted';
const nodeName = (name: string) => (name === 'front' ? 'Control node' : name);

/**
 * The model setup dialog of the Images and Video pages: a native `<dialog id="model-dialog">`, so Escape
 * closes it and the page behind keeps its place. Its parts check is `POST …/check` after each change of
 * files, family or adapters.
 */
export function Setup({ open, video, profiles, model, node, inventory, files, form, message, samplers, schedulers, downloads, busy, onForm, onClose, onSubmit }: {
  open: boolean; video: boolean; profiles: Profiles; model: Copy | null; node: string; inventory?: Inventory; files: Listed[]; form: SetupForm;
  message: string; samplers: string[]; schedulers: string[]; downloads: boolean; busy: boolean;
  onForm: (change: (form: SetupForm) => SetupForm) => void; onClose: () => void; onSubmit: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const name = useRef<HTMLInputElement>(null);
  const [checked, setChecked] = useState<{ asked: string; found: Found } | null>(null);
  const [checkError, setCheckError] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const media = video ? 'video' : 'image';
  useLayoutEffect(() => {
    const box = dialog.current;
    if (!box) return;
    if (open && !box.open) { box.showModal(); name.current?.focus(); }
    if (!open && box.open) box.close();
  }, [open]);
  useEffect(() => { if (message === 'Choose at least one destination node.') document.getElementById('mw-install-targets')?.scrollIntoView?.({ block: 'center' }); }, [message]);

  // The parts check: the files, family and adapters as they stand.
  const asked = (() => {
    try { return JSON.stringify(settingsOf(form, model, video, false)); } catch (error) { return `!${(error as Error).message}`; }
  })();
  const source = form.files.diffusion.machine || node;
  const isNew = !model;
  useEffect(() => {
    if (!open) return undefined;
    let current = true;
    const timer = window.setTimeout(() => {
      if (asked.startsWith('!')) { setCheckError(asked.slice(1)); return; }
      apiFetch<Found>(`/${video ? 'video-models' : 'mirrorwall-models'}/check?node=${encodeURIComponent(node)}`,
        { method: 'POST', json: { settings: JSON.parse(asked), new: isNew, source_machine: source } })
        .then((answer) => { if (current) { setChecked({ asked, found: answer }); setCheckError(''); } })
        .catch((error: Error) => { if (current) setCheckError(error.message); });
    }, 300);
    return () => { current = false; window.clearTimeout(timer); };
  }, [open, asked, node, isNew, video, source]);
  // The last answer stays shown while the next is asked; another model's is cleared, and only an answer for this form acts.
  useEffect(() => { setChecked(null); setCheckError(''); }, [open, model?.name, node]);
  const found = checked?.found ?? null;
  const current = checked && checked.asked === asked ? checked.found : null;
  // A new model takes the family its weights say (QA-024 keeps a family this page does not offer).
  useEffect(() => {
    if (current?.detected_family && !current.family_matches && isNew && current.detected_family in profiles.labels && current.detected_family !== form.family) {
      onForm((now) => withFamily(now, current.detected_family!, profiles, true));
    }
  }, [current, isNew, profiles, form.family, onForm]);

  const change = (part: Partial<SetupForm>) => onForm((now) => ({ ...now, ...part }));
  const place = (part: Partial<SetupForm>) => onForm((now) => placed(now, part));
  const why = exclusiveWhy(form, video);
  const cards = inventory?.node_cards?.[node] ?? inventory?.cards ?? [];
  const runtime = (inventory?.node_engines?.[node] ?? inventory?.engines)?.engines?.find((one) => one.id === 'sdcpp');
  const loraChoices = loraFiles(files);
  const slots = new Map((found?.slots ?? []).map((one) => [one.slot, one]));
  const help = profiles.help(form.family);

  const submit = (event: FormEvent) => { event.preventDefault(); onSubmit(); };
  const familyWarning = (() => {
    if (!found?.detected_family || found.family_matches) return null;
    if (!(found.detected_family in profiles.labels)) {
      return <Warning>{`These weights are ${found.variant_label || found.detected_family}, which is not ${video ? 'a video' : 'an image'} model. Choose ${media} diffusion weights${video ? ', or add these under Models → Images.' : '.'}`}</Warning>;
    }
    if (!model) return null;
    const detected = found.detected_family;
    return (
      <Warning action={<Button type="button" variant="secondary" onClick={() => onForm((now) => withFamily(now, detected, profiles, false))}>Use {profiles.labels[detected]}</Button>}>
        {`These weights are ${profiles.labels[detected]}, but the family above says ${profiles.labels[form.family] ?? form.family}.`}
      </Warning>
    );
  })();

  return (
    <dialog id="model-dialog" ref={dialog} aria-labelledby="mw-heading" onClose={onClose}
      className="m-auto max-h-[92vh] w-[min(64rem,96vw)] overflow-y-auto rounded-lg border border-border bg-surface p-0 text-text backdrop:bg-black/50">
      <div role="alert" id="mw-message" hidden={!message} className="sticky top-0 z-10 border-b border-danger bg-surface px-4 py-3 text-sm text-danger shadow">{message}</div>
      <div className="flex justify-end p-3">
        <Button type="button" variant="secondary" id="studio-close-model" onClick={() => dialog.current?.close()}>Close model setup</Button>
      </div>
      {runtime?.available === false || (inventory && !runtime) ? (
        <p id="mw-runtime" className={cn(NOTE, 'mx-4')}>{runtime?.why || 'Optional runtime: install with scripts/install-sdcpp.sh on this compute node. Manual directions are in Docs → Deployment and operations → Installation.'}</p>
      ) : null}
      <form id="mw-model-form" data-media-kind={media} onSubmit={submit} className="m-0 p-3">
        <Card title={<span id="mw-heading">{model ? model.name : `Add ${media} model`}</span>}
          actions={model ? undefined : <NodeTargets id="mw-install-targets" nodes={inventory?.nodes ?? []} chosen={form.targets} label={nodeName}
            onChange={(chosen) => change({ targets: chosen })} />}>
          <div className="flex flex-col gap-5">
            {!model && <p id="mw-target-note" className={cn(NOTE, 'm-0')}>Select the nodes that should receive this model. Its complete bundle is copied and verified before the model is created on each node. Hardware settings must be valid on every selected node.</p>}

            <Section title="Model and files" scope="All nodes">
              <div className="grid gap-3 md:grid-cols-2">
                <Labelled id="mw-name" label="Model name">
                  <Input id="mw-name" ref={name} name="name" value={form.name} required maxLength={128} autoCapitalize="none" spellCheck={false}
                    aria-describedby={model ? 'mw-name-note' : undefined} onChange={(event) => change({ name: event.target.value })} />
                  <p id="mw-name-note" hidden={!model} className={cn(NOTE, 'm-0')}>A new name applies at once on every node where the model has this name. Callers must then ask for it by the new name; groups, roles, workflows and presets that use it follow.</p>
                </Labelled>
                <Labelled id="mw-family" label="Family">
                  <NativeSelect id="mw-family" name="family" value={form.family} onChange={(event) => { const family = event.target.value; onForm((now) => withFamily(now, family, profiles, !model)); }}
                    choices={(video ? VIDEO_FAMILIES : Object.keys(profiles.labels)).map((one) => ({ value: one, label: video ? one : profiles.labels[one] }))} />
                </Labelled>
              </div>
              {help && !video && (
                <div id="mw-family-help" className="flex flex-col gap-2">
                  {help.lines.map((line) => <p key={line} className={cn(NOTE, 'm-0')}>{line}</p>)}
                  <div className="flex flex-wrap items-center gap-2">
                    {help.link && <a className="text-sm" href={help.link.href}>{help.link.label}</a>}
                    {help.suggestions.map((one) => (
                      <Button key={one.label} type="button" variant="secondary" onClick={() => onForm((now) => ({ ...now, defaults: { ...now.defaults, ...Object.fromEntries(Object.entries(one.values).filter(([key]) => key in now.defaults).map(([key, value]) => [key, String(value)])) } }))}>{one.label}</Button>
                    ))}
                  </div>
                </div>
              )}
              {slotLabels(video).map(([slot, label]) => {
                const said = slots.get(slot);
                const value = form.files[slot] ?? EMPTY;
                const bad = said && (said.status === 'wrong' || said.status === 'missing' || (said.status === 'unused' && Boolean(said.found)));
                return (
                  <div key={slot} id={`mw-row-${slot}`} hidden={said?.need === 'unused' && !value.path.trim()} className="flex flex-col gap-1">
                    <label htmlFor={`mw-${slot}`} className="text-sm font-semibold">{label} {said && <span id={`mw-need-${slot}`}><Badge tone={said.need === 'required' ? 'info' : 'neutral'}>{NEEDS[said.need]}</Badge></span>}</label>
                    <FileSelect id={`mw-${slot}`} label={label} placeholder={slot === 'diffusion' ? 'Choose diffusion weights' : 'No file'} node={node} locked={Boolean(model)}
                      choices={choicesFor(slot, files)} value={value} required={slot === 'diffusion'} invalid={Boolean(bad)} valid={said?.status === 'ok'}
                      describedBy={`mw-says-${slot}`} onChange={(file) => onForm((now) => ({ ...now, files: { ...now.files, [slot]: file } }))} />
                    <div id={`mw-says-${slot}`} className="text-sm">
                      {said && <span className={said.status === 'ok' ? 'text-success' : said.status === 'missing' || said.status === 'wrong' ? 'text-danger' : 'text-text-muted'}>{`${ICONS[said.status]} ${said.message}`}</span>}
                      {said?.why && said.status !== 'ok' && <span className="text-text-muted">{` ${said.why}`}</span>}
                      {said && (said.choices?.length || said.candidates?.length || said.get) ? (
                        <div className="mt-1 flex flex-wrap gap-1">
                          {(said.choices ?? (said.candidates ?? []).map((path) => ({ path, machine: undefined as string | undefined }))).map((one) => (
                            <Button key={`${one.machine}\n${one.path}`} type="button" variant="secondary" title={(one.machine ? `${one.machine} · ` : '') + one.path}
                              onClick={() => onForm((now) => ({ ...now, files: { ...now.files, [slot]: { path: one.path, machine: one.machine || node } } }))}>
                              {`Use ${one.path.split('/').pop()}${one.machine ? ` on ${nodeName(one.machine)}` : ''}`}
                            </Button>
                          ))}
                          {said.get && <a className="text-sm" href={`/hub?repository=${encodeURIComponent(said.get.repository)}`}>{`Get ${said.get.file.split('/').pop()} from ${said.get.repository}`}</a>}
                        </div>
                      ) : null}
                    </div>
                  </div>
                );
              })}
              <div id="mw-check" aria-live="polite" className="rounded-md border border-border p-3 text-sm">
                {checkError ? <p className={cn(NOTE, 'm-0')}>The files could not be checked: {checkError}</p> : found && (
                  <div className="flex flex-col gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <strong className={found.ready ? 'text-success' : 'text-danger'}>
                        {found.ready ? '✓ Everything this model needs is here' : !form.files.diffusion.path.trim() ? 'Choose the diffusion weights to see what this model needs'
                          : `✗ ${missingCount(found)} part${missingCount(found) === 1 ? '' : 's'} to fix before it can run`}
                      </strong>
                      {found.variant_label && <Badge tone="neutral">Detected: {found.variant_label}</Badge>}
                    </div>
                    {familyWarning}
                    {(!form.files.diffusion.path.trim() || found.slots[0]?.status === 'wrong') && found.get_diffusion.length > 0 && (
                      <p className="m-0">Supported diffusion weights: {found.get_diffusion.map((one, index) => (
                        <span key={one.repository + one.file}>{index ? ' · ' : ''}<a href={`/hub?repository=${encodeURIComponent(one.repository)}`} title={`${one.repository} · ${one.file}`}>{one.label}</a></span>
                      ))}</p>
                    )}
                    {found.loras.map((one) => <div key={one.name} className={one.status === 'ok' ? 'text-success' : 'text-danger'}>{`${one.status === 'ok' ? '✓' : '✗'} LoRA ${one.name}: ${one.message}`}</div>)}
                    {!found.ready && form.files.diffusion.path.trim() && <p className={cn(NOTE, 'm-0')}>{model ? 'Choose compatible files on this node, or copy them here from Files.' : 'Choose compatible files from the library. Saving copies and verifies the bundle on every selected node.'}</p>}
                  </div>
                )}
              </div>
            </Section>

            <Section title="Hardware" scope={model ? 'This node' : 'Selected nodes'}>
              <Placement prefix="mw" mode={form.mode} cards={cards} pins={form.pins} alone={form.alone} aloneLocked={Boolean(why)} aloneWhy={why || undefined}
                onMode={(mode) => place({ mode })} onPins={(pins) => place({ pins })} onAlone={(alone) => change({ alone })} />
              <div className="grid gap-3 md:grid-cols-2">
                <div data-image-split hidden={form.mode === 'cpu'}>
                  <Labelled id="mw-split" label="Split strategy">
                    <NativeSelect id="mw-split" name="split_mode" value={form.split} onChange={(event) => place({ split: event.target.value })}
                      choices={[{ value: 'single', label: 'One GPU' }, { value: 'components', label: 'Separate components' }, { value: 'layer', label: 'Diffusion layers' }, { value: 'row', label: 'Diffusion rows' }]} />
                  </Labelled>
                  <p className={cn(NOTE, 'm-0 mt-1')}>Multiple GPUs require a matching split strategy.</p>
                </div>
                <NumberField id="mw-ram" label="Host RAM cap" unit="MiB" min={2048} max={131072} value={form.ram} onChange={(ram) => change({ ram })} />
                <NumberField id="mw-threads" label="CPU threads" min={1} max={32} value={form.threads} onChange={(threads) => change({ threads })} />
              </div>
              <label className="inline-flex items-center gap-2 text-sm">
                <input id="mw-staged" type="checkbox" checked={form.staged} onChange={(event) => change({ staged: event.target.checked })} />
                <span>Stage components to reduce VRAM use</span>
              </label>
              <p id="mw-cards" className={cn(NOTE, 'm-0')}>Enabled: {cards.join(', ') || 'none'}</p>
            </Section>

            <Section title={`${video ? 'Video' : 'Image'} defaults`} scope="All nodes">
              <div className="grid gap-3 md:grid-cols-2">
                {defaultFields(video).map((one) => (
                  <NumberField key={one.key} id={`mw-default-${one.key}`} label={one.label} unit={one.unit || undefined} min={one.min} max={one.max} step={one.step} required={false}
                    value={form.defaults[one.key] ?? ''} onChange={(value) => onForm((now) => ({ ...now, defaults: { ...now.defaults, [one.key]: value } }))} />
                ))}
                {(['sampler', 'scheduler'] as const).map((key) => {
                  const names = key === 'sampler' ? samplers : schedulers;
                  const value = form.defaults[key] ?? '';
                  return (
                    <Labelled key={key} id={`mw-default-${key}`} label={key === 'sampler' ? 'Sampler' : 'Scheduler'}>
                      <NativeSelect id={`mw-default-${key}`} value={value} onChange={(event) => { const next = event.target.value; onForm((now) => ({ ...now, defaults: { ...now.defaults, [key]: next } })); }}
                        choices={[{ value: '', label: 'Runtime default' }, ...[...names, ...(value && !names.includes(value) ? [value] : [])].map((one) => ({ value: one, label: one }))]} />
                    </Labelled>
                  );
                })}
                {!video && <NumberField id="mw-ref-mp" label="Reference size" unit="MP" min={0.1} max={4} step=".1" value={form.refMp} onChange={(refMp) => change({ refMp })} />}
              </div>
            </Section>

            <Section title="Workflow limits" scope="All nodes">
              <div className="grid gap-3 md:grid-cols-2">
                {limitFields(video).map((one) => (
                  <NumberField key={one.key} id={`mw-limit-${one.key}`} label={one.label} unit={one.unit || undefined} min={one.min} max={one.max} step={one.step} required={false}
                    value={form.limits[one.key] ?? ''} onChange={(value) => onForm((now) => ({ ...now, limits: { ...now.limits, [one.key]: value } }))} />
                ))}
              </div>
            </Section>

            <Section title="LoRAs" scope="All nodes">
              <div className="overflow-x-auto">
                <table className="w-full text-sm" aria-label={`${video ? 'Video' : 'Image'} adapters`}>
                  <thead><tr className="text-left"><th>Name</th><th>File</th><th>Strength</th>{video && <th>Pass</th>}<th /></tr></thead>
                  <tbody id="mw-lora-rows">
                    {form.loras.length ? form.loras.map((row) => (
                      <tr key={row.key} className="align-top">
                        <td className="pr-2"><Input data-lora-field="name" aria-label="LoRA Name" value={row.name}
                          onChange={(event) => onForm((now) => ({ ...now, lorasText: null, loras: now.loras.map((one) => (one.key === row.key ? { ...one, name: event.target.value } : one)) }))} /></td>
                        <td className="pr-2">
                          <select data-lora-field="file" aria-label="LoRA File" className="w-full rounded-md border border-border bg-surface px-2 py-1.5 text-sm"
                            value={row.file.path ? `${row.file.machine || node}\n${row.file.path}` : ''}
                            onChange={(event) => {
                              const [machine, path] = event.target.value ? event.target.value.split('\n') : ['', ''];
                              onForm((now) => ({ ...now, lorasText: null, loras: now.loras.map((one) => (one.key === row.key
                                ? { ...one, file: { path, machine }, name: one.name.trim() || !path ? one.name : path.split('/').pop()!.replace(/\.[^.]+$/, '') } : one)) }));
                            }}>
                            <option value="">Choose a LoRA file</option>
                            {[...loraChoices, ...(row.file.path && !loraChoices.some((one) => one.path === row.file.path && one.machine === (row.file.machine || node)) ? [{ path: row.file.path, machine: row.file.machine || node }] : [])].map((one) => (
                              <option key={`${one.machine}\n${one.path}`} value={`${one.machine}\n${one.path}`} title={one.path} data-machine={one.machine}
                                disabled={Boolean(model) && one.machine !== node && one.path !== row.file.path}>{`${one.machine} · ${one.path.split('/').filter(Boolean).at(-2) || '/'} · ${one.path.split('/').pop()}`}</option>
                            ))}
                          </select>
                        </td>
                        <td className="pr-2"><Input type="number" data-lora-field="scale" aria-label="LoRA Strength" step="any" min={-4} max={4} value={row.scale}
                          onChange={(event) => onForm((now) => ({ ...now, lorasText: null, loras: now.loras.map((one) => (one.key === row.key ? { ...one, scale: event.target.value } : one)) }))} /></td>
                        {video && <td className="pr-2"><label className="inline-flex items-center gap-2"><input type="checkbox" data-lora-field="is_high_noise" checked={row.high}
                          onChange={(event) => onForm((now) => ({ ...now, lorasText: null, loras: now.loras.map((one) => (one.key === row.key ? { ...one, high: event.target.checked } : one)) }))} /><span>High noise</span></label></td>}
                        <td><Button type="button" variant="secondary" data-remove-lora onClick={() => onForm((now) => ({ ...now, lorasText: null, loras: now.loras.filter((one) => one.key !== row.key) }))}>Remove</Button></td>
                      </tr>
                    )) : <tr data-empty-row><td colSpan={video ? 5 : 4} className={NOTE}>No adapters. Select Add LoRA to configure one.</td></tr>}
                  </tbody>
                </table>
              </div>
              <div><Button type="button" variant="secondary" id="mw-add-lora" onClick={() => onForm((now) => ({ ...now, lorasText: null, loras: [...now.loras, loraRow()] }))}>Add LoRA</Button></div>
            </Section>

            <DisclosureCard title="Advanced (JSON)" open={advanced} onToggle={setAdvanced}>
              <div className="grid gap-3 md:grid-cols-2">
                <Labelled id="mw-vram" label={<>Native VRAM budgets <small className="font-normal">GiB per GPU</small></>}>
                  <Input id="mw-vram" placeholder="14.5,14.5" value={form.vram} onChange={(event) => change({ vram: event.target.value })} />
                </Labelled>
                {video && (
                  <Labelled id="mw-recipe" label="Upstream runtime recipe" className="md:col-span-2">
                    <NativeSelect id="mw-recipe" value={form.recipe} onChange={(event) => change({ recipe: event.target.value })}
                      choices={[{ value: '', label: 'Automatic from components' }, ...VIDEO_RECIPES.map((one) => ({ value: one, label: one }))]} />
                    <p className={cn(NOTE, 'm-0')}>Native recipe declarations determine available inputs after qualification.</p>
                  </Labelled>
                )}
                <Json id="mw-defaults" label={`Additional ${media} defaults`} value={form.defaultsRest} onChange={(defaultsRest) => change({ defaultsRest })} />
                <Json id="mw-limits" label="Additional workflow limits" value={form.limitsRest} onChange={(limitsRest) => change({ limitsRest })} />
                <div className="md:col-span-2">
                  <Json id="mw-loras" label="LoRAs (JSON)" value={form.lorasText ?? lorasJson(form, video)} onChange={(lorasText) => change({ lorasText })}
                    onBlur={() => onForm((now) => {
                      if (now.lorasText === null) return now;
                      try { return { ...now, loras: lorasFrom(now.lorasText, node), lorasText: null }; } catch { return now; }
                    })} />
                  <p className={cn(NOTE, 'm-0 mt-1')}>Changing JSON refreshes the adapter rows.</p>
                </div>
              </div>
            </DisclosureCard>

            <div className="sticky bottom-0 flex flex-wrap items-center gap-3 border-t border-border bg-surface pt-3">
              <Button type="submit" disabled={busy}>{model ? 'Save model' : 'Add model'}</Button>
              {model && <a id="mw-remove" className="ml-auto text-sm text-danger" href={`/models/${encodeURIComponent(model.name)}?node=${encodeURIComponent(node)}`}>Remove…</a>}
            </div>

            <More summary="About model setup">
              <p className={cn(NOTE, 'm-0 mb-3')}>Start with the diffusion weights. The checklist uses file headers from the model library to suggest matching text encoders, VAE and other parts. {downloads ? <>New files come down on <a href="/hub">Hugging Face</a> or <a href="/civitai">Civitai</a> and appear in the file lists below. </> : null}Saving a new model checks every selected destination, promotes storage files and copies its complete bundle to those nodes. Each model is created after its files pass verification. <a href={video ? '/docs/model-guides/video-models' : '/docs/mirrorwall#models'}>Which parts each model needs</a></p>
              <p className={cn(NOTE, 'm-0')}>{video ? 'Video models always reserve their assigned cards exclusively. Run a qualification clip to record runtime modes and observed memory peaks. Missing components or unmeasured capabilities keep generation unavailable.'
                : "Unqualified models reserve their assigned cards. Shared residency requires reproducible placement and full workflow memory measurements, plus 256 MiB sampling headroom and the node's configured card margin. Shared workflows may change sampler and scheduler; a CFG other than 1 (when measured at CFG 1), advanced sampling and a ControlNet need an exclusive entry. Existing work finishes before settings take effect."}</p>
            </More>
            <p id="mw-measurement" className={cn(NOTE, 'm-0')}>
              {model?.measured ? `Reserved per GPU: ${model.measured.mib.join(', ')} MiB · ${model.measured.at}` : 'No qualified full-workflow memory envelope yet.'}
              {model?.image_profile ? ` Observed GPU peaks: ${model.image_profile.gpu_peak_mib.join(', ')} MiB; host RSS peak: ${model.image_profile.rss_peak_mib} MiB.` : ''}
            </p>
          </div>
        </Card>
      </form>
    </dialog>
  );
}

function Section({ title, scope, children }: { title: string; scope: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-3">
      <h3 className="m-0 flex items-center gap-2 text-base font-semibold">{title} <span className="scope-badge"><Badge tone="neutral">{scope}</Badge></span></h3>
      {children}
    </section>
  );
}

function Json({ id, label, value, onChange, onBlur }: { id: string; label: string; value: string; onChange: (value: string) => void; onBlur?: () => void }) {
  return (
    <Labelled id={id} label={label}>
      <TextArea id={id} rows={3} className="font-mono text-sm" value={value}
        onChange={(event) => onChange(event.target.value)} onBlur={onBlur} />
    </Labelled>
  );
}

function Warning({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-warning bg-warning-soft px-3 py-2 text-sm"><span data-message>{children}</span>{action}</div>;
}
