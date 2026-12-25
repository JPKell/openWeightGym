import { useCallback, useSyncExternalStore } from 'react';

/**
 * A view worth bookmarking keeps itself in the address (the rule weightroom/static/sort.js keeps for
 * Jinja pages): filters, sorting, the open item, the page of rows. Each value is one query
 * parameter; the default is left out of the address, and changes replace the current history
 * entry, so Back leaves the page instead of stepping through every filter change.
 */
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  window.addEventListener('popstate', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('popstate', listener);
  };
};

/** Write several parameters at once; an empty string or the default removes one. */
export function keepInAddress(values: Record<string, string | null>, defaults: Record<string, string> = {}): void {
  const url = new URL(location.href);
  for (const [name, value] of Object.entries(values)) {
    if (value === null || value === '' || value === defaults[name]) url.searchParams.delete(name);
    else url.searchParams.set(name, value);
  }
  if (url.href !== location.href) {
    history.replaceState(history.state, '', url);
    notify();
  }
}

/** One query parameter as React state: `[value, setValue]`, with `fallback` when it is absent. */
export function useAddressState(name: string, fallback = ''): [string, (value: string) => void] {
  const value = useSyncExternalStore(subscribe, () => new URLSearchParams(location.search).get(name) ?? fallback, () => fallback);
  const set = useCallback((next: string) => keepInAddress({ [name]: next }, { [name]: fallback }), [name, fallback]);
  return [value, set];
}

/** The whole query string (`?…`), as React state that follows `keepInAddress`, `setAddress` and Back. */
export function useAddress(): string {
  return useSyncExternalStore(subscribe, () => location.search, () => '');
}

/** Replace every parameter at once (a filter form applied, a reset), dropping empty values. */
export function setAddress(values: Record<string, string>): void {
  const url = new URL(location.href);
  url.search = new URLSearchParams(Object.entries(values).filter(([, value]) => value !== '')).toString();
  if (url.href !== location.href) {
    history.replaceState(history.state, '', url);
    notify();
  }
}

/** Replace the whole query with `params`, which may repeat a name (Compare's models, runs and benchmarks). */
export function setAddressParams(params: URLSearchParams): void {
  const url = new URL(location.href);
  url.search = params.toString();
  if (url.href !== location.href) {
    history.replaceState(history.state, '', url);
    notify();
  }
}
