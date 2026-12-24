import { cn } from '@jpkell/ui';
import { Children, type HTMLAttributes, type ReactNode, type TdHTMLAttributes, type ThHTMLAttributes } from 'react';

/**
 * The Jinja `table table-sm` inside a card: a labelled, horizontally scrolling table with a header row
 * and an empty row (`empty`) when it has no rows. For read-only evidence whose rows need their own
 * attributes or links, which ui `DataTable` cannot carry. Rows are `<tr>`s of `Td`/`Th` cells.
 */
export function Table({ label, head, empty, children, id, className, end = [] }: {
  label: string;
  head: ReactNode[];
  empty: ReactNode;
  children?: ReactNode;
  id?: string;
  className?: string;
  /** Header cells to right-align (numbers), by position. */
  end?: number[];
}) {
  const rows = Children.toArray(children).filter(Boolean);
  return (
    <div className="overflow-x-auto">
      <table id={id} aria-label={label} className={cn('w-full border-collapse text-sm', className)}>
        <thead>
          <tr className="border-b border-border text-left">
            {head.map((cell, index) => (
              <th key={index} scope="col" className={cn('px-2 py-2 font-semibold', end.includes(index) && 'text-right')}>{cell}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length ? rows : <tr><td colSpan={head.length} className="px-2 py-4 text-text-muted">{empty}</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

/** A body cell with the table's spacing. */
export function Td({ className, ...rest }: TdHTMLAttributes<HTMLTableCellElement>) {
  return <td className={cn('px-2 py-2 align-middle', className)} {...rest} />;
}

/** A row-heading cell (`scope="row"`) with the table's spacing. */
export function Th({ className, ...rest }: ThHTMLAttributes<HTMLTableCellElement>) {
  return <th scope="row" className={cn('px-2 py-2 text-left align-middle font-semibold', className)} {...rest} />;
}

/** A muted second line under a cell's value (the Jinja `<small class="d-block text-secondary">`). */
export function Sub({ children }: { children: ReactNode }) {
  return <small className="block text-text-muted">{children}</small>;
}

/** A table row with the table's rule between rows. */
export function Tr({ className, ...rest }: HTMLAttributes<HTMLTableRowElement> & Record<`data-${string}`, string>) {
  return <tr className={cn('border-b border-border last:border-0', className)} {...rest} />;
}
