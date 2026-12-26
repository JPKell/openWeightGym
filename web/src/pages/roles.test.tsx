import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { digest, modelHref, Roles, savedDraft, shares, type Candidate, type RolesFound } from './Roles';
import { pageFor } from '../routes';

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const candidate = (name: string, more: Partial<Candidate> = {}): Candidate => ({
  name, weight: 1, score: 1, quality: null, warm: false, resident: false, evidence: [], fit: 'fits', decision: 'Loads first.',
  reliability: { factor: 1, state: 'healthy', reason: 'No failures.' }, ...more,
});
const pick = (picked: string) => ({ picked, because: 'the top of the list', models: [candidate('strong', { weight: 2.5, score: 2.5 }), candidate('quick')] });
const found = (more: Partial<RolesFound> = {}): RolesFound => ({
  roles: ['chat', 'code'], role: { name: 'chat', models: { quick: 1, strong: 2.5 }, benchmark_shares: {}, benchmarks: { ifeval: 1 } },
  picks: { chat: pick('strong'), 'chat:best': pick('strong'), 'chat:available': pick('quick'), 'chat:fast': pick('quick') },
  models: ['quick', 'strong', 'other'], benchmarks: [{ id: 'ifeval', name: 'Instructions', direction: 'high', summary: 'Follows instructions.' }, { id: 'speed', name: 'Speed', direction: 'high', summary: 'Tokens a second.' }],
  presets: { coding: { ifeval: 2 }, chat: { ifeval: 4, speed: 2 } }, publication_warning: '', ...more,
});
const posts = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(String(init?.body)));
const pages = (more: Record<string, unknown> = {}) => ({ '/api/v1/roles': found(), 'POST /api/v1/roles': { said: 'Saved.' }, '/api/v1/shell': { preferences: {} }, ...more });

describe('Roles', () => {
  it('is a React page', () => {
    expect(pageFor('/roles')).toBe(Roles);
  });

  it('orders candidates as the pick ranks them and compares numbers by value', () => {
    const data = found();
    const saved = savedDraft(data.role!, data.picks.chat, data.benchmarks);
    expect(saved.models.map((model) => model.name)).toEqual(['strong', 'quick']);
    expect(saved.benchmarks).toEqual({ ifeval: '1', speed: '0' });
    expect(digest({ ...saved, loaded: '25.0' })).toBe(digest(saved));
    expect(shares({ a: '3', b: '1', c: '0' })).toEqual({ shares: { a: '75.0% share', b: '25.0% share', c: 'Ignored' }, status: '2 benchmarks selected.' });
    expect(shares({ a: 'NaN' }).status).toBe('Use finite weights from 0 to 1e100.');
    expect(modelHref('org/model:q4')).toBe('/models/org/model:q4');
  });

  it('shows each way of asking and keeps a draft across roles', async () => {
    serve(pages(), '/roles');
    show(Roles);
    const preview = await screen.findByRole('complementary', { name: 'Request preview' });
    expect(within(preview).getByRole('link', { name: 'strong' }).getAttribute('href')).toBe('/models/strong');
    fireEvent.change(within(preview).getByLabelText('How your app asks'), { target: { value: ':available' } });
    expect(within(preview).getByText('chat:available')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('weight of quick'), { target: { value: '4' } });
    expect(screen.getByText('Unsaved changes', { selector: '[data-role-save-state]' })).toBeTruthy();
    expect(within(preview).getByText('Last saved pick')).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: 'code' }));
    expect(location.search).toBe('?role=code');
    expect(screen.getByText('1 role with unsaved changes')).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: 'chat' }));
    expect((screen.getByLabelText('weight of quick') as HTMLInputElement).value).toBe('4');
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect((screen.getByLabelText('weight of quick') as HTMLInputElement).value).toBe('1');
  });

  it('saves models, tuning and benchmark presets', async () => {
    serve(pages(), '/roles?role=chat');
    show(Roles);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove quick from role' }));
    fireEvent.change(screen.getByLabelText('Add a candidate'), { target: { value: 'other' } });
    fireEvent.click(screen.getByRole('button', { name: '+ Add model' }));
    fireEvent.click(screen.getByText('Fine-tune selection'));
    fireEvent.click(screen.getByRole('button', { name: 'Use chat weights' }));
    expect(document.querySelector('[data-benchmark-share="speed"]')!.textContent).toBe('33.3% share');
    fireEvent.click(screen.getByLabelText('Tool calls'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved.');
    expect(posts()[0]).toEqual({ do: 'save', name: 'chat', models: { strong: '2.5', other: '1' }, loaded_bonus: '25', fast_loaded_bonus: '100',
      evidence: { benchmarks: { ifeval: '4', speed: '2' }, missing: 'manual', stale: 'warn', max_age_days: '0', requires: { pictures: false, tools: true, stays: false, tokens: '0' } } });
  });

  it('creates the first role and removes one with two clicks', async () => {
    serve(pages({ '/api/v1/roles': found({ roles: [], role: null, picks: {} }) }), '/roles');
    show(Roles);
    expect(await screen.findByText('No roles yet.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('New role'), { target: { value: 'chat' } });
    fireEvent.change(screen.getByLabelText('Its first model'), { target: { value: 'strong' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create role' }));
    await vi.waitFor(() => expect(posts()[0]).toEqual({ do: 'add', name: 'chat', models: { strong: '1' } }));
    await vi.waitFor(() => expect(location.search).toBe('?role=chat'));
    cleanup();
    serve(pages(), '/roles');
    show(Roles);
    const remove = await screen.findByRole('button', { name: 'Remove the role chat' });
    fireEvent.click(remove);
    fireEvent.click(remove);
    await vi.waitFor(() => expect(posts().at(-1)).toEqual({ do: 'remove', name: 'chat' }));
  });
});
