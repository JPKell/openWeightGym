import type { ThemeChoice } from '@jpkell/ui';

/**
 * Each account's theme is kept in this browser under `weightroom-theme-v2:<identity>` as `{palette, mode}`,
 * where palette is one of the suite's 16 theme ids; the suite's own `suite-theme:weight-room` holds what this
 * browser shows. The shell reads the account's choice once it knows who is signed in, and every change is
 * written to both, so another account in the same browser keeps its own.
 */
let identity = '';
// The site's default while the account has chosen none; applying it is not the account choosing it.
let inherited: Pick<ThemeChoice, 'theme' | 'mode'> | null = null;
const MODES = new Set(['system', 'light', 'dark']);

const accountKey = (who: string) => `weightroom-theme-v2:${encodeURIComponent(who)}`;
const oldKeys = (who: string) => [`weightroom-theme-v1:${encodeURIComponent(who)}`, `frontdesk-theme-v1:${encodeURIComponent(who)}`];

/**
 * The console's 17 palettes before phase 11, mapped to the nearest suite theme (docs/migration/phase11-palette-mapping.md).
 * Some old ids (sage, slate, graphite) name a different suite theme, so they are mapped only from the old storage keys.
 */
export const LEGACY: Record<string, string> = {
  sunflower: 'hearth', clay: 'ember', coffee: 'paper', sage: 'moss', forest: 'sage', lagoon: 'tide',
  ocean: 'galaxy', snow: 'harbour', slate: 'harbour', indigo: 'dusk', orchid: 'heather', rose: 'rosewood',
  graphite: 'steel', 'carbon-cyan': 'slate', 'carbon-green': 'moss', 'carbon-amber': 'graphite', 'carbon-violet': 'steel',
};

/**
 * A choice saved before the suite themes moves once to the theme it became, under the current key. An old id
 * with no suite theme keeps its light or dark on `fallback`, the site's default theme, as the old console did.
 */
function moveOldChoice(who: string, fallback: string): void {
  if (localStorage.getItem(accountKey(who)) !== null) return;
  const before = oldKeys(who).map((name) => localStorage.getItem(name)).find((value) => value !== null);
  if (before == null) return;
  const old = JSON.parse(before) as { palette?: string; mode?: string } | null;
  const palette = LEGACY[old?.palette ?? ''] ?? fallback;
  if (palette) localStorage.setItem(accountKey(who), JSON.stringify({ palette, mode: old?.mode ?? 'system' }));
  oldKeys(who).forEach((name) => localStorage.removeItem(name));
}

/** The account's saved choice in this browser, or null. */
export function accountChoice(who: string, fallback = ''): Pick<ThemeChoice, 'theme' | 'mode'> | null {
  try {
    moveOldChoice(who, fallback);
    const saved = JSON.parse(localStorage.getItem(accountKey(who)) ?? 'null') as { palette?: string; mode?: string } | null;
    if (!saved?.palette) return null;
    return { theme: saved.palette as ThemeChoice['theme'], mode: (MODES.has(saved.mode ?? '') ? saved.mode : 'system') as ThemeChoice['mode'] };
  } catch {
    return null;
  }
}

/** Remember who is signed in, so later changes reach the account's key too. */
export function signedIn(who: string): void {
  identity = who;
  // The page names whose theme it shows (data-theme-user), for the browser tests and other tabs.
  document.documentElement.dataset.themeUser = who;
}

/** The site's default theme (Settings → General) as a choice, or null when it names no suite theme. */
export function siteDefault(defaults: { palette: string; mode: string }): Pick<ThemeChoice, 'theme' | 'mode'> | null {
  if (!defaults.palette) return null;
  return { theme: defaults.palette as ThemeChoice['theme'], mode: (MODES.has(defaults.mode) ? defaults.mode : 'system') as ThemeChoice['mode'] };
}

/**
 * Show the site's default for an account that has chosen no theme, without saving it as the account's: the
 * account then follows later changes to the default.
 */
export function inherit(set: (choice: Partial<ThemeChoice>) => void, choice: Pick<ThemeChoice, 'theme' | 'mode'>): void {
  inherited = choice;
  set(choice);
}

/** My account → Appearance's Use default: forget the account's choice here and follow the site's default again. */
export function followSiteDefault(set: (choice: Partial<ThemeChoice>) => void, choice: Pick<ThemeChoice, 'theme' | 'mode'>): void {
  try { if (identity) localStorage.removeItem(accountKey(identity)); } catch { /* storage blocked */ }
  inherit(set, choice);
}

/** ThemeProvider's onChange: copy the choice to this account's key. */
export function saveForAccount(choice: ThemeChoice): void {
  if (!identity) return;
  if (inherited && choice.theme === inherited.theme && choice.mode === inherited.mode) return;  // the default shown, not chosen
  inherited = null;
  try {
    localStorage.setItem(accountKey(identity), JSON.stringify({ palette: choice.theme, mode: choice.mode }));
  } catch {
    // Storage blocked: the theme still applies to this page.
  }
}
