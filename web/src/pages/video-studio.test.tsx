import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pageFor } from '../routes';
import { serve, show } from '../test/serve';
import { VideoStudio } from './VideoStudio';
import { effectiveFrames, requestBody, startingDraft, statusLine, type VideoModel } from './video/api';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); });

const wan = (id: string, more: Record<string, unknown> = {}): VideoModel => ({
  id, video_workflow: {
    family: 'wan2.1', defaults: { width: 832, height: 480, seconds: 5, fps: 16, steps: 20, seed: -1, guidance: 6, sampler: 'euler', scheduler: 'discrete' },
    loras: { motion: { scale: 0.7 } },
    runtime_capabilities: { supported_modes: ['vid_gen'], output_formats_by_mode: { vid_gen: ['webm'] }, generation_features: { lora: true, flow_shift: true, init_image: true } },
    ...more,
  },
});

describe('Video generation', () => {
  it('is the page for its address and builds the request the old form sent', () => {
    expect(pageFor('/chat/video')).toBe(VideoStudio);
    const model = wan('wan-a');
    const draft = startingDraft(model);
    expect(draft.settings.size).toBe('832x480');
    expect(draft.loras).toEqual({ motion: 0.7 });
    expect(effectiveFrames(model.video_workflow!, draft)).toBe(77);
    expect(effectiveFrames({ family: 'minimax-h3' }, { ...draft, settings: { ...draft.settings, fps: 24 } })).toBe(124);
    const body = requestBody(model, { ...draft, settings: { ...draft.settings, prompt: 'Rain' }, loras: { motion: '0.3' } }, false);
    expect(body).toMatchObject({ model: 'wan-a', prompt: 'Rain', size: '832x480', fps: 16, flow_shift: 5, loras: { motion: 0.3 }, metadata: { mode: 'text' } });
    expect(body).not.toHaveProperty('high_noise_steps');
    expect(body).not.toHaveProperty('vae_tiling');
    expect(startingDraft(model, { settings: { size: '480x832' } }).settings.size).toBe('480x832');
    expect(statusLine({ id: 'j', model: 'wan-a', status: 'queued', seconds: 2, created_at: 1, queue_position: 2 }, 10)).toBe('wan-a · Queue position 2 · Estimated 20 s');
  });

  it('keeps each model its own draft across polls and submits it', async () => {
    const asked = serve({
      '/video-api/state': { models: [wan('wan-a'), wan('wan-b')], jobs: [], can_unlogged: false, samplers: ['euler'], schedulers: ['discrete'] },
      'POST /video-api/jobs': { id: 'new' },
    }, '/chat/video');
    show(VideoStudio);
    await waitFor(() => expect((document.getElementById('video-model') as HTMLSelectElement).value).toBe('wan-a'));
    const prompt = document.getElementById('video-prompt') as HTMLTextAreaElement;
    fireEvent.change(prompt, { target: { value: 'First draft' } });
    fireEvent.change(document.getElementById('video-model')!, { target: { value: 'wan-b' } });
    expect(prompt.value).toBe('');
    fireEvent.change(document.getElementById('video-model')!, { target: { value: 'wan-a' } });
    expect(prompt.value).toBe('First draft');
    expect(screen.getByText('77 frames · 16 fps · 4.813 s effective')).toBeTruthy();
    fireEvent.click(document.getElementById('video-generate')!);
    await waitFor(() => expect(asked).toContain('POST /video-api/jobs'));
  });
});
