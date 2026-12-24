import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Chat } from '../Chat';
import { lastModel, optionsOf, tuning, type ChatIndex, type Conversation, type Message } from './api';

// Radix measures its controls; jsdom has no ResizeObserver or matchMedia.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;

/** A stand-in for the browser's EventSource: the test sends each step. */
class Stream {
  static made: Stream[] = [];
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  readyState = 1;
  closed = false;
  listeners: Record<string, () => void> = {};
  constructor(public url: string) { Stream.made.push(this); }
  addEventListener(name: string, listener: () => void) { this.listeners[name] = listener; }
  close() { this.closed = true; }
  step(data: unknown) { this.onmessage?.({ data: JSON.stringify(data) }); }
}

beforeEach(() => { Stream.made = []; reads.length = 0; vi.stubGlobal('EventSource', Stream); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); history.replaceState(null, '', '/chat'); localStorage.clear(); });

const index = (more: Partial<ChatIndex> = {}): ChatIndex => ({
  conversations: [{ id: '7', title: 'Tea', updated: '2026-12-24T09:13:00+00:00', temporary: false }, { id: '8', title: 'Cake', updated: '2026-12-23T09:13:00+00:00', temporary: false }],
  models: [{ id: 'small', plugin: false }, { id: 'agent', plugin: true }], preferred_model: 'small', temporary: false,
  limits: { chat_max_files: 4, chat_max_file_mib: 1, chat_max_total_mib: 2, chat_max_text_kib: 64 }, ...more,
});
const answer = (more: Partial<Message> = {}): Message => ({ role: 'assistant', content: 'Made **tea**', model: 'small', finish: 'stop', prompt_tokens: 1200, answer_tokens: 3, request: 41, ...more });
const talk = (more: Partial<Conversation> = {}): Conversation => ({
  id: '7', title: 'Tea', temporary: false, system: 'Be brief.', thinking: true, sampling: { temperature: 0.5 }, compare: null, memory: null, pending: null, exchanges: [],
  messages: [{ role: 'user', content: 'Make <b>tea</b>', attachments: [{ name: '<notes>.txt', mime: 'text/plain', size: 9, text: '<script>alert(1)</script>' }] }, answer()],
  ...more,
});

type Reply = { status: number; body: unknown };
const reads: string[] = [];
/** The page against a stubbed server: GETs answered from `pages` (a function may change its answer), every other request recorded. */
function serve(pages: Record<string, unknown | (() => unknown)>, answers: Record<string, Reply> = {}, at = '/chat/7') {
  history.replaceState(null, '', at);
  const sent: { method: string; url: string; body: unknown }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const path = String(url);
    if (path.startsWith('/api/v1/chat/')) reads.push(path);
    const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (path.startsWith('/auth/session')) return reply(200, { csrf_token: 'token', user: {} });
    const method = init.method ?? 'GET';
    if (method !== 'GET') {
      sent.push({ method, url: path, body: init.body ? JSON.parse(String(init.body)) : null });
      const answered = answers[`${method} ${path}`] ?? { status: 200, body: method === 'POST' && path === '/api/v1/chat' ? { id: '9' } : talk() };
      return reply(answered.status, answered.body);
    }
    const key = Object.keys(pages).find((page) => path.split('?')[0] === page);
    if (!key) return reply(404, { error: { code: 'not_found', message: 'You have no such conversation.' } });
    const page = pages[key];
    return reply(200, typeof page === 'function' ? (page as () => unknown)() : page);
  }));
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Chat /></QueryClientProvider>);
  return sent;
}
const shell = { site_name: 'openWeightGym', person: { identity: 'id-jordan' }, preferences: { timezone: 'UTC' }, links: [{ label: 'Text chat', href: '/chat', children: [] }], active: '/chat' };

describe('what a conversation shows', () => {
  it('shows what was typed and attached as text, and formats the answer without running its HTML', async () => {
    serve({ '/api/v1/shell': shell, '/api/v1/chat/7': talk({ messages: [talk().messages[0], answer({ content: 'Made **tea** <img src=x onerror="alert(1)"> <script>alert(2)</script>' })] }), '/api/v1/chat': index() });
    expect(await screen.findByText('Make <b>tea</b>', { selector: '[data-said-user]' })).toBeTruthy();
    expect(document.querySelector('[data-said-user] b')).toBeNull();
    expect(screen.getByText('<script>alert(1)</script>')).toBeTruthy();
    const kept = document.querySelector('[data-answer]')!;
    expect(kept.querySelector('strong')?.textContent).toBe('tea');
    expect(kept.querySelector('img, script')).toBeNull();
    expect(screen.getByText('1,200 tokens in')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'request 41' }).getAttribute('href')).toBe('/requests/41');
    await waitFor(() => expect(document.title).toBe('Tea · openWeightGym'));
  });

  it('says an answer was cut off, offers Continue, and names a context that was too small', async () => {
    serve({ '/api/v1/shell': shell, '/api/v1/chat/7': talk({ messages: [talk().messages[0], answer({ finish: 'length', error: undefined }), { role: 'user', content: 'More' }, answer({ content: '', error: 'The context size was exceeded.' })] }), '/api/v1/chat': index() });
    expect(await screen.findByText('This answer ended before it was finished.')).toBeTruthy();
    expect(screen.getByText(/The context size was exceeded\. Try a shorter message/)).toBeTruthy();
    expect(screen.getAllByText('Edit')).toHaveLength(1);  // only the last thing said can be changed
  });

  it('says when there is no such conversation', async () => {
    serve({ '/api/v1/shell': shell, '/api/v1/chat': index() }, {}, '/chat/99');
    expect(await screen.findByText('No such conversation')).toBeTruthy();
  });
});

describe('an answer on its way', () => {
  it('is followed step by step, thinking first, and the conversation is read again once it is kept', async () => {
    let pending = true;
    serve({ '/api/v1/shell': shell, '/api/v1/chat/7': () => (pending ? talk({ pending: { state: 'in line' }, messages: [talk().messages[0]] }) : talk()), '/api/v1/chat': index() });
    expect(await screen.findByText('Waiting in line…')).toBeTruthy();
    await waitFor(() => expect(Stream.made).toHaveLength(1));
    const stream = Stream.made[0];
    expect(stream.url).toBe('/api/v1/chat/7/stream');
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    act(() => stream.step({ state: 'answering', content: '', reasoning: 'Let me think.' }));
    expect(screen.getByText('Thinking').closest('details')?.open).toBe(true);
    act(() => stream.step({ state: 'answering', content: 'One *two*', reasoning: 'Let me think.' }));
    expect(document.querySelector('[data-live] em')?.textContent).toBe('two');
    expect(screen.getByText('Thought first').closest('details')?.open).toBe(false);
    pending = false;
    act(() => stream.listeners.done());
    expect(stream.closed).toBe(true);
    expect(await screen.findByRole('button', { name: 'Send' })).toBeTruthy();
    expect(document.querySelector('[data-live]')).toBeNull();
    // Opening it renewed it; reading it again once the answer was kept left it where it was in the rail.
    expect(reads.filter((path) => !path.endsWith('/stream'))).toEqual(['/api/v1/chat/7', '/api/v1/chat/7?peek=1']);
  });

  it('is stopped with two clicks, and stopping what has just ended is no failure', async () => {
    const sent = serve({ '/api/v1/shell': shell, '/api/v1/chat/7': talk({ pending: { state: 'starting' } }), '/api/v1/chat': index() },
      { 'POST /api/v1/chat/7/stop': { status: 409, body: { error: { code: 'conflict', message: 'No answer is on its way in this conversation.' } } } });
    const stop = await screen.findByRole('button', { name: 'Stop' });
    fireEvent.click(stop);
    expect(sent).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Are you sure?' }));
    await waitFor(() => expect(sent.map((one) => one.url)).toEqual(['/api/v1/chat/7/stop']));
    expect(screen.queryByText(/No answer is on its way/)).toBeNull();
  });
});

describe('saying more', () => {
  it('sends with Enter, then clears the box; a refusal keeps what was typed', async () => {
    const sent = serve({ '/api/v1/shell': shell, '/api/v1/chat/7': talk(), '/api/v1/chat': index() },
      { 'POST /api/v1/chat/7/messages': { status: 202, body: { id: '7' } } });
    const box = await screen.findByPlaceholderText('Say more');
    fireEvent.change(box, { target: { value: 'And cake?' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(sent.at(-1)).toEqual({ method: 'POST', url: '/api/v1/chat/7/messages', body: { do: 'say', model: 'small', content: 'And cake?', attachments: [] } }));
    await waitFor(() => expect((box as HTMLTextAreaElement).value).toBe(''));
  });

  it('saves changed options a moment later, and Ask again sends with them', async () => {
    const sent = serve({ '/api/v1/shell': shell, '/api/v1/chat/7': talk(), '/api/v1/chat': index() },
      { 'POST /api/v1/chat/7': { status: 200, body: talk({ system: 'Use short sentences.' }) }, 'POST /api/v1/chat/7/messages': { status: 202, body: { id: '7' } } });
    await screen.findByPlaceholderText('Say more');
    const systems = screen.getAllByLabelText('System prompt') as HTMLTextAreaElement[];
    expect(systems.map((one) => one.value)).toEqual(['Be brief.', 'Be brief.']);  // Ask again's panel and the composer's edit one draft
    fireEvent.change(systems[0], { target: { value: 'Use short sentences.' } });
    expect((screen.getAllByLabelText('System prompt')[1] as HTMLTextAreaElement).value).toBe('Use short sentences.');
    await waitFor(() => expect(sent).toContainEqual({ method: 'POST', url: '/api/v1/chat/7', body: { system: 'Use short sentences.', thinking: true, sampling: { temperature: 0.5 } } }));
    expect((await screen.findAllByText('Saved.')).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Ask again' }));
    await waitFor(() => expect(sent.at(-1)).toEqual({ method: 'POST', url: '/api/v1/chat/7/messages', body: { do: 'again', model: 'small' } }));
  });

  it('starts a new conversation with its options and comparison model, then opens it', async () => {
    const sent = serve({ '/api/v1/shell': shell, '/api/v1/chat/9': talk({ id: '9', title: 'Hello' }), '/api/v1/chat': index() }, { 'POST /api/v1/chat': { status: 201, body: { id: '9' } } }, '/chat');
    const box = await screen.findByPlaceholderText('Ask something');
    fireEvent.change(box, { target: { value: 'Hello' } });
    fireEvent.change(screen.getByLabelText('Comparison model'), { target: { value: 'agent' } });
    fireEvent.change(screen.getByLabelText('temperature 0–2'), { target: { value: '0.2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(location.pathname).toBe('/chat/9'));
    expect(sent[0]).toEqual({ method: 'POST', url: '/api/v1/chat', body: {
      content: 'Hello', model: 'small', compare_model: 'agent', temporary: false, system: '', thinking: true, sampling: { temperature: 0.2 }, attachments: [] } });
    expect(await screen.findByText('Hello', { selector: '[data-conversation-heading]' })).toBeTruthy();
  });

  it('starts with a model named in the address, else the one remembered here, else the preferred one', async () => {
    const sent = serve({ '/api/v1/shell': shell, '/api/v1/chat': index() }, {}, '/chat?model=agent');
    fireEvent.change(await screen.findByPlaceholderText('Ask something'), { target: { value: 'Hi' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sent[0]?.body).toMatchObject({ model: 'agent', session_mode: 'fresh' }));  // a plugin model: its session mode is sent
    cleanup();
    localStorage.setItem('weightroom-chat-model:id-jordan:new', 'nothing-offered');
    const again = serve({ '/api/v1/shell': shell, '/api/v1/chat': index() }, {}, '/chat');
    fireEvent.change(await screen.findByPlaceholderText('Ask something'), { target: { value: 'Hi' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(again[0]?.body).toMatchObject({ model: 'small' }));
  });

  it('says so when no model is offered, and cannot send', async () => {
    serve({ '/api/v1/shell': shell, '/api/v1/chat': index({ models: [], conversations: [] }) }, {}, '/chat');
    expect(await screen.findByText('No models are available to your account.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('No conversations yet.')).toBeTruthy();
  });
});

describe('the conversation rail', () => {
  it('finds, renames and deletes, asking once more first', async () => {
    const sent = serve({ '/api/v1/shell': shell, '/api/v1/chat/7': talk(), '/api/v1/chat': index() },
      { 'POST /api/v1/chat/8': { status: 200, body: talk({ id: '8', title: 'Cake & tea' }) }, 'DELETE /api/v1/chat/8': { status: 200, body: { removed: '8' } } });
    const rail = (await screen.findAllByLabelText('Your conversations'))[0];
    fireEvent.change(screen.getAllByLabelText('Find a conversation')[0], { target: { value: 'cak' } });
    await waitFor(() => expect(rail.querySelectorAll('[data-conversation]')).toHaveLength(1));
    fireEvent.doubleClick(screen.getAllByText('Cake')[0]);
    const name = screen.getByLabelText('Conversation name') as HTMLInputElement;
    fireEvent.change(name, { target: { value: 'Cake & tea' } });
    fireEvent.submit(name.form!);
    await waitFor(() => expect(sent[0]).toEqual({ method: 'POST', url: '/api/v1/chat/8', body: { title: 'Cake & tea' } }));
    expect(await screen.findByText('Cake & tea')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Delete Cake & tea' }));
    expect(sent).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Del? Delete Cake & tea' }));
    await waitFor(() => expect(sent.at(-1)).toEqual({ method: 'DELETE', url: '/api/v1/chat/8', body: null }));
    await waitFor(() => expect(screen.queryByText('Cake & tea')).toBeNull());
    expect(location.pathname).toBe('/chat/7');  // another conversation was deleted: this one stays open
  });
});

describe('options', () => {
  it('are read from a conversation and sent with only the numbers filled in', () => {
    const options = optionsOf(talk({ sampling: { temperature: 0.5, top_k: 20 } }));
    expect(options.sampling).toEqual({ temperature: '0.5', top_k: '20', top_p: '', min_p: '' });
    expect(tuning(options, false)).toEqual({ system: 'Be brief.', thinking: true, sampling: { temperature: 0.5, top_k: 20 } });
    expect(tuning({ ...options, session_mode: 'persistent' }, true)).toMatchObject({ session_mode: 'persistent' });
    expect(optionsOf(null)).toMatchObject({ system: '', thinking: true });
    expect(lastModel(talk({ messages: [answer({ model: 'one' }), answer({ model: 'two' })] }))).toBe('two');
  });
});
