import { describe, expect, it } from 'vitest';
import { chooseProfile, engine, languageIssue, missingChoice, sessionRequest, transcriptText, type Configuration, type Settings } from './settings';

const configuration: Configuration = {
  modes: ['direct', 'hermes'], default_profile: 'default', cloned_profile: 'audio', models: ['small', 'large'],
  voices: [{ id: 'narrator', name: 'Narrator' }], languages: [{ id: 'en', name: 'English' }, { id: 'es', name: 'Spanish' }, { id: 'ja', name: 'Japanese' }],
  speakers: [{ id: 3, name: 'Heart' }],
  profiles: [
    { id: 'default', model: 'small', speaker: 3, modes: ['direct', 'hermes'] },
    { id: 'audio', speech: 'audiocpp', model: 'small', recognition_model: 'asr', synthesis_model: 'tts', modes: ['direct'] },
  ],
  audio_models: [
    { id: 'asr', kind: 'transcription', languages: ['en', 'es', 'ja'] },
    { id: 'tts', kind: 'speech', languages: ['en', 'es'], voices: ['Ryan', 'Vivian'] },
    { id: 'clone', kind: 'clone', voices: [], languages: [] },
  ],
};

const settings = (more: Partial<Settings> = {}): Settings => ({
  mode: 'direct', profile: '', model: '', modelChosen: false, synthesis: '', recognition: '', chosen: [], speakers: {},
  voice: '', speed: '1', length: '128', pause: '700', microphone: '', gain: 1, volume: 1, instructions: '', record: false, echo: true,
  listen: '', response: '', translate: false, ...more,
});

describe('voice chat settings', () => {
  it('starts on the default profile, or the cloned one when a saved voice is wanted, and keeps a usable mode', () => {
    expect(chooseProfile(settings(), configuration, false).profile).toBe('default');
    expect(chooseProfile(settings(), configuration, true).profile).toBe('audio');
    // Hermes may not use the audio-model engine: the first engine it may use is chosen.
    expect(chooseProfile(settings({ mode: 'hermes', profile: 'audio' }), configuration, false).profile).toBe('default');
    expect(chooseProfile(settings({ mode: 'other' }), configuration, false).mode).toBe('direct');
  });

  it('sends a CPU voice call with its speaker and the profile model', () => {
    const chosen = settings({ profile: 'default' });
    const view = engine(configuration, chosen);
    expect(view.audio).toBe(false);
    expect(view.speakerName).toBe('Heart');
    expect(sessionRequest(configuration, chosen, view)).toEqual({ conversation_mode: 'direct', profile: 'default',
      options: { speed: 1, model: 'small', max_output_tokens: 128, speaker: 3, language: 'en', response_language: 'en' } });
  });

  it('keeps each speech model\'s voice and sends audio-model options with the languages', () => {
    const chosen = settings({ profile: 'audio', speakers: { tts: 'Vivian' }, listen: 'es', translate: true, response: 'en', instructions: '  Be brief. ' });
    const view = engine(configuration, chosen);
    expect([view.synthesis, view.recognition, view.speaker, view.cloned]).toEqual(['tts', 'asr', 'Vivian', false]);
    expect(sessionRequest(configuration, chosen, view)).toEqual({ conversation_mode: 'direct', profile: 'audio', options: {
      speed: 1, model: 'small', max_output_tokens: 128, system_prompt: 'Be brief.', synthesis_model: 'tts', recognition_model: 'asr',
      trailing_silence_ms: 700, speech_voice: 'Vivian', language: 'es', response_language: 'en' } });
  });

  it('asks for a saved voice with a cloning model and sends it with the record choice', () => {
    const bare = settings({ profile: 'audio', synthesis: 'clone', chosen: ['synthesis'] });
    const view = engine({ ...configuration, voices: [] }, bare);
    expect(view.cloned).toBe(true);
    expect(missingChoice(bare, view)).toMatch(/saved voice/);
    const chosen = { ...bare, voice: 'narrator', record: true };
    const request = sessionRequest(configuration, chosen, engine(configuration, chosen));
    expect(request).toMatchObject({ voice: 'narrator', record: true });
    expect((request.options as Record<string, unknown>).speech_voice).toBeUndefined();
  });

  it('refuses languages the chosen models cannot hear or say, and no model at all', () => {
    const cpu = settings({ profile: 'default', listen: 'es' });
    expect(languageIssue(configuration, cpu, engine(configuration, cpu))).toMatch(/does not support Spanish/);
    const reply = settings({ profile: 'audio', translate: true, response: 'ja' });
    expect(() => sessionRequest(configuration, reply, engine(configuration, reply))).toThrow(/does not support Japanese/);
    // Hermes speaks with its own voice: the reply language is not checked.
    const hermes = settings({ mode: 'hermes', profile: 'default' });
    expect(languageIssue(configuration, hermes, engine(configuration, hermes))).toBe('');
    const none = settings({ profile: 'default' });
    expect(missingChoice(none, engine({ ...configuration, models: [] }, none))).toMatch(/No permitted conversation model/);
  });

  it('writes the transcript with speaker, language and unfinished states', () => {
    const text = transcriptText([
      { who: 'You', text: 'Hola', turn: 1, language: 'es', time: '2026-12-26T10:00:00Z', status: 'Complete' },
      { who: 'Assistant', text: 'Hello', turn: 1, language: 'en', time: '2026-12-26T10:00:02Z', status: 'Interrupted' },
    ]);
    expect(text).toContain('You (es)\nHola');
    expect(text).toContain('Assistant (en)\nHello\n[Interrupted]');
  });
});
