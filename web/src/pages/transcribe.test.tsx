import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pageFor } from '../routes';
import { serve, show } from '../test/serve';
import { Transcribe } from './Transcribe';
import { formatted } from './audio/api';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); });

const transcript = { text: 'Hello there.', segments: [{ text: 'Hello there.', start: 0.25, end: 1.5, speaker: 'A' }] };

describe('Transcribe', () => {
  it('is the page for its address and exports with real timings', () => {
    expect(pageFor('/chat/transcribe')).toBe(Transcribe);
    expect(formatted(transcript, 'txt')).toBe('A: Hello there.\n');
    expect(formatted(transcript, 'srt')).toBe('1\n00:00:00,250 --> 00:00:01,500\nA: Hello there.\n');
    expect(formatted(transcript, 'vtt')).toBe('WEBVTT\n\n00:00:00.250 --> 00:00:01.500\nA: Hello there.\n');
    expect(JSON.parse(formatted(transcript, 'json'))).toEqual(transcript);
  });

  it('prefers the account’s model, offers translation and transcribes a chosen recording', async () => {
    const asked = serve({
      '/soundroom-api/state': {
        models: [{ id: 'asr', capabilities: { audio: 'transcription' } }, { id: 'whisper', capabilities: { audio: 'transcription', translates: true } }],
        assets: [{ id: 'a1', filename: 'meeting.wav', kind: 'recording', seconds: 4, metadata: {} }],
        preferences: { transcription_model: 'whisper' }, defaults: { transcription: 'asr' }, upload_mib: 25,
      },
      'POST /soundroom-api/transcribe': transcript,
    }, '/chat/transcribe');
    show(Transcribe);
    await waitFor(() => expect((document.getElementById('tr-model') as HTMLSelectElement).value).toBe('whisper'));
    expect(document.getElementById('tr-task-control')!.hidden).toBe(false);
    fireEvent.change(document.getElementById('tr-task')!, { target: { value: 'translate' } });
    expect((document.getElementById('tr-language') as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByText('meeting.wav'));
    fireEvent.click(screen.getByRole('button', { name: 'Translate to English' }));
    expect(await screen.findByText('Hello there.')).toBeTruthy();
    expect(asked).toContain('POST /soundroom-api/transcribe');
  });
});
