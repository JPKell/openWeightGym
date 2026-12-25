import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pageFor } from '../routes';
import { serve, show } from '../test/serve';
import { ImageSettings } from './ImageSettings';

// Radix measures its switches; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
afterEach(() => { cleanup(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); });

describe('Image settings', () => {
  it('is the page served at /settings/image', () => {
    expect(pageFor('/settings/image')).toBe(ImageSettings);
  });

  it('saves the preview policy and says so', async () => {
    const asked = serve({ '/api/v1/settings/image': { downloads: true, allowed: false, changed: false },
      'POST /api/v1/settings/image': { said: 'Image settings saved.' } }, '/settings/image');
    show(ImageSettings);
    const toggle = await screen.findByRole('switch', { name: 'Allow personal adult-preview opt-in' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('button', { name: 'Save image settings' }));
    expect(await screen.findByText('Image settings saved.')).toBeTruthy();
    expect(asked).toContain('POST /api/v1/settings/image');
  });

  it('has no policy to set without downloads, and shows a refusal', async () => {
    serve({ '/api/v1/settings/image': { downloads: false, allowed: false, changed: false } }, '/settings/image');
    show(ImageSettings);
    await waitFor(() => expect(screen.getByText(/Manage model setup/)).toBeTruthy());
    await waitFor(() => expect(screen.queryByRole('switch')).toBeNull());
  });

  it('says when the policy cannot be loaded', async () => {
    serve({ '/api/v1/settings/image': 403 }, '/settings/image');
    show(ImageSettings);
    expect(await screen.findByText('Refused.')).toBeTruthy();
  });
});
