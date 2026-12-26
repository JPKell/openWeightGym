import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Button, Card, Input, PageHeader, Skeleton } from '@jpkell/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { shellQuery } from '../api';
import { Labelled } from '../components/Labelled';
import { ButtonLink } from '../components/links';
import { NativeSelect } from '../components/NativeSelect';
import { Table, Td, Th, Tr } from '../components/Table';
import { keepInAddress, useAddressState } from '../hooks/address';
import { dirty, type SettingsSection } from './settings/api';
import { SectionCard, useSectionSaves } from './settings/Sections';
import { VoiceTabs } from './voice/VoiceTabs';

/** `GET /api/v1/system/voice` (`voice_settings_api` in `weightroom/app.py`). */
export interface VoiceSettingsFound {
  problem: string;
  machine: string;
  ready: number;
  calls: number;
  profiles: { id: string; sections: SettingsSection[] }[];
  gateway: SettingsSection[];
  speakers: { value: string; label: string }[];
  greetings: { source: string; speaker: number | string | null; texts: Record<string, string> } | null;
  greeting_names: string[];
  may_restart: boolean;
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const failure = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);

/**
 * Voice settings (System → Voice): the voice profiles and the gateway in a navigator beside the chosen one's settings
 * sections, then Preview a voice and Recorded greetings. The choice is kept in the address (`profile`); unsent
 * changes stay while switching. Voice's own settings are saved on its node (`machine`), the gateway's on the control node.
 */
export function VoiceSettings() {
  const queryClient = useQueryClient();
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const [machine] = useAddressState('machine', '');
  const [chosen, setChosen] = useAddressState('profile', '');
  const [said] = useAddressState('said', '');
  const [failed] = useAddressState('failed', '');
  const found = useQuery({
    queryKey: ['voice-settings', machine],
    queryFn: () => apiFetch<VoiceSettingsFound>('/api/v1/system/voice' + (machine ? `?machine=${encodeURIComponent(machine)}` : '')),
  });
  const data = found.data;
  const saves = useSectionSaves({
    refetch: () => queryClient.invalidateQueries({ queryKey: ['voice-settings'] }),
    nodeFor: (program) => (program === 'voice' && data?.machine ? { node: data.machine } : {}),
  });
  const choices = [
    ...(data?.profiles ?? []).map((one) => ({ key: one.id, title: capital(one.id), note: 'Conversation and voice', sections: one.sections })),
    { key: 'shared', title: 'Gateway', note: 'Hermes and capacity', sections: data?.gateway ?? [] },
  ];
  const current = choices.find((one) => one.key === chosen) ?? choices[0];
  const unsent = (sections: SettingsSection[]) =>
    sections.some((section) => section.programs.some((program) => program.settings.some((row) => dirty(row, saves.drafts))));
  const empty = data && !data.profiles.length && !data.gateway.length;

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-4" data-voice-settings>
      <PageHeader title="Voice settings" actions={<ButtonLink href="/docs/modules/voice">Help</ButtonLink>} />
      <VoiceTabs current="settings" />
      {data && (
        <Alert tone={data.ready ? 'success' : 'info'} title={`${data.ready} ways ready · ${data.calls} active call${data.calls === 1 ? '' : 's'}`}
          action={<ButtonLink href="/system/voice/status">Inspect readiness</ButtonLink>} />
      )}
      {said && (
        <Alert tone={failed ? 'danger' : 'success'} title={said}
          action={<Button variant="ghost" onClick={() => keepInAddress({ said: null, failed: null })}>Dismiss</Button>} />
      )}
      {data?.problem && <Alert tone="warning" title={data.problem} />}
      {found.isError && <Alert tone="danger" title={failure(found.error, 'Voice settings could not be loaded. Try again.')} />}
      {found.isPending && <Skeleton lines={8} />}
      {data && (
        <div className="grid gap-4 lg:grid-cols-[16rem_minmax(0,1fr)]">
          <nav aria-label="Voice profiles" className="flex flex-col gap-1">
            <p className="m-0 px-2 text-xs font-semibold uppercase text-text-muted">Profiles</p>
            {choices.map((one) => (
              <a key={one.key} href={`?profile=${encodeURIComponent(one.key)}`} aria-label={one.title} data-voice-choice={one.key}
                aria-current={one.key === current.key ? 'page' : undefined}
                onClick={(event) => { if (event.metaKey || event.ctrlKey || event.shiftKey) return; event.preventDefault(); setChosen(one.key); }}
                className={`block rounded-md border px-3 py-2 text-text no-underline transition-ui hover:bg-surface-sunken ${one.key === current.key ? 'border-highlight bg-highlight-soft' : 'border-transparent'}`}>
                <span className="flex items-center justify-between gap-2"><strong>{one.title}</strong>
                  {unsent(one.sections) && <span className="size-2 rounded-full bg-warning" aria-label="Unsaved changes" role="img" />}</span>
                <small className="block text-text-muted">{one.note}</small>
              </a>
            ))}
          </nav>
          <div className="flex min-w-0 flex-col gap-4">
            <section aria-label={current.key === 'shared' ? 'Gateway settings' : `${current.key} profile`} className="flex flex-col gap-4">
              {current.sections.map((section) => (
                <SectionCard key={section.key} section={section} saves={saves} mayRestart={data.may_restart} preferences={preferences} />
              ))}
              {!current.sections.length && !empty && <p className="m-0 text-text-muted">No editable settings reported for this choice.</p>}
            </section>
            {empty && (
              <Card title="Voice configuration">
                <p className="m-0 text-text-muted">No settings reported. Check the gateway and compute voice service in Components, then refresh this page.</p>
              </Card>
            )}
            <Preview speakers={data.speakers} />
            <Greetings data={data} />
            <Card title="Machine configuration">
              <p className="m-0">Listeners, paths and other machine-file values are read-only.{' '}
                <a href={`/settings/machine${data.machine ? `?machine=${encodeURIComponent(data.machine)}` : ''}`}>
                  Inspect machine configuration{data.machine ? ` for ${data.machine}` : ''}</a>.</p>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}

/** Preview a voice: one spoken sample from Voice's CPU synthesis, without changing the chosen voice. */
function Preview({ speakers }: { speakers: VoiceSettingsFound['speakers'] }) {
  const [speaker, setSpeaker] = useState(speakers[0]?.value ?? '');
  const [text, setText] = useState('Hello. What can I help you with?');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [audio, setAudio] = useState('');
  const player = useRef<HTMLAudioElement>(null);
  useEffect(() => { if (audio) player.current?.play()?.catch(() => undefined); }, [audio]);
  const generate = async () => {
    setBusy(true);
    setStatus('Generating preview…');
    try {
      const answer = await apiFetch<{ audio: string }>('/api/v1/system/voice/preview', { method: 'POST', json: { speaker: Number(speaker), text } });
      setAudio(`data:audio/wav;base64,${answer.audio}`);
      setStatus('');
    } catch (error) {
      setStatus(failure(error, 'Preview could not be generated.'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="Preview a voice">
      <form className="flex flex-col gap-3" data-voice-preview onSubmit={(event) => { event.preventDefault(); if (event.currentTarget.reportValidity()) void generate(); }}>
        <div className="grid gap-3 md:grid-cols-[1fr_2fr]">
          <Labelled id="preview-speaker" label="Voice">
            <NativeSelect id="preview-speaker" value={speaker} onChange={(event) => setSpeaker(event.target.value)} required choices={speakers} />
          </Labelled>
          <Labelled id="preview-text" label="Preview text">
            <Input id="preview-text" value={text} maxLength={300} required onChange={(event) => setText(event.target.value)} />
          </Labelled>
        </div>
        <div><Button type="submit" variant="primary" disabled={busy || !speakers.length}>Generate preview</Button></div>
        <p className="m-0 text-sm text-text-muted">Uses CPU speech synthesis on compute without changing the selected voice or starting a conversation. Speaker names are shown only for a recognized installed bundle.</p>
        <p className="m-0 text-sm text-danger" role="status">{status}</p>
        {audio && <audio ref={player} controls preload="none" className="max-w-full" src={audio} data-preview-audio />}
      </form>
    </Card>
  );
}

/** Recorded greetings: the recordings the control node plays now, and Regenerate all greetings. */
function Greetings({ data }: { data: VoiceSettingsFound }) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<{ text: string; failed: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const regenerate = async () => {
    setBusy(true);
    setStatus({ text: 'Regenerating…', failed: false });
    try {
      const answer = await apiFetch<{ said: string }>('/api/v1/system/voice/regenerate', { method: 'POST', json: data.machine ? { machine: data.machine } : {} });
      setStatus({ text: answer.said, failed: false });
      await queryClient.invalidateQueries({ queryKey: ['voice-settings'] });
    } catch (error) {
      setStatus({ text: failure(error, 'Greeting regeneration did not finish. The previous recordings remain available.'), failed: true });
    } finally {
      setBusy(false);
    }
  };
  const recorded = data.greetings;
  return (
    <Card title="Recorded greetings">
      {recorded && <p className="text-sm">{recorded.source}{recorded.speaker !== null && recorded.speaker !== undefined ? ` · Speaker ${recorded.speaker}` : ''}</p>}
      <p className="text-sm text-text-muted">These previews play the recordings currently used on the control node, including while compute is off. Edit the selected profile’s speaker and default-profile greeting texts above. Save changes, wait for Voice to report them, then regenerate to replace the complete control node cache.</p>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Button onClick={() => void regenerate()} disabled={busy}>Regenerate all greetings</Button>
        <span role="status" className={status?.failed ? 'text-sm text-danger' : 'text-sm text-text-muted'}>{status?.text ?? ''}</span>
      </div>
      <Table label="Recorded greetings" head={['Greeting', 'Recorded text', 'Preview']} empty="No recorded greetings. Regenerate greetings after saving a voice.">
        {data.greeting_names.map((name) => (
          <Tr key={name}>
            <Th scope="row">{name}</Th>
            <Td className="whitespace-normal">{recorded?.texts[name] || 'Recording text unavailable'}</Td>
            <Td><audio controls preload="none" className="max-w-full" aria-label={`${name} greeting`} src={`/system/voice/recordings?name=${encodeURIComponent(name)}`} /></Td>
          </Tr>
        ))}
      </Table>
    </Card>
  );
}
