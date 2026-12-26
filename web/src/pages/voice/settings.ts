/**
 * Voice chat's choices for one call and their rules: which speech engine, models and voices apply,
 * which languages the chosen speech models support, and the session request the gateway receives.
 * Pure functions over `GET /voice/browser/config` and the page's choices.
 */

/** A named choice the gateway offers. */
export interface Named { id: string; name: string; disabled?: boolean }
/** A speech engine profile: CPU voices, or audio models (`speech: 'audiocpp'`). */
export interface Profile {
  id: string; speech?: string; model?: string; speaker?: number | string; recognition_model?: string; synthesis_model?: string;
  modes?: string[]; language?: string;
}
/** An audio model the person may use in a call. */
export interface AudioModel {
  id: string; name?: string; kind: string; languages?: string[]; voices?: (Named | string)[]; default_voice?: string;
}
/** `GET /voice/browser/config`: what the gateway offers this person. */
export interface Configuration {
  modes: string[]; default_profile?: string; cloned_profile?: string; profiles: Profile[];
  models?: (Named | string)[]; voices?: Named[]; languages?: Named[]; speakers?: { id: string | number; name?: string }[];
  audio_models?: AudioModel[]; synthesis_models?: (Named | string)[]; recognition_models?: (Named | string)[];
  configuration_error?: string | null;
}
/** What the person chose; `chosen` names the speech models picked by hand, `speakers` each model's voice. */
export interface Settings {
  mode: string; profile: string; model: string; modelChosen: boolean; synthesis: string; recognition: string; chosen: string[];
  speakers: Record<string, string>; voice: string; speed: string; length: string; pause: string;
  microphone: string; gain: number; volume: number; instructions: string; record: boolean; echo: boolean;
  listen: string; response: string; translate: boolean;
}
/** One message of the transcript. */
export interface Row { id: number; who: 'You' | 'Assistant'; text: string; turn: number; language: string; time: string; status: string }

/** Speaking speeds offered for a call. */
export const SPEEDS: Named[] = [0.5, 0.75, 1, 1.25, 1.5, 2].map((value) => ({ id: String(value), name: `${value}×` }));
/** Reply lengths offered for a call, in output tokens. */
export const LENGTHS: Named[] = [
  { id: '64', name: 'Brief · 64 tokens' }, { id: '128', name: 'Standard · 128 tokens' }, { id: '256', name: 'Longer · 256 tokens' }, { id: '512', name: 'Detailed · 512 tokens' },
];
/** The call panel's headline and hint for each state. */
export const HEADLINES: Record<string, [string, string]> = {
  listening: ['You have the floor.', 'Speak naturally. You can interrupt a reply.'],
  thinking: ['A moment to think.', 'Your words are complete. The model is preparing a reply.'],
  speaking: ['A voice on the other side.', 'Follow the reply in the transcript.'],
  disconnected: ['A good place to pause.', 'Your transcript stays here. Start another conversation when you are ready.'],
  connecting: ['Getting connected.', 'Preparing your microphone and selected models.'],
};

/** A choice as the gateway gives it: a bare id, or an id (perhaps a number) with an optional name. */
type Offered = string | { id: string | number; name?: string; disabled?: boolean };
const named = (value: Offered): Named =>
  (typeof value === 'string' ? { id: value, name: value } : { id: String(value.id), name: value.name ?? String(value.id), disabled: value.disabled });
const has = (choices: Named[], value: string | undefined) => value !== undefined && choices.some((one) => one.id === value && !one.disabled);
/** The first of the wanted values that is a choice, else the first choice. */
const first = (choices: Named[], ...wanted: (string | undefined)[]) => wanted.find((value) => has(choices, value)) ?? choices.find((one) => !one.disabled)?.id ?? '';

/** What the call will use, as the page shows it: each choice list and its current value. */
export interface View {
  profile: Profile; profileChoices: Named[]; audio: boolean;
  modelChoices: Named[]; model: string;
  synthesisChoices: Named[]; synthesis: string; recognitionChoices: Named[]; recognition: string; synthesisModel?: AudioModel;
  cloned: boolean; speakerKey: string; speakerChoices: Named[]; speaker: string; speakerName: string; voice: string;
  listenChoices: Named[]; listen: string; response: string; languages: Named[];
}

/** The speech engines a conversation mode may use, the others greyed out. */
const profileChoices = (configuration: Configuration, mode: string): Named[] => configuration.profiles.map((profile) => ({
  id: profile.id, name: profile.speech === 'audiocpp' ? `Audio models · ${profile.id}` : `CPU voices · ${profile.id}`,
  disabled: !(profile.modes ?? ['direct']).includes(mode),
}));

/** The choices after loading the configuration or changing mode: a usable mode and speech engine. */
export function chooseProfile(settings: Settings, configuration: Configuration, savedVoice: boolean): Settings {
  const modes = ['direct', 'hermes'].filter((mode) => configuration.modes.includes(mode));
  const mode = modes.includes(settings.mode) ? settings.mode : modes[0] ?? settings.mode;
  const wanted = settings.profile || (savedVoice && configuration.cloned_profile ? configuration.cloned_profile : configuration.default_profile);
  return { ...settings, mode, profile: first(profileChoices(configuration, mode), wanted) };
}

/** What the call will use for the current choices. */
export function engine(configuration: Configuration, settings: Settings): View {
  const choices = profileChoices(configuration, settings.mode);
  const profile = configuration.profiles.find((one) => one.id === first(choices, settings.profile)) ?? { id: '' };
  const audio = profile.speech === 'audiocpp';
  const models = configuration.audio_models ?? [];
  const speech = models.filter((one) => ['speech', 'clone'].includes(one.kind));
  const recognising = models.filter((one) => one.kind === 'transcription');
  const modelChoices = (configuration.models ?? []).map(named);
  const synthesisChoices = audio ? (speech.length ? speech : configuration.synthesis_models ?? []).map(named) : [{ id: 'cpu', name: 'Configured CPU speech' }];
  const recognitionChoices = audio ? (recognising.length ? recognising : configuration.recognition_models ?? []).map(named) : [{ id: 'cpu', name: 'Configured CPU recognition' }];
  const synthesis = first(synthesisChoices, settings.chosen.includes('synthesis') ? settings.synthesis : undefined, profile.synthesis_model);
  const recognition = first(recognitionChoices, settings.chosen.includes('recognition') ? settings.recognition : undefined, profile.recognition_model);
  const synthesisModel = speech.find((one) => one.id === synthesis);
  const cloned = audio && (!synthesisModel || synthesisModel.kind === 'clone');
  const speakerKey = audio ? synthesis : 'cpu';
  const speakerChoices = [{ id: '', name: 'Default voice' }, ...((audio ? synthesisModel?.voices ?? [] : configuration.speakers ?? []).map(named))];
  const speaker = first(speakerChoices, settings.speakers[speakerKey], String((audio ? synthesisModel?.default_voice : profile.speaker) ?? ''));
  const languages = configuration.languages ?? [{ id: 'en', name: 'English' }];
  const listenChoices = audio ? [{ id: '', name: 'Auto-detect' }, ...languages] : languages;
  const listen = first(listenChoices, settings.listen || undefined, profile.language || 'en');
  return {
    profile, profileChoices: choices, audio, modelChoices, model: first(modelChoices, settings.modelChosen ? settings.model : undefined, profile.model),
    synthesisChoices, synthesis, recognitionChoices, recognition, synthesisModel, cloned, speakerKey, speakerChoices, speaker,
    speakerName: speakerChoices.find((one) => one.id === speaker)?.name || 'Default voice',
    voice: first((configuration.voices ?? []).map(named), settings.voice), listenChoices, listen,
    response: settings.translate ? (has([{ id: '', name: '' }, ...languages], settings.response) ? settings.response : 'en') : listen, languages,
  };
}

/** A choice the call cannot start without, or ''. */
export function missingChoice(settings: Settings, view: View): string {
  const direct = settings.mode === 'direct';
  if (!view.profile.id) return 'No speech engine is available. Check System → Voice.';
  if (direct && !view.model) return 'No permitted conversation model is available. Check Models and your account access.';
  if (view.audio && (!view.synthesis || !view.recognition)) return 'Choose available recognition and speech models.';
  if (view.audio && (!view.synthesisModel || view.synthesisModel.kind === 'clone') && !view.voice) {
    return 'Choose a saved voice from your audio library, or select a model with built-in voices.';
  }
  return '';
}

/** A language the chosen speech models cannot hear or say, or ''. */
export function languageIssue(configuration: Configuration, settings: Settings, view: View): string {
  const models = configuration.audio_models ?? [];
  const checks: [string, string, Named[]][] = [[view.recognition, view.listen, view.listenChoices]];
  if (settings.mode === 'direct') checks.push([view.synthesis, view.response, [{ id: '', name: 'Match listening language' }, ...view.languages]]);
  for (const [model, code, choices] of checks) {
    const allowed = view.audio ? models.find((one) => one.id === model)?.languages ?? [] : ['en'];
    if (code && allowed.length && !allowed.includes(code)) {
      return `The selected speech model does not support ${choices.find((one) => one.id === code)?.name ?? code}. Choose another model or language.`;
    }
  }
  return '';
}

/** The session request for `POST /voice/browser/sessions`; throws what is missing. */
export function sessionRequest(configuration: Configuration, settings: Settings, view: View): Record<string, unknown> {
  if (!view.profile.id) throw new Error('Choose an available speech engine.');
  const options: Record<string, unknown> = { speed: Number(settings.speed) };
  if (settings.mode === 'direct') {
    if (!view.model) throw new Error('Choose an available conversation model.');
    options.model = view.model;
    options.max_output_tokens = Number(settings.length);
    if (settings.instructions.trim()) options.system_prompt = settings.instructions.trim();
  }
  if (view.audio) {
    if ((view.cloned && !view.voice) || !view.synthesis || !view.recognition) throw new Error('Choose the speech model, recognition model and any required saved voice.');
    options.synthesis_model = view.synthesis;
    options.recognition_model = view.recognition;
    options.trailing_silence_ms = Number(settings.pause);
    if (!view.cloned && view.speaker) options.speech_voice = view.speaker;
  } else if (view.speaker) options.speaker = Number(view.speaker);
  const issue = languageIssue(configuration, settings, view);
  if (issue) throw new Error(issue);
  if (view.listen) options.language = view.listen;
  if (settings.mode === 'direct') options.response_language = view.response || 'auto';
  return { conversation_mode: settings.mode, profile: view.profile.id, options, ...(view.cloned ? { voice: view.voice, record: settings.record } : {}) };
}

/** The transcript as text: each message with its time, speaker, language and, when not complete, its state. */
export const transcriptText = (rows: Omit<Row, 'id'>[]) => rows.map((row) =>
  `[${new Date(row.time).toLocaleTimeString()}] ${row.who}${row.language ? ` (${row.language})` : ''}\n${row.text}${row.status === 'Complete' ? '' : `\n[${row.status}]`}`).join('\n\n');
