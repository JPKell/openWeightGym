import { ApiError } from '@jpkell/auth-client';
import { Alert, Button, Card, Checkbox, Input, PageHeader, RadioGroup, Skeleton, StatTile } from '@jpkell/ui';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { shellQuery } from '../api';
import { ButtonLink } from '../components/links';
import { Labelled } from '../components/Labelled';
import { NativeSelect } from '../components/NativeSelect';
import { TwoClickButton } from '../components/TwoClickButton';
import { keepInAddress, useAddressState } from '../hooks/address';
import { accountShown, addUser, changedFields, changeUser, count, draftStatus, usersQuery, type Account, type Secret } from './users/api';
import { AccessCard, ActivityCard, KeysCard, PhonesCard, SecretsCard, SsoCard, type CardProps } from './users/Account';
import { DirectoryLink, Initials, StateBadge, useEscape } from './users/Parts';
import { differs, policyOf, PolicyForm, type Policy } from './users/Policy';

const failure = (error: unknown) => (error instanceof ApiError ? error.message : 'The accounts service did not answer. Try again.');
const nameIn = (path: string) => decodeURIComponent(/^\/users\/([^/]+)\/?$/.exec(path)?.[1] ?? '');

/**
 * Users (Administration → Users): the directory of accounts beside the chosen one, at `/users` (the first) and
 * `/users/NAME`. Each card's controls change the account at once; its permissions, limits and tools are typed
 * together and saved with Save, and what is typed stays with each account in this page's memory while another
 * is chosen. A secret made here (a temporary password, a key, a client secret) is shown once.
 */
export function Users() {
  const [name, setName] = useState(() => nameIn(location.pathname));
  const [days, setDays] = useAddressState('days');
  const [said] = useAddressState('said');
  const queryClient = useQueryClient();
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const found = useQuery({ ...usersQuery(name, days), placeholderData: keepPreviousData });
  const [drafts, setDrafts] = useState<Record<string, Policy>>({});
  const [search, setSearch] = useAddressState('find');
  const [filter, setFilter] = useAddressState('show', 'all');
  const [adding, setAdding] = useState(false);
  const [once, setOnce] = useState<{ name: string; secrets: Secret[] } | null>(null);
  const [notice, setNotice] = useState<{ text: string; failed: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const secrets = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const closeAdd = () => { setAdding(false); toggle.current?.focus(); };

  useEffect(() => {
    const moved = () => setName(nameIn(location.pathname));
    addEventListener('popstate', moved);
    return () => removeEventListener('popstate', moved);
  }, []);
  const data = found.data;
  const user = data?.user;
  // A secret is focused once its account is shown, which for a new account is after its page has been read.
  const secretShown = Boolean(once && user && once.name === user.name);
  useEffect(() => { if (secretShown) secrets.current?.querySelector<HTMLElement>('[data-shown-once]')?.focus(); }, [secretShown, once]);
  const choose = (next: string, push = true) => {
    setNotice(null); setOnce(null);
    keepInAddress({ said: null, failed: null });
    const address = next ? `/users/${encodeURIComponent(next)}${location.search}` : `/users${location.search}`;
    if (push && location.pathname + location.search !== address) history.pushState(null, '', address);
    else history.replaceState(null, '', address);
    setName(next);
  };
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['users'] });
  const kept = data ? policyOf(data) : null;
  const typed = user ? drafts[user.name] ?? kept : null;
  const unsent = (who: string) => Boolean(drafts[who]);
  const change = (patch: Partial<Policy>) => {
    if (!user || !kept || !typed) return;
    const next = { ...typed, ...patch };
    setDrafts(({ [user.name]: _, ...rest }) => (differs(next, kept) ? { ...rest, [user.name]: next } : rest));
  };

  /** Send one change; true when it was made. */
  const act = async (json: Record<string, unknown>) => {
    if (!user) return false;
    setBusy(true);
    try {
      const done = await changeUser(user.name, json);
      setNotice({ text: done.said, failed: false });
      if (done.name === null) {
        setDrafts(({ [user.name]: _, ...rest }) => rest);
        choose('', false);
      } else if (done.name !== user.name) {
        setDrafts(({ [user.name]: draft, ...rest }) => (draft ? { ...rest, [done.name as string]: draft } : rest));
        choose(done.name, false);
      }
      setOnce(done.once?.length ? { name: done.name ?? user.name, secrets: done.once } : null);
      await refresh();
      return true;
    } catch (error) {
      setNotice({ text: failure(error), failed: true });
      return false;
    } finally { setBusy(false); }
  };

  const save = async () => {
    if (!user || !typed) return;
    const sent = typed;
    setBusy(true);
    try {
      const done = await changeUser(user.name, {
        do: 'save', can: sent.can, fewer: sent.fewer, model: sent.model, max_requests: sent.max_requests, max_sensitivity: sent.max_sensitivity,
        priority: sent.priority, add_tools: sent.add_tools, remove_tools: sent.remove_tools,
        ...(data?.sso.on && data.sso.access ? { apps_listed: true, app: sent.app } : {}),
      });
      setDrafts(({ [user.name]: now, ...rest }) => (now && now !== sent ? { ...rest, [user.name]: now } : rest));  // what was typed since stays
      setNotice({ text: done.said, failed: false });
      await refresh();
    } catch (error) {
      setNotice({ text: failure(error), failed: true });
    } finally { setBusy(false); }
  };

  const accounts = data?.accounts ?? [];
  const shown = accounts.filter((account) => accountShown(account, filter, search));
  const needing = accounts.filter((account) => account.attention.length).length;
  const message = notice ?? (said ? { text: said, failed: false } : null);
  const cards: CardProps | null = data ? { data, act, busy, locked: Boolean(data.user.why_not), preferences } : null;
  const own = user?.name === data?.me;

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-4">
      <PageHeader title="Users" actions={(
        <div className="flex gap-2">
          {data?.may.groups && <ButtonLink href="/groups">Groups</ButtonLink>}
          <Button ref={toggle} variant="primary" aria-expanded={adding} aria-controls="add-account" onClick={() => setAdding((open) => !open)}>+ Add account</Button>
        </div>
      )} />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4" role="group" aria-label="Accounts summary">
        <StatTile label="Accounts" value={data ? String(accounts.length) : '—'}
          unit={data ? `${accounts.filter((one) => one.kind === 'person').length} people · ${accounts.filter((one) => one.kind === 'program').length} programs` : undefined} />
        <StatTile label="Signed in now" value={data ? String(accounts.reduce((sum, one) => sum + one.sessions, 0)) : '—'} />
        <StatTile label="API keys" value={data ? String(accounts.reduce((sum, one) => sum + one.keys.length, 0)) : '—'} />
        {needing > 0 && (
          <div className="flex flex-col gap-1">
            <StatTile label="Needs attention" value={String(needing)} tone="warning" />
            <Button variant="ghost" onClick={() => { setFilter('attention'); document.getElementById('user-filter')?.focus(); }}>Show</Button>
          </div>
        )}
      </div>
      {message && (
        <Alert tone={message.failed ? 'danger' : 'success'} title={message.text}
          action={<Button variant="ghost" onClick={() => { setNotice(null); keepInAddress({ said: null }); }}>Dismiss</Button>} />
      )}
      {adding && data && (
        <AddAccount groups={data.group_names} close={closeAdd}
          added={(made, secrets) => { setAdding(false); choose(made); setOnce({ name: made, secrets }); setNotice({ text: `Added ${made}.`, failed: false }); void refresh(); }} />
      )}
      {found.isError && <Alert tone="danger" title={failure(found.error)} />}
      {found.isPending && <Skeleton lines={8} />}
      {data && user && typed && cards && (
        <div className="grid gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
          <aside aria-label="Accounts" className="flex min-w-0 flex-col gap-2">
            <label htmlFor="user-search" className="sr-only">Find an account</label>
            <Input id="user-search" type="search" placeholder="Find an account, group or key…" autoComplete="off" autoCapitalize="none" spellCheck={false}
              value={search} onChange={(event) => setSearch(event.target.value)} />
            <NativeSelect id="user-filter" aria-label="Show accounts" value={filter} onChange={(event) => setFilter(event.target.value)}
              choices={[['all', 'All accounts'], ['person', 'People'], ['program', 'Programs'], ['attention', 'Needs attention'], ['custom', 'Differs from its group'], ['disabled', 'Disabled']]
                .map(([value, label]) => ({ value, label }))} />
            <div className="flex justify-between px-2 text-xs font-semibold uppercase text-text-muted">Accounts <span role="status" aria-live="polite">{shown.length}</span></div>
            <nav aria-label="Account directory" className="flex flex-col gap-1">
              {shown.map((account) => <AccountLink key={account.name} account={account} current={account.name === user.name} unsent={unsent(account.name)} choose={() => choose(account.name)} />)}
            </nav>
            {!shown.length && <p className="px-2 text-sm text-text-muted">No matching accounts. Clear the search or choose All accounts.</p>}
            <p className="px-2 text-sm text-text-muted">Choose an account to manage it. Unsaved changes stay with each account while you switch.</p>
          </aside>
          <section aria-label="Selected account" className="flex min-w-0 flex-col gap-4" key={user.name}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-3">
                <Initials text={user.initials} kind={user.kind} large />
                <div className="min-w-0"><h2 id="selected-user" className="m-0 break-words text-xl font-semibold">{user.name}</h2>
                  <span className="text-sm text-text-muted">{data.may.groups ? <a href={`/groups/${encodeURIComponent(user.group)}`}>{user.group}</a> : user.group} · {user.kind}</span></div>
                <StateBadge state={user.state} />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-text-muted">{count(user.keys.length, 'key')} · {user.sessions ? `signed in at ${count(user.sessions, 'place')}` : 'not signed in'}</span>
                {!own && (user.enabled
                  ? <TwoClickButton label="Disable" confirm={`Disable ${user.name}?`} disabled={busy || Boolean(user.why_not)} onConfirm={() => void act({ do: 'enabled-no' })} />
                  : <Button variant="primary" disabled={busy || Boolean(user.why_not)} onClick={() => void act({ do: 'enabled-yes' })}>Enable</Button>)}
              </div>
            </div>
            {user.why_not && <Alert tone="info" title={user.why_not}>{own && <>Your password and your keys are on <a href="/account">My account</a>.</>}</Alert>}
            {user.attention.length > 0 && <Alert tone="warning" title={user.attention.join(' ')} />}
            {once && once.name === user.name && <div ref={secrets}><SecretsCard once={once.secrets} /></div>}
            <div className="grid gap-4 xl:grid-cols-2">
              <ActivityCard data={data} days={days} setDays={setDays} />
              <AccessCard {...cards} />
              {user.phone_numbers && <PhonesCard data={data} />}
              <KeysCard {...cards} />
              {data.sso.on !== undefined && <SsoCard {...cards} />}
              <PolicyForm data={data} policy={typed} change={change} save={() => void save()} busy={busy}
                status={{ unsent: unsent(user.name), words: draftStatus(kept ? changedFields(typed, kept) : 0, Object.keys(drafts).filter((one) => one !== user.name).length, 'account') }}
                discard={() => setDrafts(({ [user.name]: _, ...rest }) => rest)} />
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

/** An account in the directory: its name, group and kind, its state, and marks for attention and unsaved changes. */
function AccountLink({ account, current, unsent, choose }: { account: Account; current: boolean; unsent: boolean; choose: () => void }) {
  const state = { active: 'Active', invited: 'Invited', disabled: 'Disabled' }[account.state];
  return (
    <DirectoryLink href={`/users/${encodeURIComponent(account.name)}`} current={current} title={account.name} kind={account.kind} initials={account.initials}
      sub={`${account.group} · ${account.kind}${account.state !== 'active' ? ` · ${account.state}` : ''}`} attention={account.attention.length > 0} unsent={unsent} choose={choose}
      label={`${account.name} · ${account.group} · ${state}${account.attention.length ? ' · needs attention' : ''}`}
      data={{ 'data-user-choice': account.name, 'data-user-kind': account.kind, 'data-user-state': account.state, 'data-user-custom': account.custom ? 'yes' : '' }} />
  );
}

/** A new account, for a person or for a program that is to have a key of its own. */
function AddAccount({ groups, close, added }: { groups: string[]; close: () => void; added: (name: string, once: Secret[]) => void }) {
  const [kind, setKind] = useState('person');
  const [name, setName] = useState('');
  const [group, setGroup] = useState('');
  const [password, setPassword] = useState(true);
  const [key, setKey] = useState(false);
  const [label, setLabel] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => { first.current?.focus(); }, []);
  useEscape(close);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true); setProblem('');
    try {
      const made = await addUser({ name, group, password, key, label });
      added(made.name ?? name, made.once ?? []);
    } catch (error) { setProblem(failure(error)); } finally { setBusy(false); }
  };
  return (
    <section id="add-account" aria-label="Add account">
      <Card title="Add account" actions={<Button variant="ghost" onClick={close}>Close</Button>}>
        <p className="mt-0 text-sm text-text-muted">For a person, or for a program that is to have a key of its own. What it may do comes from its group, and can be changed on its page afterwards.</p>
        <form onSubmit={(event) => void submit(event)} className="grid gap-4 md:grid-cols-[16rem_1fr]">
          <RadioGroup label="Kind of account" value={kind} onValueChange={(next) => { setKind(next); setKey(next === 'program'); setPassword(next === 'person'); }}
            options={[{ value: 'person', label: 'A person · signs in with a temporary password, then chooses their own' }, { value: 'program', label: 'A program · calls the API with a key of its own' }]} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Labelled id="add-name" label="Name">
              <Input ref={first} id="add-name" maxLength={64} autoCapitalize="none" spellCheck={false} autoComplete="off" required aria-describedby="add-name-hint" value={name} onChange={(event) => setName(event.target.value)} />
              <small id="add-name-hint" className="text-text-muted">Lowercase letters, digits, dot, dash or underscore.</small>
            </Labelled>
            <Labelled id="add-group" label="Group">
              {/* No group is chosen to begin with, so that none is given by leaving the box alone. */}
              <NativeSelect id="add-group" required value={group} onChange={(event) => setGroup(event.target.value)}
                choices={[{ value: '', label: 'choose a group' }, ...groups.map((one) => ({ value: one, label: one }))]} />
            </Labelled>
            <Checkbox id="add-password" checked={password} onCheckedChange={setPassword}
              label={<>A temporary password <small className="text-text-muted">it only serves to choose their own, the first time they sign in</small></>} />
            <div className="flex flex-col gap-2">
              <Checkbox id="add-key" checked={key} onCheckedChange={setKey} label={<>An API key <small className="text-text-muted">for a program</small></>} />
              <Input aria-label="A label for the key" maxLength={60} placeholder="a label for the key: what it is for" value={label} onChange={(event) => setLabel(event.target.value)} />
            </div>
            {problem && <div className="sm:col-span-2"><Alert tone="danger" title={problem} /></div>}
            <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
              <Button type="submit" variant="primary" disabled={busy}>Add account</Button><span className="text-sm text-text-muted">Each secret is shown once, straight afterwards.</span>
            </div>
          </div>
        </form>
      </Card>
    </section>
  );
}
