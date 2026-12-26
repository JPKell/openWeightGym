import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Button, Card, Checkbox, Input, PageHeader, Skeleton } from '@jpkell/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { DisclosureCard } from '../components/DisclosureCard';
import { Labelled } from '../components/Labelled';
import { ButtonLink } from '../components/links';
import { NativeSelect } from '../components/NativeSelect';
import { Table, Td, Th, Tr } from '../components/Table';
import { TwoClickButton } from '../components/TwoClickButton';
import { useAddressState } from '../hooks/address';
import { formatInstant, type TimePreferences } from '../time';
import { shellQuery } from '../api';
import { More } from './settings/SettingField';
import { VoiceChoice } from './voice/VoiceChoice';
import { VoiceTabs } from './voice/VoiceTabs';

export interface Caller { number: string; account?: string; note?: string }
export interface PhoneNumber {
  number: string; label: string; enabled: boolean; greeting?: string; account: string; mode: string; profile: string; voice?: string;
  max_calls_per_hour?: number; callers?: { mode: string; entries?: Caller[] }; accept_user_numbers?: boolean;
  require_attested_caller_id?: boolean; refusal_greeting?: string; pin_saved?: boolean;
}
export interface Attempt { at: string; caller: string; account: string | null; outcome: string; reason: string | null; duration: number | null }
/** `GET /api/v1/system/voice/telephone` (`voice_telephone_api` in `weightroom/app.py`). */
export interface TelephoneFound {
  problem: string; legacy: boolean; verdict: { state: string; reason: string }; urls: string[];
  credentials: Record<'token' | 'api', { saved: boolean; changed?: string | null }>;
  telephone: { enabled: boolean; account_sid: string; public_url: string; numbers: PhoneNumber[] };
  public_port: number; port_pending: number | null; accounts: string[]; caller_accounts: string[];
  choices_by_account: Record<string, { profiles?: { id: string }[]; voices?: { id: string; name: string }[] }>;
  discovered: { sid: string; friendly_name: string; phone_number: string; voice_url?: string; voice_method?: string }[];
  routes: { caddy?: string; nginx?: string; tailscale?: boolean; funnel_command?: string; funnel_url?: string; cloudflared?: boolean; cloudflare?: string };
  activity: { label: string; number: string; day?: { accepted: number; rejected: number }; attempts?: Attempt[] }[];
  registered_numbers: { id: string; number: string; owner: string }[];
}
interface Outcome { name?: string; status?: string; connected?: boolean; message?: string; stages?: { stage: string; passed: boolean; ms: number | null }[] }
type Act = (fields: Record<string, unknown>) => Promise<boolean>;

const E164 = '\\+[1-9][0-9]{7,14}';
const failure = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);
const submit = (run: () => void) => (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); if (event.currentTarget.reportValidity()) run(); };
const masked = (number: string) => `+ ••• ••• ${number.slice(-4)}`;

/** A card that opens and closes on its own (the Jinja `card(title, open=…)`). */
function Folding({ title, open, children, id }: { title: string; open: boolean; children: ReactNode; id?: string }) {
  const [shown, setShown] = useState(open);
  return <DisclosureCard id={id} title={title} open={shown} onToggle={setShown}><div className="flex flex-col gap-3">{children}</div></DisclosureCard>;
}

function Code({ children }: { children: ReactNode }) {
  return <pre className="m-0 max-w-full overflow-x-auto rounded-md bg-surface-sunken p-2 text-sm"><code>{children}</code></pre>;
}

/**
 * Telephone (System → Voice → Telephone): a navigator of the configured numbers, Setup and Test and activity, the
 * chosen one kept in the address (`number`). Each number has its settings and caller access; Setup holds the Twilio
 * account, public address and route, credentials (write-only) and number discovery; the last holds simulation, phone
 * accounts, recent activity and registered user numbers. Unsent number fields stay while switching; secrets never do.
 */
export function Telephone() {
  const queryClient = useQueryClient();
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const [chosen, setChosen] = useAddressState('number', '');
  const found = useQuery({ queryKey: ['telephone'], queryFn: () => apiFetch<TelephoneFound>('/api/v1/system/voice/telephone') });
  const [said, setSaid] = useState<{ text: string; failed: boolean } | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Partial<PhoneNumber>>>({});
  const [round, setRound] = useState(0);  // how many actions ran: a typed secret is dropped after each
  const data = found.data;

  const act: Act = async (fields) => {
    setRound((before) => before + 1);
    try {
      const answer = await apiFetch<{ said: string; result?: Outcome; url?: string }>('/api/v1/system/voice/telephone', { method: 'POST', json: fields });
      if (answer.url) { location.assign(answer.url); return true; }
      setSaid({ text: answer.said, failed: false });
      setOutcome(answer.result ?? null);
      await queryClient.invalidateQueries({ queryKey: ['telephone'] });
      return true;
    } catch (error) {
      setSaid({ text: failure(error, 'Telephone settings could not be saved. Check the gateway.'), failed: true });
      return false;
    }
  };

  const numbers = data?.telephone.numbers ?? [];
  const keys = [...numbers.map((one) => one.number), 'setup', 'tools'];
  const current = keys.includes(chosen) ? chosen : keys[0];
  const connected = (number: string) => !!data?.discovered.some((one) => one.phone_number === number && one.voice_url === data.urls[0] && one.voice_method === 'POST');
  const ready = data && ['Ready', 'Receiving calls'].includes(data.verdict.state);

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-4" data-telephone>
      <PageHeader title="Telephone" actions={<ButtonLink href="/docs/operations/telephone">Help</ButtonLink>} />
      <VoiceTabs current="telephone" />
      {data && <Alert tone={ready ? 'success' : 'info'} title={`${data.verdict.state} · ${data.verdict.reason}`} />}
      <div className="said" role="status" aria-live="polite">{said && <Alert tone={said.failed ? 'danger' : 'success'} title={said.text} />}</div>
      {data?.problem && <Alert tone="warning" title={data.problem} />}
      {outcome?.name && <Alert tone="success" title={`Twilio account: ${outcome.name} · ${outcome.status ?? ''}`} />}
      {outcome?.connected !== undefined && <Alert tone={outcome.connected ? 'success' : 'warning'} title={outcome.connected ? 'Number connected to this gateway.' : 'Twilio has not confirmed the requested Voice URL.'} />}
      {outcome?.message && <Alert tone="warning" title={outcome.message} />}
      {outcome?.stages && (
        <Card title="Simulation results">
          <Table label="Simulation results" head={['Stage', 'Result', 'Time (ms)']} empty="No stages reported.">
            {outcome.stages.map((stage) => (
              <Tr key={stage.stage}><Th scope="row">{stage.stage}</Th><Td>{stage.passed ? 'Passed' : 'Failed'}</Td><Td>{stage.ms ?? 'Unavailable'}</Td></Tr>
            ))}
          </Table>
        </Card>
      )}
      {found.isError && <Alert tone="danger" title={failure(found.error, 'Telephone could not be loaded. Try again.')} />}
      {found.isPending && <Skeleton lines={8} />}
      {data && (
        <div className="grid gap-4 lg:grid-cols-[16rem_minmax(0,1fr)]">
          <nav aria-label="Telephone numbers" className="flex flex-col gap-1">
            <p className="m-0 px-2 text-xs font-semibold uppercase text-text-muted">Numbers</p>
            {numbers.map((one) => {
              const day = data.activity.find((row) => row.label === one.label)?.day;
              const mode = one.callers?.mode ?? 'allowlist';
              return <VoiceChoice key={one.number} query="number" value={one.number} title={one.label} current={current === one.number}
                note={`${masked(one.number)} · ${connected(one.number) ? 'Connected' : 'Connection unconfirmed'} · ${day?.accepted ?? 0} calls / 24 h`}
                badge={mode.charAt(0).toUpperCase() + mode.slice(1)} ok={one.enabled} unsent={!!drafts[one.number]} choose={() => setChosen(one.number)} />;
            })}
            <VoiceChoice query="number" value="setup" title="Setup" note="Account, credentials, public route and numbers" current={current === 'setup'} choose={() => setChosen('setup')} />
            <VoiceChoice query="number" value="tools" title="Test and activity" note="Simulation, phone accounts and registered users" current={current === 'tools'} choose={() => setChosen('tools')} />
          </nav>
          <div className="min-w-0">
            {numbers.map((one, index) => (
              <section key={one.number} hidden={current !== one.number} aria-label={`${one.label} settings`} className="flex flex-col gap-4">
                <NumberEditor number={one} index={index + 1} data={data} draft={drafts[one.number] ?? {}} act={act}
                  setDraft={(next) => setDrafts((before) => {
                    const { [one.number]: _, ...rest } = before;
                    return next ? { ...rest, [one.number]: next } : rest;
                  })} />
                <CallerAccess number={one} index={index + 1} accounts={data.caller_accounts} act={act} />
              </section>
            ))}
            <section hidden={current !== 'setup'} aria-label="Telephone setup" className="flex flex-col gap-4">
              <Setup data={data} act={act} round={round} />
            </section>
            <section hidden={current !== 'tools'} aria-label="Telephone tests and activity" className="flex flex-col gap-4">
              <Tools data={data} act={act} preferences={preferences} />
            </section>
          </div>
        </div>
      )}
    </div>
  );
}

/** One number's settings: whether it accepts calls, its label and greeting, the phone account, mode, profile, voice and rate. */
function NumberEditor({ number, index, data, draft, setDraft, act }: {
  number: PhoneNumber; index: number; data: TelephoneFound; draft: Partial<PhoneNumber>; setDraft: (draft: Partial<PhoneNumber> | null) => void; act: Act;
}) {
  const prefix = `phone-${index}`;
  const value = { ...number, max_calls_per_hour: number.max_calls_per_hour ?? 60, ...draft };
  const set = (name: keyof PhoneNumber, next: unknown) => setDraft({ ...draft, [name]: next });
  const choices = data.choices_by_account[number.account] ?? {};
  const voices = choices.voices ?? [];
  const accounts = data.accounts.includes(number.account) ? data.accounts : [...data.accounts, number.account];
  const save = async () => {
    if (await act({ action: 'save_number', number: number.number, enabled: value.enabled, label: value.label, greeting: value.greeting ?? '',
      account: value.account, mode: value.mode, profile: value.profile, voice: value.voice ?? '', max_calls_per_hour: String(value.max_calls_per_hour) })) setDraft(null);
  };
  return (
    <Card title={`${number.label} · ${number.number}`}>
      <form noValidate={false} className="flex flex-col gap-3" onSubmit={submit(() => void save())}>
        <Checkbox id={`${prefix}-enabled`} label="Accept calls on this number" checked={value.enabled} onCheckedChange={(on) => set('enabled', on)} />
        <Labelled id={`${prefix}-label`} label="Label">
          <Input id={`${prefix}-label`} value={value.label} maxLength={64} required onChange={(event) => set('label', event.target.value)} />
        </Labelled>
        <Labelled id={`${prefix}-greeting`} label="Greeting">
          <Input id={`${prefix}-greeting`} value={value.greeting ?? ''} maxLength={300} onChange={(event) => set('greeting', event.target.value)} />
        </Labelled>
        <div className="grid gap-3 md:grid-cols-2">
          <Labelled id={`${prefix}-account`} label="Phone account">
            <NativeSelect id={`${prefix}-account`} value={value.account} onChange={(event) => set('account', event.target.value)}
              choices={accounts.map((one) => ({ value: one, label: data.accounts.includes(one) ? one : `${one} (create before enabling)` }))} />
            <a className="text-sm" href={`/users/${encodeURIComponent(number.account)}`}>Models, tools and limits</a>
          </Labelled>
          <Labelled id={`${prefix}-mode`} label="Conversation mode">
            <NativeSelect id={`${prefix}-mode`} value={value.mode} onChange={(event) => set('mode', event.target.value)}
              choices={['direct', 'hermes'].map((one) => ({ value: one, label: one }))} />
          </Labelled>
          <Labelled id={`${prefix}-profile`} label="Voice profile">
            <NativeSelect id={`${prefix}-profile`} value={value.profile} onChange={(event) => set('profile', event.target.value)}
              choices={[number.profile, ...(choices.profiles ?? []).map((one) => one.id).filter((one) => one !== number.profile)].map((one) => ({ value: one, label: one }))} />
          </Labelled>
          <Labelled id={`${prefix}-voice`} label="SoundRoom voice">
            <NativeSelect id={`${prefix}-voice`} value={value.voice ?? ''} onChange={(event) => set('voice', event.target.value)}
              choices={[{ value: '', label: 'Profile voice' }, ...voices.map((one) => ({ value: one.id, label: one.name })),
                ...(number.voice && !voices.some((one) => one.id === number.voice) ? [{ value: number.voice, label: `${number.voice} (not currently available)` }] : [])]} />
          </Labelled>
          <Labelled id={`${prefix}-limit`} label="Maximum calls per hour">
            <Input id={`${prefix}-limit`} type="number" min={1} max={10000} required value={String(value.max_calls_per_hour)}
              onChange={(event) => set('max_calls_per_hour', event.target.value)} />
          </Labelled>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" variant="primary">Save number</Button>
          <TwoClickButton label="Remove number" variant="danger" confirm="Remove this number from the gateway? It remains in your Twilio account."
            onConfirm={() => void act({ action: 'remove_number', number: number.number })} />
        </div>
      </form>
    </Card>
  );
}

/** Who may call one number: anyone, an allowlist or a PIN; verified user numbers; the keypad PIN and the allowlist itself. */
function CallerAccess({ number, index, accounts, act }: { number: PhoneNumber; index: number; accounts: string[]; act: Act }) {
  const prefix = `phone-access-${index}`;
  const access = number.callers ?? { mode: 'allowlist', entries: [] };
  const entries = access.entries ?? [];
  const [mode, setMode] = useState(access.mode);
  const [users, setUsers] = useState(number.accept_user_numbers ?? access.mode !== 'anyone');
  const [attested, setAttested] = useState(number.require_attested_caller_id ?? true);
  const [refusal, setRefusal] = useState(number.refusal_greeting ?? '');
  const [pin, setPin] = useState('');
  const [caller, setCaller] = useState({ number: '', note: '', account: '' });
  return (
    <Card title="Caller access">
      <form className="flex flex-col gap-2" onSubmit={submit(() => void act({ action: 'save_access', number: number.number, access_mode: mode,
        accept_user_numbers: users, require_attested_caller_id: attested, refusal_greeting: refusal }))}>
        <Labelled id={`${prefix}-mode`} label="Who may call">
          <NativeSelect id={`${prefix}-mode`} value={mode} onChange={(event) => setMode(event.target.value)}
            choices={[{ value: 'anyone', label: 'Anyone' }, { value: 'allowlist', label: 'Allowlist' }, { value: 'pin', label: 'PIN' }]} />
        </Labelled>
        <p className="m-0 text-sm text-text-muted">Anyone allows public calls charged to your Twilio account and your configured models. Allowlist admits known callers; PIN asks other callers for a keypad code.</p>
        <Checkbox id={`${prefix}-accept_user_numbers`} label="Accept verified users’ registered numbers" checked={users} onCheckedChange={setUsers} />
        <Checkbox id={`${prefix}-require_attested_caller_id`} label="Require fully attested caller ID for allowlist matches" checked={attested} onCheckedChange={setAttested} />
        <p className="m-0 text-sm text-text-muted">Caller ID can be spoofed. Without full attestation, a saved PIN permits a call as the phone account; it never selects the matched personal account.</p>
        <Labelled id={`${prefix}-refusal`} label="Refusal greeting">
          <Input id={`${prefix}-refusal`} maxLength={300} value={refusal} onChange={(event) => setRefusal(event.target.value)} />
        </Labelled>
        <div><Button type="submit" variant="primary">Save caller access</Button></div>
      </form>
      <More summary="Keypad PIN">
        <p>{number.pin_saved ? 'Saved' : 'No PIN saved'}. PINs are stored as salted hashes and never shown again.</p>
        <form className="flex flex-col gap-2" onSubmit={submit(() => { const typed = pin; setPin(''); void act({ action: 'set_pin', number: number.number, pin: typed }); })}>
          <Labelled id={`${prefix}-pin`} label="New PIN (4–12 digits)">
            <Input id={`${prefix}-pin`} type="password" inputMode="numeric" pattern="[0-9]{4,12}" maxLength={12} autoComplete="new-password" required
              value={pin} onChange={(event) => setPin(event.target.value)} />
          </Labelled>
          <div className="flex flex-wrap gap-2">
            <Button type="submit">Save PIN</Button>
            {number.pin_saved && <TwoClickButton label="Remove PIN" variant="danger" confirm="Remove this number’s PIN? Unlisted callers will no longer pass a PIN challenge."
              onConfirm={() => void act({ action: 'remove_pin', number: number.number })} />}
          </div>
        </form>
      </More>
      <More summary={`Allowlist · ${entries.length} entries`}>
        <Table label={`${number.label} allowlist`} head={['Caller', 'Account', 'Note', 'Action']} empty="No callers yet. Add a caller below or enable verified user numbers.">
          {entries.map((entry) => (
            <Tr key={entry.number}>
              <Th scope="row">{entry.number}</Th><Td>{entry.account || number.account}</Td><Td>{entry.note}</Td>
              <Td><TwoClickButton label="Remove caller" variant="danger" confirm="Remove this caller from the allowlist?"
                onConfirm={() => void act({ action: 'remove_caller', number: number.number, caller_number: entry.number })} /></Td>
            </Tr>
          ))}
        </Table>
        <form className="mt-2 flex flex-col gap-2" onSubmit={submit(async () => {
          if (await act({ action: 'add_caller', number: number.number, caller_number: caller.number, caller_note: caller.note, caller_account: caller.account })) setCaller({ number: '', note: '', account: '' });
        })}>
          <div className="grid gap-2 md:grid-cols-2">
            <Labelled id={`${prefix}-caller_number`} label="Caller number (E.164)">
              <Input id={`${prefix}-caller_number`} maxLength={16} pattern={E164} required value={caller.number} onChange={(event) => setCaller({ ...caller, number: event.target.value })} />
            </Labelled>
            <Labelled id={`${prefix}-caller_note`} label="Note">
              <Input id={`${prefix}-caller_note`} maxLength={300} value={caller.note} onChange={(event) => setCaller({ ...caller, note: event.target.value })} />
            </Labelled>
          </div>
          <Labelled id={`${prefix}-account`} label="Account the call runs as">
            <NativeSelect id={`${prefix}-account`} value={caller.account} onChange={(event) => setCaller({ ...caller, account: event.target.value })}
              choices={[{ value: '', label: `${number.account} (phone account)` }, ...accounts.filter((one) => one !== number.account).map((one) => ({ value: one, label: one }))]} />
          </Labelled>
          <p className="m-0 text-sm text-text-muted">Personal accounts need voice access. Their models, tools and limits apply.</p>
          <div><Button type="submit">Add caller</Button></div>
        </form>
      </More>
    </Card>
  );
}

/** Setup: importing a machine-file number, the Twilio account and public address, the public route, credentials and numbers. */
function Setup({ data, act, round }: { data: TelephoneFound; act: Act; round: number }) {
  const telephone = data.telephone;
  const [legacy, setLegacy] = useState({ number: '', label: 'Legacy' });
  const [setup, setSetup] = useState({ enabled: telephone.enabled, account_sid: telephone.account_sid, public_url: telephone.public_url, public_port: String(data.public_port) });
  const [secrets, setSecrets] = useState({ token: '', api_sid: '', api_secret: '' });
  // A typed secret never outlives the next action (any save or check), as the Jinja page dropped it.
  useEffect(() => setSecrets({ token: '', api_sid: '', api_secret: '' }), [round]);
  const [added, setAdded] = useState({ number: '', label: '' });
  const routes = data.routes;
  const saveCredentials = () => { const typed = secrets; setSecrets({ token: '', api_sid: '', api_secret: '' }); void act({ action: 'save_credentials', ...typed }); };
  const state = (kind: 'token' | 'api') => (data.credentials[kind].saved ? 'Saved; enter a new value to replace it.' : 'Not saved.');
  return (
    <>
      {data.legacy && (
        <Card title="Set in the machine file">
          <p>The existing Twilio configuration and exact signed URLs remain in force. Import its account, profile and credential file references; enter the Twilio number to replace legacy catch-all routing.</p>
          <form className="flex flex-col gap-2" onSubmit={(event) => event.preventDefault()}>
            <Labelled id="import-number" label="Existing Twilio number (E.164)">
              <Input id="import-number" pattern={E164} required value={legacy.number} onChange={(event) => setLegacy({ ...legacy, number: event.target.value })} />
            </Labelled>
            <Labelled id="import-label" label="Label">
              <Input id="import-label" maxLength={64} required value={legacy.label} onChange={(event) => setLegacy({ ...legacy, label: event.target.value })} />
            </Labelled>
            <div><TwoClickButton label="Import to site settings" variant="primary" confirm="Import this number into site settings? Other destination numbers will no longer be accepted."
              disabled={!new RegExp(`^${E164}$`).test(legacy.number) || !legacy.label.trim()}
              onConfirm={() => void act({ action: 'import_legacy', ...legacy })} /></div>
          </form>
        </Card>
      )}
      {!data.legacy && (
        <Folding title="Account and public address" open={!telephone.public_url}>
          <form className="flex flex-col gap-3" onSubmit={submit(() => void act({ action: 'save_setup', ...setup }))}>
            <Checkbox id="telephone-enabled" label="Enable telephone calls" checked={setup.enabled} onCheckedChange={(on) => setSetup({ ...setup, enabled: on })} />
            <div className="grid gap-3 md:grid-cols-2">
              <Labelled id="telephone-account_sid" label="Twilio Account SID">
                <Input id="telephone-account_sid" pattern="AC[0-9a-fA-F]{32}" required value={setup.account_sid} onChange={(event) => setSetup({ ...setup, account_sid: event.target.value })} />
              </Labelled>
              <Labelled id="telephone-public_url" label="Public HTTPS address">
                <Input id="telephone-public_url" type="url" placeholder="https://voice.example.com" required value={setup.public_url} onChange={(event) => setSetup({ ...setup, public_url: event.target.value })} />
              </Labelled>
              <Labelled id="telephone-public-port" label="Public port">
                <Input id="telephone-public-port" type="number" min={1} max={65535} required value={setup.public_port} onChange={(event) => setSetup({ ...setup, public_port: event.target.value })} />
                <p className="m-0 text-sm text-text-muted">Port changes apply after the voice gateway restarts.</p>
              </Labelled>
            </div>
            <div><Button type="submit" variant="primary">Save setup</Button></div>
            {data.port_pending !== null && <p className="m-0 text-sm text-warning">Public port {data.port_pending} is saved; port {data.public_port} remains in force until the gateway restarts.</p>}
          </form>
        </Folding>
      )}
      <Folding title="Public route" open={!telephone.public_url}>
        <p className="m-0">Forward public HTTPS and WebSockets to the gateway’s public port. These commands are shown for you to run; the panel does not change your network.</p>
        <More summary="Own reverse proxy · Caddy or nginx" open>
          <p>Replace <code>voice.example.com</code> with your domain. If the proxy runs elsewhere, replace <code>127.0.0.1</code> with the gateway’s reachable address. Forward only the public listener.</p>
          <Code>{routes.caddy || 'Route instructions are unavailable until the gateway answers.'}</Code>
          {routes.nginx && <div className="mt-2"><Code>{routes.nginx}</Code></div>}
        </More>
        <More summary="Tailscale Funnel">
          <p>{routes.tailscale ? 'Tailscale detected.' : 'Install and sign in to Tailscale first.'} Enable Funnel for this node under your tailnet’s policy.</p>
          <Code>{routes.funnel_command || 'tailscale funnel --bg http://127.0.0.1:8081'}</Code>
          <p>Public address: <code className="break-all">{routes.funnel_url || 'https://node.your-tailnet.ts.net'}</code></p>
        </More>
        <More summary="Cloudflare Tunnel">
          <p>{routes.cloudflared ? 'cloudflared detected.' : 'Install cloudflared first.'} Create a tunnel for your domain and use this ingress configuration, then run your named tunnel.</p>
          <Code>{routes.cloudflare || 'Route instructions are unavailable until the gateway answers.'}</Code>
        </More>
        <div><Button onClick={() => void act({ action: 'check_route' })}>Check from outside</Button></div>
        <p className="m-0 text-sm text-text-muted">Sends a signed HTTPS probe through your public address. No call or compute session is started. Use simulation afterwards to check spoken audio and WebSockets. <a href="/docs/operations/telephone">Telephone guide</a></p>
      </Folding>
      {!data.legacy && (
        <>
          <Folding title="Twilio credentials" open={!data.credentials.token.saved} id="voice-phone-credentials">
            <form className="flex flex-col gap-3" onSubmit={submit(saveCredentials)} autoComplete="off">
              <Labelled id="telephone-token" label="Auth token">
                <Input id="telephone-token" type="password" autoComplete="new-password" value={secrets.token} onChange={(event) => setSecrets({ ...secrets, token: event.target.value })} />
                <p className="m-0 text-sm text-text-muted">{state('token')}</p>
              </Labelled>
              <div className="grid gap-3 md:grid-cols-2">
                <Labelled id="telephone-api-sid" label="API key SID (recommended)">
                  <Input id="telephone-api-sid" type="password" autoComplete="new-password" maxLength={34} value={secrets.api_sid} onChange={(event) => setSecrets({ ...secrets, api_sid: event.target.value })} />
                </Labelled>
                <Labelled id="telephone-api-secret" label="API key secret">
                  <Input id="telephone-api-secret" type="password" autoComplete="new-password" value={secrets.api_secret} onChange={(event) => setSecrets({ ...secrets, api_secret: event.target.value })} />
                  <p className="m-0 text-sm text-text-muted">{state('api')}</p>
                </Labelled>
              </div>
              <p className="m-0 text-sm text-text-muted">Empty fields keep saved credentials. The auth token verifies signed calls; the optional API key handles Twilio API requests.</p>
              <div className="flex flex-wrap gap-2">
                <Button type="submit" variant="primary">Save credentials</Button>
                {(['token', 'api'] as const).filter((kind) => data.credentials[kind].saved).map((kind) => {
                  const label = kind === 'token' ? 'auth token' : 'API key';
                  return <TwoClickButton key={kind} label={`Remove ${label}`} variant="danger"
                    confirm={`Remove the saved ${label}? ${kind === 'token' ? 'Removing the auth token stops telephone admission.' : ''}`.trim()}
                    onConfirm={() => void act({ action: 'remove_credential', kind })} />;
                })}
              </div>
            </form>
          </Folding>
          <div><Button onClick={() => void act({ action: 'check_credentials' })}>Check credentials</Button></div>
        </>
      )}
      <More summary="Manual webhook configuration">
        <p>In Twilio’s console, set the number’s Voice URL to <code className="break-all">{data.urls[0] || 'Save the public HTTPS address first.'}</code> with method <strong>POST</strong>. Media uses <code className="break-all">{data.urls[1] || 'the same public route over WSS'}</code>.</p>
      </More>
      {!data.legacy && (
        <Folding title="Telephone numbers" open={!telephone.numbers.length}>
          <div><Button onClick={() => void act({ action: 'find_numbers' })}>Find my numbers</Button></div>
          {data.discovered.length > 0 && (
            <Table label="Twilio numbers" head={['Twilio number', 'Voice URL', 'Connection', 'Action']} empty="No numbers found.">
              {data.discovered.map((one) => (
                <Tr key={one.sid}>
                  <Th scope="row">{one.friendly_name}<span className="block text-sm">{one.phone_number}</span></Th>
                  <Td className="break-all whitespace-normal">{one.voice_url || 'Not set'}</Td>
                  <Td>{one.voice_url === data.urls[0] && one.voice_method === 'POST' ? 'Connected here' : 'Not connected here'}</Td>
                  <Td><div className="flex flex-wrap gap-1">
                    <Button onClick={() => void act({ action: 'connect_number', sid: one.sid })}>Connect</Button>
                    {!telephone.numbers.some((number) => number.number === one.phone_number) && <Button onClick={() => void act({ action: 'add_number', number: one.phone_number })}>Add</Button>}
                  </div></Td>
                </Tr>
              ))}
            </Table>
          )}
          <form className="grid gap-2 md:grid-cols-[1fr_1fr_auto] md:items-end" onSubmit={submit(async () => {
            if (await act({ action: 'add_number', ...added })) setAdded({ number: '', label: '' });
          })}>
            <Labelled id="new-phone-number" label="Number (E.164)">
              <Input id="new-phone-number" placeholder="+15555550123" pattern={E164} required value={added.number} onChange={(event) => setAdded({ ...added, number: event.target.value })} />
            </Labelled>
            <Labelled id="new-phone-label" label="Label">
              <Input id="new-phone-label" maxLength={64} required value={added.label} onChange={(event) => setAdded({ ...added, label: event.target.value })} />
            </Labelled>
            <Button type="submit" variant="primary">Add number</Button>
          </form>
        </Folding>
      )}
    </>
  );
}

/** Test and activity: simulate a call, create or rotate phone accounts, recent attempts and registered user numbers. */
function Tools({ data, act, preferences }: { data: TelephoneFound; act: Act; preferences: TimePreferences }) {
  const numbers = data.telephone.numbers;
  const [simulate, setSimulate] = useState({ number: numbers[0]?.number ?? '', caller: '+15555550123' });
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <>
      {numbers.length > 0 && (
        <Card title="Test a number">
          <p>Simulation sends a signed call through your public route and waits for spoken audio and playback marks. It uses compute; it never dials a telephone.</p>
          <form className="flex flex-col gap-2" onSubmit={submit(async () => { setBusy(true); await act({ action: 'simulate', ...simulate }); setBusy(false); })}>
            <Labelled id="simulate-number" label="Destination">
              <NativeSelect id="simulate-number" value={simulate.number} onChange={(event) => setSimulate({ ...simulate, number: event.target.value })}
                choices={numbers.map((one) => ({ value: one.number, label: one.label }))} />
            </Labelled>
            <Labelled id="simulate-caller" label="Simulated caller (must pass caller access)">
              <Input id="simulate-caller" pattern={E164} required value={simulate.caller} onChange={(event) => setSimulate({ ...simulate, caller: event.target.value })} />
            </Labelled>
            <div><Button type="submit" disabled={busy}>{busy ? 'Simulating…' : 'Simulate a call'}</Button></div>
          </form>
        </Card>
      )}
      {!data.legacy && (
        <Card title="Phone accounts">
          <p>Each telephone number runs calls as a normal app account. Configure models, tools and limits on its Users page.</p>
          <form className="flex flex-col gap-2" onSubmit={submit(() => void act({ action: 'create_account', label }))}>
            <Labelled id="phone-account-label" label="Account label">
              <Input id="phone-account-label" pattern="[a-z0-9_\-]{0,50}" maxLength={50} aria-describedby="phone-account-help" value={label} onChange={(event) => setLabel(event.target.value)} />
            </Labelled>
            <p id="phone-account-help" className="m-0 text-sm text-text-muted">Leave empty for voice-phone, or enter a label for voice-phone-&lt;label&gt;.</p>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="primary">Create phone account</Button>
              <TwoClickButton label="Rotate key" confirm="Rotate this phone account’s API key? The old key will stop working." onConfirm={() => void act({ action: 'rotate_account', label })} />
            </div>
          </form>
        </Card>
      )}
      <Card title="Recent phone activity">
        {data.activity.length ? data.activity.map((number) => (
          <div key={number.label} className="mb-4 last:mb-0">
            <p><strong>{number.label}</strong> · {number.number} · {number.day?.accepted ?? 0} accepted / {number.day?.rejected ?? 0} rejected in 24 hours</p>
            <Table label={`${number.label} recent phone activity`} head={['Time', 'Caller', 'Account', 'Outcome', 'Reason', 'Duration']} empty="No inbound attempts reported for this number.">
              {(number.attempts ?? []).slice(0, 20).map((row, index) => (
                <Tr key={index}>
                  <Td>{formatInstant(row.at, preferences)}</Td><Td>{row.caller}</Td><Td>{row.account || '—'}</Td><Td>{row.outcome}</Td>
                  <Td>{row.reason || '—'}</Td><Td>{row.duration === null || row.duration === undefined ? '—' : `${row.duration} s`}</Td>
                </Tr>
              ))}
            </Table>
          </div>
        )) : <p className="m-0 text-text-muted">Phone activity appears here after a configured number receives a call.</p>}
      </Card>
      {data.registered_numbers.length > 0 && (
        <Card title="Phone numbers">
          <Table label="Phone numbers" head={['Number', 'Account', 'Action']} empty="No verified phone numbers.">
            {data.registered_numbers.map((one) => (
              <Tr key={`${one.owner}-${one.id}`}>
                <Th scope="row">{one.number}</Th><Td><a href={`/users/${encodeURIComponent(one.owner)}`}>{one.owner}</a></Td>
                <Td><TwoClickButton label="Revoke" variant="danger" confirm="Remove this registered number? Future calls will no longer run as this account."
                  onConfirm={() => void act({ action: 'revoke_user_number', id: one.id, owner: one.owner })} /></Td>
              </Tr>
            ))}
          </Table>
        </Card>
      )}
    </>
  );
}
