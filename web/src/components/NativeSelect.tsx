import { cn } from '@jpkell/ui';
import type { SelectHTMLAttributes } from 'react';

/** A choice in a `NativeSelect` (greyed out with `disabled`; `data` becomes its `data-*` attributes), or a labelled group of them. */
export type Choice = { value: string; label: string; disabled?: boolean; data?: Record<string, string> } | { group: string; choices: { value: string; label: string }[] };

/**
 * The browser's own select, styled like `@jpkell/ui` Input: for long lists, grouped options and
 * an empty "All …" choice, which the ui Select (Radix) cannot hold. Promote it to `@jpkell/ui` with the next release (P5).
 */
export function NativeSelect({ choices, className, ...rest }: SelectHTMLAttributes<HTMLSelectElement> & { choices: Choice[] }) {
  return (
    <select
      className={cn('h-control w-full rounded-sm border border-border-strong bg-surface-raised px-2 text-text transition-ui',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:opacity-50', className)}
      {...rest}
    >
      {choices.map((choice) => ('group' in choice ? (
        <optgroup key={choice.group} label={choice.group}>
          {choice.choices.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
        </optgroup>
      ) : (
        <option key={choice.value} value={choice.value} disabled={choice.disabled}
          {...Object.fromEntries(Object.entries(choice.data ?? {}).map(([name, value]) => [`data-${name}`, value]))}>{choice.label}</option>
      )))}
    </select>
  );
}
