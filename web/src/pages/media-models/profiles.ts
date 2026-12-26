/**
 * What each image or video family allows and starts from. The image rules are those of
 * mirrorwall/static/image-profiles.js, which Image generation and Sampler comparison still load until
 * they move (wave 4); the video families come from the request contracts (`video_profiles` in
 * `GET /api/v1/media-models`).
 */

export type Values = Record<string, number | string>;
export interface Spec {
  label: string; textOnly: boolean; negative: boolean; guidance: boolean; strength: boolean; alignment: number;
  defaults: Values; limits?: Values;
}
export interface VideoProfile { label: string; defaults: Values; limits: Values }
export interface Suggestion { label: string; values: Values }
export interface Help { lines: string[]; link?: { label: string; href: string }; suggestions: Suggestion[] }
export interface Profiles { video: boolean; labels: Record<string, string>; spec: (family?: string) => Spec; help: (family?: string) => Help | null }

export const IMAGE_LABELS: Record<string, string> = {
  'flux2-klein': 'Flux 2 klein', 'flux2-dev': 'Flux 2 Dev', sdxl: 'SDXL', 'qwen-image': 'Qwen Image', 'qwen-image-2.1': 'Qwen Image 2.1',
  'moss-image': 'MOSS-Image (Base / SFT)', krea2: 'Krea 2 (Raw / Turbo)', 'ming-image': 'Ming Image 0.1 Design',
};
export const VIDEO_FAMILIES = ['wan2.1', 'wan2.2', 'ltx2', 'hunyuan-video-1.5', 'minimax-h3'];
export const VIDEO_RECIPES = ['wan21-t2v', 'wan21-i2v', 'wan21-flf2v', 'wan21-vace', 'wan22-ti2v-5b', 'wan22-t2v', 'wan22-i2v', 'ltx23-dev',
  'ltx23-distilled', 'ltx25-dev', 'hunyuan-video-15-t2v', 'minimax-h3-fl2va', 'minimax-h3-ref2va'];

export function imageSpec(family = ''): Spec {
  const qwen = family.startsWith('qwen-image'), qwen21 = family === 'qwen-image-2.1', moss = family === 'moss-image', krea = family === 'krea2', ming = family === 'ming-image';
  const sdxl = family === 'sdxl', dev = family === 'flux2-dev';
  return {
    label: IMAGE_LABELS[family] || family || 'Image model', textOnly: qwen || moss || krea || ming, negative: sdxl || qwen || moss || krea,
    guidance: dev, strength: sdxl, alignment: qwen21 ? 32 : 16,
    defaults: {
      width: 1024, height: 1024, n: 1, seed: -1, upscale: 1, sampler: 'euler',
      scheduler: qwen21 ? 'flux' : sdxl || qwen || moss || krea || ming ? 'discrete' : 'flux2',
      steps: qwen || moss ? 50 : sdxl || dev ? 28 : krea ? 20 : ming ? 12 : 6,
      cfg_scale: qwen21 ? 6 : qwen ? 4 : moss ? 3 : krea ? 3.5 : sdxl ? 7 : 1, guidance: dev ? 4 : 1,
    },
  };
}

const SETUP = 'https://github.com/leejet/stable-diffusion.cpp/blob/95ff76230889898e1bf40058ba272a3699b50dc6/docs/';

/** The text-only families' component advice and suggested settings; null for the rest. */
export function imageHelp(family = ''): Help | null {
  const one = imageSpec(family);
  if (!one.textOnly) return null;
  const ming = family === 'ming-image', krea = family === 'krea2', moss = family === 'moss-image', qwen21 = family === 'qwen-image-2.1';
  const lines = [
    ming ? 'Ming Image 0.1 Design: use the BF16 Ling-mini-2.0 encoder (INT8 and W4A8 encoders do not load), the Ling tokenizer JSON and the Ming Image VAE. Output dimensions use multiples of 16.'
      : krea ? 'Krea 2 Raw / Turbo: use Qwen3-VL 4B and the Wan 2.1 VAE (Comfy ships it as qwen_image_vae). The text-only Qwen3 4B used by Flux 2 klein does not fit. Output dimensions use multiples of 16.'
        : moss ? 'MOSS-Image Base / SFT: use Qwen3.5 9B, the external MOSS tokenizer JSON and the Flux 2 VAE. Output dimensions use multiples of 16.'
          : qwen21 ? 'Qwen Image 2.1: use Qwen3-VL 8B and the Qwen Image 2.1 VAE. Output dimensions use multiples of 32. Earlier Qwen Image VAEs and text-only Qwen3 encoders are not interchangeable.'
            : 'Qwen Image (original / 2512): use Qwen2.5-VL 7B and the Qwen Image VAE. A Qwen3 encoder used by Flux 2 is a different component.',
    ming ? 'Text-to-image generation that can draw transparent backgrounds; results keep their alpha channel as PNG. Start with 12 Euler steps and CFG 1. Negative prompts have no effect and are refused.'
      : krea ? 'Text-to-image generation with CFG and negative prompts. Raw starts at 20 Euler steps and CFG 3.5; Turbo at 8 steps and CFG 1, where negative prompts have no effect. Reference editing needs a community LoRA and is not enabled by this profile.'
        : moss ? 'Text-to-image generation with CFG and negative prompts. Start with 50 Euler steps and CFG 3. Prompt enhancement is optional and is not applied automatically.'
          : 'Text-to-image generation only. Qwen Image Edit, Layered and Turbo recipes need additional settings and are not enabled by this profile. Start with one image and measure GPU/RAM use on your node.',
  ];
  const link = {
    label: ming ? 'Ming Image setup reference' : krea ? 'Krea 2 setup reference' : moss ? 'MOSS setup reference' : 'Qwen setup reference',
    href: SETUP + (ming ? 'ming_image.md' : krea ? 'krea2.md' : moss ? 'moss_image.md' : qwen21 ? 'qwen_image_2.1.md' : 'qwen_image.md'),
  };
  const suggestions = [{ label: `Suggest ${krea ? 'Raw · ' : ''}1024² · ${one.defaults.steps} steps · CFG ${one.defaults.cfg_scale}`, values: { ...one.defaults } }];
  if (krea) suggestions.push({ label: 'Suggest Turbo · 1024² · 8 steps · CFG 1', values: { ...one.defaults, steps: 8, cfg_scale: 1 } });
  return { lines, link, suggestions };
}

export function profilesFor(video: boolean, videoProfiles: Record<string, VideoProfile> = {}): Profiles {
  if (!video) return { video, labels: IMAGE_LABELS, spec: imageSpec, help: imageHelp };
  const labels = Object.fromEntries(Object.entries(videoProfiles).map(([key, value]) => [key, value.label]));
  return {
    video, labels,
    spec: (family = '') => ({
      ...(videoProfiles[family] ?? { defaults: {} }), label: labels[family] || family || 'Video model', textOnly: false,
      negative: true, guidance: true, strength: false, alignment: family === 'minimax-h3' ? 32 : 16,
    }),
    help: () => ({
      lines: ['Video profiles use exclusive GPU admission and batch priority. Inputs are enabled by measured runtime capabilities. Start with a short clip and qualify cancellation and browser playback.'],
      suggestions: [],
    }),
  };
}
