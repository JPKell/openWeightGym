import { describe, expect, it } from 'vitest';
import { pageFor } from '../routes';
import { MediaModels } from './MediaModels';
import { ModelConfiguration } from './ModelConfiguration';
import { imageSpec, profilesFor } from './media-models/profiles';
import { exclusiveWhy, fileLabel, fromModel, joined, placed, settingsOf, withFamily, type Copy } from './media-models/setup';
import { baseline, changed, qualified, settingsOf as workflowSettings, summary, type Workflow } from './media-models/workflows';

const images = profilesFor(false);
const videos = profilesFor(true, { 'wan2.1': { label: 'WAN 2.1', defaults: { width: 832, height: 480, seconds: 2, fps: 16, steps: 20 }, limits: { max_seconds: 5 } } });
const picture: Copy = {
  name: 'picture', node: 'atlas', gpus: ['GPU-a'], flags: { model: '/models/image/flux.gguf', 'ctx-size': 0 },
  sdcpp: { family: 'flux2-klein', split_mode: 'single', host_ram_mib: 4096, components: { vae: '/models/image/vae.safetensors' }, defaults: { steps: 4, future: 'kept' }, limits: { max_width: 2048 } },
};

describe('Images and Video models', () => {
  it('is one React page for images, image workflows and video, not models of those names', () => {
    for (const path of ['/models/images', '/models/images/workflows', '/models/video']) expect(pageFor(path)).toBe(MediaModels);
    expect(pageFor('/models/imagery')).toBe(ModelConfiguration);
  });

  it('keeps labelled values over the Advanced JSON and refuses a key in both', () => {
    expect(joined('{"future": 1}', { steps: '8', sampler: 'euler', width: '' })).toEqual({ future: 1, steps: 8, sampler: 'euler' });
    expect(() => joined('{"steps": 4}', { steps: '8' })).toThrow('Use the labelled field for steps.');
    expect(() => joined('[]', {})).toThrow('Advanced settings must be a JSON object.');
  });

  it('saves the setup it opened with, keeping unknown keys', () => {
    const form = fromModel(picture, images, 'atlas', []);
    expect(form.mode).toBe('pin');
    const settings = settingsOf(form, picture, false);
    expect(settings.gpus).toEqual(['GPU-a']);
    expect(settings.flags.model).toBe('/models/image/flux.gguf');
    expect(settings.sdcpp.components).toEqual({ vae: '/models/image/vae.safetensors' });
    expect(settings.sdcpp.defaults).toMatchObject({ steps: 4, future: 'kept' });
    expect(settings.sdcpp.limits).toMatchObject({ max_width: 2048 });
    expect(() => settingsOf({ ...form, defaultsRest: '{' }, picture, false)).toThrow('The defaults field is not valid JSON.');
    expect(settingsOf({ ...form, defaultsRest: '{' }, picture, false, false).sdcpp.defaults).toEqual({});
  });

  it('places video and ControlNet models alone', () => {
    const video = fromModel(null, videos, 'atlas', ['atlas']);
    expect(video.family).toBe('wan2.1');
    expect(settingsOf({ ...video, files: { ...video.files, diffusion: { path: '/v.gguf', machine: 'atlas' } } }, null, true).alone).toBe(true);
    const sdxl = withFamily(fromModel(null, images, 'atlas', []), 'sdxl', images, true);
    expect(exclusiveWhy(sdxl, false)).toBe('');
    expect(exclusiveWhy({ ...sdxl, files: { ...sdxl.files, control_net: { path: '/cn.safetensors', machine: 'atlas' } } }, false)).toContain('ControlNet');
    expect(() => settingsOf(placed(sdxl, { mode: 'pin', pins: [] }), null, false)).toThrow('Choose at least one GPU.');
    expect(placed(sdxl, { mode: 'pin', pins: ['a', 'b'] }).split).toBe('components');
    expect(placed(sdxl, { mode: 'cpu' }).split).toBe('single');
  });

  it('names a file by its node and folder', () => {
    expect(fileLabel('/models/image/vae.safetensors', 'atlas')).toContain('atlas');
    expect(imageSpec('qwen-image-2.1').alignment).toBe(32);
  });

  it('sees a workflow as changed only when what it saves differs', () => {
    const profile = { family: 'flux2-klein', defaults: { steps: 4 } };
    const row: Workflow = { id: 'w1', name: 'Quick', model: 'picture', version: 2, published: false, settings: { steps: 6 } };
    const start = baseline(images, profile, row);
    expect(start.settings.steps).toBe(6);
    expect(start.settings).not.toHaveProperty('negative_prompt');
    expect(changed(images, profile, start, row)).toBe(false);
    expect(changed(images, profile, { ...start, settings: { ...start.settings, steps: '6' } }, row)).toBe(false);
    expect(changed(images, profile, { ...start, settings: { ...start.settings, steps: 7 } }, row)).toBe(true);
    expect(changed(images, profile, { ...start, published: true }, row)).toBe(true);
    expect(workflowSettings(images, profile, start).steps).toBe(6);
    expect(summary(images, profile, row)).toBe('1024 × 1024 · 6 steps · 1 image');
    expect(summary(videos, { family: 'wan2.1' }, { ...row, settings: {} })).toBe('832 × 480 · 20 steps · 2 s · 16 fps');
  });

  it('says how a model last qualified', () => {
    expect(qualified({ failed: 'out of memory' }).failed).toBe(true);
    expect(qualified({ last: { ok: true, at: 1, seconds: 3, frames: ['a'] } }).frames).toEqual(['a']);
  });
});
