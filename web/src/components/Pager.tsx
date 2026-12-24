import { cn } from '@jpkell/ui';
import { ViewLink } from './links';

/**
 * The Jinja `pager`: "N results · Page x of y" with Previous and Next, for a listing whose page lives
 * in the address. `link(page)` gives the address and the in-place change for a page number.
 */
export function Pager({ total, page, pages, link, className }: {
  total: number; page: number; pages: number;
  link: (page: number) => { href: string; go: () => void };
  className?: string;
}) {
  const step = 'rounded-md border border-border px-3 py-1 text-sm font-semibold no-underline hover:bg-surface-sunken';
  return (
    <nav aria-label="Results pages" className={cn('flex flex-wrap items-center gap-2', className)}>
      {page > 1 && <ViewLink {...link(Math.min(page - 1, pages))} className={step} rel="prev">Previous</ViewLink>}
      <span className="text-sm text-text-muted">{total} results · Page {page} of {pages}</span>
      {page < pages && <ViewLink {...link(page + 1)} className={step} rel="next">Next</ViewLink>}
    </nav>
  );
}
