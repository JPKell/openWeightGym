import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Badge, Card, PageHeader, Skeleton, StatTile } from '@jpkell/ui';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { shellQuery } from '../api';
import { ButtonLink, Pills } from '../components/links';
import { Sub, Table, Td, Th, Tr } from '../components/Table';
import { TwoClickButton } from '../components/TwoClickButton';
import { useAddressState } from '../hooks/address';
import { usePolling } from '../hooks/polling';
import { formatInstant, type TimePreferences } from '../time';

/** One way into voice (weightroom/voice_status_views.py `workspace`): browser, desktop, phone or Hermes. */
export interface VoiceWay {
  key: string; name: string; can_start: boolean; reason: string; fix: string;
  configured?: boolean; listening?: boolean; last_success_at: string | null;
  last_rejection?: { at: string | null; reason: string } | null;
}
export interface VoiceCall {
  id: string; source: string; number?: string | null; account?: string | null; mode: string; profile: string;
  model?: string | null; duration_seconds?: number; turns: number; state: string;
}
export interface VoiceNumber {
  label: string; number: string; enabled: boolean; can_start: boolean; reason: string; caller_access: string;
  hour: { accepted: number; rejected: number }; day: { accepted: number; rejected: number };
}
export interface LatencyCell { value: number | null; target: number | null; within: boolean | null }
export interface Timing {
  source: string; mode: string; profile: string; model: string; revision: string; basis: string; label: string; count: number;
  cells: LatencyCell[];
}
export interface RecentTurn {
  at: string | null; session: string; turn: number; source: string; mode: string; basis: string;
  values: Record<string, number | string | undefined>;
}
export interface Profile { recognition: boolean; synthesis: boolean; model: boolean; can_start: boolean; reason?: string | null }

/** `GET /api/v1/voice/status`. */
export interface VoiceStatusPage {
  problem: string;
  entries: VoiceWay[];
  timings: Timing[];
  calls: VoiceCall[];
  numbers: VoiceNumber[];
  profiles: Record<string, Profile>;
  latency: { count: number; recent: RecentTurn[] };
  version: { commit?: string; uptime_seconds?: number };
  recordings: { source?: string; revision?: string };
}

export const voiceStatusQuery = { queryKey: ['voice-status'] as const, queryFn: () => apiFetch<VoiceStatusPage>('/api/v1/voice/status') };

const endCall = (id: string) => apiFetch<{ message: string }>(`/api/v1/voice/calls/${encodeURIComponent(id)}/end`, { method: 'POST' });

const TURN_TIMES = ['end_to_audio_seconds', 'final_to_audio_seconds', 'synthesis_seconds', 'audio_to_ack_seconds', 'clear_ack_seconds'];

function Ready({ ready, yes = 'Ready', no = 'Needs attention' }: { ready: boolean; yes?: string; no?: string }) {
  return <Badge tone={ready ? 'success' : 'warning'}>{ready ? yes : no}</Badge>;
}

const yesNo = (value?: boolean) => (value ? 'Yes' : 'No');

/** A percentile against its documented reference: the value, a meter up to twice the reference, and whether it is within. */
function Latency({ cell }: { cell: LatencyCell }) {
  if (cell.value === null) return <Td className="text-right">—</Td>;
  return (
    <Td className="whitespace-nowrap text-right">
      {cell.within === null ? cell.value : <Badge tone={cell.within ? 'success' : 'warning'}>{cell.value}</Badge>}
      {cell.target !== null && (
        <>
          <meter className="block w-full max-w-32" min={0} max={cell.target * 2} low={0} high={cell.target} optimum={0} value={cell.value}
            aria-label={`${cell.value} ms against ${cell.target} ms target`} />
          <Sub>{cell.within ? 'Within' : 'Over'} target ≤{cell.target}</Sub>
        </>
      )}
    </Td>
  );
}

const when = (at: string | null | undefined, preferences: TimePreferences, none: string) =>
  at ? <time dateTime={at}>{formatInstant(at, preferences)}</time> : none;

/** Whether some text on the page is selected: a refresh then waits, so copying is never interrupted. */
function useSelecting(): boolean {
  const [selecting, setSelecting] = useState(false);
  useEffect(() => {
    const changed = () => setSelecting(!(getSelection()?.isCollapsed ?? true));
    document.addEventListener('selectionchange', changed);
    return () => document.removeEventListener('selectionchange', changed);
  }, []);
  return selecting;
}

/**
 * Voice status (System → Voice → Status): whether a call can start on each way in, the active
 * calls (which a settings manager may end), profile readiness, latency against the documented
 * references, recent turns, telephone activity and gateway facts. Refreshes every five seconds,
 * waiting while text is selected; asking for status never wakes compute.
 */
export function VoiceStatus() {
  const queryClient = useQueryClient();
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const every = usePolling(5000, useSelecting());
  const page = useQuery({ ...voiceStatusQuery, placeholderData: keepPreviousData, refetchInterval: every });
  const [way, setWay] = useAddressState('way');
  const [said, setSaid] = useState<{ text: string; failed: boolean } | null>(null);
  const data = page.data;
  const error = page.error instanceof ApiError || page.error instanceof Error ? page.error.message : '';
  const ready = data?.entries.filter((entry) => entry.can_start).length ?? 0;
  const chosen = data?.entries.find((entry) => entry.key === way) ?? data?.entries[0];

  const end = async (call: VoiceCall) => {
    try {
      const done = await endCall(call.id);
      setSaid({ text: done.message, failed: false });
    } catch (failure) {
      setSaid({ text: failure instanceof Error ? failure.message : 'The call could not be ended.', failed: true });
    }
    await queryClient.invalidateQueries({ queryKey: voiceStatusQuery.queryKey });
  };
  const go = (href: string) => () => location.assign(href);

  return (
    <div data-voice-status>
      <PageHeader title="Voice status" actions={<ButtonLink href="/docs/modules/voice">Help</ButtonLink>} />
      <div className="mb-4">
        <Pills label="Voice administration" items={[
          { label: 'Settings', href: '/system/voice', current: false, go: go('/system/voice') },
          { label: 'Telephone', href: '/system/voice/telephone', current: false, go: go('/system/voice/telephone') },
          { label: 'Status', href: '/system/voice/status', current: true, go: () => undefined },
        ]} />
      </div>
      <div className="said mb-3" role="status" aria-live="polite">
        {said && <Alert tone={said.failed ? 'danger' : 'success'} title={said.text} />}
      </div>
      {error && <Alert tone="danger" title="Voice status could not be loaded">{error}</Alert>}
      {!data && !error && <Skeleton lines={8} />}
      {data && (
        <div id="voice-status-content">
          {data.problem && <div className="mb-3"><Alert tone="warning" title={data.problem} /></div>}
          <div className="voice-verdict mb-3">
            <Alert tone={ready ? 'success' : 'info'} title={`${ready} ways ready`}>
              {data.calls.length} active call{data.calls.length === 1 ? '' : 's'}
            </Alert>
          </div>
          <section aria-label="Calls can start" className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
            {data.entries.map((entry) => (
              <div key={entry.key}>
                <StatTile label={entry.name} value={entry.can_start ? '✓' : '—'} unit={entry.reason} tone={entry.can_start ? 'success' : undefined} />
                {!entry.can_start && <a className="text-sm" href={entry.fix}>Check setup</a>}
              </div>
            ))}
          </section>
          <div className="grid items-start gap-5 lg:grid-cols-[minmax(12rem,16rem)_minmax(0,1fr)]">
            <nav aria-label="Voice ways in" className="flex flex-col gap-2">
              {data.entries.map((entry) => (
                <a key={entry.key} href={`?way=${entry.key}`} data-voice-choice={entry.key} aria-label={entry.name}
                  aria-current={chosen?.key === entry.key ? 'true' : undefined}
                  onClick={(event) => { event.preventDefault(); setWay(entry.key); }}
                  className={`rounded-md border p-3 no-underline ${chosen?.key === entry.key ? 'border-highlight bg-highlight-soft' : 'border-border hover:bg-surface-sunken'}`}>
                  <span className="flex flex-wrap items-center justify-between gap-2">
                    <strong className="text-text">{entry.name}</strong>
                    <Ready ready={entry.can_start} />
                  </span>
                  <small className="mt-1 block text-text-muted">{entry.reason}</small>
                </a>
              ))}
            </nav>
            <div className="flex min-w-0 flex-col gap-4">
              {chosen && (
                <section data-voice-panel={chosen.key} aria-label={`${chosen.name} details`}>
                  <Card title={chosen.name}>
                    <div className="mb-2 flex items-center gap-2"><Ready ready={chosen.can_start} /><span>{chosen.reason}</span></div>
                    <dl className="mb-3 grid grid-cols-[minmax(10rem,auto)_1fr] gap-x-4 gap-y-1 text-sm">
                      <dt className="font-semibold">Configured / listening</dt><dd>{yesNo(chosen.configured)} / {yesNo(chosen.listening)}</dd>
                      <dt className="font-semibold">Last successful call</dt><dd>{when(chosen.last_success_at, preferences, 'No successful call reported')}</dd>
                    </dl>
                    <ButtonLink href={chosen.fix}>{chosen.key === 'telephone' ? 'Telephone setup' : 'Configure entry'}</ButtonLink>
                  </Card>
                </section>
              )}
              <div id="voice-active-calls">
                <Card title="Active calls">
                  <Table label="Active voice calls" head={['Source / number', 'Account', 'Mode / profile', 'Model', 'Duration', 'Turns / state', 'Action']}
                    empty="No active voice calls reported. Start a browser, desktop or telephone call to inspect it here.">
                    {data.calls.map((call) => (
                      <Tr key={call.id} data-call={call.id}>
                        <Th>{call.source}{call.number && <Sub>{call.number}</Sub>}</Th>
                        <Td>{call.account || 'Authorizing'}</Td>
                        <Td>{call.mode} / {call.profile}</Td>
                        <Td className="break-all">{call.model || 'Starting'}</Td>
                        <Td className="whitespace-nowrap">{Math.round(call.duration_seconds ?? 0)} s</Td>
                        <Td>{call.turns} / {call.state}</Td>
                        <Td>
                          <TwoClickButton label="End call" confirm="End this voice call and release its compute session?" variant="secondary"
                            ariaLabel={`End the ${call.source} call`} onConfirm={() => void end(call)} />
                        </Td>
                      </Tr>
                    ))}
                  </Table>
                </Card>
              </div>
              <Card title="Ways in">
                <Table label="Voice entry readiness" head={['Entry', 'Configured / listening', 'Can start', 'Reason', 'Last success / rejection']} empty="">
                  {data.entries.flatMap((entry) => [
                    <Tr key={entry.key} data-voice-way={entry.key}>
                      <Th>{entry.name}</Th>
                      <Td>{yesNo(entry.configured)} / {yesNo(entry.listening)}</Td>
                      <Td><Ready ready={entry.can_start} yes="Yes" no="No" /></Td>
                      <Td>{entry.reason}{!entry.can_start && <> <a href={entry.fix}>Fix setup</a></>}</Td>
                      <Td>
                        {when(entry.last_success_at, preferences, 'No successful call reported')}
                        {entry.last_rejection && <Sub>{when(entry.last_rejection.at, preferences, '—')} · {entry.last_rejection.reason}</Sub>}
                      </Td>
                    </Tr>,
                    ...(entry.key === 'telephone' ? data.numbers.map((number) => (
                      <Tr key={`number-${number.number}`}>
                        <Th><a href="/system/voice/telephone">{number.label}</a><Sub>{number.number}</Sub></Th>
                        <Td>{number.enabled ? 'Enabled' : 'Disabled'}</Td>
                        <Td><Ready ready={number.can_start} yes="Yes" no="No" /></Td>
                        <Td colSpan={2}>{number.reason}</Td>
                      </Tr>
                    )) : []),
                  ])}
                </Table>
              </Card>
              <Card title="Profiles">
                <Table label="Voice profile readiness" head={['Profile', 'Recognition', 'Synthesis', 'Model loaded', 'Can start', 'Reason']}
                  empty="No profile readiness reported. Check the compute voice service in Components.">
                  {Object.entries(data.profiles).map(([name, profile]) => (
                    <Tr key={name}>
                      <Th>{name}</Th>
                      {(['recognition', 'synthesis', 'model', 'can_start'] as const).map((key) => (
                        <Td key={key}><Ready ready={profile[key]} yes="Yes" no="No" /></Td>
                      ))}
                      <Td>{profile.reason || 'Ready'}</Td>
                    </Tr>
                  ))}
                </Table>
              </Card>
              <div id="voice-latency">
                <Card title="Voice latency">
                  <p className="mb-3 text-sm text-text-muted">
                    All measurements are in milliseconds (ms). End of speech → first audio reference: p50 ≤2500 ms, p95 ≤3000 ms.
                    Queue-clear acknowledgement reference: p95 ≤350 ms.
                  </p>
                  <Table label="Voice latency percentiles" end={[5, 6]}
                    head={['Source / mode', 'Profile / model', 'Endpoint basis', 'Measurement', 'Samples', 'p50 ms', 'p95 ms']}
                    empty="No timings reported. Complete a voice turn, then this view will update automatically.">
                    {data.timings.map((row, index) => (
                      <Tr key={index}>
                        <Td>{row.source} / {row.mode}</Td>
                        <Td className="break-all">{row.profile} / {row.model}<Sub>{row.revision}</Sub></Td>
                        <Td>{row.basis}</Td>
                        <Td>{row.label}</Td>
                        <Td>{row.count}</Td>
                        {row.cells.map((cell, place) => <Latency key={place} cell={cell} />)}
                      </Tr>
                    ))}
                  </Table>
                  <details id="voice-latency-limits" className="mt-3 text-sm">
                    <summary className="cursor-pointer font-semibold">Measurement limits</summary>
                    <p className="mt-2">Readiness observes already available services. Starting an authorized call may wake compute and prepare speech or models. Status checks never do that.</p>
                    <p className="mt-2">Timings retain up to 200 turns for at most 24 hours, separated by source, mode, profile, model revision and endpoint basis. Compute and gateway clocks are never subtracted across machines. Startup and tool turns need separate assessment.</p>
                    <p className="mt-2">Playback progress is a client or telephone acknowledgement. Queue cleared confirms only the application buffer; hardware sound may remain scheduled. These references do not qualify physical end-of-speech or speaker-stop latency. Missing acknowledgements remain unavailable. <a href="/docs/modules/voice">Voice operating guide</a></p>
                  </details>
                  <details id="voice-recent-turns" className="mt-3 text-sm">
                    <summary className="cursor-pointer font-semibold">Recent turns</summary>
                    <p className="my-2">{data.latency.count} retained; newest 20 shown.</p>
                    <Table label="Recent voice timings" head={['Checked', 'Session / turn', 'Source / mode', 'State / basis', 'Endpoint → audio ms', 'Final → audio ms', 'Synthesis ms', 'Audio → progress ms', 'Clear → ack ms']}
                      empty="No retained turn timings.">
                      {data.latency.recent.map((row) => (
                        <Tr key={`${row.session}-${row.turn}`}>
                          <Td>{when(row.at, preferences, '—')}</Td>
                          <Td>{row.session.slice(0, 8)} / {row.turn}</Td>
                          <Td>{row.source} / {row.mode}</Td>
                          <Td>{String(row.values.state ?? 'Unavailable')}<Sub>{row.basis}</Sub></Td>
                          {TURN_TIMES.map((key) => {
                            const seconds = row.values[key];
                            return <Td key={key}>{typeof seconds === 'number' ? Math.round(seconds * 10000) / 10 : '—'}</Td>;
                          })}
                        </Tr>
                      ))}
                    </Table>
                  </details>
                </Card>
              </div>
              <Card title="Telephone activity">
                <Table label="Telephone activity counts" head={['Number', 'Caller access', 'Accepted / rejected · 1 h', 'Accepted / rejected · 24 h']}
                  empty="No telephone numbers configured. Set up Telephone to enable calls.">
                  {data.numbers.map((number) => (
                    <Tr key={number.number}>
                      <Th><a href="/system/voice/telephone">{number.label}</a><Sub>{number.number}</Sub></Th>
                      <Td>{number.caller_access}</Td>
                      <Td>{number.hour.accepted} / {number.hour.rejected}</Td>
                      <Td>{number.day.accepted} / {number.day.rejected}</Td>
                    </Tr>
                  ))}
                </Table>
              </Card>
              <Card title="Facts">
                <dl className="grid grid-cols-[minmax(8rem,auto)_1fr] gap-x-4 gap-y-1 text-sm">
                  <dt className="font-semibold">Gateway version</dt><dd className="break-all">{data.version.commit || 'Not reported'}</dd>
                  <dt className="font-semibold">Uptime</dt><dd>{data.version.uptime_seconds !== undefined ? `${data.version.uptime_seconds} s` : 'Not reported'}</dd>
                  <dt className="font-semibold">Greetings</dt><dd>{data.recordings.source || 'Not reported'} · {data.recordings.revision || 'revision not reported'}</dd>
                  <dt className="font-semibold">Turnstile</dt><dd>Responding to this signed-in request</dd>
                </dl>
                <div className="mt-2"><a href="/log?q=voice">Voice events</a></div>
                <p className="mt-2 text-sm text-text-muted">
                  System logs cover compute node services. The gateway's own journal is on the control node: <code>journalctl --user -u voice-gateway</code>.
                </p>
              </Card>
            </div>
          </div>
          <p className="mt-4 text-sm text-text-muted">
            Refreshes every 5 seconds; pauses while text is selected. No utterance text, audio, PINs, credentials or full phone numbers appear here.
          </p>
        </div>
      )}
    </div>
  );
}
