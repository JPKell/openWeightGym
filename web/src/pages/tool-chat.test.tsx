import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { pageFor } from '../routes';
import { byServer, matchesTool, ToolChat, type Tool, type ToolTalk } from './ToolChat';

// Radix measures its controls; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); history.replaceState(null, '', '/'); });

const tools: Tool[] = [
  { name: 'files__read_file', description: 'Read a file', inputSchema: { properties: { file: { type: 'string', description: 'Path' } }, required: ['file'] } },
  { name: 'files__list_folder', description: 'List a folder', inputSchema: { properties: {} } },
  { name: 'web__fetch', description: 'Fetch a page', inputSchema: { properties: { url: { type: 'string' } } } },
];
const index = { conversations: [{ id: '7', title: 'Earlier tools', updated: '2026-12-26T10:00:00+00:00' }], models: ['chat'] };
const talk = (more: Partial<ToolTalk> = {}): ToolTalk => ({ id: '7', title: 'Earlier tools', pending: false, messages: [], tool_state: {}, ...more });
/** Record each POST body, answering it from `answers` by path. */
function posts(answers: Record<string, unknown>) {
  const sent: { path: string; body: Record<string, unknown> }[] = [];
  const inner = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init = {}) => {
    if (init.method !== 'POST') return inner(url, init);
    const path = String(url);
    sent.push({ path, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify(answers[path] ?? {}), { status: answers[path] === undefined ? 404 : 200, headers: { 'content-type': 'application/json' } });
  });
  return sent;
}

describe('Tool chat', () => {
  it('is the page for its addresses and groups tools by server', () => {
    expect(pageFor('/chat/tools')).toBe(ToolChat);
    expect(pageFor('/chat/tools/12')).toBe(ToolChat);
    expect(byServer(tools).map(([server, entries]) => [server, entries.length])).toEqual([['files', 2], ['web', 1]]);
    expect(matchesTool(tools[2], 'PAGE')).toBe(true);
    expect(matchesTool(tools[2], 'folder')).toBe(false);
  });

  it('runs a tool directly in a new conversation and shows its exact result', async () => {
    let read = 0;
    serve({
      '/api/v1/chat/tools': index, '/api/v1/chat/tools/tools': { tools, toolsets: ['reading'] },
      '/api/v1/chat/tools/9': () => (++read && talk({ id: '9', title: 'Tool conversation', messages: [{ role: 'tool', content: '', exact: { content: [{ type: 'text', text: 'exact <result>' }], isError: false }, tool_call: { id: 'd1', function: { name: 'files__read_file', arguments: '{"file":"a"}' } }, decision: { approve: true } }] })),
    }, '/chat/tools');
    const sent = posts({ '/api/v1/chat/tools': { id: '9' }, '/api/v1/chat/tools/9/actions': { id: '9' } });
    show(ToolChat);
    expect(await screen.findByText('Ready.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'files' })).toBeTruthy();
    fireEvent.change(document.getElementById('tool-chat-argument-file')!, { target: { value: 'a' } });
    fireEvent.click(screen.getByRole('button', { name: 'Run tool' }));
    await waitFor(() => expect(location.pathname).toBe('/chat/tools/9'));
    expect(sent.map((one) => one.path)).toEqual(['/api/v1/chat/tools', '/api/v1/chat/tools/9/actions']);
    expect(sent[1].body).toEqual({ do: 'direct', name: 'files__read_file', arguments: { file: 'a' }, toolset: '' });
    expect((await screen.findAllByText('exact <result>')).length).toBeGreaterThan(0);
    expect(screen.getByText('isError: false')).toBeTruthy();
    expect(screen.getByText('Tool call and decision')).toBeTruthy();
    expect(read).toBeGreaterThan(0);
  });

  it('holds new requests while a proposal waits, and keeps an edited proposal', async () => {
    serve({
      '/api/v1/chat/tools': index, '/api/v1/chat/tools/tools': { tools, toolsets: [] },
      '/api/v1/chat/tools/7': talk({ messages: [{ role: 'user', content: 'Use a tool' }], tool_state: { pending: [{ id: 'c1', function: { name: 'web__fetch', arguments: '{"url":"x"}' } }] } }),
    }, '/chat/tools/7');
    const sent = posts({ '/api/v1/chat/tools/7/actions': { id: '7' } });
    show(ToolChat);
    expect(await screen.findByText('Review each proposed call before it runs.')).toBeTruthy();
    expect(document.querySelector('#tool-chat-proposals [data-description]')?.textContent).toBe('Fetch a page');
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Run tool' }) as HTMLButtonElement).disabled).toBe(true);
    const field = document.getElementById('proposal-c1-arguments') as HTMLTextAreaElement;
    expect(field.readOnly).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Edit arguments' }));
    expect(field.readOnly).toBe(false);
    fireEvent.change(field, { target: { value: '{"url":"edited"}' } });
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toMatchObject({ do: 'decision', call_id: 'c1', approve: true, arguments: { url: 'edited' } });
  });

  it('says when no model may propose calls and when the tools cannot be read', async () => {
    serve({ '/api/v1/chat/tools': { conversations: [], models: [] }, '/api/v1/chat/tools/tools': 503 }, '/chat/tools');
    show(ToolChat);
    expect(await screen.findByText('No tool-capable model is available to your account. You can still call tools directly.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true);
    expect(await screen.findByText('Refused.')).toBeTruthy();
    expect(screen.getAllByText('No conversations yet.').length).toBeGreaterThan(0);
  });

  it('keeps checking a running task and offers Stop', async () => {
    let calls = 0;
    serve({
      '/api/v1/chat/tools': index, '/api/v1/chat/tools/tools': { tools, toolsets: [] },
      '/api/v1/chat/tools/7': () => (++calls > 1 ? talk({ messages: [{ role: 'assistant', content: 'Finished', model: 'chat' }] }) : talk({ pending: true })),
    }, '/chat/tools/7');
    vi.useFakeTimers({ shouldAdvanceTime: true });
    show(ToolChat);
    expect(await screen.findByText('Working…')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
    await vi.advanceTimersByTimeAsync(800);
    expect(await screen.findByText('Finished')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
  });
});
