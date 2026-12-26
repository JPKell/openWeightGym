import { describe, expect, it } from 'vitest';
import { pageFor } from '../routes';
import { AudioModels } from './AudioModels';
import { ModelConfiguration } from './ModelConfiguration';
import {
  audioView, derive, fileChoices, fileKey, hardwareError, initialForm, kindsOf, nameFrom, optionFields, readDefaults, settingsFor,
  type AudioRow, type Family, type World,
} from './audio-models/studio';

const kokoro: Family = { family: 'kokoro', name: 'Kokoro', kinds: ['speech'], options: { request: [{ name: 'speed', type: 'float', min: 0.25, max: 4 }] } };
const whisper: Family = { family: 'whispercpp', name: 'whisper.cpp', kinds: ['transcription'], options: {} };
const speaker: AudioRow = {
  name: 'speaker', engine: 'audiocpp', gpus: ['A'], order: 30, flags: { model: '/audio/atlas/speaker/speaker.gguf', 'ctx-size': 0 },
  audiocpp: { family: 'kokoro', kind: 'speech', path: '/audio/atlas/speaker/speaker.gguf', host_ram_mib: 8192, files: ['tokens.bin'],
    defaults: { speed: 1, future_option: 4 }, session_options: {}, limits: { max_seconds: 600, max_takes: 8, max_text_chars: 20000, max_audio_mib: 32, future_limit: 7 } },
};
const world = (more: Partial<World> = {}): World => ({
  computeNodes: [{ name: 'atlas' }, { name: 'scout' }], kinds: kindsOf({ audio: true, speech: true }), failures: [],
  inventories: { atlas: { models: [speaker], cards: ['A', 'B'], catalogue: { families: [kokoro, whisper] } }, scout: { models: [], cards: [], catalogue: { families: [kokoro, whisper] } } },
  fileNodes: [
    { name: 'atlas', files: [{ path: '/audio/atlas/speaker/speaker.gguf', facts: { what: 'audio', family: 'kokoro' } }, { path: '/audio/atlas/speaker/tokens.bin', facts: {} },
      { path: '/models/llm/llm.gguf', facts: { what: 'model', architecture: 'qwen3' } }, { path: '/audio/atlas/moving.gguf', moving: true, facts: { what: 'audio' } }] },
    { name: 'vault', files: [{ path: '/storage/voice.gguf', facts: { what: 'audio', family: 'kokoro' } }, { path: '/storage/ggml-base.bin', facts: { what: 'audio', family: 'whispercpp', kinds: ['transcription'] } }] },
  ],
  ...more,
});

describe('Audio models', () => {
  it('is a React page of its own, not a model called audio', () => {
    expect(pageFor('/models/audio')).toBe(AudioModels);
    expect(pageFor('/models/audio-book')).toBe(ModelConfiguration);
  });

  it('offers the tasks Platform services allow', () => {
    expect(Object.keys(kindsOf({ audio: false, speech: true }))).not.toContain('music');
    expect(Object.keys(kindsOf({ audio: true, speech: false }))).toEqual(['music', 'sound']);
  });

  it('lists audio files in storage, never moving files or other models', () => {
    const paths = fileChoices(world(), null, 'atlas').map((file) => file.path);
    // A file under an audio folder counts as one, so the package's tokens.bin is offered too.
    expect(paths).toEqual(['/audio/atlas/speaker/speaker.gguf', '/audio/atlas/speaker/tokens.bin', '/storage/voice.gguf', '/storage/ggml-base.bin']);
    expect(nameFrom('/storage/My Voice.v2.gguf')).toBe('my-voice.v2');
  });

  it('offers whisper.cpp only for a native .bin file, and a file’s own family alone', () => {
    const known = world();
    const form = { ...initialForm(known, 'atlas', null, ['atlas']), file: fileKey({ machine: 'vault', path: '/storage/voice.gguf' }) };
    expect(derive(known, 'atlas', null, form).familyChoices.map((one) => one.family)).toEqual(['kokoro']);
    const bin = { ...form, file: fileKey({ machine: 'vault', path: '/storage/ggml-base.bin' }) };
    expect(derive(known, 'atlas', null, bin).familyChoices.map((one) => one.family)).toEqual(['whispercpp']);
  });

  it('keeps labelled options apart from the other defaults, and reads them back typed', () => {
    const fields = optionFields(kokoro, { speed: 1.5, future_option: 4 });
    expect(fields.options).toEqual({ speed: '1.5' });
    expect(fields.defaults).toBe('{\n  "future_option": 4\n}');
    const form = { ...initialForm(world(), 'atlas', null, ['atlas']), ...fields };
    expect(readDefaults(form, kokoro)).toEqual({ speed: 1.5, future_option: 4 });
    expect(() => readDefaults({ ...form, defaults: '{"speed": 2}' }, kokoro)).toThrow('Use the labelled field for speed.');
  });

  it('saves an installed model’s envelope, keeping keys it does not show', () => {
    const known = world();
    const form = initialForm(known, 'atlas', speaker, ['atlas']);
    expect(form.mode).toBe('pin');
    const { settings, source } = settingsFor(known, 'atlas', speaker, { ...form, mode: 'cpu', options: { speed: '1.25' } });
    expect(source).toBe('atlas');
    expect(settings).toMatchObject({ engine: 'audiocpp', gpus: 0, order: 30, flags: { model: '/audio/atlas/speaker/speaker.gguf' } });
    expect((settings.audiocpp as { defaults: unknown; limits: { future_limit: number }; files: string[] })).toMatchObject({ defaults: { speed: 1.25, future_option: 4 }, limits: { future_limit: 7 }, files: ['tokens.bin'] });
  });

  it('refuses bad Advanced JSON, and options whisper.cpp does not take', () => {
    const known = world();
    const form = initialForm(known, 'atlas', speaker, ['atlas']);
    expect(() => settingsFor(known, 'atlas', speaker, { ...form, session: '{unfinished' })).toThrow(/Advanced JSON/);
    const row = audioView({ name: 'whisper', engine: 'whispercpp', flags: { model: '/storage/ggml-base.bin' }, whispercpp: { threads: 6 } } as unknown as AudioRow);
    expect(row.audiocpp).toMatchObject({ family: 'whispercpp', kind: 'transcription', host_ram_mib: 8192 });
    const fresh = { ...initialForm(known, 'atlas', null, ['atlas']), file: fileKey({ machine: 'vault', path: '/storage/ggml-base.bin' }), family: 'whispercpp', kind: 'transcription', root: '/storage', name: 'w' };
    expect(settingsFor(known, 'atlas', null, fresh).settings).toMatchObject({ engine: 'whispercpp', whispercpp: { max_seconds: 600 } });
    expect(() => settingsFor(known, 'atlas', null, { ...fresh, session: '{"x": 1}' })).toThrow('Whisper profiles use no session options');
  });

  it('says which destinations lack the GPUs chosen', () => {
    const known = world();
    const form = initialForm(known, 'atlas', null, ['atlas', 'scout']);
    expect(hardwareError(known, null, { ...form, mode: 'auto' })).toContain('Incompatible nodes: scout');
    expect(hardwareError(known, null, { ...form, mode: 'cpu' })).toBe('');
  });
});
