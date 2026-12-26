import { Button, Card, Input, Switch, TextArea } from '@jpkell/ui';
import { useRef, useState } from 'react';
import { Labelled } from '../../components/Labelled';
import { NativeSelect } from '../../components/NativeSelect';
import type { UsersFound } from './api';
import { AbilityTicks, AppTicks, ModelTicks, Subheading } from './Parts';

/** An account's permissions, limits and tools as typed, saved together (`do=save`). */
export interface Policy {
  can: string[];
  fewer: boolean;
  model: string[];
  max_requests: string;
  max_sensitivity: string;
  priority: string;
  add_tools: string;
  remove_tools: string;
  app: string[];
}

/** What the account holds now, as its form shows it. */
export function policyOf(data: UsersFound): Policy {
  const own = data.user.own;
  return {
    can: data.ticks.filter((row) => row.ticked).map((row) => row.name),
    fewer: 'models' in own,
    model: own.models ?? [],
    max_requests: own.max_requests === undefined ? '' : String(own.max_requests),
    max_sensitivity: own.max_sensitivity ?? '',
    priority: own.priority ?? '',
    add_tools: (own.add_tools ?? []).join('\n'),
    remove_tools: (own.remove_tools ?? []).join('\n'),
    app: (data.sso.access ?? []).filter((app) => app.allowed).map((app) => app.client_id),
  };
}

const sorted = (policy: Policy) => JSON.stringify({ ...policy, can: [...policy.can].sort(), model: [...policy.model].sort(), app: [...policy.app].sort() });
/** Whether what is typed differs from what is kept. */
export const differs = (typed: Policy, kept: Policy) => sorted(typed) !== sorted(kept);

/** The Permissions and Limits & tools cards and the bar that saves them. */
export function PolicyForm({ data, policy, change, save, discard, busy, status }: {
  data: UsersFound; policy: Policy; change: (patch: Partial<Policy>) => void; save: () => void; discard: () => void;
  busy: boolean; status: { words: string; unsent: boolean };
}) {
  const [changedOnly, setChangedOnly] = useState(false);
  const saveButton = useRef<HTMLButtonElement>(null);
  const locked = Boolean(data.user.why_not);
  const group = data.group;
  const given = data.ticks.filter((row) => policy.can.includes(row.name) && !row.group).length;
  const taken = data.ticks.filter((row) => row.group && !policy.can.includes(row.name)).length;
  const fromGroup = data.ticks.filter((row) => row.group && policy.can.includes(row.name)).length;
  const shownTicks = changedOnly ? data.ticks.filter((row) => policy.can.includes(row.name) !== row.group) : data.ticks;
  const groupTools = group.tools ?? '*';
  const appsShown = Boolean(data.sso.on && data.sso.access);
  return (
    <form className="contents" onSubmit={(event) => { event.preventDefault(); save(); }} aria-label={`Permissions and limits of ${data.user.name}`}>
      <Card title="Permissions">
        <fieldset disabled={locked} id="account-permissions">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-3 text-sm"><span><strong>{fromGroup}</strong> from its group</span>
              <span className="text-success"><strong>{given}</strong> given</span><span className="text-danger"><strong>{taken}</strong> taken away</span></div>
            <Switch id="changed-only" label="Only what differs from the group" checked={changedOnly} onCheckedChange={setChangedOnly} />
          </div>
          {changedOnly && !shownTicks.length && <p className="text-sm text-text-muted">Nothing differs from the group. Untick an ability to take it away, or tick one to give it.</p>}
          <AbilityTicks ticks={shownTicks} ticked={policy.can} change={(can) => change({ can })} marks disabled={locked} />
          <details className="mt-3 text-sm">
            <summary className="cursor-pointer text-text-muted">How permissions combine</summary>
            <p className="mb-0 mt-2">What is ticked is what this account may do; <strong>group</strong> marks what its group gives it. A tick that differs from the group is kept as its own,
              and marked once saved. A greyed one you may not do yourself, so it is not yours to hand out. <code>superuser</code> stands for all the others, except those for a program’s own key: untick it to choose them one by one.</p>
          </details>
          {appsShown && (
            <>
              <Subheading>Single sign-on apps</Subheading>
              <p className="mt-0 text-sm text-text-muted">Apps it may sign in to. <strong>group</strong> marks those its group may; a tick that differs is kept as its own.</p>
              <AppTicks apps={data.sso.access ?? []} allowed={policy.app} change={(app) => change({ app })} marks disabled={locked} />
            </>
          )}
        </fieldset>
      </Card>
      <Card title="Limits & tools">
        <fieldset disabled={locked} id="account-limits">
          <p className="mt-0 text-sm text-text-muted">Limits only narrow what the group allows; priority and the highest level of work can go either way. Left empty, the group’s hold.</p>
          <Subheading>Limits and priority</Subheading>
          <div className="mb-3 grid gap-3 sm:grid-cols-2">
            <Labelled id="max_requests" label={<>Requests at once <small className="font-normal text-text-muted">in line or being answered</small></>}>
              <Input id="max_requests" type="number" min={1} value={policy.max_requests} onChange={(event) => change({ max_requests: event.target.value })}
                placeholder={`as its group${group.max_requests ? ` · ${group.max_requests}` : ''}`} />
            </Labelled>
            <Labelled id="max_sensitivity" label="Highest level of work">
              <NativeSelect id="max_sensitivity" value={policy.max_sensitivity} onChange={(event) => change({ max_sensitivity: event.target.value })}
                choices={[{ value: '', label: `as its group${group.max_sensitivity ? ` · ${group.max_sensitivity}` : ''}` }, ...data.levels.map((level) => ({ value: level, label: level }))]} />
            </Labelled>
            <Labelled id="priority" label={<>Priority <small className="font-normal text-text-muted">who goes first in line</small></>}>
              <NativeSelect id="priority" value={policy.priority} onChange={(event) => change({ priority: event.target.value })}
                choices={[{ value: '', label: `as its group${group.priority ? ` · ${group.priority}` : ''}` }, ...['high', 'normal', 'low'].map((one) => ({ value: one, label: one }))]} />
            </Labelled>
          </div>
          <Switch id="fewer" label="Only the models ticked here, of those its group allows" checked={policy.fewer} onCheckedChange={(fewer) => change({ fewer })} />
          <div className="mt-2"><ModelTicks models={data.models} chosen={policy.model} change={(model) => change({ model })} disabled={locked} /></div>
          <Subheading>Tools of its own</Subheading>
          <p className="mt-0 text-sm text-text-muted">Its group is shown {groupTools === '*' ? 'every tool' : <code>{(groupTools as string[]).join(', ')}</code>}.
            {' '}Tools listed here are shown to this account as well, or hidden from it, one to a line; <code>*</code> stands for anything.
            A group shown every tool has none to add. A tool above the account's level stays hidden either way.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Labelled id="add_tools" label="Also shown"><TextArea id="add_tools" rows={3} className="font-mono" value={policy.add_tools} onChange={(event) => change({ add_tools: event.target.value })} /></Labelled>
            <Labelled id="remove_tools" label="Hidden"><TextArea id="remove_tools" rows={3} className="font-mono" value={policy.remove_tools} onChange={(event) => change({ remove_tools: event.target.value })} /></Labelled>
          </div>
        </fieldset>
      </Card>
      <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-surface-raised p-3 shadow-sm xl:col-span-2">
        <span className="text-sm text-text-muted" role="status" aria-live="polite" data-draft-status>{status.words}</span>
        <div className="flex gap-2">
          {status.unsent && <Button onClick={() => { discard(); saveButton.current?.focus(); }} disabled={busy}>Discard</Button>}
          <Button ref={saveButton} type="submit" variant="primary" disabled={busy || locked}>Save {data.user.name}</Button>
        </div>
      </div>
    </form>
  );
}
