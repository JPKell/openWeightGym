import { Button } from '@jpkell/ui';
import { useState } from 'react';
import { SessionForm } from './SessionForm';

/**
 * The Jinja `confirm_two` action: a form posted to an existing handler whose button asks once more
 * before it acts (Cancel a batch, Restart a service). The first click arms it; the second sends it.
 */
export function TwoClickSubmit({ action, fields, label, confirm, ariaLabel, name, value }: {
  action: string;
  fields: Record<string, string>;
  label: string;
  confirm: string;
  ariaLabel?: string;
  name?: string;
  value?: string;
}) {
  const [armed, setArmed] = useState(false);
  return (
    <SessionForm action={action} fields={fields}>
      {/* Two elements, not one that changes: React re-renders during the click, and a button that became a submit
          button before the browser acted on the click would send the form on the first click. */}
      {(ready) => armed
        ? <Button key="confirm" type="submit" name={name} value={value} variant="danger" disabled={!ready}>{confirm}</Button>
        : <Button key="arm" onClick={() => setArmed(true)} aria-label={ariaLabel}>{label}</Button>}
    </SessionForm>
  );
}
