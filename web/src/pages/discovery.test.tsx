import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { pageFor } from '../routes';
import { Civitai, pagesOf, sourceLink } from './Civitai';
import { Hub, type HubAnswer } from './Hub';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const sources = { hub: true, civitai: true };
const sort = { key: 'downloads' as const, direction: '-1' as const, description: 'Most downloaded first' };
const blank: HubAnswer = { words: '', kind: '', repository: '', sources, files: null, found: null, next_cursor: '', sort };
const repositories = Array.from({ length: 20 }, (_, index) => ({ repository: `acme/model-${index}`, downloads: 1234567, likes: 12, made: '2026-11-10' }));
const files = {
  repository: 'acme/model-0', places: [{ name: 'classifier', free: 2 ** 40 }, { name: 'llm', free: 2 ** 40 }],
  files: [{ file: 'b-q8.gguf', size: 8 * 2 ** 30 }, { file: 'a-q4.gguf', size: 4 * 2 ** 30, parts: 2, decision_ready: true }, { file: 'here.gguf', size: 2 ** 30, here: 'llm' }],
};

describe('Hugging Face', () => {
  it('is the React page for /hub and /civitai', () => {
    expect(pageFor('/hub')).toBe(Hub);
    expect(pageFor('/civitai')).toBe(Civitai);
  });

  it('starts empty, with both sources offered', async () => {
    serve({ '/api/v1/hub': blank, '/api/v1/shell': {}, '/api/v1/downloads': { downloads: [] } }, '/hub');
    show(Hub);
    expect(await screen.findByText('A model library, ready to explore')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Civitai' }).getAttribute('href')).toBe('/civitai');
    expect(screen.getByRole('link', { name: 'Open Files' }).getAttribute('href')).toBe('/files');
  });

  it('lists results with sorting and pages, and opens a repository beside them', async () => {
    const asked = serve({
      '/api/v1/hub': { ...blank, words: 'model', repository: 'acme/model-0', found: repositories, next_cursor: 'next', files },
      '/api/v1/shell': {}, '/api/v1/downloads': { downloads: [] }, 'POST /api/v1/hub': { said: '1 file, 4 GB, coming down to llm.' },
    }, '/hub?q=model&repository=acme/model-0');
    show(Hub);
    const results = await screen.findByRole('table', { name: 'Repositories' });
    expect(within(results).getAllByRole('row')).toHaveLength(21);
    expect(within(results).getAllByText('1,234,567')).toHaveLength(20);
    expect(within(results).getByRole('columnheader', { name: /Downloads/ }).getAttribute('aria-sort')).toBe('descending');
    expect(within(results).getByRole('link', { name: 'Created' }).getAttribute('href')).toBe('/hub?q=model&sort=createdAt&direction=-1');
    expect(screen.getByRole('link', { name: 'Next' }).getAttribute('href')).toBe('/hub?q=model&sort=downloads&direction=-1&cursor=next');
    expect(screen.getByText('Page 1 · 20 repositories')).toBeTruthy();
    const listed = within(screen.getByRole('table', { name: 'Repository files' }));
    expect(listed.getAllByRole('checkbox').map((box) => (box as HTMLInputElement).value)).toEqual(['b-q8.gguf', 'a-q4.gguf', 'here.gguf']);
    fireEvent.click(listed.getByRole('button', { name: 'Sort by file' }));
    expect(listed.getAllByRole('checkbox').map((box) => (box as HTMLInputElement).value)).toEqual(['a-q4.gguf', 'b-q8.gguf', 'here.gguf']);
    expect((listed.getByLabelText('here.gguf') as HTMLInputElement).disabled).toBe(true);
    expect(listed.getByText('Ready for llama.cpp')).toBeTruthy();
    expect(listed.getByText(/and the other 1 of its 2 parts/)).toBeTruthy();
    expect((screen.getByLabelText('Download to model storage:') as HTMLSelectElement).value).toBe('llm');
    fireEvent.click(listed.getByLabelText('a-q4.gguf'));
    fireEvent.click(screen.getByRole('button', { name: 'Download selected files' }));
    expect(await screen.findByText('1 file, 4 GB, coming down to llm.')).toBeTruthy();
    expect(asked).toContain('POST /api/v1/hub');
  });

  it('offers classifier storage first for a classifier, and says when there is no storage', async () => {
    serve({ '/api/v1/hub': { ...blank, kind: 'classifier', repository: 'acme/model-0', files }, '/api/v1/shell': {}, '/api/v1/downloads': { downloads: [] } }, '/hub?repository=acme/model-0&kind=classifier');
    show(Hub);
    expect(((await screen.findByLabelText('Download to model storage:')) as HTMLSelectElement).value).toBe('classifier');
    cleanup();
    serve({ '/api/v1/hub': { ...blank, repository: 'acme/model-0', files: { ...files, places: [] } }, '/api/v1/shell': {}, '/api/v1/downloads': { downloads: [] } }, '/hub?repository=acme/model-0');
    show(Hub);
    expect(await screen.findByRole('link', { name: 'Set a model storage folder' })).toBeTruthy();
  });
});

describe('Civitai', () => {
  it('keeps provider links to HTTPS, and pages of twelve', () => {
    expect(sourceLink('https://civitai.com/models/1')).toBe('https://civitai.com/models/1');
    expect(sourceLink('javascript:alert(1)')).toBe('');
    expect(sourceLink(undefined)).toBe('');
    const found = Array.from({ length: 25 }, (_, index) => ({ name: `v${index}`, repository: `civitai/${index}`, kind: index % 5 ? 'Checkpoint' : 'LORA', base_model: 'SDXL 1.0' }));
    expect(pagesOf(found, '', '', 'next', '').map((page) => [page.rows.length, page.next])).toEqual([[12, ''], [12, ''], [1, 'next']]);
    expect(pagesOf(found, 'LORA', '', 'next', 'next').map((page) => [page.rows.length, page.next])).toEqual([[5, '']]);
    expect(pagesOf([], '', '', '', '')).toEqual([{ rows: [], next: '' }]);
  });

  it('searches from the address, shows versions and starts a download into image storage', async () => {
    const asked = serve({
      '/api/v1/civitai': { sources, types: [['Checkpoint', 'Checkpoint'], ['LORA', 'LoRA']], base_groups: [['SDXL', ['SDXL 1.0']]], settings: true },
      '/api/v1/shell': {}, '/api/v1/downloads': { downloads: [] },
      '/mirrorwall-discovery': (path: string) => path.includes('repository=')
        ? { files: [{ file: 'weights.safetensors', size: 2 ** 31 }, { file: 'weights.gguf', size: 2 ** 30 }], places: [{ name: 'image' }, { name: 'encoders' }] }
        : { found: [{ name: 'Landscape · v1', repository: 'civitai/1', kind: 'Checkpoint', base_model: 'SDXL 1.0', url: 'https://civitai.com/models/1', trigger_words: ['landscape'] }], next_cursor: '' },
      'POST /mirrorwall-discovery': { downloading: ['weights.safetensors'] },
    }, '/civitai?q=landscape&format=.safetensors');
    show(Civitai);
    const card = await screen.findByRole('article', { name: 'Landscape · v1' });
    expect(within(card).getByText('Checkpoint · SDXL 1.0')).toBeTruthy();
    expect(within(card).getByText('Trigger words: landscape')).toBeTruthy();
    expect(within(card).getByRole('link', { name: 'Model page' }).getAttribute('href')).toBe('https://civitai.com/models/1');
    expect(screen.getByText('1 model version on this page')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Image preview settings' })).toBeTruthy();
    fireEvent.click(within(card).getByRole('button', { name: 'Choose file' }));
    const destination = await within(card).findByLabelText('Download destination');
    expect([...(destination as HTMLSelectElement).options].map((one) => one.text)).toEqual(['Image models', 'Text encoders']);
    expect(within(card).queryByRole('button', { name: /weights\.gguf/ })).toBeNull();
    fireEvent.click(within(card).getByRole('button', { name: 'weights.safetensors · 2.00 GiB' }));
    expect(await screen.findByText('Download started. Progress appears below and on Files.')).toBeTruthy();
    await waitFor(() => expect(asked).toContain('POST /mirrorwall-discovery'));
    expect(asked.some((path) => path.startsWith('/mirrorwall-discovery?q=landscape&paged=1'))).toBe(true);
  });

  it('says plainly when the provider answers something incomplete', async () => {
    serve({
      '/api/v1/civitai': { sources, types: [], base_groups: [], settings: false }, '/api/v1/shell': {}, '/api/v1/downloads': { downloads: [] },
      '/mirrorwall-discovery': { found: [{ id: 'huggingface/repository' }] },
    }, '/civitai?q=style');
    show(Civitai);
    expect(await screen.findByText('Civitai returned incomplete model data. Please retry the search.')).toBeTruthy();
    expect(screen.getByText('Search could not be completed')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Image preview settings' })).toBeNull();
  });
});
