import { Alert, Button, Card, PageHeader, Switch } from '@jpkell/ui';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { ButtonLink } from '../../components/links';
import { Labelled } from '../../components/Labelled';
import { NativeSelect, type Choice } from '../../components/NativeSelect';
import { accountQuery, type Choices } from './api';

/** What a change said: a success, or the refusal the service gave. */
export type Said = { text: string; failed: boolean } | null;

/** What the address says after a native form came back (`?said=…&failed=1`), as the Jinja `said_box` showed. */
export function saidInAddress(): Said {
  const asked = new URLSearchParams(window.location.search);
  const text = asked.get('said');
  return text ? { text, failed: asked.get('failed') === '1' } : null;
}

export function SaidBox({ said }: { said: Said }) {
  return <div id="account-said" role="status" aria-live="polite">{said && <Alert tone={said.failed ? 'danger' : 'success'} title={said.text} />}</div>;
}

/**
 * My account's frame (the Jinja `account_base` and `workspace`): the page heading, what was last said, the page
 * itself and, beside it, At a glance (name, group, authenticator and how many application keys) with the page's hint.
 */
export function AccountDesk({ title, hint, said, children }: { title: string; hint: string; said: Said; children: ReactNode }) {
  const found = useQuery(accountQuery);
  const me = found.data?.me;
  const help = title === 'Account' || title === 'API keys';
  return (
    <div className="flex flex-col gap-4" id="account-desk">
      <PageHeader title={title} actions={help ? <ButtonLink href="/docs/web-app/api-keys">Help</ButtonLink> : undefined} />
      <SaidBox said={said} />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="flex min-w-0 flex-col gap-4">{children}</div>
        <aside className="flex flex-col gap-3" aria-label="Account context">
          <Card title="At a glance">
            <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm" id="account-glance">
              <dt className="text-text-muted">Account</dt><dd className="m-0">{me?.name ?? '…'}</dd>
              <dt className="text-text-muted">Group</dt><dd className="m-0">{me?.group ?? '…'}</dd>
              <dt className="text-text-muted">Authenticator</dt><dd className="m-0">{me ? (me.second_step ? 'Enabled' : 'Not set up') : '…'}</dd>
              <dt className="text-text-muted">Application keys</dt><dd className="m-0"><a href="/account/keys">{me?.keys.length ?? '…'}</a></dd>
            </dl>
          </Card>
          {hint && <p className="m-0 text-sm text-text-muted">{hint}</p>}
          <p className="m-0 text-sm text-text-muted">Your administrator manages permissions and service policies.</p>
        </aside>
      </div>
    </div>
  );
}

/** The Jinja `toggle`: a switch with its label and an optional hint beneath. */
export function Toggle({ id, label, hint, checked, onChange, disabled }: {
  id: string; label: string; hint?: string; checked: boolean; onChange: (value: boolean) => void; disabled?: boolean;
}) {
  return (
    <div className="flex flex-col gap-1 py-2">
      <Switch id={id} label={label} checked={checked} onCheckedChange={onChange} disabled={disabled} />
      {hint && <p className="m-0 text-sm text-text-muted" id={`${id}-hint`}>{hint}</p>}
    </div>
  );
}

/** The Jinja `select_field`: a labelled native select keeping its `id` and `name`, with an optional hint. */
export function SelectField({ id, label, choices, value, onChange, hint }: {
  id: string; label: string; choices: Choice[]; value: string; onChange: (value: string) => void; hint?: string;
}) {
  return (
    <Labelled id={id} label={label}>
      <NativeSelect id={id} name={id} choices={choices} value={value} onChange={(event) => onChange(event.target.value)}
        aria-describedby={hint ? `${id}-hint` : undefined} />
      {hint && <p className="m-0 text-sm text-text-muted" id={`${id}-hint`}>{hint}</p>}
    </Labelled>
  );
}

const DRAFTS = 'owg.account.draft.';

/** This tab's unsent choices of one section (never secrets), kept across My account's pages until saved or discarded. */
export function useKeptDraft<T extends Record<string, unknown>>(key: string): [T, (update: (now: T) => T) => void, () => void] {
  const read = (): T => {
    try { return JSON.parse(sessionStorage.getItem(DRAFTS + key) ?? '{}') as T; } catch { return {} as T; }
  };
  const [typed, setTyped] = useState<T>(read);
  // The account is known after the first draw: read that account's draft once it is.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setTyped(read()), [key]);
  const keep = (next: T) => {
    try { if (Object.keys(next).length) sessionStorage.setItem(DRAFTS + key, JSON.stringify(next)); else sessionStorage.removeItem(DRAFTS + key); } catch { /* storage blocked */ }
  };
  return [typed, (update) => setTyped((now) => { const next = update(now); keep(next); return next; }), () => { keep({} as T); setTyped({} as T); }];
}

/**
 * Drafts of one preference section: the saved values, what is typed over them (kept in this tab under `key`, the
 * account and section, as the Jinja pages kept them), whether anything differs, and Save and Discard. `all` gives
 * the whole section (a name left out would go back to its default).
 */
export function useDraft(saved: Choices, names: readonly string[], key: string) {
  const [typed, update, discard] = useKeptDraft<Choices>(key);
  const value = (name: string) => (name in typed ? typed[name] : saved[name]);
  const dirty = names.some((name) => name in typed && typed[name] !== saved[name]);
  const all = (): Choices => Object.fromEntries(names.map((name) => [name, value(name)]));
  return { value, dirty, all, set: (name: string, next: string | boolean) => update((now) => ({ ...now, [name]: next })), discard };
}

/** The Jinja `save_actions`: Save, Discard changes, and whether anything is unsaved. */
export function SaveActions({ label, dirty, busy, onDiscard }: { label: string; dirty: boolean; busy: boolean; onDiscard: () => void }) {
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-3">
      <Button type="submit" variant="primary" disabled={busy}>{label}</Button>
      <Button type="button" onClick={onDiscard} disabled={!dirty || busy}>Discard changes</Button>
      <span className="text-sm text-text-muted" role="status" data-form-state>{dirty ? 'Unsaved changes' : 'No unsaved changes'}</span>
    </div>
  );
}
