import { ThemeProvider } from '@jpkell/ui';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IssuerPage, issuerState, type IssuerState, type NoticeState, type SignInState } from './Issuer';

afterEach(() => { cleanup(); document.getElementById('owg-issuer')?.remove(); });

const common = { site_name: 'Lab', banner: null, theme_defaults: { palette: 'galaxy', mode: 'dark' }, csrf: '' };
const signIn = (more: Partial<SignInState> = {}): SignInState => ({
  view: 'sign-in', ...common, why: '', back: false, front_down: false, sso_restart: '', action: '/sign-in', hidden: {}, next: '/chat',
  name: '', wants: '', password: '', new_password: '', passkey: false, minimum: 8, secret: '', restart: '', ...more,
});
const draw = (state: IssuerState) => render(<ThemeProvider app="weight-room" defaultDensity="comfortable"><IssuerPage state={state} /></ThemeProvider>);
const form = () => document.querySelector('form')!;
const field = (name: string) => form().querySelector<HTMLInputElement>(`[name="${name}"]`);

describe('issuer pages', () => {
  it('read their state from the data block, and none elsewhere', () => {
    expect(issuerState()).toBeNull();
    document.body.insertAdjacentHTML('beforeend', '<script type="application/json" id="owg-issuer">{"view":"signed-out","site_name":"Lab"}</script>');
    expect(issuerState()).toMatchObject({ view: 'signed-out' });
  });

  it('sign in with a native post that carries next and no password echo', () => {
    draw(signIn());
    expect(form().getAttribute('method')).toBe('post');
    expect(form().getAttribute('action')).toBe('/sign-in');
    expect(field('next')!.value).toBe('/chat');
    expect(field('password')!.type).toBe('password');
    expect(field('password')!.value).toBe('');
    expect(field('csrf_token')).toBeNull();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
  });

  it("carry the issuer's challenge and the earlier password while asking for a code", () => {
    draw(signIn({ action: '/oauth/sign-in', hidden: { challenge: 'c1' }, wants: 'code', name: 'pat', password: 'typed', secret: 'ABCD', restart: '/oauth/cancel?challenge=c1', why: 'Enter the code.' }));
    expect(form().getAttribute('action')).toBe('/oauth/sign-in');
    expect(field('challenge')!.value).toBe('c1');
    expect(field('next')).toBeNull();
    expect(field('password')!.type).toBe('hidden');
    expect(field('password')!.value).toBe('typed');
    expect(field('name')!.readOnly).toBe(true);
    expect(field('code')!.maxLength).toBe(24);
    expect(field('new_password')).toBeNull();
    expect(screen.getByText('ABCD')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('Enter the code.');
    expect(screen.getByRole('link', { name: 'Start again' }).getAttribute('href')).toBe('/oauth/cancel?challenge=c1');
  });

  it('send the new password along with the code, so that neither is asked for again', () => {
    draw(signIn({ wants: 'code', name: 'pat', password: 'typed', new_password: 'my own words' }));
    expect(field('new_password')!.type).toBe('hidden');
    expect([field('new_password')!.value, field('new_again')!.value]).toEqual(['my own words', 'my own words']);
  });

  it('offer a passkey only when the issuer and the browser have them, and sign in with it', async () => {
    const state = signIn({ action: '/oauth/sign-in', hidden: { challenge: 'c1' }, passkey: true });
    draw(state);
    expect(screen.queryByRole('button', { name: 'Sign in with a passkey' })).toBeNull();
    cleanup();
    const part = () => new Uint8Array([1, 2, 255]).buffer;
    const get = vi.fn().mockResolvedValue({ id: 'AQL_', rawId: part(), type: 'public-key',
      response: { clientDataJSON: part(), authenticatorData: part(), signature: part(), userHandle: null } });
    const answers = [{ options: { challenge: 'AQL_', rpId: 'example', timeout: 1, userVerification: 'required' } }, { error: { message: 'Not known here.' } }];
    const sent: unknown[] = [];
    vi.stubGlobal('PublicKeyCredential', class {});
    vi.stubGlobal('navigator', { ...navigator, credentials: { get } });
    vi.stubGlobal('fetch', vi.fn(async (_: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      const said = answers.shift()!;
      return { ok: !('error' in said), json: async () => said };
    }));
    draw(state);
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with a passkey' }));
    expect(await screen.findByText('Not known here.')).toBeTruthy();
    expect(get.mock.calls[0]![0].publicKey).toMatchObject({ rpId: 'example', userVerification: 'required' });
    expect(sent).toEqual([{ challenge: 'c1' }, { challenge: 'c1', credential: { id: 'AQL_', rawId: 'AQL_', type: 'public-key',
      response: { clientDataJSON: 'AQL_', authenticatorData: 'AQL_', signature: 'AQL_', userHandle: null } } }]);
    vi.unstubAllGlobals();
  });

  it('ask for a password of their own, at least the minimum', () => {
    draw(signIn({ wants: 'password', minimum: 12, csrf: 't0' }));
    expect(field('new_password')!.minLength).toBe(12);
    expect(field('new_again')!.minLength).toBe(12);
    expect(field('csrf_token')!.value).toBe('t0');
    expect(screen.getByRole('link', { name: 'Start again' }).getAttribute('href')).toBe('/sign-in');
  });

  it('send back to the issuer when the console signs in there', () => {
    draw(signIn({ sso_restart: '/auth/login?return_to=%2Fstatus', why: 'The sign-in was cancelled.' }));
    expect(document.querySelector('form')).toBeNull();
    expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe('/auth/login?return_to=%2Fstatus');
  });

  it('ask for consent with Allow and Do not allow', () => {
    draw({ view: 'consent', ...common, consent: { app: 'Notes', name: 'pat', challenge: 'c2', scopes: [{ means: 'Know who you are' }] } });
    expect(screen.getByRole('heading', { name: 'Allow Notes?' })).toBeTruthy();
    expect(screen.getByText('Know who you are')).toBeTruthy();
    expect(form().getAttribute('action')).toBe('/oauth/consent');
    expect(field('challenge')!.value).toBe('c2');
    const allow = screen.getByRole('button', { name: 'Allow' });
    expect([allow.getAttribute('name'), allow.getAttribute('value')]).toEqual(['allow', 'yes']);
    expect(screen.getByRole('button', { name: 'Do not allow' }).getAttribute('value')).toBe('no');
  });

  it('say what went wrong, and that one is signed out', () => {
    draw({ view: 'problem', ...common, why: 'This sign-in has run out.' });
    expect(screen.getByRole('alert').textContent).toContain('This sign-in has run out.');
    cleanup();
    draw({ view: 'signed-out', ...common });
    expect(screen.getByRole('heading', { name: 'Signed out' })).toBeTruthy();
  });

  const notice = (more: Partial<NoticeState> = {}): NoticeState => ({
    view: 'error', ...common, status: 404, heading: 'Page not found', why: 'There is no page at this address.', request_id: '', signed_in: false, telemetry: false, ...more,
  });

  it('show a refusal with the way back to Status', () => {
    draw(notice({ status: 403, heading: 'Access denied', why: 'Your account may not manage settings.' }));
    expect(screen.getByRole('heading', { name: 'Access denied' })).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('Your account may not manage settings.');
    expect(screen.getByText('Ask your administrator if you need access.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Go to Status' }).getAttribute('href')).toBe('/status');
  });

  it("name a server error's request ID, and only then", () => {
    draw(notice({ status: 500, heading: 'Something went wrong', why: 'This page could not be loaded.', request_id: 'r-123' }));
    expect(screen.getByText('r-123')).toBeTruthy();
    expect(screen.queryByText('Ask your administrator if you need access.')).toBeNull();
    cleanup();
    draw(notice());
    expect(screen.queryByText(/request ID/)).toBeNull();
  });

  it('say a service is not answering, with Telemetry when the host may be up', () => {
    draw(notice({ view: 'off', status: 503, heading: 'Service not answering', why: '', telemetry: true }));
    expect(screen.getByRole('heading', { name: 'Service not answering' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open Status' }).getAttribute('href')).toBe('/status');
    expect(screen.getByRole('link', { name: 'Telemetry' }).getAttribute('href')).toBe('/telemetry');
  });
});
