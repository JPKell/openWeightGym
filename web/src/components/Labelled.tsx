import { cn } from '@jpkell/ui';
import type { ReactNode } from 'react';

/**
 * `@jpkell/ui` Field's label and spacing, for a control that keeps its own stable `id` (Field gives
 * the control a generated one). Promote as a Field option with the next ui release (P5).
 */
export function Labelled({ id, label, children, className }: { id: string; label: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <label htmlFor={id} className="text-sm font-semibold text-text">{label}</label>
      {children}
    </div>
  );
}
