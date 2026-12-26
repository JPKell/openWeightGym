import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Badge, Button, Card, Input, PageHeader, ProgressBar, Skeleton, StatTile } from '@jpkell/ui';
import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { shellQuery } from '../api';
import { Labelled } from '../components/Labelled';
import { ButtonLink } from '../components/links';
import { NativeSelect } from '../components/NativeSelect';
import { Table, Td, Tr } from '../components/Table';
import { TwoClickButton } from '../components/TwoClickButton';
import { isoOf, size } from '../format';
import { useAddress } from '../hooks/address';
import { useLeaveWarning } from '../hooks/polling';
import { formatInstant } from '../time';
import { More } from './settings/SettingField';
import { metadataGroups, metadataShown, type FileAnswer, type Facts } from './files/api';

const failure = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);
const title = (text: string) => text.replace(/_/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());

/**
 * One model file (`/file?path=`): what it is and says about itself, the models that use it, and copying it to another
 * place, distributing it to compute nodes, deleting it (its name typed to confirm), making a model with an adapter or a
 * projector, and converting a classifier or video component. What an action did is said on the page it leads to.
 */
export function FilePage() {
  const path = new URLSearchParams(useAddress()).get('path') ?? '';
  const preferences = useQuery(shellQuery('/file')).data?.preferences ?? {};
  const found = useQuery({ queryKey: ['file', path], queryFn: () => apiFetch<FileAnswer>(`/api/v1/file?path=${encodeURIComponent(path)}`) });
  const [said, setSaid] = useState<{ text: string; failed?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const act = async (body: Record<string, unknown>) => {
    setBusy(true);
    try {
      const answer = await apiFetch<{ said: string; href: string }>('/api/v1/file', { method: 'POST', json: { path, ...body } });
      const next = new URL(answer.href, window.location.origin);
      next.searchParams.set('said', answer.said);
      window.location.assign(next.pathname + next.search);
    } catch (error) {
      setSaid({ text: failure(error, 'That could not be done. Try again.'), failed: true });
      setBusy(false);
      window.scrollTo?.({ top: 0 });
    }
  };
  const name = path.split('/').pop() ?? path;
  if (found.error) return <div><PageHeader title={name || 'File'} /><Alert tone="danger" title={failure(found.error, 'The file could not be read. Try again.')} /></div>;
  const data = found.data;
  if (!data) return <div><PageHeader title={name} /><Skeleton className="h-64" aria-label="Loading the file…" /></div>;
  const { file } = data;
  const facts: Facts = data.told?.facts ?? file.facts ?? {};
  const direct = file.used_by ?? [];
  const through = (file.used_by_all ?? []).filter((model) => !direct.includes(model));
  const using = [...direct, ...through];
  const extension = name.includes('.') ? name.split('.').pop()!.toUpperCase() : '';
  const adapter = file.facts?.what === 'adapter';

  return (
    <div id="file-workspace" data-file-page="" data-layout="inspector">
      <PageHeader title={name} actions={(
        <>
          <Button type="button" variant="secondary" onClick={() => void navigator.clipboard?.writeText(file.path)}>Copy path</Button>
          <ButtonLink primary href="#distribution-card">Distribute to nodes</ButtonLink>
        </>
      )} />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Badge tone="info">{title(facts.what || 'model')}</Badge><code id="file-path" className="break-all">{file.path}</code>
      </div>
      <div id="file-said" role="status" aria-live="polite">{said && <Alert tone={said.failed ? 'danger' : 'success'} title={said.text} />}</div>
      {file.transfer_failure && <div role="alert"><Alert tone="danger" title={`Transfer failed: ${file.transfer_failure}`} /></div>}
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="File summary">
        <StatTile label="File size" value={size(file.size)} unit={extension} />
        <StatTile label="Parameters" value={facts.size_label || 'Not stated'} unit={facts.layers ? `${facts.layers} layers` : 'Layer count not stated'} />
        <StatTile label="Trained context" value={facts.trained_context ? facts.trained_context.toLocaleString('en-US') : 'Not stated'} unit={facts.trained_context ? 'tokens' : 'Not available in metadata'} />
        <StatTile label="Used by" value={using.length} unit={direct.length ? 'Configured models · protected' : through.length ? 'Through node copies' : 'No configured models'} />
      </div>
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_minmax(0,1.2fr)]">
        <div className="flex flex-col gap-4">
          <Card title="File record">
            <dl className="m-0 grid gap-2 text-sm">
              {([['Location', `${data.artifact_machine} · model storage`, 'location'], ['Place', file.place, 'place'],
                ['Modified', file.modified ? formatInstant(isoOf(file.modified), preferences) : 'Not reported', 'modified'],
                ['Last used', file.last_used ? formatInstant(isoOf(file.last_used), preferences) : 'Never', 'last-used']] as const).map(([label, value, hook]) => (
                <div key={hook}><dt className="text-text-muted">{label}</dt><dd className="m-0 break-all" data-fact={hook}>{value}</dd></div>
              ))}
            </dl>
          </Card>
          <Card title="Models using this file">
            <div className="flex flex-wrap gap-2">{using.map((model) => <ButtonLink key={model} href={`/models/${encodeURIComponent(model)}`} className="break-all">{model}</ButtonLink>)}</div>
            {through.length ? <p className="mb-0 mt-2 text-sm text-text-muted" data-file-copies-used="">{using.length > 1 ? 'These models use' : 'This model uses'} copies of this file on {(file.used_nodes ?? []).join(', ')}. Each model keeps its own settings.</p>
              : direct.length ? <p className="mb-0 mt-2 text-sm text-text-muted">Each model keeps its own settings.</p>
                : <><p className="mb-2 text-sm text-text-muted">No model references this file.</p>
                  {facts.kind !== 'conversion source' && <ButtonLink href={`/models?file=${encodeURIComponent(file.path)}&trained=${facts.trained_context ?? ''}`}>Add a model</ButtonLink>}</>}
          </Card>
        </div>
        <div><Card title="Inside the file"><Inside data={data} /></Card></div>
        <div className="flex flex-col gap-4">
          {facts.kind === 'conversion source' && (
            <Card title="Convert to classifier GGUF">
              {facts.conversion === 'refused' ? <Alert tone="danger" title={facts.why ?? 'Refused.'} /> : (
                <>
                  <p className="text-sm text-text-muted">Convert the complete bundle on its owning compute node. Install CPU conversion tools in Components first. Sources stay untouched; a 30-question parity gate labels the output.</p>
                  <Conversion nodes={data.nodes} kind="classifier" busy={busy} onSend={act} />
                </>
              )}
            </Card>
          )}
          {data.video && (
            <Card title="Convert video component">
              <p className="text-sm text-text-muted">Create a Q8_0 GGUF on the owning node with bounded CPU RAM and temporary disk. Source weights stay unchanged; the output still needs inference qualification.</p>
              <Conversion nodes={data.nodes} kind="video" busy={busy} onSend={act} />
            </Card>
          )}
          <div id="distribution-card"><Card title="Distribute to nodes"><Distribute data={data} busy={busy} onSend={act} /></Card></div>
          <Card title="Manage this file"><Manage data={data} name={name} direct={direct} through={through} busy={busy} onSend={act} /></Card>
          {(file.facts?.what === 'adapter' || file.facts?.what === 'projector') && (
            <Card title={adapter ? 'Make a model with this adapter' : 'Make a model that sees, with this projector'}>
              <MakeModel data={data} name={name} adapter={adapter} busy={busy} onSend={act} />
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}

type Send = (body: Record<string, unknown>) => Promise<void>;

/** What the file says about itself: its facts, then every metadata entry, with a search and a group. */
function Inside({ data }: { data: FileAnswer }) {
  const [search, setSearch] = useState('');
  const [group, setGroup] = useState('all');
  const [descending, setDescending] = useState<boolean | null>(null);
  const told = data.told;
  if (!told) return <p className="text-danger">{data.unread || 'The file could not be read.'}</p>;
  const facts = told.facts;
  const filtered = metadataShown(told.metadata, search, group);
  const shown = descending === null ? filtered : [...filtered].sort(([a], [b]) => a.localeCompare(b) * (descending ? -1 : 1));
  const fact = (label: string, value: ReactNode) => <><dt className="text-text-muted">{label}</dt><dd className="m-0">{value}</dd></>;
  const parity = facts.parity as { reason?: string } | undefined;
  return (
    <>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm" data-file-facts="">
        {facts.conversion && fact('Conversion', `${facts.conversion}${parity?.reason ? ` · ${parity.reason}` : ''}`)}
        {fact('Name', facts.name || 'not said')}
        {fact('Size', facts.size_label || 'not said')}
        {fact('Built as', facts.architecture || 'not said')}
        {fact('Layers', facts.layers || 'not said')}
        {fact('Trained context', facts.trained_context ? facts.trained_context.toLocaleString('en-US') : 'not said')}
        {fact('Licence', facts.license || 'not said')}
        {facts.decision_type ? <>{fact('Classifier', `${String(facts.decision_type)} · systemone ${facts.systemone ? 'available' : 'missing'}`)}
          {fact('Head token budget', String(facts.decision_max_head_tokens || 'Runtime default'))}</> : null}
        {fact('Chat template', facts.chat_template ? 'yes' : 'none')}
        {fact('Tool calls', facts.takes_tools ? 'its template handles them' : 'its template does not mention them')}
        {fact('Thinking', facts.thinking_switch ? 'has a switch (enable_thinking)' : 'no switch in its template')}
      </dl>
      <details id="file-metadata" open className="mt-3">
        <summary className="mb-2 cursor-pointer">Everything it says, {told.metadata.length} entries</summary>
        <div className="mb-2 flex flex-wrap gap-2">
          <Input id="metadata-search" type="search" className="min-w-48 flex-1" aria-label="Search metadata" placeholder="Find a key or value…" value={search} onChange={(event) => setSearch(event.target.value)} />
          <NativeSelect id="metadata-group" aria-label="Metadata group" className="w-auto" value={group} onChange={(event) => setGroup(event.target.value)}
            choices={[{ value: 'all', label: 'All groups' }, ...metadataGroups(told.metadata).map((one) => ({ value: one, label: one }))]} />
        </div>
        <p id="metadata-count" className="mb-2 text-sm text-text-muted" role="status" aria-live="polite">{search || group !== 'all' ? `${shown.length} / ${told.metadata.length} entries` : `${told.metadata.length} entries`}</p>
        <div className="max-h-[32rem] overflow-auto">
          <table id="metadata" aria-label="Metadata" className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b border-border text-left">
                <th scope="col" className="px-2 py-2" aria-sort={descending === null ? undefined : descending ? 'descending' : 'ascending'}>
                  <button type="button" className="font-semibold" onClick={() => setDescending(descending === false)}>Name{descending === null ? '' : descending ? ' ▼' : ' ▲'}</button>
                </th>
                <th scope="col" className="px-2 py-2 font-semibold">Value</th>
              </tr>
            </thead>
            <tbody>
              {shown.map(([key, value]) => (
                <tr key={key} className="border-b border-border last:border-0" data-file-metadata-row="" data-group={key.split('.')[0]}>
                  <td className="px-2 py-2 align-top"><code className="break-all">{key}</code></td>
                  <td className="break-all px-2 py-2">{value.length > 400 ? <details><summary className="cursor-pointer">{value.slice(0, 137)}...</summary><pre className="mb-0 mt-2 whitespace-pre-wrap"><code>{value}</code></pre></details> : value}</td>
                </tr>
              ))}
              {!shown.length && <tr data-file-metadata-empty=""><td colSpan={2} className="px-2 py-4 text-text-muted">{told.metadata.length ? 'No metadata matches. Clear the filters to see every entry.' : 'This file records no metadata.'}</td></tr>}
            </tbody>
          </table>
        </div>
      </details>
    </>
  );
}

/** Convert a classifier bundle or a video component on the compute node that holds it. */
function Conversion({ nodes, kind, busy, onSend }: { nodes: { name: string; label: string }[]; kind: 'classifier' | 'video'; busy: boolean; onSend: Send }) {
  const [machine, setMachine] = useState(nodes[0]?.name ?? '');
  const [ram, setRam] = useState('16384');
  const [disk, setDisk] = useState('65536');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void onSend({ do: `convert-${kind}`, machine, ...(kind === 'video' ? { ram_mib: Number(ram), disk_mib: Number(disk) } : {}) });
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <Labelled id={`conversion-node-${kind}`} label="Owning compute node">
        <NativeSelect id={`conversion-node-${kind}`} value={machine} onChange={(event) => setMachine(event.target.value)} choices={nodes.map((node) => ({ value: node.name, label: node.label }))} />
      </Labelled>
      {kind === 'video' && (
        <div className="grid gap-2 md:grid-cols-2">
          <Labelled id="conversion-ram_mib" label="RAM budget · MiB"><Input id="conversion-ram_mib" type="number" min={2048} max={131072} required value={ram} onChange={(event) => setRam(event.target.value)} /></Labelled>
          <Labelled id="conversion-disk_mib" label="Temporary disk budget · MiB"><Input id="conversion-disk_mib" type="number" min={1024} max={524288} required value={disk} onChange={(event) => setDisk(event.target.value)} /></Labelled>
        </div>
      )}
      <div><Button type="submit" variant="secondary" disabled={busy || !machine}>{kind === 'video' ? 'Convert to Q8_0 GGUF' : 'Convert to classifier GGUF'}</Button></div>
    </form>
  );
}

/** Each other node with model storage: whether it has a copy, its room, and a box to send one. */
function Distribute({ data, busy, onSend }: { data: FileAnswer; busy: boolean; onSend: Send }) {
  const [chosen, setChosen] = useState(() => new Set(data.destinations.filter((node) => node.available && !node.present).map((node) => node.name)));
  const count = data.destinations.filter((node) => node.available && chosen.has(node.name)).length;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (count) void onSend({ do: 'distribute', machines: [...chosen] }); // turnstile takes an empty list as every node
  };
  return (
    <form onSubmit={submit}>
      <Table label="File destinations" head={['Node', 'Copy', 'Free', <span key="select" className="sr-only">Select</span>]} end={[2]} empty="No other node with model storage is configured.">
        {data.destinations.map((node, index) => (
          <Tr key={node.name}>
            <Td><label className="break-all font-semibold" htmlFor={`node-${index + 1}`}>{node.name === 'front' ? 'Control node' : node.name}</label>
              <small className="block text-text-muted">{node.available ? node.place : !node.answering ? 'Offline' : 'No model storage'}</small></Td>
            <Td><Badge tone={node.present ? 'success' : 'neutral'}>{node.present ? 'Found' : node.available ? 'Missing' : 'Unknown'}</Badge></Td>
            <Td className="whitespace-nowrap text-right">{node.free !== null && node.free !== undefined ? size(node.free) : 'Unknown'}</Td>
            <Td className="text-right"><input id={`node-${index + 1}`} type="checkbox" aria-label={`Distribute to ${node.name}`} disabled={!node.available} checked={node.available && chosen.has(node.name)}
              onChange={(event) => { const next = new Set(chosen); if (event.target.checked) next.add(node.name); else next.delete(node.name); setChosen(next); }} /></Td>
          </Tr>
        ))}
      </Table>
      {data.destinations.some((node) => node.available) && (
        <div className="mt-2 flex items-center justify-between gap-2">
          <span className="text-sm text-text-muted" role="status" aria-live="polite" data-file-selection="">{count} node{count === 1 ? '' : 's'} selected</span>
          <Button type="submit" disabled={busy || !count}>Distribute</Button>
        </div>
      )}
      <p className="mb-0 mt-2 text-sm text-text-muted">Node copies are SHA-256 verified before use. Found copies match the inventory description.</p>
    </form>
  );
}

/** Copy or move the file to another place on the control node, and deleting it with its name typed. */
function Manage({ data, name, direct, through, busy, onSend }: { data: FileAnswer; name: string; direct: string[]; through: string[]; busy: boolean; onSend: Send }) {
  const { file, places } = data;
  const folder = places.find((place) => place.name === file.place)?.folder;
  const others = places.filter((place) => place.name !== file.place && place.folder !== folder);
  const preferred = file.place.startsWith('storage_') ? file.place.slice('storage_'.length) : `storage_${file.place}`;
  const [operation, setOperation] = useState<'copy' | 'move'>('copy');
  const [to, setTo] = useState(others.some((place) => place.name === preferred) ? preferred : others[0]?.name ?? '');
  const [typed, setTyped] = useState('');
  useLeaveWarning(typed.trim() !== '');
  const move = operation === 'move';
  const percent = file.moving ? (file.moving.of ? Math.min(100, Math.floor((100 * file.moving.done) / file.moving.of)) : 100) : 0;
  return (
    <>
      {file.moving ? (
        <>
          <p className="mb-2 text-sm">{file.moving.copy ? 'Copying' : 'Moving'} to {file.moving.to} · {percent}%</p>
          <ProgressBar value={percent} label="File transfer progress" />
          <a className="text-sm" href="/files">View transfer progress</a>
        </>
      ) : others.length ? (
        <form onSubmit={(event) => { event.preventDefault(); void onSend({ do: operation, to }); }}>
          <div className="flex flex-wrap items-end gap-2">
            <Labelled id="operation" label="Action"><NativeSelect id="operation" value={operation} onChange={(event) => setOperation(event.target.value as 'copy' | 'move')}
              choices={[{ value: 'copy', label: 'Copy' }, { value: 'move', label: 'Move' }]} /></Labelled>
            <Labelled id="place" label="Destination"><NativeSelect id="place" value={to} onChange={(event) => setTo(event.target.value)}
              choices={others.map((place) => ({ value: place.name, label: `${place.name} · ${size(place.free)} free` }))} /></Labelled>
            <Button type="submit" variant="secondary" disabled={busy}>{move ? 'Move file' : 'Copy file'}</Button>
          </div>
          <p className="mb-0 mt-2 text-sm text-text-muted" data-file-transfer-note="">{move ? 'Move verifies the copy, updates model paths, then removes the original. Loaded models keep answering.'
            : 'Copy keeps the original. Existing model paths stay the same.'}</p>
        </form>
      ) : <p className="mb-0 text-sm text-text-muted">There is no other configured place. A second is named under [places] in loadcoach.toml.</p>}
      <More summary="How moving and distribution work">Copy keeps the original and existing model paths. Move checks the copy, updates model paths, then removes the original. Loaded models keep answering and use the new path on their next load. Distribution sends the file straight from storage into each node&apos;s model storage, and checks each copy&apos;s SHA-256.</More>
      <details className="mt-2 border-t border-border pt-2" data-file-delete="">
        <summary className="cursor-pointer text-danger">Delete file <span className="text-sm text-text-muted">· {direct.length ? 'protected' : through.length ? 'copies in use' : 'unused'}</span></summary>
        {direct.length ? (
          <p className="mb-0 mt-2 text-sm">It is used by {direct.map((model, index) => <span key={model}>{index ? ', ' : ''}<a href={`/models/${encodeURIComponent(model)}`}>{model}</a></span>)}. Remove {direct.length === 1 ? 'that model' : 'those models'} first, and then the file can be deleted.</p>
        ) : (
          <>
            {through.length > 0 && <p className="mb-0 mt-2 text-sm" data-file-delete-copies="">Models on {(file.used_nodes ?? []).join(', ')} use their own copies of this file. Deleting this original leaves those copies and models working, but a new copy can then only come from downloading it again.</p>}
            <p className="mb-2 mt-2 text-sm text-text-muted">Deleting permanently removes this file and frees {size(file.size)}. It can only come back by downloading it again. To confirm, type the file&apos;s name.</p>
            <Labelled id="name" label={<>The file&apos;s name <small className="break-all text-text-muted">{name}</small></>}>
              <Input id="name" autoComplete="off" autoCapitalize="none" spellCheck={false} required value={typed} onChange={(event) => setTyped(event.target.value)} />
            </Labelled>
            <TwoClickButton id="file-delete" className="mt-2" variant="danger" label="Delete this file" confirm="Are you sure? Delete this file" disabled={busy || !typed.trim()}
              onConfirm={() => void onSend({ do: 'delete', name: typed.trim() })} />
          </>
        )}
      </details>
    </>
  );
}

/** A new model from a base model with this adapter or projector; the base stays as it is. */
function MakeModel({ data, name, adapter, busy, onSend }: { data: FileAnswer; name: string; adapter: boolean; busy: boolean; onSend: Send }) {
  const [model, setModel] = useState(data.models[0] ?? '');
  const [short, setShort] = useState(() => (data.file.facts?.name || name.replace(/\.[^.]+$/, '')).toLowerCase().replace(/ /g, '-'));
  const [made, setMade] = useState('');
  const submit = (event: FormEvent) => { event.preventDefault(); void onSend({ do: adapter ? 'adapt' : 'project', model, name: made, ...(adapter ? { short } : {}) }); };
  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <p className="text-sm text-text-muted">Create a configuration using a compatible base model. The base stays as it is; both configurations share its loaded weights.{adapter ? '' : ' Only the projector adds memory.'}</p>
      <Labelled id="model" label="The model it is for">
        <NativeSelect id="model" value={model} disabled={!data.models.length} onChange={(event) => setModel(event.target.value)}
          choices={data.models.map((one) => ({ value: one, label: `${one}${data.fits.includes(one) ? '' : ' · not what this file says it is for'}` }))} />
      </Labelled>
      {!data.fits.length && <p className="text-sm text-warning">This file says it was made for {data.file.facts?.made_for || 'a model it does not name'}. No model here is set up with such a file, so it may not load on any of these.</p>}
      {adapter && <Labelled id="short" label="A word for the adapter"><Input id="short" required autoCapitalize="none" spellCheck={false} value={short} onChange={(event) => setShort(event.target.value)} /></Labelled>}
      <Labelled id="new" label="Name of the new model">
        <Input id="new" required autoCapitalize="none" spellCheck={false} placeholder={adapter ? 'qwen-1.5b-terse' : 'gemma-12b-vision'} value={made} onChange={(event) => setMade(event.target.value)} />
      </Labelled>
      <div><Button type="submit" disabled={busy || !data.models.length}>Make the model</Button></div>
    </form>
  );
}
