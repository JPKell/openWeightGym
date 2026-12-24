import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { Status, type StatusNode, type StatusPage } from './Status';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); });

const node = (more: Partial<StatusNode> = {}): StatusNode => ({
  name: 'compute', label: 'compute', hostname: 'k-gpu', live: true, running: 1, waiting: 1,
  cards: [{ card: 'CUDA0', total: 24576, free: 8192, others: 1024 }],
  loaded: [{ model: 'Qwen3 14B', state: 'ready', cards: ['CUDA0'], mib: [15360], rss_mib: 2048, work: 'In use', locked: false, href: '/models/Qwen3%2014B' }],
  ram: { total: 16 * 2 ** 30, used: 4 * 2 ** 30 }, system_memory: { free: 1536, headroom: 512, service_limit: 4096 }, lock: null, draining: false, ...more,
});

const page = (more: Partial<StatusPage> = {}): StatusPage => ({
  live: true, nodes: [node(), node({ name: 'remote', label: 'remote', hostname: null, live: false, running: null, waiting: null, cards: [], loaded: [], ram: null, system_memory: null })],
  processing: [{ id: 41, model: 'Qwen3 14B', machine: 'compute', machine_label: 'compute', user: 'jordan', caller: 'chat', seconds: 42, description: 'being answered', stop: 'logged', stop_handle: null },
    { id: 0, model: 'small', machine: 'compute', machine_label: 'compute', user: 'jordan', caller: '10.0.0.2', seconds: 1, description: 'being answered', stop: 'unlogged', stop_handle: 'volatile-one' },
    { id: 'batch_1', batch: true, href: '/batches', model: 'small', machine: null, machine_label: '', user: 'jordan', caller: 'batch', seconds: 4, description: 'running batch', stop: null, stop_handle: null }],
  queued: [{ id: 42, model: '<img src=x onerror=alert(1)>', machine: 'compute', machine_label: 'compute', user: 'cam', caller: 'api', seconds: 9, description: 'waiting', stop: null, stop_handle: null }],
  running: 3, waiting: 1, partial: true, counts: [2, 4, 5], count_scope: 'all', others: 2, draining: null,
  may: { drain: true, clear: true, unload: true }, ...more,
});

describe('Status', () => {
  it('shows both lanes, totals, capacity and loaded models, escaping what requests carry', async () => {
    serve({ '/api/v1/status': page() }, '/status');
    show(Status);
    const processing = await screen.findByRole('table', { name: 'Processing now' });
    expect(within(processing).getByRole('link', { name: '41' }).getAttribute('href')).toBe('/requests/41');
    expect(within(processing).getByRole('link', { name: 'batch_1' }).getAttribute('href')).toBe('/batches');
    expect(within(processing).getByText('Unlogged', { exact: false })).toBeTruthy();
    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeTruthy();
    expect(document.querySelector('img')).toBeNull();
    expect(document.getElementById('status-now-running')!.textContent).toContain('3+');
    expect(screen.getByText('+ indicates a partial live count; some nodes are unavailable.')).toBeTruthy();
    expect(screen.getByText('8.0 GiB free for a model, of 24.0 GiB VRAM')).toBeTruthy();
    expect(screen.getByText('12.0 GiB available / 16.0 GiB RAM')).toBeTruthy();
    expect(screen.getByText(/Admission 1\.5 GiB free · 512 MiB host reserve · 4\.0 GiB service ceiling/)).toBeTruthy();
    expect(screen.getByTitle('Qwen3 14B: 15.0 GiB')).toBeTruthy();
    expect(screen.getByTitle('Other programs: 1.0 GiB')).toBeTruthy();
    expect(screen.getByText('Capacity and loaded models are unavailable while this compute node is not answering.')).toBeTruthy();
    expect(screen.getByText('Loaded models unavailable.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Qwen3 14B' }).getAttribute('href')).toBe('/models/Qwen3%2014B');
    expect(screen.getByRole('button', { name: 'Lock Qwen3 14B on compute' })).toBeTruthy();
    expect(screen.getByText('2 requests by other people across the nodes; their details are private.')).toBeTruthy();
    const machine = screen.getByLabelText('Compute node for status control') as HTMLSelectElement;
    expect([...machine.options].map((option) => [option.value, option.disabled])).toEqual([['compute', false], ['remote', true]]);
  });

  it('stops a logged request and an unlogged one through the existing handlers', async () => {
    serve({ '/api/v1/status': page() }, '/status');
    show(Status);
    await screen.findByRole('table', { name: 'Processing now' });
    const logged = screen.getByRole('button', { name: 'Stop request 41' }).closest('form')!;
    expect(logged.getAttribute('action')).toBe('/requests/41/stop');
    expect((logged.querySelector('input[name="back"]') as HTMLInputElement).value).toBe('status');
    const unlogged = screen.getByRole('button', { name: 'Stop the unlogged request' }).closest('form')!;
    expect(unlogged.getAttribute('action')).toBe('/requests/unlogged/stop');
    expect((unlogged.querySelector('input[name="handle"]') as HTMLInputElement).value).toBe('volatile-one');
  });

  it('asks twice before a control, then posts it with the chosen node', async () => {
    serve({ '/api/v1/status': page() }, '/status');
    show(Status);
    const clear = await screen.findByRole('button', { name: 'Clear queue' });
    const form = clear.closest('form')!;
    const sent: string[] = [];
    form.requestSubmit = () => { sent.push(new FormData(form).get('do') as string); };
    await waitFor(() => expect((clear as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(clear);
    expect(sent).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm clear' }));
    expect(sent).toEqual(['clear']);
    expect(new FormData(form).get('machine')).toBe('compute');
    expect(form.getAttribute('action')).toBe('/control');
  });

  it('keeps the search in the address and filters lanes and nodes', async () => {
    serve({ '/api/v1/status': page() }, '/status');
    show(Status);
    await screen.findByRole('table', { name: 'Processing now' });
    fireEvent.change(screen.getByLabelText('Find requests and nodes'), { target: { value: 'cam' } });
    expect(location.search).toBe('?q=cam');
    expect(within(screen.getByRole('table', { name: 'Processing now' })).getByText('No matching requests.')).toBeTruthy();
    expect(within(screen.getByRole('table', { name: 'Waiting to start' })).getByText('42')).toBeTruthy();
  });

  it('says what a control did, names a node that takes no requests and offers to open it', async () => {
    serve({ '/api/v1/status': page({ nodes: [node({ draining: true })], partial: false,
      draining: { since: '2026-12-24T10:00:00+00:00', by: 'jordan', why: 'new drives.', busy: 0 } }) }, '/status?said=Turned+away+0+waiting+requests.');
    show(Status);
    expect(await screen.findByText('Turned away 0 waiting requests.')).toBeTruthy();
    expect(await screen.findByText('No new requests are taken by compute.')).toBeTruthy();
    expect(screen.getByText(/asked by jordan: new drives\. 0 still here\./)).toBeTruthy();
    const open = screen.getByRole('button', { name: 'Take requests again' }).closest('form')!;
    expect((open.querySelector('input[name="do"]') as HTMLInputElement).value).toBe('open');
  });

  it('offers no controls to someone who may use none, and says when live status is unavailable', async () => {
    serve({ '/api/v1/status': page({ live: false, nodes: [], processing: [], queued: [], running: null, waiting: null, partial: false,
      counts: [null, null, null], others: 0, may: { drain: false, clear: false, unload: false } }) }, '/status');
    show(Status);
    expect(await screen.findByText('Live node status is unavailable')).toBeTruthy();
    expect(screen.queryByLabelText('Compute node for status control')).toBeNull();
    expect(screen.getAllByText('Current requests unavailable.')).toHaveLength(2);
    expect(document.getElementById('status-now-running')!.textContent).toContain('—');
  });
});

describe('Status capacity', () => {
  it('says unavailable for memory nobody reported, never 0 MiB', async () => {
    serve({ '/api/v1/status': page({ nodes: [node({ cards: [], ram: null, lock: null,
      loaded: [{ model: 'embedder', state: 'ready', cards: [], mib: null, rss_mib: null, work: 'Idle', locked: true, href: null }],
      system_memory: { free: null as unknown as number, headroom: null as unknown as number, service_limit: null } })] }) }, '/status');
    show(Status);
    expect(await screen.findByText('RAM unavailable')).toBeTruthy();
    expect(screen.getByText('RSS unavailable')).toBeTruthy();
    expect(screen.getByText('CPU')).toBeTruthy();
    expect(screen.getByText(/Admission unavailable free · unavailable host reserve/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Unlock embedder on compute' })).toBeTruthy();
    expect(document.body.textContent).not.toContain('0 MiB');
  });
});
