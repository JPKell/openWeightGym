import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { draftFor, problemOf, readArguments, type ToolSchema } from '../components/ToolArguments';
import { pageFor } from '../routes';
import { serve, show } from '../test/serve';
import { Tools, type ToolsFound } from './Tools';

// Radix measures its switches; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const SCHEMA: ToolSchema = { required: ['path'], properties: {
  path: { type: 'string', minLength: 2 }, limit: { type: 'integer', minimum: 1, maximum: 10 },
  share: { type: 'number', exclusiveMinimum: 0 }, plain: { type: 'boolean', default: false }, nested: { type: 'object' },
} };

const found = (more: Partial<ToolsFound> = {}): ToolsFound => ({
  seen: '2026-12-25T10:00:00Z', call_timeout: 30, server_source: 'settings/toollocker.toml',
  servers: [{ name: 'nas', description: 'the NAS', level: 'sensitive', target: 'http://nas:9100/mcp' }],
  tools: [{ name: 'nas__read_file', server_level: 'sensitive', level: '', schema: {} }],
  toolsets: { reading: ['nas__*'] }, changed: { tool_levels: false, toolsets: true }, try_sets: ['reading'],
  sections: [], may_restart: false, remote: null, web_credentials: null, ...more,
});

describe('tool arguments', () => {
  it('reads typed values as JSON where the schema says so, and says what to correct', () => {
    const draft = { ...draftFor(SCHEMA), raw: false };
    expect(draftFor(SCHEMA).raw).toBe(true);  // an object property needs raw JSON
    expect(draft.typed).toEqual({ plain: 'false' });
    expect(() => readArguments(SCHEMA, draft)).toThrow('Complete the required arguments.');
    expect(readArguments(SCHEMA, { ...draft, typed: { path: '/a', limit: '3', plain: 'false' } })).toEqual({ path: '/a', limit: 3, plain: false });
    expect(() => readArguments(SCHEMA, { ...draft, typed: { path: '/a', limit: '11' } })).toThrow('Correct the limit argument: Must be at least 1 and at most 10.');
    expect(problemOf(SCHEMA.properties!.share, '0', false)).toBe('Must be more than 0.');
    expect(() => readArguments(SCHEMA, { ...draft, raw: true, rawText: '[1]' })).toThrow('Arguments must be a JSON object.');
  });
});

describe('Tools', () => {
  it('is a React page', () => {
    expect(pageFor('/tools')).toBe(Tools);
  });

  it('shows the servers, saves a level and the tool sets whole', async () => {
    serve({ '/api/v1/tools': found(), 'POST /api/v1/tools': { said: 'Saved. The ToolLocker takes it on within a few seconds.' }, '/api/v1/shell': { preferences: {} } }, '/tools');
    show(Tools);
    expect(await screen.findByText('http://nas:9100/mcp')).toBeTruthy();
    const levels = screen.getByRole('table', { name: 'Tool levels' });
    fireEvent.change(within(levels).getByRole('combobox'), { target: { value: 'normal' } });
    expect(screen.getAllByText('Unsaved changes.').length).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: 'Save levels' }));
    await screen.findByText('Saved. The ToolLocker takes it on within a few seconds.');
    fireEvent.change(screen.getByLabelText('New tool set'), { target: { value: 'code' } });
    fireEvent.change(screen.getByLabelText('Its tools'), { target: { value: 'code__*, files__read' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save tool sets' }));
    await vi.waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST').length).toBe(2));
    const [first, second] = vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(String(init?.body)));
    expect(first).toEqual({ do: 'levels', levels: { nas__read_file: 'normal' } });
    expect(second).toEqual({ do: 'toolsets', sets: { reading: ['nas__*'], code: ['code__*', 'files__read'] } });
  });

  it('refuses a tool set without tools before sending it', async () => {
    serve({ '/api/v1/tools': found(), '/api/v1/shell': { preferences: {} } }, '/tools');
    show(Tools);
    fireEvent.change(await screen.findByLabelText('reading /mcp/reading'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save tool sets' }));
    expect(await screen.findByText('A tool set needs at least one tool. Tick Remove to take one away.')).toBeTruthy();
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });
});
