import type { ThemeChoice } from '@jpkell/ui';

/**
 * While pages move one at a time, the Jinja pages and the React pages must show the same theme.
 * The Jinja pages keep each account's choice in `weightroom-theme-v2:<identity>` as
 * `{palette, mode}`, where palette is one of the suite's 16 theme ids (weightroom/static/themes.js);
 * the React pages keep theirs in the suite's `suite-theme:weight-room`. The shell reads the account's
 * choice once it knows who is signed in, and every change is written to both.
 */
let identity = '';
// The site's default while the account has chosen none; applying it is not the account choosing it.
let inherited: Pick<ThemeChoice, 'theme' | 'mode'> | null = null;
const MODES = new Set(['system', 'light', 'dark']);

const accountKey = (who: string) => `weightroom-theme-v2:${encodeURIComponent(who)}`;

/** The account's choice as the Jinja pages saved it, or null. */
export function accountChoice(who: string): Pick<ThemeChoice, 'theme' | 'mode'> | null {
  try {
    const saved = JSON.parse(localStorage.getItem(accountKey(who)) ?? 'null') as { palette?: string; mode?: string } | null;
    if (!saved?.palette) return null;
    return { theme: saved.palette as ThemeChoice['theme'], mode: (MODES.has(saved.mode ?? '') ? saved.mode : 'system') as ThemeChoice['mode'] };
  } catch {
    return null;
  }
}

/** Remember who is signed in, so later changes reach the Jinja pages' key too. */
export function signedIn(who: string): void {
  identity = who;
  // As on the Jinja pages, the page names whose theme it shows.
  document.documentElement.dataset.themeUser = who;
}

/** The site's default theme (Settings → General) as a choice, or null when it names no suite theme. */
export function siteDefault(defaults: { palette: string; mode: string }): Pick<ThemeChoice, 'theme' | 'mode'> | null {
  if (!defaults.palette) return null;
  return { theme: defaults.palette as ThemeChoice['theme'], mode: (MODES.has(defaults.mode) ? defaults.mode : 'system') as ThemeChoice['mode'] };
}

/**
 * Show the site's default for an account that has chosen no theme, without saving it as the account's: the
 * account then follows later changes to the default, as on the Jinja pages.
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

/** ThemeProvider's onChange: copy the choice to the Jinja pages' key for this account. */
export function saveForJinja(choice: ThemeChoice): void {
  if (!identity) return;
  if (inherited && choice.theme === inherited.theme && choice.mode === inherited.mode) return;  // the default shown, not chosen
  inherited = null;
  try {
    localStorage.setItem(accountKey(identity), JSON.stringify({ palette: choice.theme, mode: choice.mode }));
  } catch {
    // Storage blocked: the theme still applies to this page.
  }
}
