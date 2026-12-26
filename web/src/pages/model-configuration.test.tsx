import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { pageFor } from '../routes';
import { ModelConfiguration } from './ModelConfiguration';
import { Models } from './Models';
import views from './model-configuration/views.fixture.json';

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

/** The element with this id, once the page has drawn it. */
const byId = <T extends HTMLElement>(id: string) => waitFor(() => {
  const found = document.getElementById(id);
  if (!found) throw new Error(`No #${id} yet`);
  return found as T;
});
const posts = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST').map(([url, init]) => [String(url), JSON.parse(String(init?.body ?? '{}'))]);
const pages = (more: Record<string, unknown> = {}) => ({
  '/api/v1/models/language': (path: string) => (path.includes('part=state') ? { model: views.llm.model, build: '', file_href: '' } : views.llm),
  '/api/v1/models/picture': (path: string) => (path.includes('part=state') ? { model: views.media.model, build: '', file_href: '' } : views.media),
  '/api/v1/shell': { preferences: {} }, ...more,
});

describe('model Configuration', () => {
  it('is the page of one model, and not of the studios under /models', () => {
    expect(pageFor('/models/language')).toBe(ModelConfiguration);
    expect(pageFor('/models/org/model.gguf')).toBe(ModelConfiguration);
    expect(pageFor('/models')).toBe(Models);
    for (const studio of ['/models/images', '/models/audio', '/models/video', '/models/image-workflows', '/models/audio/edit']) expect(pageFor(studio)).not.toBe(ModelConfiguration);
  });

  it('says what the address says was done', async () => {
    serve(pages(), '/models/language?node=compute&said=Renamed.');
    show(ModelConfiguration);
    expect(await screen.findByText('Renamed.')).toBeTruthy();
  });

  it('offers only flags without fields of their own as more generation defaults', async () => {
    serve(pages(), '/models/language?node=compute');
    show(ModelConfiguration);
    const adding = await byId<HTMLSelectElement>('add-generation-flag');
    const offered = [...adding.options].map((option) => option.value).filter(Boolean);
    expect(offered).toContain('mirostat');
    for (const own of ['temp', 'top-p', 'reasoning', 'seed']) expect(offered).not.toContain(own);
  });

  it('offers the reasoning levels the chat template reports, beside the usual ones, as text', async () => {
    const reporting = { ...views.llm, model: { ...views.llm.model, chat_template_caps: { reasoning_effort_levels: ['brief', '<future>'] } } };
    serve(pages({ '/api/v1/models/language': reporting }), '/models/language?node=compute');
    show(ModelConfiguration);
    const effort = await byId<HTMLSelectElement>('generation-reasoning-effort');
    const offered = [...effort.options].map((option) => [option.value, option.textContent]);
    expect(offered).toContainEqual(['brief', 'Brief']);
    expect(offered).toContainEqual(['high', 'High']);
    expect(offered).toContainEqual(['<future>', '<future>']);  // drawn as text, never as markup
    expect(effort.querySelector('future')).toBeNull();
  });

  it('keeps the typed draft when a save is refused, and sends the form by name', async () => {
    serve(pages({ 'POST /api/v1/models/language': 422 }), '/models/language?node=compute');
    show(ModelConfiguration);
    const ctx = await byId<HTMLInputElement>('ctx');
    fireEvent.change(ctx, { target: { value: '4096' } });
    expect(document.querySelector('[data-model-dirty]')?.textContent).toMatch(/unsaved/i);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Refused.')).toBeTruthy();
    expect((document.getElementById('ctx') as HTMLInputElement).value).toBe('4096');
    const [[url, body]] = posts();
    expect(url).toBe('/api/v1/models/language?node=compute');
    expect(body.do).toBe('save-settings');
    expect(body.form.ctx).toEqual(['4096']);
    expect(body.form.engine).toEqual(['llama_cpp']);
  });

  it('shows an image model’s profile, its studio and its compute locations', async () => {
    serve(pages(), '/models/picture?node=compute');
    show(ModelConfiguration);
    const edit = await screen.findByRole('link', { name: 'Edit settings' });
    expect(edit.getAttribute('href')).toBe('/models/images?node=compute&model=picture');
    expect(screen.getByText('Load-time measurements only.')).toBeTruthy();
    expect(within(screen.getByText('Family').parentElement as HTMLElement).getByText(/sdxl/)).toBeTruthy();
  });
});
