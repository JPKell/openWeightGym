import { apiFetch } from '@jpkell/auth-client';
import type { SettingRow } from '../settings/api';

/** One ability as a tick box (weightroom/app.py `tick_list`). */
export interface Tick { name: string; words: string; ticked: boolean; group: boolean; greyed: boolean; own_key: boolean }

/** A single sign-on app as a tick box (`/owg/sso/access/…`); `group` is set on an account's page. */
export interface AppAccess { client_id: string; title: string; allowed: boolean; enabled: boolean; group?: boolean }

/** An account's last 30 days and its 24-hour spending; a group's also names its busiest members. */
export interface Activity {
  error?: string;
  days?: number[];
  spend?: { recorded: number; allowance: number; share: number; near: boolean; manage: boolean } | null;
  busiest?: { name: string; requests: number }[];
}

export interface Key { id: string; label: string; created: string | null }

/** An account as LoadCoach lists it, with what weightroom/app.py `account_facts` adds. */
export interface Account {
  name: string;
  group: string;
  kind: 'person' | 'program';
  state: 'active' | 'invited' | 'disabled';
  attention: string[];
  custom: boolean;
  initials: string;
  keys: Key[];
  sessions: number;
  enabled: boolean;
}

export interface Own {
  models?: string[]; max_requests?: number; max_sensitivity?: string; priority?: string;
  add?: string[]; remove?: string[]; add_tools?: string[]; remove_tools?: string[];
}

export interface PhoneNumber { id: string; number: string; owner?: string }

/** The chosen account in full. */
export interface User extends Account {
  password: string | boolean;
  second_step: boolean;
  passkeys?: number;
  email?: string | null;
  sign_in_id?: string;
  why_not: string | null;
  own: Own;
  usage: { days: number; requests: number; prompt_tokens: number; answer_tokens: number }[];
  keep_days: number | null;
  media_bytes?: Record<'image' | 'audio' | 'video' | 'upload', number>;
  phone_numbers?: PhoneNumber[];
}

export interface SsoApp {
  client_id: string; title: string; kind: 'confidential' | 'public'; redirects: string[]; logout_redirects: string[];
  home: string; icon: string; description: string; groups: string[]; trusted: boolean; models: boolean; offline: boolean;
  sign_in_page: boolean; enabled: boolean;
}

export interface Sso {
  on?: boolean;
  issuer?: string;
  app?: SsoApp | null;
  access?: AppAccess[] | null;
  sessions?: { id: string; created: string | null; via: string; second_step: boolean; apps: string[]; peer: string }[];
  offline_grants?: { id: string; app: string; expires: string | null }[];
}

/** `GET /api/v1/users?name=&days=` (weightroom/app.py `users_api`). */
export interface UsersFound {
  accounts: Account[];
  group_names: string[];
  user: User;
  group: { name?: string; can: string[]; priority?: string; max_requests?: number; max_sensitivity?: string; tools?: string | string[] };
  levels: string[];
  ticks: Tick[];
  models: string[];
  sso: Sso;
  activity: Activity | null;
  me: string;
  may: { groups: boolean; log: boolean };
}

export const usersQuery = (name: string, days: string) => ({
  queryKey: ['users', name, days] as const,
  queryFn: () => apiFetch<UsersFound>(`/api/v1/users?${new URLSearchParams({ ...(name ? { name } : {}), ...(days ? { days } : {}) })}`),
});

export interface Secret { what: string; secret: string }
export type Changed = { said: string; name: string | null; once?: Secret[] };

export const addUser = (json: object) => apiFetch<Changed>('/api/v1/users', { method: 'POST', json });
export const changeUser = (name: string, json: object) => apiFetch<Changed>(`/api/v1/users/${encodeURIComponent(name)}`, { method: 'POST', json });

/** A group as LoadCoach lists it, with what weightroom/app.py `group_facts` adds. */
export interface GroupChoice {
  name: string;
  can: string[];
  members: string[];
  models: string | string[];
  tools?: string | string[];
  priority?: string;
  max_sensitivity?: string;
  max_requests?: number;
  max_hosted_spend?: number;
  max_lock?: number;
  max_hold?: number;
  session_hours?: number;
  offline_days?: number;
  second_step?: boolean;
  limits?: Record<string, number>;
  why_not: string | null;
  state: 'editable' | 'read-only';
  superuser: boolean;
  filters: string[];
}

export interface Member { name: string; kind?: string; state?: string; custom?: boolean; initials?: string }

/** The chosen group in full. */
export interface Group extends GroupChoice {
  ticks: Tick[];
  models_offered: string[];
  apps: AppAccess[] | null;
  limits_rows: SettingRow[];
  revision: string;
  activity: Activity | null;
}

/** `GET /api/v1/groups?name=` (weightroom/app.py `groups_api`); `group.members` there are `Member`s. */
export interface GroupsFound {
  groups: GroupChoice[];
  group: (Omit<Group, 'members'> & { members: Member[] }) | null;
  levels: string[];
  may: { users: boolean; add: boolean; log: boolean };
}

export const groupsQuery = (name: string) => ({
  queryKey: ['groups', name] as const,
  queryFn: () => apiFetch<GroupsFound>(`/api/v1/groups${name ? `?${new URLSearchParams({ name })}` : ''}`),
});

export const addGroup = (name: string) => apiFetch<Changed>('/api/v1/groups', { method: 'POST', json: { name } });
export const changeGroup = (name: string, json: object) => apiFetch<Changed>(`/api/v1/groups/${encodeURIComponent(name)}`, { method: 'POST', json });

/** How an account's page groups the abilities. One missing here is shown under Other. */
export const ABILITY_CATEGORIES: [string, string[]][] = [
  ['Models & requests', ['load', 'use-tools', 'hold', 'unload', 'lock', 'break-lock', 'high', 'hosted', 'unlogged', 'benchmark', 'rate-answers', 'front-voice', 'front-phone', 'front-plugins']],
  ['Visibility', ['see-all', 'see-log', 'see-summaries', 'see-capture']],
  ['Operations', ['clear-line', 'drain', 'stop', 'restart-services', 'power', 'front-wake']],
  ['Administration', ['superuser', 'manage-users', 'manage-groups', 'manage-models', 'manage-hosted', 'manage-settings', 'front-manage-plugins']],
  ['A program’s own key', ['follow-settings', 'mirror-users', 'phone-sessions', 'sign-in', 'sign-in-page']],
];

export const STATES: Record<string, string> = { active: 'Active', invited: 'Invited', disabled: 'Disabled', editable: 'Editable', 'read-only': 'Read only' };

/** The words for a count: `1 key`, `2 keys`. */
export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** Lines typed one to a line, as the server reads them. */
export const linesOf = (text: string) => text.split('\n').map((line) => line.trim()).filter(Boolean);

/** The account directory's filter (the Jinja `#user-filter`). */
export function accountShown(account: Account, filter: string, search: string) {
  const words = `${account.name} ${account.group} ${account.kind} ${account.keys.map((key) => key.label).join(' ')}`.toLocaleLowerCase();
  if (search.trim() && !words.includes(search.trim().toLocaleLowerCase())) return false;
  if (filter === 'person' || filter === 'program') return account.kind === filter;
  if (filter === 'attention') return account.attention.length > 0;
  if (filter === 'custom') return account.custom;
  if (filter === 'disabled') return account.state === 'disabled';
  return true;
}

/** The group directory's filter (the Jinja `#group-filter`). */
export function groupShown(group: GroupChoice, filter: string, search: string) {
  const words = [group.name, ...group.members, group.priority ?? '', group.max_sensitivity ?? ''].join(' ').toLocaleLowerCase();
  if (search.trim() && !words.includes(search.trim().toLocaleLowerCase())) return false;
  return filter === 'all' || group.filters.includes(filter);
}

/** How many fields differ between what is typed and what is kept: each tick box is one, as on the Jinja page. */
export function changedFields(typed: object, kept: object): number {
  let count = 0;
  for (const [key, value] of Object.entries(typed)) {
    if (key === 'revision') continue;
    const was = (kept as Record<string, unknown>)[key];
    if (Array.isArray(value) && Array.isArray(was)) count += value.filter((one) => !was.includes(one)).length + was.filter((one) => !value.includes(one)).length;
    else if (value && typeof value === 'object') count += changedFields(value, (was ?? {}) as object);
    else if (value !== was) count += 1;
  }
  return count;
}

/** The save bar's words: this one's unsaved fields, and how many others have unsaved changes. */
export function draftStatus(fields: number, others: number, noun: string) {
  return (fields ? `Unsaved changes: ${count(fields, 'field')}` : 'No unsaved changes') + (others ? ` · ${count(others, `other ${noun}`, `other ${noun}s`)} with unsaved changes` : '');
}
