import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { pageFor } from '../routes';
import { DryFit, type FitAnswer } from './DryFit';
import {
  allocation, autoFit, draftKey, interpolate, judge, keepDraft, membersOf, overrideLimits, restoreDraft, selectSaved, selectionCount,
  typeContext, type FitModel, type Resource,
} from './dry-fit/plan';

HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.open = true; };
HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.open = false; };
afterEach(() => { cleanup(); vi.unstubAllGlobals(); sessionStorage.clear(); });

const cpu = (name: string, more: Partial<FitModel> = {}): FitModel => ({
  id: `id-${name}`, name, local_name: name, engine: 'llama_cpp', kind: 'llm', profile: null, fixed: false, min: 1024, max: 8192,
  context: 8192, selected: false, locked: false, placement: 0, placements: [{ cards: [], label: 'System RAM' }], points: [],
  ram_points: [[1024, 128], [8192, 1024]], unknown: false, guessed: false, exclusive: false, observed_gpu_mib: [], ram_note: 'Measured RSS',
  spill: false, enabled: true, profile_label: '', parallel: 1, shared_context: false, ...more,
});
const ram = (budget: number | null): Resource => ({ id: '__cpu__', name: 'System RAM', total: 8192, budget, other: 0, reserve: 512 });

describe('Dry fit planning', () => {
  it('is the React page for /dry-fit', () => expect(pageFor('/dry-fit')).toBe(DryFit));

  it('reads memory off the measured line and carries it on past the ends', () => {
    const line: [number, number][] = [[1024, 128], [8192, 1024]];
    expect(interpolate(line, 1024)).toBe(128);
    expect(interpolate(line, 4608)).toBeCloseTo(576);
    expect(interpolate(line, 16384)).toBeCloseTo(2048);
    expect(interpolate([[0, [100, 50]], [10, [200, 150]]], 5, 1)).toBe(100);
    expect(interpolate([], 5)).toBe(0);
    const gpu = cpu('gpu', { placements: [{ cards: ['A'], label: 'A' }], points: [[0, [1000]], [8192, [3000]]], ram_points: [[0, 512]] });
    expect(allocation(gpu, [])).toEqual({ A: 3000, __cpu__: 512 });
    expect(allocation({ ...gpu, placements: [{ cards: ['A'], label: 'A', whole: true }] }, [{ ...ram(0), id: 'A', budget: 7000 }])).toEqual({ A: 7000, __cpu__: 512 });
  });

  it('says whether the selection fits, and why not', () => {
    const models = [cpu('a', { selected: true }), cpu('b', { selected: true })];
    expect(judge(models, [ram(4096)], true, {}).state).toBe('fits');
    expect(judge(models, [ram(1500)], true, {})).toMatchObject({ state: 'over', detail: 'System RAM: 0.5 GiB over' });
    expect(judge(models, [ram(null)], true, {}).state).toBe('unknown');
    expect(judge(models, [ram(4096)], false, {}).title).toBe('Node unavailable');
    expect(judge(models, [ram(4096)], true, { 'id-a': '0' }).title).toBe('Review context values');
    expect(judge([cpu('a')], [ram(4096)], true, {}).state).toBe('empty');
    const card = { ...ram(8000), id: 'A', name: 'A · VRAM' };
    const onA = (name: string, exclusive: boolean) => cpu(name, { selected: true, exclusive, placements: [{ cards: ['A'], label: 'A' }], points: [[0, [100]]], ram_points: [] });
    expect(judge([onA('x', true), onA('y', false)], [card, ram(4096)], true, {}).title).toBe('Exclusive placement conflict');
  });

  it('fits unlocked contexts as large as they go, and leaves locked ones', () => {
    const models = Array.from({ length: 8 }, (_, index) => cpu(`m${index}`, { selected: true, locked: index === 0 }));
    const fitted = autoFit(models, [ram(4096)], true);
    expect(judge(fitted.models, [ram(4096)], true, {}).state).toBe('fits');
    expect(fitted.models[0].context).toBe(8192);
    expect(fitted.models[1].context).toBeLessThan(8192);
    expect(fitted.said).toBe('Adjusted 7 unlocked LLM contexts. Locked values and fixed audio/image profiles stayed unchanged.');
    const stuck = autoFit(models, [ram(100)], true);
    expect(stuck.models).toBe(models);
    expect(stuck.said).toContain('cannot fit');
  });

  it('counts every type, rerankers and classifiers once chosen', () => {
    expect(selectionCount([cpu('a', { selected: true }), cpu('r', { selected: true, kind: 'rerank' })])).toBe('2 selected · 1 LLM · 1 reranker · 0 audio · 0 image · 0 video');
  });

  it('keeps a typed context until it is valid, and Override limits takes it', () => {
    let state = typeContext([cpu('a', { selected: true })], {}, 'id-a', '9001');
    expect(state.invalid).toEqual({ 'id-a': '9001' });
    expect(state.models[0].context).toBe(8192);
    state = overrideLimits(state.models, state.invalid, 'id-a', true);
    expect(state.invalid).toEqual({});
    expect(state.models[0]).toMatchObject({ context: 9001, override_limits: true });
    expect(typeContext(state.models, {}, 'id-a', '1.5').invalid).toEqual({ 'id-a': '1.5' });
    state = overrideLimits(state.models, {}, 'id-a', false);
    expect(state.invalid).toEqual({ 'id-a': '9001' });
  });

  it('selects a saved set at its exact settings and names what changed', () => {
    const models = [cpu('a'), cpu('b', { fixed: true, profile: { family: 'sdxl' } })];
    const picked = selectSaved(models, [
      { model_id: 'id-a', cards: [], context: 9001 }, { model_id: 'id-b', cards: ['B'], profile: { family: 'sdxl' } }, { model_id: 'gone', label: 'Old', cards: [] },
    ]);
    expect(picked.models[0]).toMatchObject({ selected: true, context: 9001, override_limits: true });
    expect(picked.models[1].selected).toBe(false);
    expect(picked.warnings).toEqual(['b: placement, context bounds or fixed profile changed', 'Old: unavailable on this node']);
    expect(membersOf(picked.models)).toEqual([{ model: 'a', cards: [], context: 9001 }]);
  });

  it('keeps a draft for each account and node, and drops what no longer matches', () => {
    const key = draftKey('jordan', 'compute');
    expect(key).toBe('weightroom-fit-v1:jordan:compute');
    keepDraft(key, [cpu('a', { selected: true, context: 2001, locked: true }), cpu('b', { selected: true, context: 512 })], { 'id-b': '512' });
    const restored = restoreDraft(key, [cpu('a'), cpu('b'), cpu('c')]);
    expect(restored?.models.map((one) => [one.selected, one.context, one.locked])).toEqual([[true, 2001, true], [true, 512, false], [false, 8192, false]]);
    expect(restored?.invalid).toEqual({ 'id-b': '512' });
    const moved = restoreDraft(key, [cpu('a', { placements: [{ cards: ['A'], label: 'A' }] })]);
    expect(moved?.said).toBe('Review changed placement or context limits for: a.');
    expect(restoreDraft(draftKey('jordan', 'other'), [cpu('a')])).toBeNull();
  });
});

const answer = (models: FitModel[], more: Partial<FitAnswer> = {}): FitAnswer => ({
  nodes: ['compute', 'rig'], machine: 'compute', roles: false,
  workspace: { models, resources: [ram(4096)], ram_offload: false, max_members: 16, machine: 'compute', api_path: '/turnstile/machines/compute/control/loadouts', available: true },
  loadouts: { loadouts: [{ name: 'Daily', version: 2, models: [{ model_id: 'id-a', name: 'a', cards: [], context: 2048 }], undo: true }], leases: [] },
  ...more,
});

describe('The Dry fit page', () => {
  it('plans a selection, saves it and previews a set', async () => {
    const asked = serve({
      '/api/v1/dry-fit': answer([cpu('a'), cpu('b', { selected: true })]), '/api/v1/shell': { person: { identity: 'jordan' } },
      'POST /api/v1/dry-fit': (path: string) => path && { review: { name: 'Daily', version: 2, token: 't', can_apply: true, joint: { fits: true, note: 'Fine.' }, models: [{ name: 'a', changes: [{ field: 'ctx-size', before: 4096, after: 2048 }] }] } },
    }, '/dry-fit');
    show(DryFit);
    expect(await screen.findByText('1 selected · 1 LLM · 0 audio · 0 image · 0 video')).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select a' }));
    expect(screen.getByText('2 selected · 2 LLM · 0 audio · 0 image · 0 video')).toBeTruthy();
    expect(document.getElementById('verdict')?.dataset.state).toBe('fits');
    fireEvent.change(screen.getByLabelText('Context tokens for a'), { target: { value: '0' } });
    expect(document.getElementById('verdict-title')?.textContent).toBe('Review context values');
    expect((screen.getByRole('button', { name: 'Save current selection' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Context tokens for a'), { target: { value: '2048' } });
    expect((screen.getByRole('button', { name: 'Save current selection' }) as HTMLButtonElement).disabled).toBe(false);
    expect(JSON.parse(sessionStorage.getItem('weightroom-fit-v1:jordan:compute') ?? '{}').models).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    const review = await screen.findByRole('region', { name: 'Load-out configuration preview' });
    expect(within(review).getByText('ctx-size')).toBeTruthy();
    fireEvent.click(within(review).getByRole('button', { name: 'Apply settings' }));
    expect(within(review).getByRole('button', { name: 'Are you sure? Apply settings' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'API example' }));
    expect(document.getElementById('fit-api-code')?.textContent).toContain('$OWG_URL/turnstile/machines/compute/control/loadouts');
    await waitFor(() => expect(asked).toContain('POST /api/v1/dry-fit'));
  });

  it('says a node is unavailable and keeps its sets out of reach', async () => {
    serve({ '/api/v1/dry-fit': answer([cpu('a')], { workspace: { ...answer([]).workspace, models: [cpu('a')], available: false },
      loadouts: { loadouts: [], leases: [], why: 'Node compute is unavailable. Reconnect to save, review or load its sets.' } }), '/api/v1/shell': {} }, '/dry-fit');
    show(DryFit);
    expect(await screen.findByText('Node compute is unavailable. Reconnect to save, review or load its sets.')).toBeTruthy();
    expect(document.getElementById('verdict-title')?.textContent).toBe('Node unavailable');
    expect(screen.queryByRole('button', { name: 'Save current selection' })).toBeNull();
    expect(screen.getByRole('link', { name: 'rig' }).getAttribute('href')).toBe('/dry-fit?machine=rig');
  });
});
