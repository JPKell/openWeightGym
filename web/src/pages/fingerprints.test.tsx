import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { Fingerprints } from './Fingerprints';
import { directoryUrl, matching, opened, previewed, recordUrl, type Fingerprint } from './fingerprints/archive';

let wide = true;
beforeAll(() => {
  window.matchMedia = ((query: string) => ({ matches: wide, media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); wide = true; });

const hex = (seed: number) => seed.toString(16).padStart(2, '0').repeat(32);
const record = (seed: number, more: Partial<Fingerprint> = {}): Fingerprint => ({
  fingerprint: hex(seed), node: 'compute', model: `model-${seed % 3}`, first: new Date((1798150000 - seed * 3600) * 1000).toISOString().replace('Z', '+00:00'),
  files: {
    model: { path: `/srv/models/file-${seed}.gguf`, size: 2 * 2 ** 30, sha256: 'ab'.repeat(32), says: { quantization: 'Q6_K', chat_template: false, missing: null } },
    ...(seed === 2 ? { mmproj: { path: '/srv/models/mmproj.gguf', size: 851443712, sha256: 'cd'.repeat(32), says: null } } : {}),
  },
  settings: { gpus: [0], flags: { model: `/srv/models/file-${seed}.gguf`, 'ctx-size': [32768, 16384, 8192][seed % 3], seed: 0 } },
  ...more,
});
const RECORDS = Array.from({ length: 26 }, (_, index) => record(index + 1));
RECORDS[3].model = '<img src=x onerror=alert(1)>';

describe('archive rules', () => {
  it('keeps a return link inside the archive, without nested return links', () => {
    for (const value of ['https://evil.test/fingerprints', '//evil.test/fingerprints', '/users', 'https://[']) {
      expect(directoryUrl(value)).toBe('/fingerprints?view=directory');
    }
    const kept = new URLSearchParams(directoryUrl('/fingerprints?start=ab&rows=all&page=3&sort=-2,5&return=/elsewhere&peek=x').split('?')[1]);
    expect(Object.fromEntries(kept)).toEqual({ start: 'ab', rows: 'all', page: '3', sort: '-2,5', view: 'directory' });
  });

  it('finds by fingerprint start, model or path, and opens one record only from a unique search', () => {
    const one = RECORDS[0];
    expect(opened(matching(RECORDS, new URLSearchParams({ start: one.fingerprint.slice(0, 16).toUpperCase() })), new URLSearchParams({ start: one.fingerprint }))).toBe(one);
    expect(opened(matching(RECORDS, new URLSearchParams({ start: one.fingerprint })), new URLSearchParams({ start: one.fingerprint, view: 'directory' }))).toBeNull();
    expect(matching(RECORDS, new URLSearchParams({ start: 'file-12.gguf' }))).toEqual([RECORDS[11]]);
    expect(matching(RECORDS, new URLSearchParams({ context: 'not-a-number' }))).toEqual([]);
  });

  it('opens and previews the copy on the node a link names (QA-027)', () => {
    const copies = ['jpk1', 'jpk2', 'jpk3'].map((node) => record(40, { node }));
    const found = matching(copies, new URLSearchParams({ start: hex(40) }));
    expect(opened(found, new URLSearchParams({ start: hex(40) }))).toBeNull();
    for (const copy of copies) {
      const params = new URLSearchParams(recordUrl(copy, '/fingerprints').split('?')[1]);
      expect(opened(matching(copies, params), params)).toBe(copy);
    }
    expect(previewed(copies, found, new URLSearchParams({ peek: hex(40), peek_node: 'jpk2' }))).toBe(copies[1]);
    expect(previewed(copies, found, new URLSearchParams({ peek: hex(40), peek_node: 'nowhere' }))).toBeNull();
  });
});

describe('Fingerprints', () => {
  it('lists the archive a page at a time, previews the first record and escapes names', async () => {
    serve({ '/api/v1/fingerprints': { fingerprints: RECORDS, may_see_log: false } }, '/fingerprints');
    show(Fingerprints);
    const peek = await screen.findByRole('complementary', { name: 'Record preview' });
    expect(peek.dataset.selectedFingerprint).toBe(RECORDS[0].fingerprint);
    expect(within(peek).getByText('chat template')).toBeTruthy();
    expect(within(peek).queryByText('missing')).toBeNull();
    expect(document.querySelectorAll('#fingerprint-rows [data-record]')).toHaveLength(12);
    expect(screen.getAllByText('<img src=x onerror=alert(1)>').length).toBeGreaterThan(0);
    expect(document.querySelector('img')).toBeNull();
    expect(screen.getByText('26 of 26 records')).toBeTruthy();
    fireEvent.click(document.querySelector('[data-fingerprint-page-step="1"]')!);
    expect(location.search).toContain('page=2');
    expect(screen.getByText('Showing 13–24 of 26')).toBeTruthy();
  });

  it('keeps filters, sorting and the preview in the address, and filters go back to page one', async () => {
    serve({ '/api/v1/fingerprints': { fingerprints: RECORDS, may_see_log: false } }, '/fingerprints?page=2');
    show(Fingerprints);
    await screen.findByRole('table');
    fireEvent.change(screen.getByLabelText('Context'), { target: { value: '16384' } });
    expect(new URLSearchParams(location.search).get('context')).toBe('16384');
    expect(location.search).not.toContain('page=');
    expect(screen.getByText('9 of 26 records')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sort by Context' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sort by Context' }));
    expect(new URLSearchParams(location.search).get('sort')).toBe('-5');
    const row = document.querySelector<HTMLElement>(`[data-fingerprint="${RECORDS[6].fingerprint}"]`)!;
    fireEvent.click(row.querySelector('[data-field="model"]')!);
    expect(new URLSearchParams(location.search).get('peek')).toBe(RECORDS[6].fingerprint);
    expect(screen.getByRole('complementary', { name: 'Record preview' }).dataset.selectedFingerprint).toBe(RECORDS[6].fingerprint);
  });

  it('says when nothing matches and disables the export', async () => {
    serve({ '/api/v1/fingerprints': { fingerprints: RECORDS, may_see_log: false } }, '/fingerprints?start=not-present&view=directory');
    show(Fingerprints);
    expect(await screen.findByText('No matching fingerprints')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Export results ↓' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('opens a complete record with every file, its settings and the way back', async () => {
    const back = '/fingerprints?model=model-2&view=directory&page=1';
    serve({ '/api/v1/fingerprints': { fingerprints: RECORDS, may_see_log: true } },
      `/fingerprints?${new URLSearchParams({ start: RECORDS[1].fingerprint, node: 'compute', return: back })}`);
    show(Fingerprints);
    expect(await screen.findByRole('heading', { name: 'Fingerprint record' })).toBeTruthy();
    expect(document.getElementById('record-hash')!.textContent).toBe(RECORDS[1].fingerprint);
    expect(document.querySelectorAll('#file-records [data-file-hash]')).toHaveLength(2);
    expect(screen.getByText('Projector')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Answers recorded for model-2' }).getAttribute('href')).toBe('/log?model=model-2');
    // File paths are evidence, not settings; other flags and settings are listed.
    const settings = within(document.getElementById('setting-rows')!);
    expect(settings.queryByText('model')).toBeNull();
    fireEvent.change(screen.getByLabelText('Search settings'), { target: { value: 'seed' } });
    expect(document.querySelectorAll('#setting-rows tr')).toHaveLength(1);
    const all = screen.getByRole('link', { name: '← All fingerprints' });
    expect(all.getAttribute('href')).toBe(back);
    fireEvent.click(all);
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Fingerprints' })).toBeTruthy());
    expect((screen.getByLabelText('Model') as HTMLSelectElement).value).toBe('model-2');
  });

  it('opens the record from a row on narrow screens', async () => {
    wide = false;
    serve({ '/api/v1/fingerprints': { fingerprints: RECORDS, may_see_log: false } }, '/fingerprints');
    show(Fingerprints);
    await screen.findByRole('table');
    expect(screen.queryByRole('complementary', { name: 'Record preview' })).toBeNull();
    fireEvent.click(document.querySelector(`[data-fingerprint="${RECORDS[2].fingerprint}"] [data-field="model"]`)!);
    expect(await screen.findByRole('heading', { name: 'Fingerprint record' })).toBeTruthy();
  });

  it('says when the archive cannot be read', async () => {
    serve({ '/api/v1/fingerprints': 403 }, '/fingerprints');
    show(Fingerprints);
    expect(await screen.findByText('The archive could not be loaded')).toBeTruthy();
  });
});

describe('a waiting search', () => {
  it('keeps a filter chosen while it waits', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    serve({ '/api/v1/fingerprints': { fingerprints: RECORDS, may_see_log: false } }, '/fingerprints?context=16384');
    show(Fingerprints);
    await screen.findByRole('table');
    fireEvent.change(screen.getByLabelText('Fingerprint or model'), { target: { value: 'model-1' } });
    fireEvent.change(screen.getByLabelText('Context'), { target: { value: '' } });
    vi.advanceTimersByTime(400);
    expect(Object.fromEntries(new URLSearchParams(location.search))).toEqual({ start: 'model-1', view: 'directory' });
    vi.useRealTimers();
  });
});
