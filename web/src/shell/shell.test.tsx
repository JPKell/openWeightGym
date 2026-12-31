import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { keepInAddress, useAddressState } from '../hooks/address';
import { NodeNotices, SectionRail, StorageNotice } from './ConsoleShell';
import { accountChoice, followSiteDefault, inherit, saveForAccount, signedIn, siteDefault } from './theme';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('SectionRail', () => {
  it('puts each group heading before its first page and marks the open page', () => {
    render(<SectionRail title="Logs" active="/log" links={[
      { label: 'Usage', href: '/usage', heading: 'Overview', children: [] },
      { label: 'Reliability', href: '/reliability', heading: null, children: [] },
      { label: 'Event log', href: '/log', heading: 'Diagnostics', children: [] },
    ]} />);
    const text = document.body.textContent ?? '';
    expect(text.indexOf('Overview')).toBeLessThan(text.indexOf('Usage'));
    expect(text.indexOf('Diagnostics')).toBeLessThan(text.indexOf('Event log'));
    expect(screen.getByRole('link', { name: 'Event log' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'Usage' }).getAttribute('aria-current')).toBeNull();
  });

  it("shows the open section's sub-pages beneath it", () => {
    render(<SectionRail title="Docs" active="/docs/api/v1" links={[
      { label: 'API', href: '/docs/api', heading: 'Reference', children: [{ label: 'The /v1 API', href: '/docs/api/v1' }] },
    ]} />);
    expect(screen.getByRole('link', { name: 'The /v1 API' }).getAttribute('aria-current')).toBe('page');
  });
});

describe('NodeNotices', () => {
  it('says what the console notices say, and offers Wake only where the person may wake', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ user: { sub: 'j', name: 'jordan', email: null, groups: [], is_admin: true }, csrf_token: 'token-1', expires_at: '' }))));
    render(<NodeNotices path="/log" nodes={[{ name: 'jpk-main', age: 300, wake: true }, { name: 'rig', age: null, wake: false }]} />);
    expect(screen.getByText('jpk-main is not answering; last seen 5 min ago.')).toBeTruthy();
    expect(screen.getByText('rig is not answering; no contact recorded.')).toBeTruthy();
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Wake jpk-main']);
    const form = screen.getByRole('button').closest('form')!;
    expect(form.getAttribute('action')).toBe('/telemetry/nodes/jpk-main/wake');
    expect((form.querySelector('[name=return_to]') as HTMLInputElement).value).toBe('/log');
    await waitFor(() => expect((form.querySelector('[name=csrf_token]') as HTMLInputElement).value).toBe('token-1'));
    expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('StorageNotice', () => {
  it('names the folder that cannot be reached and says it recovers by itself', () => {
    render(<StorageNotice folders={['/mnt/models']} />);
    expect(screen.getByText('Model storage at /mnt/models cannot be reached.')).toBeTruthy();
    expect(screen.getByText(/return by themselves/)).toBeTruthy();
  });
});

describe('useAddressState', () => {
  it('keeps a value in the address, leaves the default out and replaces the history entry', () => {
    history.replaceState(null, '', '/log?node=k-srv');
    const before = history.length;
    const { result } = renderHook(() => useAddressState('view', 'table'));
    expect(result.current[0]).toBe('table');
    act(() => result.current[1]('timeline'));
    expect(result.current[0]).toBe('timeline');
    expect(location.search).toBe('?node=k-srv&view=timeline');
    act(() => result.current[1]('table'));
    expect(location.search).toBe('?node=k-srv');
    act(() => keepInAddress({ node: null }));
    expect(location.search).toBe('');
    expect(history.length).toBe(before);
  });
});

describe('theme bridge', () => {
  it('moves a choice saved before the suite themes once, by the table', () => {
    localStorage.clear();
    localStorage.setItem('frontdesk-theme-v1:pat', JSON.stringify({ palette: 'carbon-cyan', mode: 'dark' }));
    expect(accountChoice('pat')).toEqual({ theme: 'slate', mode: 'dark' });
    expect(localStorage.getItem('frontdesk-theme-v1:pat')).toBeNull();
    localStorage.setItem('weightroom-theme-v1:pat', JSON.stringify({ palette: 'sunflower', mode: 'light' }));
    expect(accountChoice('pat')).toEqual({ theme: 'slate', mode: 'dark' });  // the current key wins; the old one waits
    localStorage.clear();
    localStorage.setItem('weightroom-theme-v1:pat', JSON.stringify({ palette: 'linen', mode: 'dark' }));
    expect(accountChoice('pat', 'harbour')).toEqual({ theme: 'harbour', mode: 'dark' });  // no suite theme: the site's, in dark
    localStorage.clear();
  });

  it('reads the account choice saved in this browser and writes changes back to it', () => {
    localStorage.setItem('weightroom-theme-v2:jordan', JSON.stringify({ palette: 'tide', mode: 'dark' }));
    expect(accountChoice('jordan')).toEqual({ theme: 'tide', mode: 'dark' });
    expect(accountChoice('nobody')).toBeNull();
    signedIn('jordan');
    saveForAccount({ theme: 'moss', mode: 'system', density: 'compact' });
    expect(JSON.parse(localStorage.getItem('weightroom-theme-v2:jordan')!)).toEqual({ palette: 'moss', mode: 'system' });
  });

  it('shows the site default without saving it as the account choice, until one is chosen', () => {
    localStorage.clear();
    signedIn('pat');
    const site = siteDefault({ palette: 'sage', mode: 'dark' })!;
    expect(site).toEqual({ theme: 'sage', mode: 'dark' });
    expect(siteDefault({ palette: '', mode: 'dark' })).toBeNull();
    const set = (choice: object) => saveForAccount({ theme: 'hearth', mode: 'system', density: 'comfortable', ...choice } as Parameters<typeof saveForAccount>[0]);
    inherit(set, site);
    expect(localStorage.getItem('weightroom-theme-v2:pat')).toBeNull();
    set({ theme: 'galaxy', mode: 'light' });
    expect(accountChoice('pat')).toEqual({ theme: 'galaxy', mode: 'light' });
    followSiteDefault(set, site);
    expect(localStorage.getItem('weightroom-theme-v2:pat')).toBeNull();
  });
});
