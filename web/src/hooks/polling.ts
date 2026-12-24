import { useEffect, useState } from 'react';

/**
 * How often a polled query refreshes, for TanStack Query's `refetchInterval`. Polling pauses while
 * the tab is hidden and while `held` is true: a form with unsent changes holds its data still (the
 * rule `data-hold-refresh` keeps for Jinja pages), so a refresh never replaces what someone is
 * typing. Selection and scroll live in React state and survive refreshes on their own.
 */
export function usePolling(every: number, held = false): number | false {
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || !document.hidden);
  useEffect(() => {
    const changed = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', changed);
    return () => document.removeEventListener('visibilitychange', changed);
  }, []);
  return visible && !held ? every : false;
}

/** Ask before leaving a page that holds unsent changes. */
export function useLeaveWarning(unsent: boolean): void {
  useEffect(() => {
    if (!unsent) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsent]);
}
