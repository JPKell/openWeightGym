import { cleanup, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { Apps, type AppsPage } from './Apps';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const listed: AppsPage = {
  rows: [
    { entry: { key: 'jot', title: 'Jot', url: 'https://jot.jpk.sh', machine: 'k-srv', lan_ip: '10.77.10.42', address: '127.0.0.1', port: 42019, sensitivity: 'S2', note: '' },
      state: 'ok', state_for: '3 min', detail: '', version: '1.4.2', standards: '0.1.9', up_for: '1 h 1 min', took_ms: 4 },
    { entry: { key: 'tasky', title: '<b>Tasky</b>', url: '', machine: '', lan_ip: '', address: '127.0.0.1', port: 42020, sensitivity: '', note: '' },
      state: 'unreachable', state_for: '—', detail: 'not asked yet', version: '', standards: '', up_for: '—', took_ms: null },
  ],
  counts: { ok: 1, degraded: 0, down: 0, unreachable: 1 }, total: 2, problems: ['[apps.broken]: give a port, or a health_url'],
};

describe('Apps', () => {
  it('lists each app read-only, with its state, place, version and the catalogue problems', async () => {
    serve({ '/api/v1/apps': listed }, '/apps');
    show(Apps);
    const jot = await screen.findByText('Jot');
    const row = jot.closest('tr')!;
    expect(jot.getAttribute('href')).toBe('https://jot.jpk.sh');
    expect(within(row).getByText('Healthy')).toBeTruthy();
    expect(row.textContent).toContain('10.77.10.42 · 127.0.0.1:42019');
    expect(row.textContent).toContain('standards 0.1.9');
    expect(row.textContent).toContain('4 ms');
    const tasky = screen.getByText('<b>Tasky</b>').closest('tr')!;  // a title is text, never markup
    expect(within(tasky).getByText('Not answering')).toBeTruthy();
    expect(tasky.textContent).toContain('not asked yet');
    expect(screen.getByText('[apps.broken]: give a port, or a health_url')).toBeTruthy();
    expect(document.querySelector('#apps-status form, #apps-status button')).toBeNull();
  });

  it('says how to fill an empty catalogue, and shows a refusal', async () => {
    serve({ '/api/v1/apps': { rows: [], counts: { ok: 0, degraded: 0, down: 0, unreachable: 0 }, total: 0, problems: [] } }, '/apps');
    show(Apps);
    expect(await screen.findByText(/Add an \[apps.NAME\] table/)).toBeTruthy();
    cleanup();
    serve({ '/api/v1/apps': 403 }, '/apps');
    show(Apps);
    expect(await screen.findByText('The apps could not be checked')).toBeTruthy();
  });
});
