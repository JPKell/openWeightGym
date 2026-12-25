import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pageFor } from '../routes';
import { serve, show } from '../test/serve';
import { ComputeNodes } from './ComputeNodes';
import type { ComputeNodesFound } from './compute-nodes/api';

// Radix measures its switches; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
afterEach(() => { cleanup(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); });

const node = (name: string, more = {}) => ({ name, hostname: `${name}.lan`, state: 'ready', lifecycle: 'active', configured: true, gpus: 1, lifecycle_changed: null, ...more });
const found = (machine: string): ComputeNodesFound => ({
  nodes: [node('atlas'), node('rig', { state: 'offline' })], machine, may_pair: true, may_restart: false,
  node: { editable: true, pending: false, pending_error: '', engine_error: '', engines: [], llama: [], sections: [], machine_key: null,
    gpu: { error: '', engines: [], engine_gpus: {}, missing_disabled: [], cards: [{ id: 'GPU0', key: 'GPU0', description: 'Card', vendor: '', pci: '', models: [], disabled: false, compatible_engines: [] }] },
    resources: [] },
});

describe('Compute nodes', () => {
  it('is the page served at /compute-nodes', () => {
    expect(pageFor('/compute-nodes')).toBe(ComputeNodes);
  });

  it('keeps a node’s drafts while another is chosen, and saves its GPUs', async () => {
    const asked = serve({ '/api/v1/compute-nodes': (path: string) => found(path.includes('machine=rig') ? 'rig' : 'atlas'),
      'POST /api/v1/compute-nodes/gpus': { said: 'Saved. GPU assignments apply to all models and benchmarks on this node.' } }, '/compute-nodes');
    show(ComputeNodes);
    const off = await screen.findByLabelText('Disable GPU0');
    fireEvent.click(off);
    expect(screen.getByText('Unsent changes')).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: 'rig · not reachable' }));
    await waitFor(() => expect(location.search).toBe('?machine=rig'));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'rig' })).toBeTruthy());
    expect((screen.getByLabelText('Disable GPU0') as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByRole('link', { name: 'atlas · available' }));
    await waitFor(() => expect((screen.getByLabelText('Disable GPU0') as HTMLInputElement).checked).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: 'Save GPUs' }));
    expect(await screen.findByText(/GPU assignments apply/)).toBeTruthy();
    expect(asked).toContain('POST /api/v1/compute-nodes/gpus');
  });

  it('filters the navigator by status', async () => {
    serve({ '/api/v1/compute-nodes': found('atlas') }, '/compute-nodes');
    show(ComputeNodes);
    await screen.findByRole('link', { name: 'rig · not reachable' });
    fireEvent.change(screen.getByLabelText('Filter nodes by status'), { target: { value: 'available' } });
    expect(screen.queryByRole('link', { name: 'rig · not reachable' })).toBeNull();
  });
});
