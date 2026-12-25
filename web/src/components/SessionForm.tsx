import { getSession } from '@jpkell/auth-client';
import { useEffect, useState, type ReactNode } from 'react';

/**
 * A plain form posted to an existing Jinja handler (Wake, Cancel a batch), carrying this session's
 * safety token as `csrf_token`. The server answers with a redirect to `return_to`, as it does for the Jinja pages.
 * `children` gets whether the session has been read, to keep the submit button disabled until it has. Without single
 * sign-on the token is empty: the console then checks only where the form came from. `repeated` sends a name more than
 * once (the run targets of a benchmark batch).
 */
export function SessionForm({ action, fields, repeated = [], children }: {
  action: string; fields: Record<string, string>; repeated?: [string, string][]; children: (ready: boolean) => ReactNode;
}) {
  const [token, setToken] = useState<string | null>(null);
  useEffect(() => { void getSession().then((session) => setToken(session?.csrf_token ?? ''), () => setToken('')); }, []);
  return (
    <form method="post" action={action} className="m-0">
      {Object.entries(fields).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
      {repeated.map(([name, value], index) => <input key={`${name}-${index}`} type="hidden" name={name} value={value} />)}
      <input type="hidden" name="csrf_token" value={token ?? ''} />
      {children(token !== null)}
    </form>
  );
}
