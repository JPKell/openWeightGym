import { apiFetch } from '@jpkell/auth-client';
import { Alert, Button, Card } from '@jpkell/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Labelled } from '../../components/Labelled';
import { Table, Td, Tr } from '../../components/Table';
import { TwoClickButton } from '../../components/TwoClickButton';
import { apiExample, membersOf, selectedOf, selectSaved, type FitModel, type Invalid, type Member, type Workspace } from './plan';

/** A saved load-out, the account's set holds, or why the node cannot keep sets now. */
export type Loadouts = {
  loadouts: { name: string; version: number; models: Member[]; undo?: unknown }[];
  leases: { id: string; name: string; version: number; models: (string | null)[]; state: string; seconds_left: number }[];
  why?: string;
};

/** What `preview` answers: every change the set would make, and whether it may be applied or requested. */
export type Review = {
  name: string; version: number; undo?: boolean; token: string; can_apply?: boolean; can_request?: boolean; errors?: string[];
  joint: { fits?: boolean; note?: string; leaves?: string[]; errors?: string[] };
  models: {
    name: string; warnings?: string[]; changes?: { field: string; before: unknown; after: unknown }[];
    effective?: { gpus?: number } & Record<string, unknown>; placement?: { state?: string; cards?: string[]; context?: number };
    artifacts?: { role: string; path: string; compatibility: string }[];
  }[];
};

const modelHref = (name: string, machine: string) => `/models/${encodeURIComponent(name)}?node=${encodeURIComponent(machine)}`;

/**
 * Named load-outs on the node: save the selection, select a saved set at its exact settings, preview it (every change
 * and warning), then apply its settings or apply, load and hold it for ten minutes, each after two clicks.
 */
export function Loadouts({ machine, workspace, loadouts, models, invalid, review, send, onSelect }: {
  machine: string; workspace: Workspace; loadouts: Loadouts; models: FitModel[]; invalid: Invalid; review: Review | null;
  send: (body: Record<string, unknown>) => Promise<boolean>; onSelect: (models: FitModel[], said: string) => void;
}) {
  const [name, setName] = useState('');
  const [replace, setReplace] = useState(false);
  const [example, setExample] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const chosen = selectedOf(models);
  const blocked = !workspace.available || !chosen.length || Object.keys(invalid).length > 0 || chosen.length > workspace.max_members
    || chosen.some((model) => model.fixed && !model.profile);
  const note = chosen.length > workspace.max_members ? `A named set supports up to ${workspace.max_members} models; reduce the selection before saving.`
    : Object.keys(invalid).length ? 'Correct context values before saving.' : 'Saving keeps exact contexts, placements and fixed profiles. It loads nothing.';
  const save = () => {
    const prior = loadouts.loadouts.find((one) => one.name === name.trim());
    void send({ do: 'save', name, models: membersOf(models), ...(replace && prior ? { version: prior.version } : {}) });
  };
  const showExample = (set: string) => { setExample(apiExample(machine, workspace.api_path, set)); dialog.current?.showModal(); };
  return (
    <>
      <section id="named-loadouts" aria-labelledby="named-loadouts-title">
        <Card title={<span id="named-loadouts-title">Named load-outs</span>}>
          <div className="flex flex-col gap-3">
            <p className="text-sm text-text-muted">Save this selection, then preview the complete change. Applying settings starts no inference. Requesting a set applies its reviewed settings and waits for every member to be ready, with a ten-minute renewable hold. Active work and ordinary holds stay protected.</p>
            {loadouts.why ? <p className="text-warning">{loadouts.why}</p> : (
              <>
                <form id="fit-save" aria-label={`Save selection on ${machine}`} className="grid items-end gap-3 sm:grid-cols-2"
                  onSubmit={(event) => { event.preventDefault(); if (!blocked && name.trim()) save(); }}>
                  <Labelled id="fit-name" label="Selection name">
                    <input id="fit-name" name="name" maxLength={80} required value={name} onChange={(event) => setName(event.target.value)}
                      className="rounded border border-border bg-surface px-3 py-2" />
                  </Labelled>
                  <div className="flex flex-col gap-2">
                    <label className="flex items-center gap-2 text-sm">
                      <input id="fit-replace" type="checkbox" checked={replace} onChange={(event) => setReplace(event.target.checked)} />
                      Replace this saved name
                    </label>
                    <Button type="submit" variant="secondary" value="save" disabled={blocked}>Save current selection</Button>
                  </div>
                  <p id="fit-selection-message" className="text-sm text-text-muted sm:col-span-2" role="status">{note}</p>
                </form>
                <Table id="fit-saved" label="Saved load-outs" head={['Name', 'Models / fixed context / cards', 'Actions']} empty="No saved load-outs.">
                  {loadouts.loadouts.map((saved) => (
                    <Tr key={saved.name} data-loadout-name={saved.name} data-version={String(saved.version)}>
                      <Td className="[overflow-wrap:anywhere]"><strong>{saved.name}</strong><small className="block text-text-muted">version {saved.version}</small></Td>
                      <Td>{saved.models.map((member, index) => (
                        <div key={index}>{member.name || `${member.label} · removed`} · {member.profile ? `fixed ${member.engine} profile` : member.context} · {member.cards.join(', ') || 'System RAM'}</div>
                      ))}</Td>
                      <Td>
                        <div className="flex flex-wrap gap-2">
                          <Button type="button" variant="secondary" data-loadout-edit="" onClick={() => {
                            const picked = selectSaved(models, saved.models);
                            setName(saved.name); setReplace(true);
                            onSelect(picked.models, picked.warnings.length ? picked.warnings.join('; ') : `Selected ${saved.name} at its exact saved settings. Nothing loaded.`);
                          }}>Select</Button>
                          <Button type="button" variant="secondary" onClick={() => void send({ do: 'preview', name: saved.name, version: saved.version })}>Preview</Button>
                          <Button type="button" variant="ghost" data-loadout-api={saved.name} onClick={() => showExample(saved.name)}>API example</Button>
                          {Boolean(saved.undo) && <Button type="button" variant="secondary" onClick={() => void send({ do: 'preview', undo: true, name: saved.name, version: saved.version })}>Preview undo</Button>}
                          <TwoClickButton label="Delete saved set" confirm="Are you sure? Delete saved set" variant="danger"
                            onConfirm={() => void send({ do: 'delete', name: saved.name, version: saved.version })} />
                        </div>
                      </Td>
                    </Tr>
                  ))}
                </Table>
                {loadouts.leases.length > 0 && (
                  <>
                    <h3 className="font-semibold">Your set holds</h3>
                    <Table label="Your load-out holds" head={['Set', 'State', 'Seconds left', 'Actions']} empty="">
                      {loadouts.leases.map((lease) => (
                        <Tr key={lease.id}>
                          <Td><strong>{lease.name}</strong><small className="block text-text-muted">version {lease.version} · {lease.models.filter(Boolean).join(', ')}</small></Td>
                          <Td>{lease.state}</Td><Td>{lease.seconds_left}</Td>
                          <Td><div className="flex flex-wrap gap-2">
                            {lease.state === 'ready' && <Button type="button" variant="secondary" onClick={() => void send({ do: 'renew', lease: lease.id })}>Renew 10 minutes</Button>}
                            <Button type="button" variant="secondary" onClick={() => void send({ do: 'release', lease: lease.id })}>Release set hold</Button>
                          </div></Td>
                        </Tr>
                      ))}
                    </Table>
                  </>
                )}
                <p className="text-sm text-text-muted">Deleting a saved selection leaves applied settings and existing holds in force. Set hold release preserves independent voice/manual holds. Saved definitions and guarded undo survive restart; runtime holds do not restart models.</p>
              </>
            )}
          </div>
        </Card>
      </section>
      {review && <ReviewCard review={review} machine={machine} send={send} />}
      <p className="text-sm text-text-muted">Named sets belong to {machine} and may combine LLM, audio and image models. Saving never starts inference.</p>
      <dialog id="fit-api" ref={dialog} aria-labelledby="fit-api-title" className="m-auto w-[min(900px,calc(100vw-2rem))] max-h-[90dvh] rounded border border-border bg-surface p-4 text-text backdrop:bg-black/50">
        <h2 id="fit-api-title" className="mb-2 font-semibold">Load this named set through the API</h2>
        <p className="text-sm">Review the saved set first, inspect its changes and warnings, then use the returned token to request all members. Successful requests return a ready lease for 600 seconds.</p>
        <pre className="my-3 whitespace-pre-wrap rounded border border-border bg-surface-sunken p-3 text-sm [overflow-wrap:anywhere]"><code id="fit-api-code">{example}</code></pre>
        <p className="text-sm text-text-muted">Use manage-models and load permission with access to every member. Add acknowledge:true only after reviewing warnings. Re-preview after a 409 conflict. Renew or release the returned lease through the same endpoint.</p>
        <Button type="button" variant="secondary" className="mt-3" onClick={() => dialog.current?.close()}>Close</Button>
      </dialog>
    </>
  );
}

/** Every change a reviewed set would make, with Apply (or Restore) and Apply, load and hold after two clicks. */
function ReviewCard({ review, machine, send }: { review: Review; machine: string; send: (body: Record<string, unknown>) => Promise<boolean> }) {
  const go = (action: string) => void send({ do: action, name: review.name, token: review.token, undo: Boolean(review.undo), acknowledge: true });
  return (
    <section id="loadout-review" aria-label="Load-out configuration preview">
      <Card title="Load-out configuration preview">
        <div className="flex flex-col gap-3">
          <h3 className="font-semibold">{review.name} · version {review.version}{review.undo ? ' · Undo' : ''}</h3>
          <p className="text-sm text-text-muted">Static checks and a scheduler snapshot. Real-model load, image and workload qualification remain pending. Review every change before applying.</p>
          {Boolean(review.errors?.length) && <Alert tone="danger" title="This set cannot be applied as it is."><ul>{review.errors?.map((error) => <li key={error}>{error}</li>)}</ul></Alert>}
          {review.joint.errors?.map((error) => <p key={error} className="text-warning">{error}</p>)}
          <p><strong>Joint placement:</strong> {review.joint.fits ? 'fits in this snapshot' : 'not ready to load as a set'}. {review.joint.note}
            {review.joint.leaves?.length ? ` Idle models that would leave: ${review.joint.leaves.join(', ')}.` : ''}</p>
          {review.models.map((member) => (
            <div key={member.name} className="flex flex-col gap-2">
              <h4 className="font-semibold"><a href={modelHref(member.name, machine)}>{member.name}</a></h4>
              {member.warnings?.map((warning) => <p key={warning} className="text-sm text-warning">{warning}</p>)}
              <Table label={`${member.name} load-out changes`} head={['Setting', 'Before', 'After']} empty="Configuration already matches." className="table-fixed min-w-[26rem]">
                {(member.changes ?? []).map((change) => (
                  <Tr key={change.field}>
                    <Td className="[overflow-wrap:anywhere]"><strong>{change.field}</strong></Td>
                    <Td className="[overflow-wrap:anywhere]"><code>{JSON.stringify(change.before)}</code></Td>
                    <Td className="[overflow-wrap:anywhere]"><code>{JSON.stringify(change.after)}</code></Td>
                  </Tr>
                ))}
              </Table>
              {member.effective && (
                <details>
                  <summary className="cursor-pointer text-sm">Files, effective flags and placement</summary>
                  <p className="text-sm">{member.placement?.state} · {member.placement?.cards?.join(', ') || (member.effective.gpus === 0 ? 'System RAM' : 'no devices admitted')} · {member.placement?.context ? `${member.placement.context} tokens` : 'fixed profile · no token context'}</p>
                  <pre className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{JSON.stringify(member.effective, null, 2)}</pre>
                  {member.artifacts?.map((item) => <p key={item.path} className="text-sm [overflow-wrap:anywhere]">{item.role}: {item.path} · {item.compatibility}</p>)}
                </details>
              )}
            </div>
          ))}
          {review.can_apply && (
            <div className="flex flex-wrap items-center gap-3">
              <p className="w-full text-sm text-text-muted">Review the changes and warnings, then click the action twice to confirm.</p>
              <TwoClickButton label={review.undo ? 'Restore settings' : 'Apply settings'} confirm={`Are you sure? ${review.undo ? 'Restore settings' : 'Apply settings'}`}
                onConfirm={() => go('apply')} />
              {review.can_request && <TwoClickButton label="Apply, load and hold 10 minutes" confirm="Are you sure? Apply, load and hold 10 minutes"
                variant="primary" onConfirm={() => go('request')} />}
            </div>
          )}
          <p className="text-sm text-text-muted">A rejected joint fit changes no settings. A native load failure leaves the complete applied configuration with guarded Undo, releases this attempt’s set holds, and may leave successfully loaded models idle for ordinary use.</p>
        </div>
      </Card>
    </section>
  );
}

/** What `GET /api/v1/dry-fit/roles` answers: each role's order and, for each way of asking, the pick and why. */
type Roles = { roles: { name: string; order: string[]; picks: Record<string, [string, string] | null> }[] };

/** What routing would pick with exactly the selected models loaded, asked again at each change of the selection. */
export function RolePreview({ machine, on }: { machine: string; on: string[] }) {
  const query = new URLSearchParams({ machine });
  on.forEach((name) => query.append('on', name));
  const found = useQuery({
    queryKey: ['dry-fit-roles', machine, on], placeholderData: keepPreviousData,
    queryFn: () => apiFetch<Roles>(`/api/v1/dry-fit/roles?${query}`),
  });
  const roles = found.data?.roles ?? [];
  if (!roles.length) return null;
  return (
    <Card title="Role preview">
      <div id="fit-roles" className="flex flex-col gap-2">
        <p className="text-sm text-text-muted">What each role would pick with the ticked models loaded and no others. A pick that is not ticked would be loaded then, with idle models pushed off its cards if it needs their room. Tick it to see whether it fits.</p>
        <div className="overflow-x-auto">
          <table aria-label="Role picks" className="w-full border-collapse text-sm">
            <thead><tr className="border-b border-border text-left"><th scope="col" className="px-2 py-2">Asked for as</th><th scope="col" className="px-2 py-2">Picks</th>
              <th scope="col" className="px-2 py-2">In this fit</th><th scope="col" className="px-2 py-2">Because</th></tr></thead>
            {roles.map((role) => (
              <tbody key={role.name}>
                <tr className="bg-surface-sunken"><th colSpan={4} scope="rowgroup" className="px-2 py-2 text-left font-normal">
                  <a href="/roles"><b>{role.name}</b></a> <small className="text-text-muted">in order: {role.order.length
                    ? role.order.map((name) => `${name}${on.includes(name) ? ' ✓' : ''}`).join(', ') : 'no model with a weight above 0'}</small>
                </th></tr>
                {Object.entries(role.picks).map(([asked, picked]) => (
                  <tr key={asked} className="border-b border-border" data-asked={asked}>
                    <td className="px-2 py-2"><code>{asked}</code></td>
                    {picked ? (
                      <>
                        <td className="px-2 py-2"><a href={modelHref(picked[0], machine)}>{picked[0]}</a></td>
                        <td className="px-2 py-2">{on.includes(picked[0]) ? 'loaded' : <span className="text-warning">has to be loaded</span>}</td>
                        <td className="px-2 py-2">{picked[1]}</td>
                      </>
                    ) : <td colSpan={3} className="px-2 py-2 text-danger">nothing: none of its models can answer you</td>}
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </div>
      </div>
    </Card>
  );
}
