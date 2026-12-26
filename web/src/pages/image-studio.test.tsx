import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axes, comparable, summary, total } from '../components/comparison';
import { serve, show } from '../test/serve';
import { pageFor } from '../routes';
import { ImageStudio } from './ImageStudio';
import { blank, factsOf, referenceProblem, referenceRules, requestFor, resizePlan, sweepSettings, type State, type Workflow } from './images/api';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); });

const sdxl: Workflow = { family: 'sdxl', exclusive: true, upscaling: true, limits: { max_references: 1, max_width: 1024, max_height: 1024, max_pixels: 1048576, max_upscale: 4 }, loras: { texture: { scale: 0.5 } } };
const state = (more: Partial<State> = {}): State => ({
  models: [{ id: 'sketch', model_id: 'm1', image_workflow: sdxl }, { id: 'flux', model_id: 'm2', image_workflow: { family: 'flux2-klein', exclusive: false, limits: { max_references: 2 } } }],
  assets: [{ id: 'a1', filename: 'one.png', width: 512, height: 320, metadata: { seed: 42, settings: { model: 'sketch', prompt: 'A blue landscape', steps: 28, sampler: 'euler', scheduler: 'discrete' } } }],
  references: [], presets: [], jobs: [], can_manage: true, can_unlogged: false, image_max_megapixels: 16,
  samplers: ['euler', 'heun'], schedulers: ['discrete', 'karras'], sweep_fields: [['seed', 'whole numbers']], ...more,
});

describe('Image generation', () => {
  it('is the page for its address and builds a request as the old form did', () => {
    expect(pageFor('/chat/images')).toBe(ImageStudio);
    const values = { ...blank(), prompt: 'A cat', negative_prompt: 'blur' };
    const plan = resizePlan(sdxl, null, { width: '', height: '' }, false, 16);
    const asked = requestFor({ model: 'sketch', values, loras: { texture: '0.9' }, profile: sdxl, preview: true, references: [], tool: 'generate', plan, resize: { strength: '0.25', prompt: '' } });
    expect(asked).toMatchObject({ model: 'sketch', prompt: 'A cat', negative_prompt: 'blur', cfg_scale: 7, loras: { texture: 0.9 }, live_previews: true });
    expect(asked).not.toHaveProperty('guidance');
    expect(asked).not.toHaveProperty('strength');  // no reference to redraw
    const flux = requestFor({ model: 'flux', values, loras: {}, profile: { family: 'flux2-klein' }, preview: false, references: [], tool: 'generate', plan, resize: { strength: '0.25', prompt: '' } });
    expect(flux).not.toHaveProperty('negative_prompt');
    expect(flux).not.toHaveProperty('cfg_scale');
  });

  it('plans a detail resize, checks references and reads sweeps', () => {
    const source = { id: 's', width: 512, height: 320, metadata: {} };
    const plan = resizePlan(sdxl, source, { width: '1501', height: '938' }, false, 16);
    expect(plan.error).toBe('');
    expect(plan.width! * plan.height!).toBeLessThanOrEqual(1048576);
    expect(resizePlan({ family: 'flux2-klein' }, source, { width: '1024', height: '640' }, false, 16).error).toContain('exclusive SDXL');
    expect(resizePlan(sdxl, { ...source, temporary: true }, { width: '1024', height: '640' }, false, 16).error).toContain('temporary');
    const rules = referenceRules({ family: 'sdxl', limits: { max_references: 1 } }, '1');
    expect(referenceProblem(rules, ['a', 'b'], {}, null)).toBe('This model uses at most 1 reference image; remove 1.');
    expect(referenceProblem(rules, ['a'], { a: { width: 64, height: 64 } }, null)).toContain('no upscaler');
    expect(referenceProblem(rules, [], {}, 'mask')).toBe('An edit mask needs a reference image.');
    expect(sweepSettings('', true, 'seed', '42, 43', 1)).toEqual({ seed: [42, 43] });
    expect(() => sweepSettings('', true, 'seed', '42, nope', 1)).toThrow('finite numbers');
    expect(sweepSettings('{"steps":[1,2]}', false, 'seed', '', 1)).toEqual({ steps: [1, 2] });
    expect(sweepSettings('', false, 'seed', '42', 1)).toEqual({});
  });

  it('lists an image’s details and the comparison rules', () => {
    expect(factsOf(state().assets[0]).map(([key]) => key)).toEqual(['Model', 'Seed', 'Size', 'Steps', 'Sampler', 'Scheduler', 'Prompt']);
    const sweep = { id: 'j', settings: { request: { n: 2 }, sweep: { seed: [1, 2, 3] } } };
    expect(total(sweep)).toBe(6);
    expect(comparable(sweep)).toBe(true);
    expect(comparable({ ...sweep, id: 'quiet_1' })).toBe(false);
    expect(axes(null, [{ line: 0, state: 'done', seed: 1 }, { line: 1, state: 'done', seed: 2 }])).toEqual(['seed']);
    expect(summary([{ line: 0, state: 'done' }, { line: 1, state: 'failed' }])).toBe('1 of 2 done · 1 failed');
  });

  it('opens the first model with its defaults and keeps each model’s draft', async () => {
    serve({ '/mirrorwall-api/state': state() }, '/chat/images');
    show(ImageStudio);
    const model = await screen.findByLabelText('Image model') as HTMLSelectElement;
    await waitFor(() => expect(model.value).toBe('sketch'));
    const prompt = document.getElementById('mw-prompt') as HTMLTextAreaElement;
    fireEvent.change(prompt, { target: { value: 'A sketch draft' } });
    expect((document.getElementById('mw-cfg-wrap') as HTMLElement).hidden).toBe(false);
    fireEvent.change(model, { target: { value: 'flux' } });
    await waitFor(() => expect(prompt.value).toBe(''));
    expect((document.getElementById('mw-negative-wrap') as HTMLElement).hidden).toBe(true);
    fireEvent.change(model, { target: { value: 'sketch' } });
    await waitFor(() => expect(prompt.value).toBe('A sketch draft'));
    expect(document.getElementById('mw-image-info')?.textContent).toBe('512 × 320 · seed 42');
  });

  it('shows a refusal of the state until a read succeeds', async () => {
    serve({ '/mirrorwall-api/state': 503 }, '/chat/images');
    show(ImageStudio);
    await waitFor(() => expect((document.getElementById('mw-message') as HTMLElement).hidden).toBe(false));
  });
});
