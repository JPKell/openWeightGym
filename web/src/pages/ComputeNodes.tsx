import { ApiError } from '@jpkell/auth-client';
import { Alert, Badge, Button, Card, Input, PageHeader, Skeleton, StatTile } from '@jpkell/ui';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { shellQuery } from '../api';
import { DisclosureCard } from '../components/DisclosureCard';
import { NativeSelect } from '../components/NativeSelect';
import { TwoClickSubmit } from '../components/TwoClickSubmit';
import { keepInAddress, useAddressState } from '../hooks/address';
import { formatInstant } from '../time';
import { computeNodesQuery, inFilter, pair, statusOf, type NodeChoice } from './compute-nodes/api';
import { Avatar, failure, Gpus, LIVE, Lifecycle, OutcomeText, Runtimes, type Outcome, type PanelProps } from './compute-nodes/Panels';
import { dirty, draftKey, saveBody, saveProgram, type Drafts, type SettingsSection, type Value } from './settings/api';
import { SettingField } from './settings/SettingField';
import { copyText } from '../clipboard';

const TONE: Record<string, 'success' | 'warning' | 'danger' | 'neutral'> = { available: 'success', disabled: 'warning', retired: 'neutral', 'not reachable': 'danger', 'not answering': 'danger' };

/**
 * Compute nodes (Settings → Platform → Compute nodes): the node navigator beside the chosen node's controls — GPUs
 * and host RAM, its own settings, inference runtimes, the machine key and lifecycle — and pairing a new node.
 * The node is kept in the address; what has been typed for a node stays in this page's memory while another is
 * chosen, until it is saved or the page is left.
 */
export function ComputeNodes() {
  const [machine, setMachine] = useAddressState('machine');
  const [said] = useAddressState('said');
  const [failed] = useAddressState('failed');
  const queryClient = useQueryClient();
  const shell = useQuery(shellQuery(location.pathname)).data;
  const preferences = shell?.preferences ?? {};
  const found = useQuery({ ...computeNodesQuery(machine), placeholderData: keepPreviousData });
  const [allDrafts, setAllDrafts] = useState<Record<string, Drafts>>({});
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [pairing, setPairing] = useState<{ code: string; expires: string | null; command: string } | null>(null);
  const [pairingOpen, setPairingOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const closePairing = () => { setPairingOpen(false); toggle.current?.focus(); };
  // Escape closes the pairing card, as the Jinja page's did, and gives focus back to its button.
  useEffect(() => {
    if (!pairingOpen) return undefined;
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') { setPairingOpen(false); toggle.current?.focus(); } };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [pairingOpen]);
  const [pairingError, setPairingError] = useState('');
  const [notice, setNotice] = useState<{ text: string; failed: boolean } | null>(null);
  const data = found.data;
  const chosen = data?.nodes.find((node) => node.name === data.machine);
  const drafts = allDrafts[data?.machine ?? ''] ?? {};
  const unsent = (name: string) => Object.keys(allDrafts[name] ?? {}).length > 0;
  const shown = (data?.nodes ?? []).filter((node) => inFilter(node, filter)
    && `${node.name} ${node.hostname}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
  const panel: PanelProps = {
    machine: data?.machine ?? '',
    drafts,
    preferences,
    offline: Boolean(shell?.unavailable_nodes.some((node) => node.name === data?.machine)),
    change: (key: string, value: Value) => setAllDrafts((before) => ({ ...before, [data!.machine]: { ...(before[data!.machine] ?? {}), [key]: value } })),
    forget: (keys: string[], sent?: Drafts) => setAllDrafts((before) => ({ ...before, [data!.machine]: Object.fromEntries(Object.entries(before[data!.machine] ?? {})
      .filter(([key, value]) => !keys.includes(key) || (sent !== undefined && sent[key] !== value))) })),
    saved: () => Promise.all([queryClient.invalidateQueries({ queryKey: ['compute-nodes'] }), queryClient.invalidateQueries({ queryKey: ['shell'] })]),
  };
  const makeCode = async () => {
    setPairingError('');
    try { setPairing(await pair()); } catch (error) { setPairingError(failure(error, 'No pairing code could be made. Try again.')); }
  };
  const available = (data?.nodes ?? []).filter((node) => node.state === 'ready' && node.lifecycle === 'active').length;
  const message = notice ?? (said ? { text: said, failed: failed === '1' } : null);

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-4">
      <PageHeader title="Compute nodes" actions={data?.may_pair ? (
        <Button ref={toggle} variant="primary" aria-expanded={pairingOpen} aria-controls="add-node" onClick={() => setPairingOpen((open) => !open)}>+ Add compute node</Button>
      ) : undefined} />
      <div className="grid grid-cols-2 gap-3 sm:max-w-lg" aria-label="Fleet summary" role="group">
        <StatTile label="Nodes" value={data ? String(data.nodes.length) : '—'} />
        <StatTile label="Available for new work" value={data ? String(available) : '—'} />
      </div>
      {message && (
        <Alert tone={message.failed ? 'danger' : 'success'} title={message.text}
          action={<Button variant="ghost" onClick={() => { setNotice(null); keepInAddress({ said: null, failed: null }); }}>Dismiss</Button>} />
      )}
      {data?.may_pair && pairingOpen && (
        <section id="add-node" aria-label="Add a compute node">
          <Card title="Add a compute node" actions={<Button variant="ghost" onClick={closePairing}>Close</Button>}>
          <div className="grid gap-4 md:grid-cols-[1fr_2fr]">
            <div><strong>Connect a new machine</strong><p className="mb-0 text-sm text-text-muted">Install openWeightGym with a one-time pairing code. The installer registers this node and restarts the gateway to use it.</p></div>
            <div className="min-w-0">
              {pairing && (
                <>
                  <p className="mb-2 text-sm">On the GPU machine, run:</p>
                  <div className="mb-2 flex items-start gap-2"><pre className="m-0 min-w-0 flex-1 whitespace-pre-wrap break-all rounded-md bg-surface-sunken p-2"><code id="pairing-command">{pairing.command}</code></pre>
                    <Button onClick={() => void copyText(pairing.command)}>Copy</Button></div>
                  <p className="text-sm text-text-muted">Code <strong>{pairing.code}</strong> works once{pairing.expires ? `, until ${formatInstant(pairing.expires, preferences)}` : ''}.</p>
                </>
              )}
              {pairingError && <Alert tone="danger" title={pairingError} />}
              <Button variant={pairing ? 'secondary' : 'primary'} onClick={() => void makeCode()}>{pairing ? 'Make a new pairing code' : 'Make a pairing code'}</Button>
            </div>
          </div>
        </Card></section>
      )}
      {found.isError && <Alert tone="danger" title={found.error instanceof ApiError ? found.error.message : 'Compute nodes could not be loaded. Try again.'} />}
      {found.isPending && <Skeleton lines={8} />}
      {data && !data.nodes.length && (
        <Card title="No compute nodes yet"><p className="m-0 text-text-muted">{data.may_pair ? 'Use Add compute node to connect your first machine.' : 'Ask a superuser to pair or configure a compute node.'}</p></Card>
      )}
      {data && chosen && (
        <div className="grid gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
          <aside aria-label="Compute node directory" className="flex min-w-0 flex-col gap-2">
            <div className="flex flex-col gap-2">
              <label htmlFor="node-search" className="sr-only">Find a node</label>
              <Input id="node-search" type="search" placeholder="Find a node…" autoComplete="off" value={search} onChange={(event) => setSearch(event.target.value)} />
              <NativeSelect id="node-filter" aria-label="Filter nodes by status" value={filter} onChange={(event) => setFilter(event.target.value)}
                choices={[{ value: 'all', label: 'All nodes' }, { value: 'available', label: 'Available' }, { value: 'attention', label: 'Needs attention' }, { value: 'retired', label: 'Retired' }]} />
            </div>
            <div className="flex justify-between px-2 text-xs font-semibold uppercase text-text-muted">Your nodes <span role="status" aria-live="polite">{shown.length}</span></div>
            <nav aria-label="Compute nodes" className="flex flex-col gap-1">
              {shown.map((node) => <NodeLink key={node.name} node={node} current={node.name === data.machine} unsent={unsent(node.name)} choose={() => { setNotice(null); keepInAddress({ said: null, failed: null }); setMachine(node.name); }} />)}
            </nav>
            {!shown.length && <p className="px-2 text-sm text-text-muted">No matching nodes. Clear the search or change the status filter.</p>}
            <p className="px-2 text-sm text-text-muted">Choose a node to configure it. Unsent changes stay with each node while you switch.</p>
          </aside>
          <section aria-label="Selected node settings" className="flex min-w-0 flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-3">
                <Avatar name={chosen.name} />
                <div className="min-w-0"><h2 id="selected-node-name" className="m-0 break-words text-xl font-semibold">{chosen.name}</h2>
                  <span className="text-sm text-text-muted">{chosen.hostname || 'Compute node'}</span></div>
                <Badge tone={TONE[statusOf(chosen)] ?? 'neutral'}>{statusOf(chosen)}</Badge>
              </div>
              <span className="text-sm text-text-muted" role="status" aria-live="polite">{unsent(chosen.name) ? 'Unsent changes' : 'No unsent changes'}</span>
            </div>
            {data.node?.pending_error ? <Alert tone="warning" title={`Saved file locations could not be applied: ${data.node.pending_error}`} />
              : data.node?.pending ? <Alert tone="info" title="File locations are saved on the control node. They will be delivered when this node reconnects and apply after its compute service restarts." /> : null}
            {data.node?.editable ? (
              <div className="grid gap-4 xl:grid-cols-2">
                <div className="flex min-w-0 flex-col gap-4">
                  <Gpus node={data.node} panel={panel} />
                  {(data.node.sections ?? []).map((section) => <NodeSection key={`${data.machine}:${section.key}`} section={section} panel={panel} mayRestart={data.may_restart} />)}
                </div>
                <div className="flex min-w-0 flex-col gap-4">
                  <Runtimes node={data.node} panel={panel} />
                  <Lifecycle node={chosen} controls={data.node} panel={panel} said={(text, bad) => setNotice({ text, failed: bad })} />
                </div>
              </div>
            ) : data.node && <Lifecycle node={chosen} controls={data.node} panel={panel} said={(text, bad) => setNotice({ text, failed: bad })} />}
            {data.node?.editable && (
              <Card title="Machine configuration"><p className="m-0 text-sm text-text-muted">This node's file values, defaults and overrides are on <a href={`/settings/machine?machine=${encodeURIComponent(chosen.name)}`}>Machine configuration</a>.</p></Card>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

/** A node in the navigator: name, GPUs and host, status, and a mark when it has unsent changes. */
function NodeLink({ node, current, unsent, choose }: { node: NodeChoice; current: boolean; unsent: boolean; choose: () => void }) {
  const status = statusOf(node);
  return (
    <a href={`/compute-nodes?machine=${encodeURIComponent(node.name)}`} aria-current={current ? 'page' : undefined} aria-label={`${node.name} · ${status}`}
      data-node-choice={node.name} onClick={(event) => { if (event.metaKey || event.ctrlKey || event.shiftKey) return; event.preventDefault(); choose(); }}
      className={`flex items-center gap-3 rounded-md border px-2 py-2 text-text no-underline transition-ui hover:bg-surface-sunken ${current ? 'border-highlight bg-highlight-soft' : 'border-transparent'}`}>
      <Avatar name={node.name} />
      <span className="min-w-0 flex-1"><strong className="block break-words">{node.name}</strong>
        <small className="block text-text-muted">{node.gpus === null ? 'Hardware not reported' : `${node.gpus} GPU${node.gpus === 1 ? '' : 's'}`}{node.hostname && node.hostname !== node.name ? ` · ${node.hostname}` : ''}</small></span>
      <Badge tone={TONE[status] ?? 'neutral'}>{status}</Badge>
      {unsent && <span className="size-2 rounded-full bg-warning" aria-label="Unsaved changes" role="img" />}
    </a>
  );
}

/** One purpose section of the node's own settings, saved program by program on this node. */
function NodeSection({ section, panel, mayRestart }: { section: SettingsSection; panel: PanelProps; mayRestart: boolean }) {
  const [open, setOpen] = useState(section.open);
  const [outcome, setOutcome] = useState<Outcome>();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const rows = section.programs.flatMap((program) => program.settings);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    const sent: string[] = [];
    const typed = { ...panel.drafts };
    let program = '';
    let said = 'Nothing was changed.';
    try {
      for (const one of section.programs) {
        const body = saveBody(one.settings, panel.drafts);
        if (!Object.keys(body.values).length && !body.services) continue;
        if (panel.offline && LIVE.includes(one.program)) continue;  // kept as drafts until the node answers
        program = one.program;
        said = (await saveProgram(one.program, { ...body, node: panel.machine })).said;
        sent.push(...one.settings.map(draftKey));
      }
      panel.forget(sent, typed);
      await panel.saved();
      setOutcome({ tone: 'success', text: said });
    } catch (error) {
      panel.forget(sent, typed);
      if (error instanceof ApiError) setErrors(Object.fromEntries(Object.entries((error.details.fields ?? {}) as Record<string, string>).map(([name, why]) => [`${program}:${name}`, why])));
      setOutcome({ tone: 'danger', text: failure(error) });
    } finally { setBusy(false); }
  };
  const revert = async (row: (typeof rows)[number]) => {
    setBusy(true);
    try {
      const answer = await saveProgram(row.program, { reset: row.name, node: panel.machine });
      panel.forget([draftKey(row)]);
      await panel.saved();
      setOutcome({ tone: 'success', text: answer.said });
    } catch (error) { setOutcome({ tone: 'danger', text: failure(error) }); } finally { setBusy(false); }
  };
  return (
    <DisclosureCard id={`settings-section-${section.key}`} title={section.title} open={open} onToggle={setOpen}
      badge={section.needs_restart ? <Badge tone="warning">Needs restart</Badge> : undefined}>
      <form noValidate onSubmit={(event) => void save(event)} data-settings-section={section.key}>
        {section.programs.map((program) => (
          <div key={program.program} aria-label={`${program.program} settings`}>
            {program.pending_since && (
              <div className="mb-3"><Alert tone="warning" title={`Waiting for restart since ${formatInstant(program.pending_since, panel.preferences)} · ${program.program}.`}
                action={mayRestart ? <TwoClickSubmit action={`/machine/services/${encodeURIComponent(program.program)}/restart`}
                  fields={{ return_to: `/compute-nodes?machine=${panel.machine}`, node: panel.machine }}
                  label={`Restart ${program.program}`} confirm={`Restart ${program.program} on ${panel.machine} now? Active work may be interrupted.`} /> : undefined} /></div>
            )}
            <div className="grid gap-x-6 md:grid-cols-2">
              {program.settings.map((row) => (
                <SettingField key={row.name} row={row} drafts={panel.drafts} onChange={(key, value) => { panel.change(key, value); setErrors(({ [key]: _, ...rest }) => rest); }}
                  preferences={panel.preferences} onRevert={(target) => void revert(target)} reverting={busy} error={errors[draftKey(row)]} hidden={false} />
              ))}
            </div>
          </div>
        ))}
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button type="submit" variant="primary" disabled={busy || (panel.offline && section.programs.every((one) => LIVE.includes(one.program)))}
            title={panel.offline ? `${panel.machine} is unavailable` : undefined}>Save {section.title.toLowerCase()}</Button>
          <OutcomeText outcome={outcome ?? (rows.some((row) => dirty(row, panel.drafts)) ? { tone: 'muted', text: 'Unsaved changes.' } : undefined)} />
        </div>
      </form>
    </DisclosureCard>
  );
}
