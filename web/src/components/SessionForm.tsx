import { getSession } from '@jpkell/auth-client';
import { useEffect, useState, type ReactNode } from 'react';

/**
 * A plain form posted to an existing Jinja handler (Wake, Cancel a batch), carrying this session's
 * safety token as `csrf_token`. The server answers with a redirect to `return_to`, as it does for the Jinja pages.
 * `children` gets whether the token has arrived, to keep the submit button disabled until it has.
 */
export function SessionForm({ action, fields, children }: { action: string; fields: Record<string, string>; children: (ready: boolean) => ReactNode }) {
  const [token, setToken] = useState('');
  useEffect(() => { void getSession().then((session) => setToken(session?.csrf_token ?? '')); }, []);
  return (
    <form method="post" action={action} className="m-0">
      {Object.entries(fields).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
      <input type="hidden" name="csrf_token" value={token} />
      {children(token !== '')}
    </form>
  );
}
