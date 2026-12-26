import { Alert, Button, Card, PageHeader, cn } from '@jpkell/ui';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { shellQuery } from '../api';
import { ButtonLink } from '../components/links';
import { Labelled } from '../components/Labelled';
import { NativeSelect } from '../components/NativeSelect';
import { BASE, Call } from './voice/call';
import {
  HEADLINES, LENGTHS, SPEEDS, chooseProfile, engine, languageIssue, missingChoice, sessionRequest, transcriptText,
  type Configuration, type Row, type Settings,
} from './voice/settings';

const message = (why: unknown) => (why instanceof Error && why.message ? why.message : String(why));
const CHECK = 'size-4 accent-highlight';
const FIELD = 'w-full rounded-sm border border-border-strong bg-surface-raised px-2 py-1.5 text-text disabled:opacity-50';
const time = (when: string) => new Date(when).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/**
 * Voice chat: a two-way spoken conversation in the browser with the models chosen for this call,
 * in one language or translating between two, and a transcript kept in this tab to copy or export.
 * The call itself is `Call` in voice/call.ts; the choices and their rules are in voice/settings.ts.
 */
export function VoiceChat() {
  const [configuration, setConfiguration] = useState<Configuration | null>(null);
  const [configurationError, setConfigurationError] = useState('');
  const wanted = new URLSearchParams(location.search);
  const [settings, setSettingsValue] = useState<Settings>({
    mode: 'direct', profile: '', model: '', modelChosen: false, synthesis: '', recognition: '', chosen: [], speakers: {},
    voice: wanted.get('voice') ?? '', speed: '1', length: '128', pause: '700', microphone: '', gain: 1, volume: 1, instructions: '',
    record: wanted.get('record') === '1', echo: true, listen: '', response: '', translate: false,
  });
  const settingsRef = useRef(settings);
  const [microphones, setMicrophones] = useState<{ id: string; name: string }[]>([]);
  const [locked, setLocked] = useState(false);
  const [status, setStatus] = useState('Loading settings');
  const [notice, setNotice] = useState('Choose your models, then start a conversation.');
  const [audioStatus, setAudioStatus] = useState('');
  const [muted, setMuted] = useState(false);
  const [live, setLive] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [startedAt, setStartedAt] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [rows, setRows] = useState<Row[]>([]);
  const rowsRef = useRef<Row[]>([]);
  const partial = useRef<Row | null>(null);
  const reply = useRef<Row | null>(null);
  const languages = useRef({ input: '', output: '' });
  const [following, setFollowing] = useState(true);
  const [exportFormat, setExportFormat] = useState<'txt' | 'json'>('txt');
  const [actionStatus, setActionStatus] = useState('');
  const scroller = useRef<HTMLDivElement>(null);
  const call = useRef<Call | null>(null);
  const links = useQuery(shellQuery(location.pathname)).data?.categories ?? [];
  const mayManage = links.some((category) => category.links.some((link) => link.href === '/system/voice' || link.children.some((child) => child.href === '/system/voice')));

  const setSettings = (change: Partial<Settings>) => { settingsRef.current = { ...settingsRef.current, ...change }; setSettingsValue(settingsRef.current); };
  const publish = () => setRows([...rowsRef.current]);

  /** Recognised or spoken words: a partial result replaces the person's line; a reply's segments join into one. */
  function said(who: 'You' | 'Assistant', text: string, turn: number, pending = false) {
    const ref = who === 'You' ? partial : reply;
    let row = ref.current;
    if (!row || row.turn !== turn) {
      row = { id: rowsRef.current.length, who, text: '', turn, language: who === 'You' ? languages.current.input : languages.current.output, time: new Date().toISOString(), status: 'Complete' };
      rowsRef.current.push(row);
      ref.current = row;
    }
    row.text = who === 'You' ? text : row.text + (row.text && !/\s$/.test(row.text) && !/^\s/.test(text) ? ' ' : '') + text;
    row.status = pending ? 'Recognising' : 'Complete';
    publish();
  }
  function interrupted(turn: number | null) {
    const row = reply.current;
    if (row && row.turn === turn) { row.status = 'Interrupted'; publish(); }
  }

  useEffect(() => {
    call.current = new Call({
      status: setStatus, notice: setNotice, audioStatus: setAudioStatus, message: said, interrupted,
      turnStarted: () => { reply.current = null; },
      ready: () => { setLive(true); setStartedAt(Date.now()); },
      devices: () => { void Call.microphones().then(setMicrophones).catch(() => undefined); },
      closed: () => {
        if (partial.current?.status === 'Recognising') { partial.current.status = 'Unfinished'; publish(); }
        setLive(false); setConnecting(false); setLocked(false); setMuted(false); setStartedAt(0);
      },
    });
    void load();
    void Call.microphones().then(setMicrophones).catch(() => undefined);
    const leave = () => call.current?.dispose();
    addEventListener('pagehide', leave, { once: true });
    return () => { removeEventListener('pagehide', leave); leave(); };
  }, []);
  useEffect(() => {
    if (!startedAt) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [startedAt]);
  useEffect(() => {
    const element = scroller.current;
    if (element && following) element.scrollTop = element.scrollHeight;
  }, [rows, following]);

  async function load() {
    try {
      const response = await fetch(`${BASE}/browser/config`);
      const found = await response.json() as Configuration & { error?: { message?: string } | string };
      if (!response.ok) throw new Error((typeof found.error === 'string' ? found.error : found.error?.message) || 'Voice settings are unavailable.');
      setConfiguration(found);
      setSettings(chooseProfile(settingsRef.current, found, wanted.has('voice')));
      if (found.configuration_error) throw new Error(found.configuration_error);
      setConfigurationError('');
      setStatus('Ready');
    } catch (why) {
      setConfigurationError(message(why));
      setNotice(message(why));
      setStatus('Unavailable');
    }
  }

  const view = configuration ? engine(configuration, settings) : null;
  const direct = settings.mode === 'direct';
  const missing = configuration && view ? missingChoice(settings, view) : '';
  const issue = configuration && view ? languageIssue(configuration, settings, view) : '';
  const ready = Boolean(configuration) && !configurationError;
  const response = settings.translate ? settings.response : view?.listen ?? '';
  const name = (id: string, fallback: string) => configuration?.languages?.find((one) => one.id === id)?.name ?? fallback;
  const listenName = view?.listenChoices.find((one) => one.id === view.listen)?.name || 'Auto-detect';
  const responseName = [{ id: '', name: 'Match listening language' }, ...(configuration?.languages ?? [])].find((one) => one.id === response)?.name ?? '';
  const help = missing || issue || (!direct ? 'Hermes manages its own response language and instructions.'
    : view?.audio ? 'Choose languages supported by both speech models.' : 'The configured CPU speech engine supports English. Choose Audio models for other languages.');
  const state = status.toLowerCase();
  const copy = HEADLINES[state];
  const seconds = startedAt ? Math.floor((now - startedAt) / 1000) : 0;
  const timer = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;

  async function start() {
    if (locked || !configuration || !view) return;
    try {
      const request = sessionRequest(configuration, settingsRef.current, view);
      languages.current = { input: view.listen, output: response };
      partial.current = reply.current = null;
      setLocked(true); setConnecting(true); setMuted(false);
      await call.current?.start({ request, echo: settings.echo, microphone: settings.microphone, gain: settings.gain, volume: settings.volume });
    } catch (why) {
      setNotice(message(why));
    }
  }
  function download() {
    const plain = rowsRef.current.map(({ id: _id, ...row }) => row);
    const blob = new Blob([exportFormat === 'json' ? JSON.stringify({ messages: plain }, null, 2) : transcriptText(plain)],
      { type: exportFormat === 'json' ? 'application/json' : 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    Object.assign(document.createElement('a'), { href: url, download: `voice-transcript.${exportFormat}` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setActionStatus('Transcript exported.');
  }
  const select = (id: string, label: string, value: string, choices: { id: string; name: string; disabled?: boolean }[], change: (value: string) => void, options: { hidden?: boolean; disabled?: boolean; hint?: string } = {}) => (
    <div hidden={options.hidden}>
      <Labelled id={id} label={label}>
        <NativeSelect id={id} aria-label={label} value={value} disabled={options.disabled} onChange={(event) => change(event.target.value)}
          choices={choices.map((one) => ({ value: one.id, label: one.name, disabled: one.disabled }))} />
      </Labelled>
      {options.hint && <p className="mt-1 text-xs text-text-muted">{options.hint}</p>}
    </div>
  );
  const range = (id: string, label: string, value: number, min: number, max: number, step: number, change: (value: number) => void) => {
    const shown = id === 'call-volume' ? `${Math.round(value * 100)}%` : `${value.toFixed(1)}×`;
    return (
      <label className="flex flex-col gap-1.5 text-sm font-semibold" htmlFor={id}>{label}
        <span className="flex items-center gap-2">
          <input id={id} type="range" aria-label={label} aria-valuetext={shown} min={min} max={max} step={step} value={value} className="grow accent-highlight"
            onChange={(event) => change(Number(event.target.value))} />
          <output aria-hidden="true" className="w-12 text-right text-sm font-normal">{shown}</output>
        </span>
      </label>
    );
  };

  return (
    <div id="voice-workspace" data-layout="transcript" data-call-active={locked ? '' : undefined} className="flex flex-col gap-4">
      <PageHeader title="Voice chat" />
      <div id="configuration-notice" hidden={!configurationError}>
        <Alert tone="warning" title="Voice settings" action={<div className="flex flex-wrap gap-2">
          {mayManage && <><ButtonLink href="/system/components">Components</ButtonLink><ButtonLink href="/system/voice">Voice settings</ButtonLink></>}
          <Button id="retry-configuration" variant="secondary" onClick={() => { void load(); }}>Retry settings</Button>
        </div>}><span id="configuration-error">{configurationError}</span></Alert>
      </div>
      <div className="grid items-stretch gap-4 [grid-template-areas:'languages'_'call'_'transcript'_'models'] max-[820px]:data-[active]:[grid-template-areas:'call'_'transcript'_'languages'_'models']
        min-[821px]:grid-cols-[minmax(0,1fr)_300px] min-[821px]:[grid-template-areas:'transcript_models'_'call_models'_'languages_models']" data-active={locked ? '' : undefined}>
        <section id="language-panel" aria-label="Conversation languages" className="min-w-0 rounded-md border border-border bg-surface p-card [grid-area:languages]">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wide text-text-muted">Across languages</span>
            <label className="flex items-center gap-2 text-sm">
              <input id="translate" type="checkbox" className={CHECK} checked={settings.translate} disabled={locked || !direct}
                onChange={(event) => setSettings({ translate: event.target.checked, response: view?.listen ?? '' })} />
              <span>Translate replies</span>
            </label>
          </div>
          <div className="grid items-end gap-3 min-[521px]:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
            {select('listen-language', 'I speak / listen in', view?.listen ?? '', view?.listenChoices ?? [], (value) => setSettings({ listen: value, ...(settingsRef.current.translate ? {} : { response: value }) }), { disabled: locked })}
            <Button id="swap-languages" variant="secondary" aria-label="Swap listening and response languages" disabled={locked || !direct || !settings.translate}
              onClick={() => setSettings({ listen: response, response: view?.listen ?? '' })}>⇄</Button>
            {select('response-language', 'Model responds in', response, [{ id: '', name: 'Match listening language' }, ...(configuration?.languages ?? [{ id: 'en', name: 'English' }])],
              (value) => setSettings({ response: value }), { disabled: locked || !direct || !settings.translate })}
          </div>
          <div className="mt-2 flex flex-wrap justify-between gap-2 text-sm text-text-muted">
            <span id="language-summary">{`${listenName} → ${direct ? responseName : 'Agent-managed reply'}`}</span><span>Original words always kept</span>
          </div>
          <p id="language-help" className="mt-2 text-xs text-text-muted">{configuration ? help : 'Language support depends on your speech models.'}</p>
        </section>

        <section id="call-panel" data-state={state === 'disconnected' ? 'ended' : state} aria-label="Call controls"
          className="flex min-w-0 flex-col gap-4 rounded-md border border-border bg-surface p-card [grid-area:call]">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs font-semibold uppercase tracking-wide text-text-muted">Two-way voice</span>
            <span className="flex items-center gap-2 text-sm"><span aria-hidden="true" className={cn('size-2 rounded-full', live ? 'bg-success' : 'bg-border-strong')} /><span id="status">{status}</span></span>
            <time id="call-timer" aria-label="Call duration" className="ml-auto font-mono text-sm">{timer}</time>
          </div>
          <div>
            <p id="call-headline" className="text-2xl font-semibold">{copy?.[0] ?? 'Good conversations start with a voice.'}</p>
            <p id="call-hint" className="text-text-muted">{copy?.[1] ?? 'Speak naturally. Listen closely. Pick up where you left off.'}</p>
          </div>
          <div id="notice" role="status" aria-live="polite" className="text-sm">{notice}</div>
          <div className="flex flex-wrap gap-2">
            <Button id="connect" type="submit" form="login" disabled={locked || !ready || Boolean(missing) || Boolean(issue)}>Start conversation</Button>
            <Button id="mute" variant="secondary" aria-pressed={muted} disabled={!live} onClick={() => {
              const now = call.current?.toggleMute() ?? false;
              setMuted(now);
              setNotice(now ? 'Microphone muted. Replies can still play.' : 'Microphone unmuted. Speak naturally.');
            }}>{muted ? 'Unmute mic' : 'Mute mic'}</Button>
            <Button id="interrupt" variant="secondary" disabled={!live} onClick={() => call.current?.stopReply()}>Interrupt reply</Button>
            <Button id="hangup" variant="danger" disabled={!connecting} onClick={() => { void call.current?.close(); }}>End call</Button>
            <Button id="finish" variant="secondary" disabled={!live} onClick={() => call.current?.finish()}>Finish speaking</Button>
          </div>
          <div className="flex flex-wrap justify-between gap-2 border-t border-border pt-3 text-xs text-text-muted">
            <span id="voice-summary">{view ? (view.cloned ? configuration?.voices?.find((one) => one.id === view.voice)?.name || 'Choose a saved voice' : view.speakerName) : 'No call in progress'}</span>
            <span id="audio-status" role="status">{audioStatus}</span>
          </div>
        </section>

        <div className="min-w-0 [grid-area:transcript]">
          <Card title="Conversation" actions={<Button id="new-conversation" variant="secondary" disabled={locked} onClick={() => {
            rowsRef.current = []; partial.current = reply.current = null; publish(); setFollowing(true);
            setActionStatus('New conversation ready. Model and language choices are kept.');
          }}>New conversation</Button>}>
            <div className="relative">
              <div id="transcript-scroll" ref={scroller} tabIndex={0} aria-label="Scrollable conversation transcript" className="h-[420px] overflow-auto"
                onScroll={(event) => { const el = event.currentTarget; setFollowing(el.scrollHeight - el.scrollTop - el.clientHeight < 50); }}>
                <div id="transcript" role="log" aria-label="Conversation transcript" aria-live="polite" aria-relevant="additions" className="flex flex-col gap-4">
                  {rows.map((row) => (
                    <article key={row.id} className="vc-message grid gap-3 border-b border-border pb-4 last:border-b-0 min-[521px]:grid-cols-[125px_1fr]"
                      data-role={row.who === 'You' ? 'user' : 'assistant'} data-pending={row.status === 'Recognising' ? '' : undefined}>
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        <span aria-hidden="true" className="flex size-8 items-center justify-center rounded-full bg-highlight-soft text-xs font-semibold text-highlight">{row.who === 'You' ? 'YOU' : 'AI'}</span>
                        <strong data-speaker>{row.who}</strong>
                        <span data-language className="text-text-muted">{name(row.language, '')}</span>
                        <time dateTime={row.time} className="text-text-muted">{time(row.time)}</time>
                      </div>
                      <div>
                        <p data-text dir="auto" lang={row.language || undefined}>{row.text}</p>
                        <span data-message-state className="text-sm text-text-muted">
                          {row.status === 'Recognising' ? 'Recognising…' : row.status === 'Interrupted' ? 'Interrupted · Reply may have been partly heard.' : row.status === 'Unfinished' ? 'Unfinished utterance' : ''}
                        </span>
                      </div>
                    </article>
                  ))}
                </div>
                <div id="transcript-empty" hidden={rows.length > 0} className="flex flex-col items-center gap-1 p-8 text-center">
                  <strong>A fresh conversation.</strong>
                  <p className="text-text-muted">Your words and the model’s replies will appear here as you talk.</p>
                  <span className="text-sm text-text-muted">Choose your models and start a conversation.</span>
                </div>
              </div>
              <Button id="jump-latest" className="absolute bottom-2 right-2" hidden={following} onClick={() => setFollowing(true)}>↓ Jump to latest</Button>
            </div>
            <div className="mt-3 flex justify-between text-sm text-text-muted">
              <span>Kept in this tab · Export to save</span><span id="turn-count">{`${rows.length} message${rows.length === 1 ? '' : 's'}`}</span>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Button id="copy-transcript" variant="secondary" disabled={!rows.length} onClick={async () => {
                try { await navigator.clipboard.writeText(transcriptText(rowsRef.current)); setActionStatus('Transcript copied.'); }
                catch { setActionStatus('Clipboard unavailable. Use Export to save your transcript.'); }
              }}>Copy transcript</Button>
              <NativeSelect id="export-format" aria-label="Transcript export format" className="w-auto" value={exportFormat} onChange={(event) => setExportFormat(event.target.value as 'txt' | 'json')}
                choices={[{ value: 'txt', label: 'Text (.txt)' }, { value: 'json', label: 'JSON (.json)' }]} />
              <Button id="export-transcript" variant="secondary" disabled={!rows.length} onClick={download}>Export</Button>
            </div>
          </Card>
        </div>

        <div className="min-w-0 [grid-area:models]">
          <Card title="Model setup" actions={<span className="text-sm text-text-muted">Your call, your models</span>}>
            <form id="login" autoComplete="off" onSubmit={(event) => { event.preventDefault(); void start(); }}>
              <div id="call-settings" className="flex flex-col gap-3">
                {select('mode', 'Conversation', settings.mode, [{ id: 'direct', name: 'Direct model', disabled: !configuration?.modes.includes('direct') },
                  { id: 'hermes', name: 'Hermes agent', disabled: !configuration?.modes.includes('hermes') }], (value) => setSettings(chooseProfile({ ...settingsRef.current, mode: value }, configuration!, false)), { disabled: locked })}
                {select('call-profile', 'Speech engine', view?.profile.id ?? '', view?.profileChoices ?? [], (value) => setSettings({ profile: value }), { disabled: locked })}
                <fieldset className="flex flex-col gap-3">
                  <legend className="sr-only">Models for this conversation</legend>
                  {select('call-recognition', 'Listen · STT model', view?.recognition ?? '', view?.recognitionChoices ?? [], (value) => setSettings({ recognition: value, chosen: [...settingsRef.current.chosen, 'recognition'] }), { disabled: locked || !view?.audio, hint: 'Speech → text' })}
                  {select('call-model', 'Think · LLM model', view?.model ?? '', view?.modelChoices ?? [], (value) => setSettings({ model: value, modelChosen: true }), { disabled: locked, hidden: !direct, hint: 'Conversation & translation' })}
                  {select('call-synthesis', 'Speak · TTS model', view?.synthesis ?? '', view?.synthesisChoices ?? [], (value) => setSettings({ synthesis: value, chosen: [...settingsRef.current.chosen, 'synthesis'] }), { disabled: locked || !view?.audio, hint: 'Text → speech' })}
                  {select('call-speaker', 'Voice within model', view?.speaker ?? '', view?.speakerChoices ?? [], (value) => setSettings({ speakers: { ...settingsRef.current.speakers, [view!.speakerKey]: value } }),
                    { disabled: locked, hidden: view?.cloned, hint: view?.audio ? 'Voices declared by the selected model.' : 'Installed CPU voice bundle.' })}
                </fieldset>
                <div id="voice-choice" hidden={!view?.cloned}>
                  {select('voice', 'Saved voice', view?.voice ?? '', configuration?.voices ?? [], (value) => setSettings({ voice: value }), { disabled: locked, hint: 'Your saved and shared library voices.' })}
                </div>
                <details>
                  <summary className="cursor-pointer font-semibold">Conversation preferences <span className="text-sm font-normal text-text-muted">Speed, replies & audio</span></summary>
                  <div className="flex flex-col gap-3 pt-3">
                    {select('call-speed', 'Speaking speed', settings.speed, SPEEDS, (value) => setSettings({ speed: value }), { disabled: locked })}
                    {select('call-length', 'Reply length', settings.length, LENGTHS, (value) => setSettings({ length: value }), { disabled: locked, hidden: !direct })}
                    <div hidden={!view?.audio}>
                      <Labelled id="call-pause" label="Pause before reply (ms)">
                        <input id="call-pause" type="number" min={300} max={3000} step={100} className={FIELD} disabled={locked} value={settings.pause} onChange={(event) => setSettings({ pause: event.target.value })} />
                      </Labelled>
                    </div>
                    <div hidden={!direct}>
                      <Labelled id="call-instructions" label="Instructions for this conversation">
                        <textarea id="call-instructions" rows={2} maxLength={4000} className={FIELD} disabled={locked} placeholder="Optional: tell the model how you want it to reply."
                          value={settings.instructions} onChange={(event) => setSettings({ instructions: event.target.value })} />
                      </Labelled>
                    </div>
                    {select('call-microphone', 'Microphone', settings.microphone, [{ id: '', name: 'System default' }, ...microphones], (value) => setSettings({ microphone: value }), { disabled: locked })}
                    {range('call-gain', 'Microphone gain', settings.gain, 0.5, 3, 0.1, (value) => { setSettings({ gain: value }); call.current?.setGain(value); })}
                    {range('call-volume', 'Playback volume', settings.volume, 0, 1, 0.05, (value) => { setSettings({ volume: value }); call.current?.setVolume(value); })}
                    <label id="record-choice" hidden={!view?.cloned} className="flex items-center gap-2 text-sm">
                      <input id="record" type="checkbox" className={CHECK} disabled={locked} checked={settings.record} onChange={(event) => setSettings({ record: event.target.checked })} />
                      <span>Record this call in the audio library</span>
                    </label>
                    <label className="flex items-center gap-2 text-sm">
                      <input id="echo" type="checkbox" className={CHECK} disabled={locked} checked={settings.echo} onChange={(event) => setSettings({ echo: event.target.checked })} />
                      <span>Echo cancellation</span>
                    </label>
                    <p className="text-xs text-text-muted">These choices apply to this call. Server defaults stay unchanged.</p>
                  </div>
                </details>
              </div>
            </form>
            <p id="setup-note" className="mt-3 border-t border-border pt-3 text-xs text-text-muted">{locked ? 'End the call to change models or languages.' : 'Models can be changed before a call.'}</p>
          </Card>
        </div>
      </div>
      <div id="action-status" role="status" aria-live="polite" className="text-sm">{actionStatus}</div>
      <footer className="flex flex-wrap justify-between gap-2 text-sm text-text-muted">
        <span>Calls use the normal request log. Audio is kept in the audio library only when Record this call is selected.</span>
        <a href="/voice/desktop" className="text-highlight underline">Get the Voice desktop app →</a>
      </footer>
    </div>
  );
}
