import { apiFetch } from '@jpkell/auth-client';
import { Alert, Button, Card, PageHeader, TextArea, cn } from '@jpkell/ui';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ButtonLink } from '../components/links';
import { Labelled } from '../components/Labelled';
import { NativeSelect } from '../components/NativeSelect';
import { TwoClickButton } from '../components/TwoClickButton';
import {
  MODES, blobBase64, chosenModes, effectiveFrames, features, readyToRun, requestBody, startingDraft, statusLine,
  type Draft, type State, type VideoJob, type VideoModel,
} from './video/api';

const API = '/video-api';
const call = <T,>(action: string, json?: unknown, method = json === undefined ? 'GET' : 'POST') =>
  apiFetch<T>(`${API}/${action}`, json === undefined ? { method, cache: 'no-store' } : { method, json, cache: 'no-store' });
const content = (id: string, thumbnail = false) => `${API}/jobs/${encodeURIComponent(id)}/content${thumbnail ? '?variant=thumbnail' : ''}`;
const INPUTS = [
  { key: 'start', label: 'Start image', multiple: false, accept: 'image/png,image/jpeg,image/webp', target: 'init_image' },
  { key: 'end', label: 'End image', multiple: false, accept: 'image/png,image/jpeg,image/webp', target: 'end_image' },
  { key: 'references', label: 'Reference images', multiple: true, accept: 'image/png,image/jpeg,image/webp', target: 'reference_images' },
  { key: 'control', label: 'Control video', multiple: false, accept: 'video/*', target: 'control_video' },
] as const;
type InputKey = typeof INPUTS[number]['key'];

/** Capture one frame of a video as a PNG, at most 1280 px on its longer side. */
async function captureFrame(video: HTMLVideoElement, time: number): Promise<Blob> {
  if (video.readyState < 2 || Math.abs(video.currentTime - time) > 0.0001) {
    await new Promise((resolve, reject) => {
      video.addEventListener('seeked', resolve, { once: true });
      video.addEventListener('error', reject, { once: true });
      video.currentTime = time;
    });
  }
  const scale = Math.min(1, 1280 / video.videoWidth, 1280 / video.videoHeight);
  const canvas = Object.assign(document.createElement('canvas'), { width: Math.round(video.videoWidth * scale), height: Math.round(video.videoHeight * scale) });
  canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('No frame.'))), 'image/png'));
}

/**
 * Video generation: the Canvas studio. Settings and the prompt are kept per model while the page is
 * open; the server owns the jobs and the private library, polled every three seconds.
 */
export function VideoStudio() {
  const [state, setState] = useState<State | null>(null);
  const [history, setHistory] = useState<Map<string, VideoJob>>(new Map());
  const [more, setMore] = useState(false);
  const [model, setModel] = useState('');
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [files, setFiles] = useState<Record<string, File[]>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [temporary, setTemporary] = useState(false);
  const [selection, setSelection] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [running, setRunning] = useState<string | null>(null);
  const [filter, setFilter] = useState({ model: '', mode: '', date: '', sort: 'newest' });
  const [loop, setLoop] = useState(true);
  const [muted, setMuted] = useState(true);
  const [actual, setActual] = useState(false);
  const [viewerNote, setViewerNote] = useState('');
  const [posters, setPosters] = useState<Record<string, number>>({});
  const [loadingMore, setLoadingMore] = useState(false);
  const player = useRef<HTMLVideoElement>(null);
  const polling = useRef(false);
  const pickers = useRef<Record<string, HTMLInputElement | null>>({});

  const models = state?.models ?? [];
  const current: VideoModel | undefined = models.find((one) => one.id === model);
  const draft: Draft | null = current ? drafts[current.id] ?? startingDraft(current) : null;
  const jobs = [...history.values()].sort((a, b) => b.created_at - a.created_at);
  const selected = jobs.find((job) => job.id === selection);
  const f = features(current);
  const profile = current?.video_workflow ?? {};
  const modes = chosenModes(f);
  const mode = draft && modes.some(([key]) => key === draft.mode) ? draft.mode : 'text';

  async function refresh() {
    if (polling.current) return;
    polling.current = true;
    try {
      const next = await call<State>('state');
      setHistory((old) => {
        const ids = new Set(next.jobs.map((job) => job.id));
        const floor = next.jobs.at(-1)?.created_at ?? 0;
        const kept = new Map([...old].filter(([id, job]) => ids.has(id) || (!job.temporary && job.created_at < floor)));
        for (const job of next.jobs) kept.set(job.id, job);
        if (kept.size <= 100) setMore(Boolean(next.history_has_more));
        return kept;
      });
      setState(next);
      setModel((was) => {
        if (next.models.some((one) => one.id === was)) return was;
        const asked = new URLSearchParams(location.search).get('model');
        return next.models.some((one) => one.id === asked) ? asked! : next.models[0]?.id ?? '';
      });
      setMessage('');
    } catch (why) { setMessage(why instanceof Error ? why.message : String(why)); } finally { polling.current = false; }
  }
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => { if (!document.hidden) void refresh(); }, 3000);
    return () => window.clearInterval(timer);
  }, []);

  // The newest finished clip is shown until one is chosen.
  useEffect(() => { if (!selection) { const first = jobs.find((job) => job.asset_id); if (first) setSelection(first.id); } }, [history]);

  const change = (part: Partial<Draft['settings']>) => { if (current && draft) setDrafts({ ...drafts, [current.id]: { ...draft, settings: { ...draft.settings, ...part } } }); };
  // The draft being left is kept as the old form read it back: weights as numbers.
  const switchModel = (id: string) => {
    if (current && draft) setDrafts({ ...drafts, [current.id]: { ...draft, loras: Object.fromEntries(Object.entries(draft.loras).map(([name, weight]) => [name, weight === '' ? '' : Number(weight)])) } });
    setModel(id);
  };
  const setMode = (value: string) => { if (current && draft) setDrafts({ ...drafts, [current.id]: { ...draft, mode: value } }); };
  const value = (name: string) => draft?.settings[name];

  async function upload(file: Blob, name: string) {
    if (file.size > 20 * 2 ** 20) throw new Error('Each image must be at most 20 MiB.');
    return (await call<{ id: string }>('assets', { b64_json: await blobBase64(file), filename: name || 'frame.png', temporary })).id;
  }
  async function controlFrames(file: File, frames: number, fps: number) {
    const video = document.createElement('video');
    const url = URL.createObjectURL(file);
    video.muted = true; video.preload = 'auto';
    try {
      await new Promise((resolve, reject) => { video.onloadedmetadata = resolve; video.onerror = reject; video.src = url; });
      if (video.videoWidth * video.videoHeight > 32 * 2 ** 20 || !Number.isFinite(video.duration) || video.duration < frames / fps) {
        throw new Error('Choose a bounded control clip at least as long as the effective output.');
      }
      const ids: string[] = [];
      for (let index = 0; index < frames; index += 1) ids.push(await upload(await captureFrame(video, (index + 0.01) / fps), 'frame.png'));
      return ids;
    } finally { URL.revokeObjectURL(url); video.removeAttribute('src'); video.load(); }
  }

  async function generate() {
    if (!current || !draft || submitting) return;
    setSubmitting(true);
    setMessage('');
    try {
      const body = requestBody(current, { ...draft, mode }, temporary);
      for (const input of INPUTS) {
        if (!shown(input.key)) continue;
        const chosen = files[`${current.id}/${input.key}`] ?? [];
        if (!chosen.length) throw new Error(`Choose the ${input.key} input.`);
        const ids = input.key === 'control' ? await controlFrames(chosen[0], effectiveFrames(profile, draft), Number(draft.settings.fps))
          : await Promise.all(chosen.map((one) => upload(one, one.name)));
        body[input.target] = input.multiple || input.key === 'control' ? ids : ids[0];
      }
      const made = await call<{ id: string }>('jobs', body);
      setRunning(made.id);
      await refresh();
    } catch (why) { setMessage(why instanceof Error ? why.message : String(why)); } finally { setSubmitting(false); }
  }
  const shown = (key: InputKey) => mode === key || (mode === 'ends' && (key === 'start' || key === 'end'));

  const active = jobs.find((job) => job.status === 'queued' || job.status === 'in_progress');
  const latest = active ?? jobs[0];
  const stopping = running ?? active?.id ?? null;
  const ready = readyToRun(profile);
  const visible = jobs.filter((job) => job.asset_id && (!filter.model || job.model === filter.model)
    && (!filter.mode || job.assets?.[0]?.metadata?.mode === filter.mode) && (!filter.date || job.created_at * 1000 >= Date.parse(filter.date)))
    .sort((a, b) => (filter.sort === 'newest' ? -1 : 1) * (a.created_at - b.created_at));
  const frames = draft ? effectiveFrames(profile, draft) : 0;
  const fps = Number(draft?.settings.fps ?? 16);
  const pending = profile.qualification?.stale ? ' · runtime changed; previous evidence in use until re-qualified' : '';
  const note = !models.length && state ? 'No permitted video models. Ask an administrator to configure or grant access to a video model.'
    : !current ? '' : ready ? `Exclusive GPU · batch priority${pending}` : `${profile.qualification?.failed || 'Runtime capabilities are unqualified or WebM is unavailable.'} Open Video models to qualify this profile.`;

  async function remove() {
    if (!selection) return;
    try {
      await call(`jobs/${encodeURIComponent(selection)}`, undefined, 'DELETE');
      setHistory((old) => { const next = new Map(old); next.delete(selection); return next; });
      setSelection(null);
      await refresh();
    } catch (why) { setMessage(why instanceof Error ? why.message : String(why)); }
  }
  async function loadMore() {
    const oldest = jobs.at(-1)?.id;
    if (!oldest) return;
    setLoadingMore(true);
    try {
      const page = await call<{ data: VideoJob[]; has_more: boolean }>(`jobs?limit=100&after=${encodeURIComponent(oldest)}`);
      setHistory((old) => { const next = new Map(old); for (const job of page.data) next.set(job.id, job); return next; });
      setMore(page.has_more);
    } catch (why) { setMessage(why instanceof Error ? why.message : String(why)); } finally { setLoadingMore(false); }
  }
  const step = (direction: number) => {
    const video = player.current;
    if (!video) return;
    video.pause();
    if (Number.isFinite(video.duration)) video.currentTime = Math.max(0, Math.min(video.duration, video.currentTime + direction / (selected?.fps || 16)));
  };
  async function lastFrame() {
    const video = player.current;
    if (!selected || !video || !current || !f.init_image) return;
    try {
      const blob = await captureFrame(video, Math.max(0, video.duration - 1 / (selected.fps || 16)));
      setFiles({ ...files, [`${current.id}/start`]: [new File([blob], 'last-frame.png', { type: 'image/png' })] });
      setNotes({ ...notes, [`${current.id}/start`]: 'Last frame captured from your clip.' });
      setMode('start');
    } catch (why) { setMessage(`The browser could not capture the last frame: ${why instanceof Error ? why.message : String(why)}`); }
  }
  async function savePoster() {
    const id = selection;
    const video = player.current;
    if (!id || !video || selected?.assets?.[0]?.metadata?.poster_available || posters[id]) return;
    try {
      await call(`jobs/${encodeURIComponent(id)}/poster`, { b64_json: await blobBase64(await captureFrame(video, video.currentTime)) });
      setPosters((old) => ({ ...old, [id]: Date.now() }));
    } catch { setViewerNote('The clip is available; its browser poster could not be saved.'); }
  }
  const reuse = () => {
    if (!selected) return;
    const found = models.find((one) => one.id === selected.model);
    if (!found) { setMessage('The model for this clip is unavailable.'); return; }
    const settings = selected.assets?.[0]?.metadata?.settings ?? selected.settings ?? {};
    setDrafts({ ...drafts, [found.id]: startingDraft(found, { settings, mode: 'text' }) });
    setModel(found.id);
  };
  useEffect(() => { setViewerNote(''); }, [selection]);

  const number = (id: string, name: string, label: string, min: number, max: number | undefined, stepBy: number | 'any', disabled = false) => (
    <Labelled id={id} label={label}>
      <input id={id} name={name} type="number" required min={min} max={max} step={stepBy} disabled={disabled} className={FIELD}
        value={String(value(name) ?? '')} onChange={(event) => change({ [name]: event.target.value === '' ? '' : Number(event.target.value) })} />
    </Labelled>
  );
  const check = (id: string, name: string, label: ReactNode, disabled = false, hidden = false, forced = false) => (
    <label className="flex items-center gap-2 text-sm" id={`${id}-row`} hidden={hidden}>
      <input id={id} name={name} type="checkbox" className="size-4 accent-highlight" disabled={disabled || forced} checked={forced || Boolean(value(name))}
        onChange={(event) => change({ [name]: event.target.checked })} />
      <span>{label}</span>
    </label>
  );
  const high = Boolean(f.high_noise_sample_params);
  const sizes = [...new Set(['832x480', '480x832', '1280x720', String(value('size') ?? '')].filter(Boolean))];
  const rate = profile.envelope?.seconds_per_output_second;

  return (
    <div id="video-studio" className="flex flex-col gap-4">
      <PageHeader title="Video generation" actions={<><ButtonLink href="/models/video">Video models</ButtonLink><ButtonLink href="/docs/web-app/video-generation">Guide</ButtonLink></>} />
      <div id="video-message" role="status" hidden={!message}><Alert tone="danger" title="Video generation">{message}</Alert></div>
      <div id="video-workspace" className="grid items-start gap-4 min-[901px]:grid-cols-[minmax(260px,320px)_minmax(0,1fr)]">
        <aside className="min-w-0 min-[901px]:row-span-4">
          <Card title="Generation settings">
            <form id="video-form" className="flex flex-col gap-3" onSubmit={(event) => { event.preventDefault(); void generate(); }}>
              <Labelled id="video-model" label="Video model">
                <NativeSelect id="video-model" name="model" required value={model} onChange={(event) => switchModel(event.target.value)}
                  choices={models.map((one) => ({ value: one.id, label: one.id }))} />
              </Labelled>
              <p id="video-model-note" role="status" className="text-sm text-text-muted">{note}</p>
              <Labelled id="video-mode" label="Mode">
                <NativeSelect id="video-mode" value={mode} onChange={(event) => setMode(event.target.value)} choices={modes.map(([key, label]) => ({ value: key, label }))} />
              </Labelled>
              <div className="grid gap-3 min-[600px]:grid-cols-2">
                {number('video-seconds', 'seconds', 'Length · seconds', 0.1, profile.limits?.max_seconds ?? 5, 'any')}
                {number('video-fps', 'fps', 'Frames per second', 1, 60, 1, profile.family === 'minimax-h3')}
                <Labelled id="video-size" label="Resolution">
                  <NativeSelect id="video-size" name="size" value={String(value('size') ?? '')} onChange={(event) => change({ size: event.target.value })}
                    choices={sizes.map((one) => ({ value: one, label: one }))} />
                </Labelled>
                {number('video-seed', 'seed', 'Seed · −1 is random', -1, 2147483647, 1)}
              </div>
              <output id="video-length" aria-live="polite" className="block text-sm text-text-muted">{draft ? `${frames} frames · ${fps} fps · ${(frames / fps).toFixed(3)} s effective` : ''}</output>
              {check('video-soundtrack', 'soundtrack', 'Soundtrack · describe the sound in your prompt', !profile.components?.audio_vae, !profile.components?.audio_vae)}
              <details className="rounded-sm border border-border p-3">
                <summary className="cursor-pointer font-semibold">Advanced</summary>
                <div className="mt-3 grid gap-3 min-[600px]:grid-cols-2">
                  {number('video-steps', 'steps', 'Steps', 1, profile.limits?.max_steps ?? 100, 1)}
                  {number('video-guidance', 'guidance', 'Guidance', 0, 30, 0.1)}
                  <Labelled id="video-sampler" label="Sampler">
                    <NativeSelect id="video-sampler" name="sampler" value={String(value('sampler') ?? '')} onChange={(event) => change({ sampler: event.target.value })}
                      choices={listed(state?.samplers, value('sampler')).map((one) => ({ value: one, label: one }))} />
                  </Labelled>
                  <Labelled id="video-scheduler" label="Scheduler">
                    <NativeSelect id="video-scheduler" name="scheduler" value={String(value('scheduler') ?? '')} onChange={(event) => change({ scheduler: event.target.value })}
                      choices={listed(state?.schedulers, value('scheduler')).map((one) => ({ value: one, label: one }))} />
                  </Labelled>
                  {number('video-flow-shift', 'flow_shift', 'Flow shift', 0, 100, 0.1, !f.flow_shift)}
                  <div id="video-high-noise" hidden={!high} className="grid gap-3 min-[600px]:col-span-2 min-[600px]:grid-cols-2">
                    {number('video-high-steps', 'high_noise_steps', 'High-noise steps', 1, 200, 1, !high)}
                    {number('video-high-guidance', 'high_noise_guidance', 'High-noise guidance', 0, 30, 0.1, !high)}
                    {number('video-moe', 'moe_boundary', 'MoE boundary', 0, 1, 0.001, !high)}
                  </div>
                  <div id="video-vace-row" hidden={mode !== 'control'} className="min-[600px]:col-span-2">
                    {number('video-vace', 'vace_strength', 'VACE strength', 0, 2, 0.05, mode !== 'control')}
                  </div>
                  <div id="video-loras" className="grid gap-3 min-[600px]:col-span-2 min-[600px]:grid-cols-2">
                    {Object.keys(profile.loras ?? {}).map((name) => (
                      <label key={name} className="flex flex-col gap-1.5 text-sm font-semibold"><span data-label>{name}</span>
                        <input type="number" data-lora={name} min={-4} max={4} step={0.05} disabled={!f.lora} className={FIELD}
                          value={String(draft?.loras[name] ?? '')} onChange={(event) => { if (current && draft) setDrafts({ ...drafts, [current.id]: { ...draft, loras: { ...draft.loras, [name]: event.target.value } } }); }} />
                      </label>
                    ))}
                  </div>
                  <div className="flex flex-col gap-2 min-[600px]:col-span-2">
                    {check('video-vae-tiling', 'vae_tiling', 'VAE tiling', !f.vae_tiling, undefined, Boolean(profile.vae_tiling))}
                    {check('video-temporal-tiling', 'temporal_tiling', 'Temporal tiling', !f.vae_tiling, undefined, Boolean(profile.temporal_tiling))}
                    {check('video-hires', 'hires', '2× latent upscale', !f.hires, !f.hires || !profile.components?.latent_upscaler)}
                    {check('video-live-previews', 'live_previews', 'Live preview frames', !f.preview)}
                  </div>
                </div>
              </details>
              <label className="flex items-center gap-2 text-sm" hidden={!state?.can_unlogged}>
                <input id="video-temporary" type="checkbox" className="size-4 accent-highlight" checked={temporary} onChange={(event) => setTemporary(event.target.checked)} />
                <span>Temporary · no retained history</span>
              </label>
              <div className="flex gap-2">
                <Button id="video-generate" type="submit" disabled={!current || !ready || submitting}>Generate</Button>
                <Button id="video-stop" variant="danger" disabled={!active}
                  onClick={async () => { if (!stopping) return; try { await call(`jobs/${encodeURIComponent(stopping)}/cancel`, { action: 'cancel' }); await refresh(); } catch (why) { setMessage(String(why instanceof Error ? why.message : why)); } }}>Stop</Button>
              </div>
            </form>
          </Card>
        </aside>

        <section className="min-w-0">
          <Card title="Describe the clip">
            <div className="flex flex-col gap-3">
              <Labelled id="video-prompt" label="Prompt">
                <TextArea id="video-prompt" name="prompt" form="video-form" rows={4} required maxLength={24000} value={String(value('prompt') ?? '')} onChange={(event) => change({ prompt: event.target.value })} />
              </Labelled>
              <Labelled id="video-negative" label="Negative prompt">
                <TextArea id="video-negative" name="negative_prompt" form="video-form" rows={2} maxLength={24000} value={String(value('negative_prompt') ?? '')} onChange={(event) => change({ negative_prompt: event.target.value })} />
              </Labelled>
              <div id="video-inputs" hidden={mode === 'text'} className="flex flex-col gap-2">
                {INPUTS.map((input) => {
                  const slot = `${current?.id ?? ''}/${input.key}`;
                  const count = files[slot]?.length ?? 0;
                  return (
                    <div key={input.key} id={`video-${input.key}-row`} hidden={!shown(input.key)}>
                      <Labelled id={`video-${input.key}`} label={input.label}>
                        <input ref={(element) => { pickers.current[input.key] = element; }} id={`video-${input.key}`} type="file" accept={input.accept} multiple={input.multiple}
                          className={cn(FIELD, 'py-1')} onChange={(event) => {
                            setFiles({ ...files, [slot]: [...(event.target.files ?? [])] });
                            setNotes({ ...notes, [slot]: '' });
                          }} />
                      </Labelled>
                      <p id={`video-${input.key}-note`} className="text-sm text-text-muted">{notes[slot] || (count ? `${count} selected in this tab` : '')}</p>
                    </div>
                  );
                })}
              </div>
            </div>
          </Card>
        </section>

        <section className="ig-viewer min-w-0 rounded-md border border-border bg-surface shadow-sm" aria-label="Video viewer">
          <div className="flex items-center justify-between gap-2 border-b border-border p-3">
            <strong id="video-result-title">{selected ? `${selected.model} · ${selected.seconds} s` : 'Choose a clip'}</strong>
            <Button id="video-zoom" variant="secondary" aria-pressed={actual} onClick={() => setActual(!actual)}>{actual ? 'Fit' : 'Actual size'}</Button>
          </div>
          <div className="bg-surface-sunken p-3">
            <video ref={player} id="video-player" controls playsInline muted={muted} loop={loop} preload="metadata" aria-label="Selected generated video" data-actual={String(actual)}
              src={selected?.asset_id ? content(selected.id) : undefined}
              poster={selected?.asset_id ? `${content(selected.id, true)}${posters[selected.id] ? `&at=${posters[selected.id]}` : ''}` : undefined}
              className={cn('mx-auto block max-h-[65vh] max-w-full', actual ? 'w-auto' : 'w-full')}
              onLoadedData={() => { void savePoster(); }}
              onKeyDown={(event) => { if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); step(event.key === 'ArrowLeft' ? -1 : 1); } }} />
          </div>
          <p id="video-viewer-note" role="status" className="px-3 pt-3 text-sm text-text-muted">
            {viewerNote || (selected ? selected.assets?.[0]?.metadata?.playback_note || `Private clip · ${selected.frames} frames at ${selected.fps} fps` : 'Your generated clip will appear here.')}
          </p>
          <div className="flex flex-wrap items-center gap-2 p-3">
            <Button id="video-previous-frame" variant="secondary" aria-label="Previous frame" onClick={() => step(-1)}>← Frame</Button>
            <Button id="video-next-frame" variant="secondary" aria-label="Next frame" onClick={() => step(1)}>Frame →</Button>
            <label className="flex items-center gap-2 text-sm"><input id="video-loop" type="checkbox" className="size-4 accent-highlight" checked={loop} onChange={(event) => setLoop(event.target.checked)} />Loop</label>
            <label className="flex items-center gap-2 text-sm"><input id="video-muted" type="checkbox" className="size-4 accent-highlight" checked={muted} onChange={(event) => setMuted(event.target.checked)} />Muted</label>
          </div>
          <div className="flex flex-wrap gap-2 px-3 pb-3">
            <Button id="video-reuse" variant="secondary" disabled={!selected} onClick={reuse}>Reuse settings</Button>
            <Button id="video-last-frame" variant="secondary" disabled={!selected || !f.init_image} onClick={() => { void lastFrame(); }}>Use last frame as start image</Button>
            {selected?.asset_id && <ButtonLink id="video-download" href={content(selected.id)} download>Download</ButtonLink>}
            <TwoClickButton id="video-delete" label="Delete clip" confirm="Delete this clip?" variant="secondary" disabled={!selection} reset={selection} onConfirm={() => { void remove(); }} />
          </div>
          <details className="border-t border-border p-3">
            <summary className="cursor-pointer font-semibold">Resolved settings</summary>
            <pre id="video-result-settings" className="mt-3 overflow-auto text-sm">{selected ? JSON.stringify(selected.assets?.[0]?.metadata?.settings ?? selected.settings, null, 2) : ''}</pre>
          </details>
        </section>

        <section className="min-w-0">
          <Card title="Run queue">
            <div id="video-jobs" role="status" aria-live="polite">{latest ? statusLine(latest, rate) : 'Your next run will appear here.'}</div>
            <progress id="video-progress" max={100} value={latest?.progress ?? 0} className="mt-2 w-full" aria-label="Video generation progress" />
            {latest?.preview_b64 && <img id="video-preview" className="mt-2 max-w-full" alt="Latest video generation preview" src={`data:image/png;base64,${latest.preview_b64}`} />}
          </Card>
        </section>

        <section className="min-w-0 min-[901px]:col-start-2">
          <Card title="Your clips">
            <div className="mb-3 grid gap-2 min-[600px]:grid-cols-3">
              <Labelled id="video-filter-model" label="Model">
                <NativeSelect id="video-filter-model" value={filter.model} onChange={(event) => setFilter({ ...filter, model: event.target.value })}
                  choices={[{ value: '', label: 'All models' }, ...models.map((one) => ({ value: one.id, label: one.id }))]} />
              </Labelled>
              <Labelled id="video-filter-mode" label="Mode">
                <NativeSelect id="video-filter-mode" value={filter.mode} onChange={(event) => setFilter({ ...filter, mode: event.target.value })}
                  choices={[{ value: '', label: 'All modes' }, ...MODES.map(([key, label]) => ({ value: key, label }))]} />
              </Labelled>
              <Labelled id="video-filter-date" label="Created since">
                <input id="video-filter-date" type="date" className={FIELD} value={filter.date} onChange={(event) => setFilter({ ...filter, date: event.target.value })} />
              </Labelled>
            </div>
            <label htmlFor="video-sort" className="sr-only">Sort clips</label>
            <NativeSelect id="video-sort" className="mb-3" value={filter.sort} onChange={(event) => setFilter({ ...filter, sort: event.target.value })}
              choices={[{ value: 'newest', label: 'Newest first' }, { value: 'oldest', label: 'Oldest first' }]} />
            <div id="video-gallery" role="listbox" aria-label="Private video library" className="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-2">
              {visible.map((job) => (
                <button key={job.id} type="button" role="option" aria-selected={job.id === selection} onClick={() => setSelection(job.id)}
                  className={cn('flex min-w-0 flex-col gap-1 rounded-sm border p-2 text-left', job.id === selection ? 'border-highlight bg-highlight-soft' : 'border-border hover:bg-surface-sunken')}>
                  <Thumbnail src={`${content(job.id, true)}${posters[job.id] ? `&at=${posters[job.id]}` : ''}`} />
                  <strong data-title className="truncate text-sm">{job.model}</strong>
                  <small data-detail className="text-text-muted">{job.seconds} s · {job.size}</small>
                </button>
              ))}
            </div>
            <p id="video-library-empty" hidden={visible.length > 0} className="text-sm text-text-muted">Generate a clip to start your private library.</p>
            <Button id="video-load-more" variant="secondary" className="mt-3" hidden={!more} disabled={loadingMore} onClick={() => { void loadMore(); }}>Load earlier clips</Button>
          </Card>
        </section>
      </div>
    </div>
  );
}

/** A list of names with the draft's own value kept in it, so a profile's choice outside the list still shows. */
const listed = (names: string[] | undefined, own: unknown) => [...new Set([...(names ?? []), String(own ?? '')].filter(Boolean))];

const FIELD = 'h-control w-full rounded-sm border border-border-strong bg-surface-raised px-2 text-text disabled:opacity-50';

/** A clip's thumbnail, hidden when it has none yet. */
function Thumbnail({ src }: { src: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  return failed ? null : <img alt="" src={src} onError={() => setFailed(true)} className="aspect-video w-full rounded-xs object-cover" />;
}
