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
      {(ready) => armed
        ? <Button type="submit" name={name} value={value} variant="danger" disabled={!ready}>{confirm}</Button>
        : <Button onClick={() => setArmed(true)} aria-label={ariaLabel}>{label}</Button>}
    </SessionForm>
  );
}
