import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { pageFor } from '../routes';
import { AppLogs, appLogQuery, type AppLog } from './AppLogs';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); });

const line = (index: number, more = {}) => ({
  id: `e${index}`, index, raw: `2027-01-01T10:00:0${index}Z {"msg": "line ${index}"}`, message: `line ${index}`, node: 'jot', source: 'app',
  level: 'info', at: `2027-01-01T10:00:0${index}+00:00`, epoch: 1798797600 + index, ...more,
});
const log = (more: Partial<AppLog> = {}): AppLog => ({
  apps: [{ name: 'email-desk', title: 'Email Desk' }, { name: 'jot', title: 'Jot' }], app: 'jot', services: ['app', 'migrate'], service: '', lines: '200',
  at: '', before: 60, after: 15, truncated: false, problem: '',
  journal: { entries: [line(0, { source: 'migrate' }), line(1, { level: 'error', message: 'it broke' })], count: 2, errors: 1, warnings: 0, duration: '1 s' }, ...more,
});

describe('App logs', () => {
  it('is the page served at /apps/logs and fetches only what the log needs', () => {
    expect(pageFor('/apps/logs')).toBe(AppLogs);
    expect(appLogQuery('?app=jot&find=boom&service=app&level=error&page=2')).toBe('app=jot&service=app');
  });

  it('shows an app\'s lines, filters them by level and says which container printed the selected one', async () => {
    serve({ '/api/v1/apps/logs': log() }, '/apps/logs?app=jot');
    show(AppLogs);
    expect((await screen.findAllByText('it broke')).length).toBeGreaterThan(0);
    fireEvent.change(document.getElementById('level')!, { target: { value: 'error' } });
    await waitFor(() => expect(document.querySelectorAll('[data-entry]')).toHaveLength(1));
    expect(document.getElementById('detail-panel')!.textContent).toContain('AppJotContainerapp');
    expect(document.getElementById('older-left-out')).toBeNull();
  });

  it('asks for another app without the last one\'s container', async () => {
    const asked = serve({ '/api/v1/apps/logs': log({ truncated: true }) }, '/apps/logs?app=jot&service=migrate');
    show(AppLogs);
    fireEvent.change(await screen.findByLabelText('App'), { target: { value: 'email-desk' } });
    await waitFor(() => expect(asked).toContain('/api/v1/apps/logs?app=email-desk'));
    expect(document.getElementById('older-left-out')!.textContent).toContain('newest 200 lines');
  });

  it('says what to do when the log helper is not there', async () => {
    serve({ '/api/v1/apps/logs': log({ apps: [], app: '', services: [], problem: 'The log helper is not installed on the front machine.', journal: { entries: [], count: 0, errors: 0, warnings: 0, duration: '—' } }) }, '/apps/logs');
    show(AppLogs);
    expect(await screen.findByText('The log helper is not installed on the front machine.')).toBeTruthy();
    expect(document.getElementById('printed')).toBeNull();
  });
});
