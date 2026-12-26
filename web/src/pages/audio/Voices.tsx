import { Button, Card, Input, TextArea } from '@jpkell/ui';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { shellQuery } from '../../api';
import { Labelled } from '../../components/Labelled';
import { NativeSelect } from '../../components/NativeSelect';
import { TwoClickButton } from '../../components/TwoClickButton';
import { audio, audioURL, ofKind, upload, useRecorder, type AudioAsset } from './api';
import type { StudioState, Take, Voice } from './studio';

/** A model choice, or one empty choice saying there is none. */
const choices = (models: { id: string }[]) =>
  (models.length ? models.map((one) => ({ value: one.id, label: one.id })) : [{ value: '', label: 'No compatible models available' }]);

/**
 * Voice generation's Voices tab: save a voice from a recording (with the speaker's permission),
 * design one from a description, and share or delete saved voices. `changed` refreshes the studio,
 * whose voice choices follow.
 */
export function Voices({ shown, uploadMib, fail, done, changed, share }: {
  shown: boolean;
  uploadMib?: number;
  fail: (why: unknown) => void;
  done: () => void;
  changed: () => Promise<void>;
  share: (title: string, chosen: string[], save: (groups: string[]) => Promise<void>) => void;
}) {
  const [state, setState] = useState<Pick<StudioState, 'models' | 'voices' | 'groups'>>({ models: [], voices: [], groups: [] });
  const [clip, setClip] = useState<AudioAsset | null>(null);
  const [clipNote, setClipNote] = useState('');
  const [name, setName] = useState('');
  const [transcript, setTranscript] = useState('');
  const [consent, setConsent] = useState(false);
  const [asr, setAsr] = useState('');
  const [designModel, setDesignModel] = useState('');
  const [description, setDescription] = useState('');
  const [sample, setSample] = useState('Hello! This is how I sound when I read aloud for you.');
  const [designName, setDesignName] = useState('');
  const [designing, setDesigning] = useState(false);
  const links = useQuery(shellQuery(location.pathname)).data?.categories ?? [];
  const mayAdd = links.some((category) => category.links.some((link) => link.href === '/models/audio' || link.children.some((child) => child.href === '/models/audio')));

  const transcribers = ofKind(state.models, 'transcription');
  const designers = ofKind(state.models, 'design');
  const pick = (was: string, models: { id: string }[]) => (models.some((one) => one.id === was) ? was : models[0]?.id ?? '');

  async function refresh() {
    const latest = await audio<StudioState>('state?kinds=reference');
    setState(latest);
    setAsr((was) => pick(was, ofKind(latest.models, 'transcription')));
    setDesignModel((was) => pick(was, ofKind(latest.models, 'design')));
  }
  const run = (action: () => Promise<void>) => async () => { try { await action(); done(); } catch (why) { fail(why); } };
  useEffect(() => { if (shown) void run(refresh)(); }, [shown]);

  const recorder = useRecorder(async (file) => {
    const made = await upload(file, 'recording', uploadMib);
    setClip(made);
    recorder.setStatus(`Recorded ${Math.round(made.seconds)} s`);
    setClipNote('');
  }, fail);

  async function save() {
    if (!clip) throw new Error('Record or choose the voice recording first.');
    await audio('voices', { name: name.trim(), asset: clip.id, transcript: transcript.trim(), consent });
    setClip(null); setName(''); setTranscript(''); setConsent(false); setClipNote(''); recorder.setStatus('');
    await refresh();
    await changed();
  }

  async function design() {
    if (!designModel) throw new Error('No voice-design model is available to you.');
    if (!description.trim() || !sample.trim()) throw new Error('Describe the voice and give a sample sentence.');
    setDesigning(true);
    try {
      const job = await audio<{ id: string }>('jobs', { request: { model: designModel, script: [{ text: sample.trim(), instructions: description.trim() }] } });
      let take: Take | undefined;
      for (let tries = 0; tries < 300 && !take; tries++) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        const listed = await audio<StudioState>('state?kinds=speech');
        const row = listed.jobs.find((one) => one.id === job.id);
        if (row && ['failed', 'cancelled', 'expired'].includes(row.status)) throw new Error(`Designing the voice did not finish: ${row.error || row.status}`);
        take = listed.assets.find((one) => one.metadata?.job === job.id);
      }
      if (!take) throw new Error('Designing the voice is taking too long; it will appear under Generate when done.');
      await audio('voices', { name: designName.trim() || description.trim().slice(0, 40), asset: take.id, transcript: sample.trim(), description: description.trim(), designed: true });
      await refresh();
      await changed();
    } finally { setDesigning(false); }
  }

  function shareVoice(voice: Voice) {
    share(`Share ${voice.name} with groups`, voice.shared_with ?? [], async (groups) => {
      await audio(`voices/${encodeURIComponent(voice.id)}/share`, { groups });
      await refresh();
    });
  }

  return (
    <section id="speech-voices" data-panel="voices" hidden={!shown} className="grid items-start gap-4 lg:grid-cols-[5fr_7fr]">
      <Card>
        <div className="flex flex-col gap-3">
          <h2 className="text-lg font-semibold">New voice from a recording</h2>
          <Labelled id="vo-name" label="Name"><Input id="vo-name" maxLength={80} value={name} onChange={(event) => setName(event.target.value)} /></Labelled>
          <Labelled id="vo-file" label={<>Recording <span className="font-normal text-text-muted">5–30 seconds of one person speaking</span></>}>
            <input id="vo-file" type="file" accept="audio/*" className="w-full rounded-sm border border-border-strong bg-surface-raised p-1.5 text-text"
              onChange={async (event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                try {
                  const made = await upload(file, 'reference', uploadMib);
                  setClip(made);
                  recorder.setStatus('');
                  setClipNote(`${file.name} · ${Math.round(made.seconds)} s`);
                  done();
                } catch (why) { fail(why); }
              }} />
          </Labelled>
          <div className="flex items-center gap-2">
            <Button id="vo-record" variant="secondary" onClick={() => { void recorder.toggle(); }}>{recorder.recording ? '■ Stop' : '● Record'}</Button>
            <span id="vo-recording" className="text-sm text-text-muted">{clipNote || recorder.status}</span>
          </div>
          <Labelled id="vo-transcript" label="What the recording says">
            <TextArea id="vo-transcript" rows={2} maxLength={4000} value={transcript} onChange={(event) => setTranscript(event.target.value)} />
          </Labelled>
          <div className="flex items-center gap-2">
            <NativeSelect id="vo-asr" aria-label="Transcription model" disabled={!transcribers.length} value={asr} onChange={(event) => setAsr(event.target.value)} choices={choices(transcribers)} />
            <Button id="vo-fill" variant="secondary" className="shrink-0" onClick={run(async () => {
              if (!clip) throw new Error('Record or choose the voice recording first.');
              if (!asr) throw new Error('No transcription model is available to you.');
              setTranscript((await audio<{ text?: string }>('transcribe', { asset: clip.id, model: asr })).text ?? '');
            })}>Fill from recording</Button>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input id="vo-consent" type="checkbox" className="size-4 accent-highlight" checked={consent} onChange={(event) => setConsent(event.target.checked)} />
            <span>I have the speaker&apos;s permission to clone this voice</span>
          </label>
          <div><Button id="vo-save" onClick={run(save)}>Save voice</Button></div>
          <hr className="border-0 border-t border-border" />
          <h2 className="text-lg font-semibold">Design a voice</h2>
          <Labelled id="vo-design-model" label="Voice-design model">
            <NativeSelect id="vo-design-model" disabled={!designers.length} value={designModel} onChange={(event) => setDesignModel(event.target.value)} choices={choices(designers)} />
          </Labelled>
          <p id="vo-design-unavailable" hidden={Boolean(designers.length)} className="text-sm text-text-muted">
            No voice-design model is available. {mayAdd ? <a className="text-highlight underline" href="/models/audio">Add one in Audio models</a> : 'Ask an administrator to add one.'}
          </p>
          <Labelled id="vo-description" label="Description">
            <TextArea id="vo-description" rows={2} maxLength={1000} placeholder="A bright, friendly young voice with a slight smile" value={description} onChange={(event) => setDescription(event.target.value)} />
          </Labelled>
          <Labelled id="vo-sample" label="Sample sentence"><Input id="vo-sample" maxLength={400} value={sample} onChange={(event) => setSample(event.target.value)} /></Labelled>
          <Labelled id="vo-design-name" label="Name"><Input id="vo-design-name" maxLength={80} value={designName} onChange={(event) => setDesignName(event.target.value)} /></Labelled>
          <div><Button id="vo-design" variant="secondary" disabled={!designers.length || designing} onClick={run(design)}>Design and save</Button></div>
        </div>
      </Card>
      <div className="min-w-0">
        <h2 className="mb-2 text-lg font-semibold">Your voices and voices shared with you</h2>
        <div id="vo-list" className="flex flex-col overflow-hidden rounded-md border border-border">
          {state.voices.map((voice) => (
            <div key={voice.id} className="flex flex-col gap-1 border-b border-border p-3 last:border-b-0">
              <div className="flex flex-wrap items-center gap-2">
                <strong className="mr-auto">{voice.name}</strong>
                <span className="text-sm text-text-muted">{voice.mine ? (voice.consent ? 'cloned with permission' : 'designed') : 'shared with you'}</span>
                {voice.mine && (
                  <>
                    <Button variant="secondary" onClick={() => shareVoice(voice)}>Share</Button>
                    <TwoClickButton label="Delete" confirm={`Delete ${voice.name}`} variant="secondary" onConfirm={run(async () => {
                      await audio(`voices/${encodeURIComponent(voice.id)}`, undefined, 'DELETE');
                      await refresh();
                      await changed();
                    })} />
                  </>
                )}
              </div>
              {voice.transcript && <p className="text-sm">“{voice.transcript}”</p>}
              {voice.mine && Boolean(voice.shared_with?.length) && <p className="text-sm text-text-muted">Shared with {voice.shared_with!.join(', ')}</p>}
              {voice.mine && voice.asset && <audio controls preload="none" className="mt-1 w-full" src={audioURL(voice.asset)} />}
            </div>
          ))}
          {!state.voices.length && <p className="p-3 text-text-muted">No voices yet.</p>}
        </div>
      </div>
    </section>
  );
}
