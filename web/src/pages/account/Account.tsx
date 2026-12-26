import { ApiError } from '@jpkell/auth-client';
import { Alert, Badge, Button, Card, Input, Skeleton } from '@jpkell/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { copyText } from '../../clipboard';
import { shellQuery } from '../../api';
import { Labelled } from '../../components/Labelled';
import { NativeSelect } from '../../components/NativeSelect';
import { Table, Td, Tr } from '../../components/Table';
import { TwoClickButton } from '../../components/TwoClickButton';
import { diskSize } from '../../format';
import { formatInstant } from '../../time';
import { accountQuery, change, lifetimes, type AccountFound, type SignIn } from './api';
import { AccountDesk, saidInAddress, type Said } from './Desk';

const failure = (problem: unknown) => (problem instanceof ApiError ? problem.message : 'That change could not be made. Try again.');

/** Run one account change and say how it went; the account is read again afterwards. */
function useChange(setSaid: (said: Said) => void) {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  return {
    busy,
    run: async (body: Record<string, unknown>) => {
      setBusy(true);
      try {
        const answer = await change(body);
        setSaid({ text: answer.said, failed: false });
        await client.invalidateQueries({ queryKey: ['account'] });
        return answer;
      } catch (problem) {
        setSaid({ text: failure(problem), failed: true });
        return null;
      } finally { setBusy(false); }
    },
  };
}

function Facts({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="m-0 grid gap-3 sm:grid-cols-2">
      {rows.map(([label, value]) => <div key={label}><dt className="text-sm text-text-muted">{label}</dt><dd className="m-0 font-semibold">{value}</dd></div>)}
    </dl>
  );
}

/** The Jinja `password_form`: the current password, the new one twice, at least the policy's length. */
function PasswordForm({ minimum, run, busy }: { minimum: number; run: (body: Record<string, unknown>) => Promise<unknown>; busy: boolean }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [mismatch, setMismatch] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (next !== again) { setMismatch(true); return; }
    setMismatch(false);
    if (await run({ do: 'password', current_password: current, new_password: next })) { setCurrent(''); setNext(''); setAgain(''); }
  };
  return (
    <form id="account-password" className="grid gap-3 sm:grid-cols-2" onSubmit={submit}>
      <Labelled id="current_password" label="Current password" className="sm:col-span-2">
        <Input id="current_password" name="current_password" type="password" autoComplete="current-password" required value={current} onChange={(event) => setCurrent(event.target.value)} />
      </Labelled>
      <Labelled id="new_password" label="New password">
        <Input id="new_password" name="new_password" type="password" autoComplete="new-password" minLength={minimum} required value={next} onChange={(event) => setNext(event.target.value)} />
      </Labelled>
      <Labelled id="new_again" label="Confirm new password">
        <Input id="new_again" name="new_again" type="password" autoComplete="new-password" minLength={minimum} required value={again} onChange={(event) => setAgain(event.target.value)} />
      </Labelled>
      <div className="sm:col-span-2">
        {mismatch && <Alert tone="danger" title="The two new passwords are not the same." />}
        <p className="mt-0 text-sm text-text-muted">At least {minimum} characters. Changing your password ends your other sign-ins.</p>
        <Button type="submit" variant="primary" disabled={busy}>Change password</Button>
      </div>
    </form>
  );
}

function SignInRow({ session, detail, confirm, onEnd }: { session: SignIn; detail: string; confirm: string; onEnd: () => void }) {
  return (
    <div className="flex items-center justify-between gap-3 border-t border-border py-2 first:border-t-0" data-sign-in={session.id}>
      <div>
        <strong className="block">{session.device}</strong>
        <span className="text-sm text-text-muted">{detail}</span>
      </div>
      {session.current ? <Badge tone="success">Current</Badge>
        : <TwoClickButton label="Sign out…" confirm={confirm} variant="secondary" onConfirm={onEnd} ariaLabel={session.device} />}
    </div>
  );
}

/** The registered phone numbers (`phone_numbers_section` with `own`): verified ones, sending a code and checking it. */
function PhoneNumbers({ found, run, busy }: { found: NonNullable<AccountFound['phone_numbers']>; run: (body: Record<string, unknown>) => Promise<unknown>; busy: boolean }) {
  const [number, setNumber] = useState('');
  const [pending, setPending] = useState('');
  const [code, setCode] = useState('');
  const verifying = pending || found.pending[0]?.number || '';
  return (
    <section id="phone-numbers" aria-label="Phone numbers">
      <Card title="Phone numbers">
        <p className="mt-0">Verify up to three numbers by SMS. Calls from them can run as your account on telephone numbers that accept registered users. Your models, tools and limits apply.</p>
        <div className="grid gap-4 lg:grid-cols-2">
          <Table label="Verified phone numbers" head={['Number', 'Action']} empty="No verified phone numbers.">
            {found.numbers.map((row) => (
              <Tr key={row.id}><Td><strong>{row.number}</strong></Td>
                <Td><TwoClickButton label="Remove" confirm="Remove this registered number? Future calls will no longer run as this account."
                  onConfirm={() => void run({ do: 'phone-remove', id: row.id })} ariaLabel={row.number} /></Td></Tr>
            ))}
          </Table>
          <div className="flex flex-col gap-3">
            {found.available ? <>
              {found.sender && <p className="m-0 text-sm text-text-muted">Verification SMS comes from {found.sender.label} ({found.sender.number}). Your mobile provider may charge for messages.</p>}
              <form className="flex flex-col gap-2" onSubmit={(event) => { event.preventDefault(); void run({ do: 'phone-send', number }).then((done) => { if (done) { setPending(number); setNumber(''); } }); }}>
                <Labelled id="register-phone-number" label="Your number (E.164)">
                  <Input id="register-phone-number" name="number" type="tel" placeholder="+15555550123" pattern="\+[1-9][0-9]{7,14}" maxLength={16} autoComplete="tel" required
                    value={number} onChange={(event) => setNumber(event.target.value)} />
                </Labelled>
                <div><Button type="submit" variant="primary" disabled={busy}>Send verification code</Button></div>
              </form>
            </> : <Alert tone="info" title={found.reason || 'SMS verification is unavailable. Ask your administrator to connect an SMS-capable Twilio number.'} />}
            {found.pending.length > 0 && (
              <form className="flex flex-col gap-2" onSubmit={(event) => { event.preventDefault(); void run({ do: 'phone-verify', number: verifying, code }).then((done) => { if (done) setCode(''); }); }}>
                <Labelled id="verify-phone-number" label="Number to verify">
                  <NativeSelect id="verify-phone-number" name="number" value={verifying} onChange={(event) => setPending(event.target.value)}
                    choices={found.pending.map((row) => ({ value: row.number, label: row.number }))} />
                </Labelled>
                <Labelled id="phone-verification-code" label="Six-digit SMS code">
                  <Input id="phone-verification-code" name="code" inputMode="numeric" pattern="[0-9]{6}" minLength={6} maxLength={6} autoComplete="one-time-code" required
                    value={code} onChange={(event) => setCode(event.target.value)} />
                </Labelled>
                <p className="m-0 text-sm text-text-muted">Codes expire after 10 minutes. Five incorrect attempts require a new code.</p>
                <div><Button type="submit" variant="primary" disabled={busy}>Verify number</Button></div>
              </form>
            )}
          </div>
        </div>
      </Card>
    </section>
  );
}

/**
 * My account → Account (`/account`): who one is, the password, sign-in security, the browser sign-ins (each can be
 * ended; "Sign out other devices" ends all but this one), single sign-on sign-ins and offline grants, registered
 * phone numbers (with `front-phone`) and stored media. Every change goes through `POST /api/v1/account`.
 */
export function AccountPage() {
  const [said, setSaid] = useState<Said>(saidInAddress);
  const found = useQuery(accountQuery);
  const preferences = useQuery(shellQuery(window.location.pathname)).data?.preferences ?? {};
  const { run, busy } = useChange(setSaid);
  const when = (instant: string | null | undefined) => (instant ? formatInstant(instant, preferences) : '');
  return (
    <AccountDesk title="Account" said={said} hint="Review your sign-ins here. Application credentials have their own API keys page.">
      {found.isPending && <Skeleton lines={6} />}
      {found.isError && <Alert tone="danger" title="Your account could not be read. Reload to retry." />}
      {found.data && (() => {
        const { me, sessions, shared_sessions: shared, offline_grants: grants } = found.data;
        const others = sessions.some((session) => !session.current);
        return <>
          <Card title="Your account">
            <Facts rows={[['Name', me.name], ['Group', me.group], ['This sign-in ends', me.session_ends ? when(me.session_ends) : 'it does not'],
              ['Signed in now', `${me.sessions} place${me.sessions === 1 ? '' : 's'}`]]} />
          </Card>
          <Card title="Password"><PasswordForm minimum={me.password_min_length || 8} run={run} busy={busy} /></Card>
          <Card title="Sign-in security">
            <div className="flex items-center justify-between gap-2">
              <div><strong>Authenticator code</strong>
                <p className="m-0 text-sm text-text-muted">{me.second_step ? 'Use your authenticator app when signing in.' : 'Your group controls whether an authenticator code is required.'}</p></div>
              <Badge tone={me.second_step ? 'success' : 'neutral'}>{me.second_step ? 'Enabled' : 'Not set up'}</Badge>
            </div>
            <p className="mb-0 mt-2 text-sm text-text-muted">Contact your administrator if you lose access to your authenticator.</p>
          </Card>
          <section id="account-sessions" aria-label="Your sign-ins">
            <Card title="Your sign-ins" actions={others ? <TwoClickButton label="Sign out other devices…" confirm="End every other sign-in?"
              onConfirm={() => void run({ do: 'sessions-end-others' })} /> : undefined}>
              {found.data.sessions_error && <Alert tone="warning" title="Sign-in details are temporarily unavailable. Reload to retry." />}
              {sessions.map((session) => (
                <SignInRow key={session.id} session={session} confirm="End this sign-in?"
                  onEnd={() => void run({ do: 'session-end', id: session.id })}
                  detail={`${session.current ? 'This browser' : session.via ? `Via ${session.via}` : 'Other sign-in'}${session.peer ? ` · ${session.peer}` : ''} · ${
                    session.last_seen ? `Last active ${when(session.last_seen)}` : `Started ${when(session.created)}`} · Ends ${when(session.expires)}`} />
              ))}
              {!sessions.length && !found.data.sessions_error && <p className="m-0 text-text-muted">No active browser sign-ins.</p>}
            </Card>
          </section>
          {shared.length > 0 && (
            <Card title="Single sign-on">
              <p className="mt-0 text-sm text-text-muted">Ending a shared sign-in signs you out of the apps it reached.</p>
              {shared.map((session) => (
                <SignInRow key={session.id} session={session} confirm="Sign out of every app this sign-in reached?"
                  onEnd={() => void run({ do: 'shared-end', id: session.id })}
                  detail={`${(session.apps ?? []).join(', ') || 'No app yet'}${session.peer ? ` · ${session.peer}` : ''} · Signed in on the ${session.via ?? ''}${
                    session.second_step ? ' with your authenticator' : ''} · Ends ${when(session.expires)}`} />
              ))}
            </Card>
          )}
          {grants.length > 0 && (
            <Card title="Offline grants">
              <p className="mt-0 text-sm text-text-muted">These apps can act on your behalf after you sign out.</p>
              {grants.map((grant) => (
                <div key={grant.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-border py-2 first:border-t-0">
                  <div><strong>{grant.app}</strong><div className="text-sm text-text-muted">Ends {when(grant.expires)}</div></div>
                  <TwoClickButton label="Revoke" confirm="End this app’s offline access?" onConfirm={() => void run({ do: 'shared-end', id: grant.id })} ariaLabel={grant.app} />
                </div>
              ))}
            </Card>
          )}
          {found.data.phone_numbers && <PhoneNumbers found={found.data.phone_numbers} run={run} busy={busy} />}
          {me.media_bytes && (
            <Card title="Media storage">
              <Facts rows={([['image', 'Images'], ['audio', 'Audio'], ['video', 'Video'], ['upload', 'Uploads']] as const).map(([key, label]) => [label, diskSize(me.media_bytes?.[key] ?? 0)])} />
            </Card>
          )}
        </>;
      })()}
    </AccountDesk>
  );
}

/** A new key, scrolled into view, focused and selected so that Ctrl+C (⌘C) copies it, with a Copy button. */
function ShownOnce({ secret }: { secret: string }) {
  const shown = useRef<HTMLPreElement>(null);
  useEffect(() => {
    const element = shown.current;
    if (!element) return;
    element.scrollIntoView?.({ block: 'center' });  // absent where the page is not laid out (jsdom)
    element.focus();
    const range = document.createRange();
    range.selectNodeContents(element);
    getSelection()?.removeAllRanges();
    getSelection()?.addRange(range);
  }, [secret]);
  return (
    <div className="my-2 flex items-start gap-2">
      <pre ref={shown} data-shown-once="" tabIndex={-1} aria-label="Your new API key"
        className="m-0 min-w-0 flex-1 whitespace-pre-wrap break-all rounded-md bg-surface-sunken p-2 font-mono text-sm">{secret}</pre>
      <Button onClick={() => void copyText(secret)}>Copy</Button>
    </div>
  );
}

/**
 * My account → API keys (`/account/keys`): the account's application keys (label, made, expires, id) with a
 * two-click Remove, and a form making one. The new key comes back once, in the answer, and is shown until one
 * leaves the page; it is never stored or shown again.
 */
export function AccountKeys() {
  const [said, setSaid] = useState<Said>(saidInAddress);
  const found = useQuery(accountQuery);
  const preferences = useQuery(shellQuery(window.location.pathname)).data?.preferences ?? {};
  const { run, busy } = useChange(setSaid);
  const [made, setMade] = useState('');
  const [label, setLabel] = useState('');
  const [days, setDays] = useState<string | null>(null);
  const me = found.data?.me;
  const offered = lifetimes(me?.api_key_max_days ?? 0);
  return (
    <AccountDesk title="API keys" said={said} hint="Use a label for each application. Replace an old key in your client before removing it here.">
      {found.isPending && <Skeleton lines={4} />}
      {found.isError && <Alert tone="danger" title="Your keys could not be read. Reload to retry." />}
      {me && (
        <Card title="Application keys">
          <p className="mt-0 text-sm text-text-muted">For programs using models in your name. A new key is shown once.</p>
          {made && <div className="mb-3" id="new-key"><Alert tone="info" title="Copy this key now">
            <ShownOnce secret={made} />
            <span className="text-sm">It will not be shown again.</span>
          </Alert></div>}
          <Table id="keys" label="Application keys" head={['Label', 'Made', 'Expires', 'Id', 'Actions']} empty="No keys.">
            {me.keys.map((key) => (
              <Tr key={key.id} data-key-row="">
                <Td>{key.label || 'none'}</Td>
                <Td>{key.created ? formatInstant(key.created, preferences) : ''}</Td>
                <Td>{key.expires ? formatInstant(key.expires, preferences) : 'Never'}</Td>
                <Td><code>{key.id}</code></Td>
                <Td className="text-right"><TwoClickButton label="Remove…" confirm="Remove this key?" ariaLabel={`Remove ${key.label} key`}
                  onConfirm={() => void run({ do: 'key-remove', id: key.id })} /></Td>
              </Tr>
            ))}
          </Table>
          <form id="account-key-form" className="mt-3 grid items-end gap-3 sm:grid-cols-[minmax(0,5fr)_minmax(0,4fr)_auto]"
            onSubmit={(event) => {
              event.preventDefault();
              void run({ do: 'key-add', label, days: Number(days ?? offered.chosen) }).then((answer) => { if (answer?.key) { setMade(answer.key); setLabel(''); } });
            }}>
            <Labelled id="label" label="Label for a new key">
              <Input id="label" name="label" maxLength={60} placeholder="e.g. Research notebook" required value={label} onChange={(event) => setLabel(event.target.value)} />
            </Labelled>
            <Labelled id="days" label="Expires after">
              <NativeSelect id="days" name="days" choices={offered.choices} value={days ?? offered.chosen} onChange={(event) => setDays(event.target.value)} />
            </Labelled>
            <Button type="submit" variant="primary" disabled={busy}>Make a key</Button>
          </form>
          <p className="mb-0 mt-3 text-sm text-text-muted">A key acts with your account’s current permissions. Removing it stops its access immediately.</p>
        </Card>
      )}
    </AccountDesk>
  );
}
