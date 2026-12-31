import { apiFetch } from '@jpkell/auth-client';
import type { TimePreferences } from './time';

/** One page in a navigation list, with the group heading shown above it and the sub-pages shown beneath. */
export interface NavLink { label: string; href: string; heading: string | null; children: { label: string; href: string }[] }
export interface Category { name: string; href: string; links: NavLink[] }
export interface UnavailableNode { name: string; age: number | null; wake: boolean }

/** `GET /api/v1/shell?path=`: what the console's frame shows around a page (weightroom/web_console.py). */
export interface Shell {
  site_name: string;
  banner: { text: string; level: 'info' | 'warning' | 'danger' | 'success'; ends_at: number | null } | null;
  theme_defaults: { palette: string; mode: string };
  person: { name: string; identity: string; may_wake: boolean };
  preferences: TimePreferences & { text_size?: string | null; motion?: string | null };
  categories: Category[];
  section: string | null;
  active: string | null;
  links: NavLink[];
  strip: boolean;
  unavailable_nodes: UnavailableNode[];
  /** Control node model storage folders that cannot be reached; empty for accounts that may not manage models. */
  storage_down: string[];
  migrated: string[];
}

/** One physical host's two bars in the telemetry strip (`/api/v1/strip/stream`). */
export interface Meter { hostname: string; href: string; state: string; disabled_nodes: string[]; gpu: boolean; memory_percent: number | null; load: number | null }

export const shellQuery = (path: string) => ({
  queryKey: ['shell', path] as const,
  queryFn: () => apiFetch<Shell>(`/api/v1/shell?path=${encodeURIComponent(path)}`),
  staleTime: 30_000,
});
