import type { CredentialEntry } from '../../components/CredentialForms';
import type { MachineProgram } from '../../components/MachineValues';
import { apiFetch } from '@jpkell/auth-client';

/** How a setting is edited: weightroom/settings_views.py `row_view` chooses it from the catalogue and the value it holds. */
export type Control = 'select' | 'switch' | 'structured' | 'multiline' | 'number' | 'text' | 'services';

/** One editable setting as `GET /api/v1/settings` reports it. `value` is what its control starts from. */
export interface SettingRow {
  name: string;
  program: string;
  id: string;
  label: string;
  show_key: boolean;
  when: 'now' | 'restart' | 'file';
  control: Control;
  value: string;
  help: string;
  unit: string;
  placeholder: string;
  disabled: boolean;
  changed: { by: string; at: string | null } | null;
  refused: string;
  pending_since: string | null;
  choices?: { value: string; label: string }[];
  services?: { name: string; label: string; checked: boolean }[];
  min?: number;
  max?: number | null;
  step?: string;
}

/** One service's rows in a section: the section saves each service in turn, as the settings forms do. */
export interface SettingsProgram { program: string; restart_control: boolean; pending_since: string | null; settings: SettingRow[] }
export interface SettingsSection { key: string; title: string; open: boolean; needs_restart: boolean; programs: SettingsProgram[] }

/** Model file locations: the nodes to choose from and the chosen one's model storage paths. */
export interface ModelFiles {
  nodes: { name: string; label: string; state: string }[];
  node: string;
  locations: { models_folder: string; models_storage_folder: string };
  error: string;
  pending: boolean;
  offline: boolean;
  delivery_error: string;
}

export interface Link { label: string; href: string }

/** A value a compute node holds for a setting of this group (Per-node settings). */
export interface NodeSetting { node: string; program: string; name: string; label: string; value: string; changed: boolean; restart: boolean }

/** One notification delivery of an episode (`settings_views.deliveries_view`). */
export interface Delivery { episode: string; channel: string; phase: string; state: string; attempts: number; at: string | null; personal: boolean; href: string; result: string }

/** The settings groups the React page draws, by address (`settings_views.GROUPS`). */
export const GROUPS: Record<string, string> = {
  '/settings': 'general', '/settings/requests': 'requests', '/settings/retention': 'retention', '/settings/alerts': 'alerts',
  '/settings/security': 'security', '/settings/limits': 'limits', '/settings/video': 'video', '/settings/downloads': 'downloads',
};

/** `GET /api/v1/settings?page=…` (weightroom/app.py `general_settings_api`). */
export interface GeneralSettings {
  page: string;
  title: string;
  groups: Link[];
  references: Link[];
  sections: SettingsSection[];
  may_restart: boolean;
  model_files: ModelFiles | null;
  nodes: { settings: NodeSetting[]; unavailable: string[] };
  prune_days?: number;
  notifications?: { credentials: CredentialEntry[]; deliveries: Delivery[] };
  proxy_warning?: boolean;
  machine_values?: MachineProgram[];
  downloads?: DownloadNode;
}

/** Downloads and credentials: the nodes to choose from, the chosen one and its write-only provider credentials. */
export interface DownloadNode {
  nodes: { name: string; label: string }[];
  machine: string;
  problem: string;
  available: boolean;
  credentials: CredentialEntry[];
}

/** One group's settings; `choice` is General's model-files node (`file_machine`) or Downloads' node (`machine`). */
export const settingsQuery = (choice: string, page = 'general') => ({
  queryKey: ['settings', page, choice] as const,
  queryFn: () => {
    const asked = new URLSearchParams(page === 'general' ? (choice ? { file_machine: choice } : {})
      : page === 'downloads' && choice ? { page, machine: choice } : { page });
    return apiFetch<GeneralSettings>(`/api/v1/settings${asked.size ? `?${asked}` : ''}`);
  },
});

/** A draft: what has been typed or switched and not yet saved, by `program:name`; services by `program:name` too. */
export type Value = string | boolean | string[];
export type Drafts = Record<string, Value>;
export const draftKey = (row: Pick<SettingRow, 'program' | 'name'>) => `${row.program}:${row.name}`;

/** What a row's control holds now: its draft, else what the service reported. */
export function current(row: SettingRow, drafts: Drafts): Value {
  const key = draftKey(row);
  if (key in drafts) return drafts[key];
  if (row.control === 'switch') return row.value === 'true';
  if (row.control === 'services') return (row.services ?? []).filter((service) => service.checked).map((service) => service.name);
  return row.value;
}

/** Whether a row has an unsent change. */
export function dirty(row: SettingRow, drafts: Drafts): boolean {
  const key = draftKey(row);
  if (!(key in drafts)) return false;
  const saved = current(row, {});
  const typed = drafts[key];
  return Array.isArray(saved) && Array.isArray(typed) ? saved.join('\n') !== typed.join('\n') : saved !== typed;
}

/** `POST /api/v1/settings/{program}`: the body for one service's unsent rows, or one change taken away. */
export function saveBody(rows: SettingRow[], drafts: Drafts): { values: Record<string, string | boolean>; services?: string[] } {
  const values: Record<string, string | boolean> = {};
  let services: string[] | undefined;
  for (const row of rows) {
    if (!dirty(row, drafts)) continue;
    const typed = drafts[draftKey(row)];
    if (row.control === 'services') services = typed as string[];
    else values[row.name] = typed as string | boolean;
  }
  return services ? { values, services } : { values };
}

export const saveProgram = (program: string, json: object) =>
  apiFetch<{ said: string; changed: string[] }>(`/api/v1/settings/${encodeURIComponent(program)}`, { method: 'POST', json });

export const saveModelFiles = (json: { node: string; models_folder: string; models_storage_folder?: string }) =>
  apiFetch<{ said: string }>('/api/v1/settings/model-files', { method: 'POST', json });

/** The words a row is found by: its label, key, service, help and value, as the Jinja workspace searched them. */
export const searchText = (row: SettingRow, drafts: Drafts) =>
  [row.label, row.name, row.program, row.help, String(current(row, drafts))].join(' ').toLocaleLowerCase();

/** Whether a row stays shown under the search words and Changed only (saved changes, waiting, refused or unsent). */
export function shown(row: SettingRow, drafts: Drafts, words: string[], changedOnly: boolean): boolean {
  const text = searchText(row, drafts);
  if (!words.every((word) => text.includes(word))) return false;
  return !changedOnly || !!row.changed || !!row.pending_since || !!row.refused || dirty(row, drafts);
}

export const wordsOf = (query: string) => query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
