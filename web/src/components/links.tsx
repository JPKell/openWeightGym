import { cn } from '@jpkell/ui';
import type { AnchorHTMLAttributes, MouseEvent, ReactNode } from 'react';

/** A link drawn as a `@jpkell/ui` Button (secondary or primary): for a download, another page, or a view with its own address. */
export function ButtonLink({ primary, className, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { primary?: boolean }) {
  return (
    <a
      className={cn('inline-flex h-control items-center justify-center gap-2 rounded-md border px-4 text-sm font-semibold no-underline transition-ui',
        primary ? 'border-transparent bg-highlight text-highlight-fg shadow-sm hover:bg-highlight-hover'
          : 'border-border-strong bg-surface-raised text-text shadow-sm hover:bg-surface-sunken', className)}
      {...rest}
    />
  );
}

/**
 * A link to another view of the same page: a plain click changes the address in place (`go`),
 * while a middle click, Ctrl-click or "Open in new tab" still opens the link's address.
 */
export function ViewLink({ href, go, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; go: () => void }) {
  const clicked = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    go();
  };
  return <a href={href} onClick={clicked} {...rest} />;
}

/** The Jinja `pills`/`pill_link` row: one view of several, the current one marked for assistive technology. */
export function Pills({ label, items }: { label: string; items: { label: ReactNode; href: string; current: boolean; go: () => void }[] }) {
  return (
    <nav aria-label={label} className="flex flex-wrap gap-2">
      {items.map((item) => (
        <ViewLink key={item.href} href={item.href} go={item.go} aria-current={item.current ? 'page' : undefined}
          className={cn('rounded-full border px-3 py-1 text-sm font-semibold no-underline transition-ui',
            item.current ? 'border-transparent bg-highlight-soft text-highlight' : 'border-border text-text-muted hover:bg-surface-sunken hover:text-text')}>
          {item.label}
        </ViewLink>
      ))}
    </nav>
  );
}
