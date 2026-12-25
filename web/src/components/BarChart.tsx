import { cn } from '@jpkell/ui';
import { useState } from 'react';

/**
 * Ranked horizontal bars: one row per name, each bar made of the parts of its total (a series each),
 * as wide as its share of the largest total. Long lists show their first `limit` rows until asked for
 * all. Strict CSP allows it: widths go through the CSSOM (React `style`), colours through classes.
 */
export interface BarRow { name: string; parts: number[] }

const FILLS = ['bg-highlight', 'bg-info', 'bg-success', 'bg-warning', 'bg-danger', 'bg-text-muted'];
export const fillOf = (index: number) => FILLS[index % FILLS.length];

export function BarChart({ rows, series, label, format, limit = 15 }: {
  rows: BarRow[];
  /** The name of each part, in order. */
  series: string[];
  label: string;
  format: (value: number) => string;
  limit?: number;
}) {
  const [all, setAll] = useState(false);
  const totals = rows.map((row) => row.parts.reduce((sum, part) => sum + part, 0));
  const most = Math.max(0, ...totals);
  const shown = all ? rows : rows.slice(0, limit);
  return (
    <figure className="m-0" aria-label={label} data-bars>
      {series.length > 1 && (
        <ul className="mb-2 flex flex-wrap gap-3 text-xs text-text-muted" data-legend>
          {series.map((name, index) => (
            <li key={name} className="flex items-center gap-1"><span aria-hidden="true" className={cn('inline-block size-2.5 rounded-xs', fillOf(index))} />{name}</li>
          ))}
        </ul>
      )}
      {rows.length ? (
        <ol className="m-0 list-none space-y-1 p-0">
          {shown.map((row, index) => (
            <li key={row.name} className="grid grid-cols-[minmax(0,11rem)_minmax(0,1fr)_auto] items-center gap-2 text-sm" data-bar={row.name}
              aria-label={`${row.name}: ${format(totals[index])}`}>
              <span className="truncate" title={row.name}>{row.name}</span>
              <span className="flex h-3 overflow-hidden rounded-xs bg-surface-sunken" aria-hidden="true">
                {row.parts.map((part, at) => part > 0 && (
                  <span key={at} className={fillOf(at)} style={{ width: `${(100 * part) / Math.max(most, 1e-12)}%` }}
                    title={`${series[at]}: ${format(part)}`} />
                ))}
              </span>
              <span className="text-right tabular-nums text-text-muted">{format(totals[index])}</span>
            </li>
          ))}
        </ol>
      ) : <p className="text-sm text-text-muted">Nothing to rank in this range.</p>}
      {rows.length > limit && (
        <button type="button" className="mt-2 text-sm text-highlight underline" onClick={() => setAll(!all)}>
          {all ? `Show the first ${limit}` : `Show all ${rows.length}`}
        </button>
      )}
    </figure>
  );
}
