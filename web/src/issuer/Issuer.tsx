import { Alert, Button, Card, Input, useTheme } from '@jpkell/ui';
import { useEffect, useState, type ReactNode } from 'react';
import { Labelled } from '../components/Labelled';
import { ButtonLink } from '../components/links';
import type { Shell } from '../api';
import { SiteBanner } from '../shell/ConsoleShell';
import { inherit, siteDefault } from '../shell/theme';
import { passkeySignIn } from './passkey';

/** What every signed-out page is told by the server (`issuer_view` in weightroom/app.py). */
interface Common {
  site_name: string;
  banner: Shell['banner'];
  theme_defaults: { palette: string; mode: string };
  /** The session's CSRF token for a form, or empty: signed-out pages have none. */
  csrf: string;
}

/** The sign-in form: the console's own (`/sign-in`) or the issuer's fallback (`/oauth/sign-in`, with its challenge). */
export interface SignInState extends Common {
  view: 'sign-in';
  why: string;
  back: boolean;
  front_down: boolean;
  /** Signed in through the issuer: only a link back to it, saying why the last attempt came back. */
  sso_restart: string;
  action: string;
  /** The issuer's form carries its challenge; the console's carries `next`. */
  hidden: Record<string, string>;
  next: string;
  name: string;
  /** A second question about the same sign-in: a password of one's own, or an authenticator code. */
  wants: '' | 'password' | 'code';
  /** What was typed before, sent along unseen while a second question is asked. */
  password: string;
  /** The password of one's own chosen just before a code was asked for, sent along with the code. */
  new_password: string;
  /** The issuer's form offers signing in with a passkey. */
  passkey: boolean;
  minimum: number;
  /** The authenticator secret to add, until a code made from it is accepted. */
  secret: string;
  /** Start again, or cancel the issuer's sign-in. */
  restart: string;
}

export interface ConsentState extends Common {
  view: 'consent';
  consent: { app: string; name: string; challenge: string; scopes: { means: string }[] };
}

export interface ProblemState extends Common { view: 'problem'; why: string }
export interface SignedOutState extends Common { view: 'signed-out' }
/** A notice in place of a page (`notice_view` in weightroom/app.py): `error` (not found, refused, failed) or `off` (a service not answering). */
export interface NoticeState extends Common {
  view: 'error' | 'off';
  status: number;
  heading: string;
  why: string;
  /** A server error's request ID, to quote to the administrator. */
  request_id: string;
  /** Drawn in the console's frame; otherwise alone, as the issuer's pages are. */
  signed_in: boolean;
  /** The host may still be up: Telemetry shows its services. */
  telemetry: boolean;
}
export type IssuerState = SignInState | ConsentState | ProblemState | SignedOutState | NoticeState;

/** The page's state from its JSON data block (`#owg-issuer`), or null on every other page. */
export function issuerState(): IssuerState | null {
  const block = document.getElementById('owg-issuer');
  if (!block?.textContent) return null;
  try { return JSON.parse(block.textContent) as IssuerState; } catch { return null; }
}

/**
 * The issuer's signed-out pages, without the console's frame: one card in the middle with the site's name and
 * announcement above it, in the site's default theme. The forms are ordinary posts, answered as before.
 */
export function IssuerPage({ state }: { state: IssuerState }) {
  const theme = useTheme();
  useEffect(() => {
    const site = siteDefault(state.theme_defaults);
    if (site) inherit(theme.set, site);
  }, []);  // once, for the page: the theme provider's setter changes with each choice
  return (
    <div className="min-h-screen bg-bg px-4 py-8 text-text">
      <main className="mx-auto flex w-full max-w-xl flex-col gap-4">
        <p className="m-0 text-lg font-bold">{state.site_name || 'openWeightGym'}</p>
        {state.banner && <SiteBanner banner={state.banner} />}
        {state.view === 'sign-in' && <SignIn state={state} />}
        {state.view === 'consent' && <Consent state={state} />}
        {state.view === 'problem' && <Entry title="Sign-in problem">
          <Alert tone="danger" title={state.why} />
          <p className="m-0 text-text-muted">Go back to the app you came from and try again. If it keeps happening, tell your administrator what this page says.</p>
        </Entry>}
        {state.view === 'signed-out' && <Entry title="Signed out" lead="You are signed out of every app you signed in to here." />}
        {(state.view === 'error' || state.view === 'off') && <Notice state={state} />}
      </main>
    </div>
  );
}

/** A refusal, a failure or a service not answering, with the way back to Status. */
export function Notice({ state }: { state: NoticeState }) {
  if (state.view === 'off') return (
    <Entry title={state.heading} lead="The service needed for this action is unavailable.">
      <p className="m-0">Check the node notices for availability and try again when the service reconnects.</p>
      <p className="m-0">Your sign-in is kept. <a href="/status">Open Status</a> to check the nodes.</p>
      {state.telemetry && <p className="m-0">The host may still be up. Open <a href="/telemetry">Telemetry</a> and select its physical host to check services.</p>}
    </Entry>
  );
  return (
    <Entry title={state.heading}>
      <div className="break-words"><Alert tone="danger" title={state.why} /></div>
      {state.status === 403 && <p className="m-0 text-text-muted">Ask your administrator if you need access.</p>}
      {state.request_id && <p className="m-0 text-text-muted">If you contact your administrator, include request ID <code className="break-all">{state.request_id}</code>.</p>}
      <p className="m-0"><ButtonLink href="/status" primary>Go to Status</ButtonLink></p>
    </Entry>
  );
}

/** The card every signed-out page is: its heading, a line under it and what it asks. */
function Entry({ title, lead, children }: { title: string; lead?: string; children?: ReactNode }) {
  return (
    <Card>
      <div className="flex flex-col gap-3">
        <h1 className="m-0 text-2xl font-bold">{title}</h1>
        {lead && <p className="m-0 text-text-muted">{lead}</p>}
        {children}
      </div>
    </Card>
  );
}

/** A hidden field for each value the form carries, the CSRF token among them when there is one. */
function Hidden({ fields, csrf }: { fields: Record<string, string>; csrf: string }) {
  return <>
    {Object.entries(fields).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
    {csrf && <input type="hidden" name="csrf_token" value={csrf} />}
  </>;
}

function SignIn({ state }: { state: SignInState }) {
  const { wants } = state;
  const carried = Object.keys(state.hidden).length ? state.hidden : { next: state.next || '/' };
  return (
    <Entry title="Sign in" lead={`Sign in to your ${state.site_name || 'openWeightGym'} account.`}>
      {state.back && <p className="m-0 text-text-muted">The control node is answering again. Sign in to continue.</p>}
      {state.front_down && <p className="m-0 text-text-muted">The sign-in service is not answering. Try again shortly.</p>}
      {state.why && <Alert tone="danger" title={state.why} />}
      {state.sso_restart
        ? <p className="m-0"><ButtonLink href={state.sso_restart} primary>Sign in</ButtonLink></p>
        : (
          <form method="post" action={state.action} className="grid gap-3 sm:grid-cols-2">
            <Hidden fields={wants ? { ...carried, password: state.password,
              ...(state.new_password ? { new_password: state.new_password, new_again: state.new_password } : {}) } : carried} csrf={state.csrf} />
            <Labelled id="name" label="Name">
              <Input id="name" name="name" defaultValue={state.name} autoComplete="username" autoCapitalize="none" required
                readOnly={!!wants} autoFocus={!wants} />
            </Labelled>
            {!wants && <Labelled id="password" label="Password">
              <Input id="password" name="password" type="password" autoComplete="current-password" required />
            </Labelled>}
            {wants === 'password' && <>
              <Labelled id="new_password" label={<>A password of your own <small className="font-normal text-text-muted">at least {state.minimum} characters</small></>}>
                <Input id="new_password" name="new_password" type="password" autoComplete="new-password" minLength={state.minimum} required autoFocus />
              </Labelled>
              <Labelled id="new_again" label="The same again">
                <Input id="new_again" name="new_again" type="password" autoComplete="new-password" minLength={state.minimum} required />
              </Labelled>
            </>}
            {wants === 'code' && <>
              {state.secret && <div className="sm:col-span-2">
                <p className="m-0 mb-1">Add this secret to an authenticator app. It is shown until the first code made from it is accepted.</p>
                <pre className="m-0 whitespace-pre-wrap break-all rounded-md bg-surface-sunken p-2 font-mono text-sm">{state.secret}</pre>
              </div>}
              <Labelled id="code" label={state.secret ? 'Code from your authenticator app' : 'Authenticator code or recovery code'}>
                <Input id="code" name="code" autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} maxLength={24} required autoFocus />
              </Labelled>
            </>}
            <div className="flex items-center gap-3 sm:col-span-2">
              <Button type="submit" variant="primary">{wants ? 'Carry on' : 'Sign in'}</Button>
              {state.restart ? <a href={state.restart}>{wants ? 'Start again' : 'Cancel'}</a>
                : wants ? <a href="/sign-in">Start again</a> : null}
            </div>
          </form>
        )}
      {state.passkey && !state.sso_restart && <PasskeyButton challenge={state.hidden.challenge ?? ''} />}
    </Entry>
  );
}

/** Sign in with a passkey instead of what the form asks; nothing where the browser has none. */
function PasskeyButton({ challenge }: { challenge: string }) {
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState('');
  if (typeof window.PublicKeyCredential === 'undefined') return null;
  const go = async () => {
    setBusy(true);
    setWhy('');
    try {
      const where = await passkeySignIn(challenge);
      if (where) { window.location.assign(where); return; }
    } catch (problem) {
      setWhy(problem instanceof Error ? problem.message : 'The passkey could not be used.');
    }
    setBusy(false);
  };
  return (
    <div className="flex flex-col items-start gap-2 border-t border-border pt-3">
      {why && <Alert tone="danger" title={why} />}
      <Button type="button" variant="secondary" loading={busy} onClick={() => void go()}>Sign in with a passkey</Button>
    </div>
  );
}

function Consent({ state }: { state: ConsentState }) {
  const { consent } = state;
  return (
    <Entry title={`Allow ${consent.app}?`} lead={`Signed in as ${consent.name}. ${consent.app} asks to:`}>
      <ul className="m-0 pl-5">{consent.scopes.map((one, index) => <li key={index}>{one.means}</li>)}</ul>
      <p className="m-0 text-sm text-text-muted">You are asked once. To withdraw it later, sign out of {consent.app} in My account → Sessions.</p>
      <form method="post" action="/oauth/consent" className="flex flex-wrap gap-2">
        <Hidden fields={{ challenge: consent.challenge }} csrf={state.csrf} />
        <Button type="submit" variant="primary" name="allow" value="yes" autoFocus>Allow</Button>
        <Button type="submit" variant="secondary" name="allow" value="no">Do not allow</Button>
      </form>
    </Entry>
  );
}
