/**
 * The rules shared by Music, Sounds and Voice generation: which models a page offers, the runtime
 * options a model adds, the script and speakers of a voice request, the request a page sends, and
 * how a saved request comes back into the form. Pure functions; the page holds the state.
 */
import type { AudioModel, AudioState } from './api';

/** Which studio: music takes, sound effects or speech. */
export type StudioPage = 'music' | 'sound' | 'speech';
/** The audio kinds Voice generation offers: built-in voices, cloned voices and designed voices. */
export const SPOKEN = ['speech', 'clone', 'design'];
/** The asset kind each page lists. */
export const KIND: Record<StudioPage, string> = { music: 'take', sound: 'sound', speech: 'speech' };

/** A runtime option a model accepts beyond the fields the form already has. */
export interface ModelOption {
  name: string; type: string; default?: unknown; values?: string[]; min?: number; max?: number; description?: string;
}
/** What a model's audio profile says about it. */
export interface Profile {
  kind?: string; family?: string; modes?: string[]; lyrics?: boolean; lyrics_required?: boolean; licence?: string;
  commercial?: string; help?: string; turbo?: boolean; limits?: { max_seconds?: number; max_takes?: number };
  options?: ModelOption[]; defaults?: Record<string, unknown>;
}
/** An audio model with its profile. */
export interface StudioModel extends AudioModel { audio_profile?: Profile }
/** One spoken line of a voice request. */
export interface Line { text: string; voice_id?: string; voice?: string; instructions?: string }
/** A generation request, as sent and as saved with its take. */
export interface Request {
  model?: string; prompt?: string; mode?: string; duration?: number; n?: number; seed?: number; lyrics?: string;
  instrumental?: boolean; repaint_start?: number; repaint_end?: number; loop?: boolean; options?: Record<string, unknown>;
  script?: Line[]; lines?: Line[]; gap?: number;
}
/** A request with the source recording it edits. */
export interface Saved { request: Request; source?: string | null }
/** A saved take, sound or recording. */
export interface Take {
  id: string; filename: string; kind: string; seconds: number; rate?: number; channels?: number; created: number;
  mine?: boolean; temporary?: boolean; tags?: string[]; favourite?: boolean; shared_with?: string[]; reuse?: Saved;
  metadata?: {
    model?: string; seed?: number; settings?: Request & Record<string, unknown>; metrics?: { loudness_lufs?: number | null };
    commercial?: string; licence?: string; job?: string;
  };
}
/** A generation job and how far it has come. */
export interface Job {
  id: string; model?: string; status: string; error?: string;
  request_counts?: { total?: number; completed?: number; failed?: number };
  progress?: { stage?: string; line?: number; lines?: number; error?: { message?: string } };
  settings?: Saved | Request;
}
/** A saved voice: cloned from a recording or designed. */
export interface Voice {
  id: string; name: string; mine?: boolean; description?: string; transcript?: string; consent?: boolean; asset?: string; shared_with?: string[];
}
/** `GET state?kinds=…` for a studio. */
export interface StudioState extends Omit<AudioState, 'models' | 'assets'> {
  models: StudioModel[]; assets: Take[]; voices: Voice[]; jobs: Job[]; groups: string[]; can_unlogged?: boolean;
  preferences?: Record<string, string> & { autoplay?: string | boolean };
}

/** Whether a page offers this model. */
export const ours = (page: StudioPage, row: StudioModel) =>
  (page === 'speech' ? SPOKEN.includes(row.capabilities?.audio ?? '') : row.capabilities?.audio === page);

/** Options the form already sets through its own fields. */
const MAPPED = new Set(['route', 'lyrics', 'duration_sec', 'seed', 'text', 'tags', 'style', 'prompt', 'repainting_start', 'repainting_end',
  'audio_input_kind', 'inpaint_mask_start_sec', 'inpaint_mask_end_sec', 'semantic_min_tokens', 'semantic_max_tokens', 'batch_size']);
/** The music options shown under Musical direction, with their labels. */
export const MUSICAL: Record<string, string> = { bpm: 'Tempo (BPM)', keyscale: 'Key', timesignature: 'Time signature', language: 'Vocal language' };

/** One option field: its label, the value used when left empty, and its limits. */
export interface OptionField {
  option: ModelOption; label: string; configured: unknown; musical: boolean; disabled: boolean; max?: number; title: string;
}

/** The option fields a model adds to the form. */
export function optionFields(page: StudioPage, profile: Profile): OptionField[] {
  return (profile.options ?? []).filter((row) => !MAPPED.has(row.name)).map((option) => {
    const configured = profile.defaults?.[option.name] ?? profile.defaults?.[`${profile.family}.${option.name}`] ?? option.default;
    const turboSteps = profile.turbo && option.name === 'num_inference_steps';
    const noGuidance = Boolean(profile.turbo && option.name === 'guidance_scale');
    return {
      option, configured, label: MUSICAL[option.name] ?? option.name.replaceAll('_', ' '), musical: page === 'music' && option.name in MUSICAL,
      disabled: noGuidance, max: turboSteps ? Math.min(option.max ?? 8, 8) : option.max,
      title: noGuidance ? 'Diffusion guidance has no effect on this Turbo profile.' : option.description ?? '',
    };
  });
}

/** An option value as its field shows it: a list one item per line. */
export const optionText = (value: unknown) => (Array.isArray(value) ? value.join('\n') : String(value ?? ''));

/** The options a request sends: only the fields filled in, each as its type. */
export function optionValues(fields: OptionField[], values: Record<string, string>): Record<string, unknown> {
  const options: Record<string, unknown> = {};
  for (const field of fields) {
    const text = values[field.option.name] ?? '';
    if (field.disabled || text === '') continue;
    const type = field.option.type;
    if (type === 'string_list') {
      const items = text.split('\n').map((item) => item.trim()).filter(Boolean);
      if (items.length) options[field.option.name] = items;
    } else options[field.option.name] = type === 'bool' ? text === 'true' : type === 'int' || type === 'float' ? Number(text) : text;
  }
  return options;
}

/** The option fields filled from saved options (a family-prefixed name counts too). */
export function savedOptions(fields: OptionField[], saved: Record<string, unknown> | undefined, family?: string): Record<string, string> {
  return Object.fromEntries(fields.map((field) => [field.option.name, optionText(saved?.[field.option.name] ?? saved?.[`${family}.${field.option.name}`])]));
}

/** The speakers a script names: `Name:` at the start of a line. */
export function speakerNames(script: string): string[] {
  const names: string[] = [];
  for (const line of script.split('\n')) {
    const name = /^\s*([^:\n]{1,40}):\s*\S/.exec(line)?.[1]?.trim();
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

/** The voice fields: the default saved voice, a built-in voice name and a voice description. */
export interface VoiceFields { voice: string; preset: string; design: string }

/** What a speaker's field holds: its own choice, or the default for the model's kind. */
export function speakerValue(kind: string | undefined, choice: string | undefined, fields: VoiceFields, voices: Voice[]): string {
  if (kind === 'clone') return choice && voices.some((voice) => voice.id === choice) ? choice : fields.voice;
  return choice ?? (kind === 'design' ? fields.design : fields.preset);
}

/** The spoken lines of a script: paragraphs for one voice, or each speaker's lines with their voices. */
export function scriptLines(kind: string | undefined, script: string, speakers: Record<string, string>, fields: VoiceFields, voices: Voice[]): Line[] {
  const names = speakerNames(script);
  const lines: Line[] = [];
  const add = (raw: string, name?: string) => {
    const text = raw.trim();
    if (!text) return;
    const line: Line = { text };
    const choice = name === undefined ? undefined : speakerValue(kind, speakers[name], fields, voices);
    if (kind === 'clone') line.voice_id = choice || fields.voice;
    if (kind === 'design') line.instructions = (choice ?? fields.design).trim();
    if (kind === 'speech') {
      const voice = (choice ?? fields.preset).trim();
      if (voice) line.voice = voice;
    }
    lines.push(line);
  };
  if (!names.length) {
    for (const part of script.split(/\n\s*\n/)) add(part);
    return lines;
  }
  let current = names[0]!;
  for (const raw of script.split('\n')) {
    const match = /^\s*([^:\n]{1,40}):\s*(.*)$/.exec(raw);
    if (match && names.includes(match[1]!.trim())) {
      current = match[1]!.trim();
      add(match[2]!, current);
    } else add(raw, current);
  }
  return lines;
}

/** A saved script as the editor shows it: `Speaker N:` before each line when more than one voice speaks, and each speaker's voice. */
export function savedScript(lines: Line[]): { text: string; speakers: Record<string, string> } {
  const voiceOf = (line: Line) => line.voice_id || line.voice || line.instructions || '';
  const voices = [...new Set(lines.map(voiceOf))];
  const text = lines.map((line) => (voices.length > 1 ? `Speaker ${voices.indexOf(voiceOf(line)) + 1}: ` : '') + line.text).join('\n\n');
  return { text, speakers: voices.length > 1 ? Object.fromEntries(voices.map((voice, index) => [`Speaker ${index + 1}`, voice])) : {} };
}

/** The music and sound fields of the form, as text, plus its two switches. */
export interface Form {
  prompt: string; lyrics: string; duration: string; n: string; seed: string; mode: string; start: string; end: string;
  idea: string; helper: string; instrumental: boolean; loop: boolean; gap: string;
}
/** A new page's form. */
export const startingForm = (page: StudioPage): Form => ({
  prompt: '', lyrics: '', duration: page === 'music' ? '30' : '8', n: page === 'sound' ? '4' : '1', seed: '-1', mode: 'song',
  start: '', end: '', idea: '', helper: '', instrumental: false, loop: false, gap: '0.3',
});

/** The request a music or sound form sends: only what applies to the chosen model and mode. */
export function generationRequest(page: StudioPage, model: string, profile: Profile, form: Form, options: Record<string, unknown>): Request {
  const values: Request = {
    model, prompt: form.prompt.trim(), mode: form.mode || 'song', duration: Number(form.duration), n: Number(form.n), seed: Number(form.seed),
  };
  if (page === 'music' && profile.lyrics) {
    if (form.instrumental) values.instrumental = true;
    else if (form.lyrics.trim()) values.lyrics = form.lyrics;
  }
  if (values.mode === 'repaint') { values.repaint_start = Number(form.start); values.repaint_end = Number(form.end); }
  if (page === 'sound' && form.loop && values.mode === 'song') values.loop = true;
  if (Object.keys(options).length) values.options = options;
  if (values.mode === 'song') delete values.mode;
  return values;
}

/** What a mode asks for, under the mode choice. */
export function modeHelp(page: StudioPage, mode: string, locked: boolean): string {
  return {
    song: page === 'sound' ? 'Describe the sound, its setting and distance. Generate variations; use Seamless loop for repeating ambience.'
      : 'Describe genre, mood, instruments and vocals. Generate a few takes, then reuse your favourite seed to refine it.',
    continue: 'Use a recording as the starting point and describe how the audio should develop.',
    cover: `Choose source audio and describe the new style.${locked ? ' The source sets the track length.' : ''}`,
    repaint: `Choose source audio and the time range to replace.${locked ? ' The rest of the track keeps its length.' : ''}`,
  }[mode] ?? '';
}

/** A mode's name in the Mode choice. */
export const modeName = (page: StudioPage, mode: string) =>
  ({ song: page === 'music' ? 'Song' : 'Sound', continue: 'Continue a track', cover: 'Cover / restyle', repaint: 'Repaint a range' }[mode] ?? mode);

/** A length as m:ss. */
export const clock = (value?: number) => {
  const whole = Math.round(value || 0);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};

/** What a take is called: its prompt, its script or its file name. */
export const takeWords = (row: Take) =>
  row.metadata?.settings?.prompt || row.metadata?.settings?.lines?.map((line) => line.text).join(' ') || row.filename;

/** A take's facts in the library: model, seed, mode, when and whether it was shared. */
export function takeFacts(row: Take): string {
  const mode = row.metadata?.settings?.mode;
  return [row.metadata?.model ?? '', row.metadata?.seed !== undefined ? `seed ${row.metadata.seed}` : '', mode && mode !== 'song' ? mode : '',
    new Date(row.created * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
    row.mine ? '' : 'shared'].filter(Boolean).join(' · ');
}

/** The loaded takes in the chosen order. */
export function ordered(rows: Take[], order: string): Take[] {
  const sorted = [...rows];
  if (order === 'name') sorted.sort((a, b) => takeWords(a).localeCompare(takeWords(b)));
  else if (order === 'seed') sorted.sort((a, b) => (a.metadata?.seed ?? Infinity) - (b.metadata?.seed ?? Infinity));
  else sorted.sort((a, b) => b.created - a.created || b.id.localeCompare(a.id));
  return sorted;
}

/** The selected take's facts under its title, saying when the model returned another length than asked. */
export function takeInfo(row: Take): string {
  const measured = row.metadata?.metrics ?? {};
  const asked = Number(row.metadata?.settings?.duration);
  return [clock(row.seconds), row.rate ? `${row.rate / 1000} kHz` : '', row.channels === 2 ? 'stereo' : row.channels ? `${row.channels} ch` : '',
    measured.loudness_lufs != null ? `${measured.loudness_lufs} LUFS` : '', row.metadata?.seed !== undefined ? `seed ${row.metadata.seed}` : '', row.metadata?.model ?? '',
    asked > 0 && row.seconds > 0 && Math.abs(asked - row.seconds) >= 0.5 ? `asked for ${asked} s; the model returned ${row.seconds.toFixed(1)} s` : '']
    .filter(Boolean).join(' · ');
}

/** The statuses of a job that is still running. */
export const ACTIVE = ['in_progress', 'validating', 'cancelling'];

/** A job's status line in the queue, with whether it failed. */
export function jobLine(row: Job): { text: string; failed: boolean } {
  const counts = row.request_counts ?? {};
  const active = ACTIVE.includes(row.status);
  const failed = row.status === 'failed' || (row.status === 'completed' && Boolean(counts.failed) && !counts.completed);
  const stage = active ? row.progress?.stage : undefined;
  const status = failed ? 'Failed' : row.status === 'completed' && counts.failed ? 'Completed with errors' : row.status.replaceAll('_', ' ');
  const progress = row.progress?.lines ? `line ${(row.progress.line ?? 0) + 1}/${row.progress.lines}` : '';
  const reason = row.error || row.progress?.error?.message || (failed ? 'No detailed error was retained.' : '');
  return {
    failed,
    text: [status, stage && stage !== row.status ? stage : '', active ? progress : '', counts.total ? `${counts.completed || 0}/${counts.total} finished` : '', reason]
      .filter(Boolean).join(' · '),
  };
}

/** A job's saved request, whichever shape it was kept in. */
export const savedRequest = (row: Job): Saved | null =>
  (row.settings ? ('request' in row.settings && row.settings.request ? row.settings as Saved : { request: row.settings as Request }) : null);

/** The settings a take was made with, for Reuse settings. */
export const takeRequest = (row: Take): Saved =>
  row.reuse ?? { request: { ...row.metadata?.settings, model: row.metadata?.model, seed: row.metadata?.seed } };

/** The script examples Voice generation offers. */
export const EXAMPLES: Record<string, string> = {
  narration: 'Some ideas start with a little space. A quiet room. An open window. A moment to hear yourself think.\n\nMake room for what comes next.',
  dialogue: 'Maya: What if we started with something simple?\nAlex: A little space. A clear idea.\nMaya: And a voice that makes it feel human.\nAlex: That sounds like a good place to begin.',
  announcement: 'Welcome to the next chapter. Your workspace is ready. Take a breath, settle in, and make something that matters.',
};

/** A script's length and roughly how long it takes to say. */
export function scriptCount(text: string): { count: string; estimate: string } {
  const words = (text.trim().match(/\S+/g) ?? []).length;
  return {
    count: `${text.length.toLocaleString()} / 20,000 characters · ${words} words`,
    estimate: words ? `~${Math.max(1, Math.round(words / 2.5))}s at 150 words/min` : 'Add some words to begin',
  };
}

/** The script with one more `Speaker N:` line, numbered after the speakers it already has. */
export function withSpeaker(script: string): string {
  const names = new Set([...script.matchAll(/^\s*([^:\n]{1,40}):/gm)].map((match) => match[1]!.trim()));
  let number = 1;
  while (names.has(`Speaker ${number}`)) number++;
  return `${script}${script ? '\n' : ''}Speaker ${number}: Your next line.`;
}

/** The starter prompts above the Style or Sound field: name, prompt and whether it is instrumental. */
export const STARTERS: Record<'music' | 'sound', [string, string, boolean][]> = {
  music: [
    ['Night drive', 'Dreamy synth-pop, warm analogue pads, rounded bass, crisp drums, intimate vocals, 120 bpm. A quiet verse opening into a luminous chorus.', false],
    ['Soft focus', 'Instrumental ambient piano, soft felt keys, warm tape texture, slow unfolding strings, spacious and reflective, no drums.', true],
    ['Indie morning', 'Bright indie folk, fingerpicked acoustic guitar, brushed drums, gentle harmonies, hopeful and unhurried, 96 bpm.', false],
  ],
  sound: [
    ['Rain', 'Rain on a tin roof, distant thunder, close perspective, steady natural ambience.', false],
    ['Room tone', 'Quiet room tone, soft ventilation, distant street noise, no voices or music.', false],
    ['Mechanical', 'A small mechanical latch clicking shut, dry close recording, a short metallic resonance.', false],
  ],
};
