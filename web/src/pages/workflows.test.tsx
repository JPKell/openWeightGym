import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { pageFor } from '../routes';
import { matches, Workflows, type Run, type RunRow, type WorkflowsPayload } from './Workflows';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); });

const row = (id: string, more: Partial<RunRow> = {}): RunRow => ({
  id, title: id, question: 'What changed?', collection: 'cedar', collection_title: 'Cedar sources', group: 'ready', state: 'ready_research',
  state_label: 'Ready for research', tone: 'secondary', next_action: 'Start research', search: `${id} what changed? cedar sources`, ...more,
});
const prompt = (kind: 'research' | 'draft', version = 1) => ({ id: `${kind}-${version}`, name: `Plain ${kind}`, kind, version, body: `Write the ${kind}.`, digest: `d-${kind}` });
const list = (more: Partial<WorkflowsPayload> = {}): WorkflowsPayload => ({
  workflows: [row('alpha', { title: 'Alpha review' }), row('beta', { title: 'Beta memo', group: 'review', state: 'review_research', state_label: 'Review research', tone: 'orange', next_action: 'Accept research' })],
  counts: { count: 2, review: 1, attention: 0, completed: 0 }, prompts: [prompt('research'), prompt('draft'), prompt('draft', 2)],
  collections: [{ id: 'cedar', title: 'Cedar sources', level: 'normal' }], models: ['chat'], unavailable: '', ...more,
});
const model = { id: 'chat', model_id: 'chat-id', fingerprint: 'fp', build: 'b1' };
const run = (id: string, more: Partial<Run> = {}): { workflow: Run } => ({
  workflow: {
    ...row(id), step: 0, active: false, level: 'normal', revision: 3, minimum: 0.65, research_accepted: false, research: {}, draft: {},
    sources: [{ id: 's1', name: 'notes.txt', line: 4 }],
    config: {
      temperature: 0.2, models: { research: model, draft: model }, prompts: { research: prompt('research'), draft: prompt('draft') },
      outputs: { research: 900, draft: 1200 }, systems: { research: { digest: 'sr', content: 'System research' }, draft: { digest: 'sd', content: 'System draft' } },
    },
    attempts: [], ...more,
  },
});

describe('Workflows', () => {
  it('is the page for its addresses', () => {
    expect(pageFor('/workflows')).toBe(Workflows);
    expect(pageFor('/workflows/abc_123')).toBe(Workflows);
    expect(matches(row('a', { search: 'cedar notes' }), 'CEDAR', '')).toBe(true);
    expect(matches(row('a'), '', 'review')).toBe(false);
  });

  it('opens the first matching run and filters from the address', async () => {
    const asked = serve({ '/api/v1/workflows': list(), '/api/v1/workflows/beta': run('beta', { title: 'Beta memo' }) }, '/workflows?state=review');
    show(Workflows);
    expect(await screen.findByText('1 of 2 runs')).toBeTruthy();
    expect(await screen.findByRole('heading', { name: 'Beta memo' })).toBeTruthy();
    expect(asked).toContain('/api/v1/workflows/beta');
    expect(document.querySelector('[aria-current="page"]')?.textContent).toContain('Beta memo');
    expect(screen.getByText('This plan keeps its chosen source revision, models and prompts. Start research when you are ready to retrieve evidence.')).toBeTruthy();
    fireEvent.change(document.getElementById('workflow-search')!, { target: { value: 'nothing' } });
    expect(await screen.findByText('No matching runs')).toBeTruthy();
    expect(new URLSearchParams(location.search).get('q')).toBe('nothing');
  });

  it('opens New run when there are none and offers prompts by kind', async () => {
    serve({ '/api/v1/workflows': list({ workflows: [], counts: { count: 0, review: 0, attention: 0, completed: 0 } }) }, '/workflows?collection=cedar');
    show(Workflows);
    expect(await screen.findByText('No saved workflows yet')).toBeTruthy();
    expect((document.getElementById('new-workflow') as HTMLDetailsElement).open).toBe(true);
    expect((document.getElementById('workflow-collection') as HTMLSelectElement).value).toBe('cedar');
    expect([...(document.getElementById('draft-prompt') as HTMLSelectElement).options].map((option) => option.text)).toEqual(['Plain draft · v1', 'Plain draft · v2']);
  });

  it('keeps an unsent plan across runs and creates it', async () => {
    let body: unknown;
    const asked = serve({
      '/api/v1/workflows': list(), '/api/v1/workflows/alpha': run('alpha', { title: 'Alpha review' }), '/api/v1/workflows/beta': run('beta', { title: 'Beta memo' }),
      '/api/v1/workflows/new1': run('new1', { title: 'New plan' }),
    }, '/workflows');
    show(Workflows);
    expect(await screen.findByRole('heading', { name: 'Alpha review' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '+ New workflow' }));
    fireEvent.change(document.getElementById('workflow-title')!, { target: { value: 'New plan' } });
    fireEvent.click(screen.getByRole('link', { name: /Beta memo/ }));
    expect((await screen.findAllByRole('heading', { name: 'Beta memo' })).length).toBe(2);
    expect(location.pathname).toBe('/workflows/beta');
    expect((document.getElementById('workflow-title') as HTMLInputElement).value).toBe('New plan');
    const inner = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init = {}) => {
      if (init.method === 'POST') { body = JSON.parse(String(init.body)); asked.push(`POST ${String(url)}`); return new Response(JSON.stringify({ said: 'Workflow saved.', id: 'new1' }), { headers: { 'content-type': 'application/json' } }); }
      return inner(url, init);
    });
    fireEvent.change(document.getElementById('workflow-collection')!, { target: { value: 'cedar' } });
    fireEvent.change(document.getElementById('workflow-question')!, { target: { value: 'What is new?' } });
    fireEvent.change(document.getElementById('research-model')!, { target: { value: 'chat' } });
    fireEvent.change(document.getElementById('draft-model')!, { target: { value: 'chat' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create workflow' }));
    expect(await screen.findByText('Workflow saved.')).toBeTruthy();
    expect(body).toMatchObject({ do: 'create', title: 'New plan', collection: 'cedar', research_prompt: 'research-1', draft_prompt: 'draft-1', minimum: '.65' });
    await waitFor(() => expect(location.pathname).toBe('/workflows/new1'));
  });

  it('shows research awaiting review with its sources, attempts and frozen configuration', async () => {
    const asked = serve({
      '/api/v1/workflows': list(),
      '/api/v1/workflows/beta': run('beta', {
        title: 'Beta memo', state: 'review_research', step: 1, research: { answer: 'Costs rose <b>4%</b>.', source_ids: ['s1'] },
        attempts: [{ step: 'research', ordinal: 1, state: 'succeeded', usage: { prompt_tokens: 120, output_tokens: null, cost: 0.0001 }, receipts: [{ request: '77' }] }],
      }),
      'POST /api/v1/workflows/beta': { said: 'Research accepted.' },
    }, '/workflows/beta');
    show(Workflows);
    expect(await screen.findByText('Costs rose <b>4%</b>.')).toBeTruthy();
    expect(document.getElementById('research-output')?.textContent).toContain('Awaiting review');
    expect(screen.getByRole('link', { name: 'notes.txt · line 4' }).getAttribute('href')).toBe('/collections/cedar/sources/s1');
    expect(document.querySelector('#workflow-steps [aria-current="step"]')?.textContent).toContain('Review research');
    expect(screen.getByRole('link', { name: '77' }).getAttribute('href')).toBe('/requests/77');
    expect(screen.getByText('0.000100')).toBeTruthy();
    expect(screen.getByText('Unavailable')).toBeTruthy();
    expect(screen.getByText('System research')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Accept research' }));
    expect(await screen.findByText('Research accepted.')).toBeTruthy();
    expect(asked).toContain('POST /api/v1/workflows/beta');
  });

  it('says a refusal and keeps checking a running step', async () => {
    let calls = 0;
    serve({
      '/api/v1/workflows': list(),
      '/api/v1/workflows/alpha': () => (++calls > 1 ? run('alpha', { title: 'Alpha review', research: { answer: 'Done now.', source_ids: [] } }) : run('alpha', { title: 'Alpha review', active: true, state: 'researching' })),
      'POST /api/v1/workflows/alpha': 403,
    }, '/workflows/alpha');
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      show(Workflows);
      expect(await screen.findByText('Research is in progress. Its output appears here when it is ready.')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Cancel current step' })).toBeTruthy();
      await vi.advanceTimersByTimeAsync(3100);
      expect(await screen.findByText('Done now.')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Start research' }));
      expect(await screen.findByText('Refused.')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});
