import { ApiError } from '@jpkell/auth-client';
import { Alert, Button, Card, Input, PageHeader, Skeleton, StatTile, Switch, TextArea } from '@jpkell/ui';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { shellQuery } from '../api';
import { ButtonLink } from '../components/links';
import { Labelled } from '../components/Labelled';
import { NativeSelect } from '../components/NativeSelect';
import { TwoClickButton } from '../components/TwoClickButton';
import { keepInAddress, useAddressState } from '../hooks/address';
import { SettingField } from './settings/SettingField';
import { addGroup, changedFields, changeGroup, count, draftStatus, groupShown, groupsQuery, type GroupChoice, type GroupsFound } from './users/api';
import { AbilityTicks, ActivityTrend, AppTicks, DirectoryLink, Initials, ModelTicks, StateBadge, Subheading, useEscape } from './users/Parts';

const failure = (error: unknown) => (error instanceof ApiError ? error.message : 'The accounts service did not answer. Try again.');
const nameIn = (path: string) => decodeURIComponent(/^\/groups\/([^/]+)\/?$/.exec(path)?.[1] ?? '');
const NUMBERS = ['max_requests', 'max_hosted_spend', 'max_lock', 'max_hold', 'session_hours', 'offline_days'] as const;
type Shown = NonNullable<GroupsFound['group']>;

/** A group's settings as its page shows them, saved together (`do=save`), with the `revision` they were typed over. */
interface GroupPolicy {
  can: string[]; every: boolean; model: string[]; priority: string; max_sensitivity: string; second_step: boolean;
  numbers: Record<(typeof NUMBERS)[number], string>; every_tool: boolean; tools: string; limits: Record<string, string>; app: string[];
  revision: string;
}

function policyOf(group: Shown): GroupPolicy {
  const numbers = Object.fromEntries(NUMBERS.map((key) => [key, group[key] === undefined || group[key] === null ? (key === 'max_hold' ? '120' : '') : String(group[key])]));
  return {
    can: group.ticks.filter((row) => row.ticked).map((row) => row.name),
    every: group.models === '*',
    model: Array.isArray(group.models) ? group.models : [],
    priority: group.priority || 'normal',
    max_sensitivity: group.max_sensitivity ?? '',
    second_step: Boolean(group.second_step),
    numbers: numbers as GroupPolicy['numbers'],
    every_tool: (group.tools ?? '*') === '*',
    tools: Array.isArray(group.tools) ? group.tools.join('\n') : '',
    limits: Object.fromEntries(group.limits_rows.map((row) => [row.name, row.value])),
    app: (group.apps ?? []).filter((app) => app.allowed).map((app) => app.client_id),
    revision: group.revision,
  };
}

const plain = ({ revision: _, ...rest }: GroupPolicy) => JSON.stringify({ ...rest, can: [...rest.can].sort(), model: [...rest.model].sort(), app: [...rest.app].sort() });

/**
 * Groups (Administration → Groups): the directory of groups beside the chosen one, at `/groups` (the first) and
 * `/groups/NAME`, laid out as Users is. A group's permissions, limits, content limits, models and tools are typed
 * together and saved with Save; what is typed stays with each group while another is chosen. A save over a change
 * made elsewhere since the page read the group is refused, and what was typed stays to be saved again.
 */
export function Groups() {
  const [name, setName] = useState(() => nameIn(location.pathname));
  const [said] = useAddressState('said');
  const queryClient = useQueryClient();
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const found = useQuery({ ...groupsQuery(name), placeholderData: keepPreviousData });
  const [drafts, setDrafts] = useState<Record<string, GroupPolicy>>({});
  const [search, setSearch] = useAddressState('find');
  const [filter, setFilter] = useAddressState('show', 'all');
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState<{ text: string; failed: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [moveTo, setMoveTo] = useState('');
  const toggle = useRef<HTMLButtonElement>(null);
  const closeAdd = () => { setAdding(false); toggle.current?.focus(); };

  useEffect(() => {
    const moved = () => setName(nameIn(location.pathname));
    addEventListener('popstate', moved);
    return () => removeEventListener('popstate', moved);
  }, []);

  const data = found.data;
  const group = data?.group ?? null;
  const choose = (next: string, push = true) => {
    setNotice(null); setMoveTo('');
    keepInAddress({ said: null, failed: null });
    const address = `${next ? `/groups/${encodeURIComponent(next)}` : '/groups'}${location.search}`;
    if (push && location.pathname + location.search !== address) history.pushState(null, '', address);
    else history.replaceState(null, '', address);
    setName(next);
  };
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['groups'] });
  const kept = group ? policyOf(group) : null;
  const typed = group ? drafts[group.name] ?? kept : null;
  const change = (patch: Partial<GroupPolicy>) => {
    if (!group || !kept || !typed) return;
    const next = { ...typed, ...patch };
    setDrafts(({ [group.name]: _, ...rest }) => (plain(next) !== plain(kept) ? { ...rest, [group.name]: next } : rest));
  };

  const act = async (json: Record<string, unknown>) => {
    if (!group) return;
    setBusy(true);
    try {
      const done = await changeGroup(group.name, json);
      setNotice({ text: done.said, failed: false });
      if (done.name === null) { setDrafts(({ [group.name]: _, ...rest }) => rest); choose('', false); }
      await refresh();
    } catch (error) { setNotice({ text: failure(error), failed: true }); } finally { setBusy(false); }
  };

  const save = async () => {
    if (!group || !typed) return;
    const sent = typed;
    setBusy(true);
    try {
      const done = await changeGroup(group.name, {
        do: 'save', revision: sent.revision, can: sent.can, every: sent.every, model: sent.model, priority: sent.priority,
        max_sensitivity: sent.max_sensitivity, second_step: sent.second_step, ...sent.numbers, every_tool: sent.every_tool, tools: sent.tools,
        limits: sent.limits, ...(group.apps ? { apps_listed: true, app: sent.app } : {}),
      });
      setDrafts(({ [group.name]: now, ...rest }) => (now && now !== sent ? { ...rest, [group.name]: now } : rest));
      setNotice({ text: done.said, failed: false });
      await refresh();
    } catch (error) {
      setNotice({ text: failure(error), failed: true });
      if (error instanceof ApiError && error.status === 409) {
        // What was typed stays, now over the latest settings, so that saving again is a choice made knowing of the other change.
        const latest = await queryClient.fetchQuery(groupsQuery(group.name));
        if (latest.group) setDrafts((before) => ({ ...before, [group.name]: { ...sent, revision: latest.group!.revision } }));
      }
    } finally { setBusy(false); }
  };

  const groups = data?.groups ?? [];
  const shown = groups.filter((one) => groupShown(one, filter, search));
  const locked = groups.filter((one) => one.state === 'read-only').length;
  const message = notice ?? (said ? { text: said, failed: false } : null);

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-4">
      <PageHeader title="Groups" actions={(
        <div className="flex gap-2">
          {data?.may.users && <ButtonLink href="/users">Users</ButtonLink>}
          {data?.may.add && <Button ref={toggle} variant="primary" aria-expanded={adding} aria-controls="add-group" onClick={() => setAdding((open) => !open)}>+ Add group</Button>}
        </div>
      )} />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4" role="group" aria-label="Groups summary">
        <StatTile label="Groups" value={data ? String(groups.length) : '—'} />
        <StatTile label="Members in all" value={data ? String(groups.reduce((sum, one) => sum + one.members.length, 0)) : '—'} />
        <StatTile label="With superuser" value={data ? String(groups.filter((one) => one.superuser).length) : '—'} />
        {locked > 0 && <StatTile label="Read only to you" value={String(locked)} />}
      </div>
      {message && (
        <Alert tone={message.failed ? 'danger' : 'success'} title={message.text}
          action={<Button variant="ghost" onClick={() => { setNotice(null); keepInAddress({ said: null }); }}>Dismiss</Button>} />
      )}
      {adding && data?.may.add && (
        <AddGroup close={closeAdd} added={(made, text) => { setAdding(false); choose(made); setNotice({ text, failed: false }); void refresh(); }} />
      )}
      {found.isError && <Alert tone="danger" title={failure(found.error)} />}
      {found.isPending && <Skeleton lines={8} />}
      {data && !group && <Card title="No groups yet"><p className="m-0 text-text-muted">Add group to give accounts permissions and limits together.</p></Card>}
      {data && group && typed && (
        <div className="grid gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
          <aside aria-label="Groups" className="flex min-w-0 flex-col gap-2">
            <label htmlFor="group-search" className="sr-only">Find a group</label>
            <Input id="group-search" type="search" placeholder="Find a group or member…" autoComplete="off" autoCapitalize="none" spellCheck={false}
              value={search} onChange={(event) => setSearch(event.target.value)} />
            <NativeSelect id="group-filter" aria-label="Show groups" value={filter} onChange={(event) => setFilter(event.target.value)}
              choices={[['all', 'All groups'], ['members', 'With members'], ['empty', 'Without members'], ['superuser', 'Superuser'], ['editable', 'You may change'], ['read-only', 'Read only'], ['second-step', 'Needs an authenticator']]
                .map(([value, label]) => ({ value, label }))} />
            <div className="flex justify-between px-2 text-xs font-semibold uppercase text-text-muted">Groups <span role="status" aria-live="polite">{shown.length}</span></div>
            <nav aria-label="Group directory" className="flex flex-col gap-1">
              {shown.map((one) => <GroupLink key={one.name} group={one} current={one.name === group.name} unsent={Boolean(drafts[one.name])} choose={() => choose(one.name)} />)}
            </nav>
            {!shown.length && <p className="px-2 text-sm text-text-muted">No matching groups. Clear the search or choose All groups.</p>}
            <p className="px-2 text-sm text-text-muted">Choose a group to manage it. Unsaved changes stay with each group while you switch.</p>
          </aside>
          <section aria-label="Selected group" className="flex min-w-0 flex-col gap-4" key={group.name}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-3">
                <Initials text={group.name.replace(/[^a-z0-9]/g, '').slice(0, 2).toUpperCase() || '?'} kind="group" large />
                <div className="min-w-0"><h2 id="selected-group" className="m-0 break-words text-xl font-semibold">{group.name}</h2>
                  <span className="text-sm text-text-muted">{count(group.members.length, 'member')} · {group.superuser ? 'superuser' : count(group.can.length, 'ability', 'abilities')}</span></div>
                <StateBadge state={group.state} />
              </div>
              <span className="text-sm text-text-muted">{group.priority || 'normal'} priority · up to {group.max_sensitivity || 'every level'}{group.second_step ? ' · authenticator needed' : ''}</span>
            </div>
            {group.why_not && <Alert tone="info" title={group.why_not} />}
            <div className="grid gap-4 xl:grid-cols-2">
              <Card title="Overview">
                <p className="mt-0 text-sm text-text-muted">What the group allows its members. The full report is on Usage.</p>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4" role="group" aria-label="Group overview">
                  <StatTile label="Members" value={String(group.members.length)} unit={!group.members.length ? 'nobody yet' : group.members.length === 1 ? 'account' : 'accounts'} />
                  <StatTile label="Abilities" value={group.superuser ? 'All' : String(group.can.length)} unit={group.superuser ? 'superuser' : 'ticked'} />
                  <StatTile label="Models" value={group.models === '*' ? 'All' : String(group.models.length)} unit={group.models === '*' ? 'also those added later' : 'chosen'} />
                  <StatTile label="At once" value={group.max_requests ? String(group.max_requests) : '∞'} unit={group.max_requests ? 'requests a member' : 'no limit'} />
                </div>
                {group.activity && <ActivityTrend activity={group.activity} />}
                {data.may.log && <div className="mt-2 flex justify-end text-sm"><a href={`/usage?group=${encodeURIComponent(group.name)}`}>Open in Usage</a></div>}
              </Card>
              <Card title="Members">
                <p className="mt-0 text-sm text-text-muted">Each takes the group’s permissions and limits, and may be given or refused more on their own page.</p>
                <ul className="m-0 flex list-none flex-col gap-2 p-0" id="group-members">
                  {group.members.map((member) => (
                    <li key={member.name} className="flex items-center gap-2">
                      {member.kind && <Initials text={member.initials ?? '?'} kind={member.kind} />}
                      <span className="min-w-0 flex-1">{data.may.users ? <a href={`/users/${encodeURIComponent(member.name)}`}>{member.name}</a> : member.name}
                        {member.kind && <small className="block text-text-muted">{member.kind}{member.custom ? ' · differs from the group' : ''}</small>}</span>
                      {member.state && <StateBadge state={member.state} />}
                    </li>
                  ))}
                  {!group.members.length && <li className="text-sm text-text-muted">This group has no members.</li>}
                </ul>
                <fieldset className="mt-4 rounded-md border border-danger/40 p-3" disabled={Boolean(group.why_not)}>
                  <legend className="px-1 text-sm font-semibold">Remove the group</legend>
                  {group.members.length ? (
                    <>
                      <p className="mt-0 text-sm text-text-muted">Only a group without members can be removed. Move them all to another group first.</p>
                      <form className="mb-2 flex gap-2" onSubmit={(event) => { event.preventDefault(); void act({ do: 'move-members', group: moveTo }); }}>
                        <label htmlFor="move-group" className="sr-only">Move all members to</label>
                        <NativeSelect id="move-group" required value={moveTo} onChange={(event) => setMoveTo(event.target.value)}
                          choices={[{ value: '', label: 'Move all members to…' }, ...groups.filter((other) => other.name !== group.name).map((other) => ({ value: other.name, label: other.name }))]} />
                        <Button type="submit" disabled={busy || !moveTo}>Move</Button>
                      </form>
                    </>
                  ) : <p className="mt-0 text-sm text-text-muted">Nobody is in it, so nothing else changes.</p>}
                  <TwoClickButton label="Remove" confirm={`Remove ${group.name}?`} variant="danger" disabled={busy || Boolean(group.why_not)} onConfirm={() => void act({ do: 'remove' })} />
                </fieldset>
              </Card>
              <GroupForm group={group} levels={data.levels} policy={typed} change={change} save={() => void save()} busy={busy} preferences={preferences}
                status={{ unsent: Boolean(drafts[group.name]), words: draftStatus(kept ? changedFields(typed, kept) : 0, Object.keys(drafts).filter((one) => one !== group.name).length, 'group') }}
                discard={() => setDrafts(({ [group.name]: _, ...rest }) => rest)} />
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

function GroupLink({ group, current, unsent, choose }: { group: GroupChoice; current: boolean; unsent: boolean; choose: () => void }) {
  const abilities = group.superuser ? 'superuser' : count(group.can.length, 'ability', 'abilities');
  const members = count(group.members.length, 'member');
  return (
    <DirectoryLink href={`/groups/${encodeURIComponent(group.name)}`} current={current} title={group.name} kind="group"
      initials={group.name.replace(/[^a-z0-9]/g, '').slice(0, 2).toUpperCase() || '?'} unsent={unsent} choose={choose}
      sub={`${members} · ${abilities}${group.state === 'read-only' ? ' · read only' : ''}`}
      label={`${group.name} · ${members} · ${abilities}${group.state === 'read-only' ? ' · read only' : ''}`}
      data={{ 'data-group-choice': group.name, 'data-group-filters': group.filters.join(' ') }} />
  );
}

/** What members may do, their limits, content limits, and models and tools: saved together. */
function GroupForm({ group, levels, policy, change, save, discard, busy, status, preferences }: {
  group: Shown; levels: string[]; policy: GroupPolicy; change: (patch: Partial<GroupPolicy>) => void; save: () => void; discard: () => void;
  busy: boolean; status: { words: string; unsent: boolean }; preferences: Parameters<typeof SettingField>[0]['preferences'];
}) {
  const saveButton = useRef<HTMLButtonElement>(null);
  const locked = Boolean(group.why_not);
  const greyed = group.ticks.filter((row) => row.greyed).length;
  const number = (key: (typeof NUMBERS)[number], label: ReactNode, more: Record<string, unknown>) => (
    <Labelled id={key} label={label}>
      <Input id={key} type="number" value={policy.numbers[key]} onChange={(event) => change({ numbers: { ...policy.numbers, [key]: event.target.value } })} {...more} />
    </Labelled>
  );
  const limitDrafts = Object.fromEntries(Object.entries(policy.limits).map(([name, value]) => [`weightroom:${name}`, value]));
  return (
    <form className="contents" onSubmit={(event: FormEvent) => { event.preventDefault(); save(); }} aria-label={`Settings of ${group.name}`}>
      <Card title="What members may do">
        <fieldset disabled={locked} id="group-permissions">
          <div className="mb-3 flex flex-wrap gap-3 text-sm"><span><strong>{policy.can.length}</strong> of {group.ticks.length} ticked</span>
            {greyed > 0 && <span><strong>{greyed}</strong> not yours to give</span>}</div>
          <AbilityTicks ticks={group.ticks} ticked={policy.can} change={(can) => change({ can })} disabled={locked} />
          <details className="mt-3 text-sm">
            <summary className="cursor-pointer text-text-muted">How permissions work</summary>
            <p className="mb-0 mt-2">What is ticked is what every member may do, unless their own page gives or takes away more. A greyed one you may not do yourself,
              so it is not yours to hand out. <code>superuser</code> stands for all the others, except those for a program’s own key: untick it to choose them one by one.</p>
          </details>
          {group.apps && (
            <>
              <Subheading>Single sign-on apps</Subheading>
              <p className="mt-0 text-sm text-text-muted">Apps members may sign in to, unless a member’s own page gives or takes one away.</p>
              <AppTicks apps={group.apps} allowed={policy.app} change={(app) => change({ app })} disabled={locked} />
            </>
          )}
        </fieldset>
      </Card>
      <Card title="Limits and signing in">
        <fieldset disabled={locked} id="group-limits">
          <p className="mt-0 text-sm text-text-muted">For each member. An account can be held to less on its own page.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Labelled id="priority" label={<>Priority <small className="font-normal text-text-muted">unless a request asks</small></>}>
              <NativeSelect id="priority" value={policy.priority} onChange={(event) => change({ priority: event.target.value })} choices={['high', 'normal', 'low'].map((one) => ({ value: one, label: one }))} />
            </Labelled>
            <Labelled id="max_sensitivity" label="Highest level of work">
              <NativeSelect id="max_sensitivity" value={policy.max_sensitivity} onChange={(event) => change({ max_sensitivity: event.target.value })}
                choices={(levels.includes(policy.max_sensitivity) ? levels : [policy.max_sensitivity, ...levels]).map((level) => ({ value: level, label: level || 'not set' }))} />
            </Labelled>
            {number('max_requests', <>Requests at once <small className="font-normal text-text-muted">0 none</small></>, { min: 0 })}
            {number('max_hosted_spend', <>Hosted spend <small className="font-normal text-text-muted">$ a day · 0 none</small></>, { min: 0, step: 'any' })}
            {number('max_lock', 'Longest lock', { min: 0, step: 'any' })}
            {number('max_hold', 'Longest model hold', { min: 1, max: 86400 })}
            {number('session_hours', <>Signed-in session <small className="font-normal text-text-muted">hours</small></>, { min: 0, max: 8760, step: 'any' })}
            {number('offline_days', <>Offline grants <small className="font-normal text-text-muted">days, 0 disables</small></>, { min: 0, max: 36500 })}
            <div className="flex items-end sm:col-span-2">
              <Switch id="second_step" label="Signing in also needs an authenticator code" checked={policy.second_step} onCheckedChange={(second_step) => change({ second_step })} />
            </div>
          </div>
        </fieldset>
      </Card>
      <Card title="Uploads and content limits">
        <fieldset disabled={locked} id="group-content-limits">
          <p className="mt-0 text-sm text-text-muted">Leave blank to inherit the live global limit. Overrides apply to new work immediately. Superuser groups are exempt from the fixed ceilings.</p>
          <div className="grid gap-x-6 md:grid-cols-2">
            {group.limits_rows.map((row) => (
              <SettingField key={row.name} row={row} drafts={limitDrafts} preferences={preferences} reverting={busy} hidden={false} onRevert={() => undefined}
                onChange={(_key, value) => change({ limits: { ...policy.limits, [row.name]: String(value) } })} />
            ))}
          </div>
          <p className="mb-0 mt-3 text-sm text-text-muted"><a href="/settings/limits">Global upload and content limits</a>. Lowering a limit preserves existing content.</p>
        </fieldset>
      </Card>
      <Card title="Models and tools">
        <fieldset disabled={locked} id="group-models">
          <Switch id="every" label={<>Every model, also those added later <small className="text-text-muted">off, only the ones ticked below</small></>} checked={policy.every} onCheckedChange={(every) => change({ every })} />
          <div className="mt-2">{!policy.every && <ModelTicks models={group.models_offered} chosen={policy.model} change={(model) => change({ model })} disabled={locked} />}</div>
          <Subheading>Tools members are shown</Subheading>
          <p className="mt-0 text-sm text-text-muted">Tools, by the name a harness sees, one to a line. <code>*</code> stands for anything: <code>nas__*</code> is every tool of the server <code>nas</code>.
            {' '}A tool is also hidden from anyone whose level is below its own.</p>
          <Switch id="every_tool" label={<>Every tool, also those added later <small className="text-text-muted">off, only those listed below</small></>} checked={policy.every_tool} onCheckedChange={(every_tool) => change({ every_tool })} />
          {!policy.every_tool && (
            <div className="mt-2">
              <label htmlFor="tools" className="sr-only">Tools</label>
              <TextArea id="tools" rows={3} className="font-mono" placeholder={'nas__*\nfiles__read_file'} value={policy.tools} onChange={(event) => change({ tools: event.target.value })} />
            </div>
          )}
        </fieldset>
      </Card>
      <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-surface-raised p-3 shadow-sm xl:col-span-2">
        <span className="text-sm text-text-muted" role="status" aria-live="polite" data-draft-status>{status.words}</span>
        <div className="flex gap-2">
          {status.unsent && <Button onClick={() => { discard(); saveButton.current?.focus(); }} disabled={busy}>Discard</Button>}
          <Button ref={saveButton} type="submit" variant="primary" disabled={busy || locked}>Save {group.name}</Button>
        </div>
      </div>
    </form>
  );
}

function AddGroup({ close, added }: { close: () => void; added: (name: string, said: string) => void }) {
  const [name, setName] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => { first.current?.focus(); }, []);
  useEscape(close);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true); setProblem('');
    try { const made = await addGroup(name.trim()); added(made.name ?? name.trim(), made.said); } catch (error) { setProblem(failure(error)); } finally { setBusy(false); }
  };
  return (
    <section id="add-group" aria-label="Add group">
      <Card title="Add group" actions={<Button variant="ghost" onClick={close}>Close</Button>}>
        <p className="mt-0 text-sm text-text-muted">A new group allows nothing. Tick what its members may do on its page, which comes next, and save.</p>
        <form onSubmit={(event) => void submit(event)} className="flex flex-wrap items-end gap-3">
          <Labelled id="add-group-name" label="Name" className="min-w-64 flex-1">
            <Input ref={first} id="add-group-name" maxLength={64} autoCapitalize="none" spellCheck={false} autoComplete="off" required aria-describedby="add-group-name-hint"
              value={name} onChange={(event) => setName(event.target.value)} />
            <small id="add-group-name-hint" className="text-text-muted">Lowercase letters, digits, dot, dash or underscore.</small>
          </Labelled>
          <Button type="submit" variant="primary" disabled={busy}>Add group</Button>
          {problem && <div className="w-full"><Alert tone="danger" title={problem} /></div>}
        </form>
      </Card>
    </section>
  );
}
