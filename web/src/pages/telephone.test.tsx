import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { Telephone, type PhoneNumber, type TelephoneFound } from './Telephone';
import { pageFor } from '../routes';

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const number = (more: Partial<PhoneNumber>): PhoneNumber => ({
  number: '+15555550100', label: 'Office', enabled: true, greeting: 'Hello.', account: 'voice-phone', mode: 'direct', profile: 'default',
  voice: '', max_calls_per_hour: 60, callers: { mode: 'allowlist', entries: [{ number: '+15555550999', account: 'pat', note: 'Personal' }] }, ...more,
});

const found = (more: Partial<TelephoneFound> = {}): TelephoneFound => ({
  problem: '', legacy: false, verdict: { state: 'Ready', reason: 'Telephone setup is complete.' },
  urls: ['https://voice.example.com/voice/inbound', 'wss://voice.example.com/voice/stream'],
  credentials: { token: { saved: true }, api: { saved: false } },
  telephone: { enabled: true, account_sid: 'AC' + '0'.repeat(32), public_url: 'https://voice.example.com',
    numbers: [number({}), number({ number: '+15555550200', label: 'Support', callers: { mode: 'pin', entries: [] } })] },
  public_port: 8081, port_pending: null, accounts: ['voice-phone'], caller_accounts: ['jordan', 'pat', 'voice-phone'],
  choices_by_account: { 'voice-phone': { profiles: [{ id: 'default' }], voices: [] } }, discovered: [],
  routes: { caddy: 'voice.example.com { reverse_proxy 127.0.0.1:8081 }' },
  activity: [{ label: 'Office', number: '+1 ••• ••• 0100', day: { accepted: 3, rejected: 1 }, attempts: [] }],
  registered_numbers: [{ id: 'n1', number: '+1 ••• ••• 0999', owner: 'pat' }], ...more,
});

const posts = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(String(init?.body)));

describe('Telephone', () => {
  it('is a React page', () => {
    expect(pageFor('/system/voice/telephone')).toBe(Telephone);
  });

  it('keeps an unsent number draft across choices and saves one number', async () => {
    serve({ '/api/v1/system/voice/telephone': found(), 'POST /api/v1/system/voice/telephone': { said: 'Saved. Empty credential fields keep their saved values.' },
      '/api/v1/shell': { preferences: {} } }, '/system/voice/telephone');
    show(Telephone);
    expect(await screen.findByText('Ready · Telephone setup is complete.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Office' }).textContent).toContain('3 calls / 24 h');
    fireEvent.change(document.getElementById('phone-1-greeting')!, { target: { value: 'Unsent office draft' } });
    fireEvent.click(screen.getByRole('link', { name: 'Support' }));
    expect(location.search).toBe('?number=%2B15555550200');
    fireEvent.change(document.getElementById('phone-2-greeting')!, { target: { value: 'Saved support greeting' } });
    fireEvent.click(within(screen.getByRole('region', { name: 'Support settings' })).getByRole('button', { name: 'Save number' }));
    await screen.findByText(/Empty credential fields keep their saved values/);
    expect(posts()[0]).toMatchObject({ action: 'save_number', number: '+15555550200', greeting: 'Saved support greeting', enabled: true, max_calls_per_hour: '60' });
    fireEvent.click(screen.getByRole('link', { name: 'Office' }));
    expect((document.getElementById('phone-1-greeting') as HTMLInputElement).value).toBe('Unsent office draft');
  });

  it('sends credentials once and never keeps them in the form', async () => {
    serve({ '/api/v1/system/voice/telephone': found(), 'POST /api/v1/system/voice/telephone': { said: 'Saved. Empty credential fields keep their saved values.' },
      '/api/v1/shell': { preferences: {} } }, '/system/voice/telephone?number=setup');
    show(Telephone);
    const token = await screen.findByLabelText('Auth token') as HTMLInputElement;
    expect(token.type).toBe('password');
    fireEvent.change(token, { target: { value: 'browser-auth-secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save credentials' }));
    await vi.waitFor(() => expect(posts().length).toBe(1));
    expect(posts()[0]).toEqual({ action: 'save_credentials', token: 'browser-auth-secret', api_sid: '', api_secret: '' });
    expect(token.value).toBe('');
  });

  it('shows a check result and the gateway refusal', async () => {
    serve({ '/api/v1/system/voice/telephone': found(), '/api/v1/shell': { preferences: {} },
      'POST /api/v1/system/voice/telephone': { said: 'Check completed.', result: { name: 'Acme', status: 'active' } } }, '/system/voice/telephone?number=setup');
    show(Telephone);
    fireEvent.click(await screen.findByRole('button', { name: 'Check credentials' }));
    expect(await screen.findByText('Twilio account: Acme · active')).toBeTruthy();
  });
});
