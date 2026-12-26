import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { pageFor } from '../routes';
import { Collection, CollectionSource, Collections, describe as summarise, documentTone, matches, type CollectionPayload, type Inventory, type Summary } from './Collections';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); });

const summary = (id: string, more: Partial<Summary> = {}): Summary => ({
  id, title: id, level: 'normal', model_label: 'embed', state: 'ready', state_label: 'Ready to retrieve', tone: 'success',
  document_count: 1, ready_count: 1, chunk_count: 3, ...more,
});
const inventory = (more: Partial<Inventory> = {}): Inventory => ({
  collections: [summary('cedar', { title: 'Cedar sources' }), summary('oak', { title: 'Oak policy', state: 'attention', state_label: 'Needs attention', tone: 'orange' })],
  limit: 7, sources: 2, ready: 1, attention: 1, embedders: ['embed'], levels: ['normal', 'sensitive'], unavailable: '', ...more,
});
const collection = (state = 'ready', more: Partial<CollectionPayload> = {}): CollectionPayload => ({
  collection: {
    id: 'cedar', title: 'Cedar sources', level: 'normal', model_label: 'embed', model_id: 'embed-id', fingerprint: 'fp', build: 'b1', dimensions: state === 'ready' ? 1024 : null,
    documents: [{ id: 'd1', name: 'notes.txt', mime: 'text/plain', state, status: state === 'failed' ? 'Refused <script>x</script>' : 'Indexed chunks: 1.', chunks: 1, diagnostics: state === 'failed' ? { request: '42' } : {} }],
  },
  embedders: ['embed'], answer_models: ['chat'], unavailable: '',
  content_limits: { document_max_mib: 1, chat_max_text_kib: 512, document_max_pages: 50, documents_per_collection: 20, chunks_per_collection: 2000 }, ...more,
});

describe('Collections', () => {
  it('is the page for its addresses', () => {
    expect(pageFor('/collections')).toBe(Collections);
    expect(pageFor('/collections/abc123')).toBe(Collection);
    expect(pageFor('/collections/abc123/sources/f00')).toBe(CollectionSource);
  });

  it('summarises sources and badges each state', () => {
    expect(summarise([])).toBe('Upload a source to begin.');
    const doc = (state: string) => ({ id: state, name: state, mime: 'text/plain', state, status: '', chunks: 0 });
    expect(summarise([doc('ready'), doc('failed'), doc('stopped'), doc('new')])).toBe('1 ready · 1 failed; see the reason below · 1 stopped · 1 awaiting indexing or retry.');
    expect(summarise([doc('indexing')])).toBe('Indexing 1 source(s)… Status updates automatically.');
    expect([documentTone('stopped'), documentTone('failed'), documentTone('ready')]).toEqual(['neutral', 'warning', 'success']);
    expect(matches(summary('a', { title: 'Cedar' }), 'cedar', '')).toBe(true);
    expect(matches(summary('a', { title: 'Cedar' }), '', 'attention')).toBe(false);
  });

  it('shows the inventory against its limit and filters it from the address', async () => {
    serve({ '/api/v1/collections': inventory() }, '/collections?state=attention');
    show(Collections);
    expect(await screen.findByText('2 / 7')).toBeTruthy();
    expect(screen.getByText('1 of 2 collections')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Oak policy' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Cedar sources' })).toBeNull();
    fireEvent.change(document.getElementById('collection-search')!, { target: { value: 'nothing' } });
    expect(await screen.findByText('No collections match')).toBeTruthy();
    expect(new URLSearchParams(location.search).get('q')).toBe('nothing');
    expect(screen.getByText(/Up to 7 owner-private collections/)).toBeTruthy();
  });

  it('opens New collection when there are none', async () => {
    serve({ '/api/v1/collections': inventory({ collections: [], sources: 0, ready: 0, attention: 0 }) }, '/collections');
    show(Collections);
    expect(await screen.findByText('Start with a business use case')).toBeTruthy();
    expect((document.getElementById('new-collection') as HTMLDetailsElement).open).toBe(true);
  });

  it('shows a collection, a refusal with its request and the evidence of an answer', async () => {
    const asked = serve({
      '/api/v1/collections/cedar': collection('failed'),
      'POST /api/v1/collections/cedar': () => ({ result: { answer: 'The budget is 47.', sources: [{ id: 'c1', name: 'notes.txt', similarity: 0.91234, text: 'The Cedar budget is 47.', line: 1 }], cited: ['c1'], requests: ['77'] } }),
    }, '/collections/cedar');
    show(Collection);
    expect(await screen.findByRole('heading', { name: 'Cedar sources' })).toBeTruthy();
    expect(screen.getByText('Refused <script>x</script>')).toBeTruthy();
    expect(screen.getByRole('link', { name: '42' }).getAttribute('href')).toBe('/requests/42');
    expect(screen.getByText('0 ready · 1 failed; see the reason below.')).toBeTruthy();
    expect(document.querySelector('#collection-steps [aria-current="step"]')?.textContent).toContain('Prepare sources');
    fireEvent.change(document.getElementById('collection-question')!, { target: { value: 'What is the budget?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search sources' }));
    expect(await screen.findByText('The budget is 47.')).toBeTruthy();
    expect(screen.getByText('Similarity 0.912')).toBeTruthy();
    expect(screen.getByText('Line 1 · cited')).toBeTruthy();
    expect(screen.getAllByRole('link', { name: 'notes.txt' }).map((link) => link.getAttribute('href'))).toEqual(['/collections/cedar/documents/d1/download', '/collections/cedar/sources/c1']);
    expect(asked).toContain('POST /api/v1/collections/cedar');
    expect((document.getElementById('collection-question') as HTMLTextAreaElement).value).toBe('What is the budget?');
  });

  it('keeps checking sources while they are indexed', async () => {
    let calls = 0;
    serve({ '/api/v1/collections/cedar': () => (++calls === 1 ? collection('indexing') : collection('ready')) }, '/collections/cedar');
    show(Collection);
    expect(await screen.findByText('Indexing 1 source(s)… Status updates automatically.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
    await waitFor(() => expect(screen.getByText('1 ready.')).toBeTruthy(), { timeout: 4000 });
    expect(screen.getByRole('button', { name: 'Reindex' })).toBeTruthy();
  });

  it('shows one excerpt as text', async () => {
    serve({ '/api/v1/collections/cedar/sources/c1': {
      collection: { id: 'cedar', title: 'Cedar sources', level: 'normal' },
      source: { id: 'c1', name: 'notes.txt', text: '<script>untrusted</script>', line: 2, ordinal: 0, document: 'd1', digest: 'abc', generation: 1 },
    } }, '/collections/cedar/sources/c1');
    show(CollectionSource);
    expect(await screen.findByText('<script>untrusted</script>')).toBeTruthy();
    expect(screen.getByText('Line 2 · chunk 1 · normal')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Cedar sources' }).getAttribute('href')).toBe('/collections/cedar');
  });
});
