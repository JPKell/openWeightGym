import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { pageFor } from '../routes';
import { copyNow, fileLabel, Models, room, shownRows, type CatalogueRow, type EditorFound, type ModelsFound } from './Models';

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const row = (name: string, more: Partial<CatalogueRow> = {}): CatalogueRow => ({
  name, engine: 'llama_cpp', vision: false, alone: false, adapters: [], kind: 'llm', order: 10, fingerprint: '', size: 2e9, href: `/models/${name}?node=compute`,
  family: '', decision: '', contexts: [4096], sizes: [2e9], active: 0, in_use: 0, search: `${name} llama_cpp compute`,
  placements: [{ node: 'compute', state: 'installed', label: 'Installed', href: `/models/${name}?node=compute`, disabled: false,
    copy: { name, size: 2e9, flags: { 'ctx-size': 4096 }, min_context: 2048, measurements: [{ context: 4096, mib: [3000] }], last_used: null } }],
  ...more,
});
const found = (more: Partial<ModelsFound> = {}): ModelsFound => ({
  kind: 'llm', kinds: [{ value: 'all', label: 'All models' }, { value: 'llm', label: 'LLM' }, { value: 'image', label: 'Image' }], node: '',
  nodes: [{ name: 'compute', state: 'ready', accepting_work: true }, { name: 'spare', state: 'ready', accepting_work: true }],
  catalogue: { rows: [row('small', { order: 2 }), row('big', { order: 1, sizes: [9e9], active: 1, placements: [...row('big').placements, { ...row('big').placements[0], node: 'spare', state: 'loaded' }] })],
    installations: 3, nodes: 2, active: 1, in_use: 0, offline: [] },
  installations: [], measuring: { models: ['small'], running: [], runs: [] }, adaptor_models: [], manage_plugins: false, build: 'b4000', downloads: true, ...more,
});
const file = (path: string, machine = 'compute', more = {}) => ({ path, machine, size: 2 ** 31, place: 'storage_llm', facts: { what: 'model', trained_context: 8192 }, ...more });
const editor = (more: Partial<EditorFound> = {}): EditorFound => ({
  engines: [{ id: 'llama_cpp', label: 'llama.cpp', enabled: true, nodes: ['compute', 'spare'] }], engine: 'llama_cpp', cards: [],
  files: [file('/models/llm/Qwen-7B.gguf')], projectors: [],
  file_nodes: [{ name: 'compute', answering: true, files: [file('/models/llm/Qwen-7B.gguf')], places: [{ name: 'storage_llm', folder: '/models/llm', free: 2 ** 40 }] },
    { name: 'spare', answering: true, files: [], places: [{ name: 'storage_llm', folder: '/data/llm', free: 2 ** 30 }] }],
  ...more,
});
const posts = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST').map(([url, init]) => [String(url), JSON.parse(String(init?.body ?? '{}'))]);
const pages = (more: Record<string, unknown> = {}) => ({ '/api/v1/models': found(), '/api/v1/models/editor': editor(), '/api/v1/shell': { preferences: {} }, ...more });

describe('Models', () => {
  it('is a React page, and a model of its own is another', () => {
    expect(pageFor('/models')).toBe(Models);
    expect(pageFor('/models/qwen')).not.toBe(Models);  // a model of its own has its Configuration page
  });

  it('filters and sorts the catalogue, and says what each copy is doing', () => {
    const rows = found().catalogue.rows;
    expect(shownRows(rows, '', 'all', 'order').map((one) => one.name)).toEqual(['big', 'small']);
    expect(shownRows(rows, '', 'all', 'name').map((one) => one.name)).toEqual(['big', 'small']);
    expect(shownRows(rows, '', 'all', 'size').map((one) => one.name)).toEqual(['small', 'big']);
    expect(shownRows(rows, '', 'active', 'order').map((one) => one.name)).toEqual(['big']);
    expect(shownRows(rows, 'SMA', 'all', 'order').map((one) => one.name)).toEqual(['small']);
    expect(copyNow({ name: 'a', size: 1, loaded: 'ready', cards: ['CUDA0'], running: 2, context_loaded: 8192 })).toBe('loaded on CUDA0 · 2 answering · 8,192 context');
    expect(copyNow({ name: 'a', size: null })).toBe('its file is missing');
    expect(fileLabel({ path: '/m/llm/a.gguf', machine: 'front', size: 2 ** 31 })).toBe('Control node · a.gguf · 2.0 GB');
  });

  it('says when a file does not fit a node it would be copied to', () => {
    const nodes = editor().file_nodes;
    const pick = { path: '/models/llm/Qwen-7B.gguf', machine: 'compute' };
    expect(room(nodes, ['compute'], [pick])).toBe('');
    expect(room(nodes, ['compute', 'spare'], [pick])).toBe('Not enough model storage space on spare. The files need 2.00 GiB plus 1 GiB spare. No action can start.');
  });

  it('lists the models, keeps filters in the address and opens a row’s details', async () => {
    serve(pages(), '/models');
    show(Models);
    const table = await screen.findByRole('table', { name: 'Installed models' });
    expect(within(table).getAllByRole('row').slice(1).map((one) => one.getAttribute('data-catalogue-row'))).toEqual(['big', 'small']);
    expect(screen.getByText('2 of 2 models')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Find a model'), { target: { value: 'small' } });
    expect(location.search).toBe('?search=small');
    expect(screen.getByText('1 of 2 models')).toBeTruthy();
    const small = table.querySelector('[data-catalogue-row="small"]') as HTMLElement;
    fireEvent.keyDown(small, { key: 'Enter' });
    expect(small.getAttribute('aria-expanded')).toBe('true');
    expect(within(small).getByText('Memory at max').nextElementSibling?.textContent).toBe('2.9 GB');
    fireEvent.change(screen.getByLabelText('Find a model'), { target: { value: 'nothing' } });
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByText('2 of 2 models')).toBeTruthy();
  });

  it('measures memory, and stops a run under way after a second click', async () => {
    const running = found({ measuring: { models: ['small'], running: [{ node: 'compute', by: 'jordan', now: 'small', done: [], left: ['small'], failed: {} }],
      runs: [{ node: 'compute', by: 'jordan', now: 'small', done: [], left: ['small'], failed: {} }] } });
    serve(pages({ 'POST /api/v1/models/measure': { said: 'Measuring the models that have no measure. The list shows how far it has got.' } }), '/models');
    show(Models);
    fireEvent.click(await screen.findByRole('button', { name: 'Measure memory · 1' }));
    expect(await screen.findByText('Measuring the models that have no measure. The list shows how far it has got.')).toBeTruthy();
    expect(posts()).toEqual([['/api/v1/models/measure', { do: 'start', node: '' }]]);
    cleanup();
    serve(pages({ '/api/v1/models': running, 'POST /api/v1/models/measure': { said: 'Asked for the measuring to stop.' } }), '/models');
    show(Models);
    expect((await screen.findByRole('button', { name: 'Measure memory · 1' })).hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Stop measuring' }));
    fireEvent.click(screen.getByRole('button', { name: 'Are you sure? Stop measuring' }));
    expect(await screen.findByText('Asked for the measuring to stop.')).toBeTruthy();
  });

  it('adds a model from a stored file and watches its installation', async () => {
    serve(pages({ 'POST /api/v1/models': { said: 'Preparing model files for compute. The model is added to each only after its files are verified.', install: ['7'] } }), '/models?node=compute');
    show(Models);
    const form = await screen.findByRole('form', { name: 'Add model' });
    const add = await within(form).findByRole('button', { name: 'Add model' });
    expect(add.hasAttribute('disabled')).toBe(true);
    expect(within(form).getByText('Choose a model file from model storage.')).toBeTruthy();
    fireEvent.change(within(form).getByLabelText('File'), { target: { value: JSON.stringify({ path: '/models/llm/Qwen-7B.gguf', machine: 'compute' }) } });
    expect((within(form).getByLabelText('Model name') as HTMLInputElement).value).toBe('qwen-7b');
    expect((within(form).getByLabelText('Maximum context') as HTMLInputElement).value).toBe('8192');
    expect((within(form).getByLabelText('Minimum context') as HTMLInputElement).value).toBe('4096');
    expect(within(form).getByText('Trained context: 8,192 tokens.')).toBeTruthy();
    fireEvent.click(within(form).getByLabelText('spare'));
    expect(within(form).getByText(/Not enough model storage space on spare/)).toBeTruthy();
    fireEvent.click(within(form).getByLabelText('spare'));
    fireEvent.click(add);
    expect(await screen.findByText('Preparing model files for compute. The model is added to each only after its files are verified.')).toBeTruthy();
    const [url, body] = posts()[0];
    expect(url).toBe('/api/v1/models');
    expect(body).toEqual({ nodes: ['compute'], artifact: { path: '/models/llm/Qwen-7B.gguf', machine: 'compute' },
      fields: { engine: 'llama_cpp', name: 'qwen-7b', prepare_files: 'yes', shown_node: 'compute', projector: '', min_context: '4096', ctx: '8192', embedding: false, reranking: false } });
    expect(new URLSearchParams(location.search).getAll('install')).toEqual(['7']);
  });

  it('shows a refusal beside Add and keeps what was typed', async () => {
    serve(pages({ 'POST /api/v1/models': 422 }), '/models?node=compute');
    show(Models);
    const form = await screen.findByRole('form', { name: 'Add model' });
    fireEvent.change(await within(form).findByLabelText('File'), { target: { value: JSON.stringify({ path: '/models/llm/Qwen-7B.gguf', machine: 'compute' }) } });
    fireEvent.click(within(form).getByRole('button', { name: 'Add model' }));
    expect(await within(form).findByText('Refused.')).toBeTruthy();
    expect((within(form).getByLabelText('Model name') as HTMLInputElement).value).toBe('qwen-7b');
  });

  it('shows what a model’s own page did, from the address, until another view is chosen', async () => {
    serve(pages(), '/models?said=Removed%20small.%20Its%20file%20is%20left%20where%20it%20is.');
    show(Models);
    expect(await screen.findByText('Removed small. Its file is left where it is.')).toBeTruthy();
    fireEvent.click(within(await screen.findByRole('navigation', { name: 'Model type' })).getByRole('link', { name: 'All models' }));
    expect(location.search).toBe('?kind=all');
    expect(screen.queryByText('Removed small. Its file is left where it is.')).toBeNull();
  });

  it('sends image and audio models to their own studios', async () => {
    serve(pages({ '/api/v1/models': found({ kind: 'image' }) }), '/models?kind=image');
    show(Models);
    expect((await screen.findByRole('link', { name: 'Add image model' })).getAttribute('href')).toBe('/models/images?new=1');
    expect(screen.queryByRole('button', { name: /Measure memory/ })).toBeNull();
  });
});
