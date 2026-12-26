import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { pageFor } from '../routes';
import { FilePage } from './FilePage';
import { Files } from './Files';
import {
  changesOf, changeSummary, driveSize, metadataShown, totals, transferRule, visible,
  type Column, type FileAnswer, type FilesAnswer, type LibraryRow, type Place,
} from './files/api';

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const GB = 2 ** 30, TB = 2 ** 40;
const place = (name: string, files: number, total: number, free: number, drive: string): Place =>
  ({ name, relative: name, folder: `/models/${name}`, files, total, free, filesystem: drive });
const columns: Column[] = [{ name: 'storage', label: 'Storage' }, { name: 'compute', label: 'compute' }];
const row = (id: string, cells: LibraryRow['cells'], more: Partial<LibraryRow> = {}): LibraryRow => ({
  id, name: `${id}.gguf`, path: `/srv/storage/llm/${id}.gguf`, machine: 'front', relative: `llm/${id}.gguf`, stored: true, size: GB, what: 'model',
  facts: { name: id.toUpperCase() }, copies: { storage: [{ machine: 'front', path: `/srv/storage/llm/${id}.gguf` }] }, cells, ...more,
});
const stored = { present: true, why: "In storage. Delete it from storage on the file's own page." };
const answer = (more: Partial<FilesAnswer['found']> = {}): FilesAnswer => ({
  type: '', machine: '', downloads: false, file_types: [{ value: '', label: 'All files' }, { value: 'model', label: 'Models' }],
  found: {
    artifact_machine: 'front', store_available: true, cleanable: 1, arranging: false, distributions: [], library_columns: columns,
    library: [row('alpha', { storage: stored, compute: {} }), row('beta', { storage: stored, compute: { present: true, why: 'Used by mine. Change that model first.', used: true } })],
    nodes: [
      { name: 'front', label: 'Control node', state: 'ready', answering: true, problems: [], place_groups: [
        { root: '/srv/storage', places: [place('llm', 900 * GB, 500 * GB, 50 * GB, 'b'), place('projectors', GB, 500 * GB, 50 * GB, 'c')] }] },
      { name: 'gpu-box', label: 'gpu-box', state: 'ready', answering: true, problems: [], place_groups: [
        { root: '/var/models', places: [place('llm', 300 * GB, 2 * TB, TB, 'a'), place('adapters', 2 * GB, 2 * TB, TB, 'a')] }] },
      { name: 'laptop', label: 'laptop', state: 'not answering', answering: false, problems: [], place_groups: [] },
    ],
    ...more,
  },
});

describe('Files', () => {
  it('is the React page for /files and /file', () => {
    expect(pageFor('/files')).toBe(Files);
    expect(pageFor('/file')).toBe(FilePage);
  });

  it('counts each drive once and writes big drives in TB', () => {
    expect(totals({ places: [place('llm', 300 * GB, 2 * TB, TB, 'a'), place('adapters', 2 * GB, 2 * TB, TB, 'a')] })).toEqual({ files: 302 * GB, total: 2 * TB, free: TB, drives: 1 });
    expect(totals({ places: [place('llm', 900 * GB, 500 * GB, 50 * GB, 'b'), place('p', GB, 500 * GB, 50 * GB, 'c')] }).drives).toBe(2);
    expect(driveSize(TB)).toBe('1.0 TB');
    expect(driveSize(100 * GB)).toBe('100.0 GB');
  });

  it('sends only the boxes changed, and never one that cannot change', () => {
    const rows = answer().found.library;
    expect(changesOf(rows, columns, {})).toEqual([]);
    const changes = changesOf(rows, columns, { 'alpha\ncompute': true, 'beta\ncompute': false, 'alpha\nstorage': false });
    expect(changes).toEqual([{ row: 'alpha', at: 'compute', keep: true }]);
    expect(changeSummary(changes)).toBe('1 copy to make. The storage copy always stays.');
    expect(changeSummary([{ keep: true }, { keep: false }, { keep: false }])).toBe('1 copy to make, 2 copies to remove. The storage copy always stays.');
  });

  it('allows a transfer only of files that can go, and says why not', () => {
    const [alpha, beta] = answer().found.library;
    const rule = (more: Partial<Parameters<typeof transferRule>[0]>) => transferRule({ selected: [alpha], source: 'storage', destination: 'compute', move: false, pending: 0, arranging: false, ...more });
    expect(rule({})).toEqual({ disabled: false, note: 'Storage originals always stay.' });
    expect(rule({ selected: [] }).disabled).toBe(true);
    expect(rule({ destination: 'storage' }).note).toBe('Choose a different destination.');
    expect(rule({ pending: 1 }).note).toContain('Apply or undo');
    expect(rule({ selected: [beta], source: 'compute', destination: 'storage', move: true }).note).toContain('in use, protected');
    expect(rule({ arranging: true }).disabled).toBe(true);
    expect(visible(alpha, 'ALP', '')).toBe(true);
    expect(visible(alpha, '', 'gpu')).toBe(false);
  });

  it('filters metadata by every word and by group', () => {
    const entries: [string, string][] = [['general.name', 'Tiny'], ['tiny.context_length', '4096'], ['tokenizer.chat_template', 'long']];
    expect(metadataShown(entries, 'context', 'all')).toEqual([['tiny.context_length', '4096']]);
    expect(metadataShown(entries, 'context', 'tokenizer')).toEqual([]);
    expect(metadataShown(entries, '', 'general')).toHaveLength(1);
  });

  it('shows each location, its room and folders, and a node that is not answering', async () => {
    serve({ '/api/v1/files': answer(), '/api/v1/shell': {} }, '/files');
    show(Files);
    const places = within(await screen.findByRole('table', { name: 'Model file locations' }));
    const storage = within(places.getByRole('row', { name: 'Storage' }));
    expect(storage.getByText(/\/ 1\.0 TB/)).toBeTruthy();
    expect(storage.getByText('100.0 GB')).toBeTruthy();
    expect(storage.getByText('on 2 drives')).toBeTruthy();
    expect(storage.getByRole('link', { name: 'Storage' }).getAttribute('href')).toBe('/files');
    const node = within(places.getByRole('row', { name: 'gpu-box' }));
    expect(node.getByText('302.0 GB')).toBeTruthy();
    expect(node.queryByText(/drives/)).toBeNull();
    expect(node.getByRole('link', { name: 'gpu-box' }).getAttribute('href')).toBe('/files?machine=gpu-box');
    expect(places.getByText(/This node is offline/)).toBeTruthy();
    expect(screen.queryByText(/cache/i)).toBeNull();
    expect(screen.getAllByRole('progressbar')).toHaveLength(2);
  });

  it('says plainly when there is no storage', async () => {
    serve({ '/api/v1/files': answer({ store_available: false, library: [], library_columns: [], nodes: [
      { name: 'front', label: 'Control node', state: 'ready', answering: true, problems: ['/mnt/models is not available.'], place_groups: [] }] }), '/api/v1/shell': {} }, '/files');
    show(Files);
    expect(await screen.findByText('No model-file locations are available yet.')).toBeTruthy();
    expect(screen.getByText('/mnt/models is not available.')).toBeTruthy();
    expect(screen.getByText(/Control node model storage is optional/)).toBeTruthy();
    expect(screen.getByText('No model storage folder is set up.')).toBeTruthy();
  });

  it('ticks a box and applies it in two clicks', async () => {
    const asked = serve({ '/api/v1/files': answer(), '/api/v1/shell': {}, 'POST /api/v1/files': { said: 'Started 1 copy. Progress is shown here.' } }, '/files');
    show(Files);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'alpha.gguf in compute' }));
    expect(screen.getByText('1 copy to make. The storage copy always stays.')).toBeTruthy();
    expect((screen.getByRole('checkbox', { name: /^beta\.gguf in compute: Used by mine/ }) as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Apply changes' }));
    fireEvent.click(screen.getByRole('button', { name: 'Are you sure? Apply changes' }));
    expect(await screen.findByText('Started 1 copy. Progress is shown here.')).toBeTruthy();
    expect(asked).toContain('POST /api/v1/files');
  });
});

describe('A file', () => {
  const file: FileAnswer = {
    file: { path: '/srv/storage/llm/spare.gguf', size: GB, place: 'llm', facts: { what: 'model', name: 'Spare' }, used_by: [], used_by_all: [], used_nodes: [] },
    told: { facts: { name: 'Spare', architecture: 'tiny' }, metadata: [['general.name', 'Spare']] }, unread: '',
    places: [{ name: 'llm', folder: '/srv/storage/llm', free: 10 * GB, total: TB, files: GB }, { name: 'classifier', folder: '/srv/storage/classifier', free: 10 * GB, total: TB, files: 0 }],
    models: [], fits: [], artifact_machine: 'front', video: false, nodes: [],
    destinations: [{ name: 'compute', answering: true, available: true, present: false, free: 50 * GB, place: 'llm' }],
  };

  it('deletes only with its name typed, in two clicks', async () => {
    const asked = serve({ '/api/v1/file': file, '/api/v1/shell': {}, 'POST /api/v1/file': 422 }, '/file?path=/srv/storage/llm/spare.gguf');
    show(FilePage);
    const button = await screen.findByRole('button', { name: 'Delete this file' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/The file's name/), { target: { value: 'spare.gguf' } });
    fireEvent.click(button);
    fireEvent.click(screen.getByRole('button', { name: 'Are you sure? Delete this file' }));
    expect(await screen.findByText('Refused.')).toBeTruthy();
    expect(asked).toContain('POST /api/v1/file');
  });

  it('distributes to the nodes ticked, and offers the other places to copy to', async () => {
    serve({ '/api/v1/file': file, '/api/v1/shell': {} }, '/file?path=/srv/storage/llm/spare.gguf');
    show(FilePage);
    expect(await screen.findByText('1 node selected')).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Distribute to compute' }));
    expect((screen.getByRole('button', { name: 'Distribute' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('option', { name: 'classifier · 10.0 GB free' })).toBeTruthy();
    expect(document.getElementById('metadata-count')?.textContent).toBe('1 entries');
  });
});
