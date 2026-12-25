import { apiFetch } from '@jpkell/auth-client';
import type { SettingRow, SettingsSection } from '../settings/api';

/** One registered node in the navigator (weightroom/app.py `node_choice_view`). */
export interface NodeChoice {
  name: string;
  hostname: string;
  state: string;
  lifecycle: 'active' | 'disabled' | 'retired' | string;
  configured: boolean;
  gpus: number | null;
  lifecycle_changed: { by: string; at: string | null } | null;
}

export interface GpuCard {
  id: string; key: string; description: string; vendor: string; pci: string; models: string[]; disabled: boolean; compatible_engines: string[];
}

export interface EngineField { name: string; label: string; type: 'boolean' | 'integer' | 'string' | string; minimum?: number; maximum?: number }

export interface Engine {
  id: string; label: string; available: boolean; enabled: boolean; why: string; pending: boolean;
  fields: EngineField[]; configured: Record<string, string | number | boolean | null>;
}

/** The chosen node's controls; only `editable` for a retired or unconfigured node. */
export interface NodeControls {
  editable: boolean;
  pending?: boolean;
  pending_error?: string;
  gpu?: { error: string; cards: GpuCard[]; engines: { id: string; label: string }[]; engine_gpus: Record<string, string[]>; missing_disabled: string[] };
  resources?: SettingRow[];
  llama?: SettingRow[];
  engines?: Engine[];
  engine_error?: string;
  sections?: SettingsSection[];
  machine_key?: { changed: string | null; rotation_days: number; next_rotation: string | null; last_error: string } | null;
}

/** `GET /api/v1/compute-nodes?machine=` (weightroom/app.py `compute_nodes_api`). */
export interface ComputeNodesFound {
  nodes: NodeChoice[];
  machine: string;
  may_pair: boolean;
  may_restart: boolean;
  node: NodeControls | null;
}

export const computeNodesQuery = (machine: string) => ({
  queryKey: ['compute-nodes', machine] as const,
  queryFn: () => apiFetch<ComputeNodesFound>(`/api/v1/compute-nodes${machine ? `?${new URLSearchParams({ machine })}` : ''}`),
});

export type Said = { said: string };
export const post = (path: string, json: object) => apiFetch<Said>(`/api/v1/compute-nodes/${path}`, { method: 'POST', json });
export const pair = () => apiFetch<{ code: string; expires: string | null; command: string }>('/api/v1/compute-nodes/pair', { method: 'POST', json: {} });

const STATES: Record<string, string> = { ready: 'available', unknown: 'status not reported', offline: 'not reachable', unavailable: 'not reachable', sleeping: 'asleep' };
/** Whether a node answers, in words (the Jinja `node_state`). */
export const stateWords = (state: string) => STATES[state] ?? state.replace(/_/g, ' ');
/** What a node's status reads as: its lifecycle when not active, else whether it answers. */
export const statusOf = (node: NodeChoice) => (node.lifecycle !== 'active' ? node.lifecycle : stateWords(node.state));

/** The navigator's status filter, as the Jinja page grouped nodes. */
export function inFilter(node: NodeChoice, filter: string) {
  if (filter === 'available') return node.lifecycle === 'active' && node.state === 'ready';
  if (filter === 'retired') return node.lifecycle === 'retired';
  if (filter === 'attention') return node.lifecycle !== 'retired' && !(node.lifecycle === 'active' && node.state === 'ready');
  return true;
}
