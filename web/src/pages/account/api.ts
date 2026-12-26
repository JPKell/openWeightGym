import { apiFetch } from '@jpkell/auth-client';
import type { CredentialEntry } from '../../components/CredentialForms';
import type { Delivery } from '../../components/Deliveries';

/** One API key of the account; its secret is never sent after it is made. */
export interface AccountKey { id: string; label: string; created: string | null; expires: string | null }

/** One browser sign-in (`device` read from its browser), or one single sign-on sign-in with the `apps` it reached. */
export interface SignIn {
  id: string; device: string; current?: boolean; via?: string; peer?: string; second_step?: boolean; apps?: string[];
  created?: string | null; last_seen?: string | null; expires?: string | null;
}

export interface PhoneNumbers {
  numbers: { id: string; number: string }[]; pending: { number: string }[]; available: boolean;
  sender?: { label: string; number: string }; reason?: string;
}

/** `GET /api/v1/account` (`account_api` in weightroom/app.py). */
export interface AccountFound {
  me: {
    name: string; group: string; identity: string; second_step: boolean; session_ends: string | null; sessions: number;
    password_min_length: number; api_key_max_days: number; keys: AccountKey[];
    media_bytes: Record<'image' | 'audio' | 'video' | 'upload', number> | null;
  };
  sessions: SignIn[]; sessions_error: boolean; shared_sessions: SignIn[];
  offline_grants: { id: string; app: string; expires: string | null }[];
  phone_numbers: PhoneNumbers | null;
}

/** The account's stored preferences (loadcoach/preferences.py `DEFAULTS`). */
export type Choices = Record<string, string | boolean>;
export interface Option { value: string; label: string }
export interface NotificationSetting { name: string; label: string; kind: 'bool' | 'text' | string; value: string | boolean; disabled: boolean }

/** `GET /api/v1/account/{page}` (`page_api` in weightroom/account_views.py). */
export interface PreferencesFound {
  choices: Choices;
  zones?: string[]; models?: string[]; destinations?: Option[];
  image_preferences?: { adult_previews: boolean; adult_previews_allowed?: boolean } | null;
  notification_settings?: NotificationSetting[]; credentials?: CredentialEntry[]; deliveries?: Delivery[];
  notices?: { id: string; title: string; href: string; category: string; at: string | null; unread: boolean }[];
  notices_error?: string; retention_days?: number | null;
}

/** `GET /api/v1/account/logs` (`account_logs_api` in weightroom/app.py). */
export interface LogsFound {
  events: { id: number | string; at: string | null; kind: string; what: string; of?: string | number | null; source?: string | number | null; model?: string | null; status?: string | number | null }[];
  total: number; page: number; pages: number; limit: number; sizes: number[];
  usage: { days: number; requests: number; prompt_tokens: number; answer_tokens: number }[];
  keep_days: number | null; hosted: { spent: number; limit: number | null } | null;
}

export const accountQuery = { queryKey: ['account'] as const, queryFn: () => apiFetch<AccountFound>('/api/v1/account') };
export const preferencesQuery = (page: 'appearance' | 'workspace' | 'privacy') => ({
  queryKey: ['account', page] as const, queryFn: () => apiFetch<PreferencesFound>(`/api/v1/account/${page}`),
});

/** One change to the account (`POST /api/v1/account`, `do` and its fields); answers what was said, and a new key. */
export const change = (body: Record<string, unknown>) => apiFetch<{ said: string; key?: string }>('/api/v1/account', { method: 'POST', json: body });

/** Save one section of preferences; a name left out keeps its default, so every field of the section is sent. */
export const savePreferences = (section: string, values: Choices) =>
  apiFetch<{ said: string }>(`/api/v1/account/preferences/${section}`, { method: 'POST', json: { values } });

/** The key lifetimes offered: 30, 90 and 365 days up to the policy maximum, the maximum itself, and Never without one. */
export function lifetimes(maximum: number): { choices: Option[]; chosen: string } {
  const choices: Option[] = maximum ? [] : [{ value: '0', label: 'Never' }];
  for (const days of [30, 90, 365]) if (!maximum || days <= maximum) choices.push({ value: String(days), label: `${days} days` });
  if (maximum && ![30, 90, 365].includes(maximum)) choices.push({ value: String(maximum), label: `${maximum} days (policy maximum)` });
  return { choices, chosen: maximum ? String(maximum) : '0' };
}
