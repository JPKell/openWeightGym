import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { Responses, ledgerQuery, type ResponseLedger, type ResponseRow } from './Responses';
import { StoredResponse, type ResponseRecord } from './StoredResponse';
import { pageFor } from '../routes';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); });

const row = (more: Partial<ResponseRow> = {}): ResponseRow => ({
  id: 'resp_1', created: '2026-12-24T10:00:00+00:00', owner_name: 'pat', application: 'sample-app', application_declared: 1,
  model: 'small', status: 'completed', level: 'normal', input_tokens: 1200, output_tokens: 64, preview: '<script>hi</script>', chained: false, ...more,
});
const ledger = (more: Partial<ResponseLedger> = {}): ResponseLedger => ({
  rows: [row(), row({ id: 'resp_2', application: null, application_declared: 0, status: 'failed', chained: true, preview: 'x'.repeat(200) })],
  total: 2, page: 1, pages: 1, limit: 25, sizes: [10, 25, 50], filters: {}, groups: ['admin', 'plain'],
  user_groups: { jordan: 'admin', pat: 'plain' }, see_all: true, input_tokens: 2400, output_tokens: 128, ...more,
});
const record = (more: Partial<ResponseRecord> = {}): ResponseRecord => ({
  id: 'resp_1', owner_name: 'pat', application: 'sample-app', application_declared: 1, project: 'docs', model: 'small', status: 'completed',
  level: 'sensitive', request_id: '42', trace: 'tr-1', created: '2026-12-24T10:00:00+00:00', completed: '2026-12-24T10:00:03+00:00',
  request: { model: 'small', input: [{ type: 'message', role: 'user', content: '<script>private</script>' }] },
  response: { output: [{ type: 'reasoning', summary: [{ text: 'Thinking it over' }] },
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Answer' }] }, { type: 'function_call', name: 'search' }],
    usage: { input_tokens: 3, output_tokens: 4, output_tokens_details: { reasoning_tokens: 2 } } },
  previous: 'resp_0', following: ['resp_2'], can_delete: true, ...more,
});

describe('Responses', () => {
  it('is the page served at /responses and at a stored response', () => {
    expect(pageFor('/responses')).toBe(Responses);
    expect(pageFor('/responses/resp_abc123')).toBe(StoredResponse);
    expect(pageFor('/responses/a/b')).toBeNull();
  });

  it('passes only the ledger parameters to the API', () => {
    expect(ledgerQuery('?scope=all&q=x&said=Done&page=2')).toBe('scope=all&q=x&page=2');
  });

  it('lists stored responses, escapes previews and shortens long ones', async () => {
    serve({ '/api/v1/responses': ledger() }, '/responses');
    show(Responses);
    const table = await screen.findByRole('table', { name: 'Stored responses matching the current filters' });
    expect(within(table).getByText('<script>hi</script>')).toBeTruthy();
    expect(within(table).getByText(`${'x'.repeat(117)}...`)).toBeTruthy();
    expect(within(table).getByTitle('Self-declared application label').textContent).toBe('sample-app');
    expect(within(table).getByText('Failed')).toBeTruthy();
    expect(within(table).getByText('Yes')).toBeTruthy();
    expect(screen.getByText('2,400')).toBeTruthy();
    expect((within(table).getAllByRole('link')[0] as HTMLAnchorElement).getAttribute('href')).toBe('/responses/resp_1');
  });

  it('offers scope, groups and users only with see-log, and a group narrows the users', async () => {
    serve({ '/api/v1/responses': ledger() }, '/responses');
    show(Responses);
    fireEvent.change(await screen.findByLabelText('Group'), { target: { value: 'admin' } });
    const users = [...(screen.getByLabelText('User') as HTMLSelectElement).options].map((option) => option.value);
    expect(users).toEqual(['', 'jordan']);
    cleanup();
    serve({ '/api/v1/responses': ledger({ see_all: false }) }, '/responses');
    show(Responses);
    await screen.findByLabelText('Model');
    expect(screen.queryByLabelText('Scope')).toBeNull();
  });

  it('applies the filters into the address, with dates as UTC instants', async () => {
    serve({ '/api/v1/responses': ledger() }, '/responses');
    show(Responses);
    fireEvent.change(await screen.findByLabelText('Status'), { target: { value: 'failed' } });
    fireEvent.change(screen.getByLabelText(/^From/), { target: { value: '2026-12-24T09:30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }));
    await waitFor(() => expect(new URLSearchParams(location.search).get('status')).toBe('failed'));
    expect(new URLSearchParams(location.search).get('since')).toMatch(/^2026-12-24T\d\d:30:00/);
  });

  it('shows one stored response with its chain, items and delete', async () => {
    serve({ '/api/v1/responses/resp_1': record() }, '/responses/resp_1');
    show(StoredResponse);
    expect(await screen.findByText('<script>private</script>')).toBeTruthy();
    expect(screen.getByText('Answer')).toBeTruthy();
    expect(screen.getByText('Reasoning')).toBeTruthy();
    expect(screen.getByText('Function call')).toBeTruthy();
    expect(screen.getByRole('link', { name: '#42' }).getAttribute('href')).toBe('/requests/42');
    expect(screen.getByRole('link', { name: 'tr-1' }).getAttribute('href')).toBe('/log?trace=tr-1');
    expect(screen.getByRole('link', { name: '← Previous response' }).getAttribute('href')).toBe('/responses/resp_0');
    expect(screen.getByRole('link', { name: 'Next response →' }).getAttribute('href')).toBe('/responses/resp_2');
    expect(screen.getByRole('link', { name: 'Export JSON' }).getAttribute('href')).toBe('/responses/resp_1?format=json');
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const confirm = await screen.findByRole('button', { name: 'Delete this stored response?' });
    expect(confirm.closest('form')?.getAttribute('action')).toBe('/responses/resp_1');
  });

  it('shows a string input as the user message and hides delete without permission', async () => {
    serve({ '/api/v1/responses/resp_1': record({ request: { input: 'Plain question' }, can_delete: false, previous: null, following: [] }) }, '/responses/resp_1');
    show(StoredResponse);
    expect(await screen.findByText('Plain question')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Response chain' })).toBeNull();
  });

  it('shows a refusal', async () => {
    serve({ '/api/v1/responses/resp_1': 404 }, '/responses/resp_1');
    show(StoredResponse);
    expect(await screen.findByText('Refused.')).toBeTruthy();
  });
});
