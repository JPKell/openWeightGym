import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pageFor } from '../routes';
import { serve, show } from '../test/serve';
import { SettingsHistory, type History } from './SettingsHistory';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); });

const found = (more: Partial<History> = {}): History => ({
  before: 7, changes: [
    { id: 9, at: '2026-12-24T09:00:00+00:00', user: 'jordan', node: 'front', program: 'weightroom', name: 'site_name', old: 'File value', new: '"Gym"', can_revert: true },
    { id: 8, at: '2026-12-24T08:00:00+00:00', user: 'pat', node: 'atlas', program: 'loadcoach', name: 'keep_text', old: 'Not recorded', new: '7', can_revert: false }],
  ...more,
});

describe('Settings history', () => {
  it('is the page served at /settings/history', () => {
    expect(pageFor('/settings/history')).toBe(SettingsHistory);
  });

  it('lists the changes with a guarded revert and pages back', async () => {
    const asked = serve({ '/api/v1/settings/history': found(), 'POST /api/v1/settings/history': { said: 'Reverted one change.', failed: false, preview: [], ignored: [], document: '' } }, '/settings/history');
    show(SettingsHistory);
    expect(await screen.findByText('site_name')).toBeTruthy();
    expect(screen.getByText('Prior value unavailable')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Older changes' }).getAttribute('href')).toBe('/settings/history?before=7');
    fireEvent.click(screen.getByRole('button', { name: 'Revert change' }));
    fireEvent.click(screen.getByRole('button', { name: 'Restore the prior override for site_name?' }));
    expect(await screen.findByText('Reverted one change.')).toBeTruthy();
    expect(asked).toContain('POST /api/v1/settings/history');
  });

  it('previews an import, then confirms it with a second click', async () => {
    const posts: unknown[] = [];
    serve({ '/api/v1/settings/history': found({ before: 0 }), 'POST /api/v1/settings/history': () => {
      posts.push(1);
      return posts.length === 1
        ? { said: 'Preview validated. Nothing has been written.', failed: false, document: '{"version":1}', ignored: [{ node: 'front', program: 'weightroom', name: 'compute' }],
            preview: [{ node: 'front', program: 'weightroom', name: 'site_name', old: 'File value', new: '"Gym"' }] }
        : { said: 'Imported 1 settings. Unlisted overrides were preserved.', failed: false, document: '', ignored: [], preview: [] };
    } }, '/settings/history');
    show(SettingsHistory);
    fireEvent.change(await screen.findByLabelText('Import JSON'), { target: { value: '{"version":1}' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview import' }));
    expect(await screen.findByRole('table', { name: 'Validated preview' })).toBeTruthy();
    expect(screen.getByText('Control node · weightroom · compute')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm import' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply the settings in this preview?' }));
    expect(await screen.findByText(/Imported 1 settings/)).toBeTruthy();
    await waitFor(() => expect((screen.getByLabelText('Import JSON') as HTMLTextAreaElement).value).toBe(''));
  });

  it('shows a refusal and keeps what was typed', async () => {
    serve({ '/api/v1/settings/history': found(), 'POST /api/v1/settings/history': 422 }, '/settings/history');
    show(SettingsHistory);
    fireEvent.change(await screen.findByLabelText('Import JSON'), { target: { value: 'not json' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview import' }));
    expect(await screen.findByText('Refused.')).toBeTruthy();
    expect((screen.getByLabelText('Import JSON') as HTMLTextAreaElement).value).toBe('not json');
  });
});
