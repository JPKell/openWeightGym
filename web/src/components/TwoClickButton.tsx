import { Button, type ButtonProps } from '@jpkell/ui';
import { useEffect, useState, type ReactNode } from 'react';

/**
 * The Jinja `confirm_two` action for a page that sends JSON: the first click arms the button and
 * shows `confirm`; the second calls `onConfirm`. Leaving the button, or Escape, disarms it, as does
 * a change of `reset` (the thing it would act on changed, or the page took Escape elsewhere).
 */
export function TwoClickButton({ id, label, confirm, onConfirm, ariaLabel, title, variant = 'secondary', disabled, className, icon, reset }: {
  id?: string;
  label: ReactNode;
  confirm: string;
  onConfirm: () => void;
  ariaLabel?: string;
  title?: string;
  variant?: ButtonProps['variant'];
  disabled?: boolean;
  className?: string;
  icon?: ButtonProps['icon'];
  reset?: unknown;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => setArmed(false), [reset]);
  useEffect(() => {
    if (!armed) return undefined;
    const timer = window.setTimeout(() => setArmed(false), 10_000);
    return () => window.clearTimeout(timer);
  }, [armed]);
  return (
    <Button
      type="button"
      id={id}
      variant={armed ? 'danger' : variant}
      icon={armed ? undefined : icon}
      aria-label={armed ? (ariaLabel ? `${confirm} ${ariaLabel}` : undefined) : ariaLabel}
      title={title}
      disabled={disabled}
      className={className}
      data-armed={armed ? 'true' : undefined}
      onBlur={() => setArmed(false)}
      onKeyDown={(event) => { if (event.key === 'Escape') setArmed(false); }}
      onClick={() => { if (armed) { setArmed(false); onConfirm(); } else setArmed(true); }}
    >
      {armed ? confirm : label}
    </Button>
  );
}
