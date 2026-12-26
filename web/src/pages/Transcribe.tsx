import { Alert, Button, Card, Input, PageHeader, cn } from '@jpkell/ui';
import { useEffect, useRef, useState } from 'react';
import { copyText } from '../clipboard';
import { Labelled } from '../components/Labelled';
import { NativeSelect } from '../components/NativeSelect';
import {
  audio, audioURL, formatted, ofKind, segmentLabel, upload, useRecorder, type AudioAsset, type AudioState, type Transcript,
} from './audio/api';

const KINDS = 'kinds=recording,reference';
const FORMATS = ['txt', 'srt', 'vtt', 'json'] as const;
const message = (why: unknown) => (why instanceof Error && why.message ? why.message : String(why));

/**
 * Transcribe: upload or record audio, then transcribe it (or translate it to English with a model
 * that can) and optionally say who spoke when. Earlier recordings and their last transcripts stay listed.
 */
export function Transcribe() {
  const [state, setState] = useState<AudioState>({ models: [], assets: [] });
  const [older, setOlder] = useState<AudioAsset[]>([]);
  const [next, setNext] = useState<Record<string, string> | null>(null);
  const [current, setCurrent] = useState<AudioAsset | null>(null);
  const [transcript, setTranscript] = useState<Transcript | null>(null);
  const [model, setModel] = useState('');
  const [diarize, setDiarize] = useState('');
  const [task, setTask] = useState<'transcribe' | 'translate'>('transcribe');
  const [language, setLanguage] = useState('');
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const fail = (why: unknown) => setError(message(why));

  const transcribers = ofKind(state.models, 'transcription');
  const diarizers = ofKind(state.models, 'diarization');
  const chosen = state.models.find((one) => one.id === model);
  const translates = Boolean(chosen?.translates || chosen?.capabilities?.translates);
  const translating = translates && task === 'translate';

  async function refresh(kept = older): Promise<AudioAsset[]> {
    const latest = await audio<AudioState>(`state?${KINDS}`);
    if (!kept.length) setNext(latest.next ?? null);
    const newest = new Set(latest.assets.map((row) => row.id));
    const assets = [...latest.assets, ...kept.filter((row) => !newest.has(row.id))];
    setState({ ...latest, assets });
    const names = ofKind(latest.models, 'transcription').map((one) => one.id);
    setModel((was) => [was, latest.preferences?.transcription_model, latest.defaults?.transcription].find((name) => name && names.includes(name)) ?? names[0] ?? '');
    setDiarize((was) => (ofKind(latest.models, 'diarization').some((one) => one.id === was) ? was : ''));
    return assets;
  }
  useEffect(() => { refresh().then(() => setError('')).catch(fail); }, []);

  const choose = (row: AudioAsset) => { setCurrent(row); setTranscript(row.metadata?.transcripts?.[0] ?? null); };
  async function added(made: AudioAsset) {
    const assets = await refresh();
    choose(assets.find((row) => row.id === made.id) ?? made);
    setError('');
  }
  const recorder = useRecorder(async (recorded) => { await added(await upload(recorded, 'recording', state.upload_mib)); }, fail);

  async function loadOlder() {
    if (!next) return;
    setLoadingOlder(true);
    try {
      const page = await audio<AudioState>(`state?${KINDS}&${new URLSearchParams(next)}`);
      const known = new Set(state.assets.map((row) => row.id));
      const kept = [...older, ...state.assets.filter((row) => !older.some((old) => old.id === row.id)), ...page.assets.filter((row) => !known.has(row.id))];
      setOlder(kept);
      setNext(page.next ?? null);
      await refresh(kept);
    } catch (why) { fail(why); } finally { setLoadingOlder(false); }
  }

  async function go() {
    if (!current || !model) return;
    setWorking(true);
    try {
      const made = await audio<Transcript>('transcribe', {
        asset: current.id, model, diarization_model: diarize || undefined, translate: translating,
        language: translating ? undefined : language.trim() || undefined,
      });
      setTranscript(made);
      setCurrent({ ...current, metadata: { ...current.metadata, transcripts: [made, ...(current.metadata?.transcripts ?? [])].slice(0, 5) } });
      setError('');
      await refresh();
    } catch (why) { fail(why); } finally { setWorking(false); }
  }

  function save(kind: typeof FORMATS[number]) {
    if (!transcript) return;
    const link = Object.assign(document.createElement('a'), {
      href: URL.createObjectURL(new Blob([formatted(transcript, kind)], { type: 'text/plain' })),
      download: `${(current?.filename || 'transcript').replace(/\.[^.]+$/, '')}.${kind}`,
    });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  const timed = Boolean(transcript?.segments?.length);
  const parts = transcript ? (timed ? transcript.segments! : [{ text: transcript.text, start: 0 }]) : [];
  const recordings = state.assets.filter((row) => row.kind === 'recording' || row.kind === 'reference');

  return (
    <div id="soundroom-transcribe" className="flex flex-col gap-4">
      <PageHeader title="Transcribe" />
      <div id="sr-message" role="alert" hidden={!error}><Alert tone="danger" title="Transcription">{error}</Alert></div>
      <section aria-label="Audio transcription" className="grid items-start gap-4 lg:grid-cols-[5fr_7fr]">
        <Card>
          <div className="flex flex-col gap-3">
            <Labelled id="tr-model" label="Transcription model">
              <NativeSelect id="tr-model" value={model} disabled={!transcribers.length} onChange={(event) => setModel(event.target.value)}
                choices={transcribers.length ? transcribers.map((one) => ({ value: one.id, label: one.id })) : [{ value: '', label: 'No compatible models available' }]} />
            </Labelled>
            <div id="tr-task-control" hidden={!translates}>
              <Labelled id="tr-task" label="Task">
                <NativeSelect id="tr-task" value={translating ? 'translate' : 'transcribe'} onChange={(event) => setTask(event.target.value as typeof task)}
                  choices={[{ value: 'transcribe', label: 'Transcribe' }, { value: 'translate', label: 'Translate to English' }]} />
              </Labelled>
            </div>
            <Labelled id="tr-diarize" label={<>Who spoke when <span className="font-normal text-text-muted">optional</span></>}>
              <NativeSelect id="tr-diarize" value={diarize} onChange={(event) => setDiarize(event.target.value)}
                choices={[{ value: '', label: 'Not needed' }, ...diarizers.map((one) => ({ value: one.id, label: one.id }))]} />
            </Labelled>
            <Labelled id="tr-language" label={<>Language <span className="font-normal text-text-muted">optional, such as en</span></>}>
              <Input id="tr-language" maxLength={16} disabled={translating} value={language} onChange={(event) => setLanguage(event.target.value)} />
            </Labelled>
            <Labelled id="tr-file" label="Audio">
              <input ref={file} id="tr-file" type="file" accept="audio/*"
                className="w-full rounded-sm border border-border-strong bg-surface-raised p-1.5 text-text"
                onChange={async (event) => {
                  const chosenFile = event.target.files?.[0];
                  if (!chosenFile) return;
                  try { await added(await upload(chosenFile, 'recording', state.upload_mib)); } catch (why) { fail(why); }
                }} />
            </Labelled>
            <div className="flex items-center gap-2">
              <Button id="tr-record" variant="secondary" onClick={() => { void recorder.toggle(); }}>{recorder.recording ? '■ Stop' : '● Record'}</Button>
              <span id="tr-recording" className="text-sm text-text-muted">{recorder.status}</span>
            </div>
            <Button id="tr-go" className="w-full" disabled={!current || !model || working} onClick={() => { void go(); }}>
              {translating ? 'Translate to English' : 'Transcribe'}
            </Button>
          </div>
        </Card>
        <div className="flex min-w-0 flex-col gap-4">
          <Card>
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <strong className="mr-auto">Transcript</strong>
              <Button variant="secondary" data-copy disabled={!transcript} onClick={() => { if (transcript) copyText(formatted(transcript, 'txt')).catch(fail); }}>Copy</Button>
              {FORMATS.map((kind) => (
                <Button key={kind} variant="secondary" data-save={kind} disabled={!transcript || ((kind === 'srt' || kind === 'vtt') && !timed)} onClick={() => save(kind)}>{kind}</Button>
              ))}
            </div>
            {current && <audio id="tr-audio" controls className="mb-2 w-full" src={audioURL(current.id)} />}
            <div id="tr-result" className={cn('sr-transcript', !transcript && 'text-text-muted')}>
              {working ? 'Transcribing…' : !transcript ? (current ? 'Not transcribed yet.' : 'Choose a recording and a model.') : parts.map((part, index) => (
                <p key={index} className="mb-1">
                  {timed && <span className="font-mono text-sm text-text-muted">{segmentLabel(part)}{'  '}</span>}
                  {part.text}
                </p>
              ))}
            </div>
          </Card>
          <section>
            <h2 className="mb-2 text-lg font-semibold">Recordings</h2>
            <div id="tr-list" className="flex flex-col overflow-hidden rounded-md border border-border">
              {recordings.map((row) => {
                const said = row.metadata?.transcripts?.[0]?.text;
                return (
                  <button key={row.id} type="button" onClick={() => choose(row)} aria-current={row.id === current?.id ? 'true' : undefined}
                    className={cn('sr-item flex flex-col items-start gap-0.5 border-b border-border p-3 text-left last:border-b-0 hover:bg-surface-sunken', row.id === current?.id && 'bg-highlight-soft')}>
                    <span className="sr-item-title font-semibold">{row.filename}</span>
                    <span className="text-sm text-text-muted">{[`${Math.round(row.seconds)} s`, said ? `“${said.slice(0, 80)}”` : 'not transcribed'].join(' · ')}</span>
                  </button>
                );
              })}
            </div>
            <Button id="tr-older" variant="secondary" className="mt-2" hidden={!next} disabled={loadingOlder} onClick={() => { void loadOlder(); }}>Load older recordings</Button>
          </section>
        </div>
      </section>
    </div>
  );
}
