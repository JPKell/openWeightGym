/** Video generation's records and the rules its Canvas applies to them (`/video-api/…`). */

/** What a video model's runtime was qualified to do. */
export interface Capabilities {
  generation_features?: Record<string, unknown>; features_by_mode?: { vid_gen?: Record<string, unknown> };
  upscalers?: { model?: string; image_upscale?: boolean }[]; supported_modes?: string[]; output_formats_by_mode?: { vid_gen?: string[] };
}
/** A video model's workflow profile. */
export interface Profile {
  family?: string; defaults?: Record<string, unknown>; loras?: Record<string, { scale?: number }>; limits?: { max_seconds?: number; max_steps?: number };
  runtime_capabilities?: Capabilities; components?: { latent_upscaler?: unknown; audio_vae?: unknown };
  qualification?: { stale?: boolean; failed?: string }; envelope?: { seconds_per_output_second?: number };
  vae_tiling?: boolean; temporal_tiling?: boolean;
}
/** A permitted video model. */
export interface VideoModel { id: string; video_workflow?: Profile }
/** A clip, finished or on its way. */
export interface VideoJob {
  id: string; asset_id?: string | null; model: string; status: string; seconds: string | number; frames?: number; fps?: number; size?: string;
  created_at: number; progress?: number; stage?: string; step?: number; total_steps?: number; queue_position?: number | null;
  error?: { code?: string; message?: string } | null; preview_b64?: string; temporary?: boolean; settings?: Record<string, unknown>;
  assets?: { metadata?: { settings?: Record<string, unknown>; mode?: string; poster_available?: boolean; playback_note?: string } }[];
}
/** `GET /video-api/state`. */
export interface State {
  models: VideoModel[]; jobs: VideoJob[]; history_has_more?: boolean; can_unlogged?: boolean; samplers?: string[]; schedulers?: string[];
}
/** One model's unsent settings, prompt, LoRA weights and mode. */
export interface Draft { settings: Record<string, unknown>; loras: Record<string, string | number>; mode: string }

export const MODES: [string, string][] = [['text', 'Text'], ['start', 'Start image'], ['ends', 'Start and end images'], ['references', 'Reference images'], ['control', 'Control video']];
const FALLBACK = { seconds: 5, fps: 16, size: '832x480', seed: -1, steps: 20, guidance: 6, flow_shift: 5, high_noise_steps: 10, high_noise_guidance: 6, moe_boundary: 0.875, vace_strength: 1 };

/** What a model's runtime offers for video generation. */
export function features(model?: VideoModel): Record<string, unknown> {
  const caps = model?.video_workflow?.runtime_capabilities ?? {};
  return { ...caps.generation_features, ...caps.features_by_mode?.vid_gen, hires: caps.upscalers?.some((one) => one.model && !one.image_upscale) };
}
/** The modes a model's runtime can take. */
export const chosenModes = (f: Record<string, unknown>) => MODES.filter(([key]) => key === 'text' || (key === 'start' && f.init_image)
  || (key === 'ends' && f.init_image && f.end_image) || (key === 'references' && f.ref_images) || (key === 'control' && f.control_frames));
/** Whether a profile is qualified to make WebM clips. */
export const readyToRun = (profile: Profile) => Boolean(profile.runtime_capabilities?.supported_modes?.includes('vid_gen')
  && profile.runtime_capabilities?.output_formats_by_mode?.vid_gen?.includes('webm'));

/** A model's draft: its profile's defaults under any saved settings; a saved size is kept, else the defaults' width × height. */
export function startingDraft(model: VideoModel, saved?: { settings: Record<string, unknown>; mode?: string }): Draft {
  const profile = model.video_workflow ?? {};
  const settings: Record<string, unknown> = { ...FALLBACK, ...profile.defaults, ...saved?.settings };
  const size = saved?.settings.size ?? (settings.width && settings.height ? `${settings.width}x${settings.height}` : settings.size);
  settings.size = size;
  if (profile.family === 'minimax-h3') settings.fps = 24;
  const savedLoras = (saved?.settings.loras ?? {}) as Record<string, number>;
  const loras = Object.fromEntries(Object.entries(profile.loras ?? {}).map(([name, entry]) => [name, savedLoras[name] ?? entry.scale ?? 1]));
  return { settings, loras, mode: saved?.mode ?? 'text' };
}

/** The clip's effective frame count: Wan-style 4n + 1, or MiniMax's 17n + 5. */
export function effectiveFrames(profile: Profile, draft: Draft): number {
  const fps = Number(draft.settings.fps), target = Math.floor(Number(draft.settings.seconds) * fps);
  return profile.family === 'minimax-h3' ? 5 + 17 * Math.max(0, Math.ceil((target - 5) / 17)) : 1 + 4 * Math.max(1, Math.floor((target - 1) / 4));
}

/**
 * The request the old form sent: each control that applies (a disabled one is left out), the prompt,
 * the LoRA weights when the runtime takes LoRAs, `temporary` and the mode in `metadata`. Inputs are added by the caller.
 */
export function requestBody(model: VideoModel, draft: Draft, temporary: boolean): Record<string, unknown> {
  const profile = model.video_workflow ?? {}, f = features(model), s = draft.settings, high = Boolean(f.high_noise_sample_params);
  const number = (name: string) => Number(s[name]);
  const body: Record<string, unknown> = {
    model: model.id, prompt: s.prompt ?? '', negative_prompt: s.negative_prompt ?? '', seconds: number('seconds'), fps: number('fps'),
    size: s.size, seed: number('seed'), steps: number('steps'), guidance: number('guidance'), sampler: s.sampler, scheduler: s.scheduler, temporary,
  };
  if (profile.components?.audio_vae) body.soundtrack = Boolean(s.soundtrack);
  if (f.flow_shift) body.flow_shift = number('flow_shift');
  if (high) Object.assign(body, { high_noise_steps: number('high_noise_steps'), high_noise_guidance: number('high_noise_guidance'), moe_boundary: number('moe_boundary') });
  if (draft.mode === 'control') body.vace_strength = number('vace_strength');
  // A tiling the profile requires is forced on and not sent, as the old form's locked box was not.
  if (f.vae_tiling && !profile.vae_tiling) body.vae_tiling = Boolean(s.vae_tiling);
  if (f.vae_tiling && !profile.temporal_tiling) body.temporal_tiling = Boolean(s.temporal_tiling);
  if (f.hires) body.hires = Boolean(s.hires);
  if (f.preview) body.live_previews = Boolean(s.live_previews);
  body.loras = f.lora ? Object.fromEntries(Object.entries(draft.loras).map(([name, weight]) => [name, Number(weight)])) : {};
  body.metadata = { mode: draft.mode };
  return body;
}

/** The run queue's line for the newest job. */
export function statusLine(job: VideoJob, rate?: number): string {
  return [job.model, job.stage, job.total_steps && !job.error ? `Step ${job.step} / ${job.total_steps}` : '',
    job.error?.code === 'cancelled' ? 'Stopped' : job.error?.message, job.queue_position != null ? `Queue position ${job.queue_position}` : '',
    rate ? `Estimated ${Math.ceil(rate * Number(job.seconds))} s` : ''].filter(Boolean).join(' · ');
}

/** A file's bytes as base64, for the JSON upload routes. */
export function blobBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
