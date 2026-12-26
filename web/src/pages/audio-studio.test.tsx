import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pageFor } from '../routes';
import { serve, show } from '../test/serve';
import { Music, Sounds, Speech } from './AudioStudio';
import { generationRequest, optionFields, optionValues, savedScript, scriptLines, speakerNames, startingForm, withSpeaker } from './audio/studio';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); });

const voices = [{ id: 'one', name: 'Juniper', mine: true }, { id: 'two', name: 'Ellis', mine: false }];
const fields = { voice: 'one', preset: '', design: '' };

describe('Audio studio rules', () => {
  it('are the pages for their addresses', () => {
    expect([pageFor('/chat/music'), pageFor('/chat/sounds'), pageFor('/chat/speech')]).toEqual([Music, Sounds, Speech]);
  });

  it('send only the options filled in, each as its type, and leave out what the mode does not use', () => {
    const profile = { family: 'ace_step', turbo: true, lyrics: true, options: [
      { name: 'bpm', type: 'int' }, { name: 'guidance_scale', type: 'float' }, { name: 'phonemes', type: 'string_list' }, { name: 'seed', type: 'int' }] };
    const made = optionFields('music', profile);
    expect(made.map((one) => [one.option.name, one.musical, one.disabled])).toEqual([['bpm', true, false], ['guidance_scale', false, true], ['phonemes', false, false]]);
    expect(optionValues(made, { bpm: '92', guidance_scale: '4', phonemes: 'a\n\n b ' })).toEqual({ bpm: 92, phonemes: ['a', 'b'] });
    const form = { ...startingForm('sound'), prompt: ' rain ', loop: true };
    expect(generationRequest('sound', 'sfx', {}, form, {})).toEqual({ model: 'sfx', prompt: 'rain', duration: 8, n: 4, seed: -1, loop: true });
    expect(generationRequest('sound', 'sfx', {}, { ...form, mode: 'repaint', start: '2', end: '4' }, {}))
      .toEqual({ model: 'sfx', prompt: 'rain', mode: 'repaint', duration: 8, n: 4, seed: -1, repaint_start: 2, repaint_end: 4 });
  });

  it('give each named speaker its voice and bring a saved script back with its speakers', () => {
    const script = 'Maya: Hello\nAlex: Hi\nstill Alex';
    expect(speakerNames(script)).toEqual(['Maya', 'Alex']);
    expect(scriptLines('clone', script, { Maya: 'two' }, fields, voices))
      .toEqual([{ text: 'Hello', voice_id: 'two' }, { text: 'Hi', voice_id: 'one' }, { text: 'still Alex', voice_id: 'one' }]);
    expect(scriptLines('speech', 'One.\n\nTwo.', {}, { ...fields, preset: 'aria' }, voices)).toEqual([{ text: 'One.', voice: 'aria' }, { text: 'Two.', voice: 'aria' }]);
    expect(savedScript([{ text: 'Hello', voice_id: 'one' }, { text: 'Bye', voice_id: 'two' }]))
      .toEqual({ text: 'Speaker 1: Hello\n\nSpeaker 2: Bye', speakers: { 'Speaker 1': 'one', 'Speaker 2': 'two' } });
    expect(withSpeaker('Speaker 1: Hi')).toBe('Speaker 1: Hi\nSpeaker 2: Your next line.');
  });
});

describe('Audio studio pages', () => {
  const model = { id: 'ace', capabilities: { audio: 'music' }, audio_profile: { family: 'ace_step', modes: ['song', 'repaint'], lyrics: true, options: [{ name: 'bpm', type: 'int' }] } };

  it('keeps each music model’s draft and sends the chosen settings', async () => {
    let sent: unknown = null;
    history.replaceState(null, '', '/chat/music');
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
      if (String(url).startsWith('/auth/session')) return new Response(JSON.stringify({ csrf_token: 't' }), { headers: { 'content-type': 'application/json' } });
      if (init.method === 'POST') sent = JSON.parse(String(init.body));
      return new Response(JSON.stringify(init.method === 'POST' ? { id: 'job' }
        : { models: [model, { ...model, id: 'other' }], assets: [], voices: [], jobs: [], groups: [], preferences: {} }), { headers: { 'content-type': 'application/json' } });
    }));
    show(Music);
    const prompt = await screen.findByLabelText('Style');
    await waitFor(() => expect((document.getElementById('sr-model') as HTMLSelectElement).value).toBe('ace'));
    fireEvent.change(prompt, { target: { value: 'warm synths' } });
    fireEvent.change(document.getElementById('sr-option-bpm')!, { target: { value: '96' } });
    fireEvent.change(document.getElementById('sr-model')!, { target: { value: 'other' } });
    expect((document.getElementById('sr-option-bpm') as HTMLInputElement).value).toBe('');
    fireEvent.change(document.getElementById('sr-model')!, { target: { value: 'ace' } });
    expect((document.getElementById('sr-option-bpm') as HTMLInputElement).value).toBe('96');
    fireEvent.submit(document.getElementById('sr-form')!);
    await waitFor(() => expect(sent).toEqual({ request: { model: 'ace', prompt: 'warm synths', duration: 30, n: 1, seed: -1, options: { bpm: 96 } }, temporary: false }));
  });

  it('says why speech cannot start without a saved voice', async () => {
    serve({ '/soundroom-api/state': { models: [{ id: 'clone', capabilities: { audio: 'clone' }, audio_profile: { kind: 'clone' } }], assets: [], voices: [], jobs: [], groups: [] } }, '/chat/speech');
    show(Speech);
    expect(await screen.findByText('Save a voice on the Voices tab, or choose a built-in or voice-design model.')).toBeTruthy();
    expect((document.getElementById('sr-generate') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('heading', { name: 'The listening desk' })).toBeTruthy();
  });
});
