import { apiFetch } from '@jpkell/auth-client';
import { Alert, Badge, Button, Card, cn, Input, PageHeader, Skeleton } from '@jpkell/ui';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ButtonLink } from '../components/links';
import { NativeSelect } from '../components/NativeSelect';
import { keepInAddress, useAddress } from '../hooks/address';
import { stateWords } from './compute-nodes/api';
import { Editor } from './media-models/Editor';
import { profilesFor, type Values, type VideoProfile } from './media-models/profiles';
import { Setup } from './media-models/Setup';
import { fromModel, listed, settingsOf as setupSettings, type Copy, type FileNode, type Inventory, type SetupForm } from './media-models/setup';
import {
  baseline, catalogued, changed, countFor, draftKey, fromCatalogue, fromInventory, identity, monogram, qualified, settingsOf, summary, belongs,
  type Draft, type Library, type StudioModel, type Version, type Workflow,
} from './media-models/workflows';

/** `GET /api/v1/media-models?kind=…`: what the page starts from. */
interface Start {
  kind: 'image' | 'video'; manage: boolean; graph_manage: boolean; samplers: string[]; schedulers: string[];
  video_profiles: Record<string, VideoProfile>; downloads: boolean;
}

/**
 * Images and Video models (`/models/images`, `/models/images/workflows`, `/models/video`): the models
 * on each node, their versioned workflows, and the model setup dialog. An account without
 * `manage-models` sees the catalogue's models and its own and shared workflows only.
 */
export function MediaModels() {
  const kind = location.pathname.startsWith('/models/video') ? 'video' : 'image';
  const start = useQuery({ queryKey: ['media-models', kind], queryFn: () => apiFetch<Start>(`/api/v1/media-models?kind=${kind}`) });
  const title = kind === 'video' ? 'Video' : 'Images';
  if (start.isError) {
    return <div className="flex flex-col gap-4"><PageHeader title={title} /><Alert tone="danger" title="This page could not load">{(start.error as Error).message}</Alert></div>;
  }
  if (!start.data) return <div className="flex flex-col gap-4"><PageHeader title={title} /><Skeleton className="h-64" /></div>;
  return <Studio start={start.data} />;
}

const nodeWords = (state?: string) => (state ? stateWords(state) : 'status not reported');

function Studio({ start }: { start: Start }) {
  const video = start.kind === 'video';
  const media = video ? 'video' : 'image';
  const manage = start.manage;
  const profiles = useMemo(() => profilesFor(video, start.video_profiles), [video, start.video_profiles]);
  const client = useQueryClient();
  const address = new URLSearchParams(useAddress());
  const node = manage ? address.get('node') ?? '' : '';
  const base = video ? '/video-models' : '/mirrorwall-models';
  const workflowsPath = `/mirrorwall-api/workflows${video ? '?kind=video' : ''}`;

  // What the page reads: every node's copies (set-up accounts), model files, and the workflows.
  const inventoryQuery = useQuery({ queryKey: ['media-inventory', media, node], queryFn: () => apiFetch<Inventory>(base), enabled: manage, placeholderData: keepPreviousData });
  const kept = useRef<Inventory | undefined>(undefined);
  if (inventoryQuery.data) kept.current = inventoryQuery.data;
  const inventory = inventoryQuery.data ?? kept.current;
  const filesQuery = useQuery({ queryKey: ['model-files'], queryFn: () => apiFetch<{ nodes: FileNode[] }>('/model-files'), enabled: manage });
  const libraryQuery = useQuery({
    queryKey: ['media-workflows', media], queryFn: async () => {
      const value = await apiFetch<Library>(workflowsPath);
      return video ? { ...value, models: value.models.map((one) => ({ ...one, image_workflow: one.video_workflow })) } : value;
    },
  });
  const library: Library = libraryQuery.data ?? { models: [], presets: [], can_manage: false };
  const loading = manage && inventoryQuery.isPlaceholderData;
  const defaultNode = inventory?.default_node || 'compute';
  const files = useMemo(() => listed(filesQuery.data?.nodes ?? []), [filesQuery.data]);

  const copies = useMemo(() => (inventory?.models ?? []).map((one) => ({ ...one, node: one.node || 'compute' })), [inventory]);
  const models: StudioModel[] = useMemo(() => {
    if (!manage) return fromCatalogue(library.models);
    return fromInventory(copies.filter((one) => !node || one.node === node)).map((one) => {
      const actual = catalogued(library, one);
      return actual?.image_workflow ? { ...one, image_workflow: actual.image_workflow } : one;
    });
  }, [manage, copies, node, library]);
  // An account that sets models up lists them from the nodes, so it does not wait for the workflows (Mirrorwall may be down).
  const ready = manage ? inventory !== undefined || inventoryQuery.isError : libraryQuery.isSuccess || libraryQuery.isError;
  const wanted = address.get('model'), wantedNode = address.get('model_node');
  const selected = ready ? models.find((one) => one.id === wanted && (!wantedNode || !one.node || one.node === wantedNode)) ?? models[0] ?? null : null;
  const available = selected ? catalogued(library, selected) : undefined;

  // Workflows: which one each model shows (null: a new one), and the drafts by model identity and workflow.
  const [chosen, setChosen] = useState<Record<string, string | null>>({});
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState('');
  const [saveError, setSaveError] = useState('');
  const [search, setSearch] = useState('');
  const [workflowSearch, setWorkflowSearch] = useState('');
  const [visibility, setVisibility] = useState('all');
  const rows = selected ? library.presets.filter((row) => belongs(row, selected)) : [];
  const remembered = selected ? chosen[identity(selected)] : undefined;
  const workflowID = remembered === null ? null : rows.find((row) => row.id === (remembered ?? address.get('workflow')))?.id ?? rows[0]?.id ?? null;
  const row = rows.find((one) => one.id === workflowID);
  const key = selected ? draftKey(selected, workflowID) : '';
  const profile = selected?.image_workflow ?? {};
  const draft = drafts[key] ?? baseline(profiles, profile, row);
  const unsaved = selected ? changed(profiles, profile, drafts[key], row) : false;
  const draftStatus = unsaved ? 'Unsaved changes' : row ? 'Saved' : 'New workflow';
  const versions = useQuery({ queryKey: ['workflow-versions', row?.id], queryFn: () => apiFetch<{ versions: Version[] }>(`/mirrorwall-api/presets/${encodeURIComponent(row!.id)}`), enabled: Boolean(row) });

  // The address names the model shown, so a reload or a shared link opens it again.
  useEffect(() => {
    if (selected) keepInAddress({ model: selected.id, model_node: selected.node ?? null });
  }, [selected?.id, selected?.node]); // eslint-disable-line react-hooks/exhaustive-deps

  const busy = saving || loading;
  const pick = (one: StudioModel) => { if (saving) return; setSaveError(''); keepInAddress({ model: one.id, model_node: one.node ?? null, new: null }); };
  const choose = (workflow: string | null) => { if (selected) setChosen((now) => ({ ...now, [identity(selected)]: workflow })); };
  const editDraft = (next: Draft) => { setSaveError(''); setDrafts((now) => ({ ...now, [key]: next })); };
  const library$ = (change: (library: Library) => Library) => client.setQueryData<Library>(['media-workflows', media], (now) => (now ? change(now) : now));

  async function saveWorkflow() {
    if (saving || loading || !selected || !available) return;
    if (!draft.name.trim()) { setSaveError('Enter a workflow name.'); return; }
    setSaving(true);
    try {
      const ownCopy = row?.published && !library.can_manage;
      const saved = await apiFetch<Workflow>('/mirrorwall-api/presets', {
        method: 'POST',
        json: { name: draft.name, published: ownCopy ? false : draft.published, settings: settingsOf(profiles, profile, draft), model: available.id,
          id: ownCopy ? undefined : row?.id, version: ownCopy ? undefined : row?.version },
      });
      library$((now) => ({ ...now, presets: now.presets.some((one) => one.id === saved.id) ? now.presets.map((one) => (one.id === saved.id ? saved : one)) : [...now.presets, saved] }));
      void client.invalidateQueries({ queryKey: ['workflow-versions', saved.id] });
      setDrafts((now) => { const next = { ...now }; delete next[key]; return next; });
      setChosen((now) => ({ ...now, [identity(selected)]: saved.id }));
      setStatus(`Workflow saved. ${saved.name} · version ${saved.version}.`);
      setSaveError('');
    } catch (error) {
      setSaveError((error as Error).message);
    } finally {
      setSaving(false);
    }
  }
  async function deleteWorkflow() {
    if (!row || saving) return;
    setSaving(true);
    try {
      await apiFetch(`/mirrorwall-api/presets/${encodeURIComponent(row.id)}?version=${row.version}`, { method: 'DELETE' });
      library$((now) => ({ ...now, presets: now.presets.filter((one) => one.id !== row.id) }));
      client.removeQueries({ queryKey: ['workflow-versions', row.id] });
      setDrafts((now) => { const next = { ...now }; delete next[key]; return next; });
      choose(null);
      setStatus('Workflow and version history deleted. Saved jobs and outputs are unchanged.');
    } catch (error) {
      // A refusal (changed elsewhere, already deleted) stays said (QA-068).
      setSaveError((error as Error).message);
    } finally {
      setSaving(false);
    }
  }

  // Model setup: one form per copy (and one for a new model), kept while the page is open.
  const setupDrafts = useRef(new Map<string, SetupForm>());
  const [setupOpen, setSetupOpen] = useState(false);
  const [setupModel, setSetupModel] = useState<Copy | null>(null);
  const [setupMessage, setSetupMessage] = useState('');
  const [setupBusy, setSetupBusy] = useState(false);
  const setupNode = setupModel?.node || node || defaultNode;
  const setupKey = setupModel ? JSON.stringify([setupModel.node, setupModel.name]) : '';
  const [setupForm, setSetupForm] = useState<SetupForm>(() => fromModel(null, profiles, setupNode, []));
  const onForm = useCallback((change: (form: SetupForm) => SetupForm) => {
    setSetupMessage('');
    setSetupForm((now) => { const next = change(now); setupDrafts.current.set(setupKey, next); return next; });
  }, [setupKey]);
  const openSetup = (copy: Copy | null, file?: string) => {
    const at = copy?.node || node || defaultNode;
    const targets = (inventory?.nodes ?? []).filter((one) => one.accepting_work !== false && one.name === at).map((one) => one.name);
    let form = setupDrafts.current.get(copy ? JSON.stringify([copy.node, copy.name]) : '') ?? fromModel(copy, profiles, at, targets);
    if (file) form = { ...form, files: { ...form.files, diffusion: { path: file, machine: at } } };
    setSetupModel(copy);
    setSetupForm(form);
    setSetupMessage('');
    setSetupOpen(true);
  };
  const selectedCopy = selected && manage ? copies.find((one) => one.name === selected.id && one.node === selected.node) ?? null : null;

  // `?new` opens a new model's setup, `?file=PATH` one that starts from those weights.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || !manage || !inventory || !filesQuery.isFetched) return;
    opened.current = true;
    const file = address.get('file');
    if (address.has('new') || file) openSetup(null, file ?? undefined);
  });

  async function submitSetup() {
    const model = setupModel;
    const form = setupForm;
    setSetupBusy(true);
    try {
      const settings = setupSettings(form, model, video);
      if (!model && !form.targets.length) { setSetupMessage('Choose at least one destination node.'); return; }
      const name = form.name.trim();
      let renamed: { name: string; was: string } | null = null;
      // A changed name is given first, on every node that holds the model; the settings are then saved under it.
      if (model && name !== model.name) {
        renamed = await apiFetch<{ name: string; was: string }>(`${base}/rename?node=${encodeURIComponent(setupNode)}`, { method: 'POST', json: { name: model.name, to: name } });
        setupDrafts.current.delete(setupKey);
      }
      const answer = await apiFetch<{ name: string; jobs?: { id: string }[]; kind?: string; id?: string }>(`${base}?node=${encodeURIComponent(setupNode)}`, {
        method: 'POST',
        json: { name, settings, new: !model, source_machine: form.files.diffusion.machine || setupNode, ...(!model ? { machines: form.targets } : {}) },
      });
      if (Array.isArray(answer.jobs)) {
        const query = new URLSearchParams({ kind: 'image' });
        answer.jobs.forEach((job) => query.append('install', job.id));
        window.location.assign(`/models?${query}`);
        return;
      }
      if (answer.kind === 'model-install' && answer.id) { window.location.assign(`/models?kind=image&install=${encodeURIComponent(answer.id)}`); return; }
      setupDrafts.current.delete(renamed ? JSON.stringify([setupNode, renamed.name]) : setupKey);
      setupDrafts.current.delete(setupKey);
      // The save is done: the workflows refresh in the background, so an unavailable Mirrorwall does not turn it into an error.
      void client.invalidateQueries({ queryKey: ['media-workflows', media] });
      await client.refetchQueries({ queryKey: ['media-inventory', media] });
      setSetupOpen(false);
      keepInAddress({ model: answer.name, model_node: setupNode });
      setStatus(renamed ? `Renamed from ${renamed.was} and saved. Workflow settings are preserved.` : 'Model setup saved. Workflow settings are preserved.');
    } catch (error) {
      setSetupMessage((error as Error).message);
    } finally {
      setSetupBusy(false);
    }
  }

  async function qualify() {
    if (!available) return;
    setSaving(true);
    try {
      await apiFetch('/video-api/jobs', {
        method: 'POST',
        json: { model: available.id, prompt: 'A red boat gently moving across a calm lake, natural daylight.', seconds: Math.min(2.1, Number(profile.limits?.max_seconds) || 5),
          size: `${profile.defaults?.width || 832}x${profile.defaults?.height || 480}` },
      });
      setStatus('Qualification clip queued. Review its progress, playback and visual quality in Video generation.');
    } catch (error) {
      setSaveError((error as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const shownModels = models.filter((one) => `${one.id} ${one.node ?? ''} ${one.image_workflow.family ?? ''}`.toLowerCase().includes(search.toLowerCase()));
  const shownRows = rows.filter((one) => one.name.toLowerCase().includes(workflowSearch.toLowerCase()) && (visibility === 'all' || one.published === (visibility === 'shared')));
  const error = (inventoryQuery.error as Error | null)?.message || (libraryQuery.error as Error | null)?.message || '';
  const q = qualified(available?.image_workflow?.qualification);

  return (
    <div id="image-studio" data-media-kind={media} data-manage={manage ? 'true' : 'false'} className="flex flex-col gap-4">
      <PageHeader title={video ? 'Video' : 'Images'} actions={(
        <div className="flex flex-wrap gap-2">
          <ButtonLink href={video ? '/chat/video' : '/chat/images'}>{`Generate ${video ? 'video' : 'images'}`}</ButtonLink>
          {manage && <Button variant="secondary" id="mw-new" disabled={saving} onClick={() => openSetup(null)}>{`Add ${media} model`}</Button>}
          <Button id="studio-new-workflow" disabled={!available || busy} onClick={() => {
            choose(null);
            if (selected && !drafts[draftKey(selected, null)]) setDrafts((now) => ({ ...now, [draftKey(selected, null)]: baseline(profiles, profile) }));
            window.setTimeout(() => document.getElementById('workflow-name')?.focus());
          }}>New workflow</Button>
        </div>
      )} />
      <div role="alert" id="studio-error" hidden={!error} className="rounded-md border border-danger px-3 py-2 text-sm text-danger">{error}</div>
      <p id="studio-status" role="status" aria-live="polite" className="m-0 text-sm">{status}</p>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[17rem_minmax(0,1fr)]">
        <aside id="models-panel" aria-label={`${video ? 'Video' : 'Image'} model library`} className="min-w-0">
          <Card title="Models">
            <div className="flex flex-col gap-3">
              {manage && (
                <div>
                  <label htmlFor="mw-node" className="sr-only">Compute node</label>
                  <NativeSelect id="mw-node" name="node" value={node} disabled={saving} onChange={(event) => keepInAddress({ node: event.target.value || null })}
                    choices={[{ value: '', label: 'All' }, ...(inventory?.nodes ?? []).map((one) => ({ value: one.name, label: `${one.name} · ${nodeWords(one.state)}` }))]} />
                </div>
              )}
              <Input id="studio-model-search" type="search" aria-label="Search models" placeholder="Find a model…" value={search} onChange={(event) => setSearch(event.target.value)} />
              <div id="studio-model-list" className="flex flex-col gap-2">
                {ready && shownModels.map((one) => (
                  <button key={one.key} type="button" data-model={one.id} data-node={one.node} aria-pressed={one === selected} disabled={busy} onClick={() => pick(one)}
                    className={cn('model-option flex w-full items-center gap-3 rounded-md border px-3 py-2 text-left disabled:opacity-60', one === selected ? 'border-highlight bg-highlight-soft' : 'border-border hover:bg-surface-raised')}>
                    <span aria-hidden="true" className="model-monogram grid size-8 shrink-0 place-items-center rounded-md bg-surface-raised text-xs font-semibold">{monogram(one.image_workflow.family)}</span>
                    <span className="min-w-0 flex-1"><strong data-name className="block truncate">{one.id}</strong>
                      <small data-detail className="block truncate text-text-muted">{[profiles.spec(one.image_workflow.family).label, one.node].filter(Boolean).join(' · ')}</small></span>
                    <span data-count><Badge tone="neutral">{countFor(library, one)}</Badge></span>
                  </button>
                ))}
              </div>
              <p id="studio-models-empty" hidden={!ready || shownModels.length > 0} className="m-0 text-sm text-text-muted">
                {models.length ? 'No models match your search.' : `No ${media} models in this selection. Add a${video ? ' video' : 'n image'} model to begin.`}
              </p>
            </div>
          </Card>
        </aside>

        <div className="flex min-w-0 flex-col gap-4">
          <div id="selected-panel">
            <Card>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-text-muted">Model setup</div>
                  <strong id="studio-model-name" className="break-words text-lg">{selected ? selected.id : `Choose ${video ? 'a video' : 'an image'} model`}</strong>
                  {selected && <span id="studio-family" className="ml-2"><Badge tone="info">{profiles.spec(profile.family).label}</Badge></span>}
                  <p id="studio-model-detail" className="mb-0 mt-2 text-sm text-text-muted">{selected ? (selected.node ? `${selected.node} · ${selected.flags?.model?.split('/').pop() ?? ''}` : `${video ? 'Video' : 'Image'} model`) : ''}</p>
                  <p id="studio-qualification" role="status" hidden={!selected || !q.text} className={cn('mb-0 mt-2 text-sm', q.failed ? 'text-danger' : 'text-text-muted')}>{q.text}</p>
                  {selected && q.frames.length > 0 && (
                    <div id="studio-qualification-frames" className="mt-2 flex flex-wrap gap-2">
                      {q.frames.map((frame, index) => <img key={index} src={`data:image/jpeg;base64,${frame}`} alt="Frame from the automatic qualification run" width={120} className="rounded-md border border-border" />)}
                    </div>
                  )}
                </div>
                {manage && (
                  <div className="flex flex-wrap gap-2">
                    <Button variant="secondary" id="studio-edit-model" disabled={!selectedCopy || busy} onClick={() => selectedCopy && openSetup(selectedCopy)}>Edit model setup</Button>
                    {video && <Button variant="secondary" id="studio-qualify" disabled={!selected || !available || busy} onClick={() => void qualify()}>Run qualification clip</Button>}
                  </div>
                )}
              </div>
            </Card>
            <p id="studio-unavailable" hidden={!selected || Boolean(available) || !libraryQuery.isSuccess} className="mb-0 mt-2 text-sm text-text-muted">
              This model is unavailable in your current {media} catalogue. Saved drafts are kept; workflow saves need a reachable, permitted model.
            </p>
          </div>

          <div className="grid grid-cols-[minmax(0,1fr)] gap-4 xl:grid-cols-[18rem_minmax(0,1fr)]">
            <section id="workflows-panel" aria-label="Workflows for selected model" hidden={!selected} className="min-w-0">
              <Card title="Workflows">
                <div className="flex flex-col gap-2">
                  <Input id="studio-workflow-search" type="search" aria-label="Search workflows" placeholder="Find a workflow…" value={workflowSearch} onChange={(event) => setWorkflowSearch(event.target.value)} />
                  <NativeSelect id="studio-visibility" aria-label="Filter workflow visibility" value={visibility} onChange={(event) => setVisibility(event.target.value)}
                    choices={[{ value: 'all', label: 'All workflows' }, { value: 'personal', label: 'Personal' }, { value: 'shared', label: 'Shared' }]} />
                  <p id="studio-count" className="m-0 text-sm text-text-muted">{`${rows.length} workflow${rows.length === 1 ? '' : 's'} · ${selected ? '1 model setup' : '0 model setups'}`}</p>
                  <div id="studio-workflow-list" className="flex flex-col gap-2">
                    {shownRows.map((one) => (
                      <button key={one.id} type="button" data-workflow={one.id} aria-pressed={one.id === workflowID} disabled={busy} onClick={() => { setSaveError(''); choose(one.id); }}
                        className={cn('workflow-option flex w-full flex-col rounded-md border px-3 py-2 text-left disabled:opacity-60', one.id === workflowID ? 'border-highlight bg-highlight-soft' : 'border-border hover:bg-surface-raised')}>
                        <span className="flex flex-wrap items-center gap-2"><strong data-name>{one.name}</strong><small data-version className="text-text-muted">{`v${one.version}`}</small></span>
                        <span data-detail className="mt-1 block text-sm text-text-muted">{summary(profiles, profile, one)}</span>
                        <span data-sharing className="mt-2 block text-sm">{one.published ? '↗ Shared workflow' : '○ Personal workflow'}</span>
                      </button>
                    ))}
                  </div>
                  <p id="studio-workflow-empty" hidden={!selected || rows.length > 0} className="m-0 text-sm text-text-muted">No workflows yet. Create one from this model’s defaults.</p>
                  <p id="studio-no-match" hidden={!rows.length || shownRows.length > 0} className="m-0 text-sm text-text-muted">No workflows match your search.</p>
                </div>
              </Card>
            </section>
            <section id="editor-panel" aria-label="Workflow editor" hidden={!selected} className="min-w-0">
              <Editor key={key} profiles={profiles} model={selected} row={row} draft={draft} status={draftStatus} canManage={library.can_manage} available={Boolean(available)}
                busy={busy} samplers={start.samplers} schedulers={start.schedulers} graphs={start.graph_manage}
                versions={versions.data?.versions} versionsSaid={versions.isPending && row ? 'Loading versions…' : (versions.error as Error | null)?.message ?? ''}
                saveError={saveError} onDraft={editDraft} onSave={() => void saveWorkflow()} onDelete={() => void deleteWorkflow()}
                onDiscard={() => setDrafts((now) => { const next = { ...now }; delete next[key]; return next; })}
                onDuplicate={() => {
                  if (!selected) return;
                  const copy = { ...draft, settings: { ...draft.settings }, name: `${draft.name} copy`.slice(0, 100), published: false };
                  setDrafts((now) => ({ ...now, [draftKey(selected, null)]: copy }));
                  choose(null);
                  window.setTimeout(() => document.getElementById('workflow-name')?.focus());
                }}
                onRestore={(entry) => {
                  const start = baseline(profiles, profile, row);
                  editDraft({ ...start, settings: { ...start.settings, ...structuredClone(entry.settings) } });
                  setStatus('Earlier settings loaded as a draft. Saving creates a new version.');
                }}
                onHelp={(values: Values) => {
                  const fits = Object.fromEntries(Object.entries(values).filter(([name]) => name in draft.settings));
                  editDraft({ ...draft, settings: { ...draft.settings, ...fits } });
                  setStatus('Suggested settings applied to the draft. Review the model limits before saving.');
                }} />
            </section>
          </div>
        </div>
      </div>

      {manage && (
        <Setup open={setupOpen} video={video} profiles={profiles} model={setupModel} node={setupNode} inventory={inventory} files={files} form={setupForm}
          message={setupMessage} samplers={start.samplers} schedulers={start.schedulers} downloads={start.downloads} busy={setupBusy}
          onForm={onForm} onClose={() => setSetupOpen(false)} onSubmit={() => void submitSetup()} />
      )}
    </div>
  );
}
