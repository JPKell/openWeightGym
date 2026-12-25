import { cn } from '@jpkell/ui';
import { useLayoutEffect, useRef, type ReactNode } from 'react';

/**
 * `@jpkell/ui` Card that folds away: the Jinja `card(title, open)` disclosure, a native `<details>`
 * so the browser keeps it keyboard- and screen-reader-friendly. Promote as a Card option with the
 * next ui release (P5).
 */
export function DisclosureCard({ id, title, badge, open, onToggle, children, className }: {
  id?: string;
  title: string;
  badge?: ReactNode;
  open: boolean;
  onToggle: (open: boolean) => void;
  children: ReactNode;
  className?: string;
}) {
  // The caller decides: a native toggle it does not take up (a card held open while filtering) is put back. A click
  // on the summary (Enter and Space click it too) asks the caller at once rather than waiting for the browser's
  // `toggle` event, which comes later: a render in between would otherwise put the card back as it was.
  const element = useRef<HTMLDetailsElement>(null);
  useLayoutEffect(() => { if (element.current && element.current.open !== open) element.current.open = open; });
  return (
    <details ref={element} id={id} open={open} onToggle={(event) => { if (event.currentTarget.open !== open) onToggle(event.currentTarget.open); }}
      className={cn('scroll-mt-36 rounded-md border border-border bg-surface shadow-sm', className)}>
      <summary onClick={(event) => { event.preventDefault(); onToggle(!open); }} className="flex cursor-pointer list-none items-center gap-3 p-card text-lg font-semibold text-text [&::-webkit-details-marker]:hidden">
        <span aria-hidden="true" className={cn('text-sm text-text-muted transition-ui', open && 'rotate-90')}>▶</span>
        <span>{title}</span>
        {badge}
      </summary>
      <div className="px-card pb-card">{children}</div>
    </details>
  );
}
