import { Alert, Button, Card, Input, PageHeader, cn } from '@jpkell/ui';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { Labelled } from '../components/Labelled';
import { ChoicePills } from '../components/links';
import { NativeSelect } from '../components/NativeSelect';
import { audio, audioURL, base64 } from './audio/api';
import { Player } from './audio/Player';
import {
  ACTIVE, EXAMPLES, KIND, STARTERS, clock, generationRequest, jobLine, modeHelp, modeName, optionFields, optionValues, ordered, ours,
  savedOptions, savedRequest, savedScript, scriptCount, scriptLines, speakerNames, speakerValue, startingForm, takeFacts, takeRequest,
  takeWords, withSpeaker, type Form, type OptionField, type Profile, type Request, type StudioPage, type StudioState, type Take,
  type VoiceFields,
} from './audio/studio';
import { Voices } from './audio/Voices';

/** What the form holds for the chosen model. */
interface Studio extends VoiceFields {
  model: string; form: Form; options: Record<string, string>; speakers: Record<string, string>; source: Take | null; sourceLabel: string;
}
/** What a model keeps when another is chosen: music and sound keep the whole form, speech its voices and options. */
type Draft = Partial<Studio>;
/** The dialog: a licence warning before a download, or a choice of groups to share with. */
type Dialog =
  | { kind: 'licence'; text: string; go: () => void }
  | { kind: 'share'; title: string; chosen: string[]; save: (groups: string[]) => Promise<void>; warn: boolean };

const message = (why: unknown) => (why instanceof Error && why.message ? why.message : String(why));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const TEXT = 'w-full rounded-sm border border-border-strong bg-surface-raised px-2 py-1.5 text-text disabled:opacity-50';
const FILE = 'w-full rounded-sm border border-border-strong bg-surface-raised p-1.5 text-text';
const CHECK = 'size-4 accent-highlight';
const SECTION = 'rounded-md border border-border bg-surface p-card shadow-sm';
const NAMES: Record<StudioPage, { title: string; plural: string; one: string }> = {
  music: { title: 'Music', plural: 'takes', one: 'take' }, sound: { title: 'Sounds', plural: 'sounds', one: 'sound' },
  speech: { title: 'Voice generation', plural: 'recordings', one: 'recording' },
};

/** Music: songs and instrumentals from a style, lyrics and musical direction. */
export function Music() { return <AudioStudio page="music" />; }
/** Sounds: sound effects and ambience from a description, optionally as seamless loops. */
export function Sounds() { return <AudioStudio page="sound" />; }
/** Voice generation: a script read by one voice or a cast, and the saved voices. */
export function Speech() { return <AudioStudio page="speech" />; }

/**
 * The audio studios. Each model keeps its own unsent draft while another is chosen; a finished
 * take can be played, looped by region, reused, edited by range, tagged, shared and downloaded.
 * Jobs are polled while any runs, backing off when the service does not answer.
 * `window.soundroomRefresh()` reloads the page's state.
 */
function AudioStudio({ page }: { page: StudioPage }) {
  const names = NAMES[page];
  const speech = page === 'speech';
  const [state, setStateValue] = useState<StudioState>({ models: [], assets: [], voices: [], jobs: [], groups: [] });
  const stateRef = useRef(state);
  const [studio, setStudioValue] = useState<Studio>({
    model: '', form: startingForm(page), options: {}, speakers: {}, source: null, sourceLabel: '', voice: '', preset: '', design: '',
  });
  const studioRef = useRef(studio);
  const drafts = useRef(new Map<string, Draft>());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [retrying, setRetrying] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const [temporary, setTemporary] = useState(false);
  const [format, setFormat] = useState('wav');
  const [filterText, setFilterText] = useState('');
  const [favourites, setFavourites] = useState(false);
  const [order, setOrder] = useState('newest');
  const [next, setNext] = useState<Record<string, string> | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [tab, setTab] = useState<'studio' | 'voices'>('studio');
  const [voiceSearch, setVoiceSearch] = useState('');
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const library = useRef({ query: '', older: [] as Take[], next: null as Record<string, string> | null, filter: '', favourites: false });
  const polling = useRef(false);
  const mounted = useRef(true);
  const autoPlayed = useRef(new Set<string>());
  const openedAt = useRef(Date.now() / 1000);
  const licenceNoted = useRef(false);
  const helperSet = useRef(false);
  const audioElement = useRef<HTMLAudioElement>(null);
  const promptField = useRef<HTMLTextAreaElement>(null);
  const lyricsField = useRef<HTMLTextAreaElement>(null);
  const formElement = useRef<HTMLFormElement>(null);
  const dialogElement = useRef<HTMLDialogElement>(null);
  const keys = useRef({ studio: true, disabled: true });

  const setState = (value: StudioState) => { stateRef.current = value; setStateValue(value); };
  const setStudio = (value: Studio) => { studioRef.current = value; setStudioValue(value); };
  const fail = (why: unknown) => setError(message(why));
  const run = (action: () => unknown) => async () => { try { await action(); setError(''); } catch (why) { fail(why); } };

  const offered = state.models.filter((row) => ours(page, row));
  const profileOf = (model: string): Profile => stateRef.current.models.find((row) => row.id === model)?.audio_profile ?? {};
  const profile = profileOf(studio.model);
  const fields = optionFields(page, profile);
  const selected = state.assets.find((row) => row.id === selectedId) ?? null;
  const modes = profile.modes ?? ['song'];
  const locked = profile.family === 'ace_step' && ['cover', 'repaint'].includes(studio.form.mode);
  const available = offered.length > 0;
  const needsVoice = speech && profile.kind === 'clone' && !state.voices.length;
  const generateDisabled = !available || needsVoice || submitting;
  keys.current = { studio: tab === 'studio', disabled: generateDisabled };

  /** Cover and repaint keep an ACE-Step source's length. */
  function settle(value: Studio): Studio {
    const one = profileOf(value.model);
    const fixed = one.family === 'ace_step' && ['cover', 'repaint'].includes(value.form.mode);
    return fixed && value.source?.seconds ? { ...value, form: { ...value.form, duration: String(Math.ceil(value.source.seconds)) } } : value;
  }
  /** A valid default voice: the one chosen, the account's preferred one, or the first saved. */
  function validVoice(voice: string): string {
    const { voices, preferences } = stateRef.current;
    return [voice, preferences?.voice, voices[0]?.id].find((id) => id && voices.some((one) => one.id === id)) ?? '';
  }
  /** Keep the current model's draft and bring back the next model's. */
  function switchModel(value: Studio, model: string): Studio {
    if (value.model) {
      drafts.current.set(value.model, speech
        ? { voice: value.voice, preset: value.preset, design: value.design, options: value.options, speakers: value.speakers }
        : { form: value.form, options: value.options, source: value.source, sourceLabel: value.sourceLabel });
    }
    const draft = drafts.current.get(model);
    const one = profileOf(model);
    if (speech) {
      return {
        ...value, model, voice: validVoice(draft?.voice || stateRef.current.preferences?.voice || ''), preset: draft?.preset ?? '',
        design: draft?.design ?? '', speakers: draft?.speakers ?? {}, options: draft?.options ?? {},
      };
    }
    const kept = draft?.form ?? value.form;
    const available = one.modes ?? ['song'];
    const form = {
      ...kept, mode: draft?.form && available.includes(draft.form.mode) ? draft.form.mode : available[0] ?? 'song',
      instrumental: one.lyrics_required ? false : kept.instrumental,
    };
    return settle({
      ...value, model, form, options: draft?.options ?? {},
      source: draft ? draft.source ?? null : value.source, sourceLabel: draft ? draft.sourceLabel ?? draft.source?.filename ?? '' : value.sourceLabel,
    });
  }
  const change = (form: Partial<Form>) => setStudio(settle({ ...studioRef.current, form: { ...studioRef.current.form, ...form } }));

  /** Bring saved settings back into the form, switching to their model. */
  function apply(values: Request, sourceId?: string | null): Studio {
    let value = studioRef.current;
    if (values.model && stateRef.current.models.some((row) => row.id === values.model && ours(page, row))) {
      if (values.model !== value.model) value = switchModel(value, values.model);
    } else if (values.model) throw new Error('The original model is no longer available to you. Choose a model before reusing these settings.');
    const one = profileOf(value.model);
    const lines = values.script ?? values.lines;
    const script = lines ? savedScript(lines) : null;
    const form = { ...value.form, prompt: script ? script.text : values.prompt ?? '' };
    if (page === 'music') {
      form.lyrics = values.lyrics ?? '';
      form.instrumental = Boolean(values.instrumental) && !one.lyrics_required;
    }
    for (const name of ['duration', 'n', 'seed', 'gap'] as const) if (values[name] !== undefined) form[name] = String(values[name]);
    value = { ...value, form, options: savedOptions(optionFields(page, one), values.options, one.family) };
    let refused = '';
    if (!speech) {
      const mode = values.mode ?? 'song';
      if (!(one.modes ?? ['song']).includes(mode)) refused = 'This model no longer supports the saved mode.';
      else {
        const source = sourceId ? stateRef.current.assets.find((row) => row.id === sourceId) ?? { id: sourceId, filename: 'Saved source audio' } as Take : null;
        value = {
          ...value, source, sourceLabel: source?.filename ?? '',
          form: { ...value.form, mode, start: String(values.repaint_start ?? ''), end: String(values.repaint_end ?? ''), loop: Boolean(values.loop) },
        };
      }
    }
    if (speech && lines?.length) {
      value = {
        ...value, voice: lines[0]!.voice_id || value.voice, preset: lines[0]!.voice ?? '', design: lines[0]!.instructions ?? '', speakers: script!.speakers,
      };
      if (one.kind === 'clone' && lines.some((line) => !stateRef.current.voices.some((voice) => voice.id === line.voice_id))) {
        refused = 'A saved voice is unavailable; choose a voice for each speaker before generating.';
      }
    }
    value = settle(value);
    setStudio(value);
    if (refused) throw new Error(refused);
    return value;
  }

  const query = () => `state?kinds=${KIND[page]}${library.current.favourites ? '&favourites=1' : ''}${library.current.filter ? `&tag=${encodeURIComponent(library.current.filter)}` : ''}`;

  async function refresh() {
    const wanted = query();
    if (wanted !== library.current.query) Object.assign(library.current, { older: [], next: null, query: wanted });
    const latest = await audio<StudioState>(wanted);
    if (wanted !== query() || !mounted.current) return;
    if (!library.current.older.length) library.current.next = latest.next ?? null;
    setNext(library.current.next);
    const newest = new Set(latest.assets.map((row) => row.id));
    const previous = stateRef.current.models.filter((row) => ours(page, row)).map((row) => row.id);
    setState({ ...latest, voices: latest.voices ?? [], jobs: latest.jobs ?? [], groups: latest.groups ?? [],
      assets: [...latest.assets, ...library.current.older.filter((row) => !newest.has(row.id))] });
    const wantedModels = latest.models.filter((row) => ours(page, row)).map((row) => row.id);
    let value = studioRef.current;
    if (!helperSet.current) { helperSet.current = true; value = { ...value, form: { ...value.form, helper: latest.defaults?.lyrics || 'chat' } }; }
    if (JSON.stringify(previous) !== JSON.stringify(wantedModels) || !value.model) {
      const first = [value.model, speech ? latest.preferences?.speech_model : undefined, latest.defaults?.[page]].find((name) => name && wantedModels.includes(name));
      if (!value.model && latest.preferences?.format) setFormat(latest.preferences.format);
      const model = first ?? wantedModels[0] ?? '';
      if (model !== value.model || !wantedModels.includes(value.model)) value = switchModel(value, model);
    }
    if (speech) value = { ...value, voice: validVoice(value.voice) };
    if (value !== studioRef.current) setStudio(value);
    const fresh = stateRef.current.assets.find((row) => row.mine && row.kind === KIND[page] && row.created >= openedAt.current && !autoPlayed.current.has(row.id));
    if (fresh && latest.preferences?.autoplay && document.visibilityState === 'visible' && (audioElement.current?.paused ?? true)) {
      autoPlayed.current.add(fresh.id);
      // The player resets for the new take before it plays, as choosing it would.
      flushSync(() => setSelectedId(fresh.id));
      audioElement.current?.play().catch(() => setError('Audio is ready. Press Play to listen.'));
    }
    setSelectedId((id) => (id && stateRef.current.assets.some((row) => row.id === id) ? id : null));
    if (!polling.current && stateRef.current.jobs.some((row) => ACTIVE.includes(row.status))) void poll();
  }
  async function poll() {
    polling.current = true;
    let failures = 0;
    try {
      while (mounted.current && stateRef.current.jobs.some((row) => ACTIVE.includes(row.status))) {
        await sleep(Math.min(30000, 2000 * 2 ** failures));
        if (!mounted.current) return;
        try {
          await refresh();
          if (failures) setError('');
          failures = 0;
        } catch (why) {
          failures = Math.min(4, failures + 1);
          setError(`Audio status is unavailable; retrying automatically. ${message(why)}`);
        }
      }
    } finally { polling.current = false; }
  }

  useEffect(() => {
    mounted.current = true;
    void run(refresh)();
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    (window as unknown as { soundroomRefresh?: () => Promise<void> }).soundroomRefresh = run(refresh);
  });
  useEffect(() => () => { delete (window as unknown as { soundroomRefresh?: unknown }).soundroomRefresh; }, []);
  useEffect(() => {
    if (!speech) return undefined;
    const press = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && keys.current.studio && !keys.current.disabled) {
        event.preventDefault();
        formElement.current?.requestSubmit();
      }
    };
    document.addEventListener('keydown', press);
    return () => document.removeEventListener('keydown', press);
  }, []);
  useEffect(() => {
    const element = dialogElement.current;
    if (dialog && element && !element.open) element.showModal();
    if (!dialog && element?.open) element.close();
  }, [dialog]);

  async function generate() {
    const value = studioRef.current;
    const one = profileOf(value.model);
    const options = optionValues(optionFields(page, one), value.options);
    let request: Request;
    if (speech) {
      request = { model: value.model, script: scriptLines(one.kind, value.form.prompt, value.speakers, value, stateRef.current.voices),
        seed: Number(value.form.seed), gap: Number(value.form.gap) };
      if (Object.keys(options).length) request.options = options;
      if (!request.script!.length) throw new Error('Write something to say.');
      if (one.kind === 'clone' && request.script!.some((line) => !line.voice_id)) throw new Error('Choose a saved voice for every speaker.');
      if (one.kind === 'design' && request.script!.some((line) => !line.instructions)) throw new Error('Describe the voice for every speaker.');
    } else request = generationRequest(page, value.model, one, value.form, options);
    if (one.lyrics_required && !request.lyrics?.trim()) throw new Error('This model needs lyrics. Write lyrics or use the song-writing helper first.');
    if (request.mode && !value.source) throw new Error('Choose source audio for this mode.');
    if (request.mode === 'repaint' && (!(request.repaint_end! > request.repaint_start!) || request.repaint_start! < 0
      || (value.source?.seconds && request.repaint_end! > value.source.seconds))) throw new Error('Choose a repaint range within the source recording.');
    setSubmitting(true);
    try {
      await audio('jobs', { request, source: request.mode ? value.source!.id : undefined, temporary });
      await refresh();
    } finally { setSubmitting(false); }
  }

  function reuse(variation: boolean) {
    if (!selected) return;
    const saved = takeRequest(selected);
    apply({ ...saved.request, ...(variation ? { seed: -1, n: 1 } : {}) }, saved.source);
    if (selected.temporary) setTemporary(true);
    promptField.current?.focus();
  }
  function editRange(region: [number, number]) {
    if (!selected) return;
    const model = (profile.modes ?? []).includes('repaint') ? studio.model : selected.metadata?.model;
    const value = apply({ ...(selected.reuse?.request ?? selected.metadata?.settings), model, mode: 'repaint' }, selected.id);
    setStudio(settle({ ...value, source: selected, sourceLabel: `This take · ${clock(selected.seconds)}`,
      form: { ...value.form, start: region[0].toFixed(1), end: region[1].toFixed(1) } }));
    if (selected.temporary) setTemporary(true);
    promptField.current?.focus();
  }
  function download() {
    if (!selected) return;
    const url = `${audioURL(selected.id)}?format=${format}&download=1`;
    if (selected.metadata?.commercial === 'no' && !licenceNoted.current) {
      setDialog({ kind: 'licence', text: `This was made with ${selected.metadata?.model || 'a model'} under ${selected.metadata?.licence || 'a non-commercial licence'}. Do not use it commercially.`,
        go: () => { licenceNoted.current = true; setDialog(null); location.assign(url); } });
      return;
    }
    location.assign(url);
  }
  function share() {
    if (!selected) return;
    const take = selected;
    setDialog({ kind: 'share', title: 'Share with groups', chosen: take.shared_with ?? [], warn: take.metadata?.commercial === 'no', save: async (groups) => {
      await audio(`assets/${encodeURIComponent(take.id)}`, { groups });
      await refresh();
    } });
  }
  async function remove() {
    if (!selected) return;
    await audio(`assets/${encodeURIComponent(selected.id)}`, undefined, 'DELETE');
    library.current.older = library.current.older.filter((row) => row.id !== selected.id);
    setDialog(null);
    setSelectedId(null);
    await refresh();
  }
  async function loadOlder() {
    if (!library.current.next || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const wanted = query();
      const older = await audio<StudioState>(`${wanted}&${new URLSearchParams(library.current.next)}`);
      if (wanted !== query()) return;
      const known = new Set(stateRef.current.assets.map((row) => row.id));
      const kept = library.current.older;
      library.current.older = [...kept, ...stateRef.current.assets.filter((row) => !kept.some((old) => old.id === row.id)), ...older.assets.filter((row) => !known.has(row.id))];
      library.current.next = older.next ?? null;
      await refresh();
    } finally { setLoadingOlder(false); }
  }
  async function chooseSource(file: File) {
    setStudio({ ...studioRef.current, source: null, sourceLabel: `Checking ${file.name}…` });
    try {
      const limit = stateRef.current.upload_mib;
      if (limit && file.size > limit * 1024 * 1024) throw new Error(`Source audio is limited to ${limit} MiB.`);
      const made = await audio<Take>('assets', { b64_audio: await base64(file), filename: file.name, kind: 'reference', temporary });
      setStudio(settle({ ...studioRef.current, source: made, sourceLabel: `${file.name} · ${clock(made.seconds)}` }));
    } catch (why) {
      setStudio({ ...studioRef.current, sourceLabel: '' });
      throw why;
    }
  }
  async function write() {
    setWriting(true);
    try {
      const form = studioRef.current.form;
      const written = await audio<{ caption: string; lyrics: string }>('lyrics', { idea: form.idea, model: form.helper.trim(), duration: Number(form.duration), instrumental: form.instrumental });
      change(profileOf(studioRef.current.model).lyrics
        ? { prompt: written.caption, lyrics: written.lyrics, instrumental: !written.lyrics } : { prompt: written.caption });
    } finally { setWriting(false); }
  }
  function tag(text: string) {
    const area = lyricsField.current;
    if (!area) return;
    const before = area.value.slice(0, area.selectionStart);
    area.setRangeText(`${before && !before.endsWith('\n') ? '\n' : ''}${text}\n`, area.selectionStart, area.selectionEnd, 'end');
    change({ lyrics: area.value });
    area.focus();
  }

  const form = studio.form;
  const option = (field: OptionField) => {
    const id = `sr-option-${field.option.name}`;
    const shown = field.configured !== undefined ? ` (${String(field.configured)})` : '';
    const common = {
      id, 'data-option': field.option.name, 'data-type': field.option.type, title: field.title, disabled: field.disabled,
      value: studio.options[field.option.name] ?? '',
      onChange: (event: { target: { value: string } }) => setStudio({ ...studioRef.current, options: { ...studioRef.current.options, [field.option.name]: event.target.value } }),
    };
    let control: ReactNode;
    if (field.option.type === 'enum') control = <NativeSelect {...common} choices={[{ value: '', label: `Default${shown}` }, ...(field.option.values ?? []).map((one) => ({ value: one, label: one }))]} />;
    else if (field.option.type === 'bool') control = <NativeSelect {...common} choices={[{ value: '', label: `Default${shown}` }, { value: 'true', label: 'On' }, { value: 'false', label: 'Off' }]} />;
    else if (field.option.type === 'string_list') {
      control = <textarea {...common} rows={3} className={TEXT}
        placeholder={Array.isArray(field.configured) && field.configured.length ? field.configured.join('\n') : 'Default · one item per line'} />;
    } else {
      control = <Input {...common} type={field.option.type === 'string' ? 'text' : 'number'} step={field.option.type === 'float' ? 'any' : undefined}
        min={field.option.min} max={field.max} placeholder={field.configured !== undefined ? String(field.configured) : 'Default'} />;
    }
    return <Labelled key={field.option.name} id={id} label={<span title={field.title}>{field.label}</span>}>{control}</Labelled>;
  };
  const musical = fields.filter((field) => field.musical);
  const further = fields.filter((field) => !field.musical);
  const advanced = <div id="sr-advanced" className="flex flex-col gap-2 pt-3">{further.length ? further.map(option) : <p className="text-sm text-text-muted">This model has no further settings.</p>}</div>;
  const commercial = ({ yes: 'commercial use allowed', no: 'non-commercial only', conditional: 'commercial use has conditions' } as Record<string, string>)[profile.commercial ?? ''] ?? '';
  const licence = <p id="sr-licence" className="text-xs text-text-muted">{profile.licence ? `${profile.licence} · ${commercial}` : ''}</p>;
  const availability = !available ? `No ${page} model is available to you yet. An administrator adds one under Models → Audio models.`
    : needsVoice ? 'Save a voice on the Voices tab, or choose a built-in or voice-design model.' : '';
  const modelChoice = (
    <Labelled id="sr-model" label={speech ? 'Speech model' : page === 'music' ? 'Music model' : 'Sound model'}>
      <NativeSelect id="sr-model" name="model" required value={studio.model} onChange={(event) => setStudio(switchModel(studioRef.current, event.target.value))}
        choices={offered.map((row) => ({ value: row.id, label: row.id }))} />
    </Labelled>
  );
  const seed = (
    <Labelled id="sr-seed" label={speech ? 'Seed' : <>Seed <span className="font-normal text-text-muted">−1 for random</span></>}>
      <Input id="sr-seed" name="seed" type="number" min={-1} max={4294967295} value={form.seed} onChange={(event) => change({ seed: event.target.value })} />
    </Labelled>
  );
  const temporaryChoice = (
    <label id="sr-temporary-wrap" hidden={!state.can_unlogged} className="flex items-center gap-2 text-sm">
      <input id="sr-temporary" type="checkbox" className={CHECK} checked={temporary} onChange={(event) => setTemporary(event.target.checked)} />
      <span>{speech ? 'Temporary · do not retain history' : 'Temporary · no retained history'}</span>
    </label>
  );

  const takes = ordered(state.assets, order);
  const filtered = Boolean(library.current.filter || library.current.favourites);
  const jobs = state.jobs.filter((row) => {
    const model = state.models.find((one) => one.id === row.model);
    return !model || ours(page, model);
  }).slice(0, 8);
  const player = (
    <Player take={selected} audioRef={audioElement} canRepaint={modes.includes('repaint')} showEditRange={!speech} format={format} setFormat={setFormat} fail={fail}
      emptyTitle={state.assets.length ? 'Select audio below' : `Your ${names.plural} appear here`}
      emptyHelp={state.assets.length ? 'Choose a recording to listen, reuse its settings or make a new variation.' : 'Choose a model and describe what you want to hear.'}
      heading={speech ? null : (
        <div className="mb-4 border-b border-border pb-4">
          <h2 className="text-lg font-semibold">Listening room</h2>
          <p className="text-sm text-text-muted">Listen, select a region and refine your {names.one}.</p>
        </div>
      )}
      actions={{
        reuse: (variation) => { void run(() => reuse(variation))(); },
        editRange: (region) => { void run(() => editRange(region))(); },
        favourite: () => { void run(async () => { if (selected) { await audio(`assets/${encodeURIComponent(selected.id)}`, { favourite: !selected.favourite }); await refresh(); } })(); },
        saveTags: (tags) => { void run(async () => { if (selected) { await audio(`assets/${encodeURIComponent(selected.id)}`, { tags }); await refresh(); } })(); },
        download, share, remove: () => { void run(remove)(); },
      }} />
  );
  const filters = (
    <div className="flex flex-wrap items-center gap-2">
      <h2 className="mr-auto text-lg font-semibold">{({ music: 'Takes', sound: 'Library', speech: 'Recordings' } as const)[page]}</h2>
      <Input id="sr-filter" aria-label="Filter by tag" placeholder="Filter by tag" className="w-40" value={filterText}
        onChange={(event) => setFilterText(event.target.value)}
        onBlur={() => { if (filterText.trim() !== library.current.filter) { library.current.filter = filterText.trim(); void run(refresh)(); } }}
        onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); library.current.filter = filterText.trim(); void run(refresh)(); } }} />
      <label className="flex items-center gap-2 text-sm">
        <input id="sr-favourites" type="checkbox" className={CHECK} checked={favourites}
          onChange={(event) => { setFavourites(event.target.checked); library.current.favourites = event.target.checked; void run(refresh)(); }} />
        <span>Favourites</span>
      </label>
    </div>
  );
  const list = (
    <div id="sr-list" aria-label="Audio list" className={cn(speech ? 'flex max-h-[min(50vh,640px)] flex-col overflow-auto rounded-md border border-border'
      : 'grid max-h-[920px] gap-2 overflow-auto p-0.5 min-[761px]:grid-cols-2 min-[1251px]:grid-cols-3')}>
      {takes.map((row) => {
        const chosen = row.id === selectedId;
        return speech ? (
          <button key={row.id} type="button" aria-pressed={chosen} onClick={() => setSelectedId(row.id)}
            className={cn('flex flex-col items-start gap-0.5 border-b border-border p-3 text-left last:border-b-0 hover:bg-surface-sunken', chosen && 'border-l-4 border-l-highlight bg-highlight-soft')}>
            <span className="max-w-full truncate font-semibold">{row.favourite ? '★ ' : ''}{takeWords(row)}</span>
            <span className="text-sm text-text-muted">{[clock(row.seconds), takeFacts(row), ...(row.tags ?? [])].filter(Boolean).join(' · ')}</span>
          </button>
        ) : (
          <button key={row.id} type="button" aria-pressed={chosen} onClick={() => setSelectedId(row.id)}
            className={cn('grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-md border bg-surface p-3 text-left text-text hover:bg-surface-sunken',
              chosen ? 'border-highlight bg-highlight-soft' : 'border-border')}>
            <span className="flex flex-col gap-1 [overflow-wrap:anywhere]">
              <strong data-take-title>{takeWords(row)}</strong>
              <span data-take-description className="text-sm text-text-muted">{takeFacts(row)}</span>
              <span data-take-tags className="text-sm">{(row.tags ?? []).join(' / ')}</span>
            </span>
            <span className="flex flex-col items-end gap-1">
              <span data-take-length className="font-mono text-xs">{clock(row.seconds)}</span>
              <span data-take-star aria-hidden="true" className="text-highlight">{row.favourite ? '★' : ''}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
  const older = <Button id="sr-older" variant="secondary" className="mt-2" hidden={!next} disabled={loadingOlder} onClick={() => { void run(loadOlder)(); }}>Load older audio</Button>;
  const jobList = (
    <>
      <h2 className="mb-2 text-lg font-semibold">Jobs</h2>
      <div id="sr-jobs" className="flex flex-col gap-2">
        {jobs.map((row) => {
          const line = jobLine(row);
          const active = ACTIVE.includes(row.status);
          const saved = savedRequest(row);
          const counts = row.request_counts ?? {};
          return (
            <div key={row.id} className="flex flex-wrap items-center gap-2 rounded-md border border-border p-2">
              <span className="font-medium">{row.model ?? ''}</span>
              <span className={cn('mr-auto text-sm', line.failed ? 'text-danger' : 'text-text-muted')}>{line.text}</span>
              {['in_progress', 'validating'].includes(row.status) && (
                <Button variant="danger" onClick={run(async () => { await audio(`jobs/${encodeURIComponent(row.id)}`, { action: 'cancel' }); await refresh(); })}>Stop</Button>
              )}
              {!active && saved && <Button variant="secondary" onClick={run(() => { apply(saved.request, saved.source); promptField.current?.focus(); })}>Use settings</Button>}
              {!active && saved && (line.failed || (row.status === 'cancelled' && !counts.completed)) && (
                <Button variant="secondary" disabled={retrying === row.id} onClick={() => {
                  setRetrying(row.id);
                  void run(async () => { try { await audio('jobs', saved); await refresh(); } finally { setRetrying(null); } })();
                }}>Retry</Button>
              )}
            </div>
          );
        })}
      </div>
      {!speech && <p id="sr-jobs-empty" hidden={Boolean(jobs.length)} className="text-sm text-text-muted">Nothing in the queue.</p>}
    </>
  );
  const submit = (event: { preventDefault: () => void }) => { event.preventDefault(); void run(generate)(); };
  const messageBox = <div id="sr-message" role="alert" hidden={!error}><Alert tone="danger" title={names.title}>{error}</Alert></div>;
  const dialogBox = (
    <dialog id="sr-dialog" ref={dialogElement} onClose={() => setDialog(null)}
      className="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-md border border-border bg-surface p-card text-text shadow-lg backdrop:bg-text/40">
      <form method="dialog" className="float-right"><Button type="submit" variant="ghost" aria-label="Close">×</Button></form>
      <h2 id="sr-dialog-title" className="text-lg font-semibold">{dialog?.kind === 'licence' ? 'Non-commercial licence' : dialog?.title ?? ''}</h2>
      <div id="sr-dialog-content" className="mt-3 flex flex-col gap-2">
        {dialog?.kind === 'licence' && <><p>{dialog.text}</p><div><Button onClick={dialog.go}>I understand, download</Button></div></>}
        {dialog?.kind === 'share' && (
          <>
            {state.groups.length ? state.groups.map((group) => (
              <label key={group} className="flex items-center gap-2">
                <input type="checkbox" className={CHECK} value={group} checked={dialog.chosen.includes(group)}
                  onChange={(event) => setDialog({ ...dialog, chosen: event.target.checked ? [...dialog.chosen, group] : dialog.chosen.filter((one) => one !== group) })} />
                <span>{group}</span>
              </label>
            )) : <p className="text-text-muted">There are no groups.</p>}
            <div><Button onClick={run(async () => {
              if (dialog.warn && dialog.chosen.length) {
                setDialog({ ...dialog, warn: false });
                throw new Error('This audio is under a non-commercial licence. Press Save again to share it anyway.');
              }
              await dialog.save(dialog.chosen);
              setDialog(null);
            })}>Save</Button></div>
          </>
        )}
      </div>
    </dialog>
  );

  if (speech) {
    const kind = profile.kind;
    const spoken = speakerNames(form.prompt);
    const voices = state.voices;
    const found = voices.filter((voice) => `${voice.name} ${voice.description ?? ''}`.toLowerCase().includes(voiceSearch.trim().toLowerCase()));
    const counted = scriptCount(form.prompt);
    const voiceChoices = voices.map((voice) => ({ value: voice.id, label: voice.name + (voice.mine ? '' : ' · shared') }));
    const setVoices = (fields: Partial<VoiceFields>) => setStudio({ ...studioRef.current, ...fields });
    const replaceScript = (text: string) => { change({ prompt: text }); promptField.current?.focus(); };
    const speaker = (name: string, narrator: boolean) => {
      const label = `${name}${kind === 'design' ? ' voice description' : ' voice'}`;
      const value = narrator ? (kind === 'clone' ? studio.voice : kind === 'design' ? studio.design : studio.preset)
        : speakerValue(kind, studio.speakers[name], studio, voices);
      const set = (text: string) => {
        if (narrator) setVoices(kind === 'clone' ? { voice: text } : kind === 'design' ? { design: text } : { preset: text });
        else setStudio({ ...studioRef.current, speakers: { ...studioRef.current.speakers, [name]: text } });
      };
      const data = narrator ? { 'data-narrator': '' } : { 'data-speaker': name };
      const control = kind === 'clone'
        ? <NativeSelect {...data} aria-label={label} disabled={!voices.length} value={value} onChange={(event) => set(event.target.value)} choices={voiceChoices} />
        : kind === 'design'
          ? <textarea {...data} aria-label={label} className={TEXT} rows={2} maxLength={1000} placeholder="Describe this speaker’s voice" value={value} onChange={(event) => set(event.target.value)} />
          : <Input {...data} aria-label={label} maxLength={80} placeholder="Built-in voice name (optional)" value={value} onChange={(event) => set(event.target.value)} />;
      return (
        <div key={`${kind}-${narrator ? '' : name}`} className="flex items-start gap-3">
          <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-full bg-highlight-soft text-sm font-semibold text-highlight">{name.slice(0, 2).toUpperCase()}</span>
          <span className="flex min-w-0 grow flex-col gap-1"><strong>{name}</strong>{control}</span>
        </div>
      );
    };
    return (
      <div id="soundroom" data-mode="speech" className="flex flex-col gap-4">
        <PageHeader title="Voice generation" />
        <ChoicePills label="Voice generation modes" value={tab} onChange={setTab}
          items={[{ label: 'Generate', value: 'studio', controls: 'speech-studio', data: { tab: 'studio' } }, { label: 'Voices', value: 'voices', controls: 'speech-voices', data: { tab: 'voices' } }]} />
        {messageBox}
        <section id="speech-studio" data-panel="studio" hidden={tab !== 'studio'} aria-label="Voice generation" className="@container">
          <div className="grid items-start gap-4 [grid-template-areas:'controls'_'cast'_'editor'_'output']
            @min-[650px]:grid-cols-[minmax(0,1fr)_280px] @min-[650px]:[grid-template-areas:'cast_controls'_'editor_controls'_'output_output']
            @min-[1000px]:grid-cols-[300px_minmax(0,1fr)_300px] @min-[1000px]:[grid-template-areas:'cast_editor_controls'_'output_output_controls']">
            <form id="sr-form" ref={formElement} className="contents" onSubmit={submit}>
              <aside className="sp-cast-area min-w-0 [grid-area:cast]">
                <Card title="Cast">
                  <p className="mb-3 text-sm text-text-muted">One voice, or a whole conversation.</p>
                  <div id="sr-speakers" className="grid gap-3 @min-[650px]:@max-[999px]:grid-cols-2">
                    {spoken.length ? spoken.map((name) => speaker(name, false)) : speaker('Narrator', true)}
                  </div>
                  <Button id="add-speaker" variant="secondary" className="mt-3 w-full" onClick={() => {
                    if (form.prompt.length > 19940) { setError('Shorten the script before adding a speaker.'); return; }
                    replaceScript(withSpeaker(form.prompt));
                    setError('');
                  }}><span aria-hidden="true">+</span> Add speaker</Button>
                  <p className="mt-3 text-xs text-text-muted">Names are detected from your script. Voice choices follow the selected model.</p>
                </Card>
              </aside>
              <div className="sp-editor-area min-w-0 [grid-area:editor]">
                <Card title="Your script" className="sp-script" actions={<>
                  <label htmlFor="script-import" className="inline-flex h-control cursor-pointer items-center rounded-sm border border-border-strong px-3 text-sm font-semibold hover:bg-surface-sunken">↑ Import .txt</label>
                  <input id="script-import" type="file" accept=".txt,text/plain" className="sr-only" onChange={async (event) => {
                    const input = event.target;
                    const file = input.files?.[0];
                    if (!file) return;
                    try {
                      if (!/\.txt$/i.test(file.name) || file.size > 80000) throw new Error('Choose a UTF-8 .txt file with at most 20,000 characters.');
                      const text = await file.text();
                      if (text.length > 20000) throw new Error('The script exceeds 20,000 characters. Shorten it before importing.');
                      replaceScript(text);
                      setError('');
                    } catch (why) { fail(why); } finally { input.value = ''; }
                  }} />
                </>}>
                  <label className="mb-2 flex items-center gap-2 text-sm">Example
                    <NativeSelect id="script-example" className="w-auto" value="" onChange={(event) => { const text = EXAMPLES[event.target.value]; if (text) replaceScript(text); }}
                      choices={[{ value: '', label: 'Choose…' }, { value: 'narration', label: 'Narration' }, { value: 'dialogue', label: 'Dialogue' }, { value: 'announcement', label: 'Announcement' }]} />
                  </label>
                  <label htmlFor="sr-prompt" className="sr-only">Text or script</label>
                  <textarea ref={promptField} id="sr-prompt" name="prompt" rows={10} maxLength={20000} required placeholder="Every great recording starts with a few words…"
                    className={cn(TEXT, 'min-h-[330px] font-mono leading-loose')} value={form.prompt} onChange={(event) => change({ prompt: event.target.value })} />
                  <div className="mt-2 flex flex-wrap gap-3 text-xs text-text-muted">
                    <span id="script-count">{counted.count}</span><span id="script-estimate">{counted.estimate}</span><span className="ml-auto">Draft kept until you leave this page</span>
                  </div>
                  <div className="mt-3 flex items-center gap-3 border-t border-border pt-3 max-[650px]:flex-col max-[650px]:items-stretch">
                    <p className="sp-script-tip min-w-0 flex-1 text-sm text-text-muted">Add <code>Name:</code> before a line to give each speaker a voice.</p>
                    <Button id="sr-generate" type="submit" className="shrink-0" disabled={generateDisabled}>Generate speech <span className="hidden text-xs opacity-75 min-[1450px]:inline">⌘ / Ctrl ↵</span></Button>
                  </div>
                  <p id="sr-availability" hidden={!availability} className="mt-2 text-xs text-text-muted">{availability}</p>
                </Card>
              </div>
              <aside className="sp-controls-area min-w-0 [grid-area:controls]">
                <Card title="Voice & model">
                  <div className="flex flex-col gap-3">
                    {modelChoice}
                    {licence}
                    <div id="sr-voice-wrap" hidden={kind !== 'clone'} className="flex flex-col gap-2">
                      <div className="flex items-center justify-between"><label htmlFor="voice-search" className="text-sm font-semibold">Saved voices</label><span id="voice-count" className="text-sm text-text-muted">{voices.length} voices</span></div>
                      <Input id="voice-search" type="search" aria-label="Find a saved voice" placeholder="Find a voice…" value={voiceSearch} onChange={(event) => setVoiceSearch(event.target.value)} />
                      <div id="voice-choices" className="flex max-h-[300px] flex-col gap-1 overflow-auto p-0.5">
                        {found.map((voice) => (
                          <button key={voice.id} type="button" data-voice={voice.id} aria-pressed={voice.id === studio.voice} onClick={() => setVoices({ voice: voice.id })}
                            className={cn('flex items-center gap-2 rounded-md border p-2 text-left', voice.id === studio.voice ? 'border-highlight bg-highlight-soft' : 'border-border hover:bg-surface-sunken')}>
                            <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-full bg-surface-sunken text-xs font-semibold">{voice.name.slice(0, 2).toUpperCase()}</span>
                            <span className="flex min-w-0 flex-col"><strong>{voice.name}</strong>
                              {voice.description && <small className="text-text-muted">{voice.description}</small>}
                              <span className="text-xs text-text-muted">{voice.mine ? 'Your voice' : 'Shared with you'}</span></span>
                          </button>
                        ))}
                      </div>
                      <p id="voice-empty" hidden={Boolean(found.length) || !voices.length} className="text-xs text-text-muted">No voices match your search.</p>
                      <Labelled id="sr-voice" label="Default voice">
                        <NativeSelect id="sr-voice" value={studio.voice} onChange={(event) => setVoices({ voice: event.target.value })} choices={voiceChoices} />
                      </Labelled>
                      <p id="sr-voice-help" className="text-xs text-text-muted">{voices.length ? '' : 'Save a voice on the Voices tab first.'}</p>
                    </div>
                    <div id="sr-preset-wrap" hidden={kind !== 'speech'}>
                      <Labelled id="sr-preset" label={<>Built-in voice name <span className="font-normal text-text-muted">optional</span></>}>
                        <Input id="sr-preset" maxLength={80} placeholder="Use the model’s default" value={studio.preset} onChange={(event) => setVoices({ preset: event.target.value })} />
                      </Labelled>
                      <p className="mt-1 text-xs text-text-muted">Use a voice name supported by this model.</p>
                    </div>
                    <div id="sr-design-wrap" hidden={kind !== 'design'}>
                      <Labelled id="sr-design" label="Describe the voice">
                        <textarea id="sr-design" rows={3} maxLength={1000} className={TEXT} placeholder="Warm and calm, with a low register and an unhurried pace"
                          value={studio.design} onChange={(event) => setVoices({ design: event.target.value })} />
                      </Labelled>
                    </div>
                    <details>
                      <summary className="cursor-pointer font-semibold">Generation settings <span className="text-sm font-normal text-text-muted">Pause · seed · privacy</span></summary>
                      <div className="grid grid-cols-2 gap-3 pt-3">
                        <Labelled id="sr-gap" label="Line pause (s)">
                          <Input id="sr-gap" name="gap" type="number" min={0} max={5} step={0.05} value={form.gap} onChange={(event) => change({ gap: event.target.value })} />
                        </Labelled>
                        {seed}
                        <p className="col-span-2 text-xs text-text-muted">−1 chooses a fresh seed for each request.</p>
                        <div className="col-span-2">{temporaryChoice}</div>
                      </div>
                    </details>
                    <details><summary className="cursor-pointer font-semibold">Model settings</summary>{advanced}</details>
                  </div>
                </Card>
              </aside>
            </form>
            <section className="flex min-w-0 flex-col gap-4 [grid-area:output]" aria-label="Generated audio">
              <Card title="The listening desk">{player}</Card>
              <div>{filters}<div className="mt-3">{list}</div>{older}</div>
              <section>{jobList}</section>
            </section>
          </div>
        </section>
        <Voices shown={tab === 'voices'} uploadMib={state.upload_mib} fail={fail} done={() => setError('')} changed={run(refresh)}
          share={(title, chosen, save) => setDialog({ kind: 'share', title, chosen, save, warn: false })} />
        {dialogBox}
      </div>
    );
  }

  const one = page === 'music';
  return (
    <div id="soundroom" data-mode={page} className="flex flex-col gap-4">
      <PageHeader title={names.title} />
      {messageBox}
      <div className="grid items-start gap-5 min-[761px]:grid-cols-[minmax(260px,.8fr)_minmax(0,1.2fr)] min-[1251px]:grid-cols-[minmax(250px,.72fr)_minmax(330px,1.1fr)_minmax(380px,1.22fr)]">
        <form id="sr-form" ref={formElement} className="contents" onSubmit={submit}>
          <div className="music-settings-column flex min-w-0 flex-col gap-5">
            <div data-music-section="model" className={SECTION}>
              <div className="flex flex-col gap-2">
                {modelChoice}
                {licence}
                <p id="sr-model-help" className="text-xs text-text-muted">{(profile.help ?? '') + (profile.turbo ? ' Turbo uses at most 8 denoising steps; diffusion guidance has no effect.' : '')}</p>
                <div id="sr-mode-wrap" hidden={modes.length < 2}>
                  <Labelled id="sr-mode" label="Mode">
                    <NativeSelect id="sr-mode" name="mode" value={form.mode} onChange={(event) => change({ mode: event.target.value })} choices={modes.map((mode) => ({ value: mode, label: modeName(page, mode) }))} />
                  </Labelled>
                </div>
                <p id="sr-mode-help" className="text-xs text-text-muted">{modeHelp(page, form.mode || 'song', locked)}</p>
              </div>
            </div>
            {one && (
              <div data-music-section="musical" className={SECTION} hidden={!musical.length}>
                <fieldset id="sr-musical-wrap" hidden={!musical.length}>
                  <legend className="mb-2 font-semibold">Musical direction <span className="font-normal text-text-muted">optional</span></legend>
                  <div id="sr-musical" className="grid grid-cols-2 gap-x-3 gap-y-2">{musical.map(option)}</div>
                </fieldset>
              </div>
            )}
            <div data-music-section="settings" className={SECTION}>
              <div className="flex flex-col gap-3">
                <div id="sr-source-wrap" hidden={form.mode === 'song'} className="flex flex-col gap-1">
                  <Labelled id="sr-source" label="Source audio">
                    <input id="sr-source" type="file" accept="audio/*" className={FILE}
                      onChange={(event) => { const file = event.target.files?.[0]; if (file) void run(() => chooseSource(file))(); }} />
                  </Labelled>
                  <div><Button id="sr-use-selected" variant="secondary" disabled={!selected?.mine} onClick={run(() => {
                    if (!selected?.mine) throw new Error('Choose one of your own takes first.');
                    setStudio(settle({ ...studioRef.current, source: selected, sourceLabel: `${selected.filename} · ${clock(selected.seconds)}` }));
                    if (selected.temporary) setTemporary(true);
                  })}>Use selected take</Button></div>
                  <p id="sr-source-name" className="text-xs text-text-muted">{studio.sourceLabel}</p>
                  <div id="sr-window" hidden={form.mode !== 'repaint'} className="grid grid-cols-2 gap-2">
                    <Labelled id="sr-start" label="Repaint from (s)"><Input id="sr-start" type="number" min={0} step={0.1} value={form.start} onChange={(event) => change({ start: event.target.value })} /></Labelled>
                    <Labelled id="sr-end" label="to (s)"><Input id="sr-end" type="number" min={0} step={0.1} value={form.end} onChange={(event) => change({ end: event.target.value })} /></Labelled>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <Labelled id="sr-duration" label="Seconds">
                    <Input id="sr-duration" name="duration" type="number" min={1} max={profile.limits?.max_seconds || 600} step={1} disabled={locked}
                      value={form.duration} onChange={(event) => change({ duration: event.target.value })} />
                  </Labelled>
                  <Labelled id="sr-n" label={one ? 'Takes' : 'Variations'}>
                    <Input id="sr-n" name="n" type="number" min={1} max={profile.limits?.max_takes || 8} value={form.n} onChange={(event) => change({ n: event.target.value })} />
                  </Labelled>
                </div>
                {seed}
                {!one && (
                  <div id="sr-loop-wrap" hidden={form.mode !== 'song'}>
                    <label className="flex items-center gap-2 text-sm">
                      <input id="sr-loop" type="checkbox" className={CHECK} disabled={form.mode !== 'song'} checked={form.loop} onChange={(event) => change({ loop: event.target.checked })} />
                      <span>Seamless loop</span>
                    </label>
                    <p className="text-xs text-text-muted">For a new sound: adds a crossfaded seam so it repeats without a click.</p>
                  </div>
                )}
                <details><summary className="cursor-pointer font-semibold">Advanced settings</summary>{advanced}</details>
                {temporaryChoice}
              </div>
            </div>
            <div data-music-section="generate" className={cn(SECTION, 'bg-surface-sunken')}>
              <Button id="sr-generate" type="submit" className="w-full" disabled={generateDisabled}>Generate</Button>
              <p id="sr-availability" hidden={!availability} className="mt-2 text-xs text-text-muted">{availability}</p>
            </div>
          </div>
          <div className="music-direction-column flex min-w-0 flex-col gap-5">
            <div data-music-section="direction" className={SECTION}>
              <div className="flex flex-col gap-3">
                <Labelled id="sr-prompt" label={one ? 'Style' : 'Sound'}>
                  <textarea ref={promptField} id="sr-prompt" name="prompt" rows={3} required maxLength={4000} className={cn(TEXT, 'min-h-[116px] leading-relaxed')}
                    placeholder={one ? 'upbeat synth pop, female vocal, bright drums, 120 bpm' : 'rain on a tin roof, distant thunder, close perspective'}
                    value={form.prompt} onChange={(event) => change({ prompt: event.target.value })} />
                </Labelled>
                <div role="group" aria-label={one ? 'Style starters' : 'Sound starters'} className="flex flex-wrap gap-2">
                  {STARTERS[one ? 'music' : 'sound'].map(([name, text, instrumental]) => (
                    <Button key={name} variant="secondary" data-preset={name} data-style-prompt={text} data-instrumental={one ? String(instrumental) : undefined}
                      onClick={() => {
                        const lyrical = one && profile.lyrics && !profile.lyrics_required;
                        change(lyrical ? { prompt: text, instrumental } : { prompt: text });
                        promptField.current?.focus();
                      }}>{name}</Button>
                  ))}
                </div>
                {one && (
                  <details id="sr-helper" className="border-t border-border pt-3">
                    <summary className="cursor-pointer font-semibold">Write with a model</summary>
                    <div className="flex flex-col gap-2 pt-2">
                      <Labelled id="sr-idea" label="Song idea">
                        <textarea id="sr-idea" rows={2} maxLength={4000} className={TEXT} placeholder="A hopeful synth-pop song about leaving a small town at night"
                          value={form.idea} onChange={(event) => change({ idea: event.target.value })} />
                      </Labelled>
                      <div className="flex gap-2">
                        <Input id="sr-helper-model" aria-label="Chat model or role for writing" value={form.helper} onChange={(event) => change({ helper: event.target.value })} />
                        <Button id="sr-write" variant="secondary" className="shrink-0" disabled={writing} onClick={run(write)}>Write</Button>
                      </div>
                      <p className="text-xs text-text-muted">Drafts style and lyrics for the chosen duration and instrumental setting, using your account.</p>
                    </div>
                  </details>
                )}
              </div>
            </div>
            {one && (
              <div id="sr-lyrics-wrap" data-music-section="lyrics" className={SECTION} hidden={!profile.lyrics}>
                <div className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-end justify-between gap-2">
                    <label htmlFor="sr-lyrics" className="text-sm font-semibold">Lyrics</label>
                    <div role="group" aria-label="Insert section tag" className="flex gap-1">
                      {['verse', 'chorus', 'bridge', 'outro'].map((name) => <Button key={name} variant="secondary" data-tag={`[${name}]`} onClick={() => tag(`[${name}]`)}>{name}</Button>)}
                    </div>
                  </div>
                  <textarea ref={lyricsField} id="sr-lyrics" name="lyrics" rows={8} maxLength={20000} className={cn(TEXT, 'min-h-[210px] font-mono leading-loose')}
                    placeholder={'[verse]\n…\n[chorus]\n…'} required={Boolean(profile.lyrics_required)} disabled={!profile.lyrics || form.instrumental}
                    value={form.lyrics} onChange={(event) => change({ lyrics: event.target.value })} />
                  <label className="flex items-center gap-2 text-sm">
                    <input id="sr-instrumental" name="instrumental" type="checkbox" className={CHECK} disabled={Boolean(profile.lyrics_required)} checked={form.instrumental}
                      onChange={(event) => change({ instrumental: event.target.checked })} />
                    <span>Instrumental</span>
                  </label>
                </div>
              </div>
            )}
            {one && (
              <div id="music-no-lyrics" hidden={!studio.model || Boolean(profile.lyrics)}>
                <Card title="Prompt-driven music">
                  <h3 className="font-semibold">Your prompt is the score</h3>
                  <p className="text-sm text-text-muted">This model does not accept a separate lyrics sheet. Describe the instruments, rhythm, arrangement and atmosphere in Style.</p>
                  <p className="text-sm text-text-muted">Your lyrics draft stays here for when you return to a model that supports it.</p>
                  <Button id="refine-style" variant="secondary" className="mt-2" onClick={() => promptField.current?.focus()}>Refine style</Button>
                </Card>
              </div>
            )}
          </div>
        </form>
        <div className="music-playback-column flex min-w-0 flex-col gap-5 min-[761px]:max-[1250px]:col-span-2">
          <div className={SECTION}>{player}</div>
          <div className={cn(SECTION, 'music-queue')}>{jobList}</div>
        </div>
        <div className={cn(SECTION, 'music-library min-w-0 min-[761px]:col-span-2 min-[1251px]:col-span-3')}>
          {filters}
          <div className="my-3 flex flex-wrap items-end justify-between gap-2 border-y border-border py-3">
            <span id="take-count" role="status" aria-live="polite" className="text-sm text-text-muted">
              {`${state.assets.length} ${names.one}${state.assets.length === 1 ? '' : 's'}${next ? ' loaded' : ''}`}
            </span>
            <label className="flex items-center gap-2 text-sm text-text-muted">Order loaded audio
              <NativeSelect id="take-sort" className="w-auto" value={order} onChange={(event) => setOrder(event.target.value)}
                choices={[{ value: 'newest', label: 'Newest first' }, { value: 'name', label: 'Title A–Z' }, { value: 'seed', label: 'Seed' }]} />
            </label>
            <Button id="clear-take-filters" variant="secondary" onClick={run(async () => {
              setFilterText(''); setFavourites(false);
              Object.assign(library.current, { filter: '', favourites: false });
              await refresh();
            })}>Clear filters</Button>
          </div>
          {list}
          <div id="sr-library-empty" hidden={Boolean(state.assets.length)} className="flex flex-col items-center gap-1 p-6 text-center">
            <h3 className="font-semibold">{filtered ? 'No matching audio' : 'No saved audio yet'}</h3>
            <p className="text-sm text-text-muted">{filtered ? 'Clear the tag or favourite filter to see more audio.' : `Generate ${one ? 'a take' : 'a sound'} to start your library.`}</p>
          </div>
          {older}
        </div>
      </div>
      {dialogBox}
    </div>
  );
}
