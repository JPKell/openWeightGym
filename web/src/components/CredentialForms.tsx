import { Badge, Button } from '@jpkell/ui';
import { useState } from 'react';
import type { TimePreferences } from '../time';
import { formatInstant } from '../time';
import { DisclosureCard } from './DisclosureCard';
import { SessionForm } from './SessionForm';
import { TwoClickSubmit } from './TwoClickSubmit';

/** One write-only credential: whether one is saved and when, never its value. */
export interface CredentialEntry { name: string; label: string; tier: string; saved: boolean; changed: string | null; unavailable: boolean }

/** The Jinja `credential_state`: Saved (and when), Not saved, or Unavailable. */
export function CredentialState({ credential, preferences }: { credential: CredentialEntry; preferences: TimePreferences }) {
  if (credential.unavailable) return <Badge tone="neutral">Unavailable</Badge>;
  if (!credential.saved) return <Badge tone="warning">Not saved</Badge>;
  return <span className="flex flex-wrap items-center gap-2"><Badge tone="success">Saved</Badge>
    {credential.changed && <span className="text-sm text-text-muted">Last changed {formatInstant(credential.changed, preferences)}</span>}</span>;
}

/**
 * The Jinja `credential_forms` card: a password field per credential posted to `base/NAME` (`credential`,
 * `operation=save`), and a two-click Remove once one is saved. Saved values are never shown; a blank field keeps
 * the current one. `refused` marks the credential the last save refused. A settings search (`words`, every one in its
 * label or name) and Changed only (one saved, or typed and not yet saved) narrow the credentials as they narrow the
 * settings; the card opens while they match and is left out when none does. Used by Alerts and notifications.
 */
export function CredentialForms({ title, base, program, entries, preferences, returnTo, refused = '', available = true, words = [], changedOnly = false }: {
  title: string; base: string; program: string; entries: CredentialEntry[]; preferences: TimePreferences; returnTo?: string;
  refused?: string; available?: boolean; words?: string[]; changedOnly?: boolean;
}) {
  const [open, setOpen] = useState(Boolean(refused));
  const [typed, setTyped] = useState<Record<string, boolean>>({});
  const back: Record<string, string> = returnTo ? { return_to: returnTo } : {};
  const filtering = words.length > 0 || changedOnly;
  const shown = (entry: CredentialEntry) => words.every((word) => `${entry.label} ${entry.name}`.toLocaleLowerCase().includes(word))
    && (!changedOnly || entry.saved || entry.name === refused || Boolean(typed[entry.name]));
  if (filtering && !entries.some(shown)) return null;
  return (
    <DisclosureCard id={`${program}-credentials`} title={title} open={filtering || open} onToggle={setOpen}>
      <p className="mt-0 text-sm text-text-muted">Saved credentials are never shown. Leave a field blank to keep its current value.</p>
      <div className="flex flex-col gap-4">
        {entries.map((entry) => {
          const id = `credential-${program}-${entry.name}`;
          return (
            <div key={entry.name} hidden={filtering && !shown(entry)} className="flex flex-wrap items-end gap-3" aria-label={`${entry.label} credentials`} role="group"
              data-credential={entry.name} data-refused={entry.name === refused ? 'true' : 'false'}>
              <SessionForm action={`${base}/${entry.name}`} fields={{ ...back, operation: 'save' }}>
                {(ready) => (
                  <fieldset disabled={!available} className="m-0 flex flex-wrap items-end gap-3 border-0 p-0">
                    <div className="flex min-w-64 flex-col gap-1">
                      <label htmlFor={id} className="text-sm font-semibold">{entry.label} <Badge tone="info">{entry.tier}</Badge></label>
                      <input id={id} name="credential" type="password" autoComplete="new-password" maxLength={8192}
                        aria-invalid={entry.name === refused || undefined}
                        onChange={(event) => { const now = event.target.value !== ''; setTyped((before) => before[entry.name] === now ? before : { ...before, [entry.name]: now }); }}
                        className="h-control rounded-md border border-border-strong bg-surface-raised px-3 text-text" />
                      <CredentialState credential={entry} preferences={preferences} />
                    </div>
                    <Button type="submit" variant="primary" disabled={!ready}>Save credential</Button>
                  </fieldset>
                )}
              </SessionForm>
              {entry.saved && available && (
                <TwoClickSubmit action={`${base}/${entry.name}`} fields={{ ...back, operation: 'remove' }} label="Remove…"
                  ariaLabel={`Remove the saved ${entry.label}`} confirm="Remove this saved credential?" />
              )}
            </div>
          );
        })}
      </div>
    </DisclosureCard>
  );
}
