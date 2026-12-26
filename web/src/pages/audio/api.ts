/** The audio pages' shared calls into `/soundroom-api/…`: state, uploads, recordings and transcripts. */
import { ApiError, apiFetch } from '@jpkell/auth-client';
import { useEffect, useRef, useState } from 'react';

export const API = '/soundroom-api/';

/** An audio model the account may use. */
export interface AudioModel { id: string; translates?: boolean; capabilities?: { audio?: string; translates?: boolean } }
/** One timed piece of a transcript. */
export interface Segment { text: string; start?: number; end?: number; speaker?: string | number | null }
/** A transcript (`POST transcribe`). */
export interface Transcript { text: string; segments?: Segment[]; language?: string }
/** A private audio file: a recording, a reference voice or a generated take. */
export interface AudioAsset {
  id: string; filename: string; kind: string; seconds: number;
  metadata?: { transcripts?: Transcript[]; job?: string } & Record<string, unknown>;
}
/** `GET state?kinds=…`; `defaults` are the administrator's first model choices, `upload_mib` the account's upload limit and `speech` whether speech is offered, added by the console. */
export interface AudioState {
  models: AudioModel[]; assets: AudioAsset[]; next?: Record<string, string> | null;
  preferences?: Record<string, string>; defaults?: Record<string, string>; upload_mib?: number;
  voices?: { id: string; name: string }[]; speech?: boolean;
}

/** What apiFetch says when an error answer carries no message of its own. */
const UNEXPLAINED = 'Something went wrong.';

/**
 * A call to the audio proxy. A console page instead of JSON means the service in between gave up
 * waiting (QA-020): that is said, with the HTTP status, rather than a parser error.
 */
export async function audio<T>(path: string, json?: unknown, method?: string): Promise<T> {
  try {
    return await apiFetch<T>(API + path, { method: method ?? (json === undefined ? 'GET' : 'POST'), cache: 'no-store', ...(json === undefined ? {} : { json }) });
  } catch (why) {
    const status = why instanceof ApiError && why.message.startsWith(UNEXPLAINED) ? ` (HTTP ${why.status})` : '';
    if (why instanceof SyntaxError || status) {
      throw new Error(`The audio service did not answer in time${status}. A model request may still be waiting in line; check Requests before trying again.`);
    }
    throw why;
  }
}

/** The address a saved audio file plays from. */
export const audioURL = (id: string) => `${API}assets/${encodeURIComponent(id)}/content`;
/** The models of one audio kind. */
export const ofKind = (models: AudioModel[], kind: string) => models.filter((row) => row.capabilities?.audio === kind);

/** A file's bytes as base64. */
export function base64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1] ?? '');
    reader.onerror = () => reject(new Error('The file could not be read.'));
    reader.readAsDataURL(file);
  });
}

/** Save an audio file as a private asset of the given kind, refusing one over the account's limit. */
export async function upload(file: File, kind: string, limitMib?: number): Promise<AudioAsset> {
  if (limitMib && file.size > limitMib * 1024 * 1024) throw new Error(`Recordings are limited to ${limitMib} MiB.`);
  return audio<AudioAsset>('assets', { b64_audio: await base64(file), filename: file.name || 'recording.webm', kind });
}

/**
 * The microphone: `toggle` starts a recording and, pressed again, stops it and hands the file to
 * `done`. `status` says what is happening; `recording` is whether the microphone is on.
 */
export function useRecorder(done: (file: File) => Promise<void>, failed: (why: unknown) => void) {
  const media = useRef<MediaRecorder | null>(null);
  const [recording, setRecording] = useState(false);
  const [status, setStatus] = useState('');
  useEffect(() => () => { media.current?.stream.getTracks().forEach((track) => track.stop()); }, []);
  async function toggle() {
    try {
      if (media.current) { media.current.stop(); return; }
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('Recording needs HTTPS or localhost.');
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const pieces: Blob[] = [];
      const recorder = new MediaRecorder(stream);
      recorder.ondataavailable = (event) => pieces.push(event.data);
      recorder.onstop = async () => {
        stream.getTracks().forEach((track) => track.stop());
        media.current = null;
        setRecording(false);
        setStatus('Saving…');
        try {
          await done(new File(pieces, `recording-${new Date().toISOString().slice(0, 19).replace(/:/g, '')}.webm`, { type: pieces[0]?.type || 'audio/webm' }));
          setStatus('Saved.');
        } catch (why) { setStatus(''); failed(why); }
      };
      media.current = recorder;
      recorder.start();
      setRecording(true);
      setStatus('Recording…');
    } catch (why) { failed(why); }
  }
  return { toggle, recording, status, setStatus };
}

const stamp = (seconds: number) => new Date(seconds * 1000).toISOString().slice(11, 19);
const cue = (seconds: number, comma: boolean) => new Date(seconds * 1000).toISOString().slice(11, 23).replace('.', comma ? ',' : '.');
/** A segment's time and speaker, as the transcript shows them. */
export const segmentLabel = (part: Segment) => `${stamp(part.start ?? 0)}${part.speaker != null ? ` · ${part.speaker}` : ''}`;

/** A transcript as TXT, SRT, VTT or JSON; SRT and VTT use the real segment timings. */
export function formatted(transcript: Transcript, kind: 'txt' | 'srt' | 'vtt' | 'json'): string {
  const parts = transcript.segments?.length ? transcript.segments : [{ text: transcript.text, start: 0, end: 0 }];
  const who = (part: Segment) => (part.speaker != null ? `${part.speaker}: ` : '');
  if (kind === 'json') return JSON.stringify(transcript, null, 2);
  if (kind === 'txt') return `${parts.map((part) => who(part) + part.text).join('\n')}\n`;
  const blocks = parts.map((part, index) => `${kind === 'srt' ? `${index + 1}\n` : ''}${cue(part.start ?? 0, kind === 'srt')} --> ${cue(part.end ?? 0, kind === 'srt')}\n${who(part)}${part.text}`);
  return `${kind === 'vtt' ? 'WEBVTT\n\n' : ''}${blocks.join('\n\n')}\n`;
}
