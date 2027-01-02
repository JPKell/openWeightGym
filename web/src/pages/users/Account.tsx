import { Button, Card, Checkbox, Input, KeyValueList, StatTile, Switch, TextArea } from '@jpkell/ui';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Labelled } from '../../components/Labelled';
import { NativeSelect } from '../../components/NativeSelect';
import { Table, Td, Th } from '../../components/Table';
import { TwoClickSubmit } from '../../components/TwoClickSubmit';
import { TwoClickButton } from '../../components/TwoClickButton';
import { count as thousands, diskSize } from '../../format';
import { formatInstant, type TimePreferences } from '../../time';
import { count, linesOf, type Secret, type SsoApp, type UsersFound } from './api';
import { ActivityTrend, Subheading } from './Parts';
import { copyText } from '../../clipboard';

/** What each card is given: the page's data, a way to send one change, and whether changes are refused. */
export interface CardProps {
  data: UsersFound;
  act: (json: Record<string, unknown>) => Promise<boolean>;
  busy: boolean;
  locked: boolean;
  preferences: TimePreferences;
}

/** The secrets just made, shown this one time. */
export function SecretsCard({ once }: { once: Secret[] }) {
  return (
    <Card title="Copy now: shown once">
      <p className="mt-0 text-sm text-text-muted">Neither is shown again. Make a new one if it is lost.</p>
      {once.map((one, index) => (
        <div key={one.what} className="mb-2">
          <p className="mb-1 text-sm"><strong>{one.what}.</strong> Copy it now: it is not shown again.</p>
          <div className="flex items-start gap-2">
            <pre className="m-0 min-w-0 flex-1 whitespace-pre-wrap break-all rounded-md bg-surface-sunken p-2" tabIndex={-1} aria-label={one.what}
              data-shown-once={index === 0 ? '' : undefined}>{one.secret}</pre>
            <Button onClick={() => void copyText(one.secret)} aria-label={`Copy the ${one.what.toLowerCase()}`}>Copy</Button>
          </div>
        </div>
      ))}
    </Card>
  );
}

/** Requests by this account; the full report is on Usage. */
export function ActivityCard({ data, days, setDays }: { data: UsersFound; days: string; setDays: (days: string) => void }) {
  const user = data.user;
  const last = user.usage[user.usage.length - 1];
  const [typed, setTyped] = useState(days || String(last?.days ?? 28));
  return (
    <Card title="Activity">
      <p className="mt-0 text-sm text-text-muted">Requests by this account. The full report is on Usage.</p>
      <div id="usage" className="grid grid-cols-2 gap-3 sm:grid-cols-4" role="group" aria-label="Account activity">
        {user.usage.map((row) => <StatTile key={row.days} label={row.days === 1 ? 'Last 24 hours' : `Last ${row.days} days`} value={thousands(row.requests)} unit={row.requests === 1 ? 'request' : 'requests'} />)}
        {last && <StatTile label={`Tokens · ${last.days === 1 ? '24 hours' : `${last.days} days`}`} value={thousands(last.prompt_tokens + last.answer_tokens)}
          unit={`${thousands(last.prompt_tokens)} in · ${thousands(last.answer_tokens)} out`} />}
      </div>
      <form className="mt-3 flex flex-wrap items-center gap-2" onSubmit={(event) => { event.preventDefault(); setDays(typed); }}>
        <label htmlFor="days" className="text-sm text-text-muted">Days in the last figure</label>
        <Input id="days" type="number" min={1} max={user.keep_days ?? undefined} className="w-24" value={typed} onChange={(event) => setTyped(event.target.value)} required />
        <Button type="submit">Show</Button>
        <small className="text-text-muted">{user.keep_days ? `the log is kept for ${user.keep_days} days` : 'the log is kept for ever'}</small>
      </form>
      {data.activity && <ActivityTrend activity={data.activity} />}
      {data.may.log && (
        <div className="mt-2 flex flex-wrap justify-end gap-3 text-sm">
          <a href={`/usage?user=${encodeURIComponent(user.name)}`}>Open in Usage</a>
          <a href={`/log?user=${encodeURIComponent(user.name)}`}>Everything on record that {user.name} did</a>
        </div>
      )}
    </Card>
  );
}

/** Password, authenticator, email, group, name and removal. */
export function AccessCard({ data, act, busy, locked }: CardProps) {
  const user = data.user;
  const own = user.name === data.me;
  const [email, setEmail] = useState(user.email ?? '');
  const [group, setGroup] = useState(user.group);
  const [name, setName] = useState(user.name);
  const kept = data.group;
  const send = (json: Record<string, unknown>) => (event: FormEvent) => { event.preventDefault(); void act(json); };
  return (
    <Card title="Sign-in & group">
      <KeyValueList items={[
        ['Password', user.password === 'temporary' ? 'Temporary · waiting for a new one' : user.password ? 'Set' : 'None · uses API keys'],
        ['Second step', [user.second_step && 'Authenticator', user.passkeys && `${user.passkeys} ${user.passkeys === 1 ? 'passkey' : 'passkeys'}`].filter(Boolean).join(', ') || 'Not used'],
        ['Signed in now', user.sessions ? count(user.sessions, 'place') : 'Nowhere'],
      ]} />
      {user.media_bytes && (
        <>
          <Subheading>Media storage</Subheading>
          <KeyValueList items={([['image', 'Images'], ['audio', 'Audio'], ['video', 'Video'], ['upload', 'Uploads']] as const).map(([key, label]) => [label, diskSize(user.media_bytes?.[key])])} />
        </>
      )}
      <div className="mt-4 flex flex-col gap-3">
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => void act({ do: 'password-new' })} disabled={busy || locked}>Make a temporary password</Button>
          {(user.second_step || Boolean(user.passkeys)) && <TwoClickButton label="Forget their second step" confirm="Forget it?" variant="danger" disabled={busy || locked} onConfirm={() => void act({ do: 'password-code' })} />}
        </div>
        <form onSubmit={send({ do: 'email', email })}>
          <Labelled id="account-email" label={<>Email <small className="font-normal text-text-muted">given to apps that sign in with single sign-on</small></>}>
            <div className="flex gap-2">
              <Input id="account-email" type="email" maxLength={254} autoComplete="off" spellCheck={false} value={email} onChange={(event) => setEmail(event.target.value)} disabled={locked} />
              <Button type="submit" disabled={busy || locked}>Save</Button>
            </div>
          </Labelled>
        </form>
        <form onSubmit={send({ do: 'group', group })}>
          <Labelled id="account-group" label="Group">
            <div className="flex gap-2">
              <NativeSelect id="account-group" value={group} onChange={(event) => setGroup(event.target.value)} disabled={locked}
                choices={(data.group_names.includes(group) ? data.group_names : [group, ...data.group_names]).map((one) => ({ value: one, label: one }))} />
              <Button type="submit" disabled={busy || locked}>Move</Button>
            </div>
          </Labelled>
          {kept.name && (
            <p className="mb-0 mt-1 text-sm text-text-muted">{user.group}: {kept.can.includes('superuser') ? 'superuser' : count(kept.can.length, 'ability', 'abilities')} · {kept.priority || 'normal'} priority
              {kept.max_requests ? ` · ${kept.max_requests} at once` : ''}{kept.max_sensitivity ? ` · up to ${kept.max_sensitivity}` : ''}.</p>
          )}
        </form>
        {(!locked || own) && (
          <form onSubmit={send({ do: 'rename', name })}>
            <Labelled id="new-name" label="Name">
              <div className="flex gap-2">
                <Input id="new-name" maxLength={64} pattern="[a-z0-9][a-z0-9._\-]{0,63}" autoCapitalize="none" spellCheck={false} required value={name} onChange={(event) => setName(event.target.value)} />
                <Button type="submit" disabled={busy || name === user.name}>Rename</Button>
              </div>
            </Labelled>
          </form>
        )}
        {!own && (
          <fieldset className="rounded-md border border-danger/40 p-3" disabled={locked}>
            <legend className="px-1 text-sm font-semibold">Remove the account</legend>
            <p className="mt-0 text-sm text-text-muted">Its keys stop working at once. Its history stays in the log under its name.</p>
            <TwoClickButton label="Remove" confirm={`Remove ${user.name}?`} variant="danger" disabled={busy || locked} onConfirm={() => void act({ do: 'remove' })} />
          </fieldset>
        )}
      </div>
    </Card>
  );
}

/** The phone numbers verified for this account, which calls from them run as. */
export function PhonesCard({ data }: { data: UsersFound }) {
  const numbers = data.user.phone_numbers ?? [];
  return (
    <Card title="Phone numbers">
      <div id="phone-numbers">
        <Table label="Phone numbers" head={['Number', 'Action']} empty="No verified phone numbers.">
          {numbers.map((number) => (
            <tr key={number.id} className="border-b border-border">
              <Th scope="row">{number.number}</Th>
              <Td><TwoClickSubmit action="/system/voice/telephone/revoke_user_number" fields={{ id: number.id, owner: number.owner ?? data.user.name }}
                label="Revoke" confirm="Remove this registered number? Future calls will no longer run as this account." /></Td>
            </tr>
          ))}
        </Table>
      </div>
    </Card>
  );
}

/** API keys: for programs. A key acts with this account's access. */
export function KeysCard({ data, act, busy, locked, preferences }: CardProps) {
  const [label, setLabel] = useState('');
  return (
    <Card title="API keys">
      <p className="mt-0 text-sm text-text-muted">For programs. A key acts with this account’s access.</p>
      <Table id="keys" label="API keys" head={['Label', 'Made', 'Id', <span key="remove" className="sr-only">Remove</span>]} empty="No keys. A program needs one to call the API.">
        {data.user.keys.map((key) => (
          <tr key={key.id} className="border-b border-border">
            <Td>{key.label || 'none'}</Td><Td>{formatInstant(key.created, preferences)}</Td><Td><code>{key.id}</code></Td>
            <Td className="text-right"><TwoClickButton label="Remove" confirm="Remove it?" variant="danger" ariaLabel={`Remove the key ${key.label || key.id}`}
              disabled={busy || locked} onConfirm={() => void act({ do: 'keys-remove', key: key.id })} /></Td>
          </tr>
        ))}
      </Table>
      <form className="mt-3 flex gap-2" onSubmit={(event) => { event.preventDefault(); void act({ do: 'keys-add', label }).then((done) => done && setLabel('')); }}>
        <label htmlFor="label" className="sr-only">Label for a new key</label>
        <Input id="label" maxLength={60} placeholder="Label, e.g. ci-runner" required value={label} onChange={(event) => setLabel(event.target.value)} disabled={locked} />
        <Button type="submit" variant="primary" disabled={busy || locked}>Make a key</Button>
      </form>
    </Card>
  );
}

const registration = (app: SsoApp | null | undefined, name: string) => ({
  sso_title: app?.title ?? name, sso_kind: app?.kind ?? 'confidential', sso_redirects: (app?.redirects ?? []).join('\n'),
  sso_logout: (app?.logout_redirects ?? []).join('\n'), sso_home: app?.home ?? '', sso_icon: app?.icon ?? '', sso_description: app?.description ?? '',
  sso_group: app?.groups ?? [], trusted: Boolean(app?.trusted), models: Boolean(app?.models), offline: Boolean(app?.offline),
  sign_in_page: Boolean(app?.sign_in_page), sso_off: app ? !app.enabled : false,
});

/** Where this account is signed in through single sign-on and, for an app's own account, its registration. */
export function SsoCard({ data, act, busy, locked, preferences }: CardProps) {
  const sso = data.sso;
  const app = sso.app;
  const [form, setForm] = useState(() => registration(app, data.user.name));
  const set = (patch: Partial<typeof form>) => setForm((before) => ({ ...before, ...patch }));
  const field = (id: string, key: 'sso_title' | 'sso_home' | 'sso_icon' | 'sso_description', label: ReactNode, more: Record<string, unknown> = {}) => (
    <Labelled id={id} label={label}><Input id={id} value={form[key]} onChange={(event) => set({ [key]: event.target.value })} {...more} /></Labelled>
  );
  const switches: [keyof typeof form, string, ReactNode][] = [
    ['trusted', 'sso-trusted', 'Trusted: one of yours, so people are not asked to agree'],
    ['models', 'sso-models', <>May use models on a person’s behalf (<code>owg-models</code>)</>],
    ['offline', 'sso-offline', <>Allows offline access (<code>offline_access</code>)</>],
    ['sign_in_page', 'sso-page', <>This is the sign-in page (<code>owg-account</code>; there is one)</>],
    ...(app ? [['sso_off', 'sso-off', 'Turned off: nobody signs in to it for now'] as [keyof typeof form, string, ReactNode]] : []),
  ];
  return (
    <Card title="Single sign-on">
      <p className="mt-0 text-sm text-text-muted">{sso.on ? 'Where this account is signed in through single sign-on, and, for an app’s own account, its registration.'
        : 'Single sign-on is off: set its issuer address in Settings → Security.'}</p>
      {data.user.sign_in_id && (
        <KeyValueList items={[['Sign-in ID', <span key="id" className="flex flex-wrap items-center gap-2"><code id="account-sign-in-id" className="break-all">{data.user.sign_in_id}</code>
          <Button onClick={() => void copyText(data.user.sign_in_id ?? '')}>Copy sign-in ID</Button></span>]]} />
      )}
      <Subheading>Shared sign-ins</Subheading>
      <Table label="Shared sign-ins" head={['Since', 'How', 'Apps', 'From', <span key="end" className="sr-only">End</span>]} empty="Not signed in through single sign-on anywhere.">
        {(sso.sessions ?? []).map((one) => (
          <tr key={one.id} className="border-b border-border">
            <Td>{formatInstant(one.created, preferences)}</Td><Td>{one.via}{one.second_step ? ' · with authenticator' : ''}</Td><Td>{one.apps.join(', ') || 'none yet'}</Td><Td>{one.peer}</Td>
            <Td className="text-right"><TwoClickButton label="End" confirm="End it?" variant="danger" disabled={busy} onConfirm={() => void act({ do: 'sso-end', session: one.id })} /></Td>
          </tr>
        ))}
      </Table>
      {Boolean(sso.offline_grants?.length) && (
        <>
          <Subheading>Offline grants</Subheading>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {sso.offline_grants?.map((grant) => (
              <li key={grant.id} className="flex flex-wrap items-center justify-between gap-2">
                <div><strong>{grant.app}</strong><div className="text-sm text-text-muted">Ends {formatInstant(grant.expires, preferences)}</div></div>
                <TwoClickButton label="Revoke" confirm="End this app’s offline access?" variant="danger" disabled={busy} onConfirm={() => void act({ do: 'sso-end', session: grant.id })} />
              </li>
            ))}
          </ul>
        </>
      )}
      <Subheading>As an app</Subheading>
      <p className="mt-0 text-sm text-text-muted">An app’s own account caps what its sign-ins may do. {app
        ? <>Apps use client ID <code>{app.client_id}</code>{sso.issuer && <> and the issuer <code>{sso.issuer}</code></>}.</>
        : 'Register this account to let an app sign people in with single sign-on.'}</p>
      <form onSubmit={(event) => { event.preventDefault(); void act({ do: 'sso-save', ...form, sso_redirects: linesOf(form.sso_redirects).join('\n'), sso_logout: linesOf(form.sso_logout).join('\n') }); }}>
        <fieldset disabled={locked} className="grid gap-3 sm:grid-cols-2">
          {field('sso-title', 'sso_title', 'Name shown to people', { maxLength: 80 })}
          <Labelled id="sso-kind" label="Kind">
            <NativeSelect id="sso-kind" value={form.sso_kind} onChange={(event) => set({ sso_kind: event.target.value as SsoApp['kind'] })}
              choices={[{ value: 'confidential', label: 'Keeps a secret on its server' }, { value: 'public', label: 'Public: browser, mobile or desktop (PKCE only)' }]} />
          </Labelled>
          <Labelled id="sso-redirects" label={<>Redirect addresses <small className="font-normal text-text-muted">one to a line, exactly</small></>}>
            <TextArea id="sso-redirects" rows={2} className="font-mono" spellCheck={false} value={form.sso_redirects} onChange={(event) => set({ sso_redirects: event.target.value })} />
          </Labelled>
          <Labelled id="sso-logout" label={<>After sign-out <small className="font-normal text-text-muted">optional, one to a line</small></>}>
            <TextArea id="sso-logout" rows={2} className="font-mono" spellCheck={false} value={form.sso_logout} onChange={(event) => set({ sso_logout: event.target.value })} />
          </Labelled>
          {field('sso-home', 'sso_home', <>Home address <small className="font-normal text-text-muted">optional, where a launcher opens it</small></>, { type: 'url', maxLength: 2048, className: 'font-mono', spellCheck: false })}
          {field('sso-icon', 'sso_icon', <>Icon address <small className="font-normal text-text-muted">optional, a picture launchers show</small></>, { type: 'url', maxLength: 2048, className: 'font-mono', spellCheck: false })}
          <div className="sm:col-span-2">{field('sso-description', 'sso_description', <>Description <small className="font-normal text-text-muted">optional, one line launchers show</small></>, { maxLength: 200 })}</div>
          <fieldset className="sm:col-span-2">
            <legend className="mb-1 text-sm font-semibold">Groups that may sign in to it</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {data.group_names.map((group) => (
                <Checkbox key={group} id={`sso-group-${group}`} label={group} checked={form.sso_group.includes(group)}
                  onCheckedChange={(on) => set({ sso_group: on ? [...form.sso_group, group] : form.sso_group.filter((one) => one !== group) })} />
              ))}
            </div>
          </fieldset>
          <div className="flex flex-col gap-2 sm:col-span-2">
            {switches.map(([key, id, label]) => <Switch key={id} id={id} label={label} checked={Boolean(form[key])} onCheckedChange={(on) => set({ [key]: on })} />)}
          </div>
          <div className="flex flex-wrap gap-2 sm:col-span-2">
            <Button type="submit" variant="primary" disabled={busy}>{app ? 'Save registration' : 'Register as an app'}</Button>
            {app?.kind === 'confidential' && <TwoClickButton label="New secret" confirm="The old secret stops working at once. Make a new one?" disabled={busy} onConfirm={() => void act({ do: 'sso-secret' })} />}
            {app && <TwoClickButton label="Remove registration" confirm="Sign-ins through it end. Remove it?" variant="danger" disabled={busy} onConfirm={() => void act({ do: 'sso-remove' })} />}
          </div>
        </fieldset>
      </form>
    </Card>
  );
}
