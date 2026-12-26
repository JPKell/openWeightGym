import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { CloudApis, rowsOf, withAdded, type CloudAccount, type CloudFound } from './CloudApis';
import { pageFor } from '../routes';

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const account = (more: Partial<CloudAccount>): CloudAccount => ({
  index: 1, name: 'work', url: 'https://openrouter.ai/api/v1', provider: 'OpenRouter', mark: 'OR', ceiling: 25, spent: 1.5, state: 'ready',
  status: 'Key installed', percent: 6, endpoint_context: 'Also used by personal. Changes here apply only to work.', key: true,
  models: { fast: { theirs: 'vendor/fast', in: 1, out: 2, vision: true } }, ...more,
});
const found = (more: Partial<CloudFound> = {}): CloudFound => ({
  accounts: [account({}), account({ index: 2, name: 'personal', key: false, state: 'key', status: 'Needs API key', models: {}, ceiling: null })],
  endpoints: 1, models: 1, spent: 1.5, ...more,
});
const posts = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(String(init?.body)));
const pages = (more: Record<string, unknown> = {}) => ({ '/api/v1/cloud-apis': found(), 'POST /api/v1/cloud-apis': { said: 'Saved.' }, '/api/v1/shell': { preferences: {} }, ...more });

describe('Cloud APIs', () => {
  it('is a React page', () => {
    expect(pageFor('/cloud-apis')).toBe(CloudApis);
  });

  it('adds models offered since a table draft began', () => {
    const before = account({});
    const draft = rowsOf(before).slice(0, 1).map((row) => ({ ...row, ours: 'renamed' }));
    const after = account({ models: { fast: before.models.fast, 'vendor/big': { theirs: 'vendor/big' } } });
    expect(withAdded(draft, ['vendor/fast'], after).map((row) => row.theirs)).toEqual(['vendor/fast', 'vendor/big']);
  });

  it('keeps drafts per account and saves one settings group', async () => {
    serve(pages(), '/cloud-apis?state=key');
    show(CloudApis);
    expect(await screen.findByText('1 of 2 accounts')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Account state'), { target: { value: 'all' } });
    expect(location.search).toBe('');
    fireEvent.change(screen.getByLabelText('API endpoint'), { target: { value: 'https://draft.example/v1' } });
    expect(document.querySelector('[data-draft="connection"]')!.textContent).toBe('Unsaved changes');
    fireEvent.click(document.querySelector('[data-cloud-choice="personal"]')!);
    expect((document.getElementById('account-id') as HTMLInputElement).value).toBe('personal');
    fireEvent.click(document.querySelector('[data-cloud-choice="work"]')!);
    expect((screen.getByLabelText('API endpoint') as HTMLInputElement).value).toBe('https://draft.example/v1');
    expect(document.querySelector('[data-cloud-choice="work"] [data-draft-mark]')).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: '04 · Spending & removal' }));
    expect(location.search).toBe('?account=work&section=limits');
    fireEvent.change(screen.getByLabelText('Daily spending limit (USD)'), { target: { value: '42' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save spending limit' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(posts()[0]).toEqual({ do: 'save', name: 'work', ceiling: '42' });
    fireEvent.click(screen.getByRole('link', { name: '01 · Connection' }));
    expect((screen.getByLabelText('API endpoint') as HTMLInputElement).value).toBe('https://draft.example/v1');
  });

  it('sends a typed key once and empties the field', async () => {
    serve(pages(), '/cloud-apis?account=personal&section=access');
    show(CloudApis);
    expect(await screen.findByText(/No API key installed/)).toBeTruthy();
    const field = screen.getByLabelText('API key') as HTMLInputElement;
    expect(field.type).toBe('password');
    fireEvent.change(field, { target: { value: 'browser-secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Install API key' }));
    await screen.findByText('Saved.');
    expect(posts()[0]).toEqual({ do: 'key', name: 'personal', api_key: 'browser-secret' });
    expect((screen.getByLabelText('API key') as HTMLInputElement).value).toBe('');
  });

  it('saves the models table and offers discovered models', async () => {
    serve(pages({ '/api/v1/cloud-apis/work/models': { models: ['vendor/fast', 'vendor/big'], why: '' } }), '/cloud-apis?account=work&section=models');
    show(CloudApis);
    fireEvent.change((await screen.findAllByLabelText("another model's name here"))[0], { target: { value: 'extra' } });
    fireEvent.change(screen.getByLabelText('its name at the service'), { target: { value: 'vendor/extra' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save models' }));
    await screen.findByText('Saved.');
    expect(posts()[0]).toEqual({ do: 'models', name: 'work', models: [
      { ours: 'fast', theirs: 'vendor/fast', capability: 'vision', in: '1', out: '2' }, { ours: 'extra', theirs: 'vendor/extra', capability: 'text', in: '', out: '' }] });
    fireEvent.click(screen.getByRole('button', { name: 'Discover models' }));
    expect(location.search).toBe('?account=work&section=models&offers=work');
    const fast = await screen.findByLabelText('vendor/fast') as HTMLInputElement;
    expect(fast.checked && fast.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('vendor/big'));
    fireEvent.click(screen.getByRole('button', { name: 'Add selected models' }));
    await vi.waitFor(() => expect(posts()[1]).toEqual({ do: 'offer', name: 'work', offer: ['vendor/big'] }));
  });

  it('opens the add form with no accounts and removes with two clicks', async () => {
    serve(pages({ '/api/v1/cloud-apis': found({ accounts: [], endpoints: 0, models: 0, spent: 0 }) }), '/cloud-apis');
    show(CloudApis);
    expect(await screen.findByLabelText('Unique account name')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    cleanup();
    serve(pages(), '/cloud-apis?section=limits');
    show(CloudApis);
    const remove = await screen.findByRole('button', { name: 'Remove work' });
    fireEvent.click(remove);
    expect(remove.textContent).toBe('Are you sure?');
    fireEvent.click(remove);
    await vi.waitFor(() => expect(posts()).toEqual([{ do: 'remove', name: 'work' }]));
  });
});
