import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Badge, Button, Card, Input, PageHeader, ProgressBar, Skeleton } from '@jpkell/ui';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { shellQuery } from '../api';
import { Downloads } from '../components/Downloads';
import { Labelled } from '../components/Labelled';
import { ButtonLink, Pills } from '../components/links';
import { NativeSelect } from '../components/NativeSelect';
import { Table, Td, Tr } from '../components/Table';
import { TwoClickButton } from '../components/TwoClickButton';
import { isoOf, size } from '../format';
import { keepInAddress, useAddress, useAddressState } from '../hooks/address';
import { useLeaveWarning, usePolling } from '../hooks/polling';
import { formatInstant, type TimePreferences } from '../time';
import {
  boxKey, changesOf, changeSummary, CONVERSIONS, driveSize, ticked, totals, transferRule, visible,
  type Column, type FileNode, type FilesAnswer, type Found, type Job, type LibraryRow, type Ticks,
} from './files/api';

const failure = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);
const STEPS: Record<string, string> = { queued: 'waiting', checking: 'checking', copying: 'copying', removing: 'removing' };
type Sort = 'file' | '-file' | 'size' | '-size' | 'says' | '-says';

/**
 * Files (`/files`): model files in storage and on the compute nodes. The downloads coming down, the transfers under way,
 * each location's room, and the Storage view: a row for each file and a box for each place it can be. Ticking a box copies
 * the file there and clearing one removes that copy; selected files can also be copied or moved from one place to another.
 * The type, the From location (`machine`), the search and the sort are kept in the address. Polling every five seconds
 * holds while boxes are changed or files are selected, so it never undoes them.
 */
export function Files() {
  const queryClient = useQueryClient();
  const address = useAddress();
  const params = new URLSearchParams(address);
  const [fileType] = useAddressState('type', '');
  const [machine] = useAddressState('machine', '');
  const [said, setSaid] = useState<{ text: string; failed?: boolean } | null>(params.get('said') ? { text: params.get('said') as string, failed: params.has('failed') } : null);
  const [ticks, setTicks] = useState<Ticks>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (params.has('said')) keepInAddress({ said: null, failed: null }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const preferences = useQuery(shellQuery('/files')).data?.preferences ?? {};
  const asked = new URLSearchParams({ ...(fileType ? { type: fileType } : {}), ...(machine ? { machine } : {}) });
  const pending = Object.keys(ticks).length > 0;
  const found = useQuery({
    queryKey: ['files', fileType, machine],
    queryFn: () => apiFetch<FilesAnswer>(`/api/v1/files${asked.size ? `?${asked}` : ''}`),
    refetchInterval: usePolling(5000, pending || selected.size > 0), placeholderData: keepPreviousData,
  });
  useLeaveWarning(pending);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['files'] });
  const send = async (body: Record<string, unknown>, after?: () => void) => {
    setBusy(true);
    try {
      setSaid({ text: (await apiFetch<{ said: string }>('/api/v1/files', { method: 'POST', json: body })).said });
      after?.();
      await refresh();
    } catch (error) {
      setSaid({ text: failure(error, 'That could not be done. Try again.'), failed: true });
    } finally {
      setBusy(false);
    }
  };
  const view = (values: Record<string, string | null>) => { setTicks({}); setSelected(new Set()); keepInAddress(values); };
  const data = found.data;

  return (
    <div>
      <PageHeader title="Files" description="Manage model files in storage and on compute nodes."
        actions={<Button type="button" variant="secondary" disabled={busy} title="Look through every model folder again now, instead of waiting for the next check"
          onClick={() => void send({ do: 'refresh' })}>Refresh files</Button>} />
      <div id="files-said" role="status" aria-live="polite">{said && <Alert tone={said.failed ? 'danger' : 'success'} title={said.text} />}</div>
      {data?.downloads && <Downloads />}
      {found.error && !data && <Alert tone="danger" title={failure(found.error, 'The model files could not be read. Try again.')} />}
      {!data && !found.error && <Skeleton className="h-64" aria-label="Loading model files…" />}
      {data && (
        <>
          <Distributions found={data.found} busy={busy} onClear={() => void send({ do: 'clear-finished' })} />
          <Card title="Library & distribution" className="mb-4"
            actions={(
              <div id="files-maintenance" className="flex flex-wrap items-center gap-2">
                <TwoClickButton label={`Clean unused copies${data.found.cleanable ? ` (${data.found.cleanable})` : ''}`} variant="primary"
                  confirm="Remove the unused copies?" disabled={!data.found.cleanable || data.found.arranging || busy} onConfirm={() => void send({ do: 'clean-unused' })} />
                <ButtonLink href="/settings#model-files">Locations</ButtonLink>
              </div>
            )}>
            <Places found={data.found} />
            <div className="mt-4 border-t border-border pt-4">
              <Pills label="File type" items={data.file_types.map((one) => {
                const query = new URLSearchParams({ ...(machine ? { machine } : {}), ...(one.value ? { type: one.value } : {}) });
                return { label: one.label, href: `/files${query.size ? `?${query}` : ''}`, current: fileType === one.value, go: () => view({ type: one.value || null }) };
              })} />
              <Storage found={data.found} fileType={fileType} machine={machine} ticks={ticks} setTicks={setTicks} selected={selected} setSelected={setSelected}
                busy={busy} send={send} />
            </div>
          </Card>
          <Checked nodes={data.found.nodes} preferences={preferences} />
        </>
      )}
    </div>
  );
}

/** When each machine's list of files was last checked: the page shows the kept lists, which Refresh files checks again. */
function Checked({ nodes, preferences }: { nodes: FileNode[]; preferences: TimePreferences }) {
  const answering = nodes.filter((node) => node.answering && node.checked);
  if (!answering.length) return null;
  return (
    <p id="files-checked" className="mb-3 text-sm text-text-muted">
      Files last checked: {answering.map((node, index) => (
        <span key={node.name}>{index ? ' · ' : ''}{node.label} {formatInstant(isoOf(node.checked ?? null), preferences)}</span>
      ))}.
    </p>
  );
}

/** Transfers under way: bulk changes, conversions and distributions, with Clear finished. */
function Distributions({ found, busy, onClear }: { found: Found; busy: boolean; onClear: () => void }) {
  const finished = found.distributions.filter((job) => job.finished);
  const others = found.distributions.filter((job) => !['arrange', 'classifier-conversion', 'video-conversion'].includes(job.kind ?? ''));
  return (
    <div id="files-distributions">
      {finished.length > 0 && (
        <div className="mb-2 flex flex-wrap items-center justify-end gap-2">
          <small className="text-text-muted">Finished tasks leave this list a day after they end.</small>
          <Button type="button" variant="secondary" disabled={busy} onClick={onClear}
            title={`Remove the ${finished.length} finished ${finished.length === 1 ? 'task' : 'tasks'} from this list; running tasks stay`}>Clear finished</Button>
        </div>
      )}
      {found.distributions.filter((job) => job.kind === 'arrange').map((job) => <Arrangement key={job.id} job={job} />)}
      {found.distributions.filter((job) => ['classifier-conversion', 'video-conversion'].includes(job.kind ?? '')).map((job) => (
        <div key={job.id} role="status" className="mb-3">
          <Alert tone={job.state === 'failed' ? 'danger' : 'info'} title={`${job.file} · ${nodeName(job.machine)} · ${job.state}${job.progress ? ` · ${job.progress}` : ''}`}>
            {job.error && <p className="m-0">{job.error}</p>}
            {job.parity && <p className="m-0">Parity: {job.parity.verified ? 'verified' : 'unverified'}{job.parity.reason ? ` · ${job.parity.reason}`
              : ` · agreement ${(100 * (job.parity.argmax_agreement ?? 0)).toFixed(1)}% · mean probability difference ${(job.parity.mean_absolute_probability_delta ?? 0).toFixed(4)}`}</p>}
          </Alert>
        </div>
      ))}
      {others.length > 0 && (
        <div className="mb-4">
          <Table label="Distributions" head={['Distribution', 'From', 'Nodes', 'State']} empty="">
            {others.map((job) => (
              <Tr key={job.id}>
                <Td>{job.file}</Td>
                <Td>{job.source ?? job.machine}</Td>
                <Td>{job.kind === 'model-install' ? <><a href={`/models?install=${encodeURIComponent(job.id)}`}>{job.name} on {nodeName(job.machine)}</a>{job.why ? ` · ${job.why}` : ''}</>
                  : Object.keys(job.targets ?? {}).length ? Object.entries(job.targets ?? {}).map(([name, target], index) => (
                    <span key={name}>{index ? '; ' : ''}{nodeName(name)}: {size(target.done)} of {size(target.of)}{target.why && <span className="text-danger"> {target.why}</span>}</span>
                  )) : 'preparing'}</Td>
                <Td>{job.state}</Td>
              </Tr>
            ))}
          </Table>
        </div>
      )}
    </div>
  );
}

const nodeName = (name = '') => (name === 'front' ? 'Control node' : name);

/** A bulk change from the Storage view: how far it has got, and each step that failed with why. */
function Arrangement({ job }: { job: Job }) {
  const steps = job.steps ?? [];
  const done = steps.filter((step) => step.state === 'done').length, failed = steps.filter((step) => step.state === 'failed');
  const now = steps.filter((step) => ['checking', 'copying', 'removing'].includes(step.state));
  return (
    <div role="status" className="mb-3">
      <Alert tone={job.state === 'running' ? 'info' : failed.length ? 'warning' : 'success'}
        title={`Bulk change ${job.state === 'running' ? 'running' : 'finished'}: ${done} of ${steps.length} done${failed.length ? `, ${failed.length} failed` : ''}.`}>
        {now.map((step, index) => (
          <span key={index}>{({ checking: 'Checking', copying: 'Copying', removing: 'Removing' } as Record<string, string>)[step.state]} {step.file} {step.action === 'remove' ? 'from' : 'to'} {step.label}
            {step.state === 'copying' && step.of ? `, ${Math.floor((100 * (step.done ?? 0)) / step.of)}%` : ''}. </span>
        ))}
        {failed.length > 0 && <ul className="mb-0 mt-1 text-sm">{failed.map((step, index) => <li key={index}>{step.file} {step.action === 'remove' ? 'from' : 'to'} {step.label}: {step.why}</li>)}</ul>}
      </Alert>
    </div>
  );
}

/** Each location: its model files, how full its drives are, and room left; Details lists its folders. */
function Places({ found }: { found: Found }) {
  return (
    <div id="files-places">
      {found.store_available === false && (
        <div role="status" className="mb-3"><Alert tone="info" title="No model-file locations are available yet.">
          <a href="/settings?file_machine=front#model-files">Set up optional control node model storage</a>, or connect a compute node.
        </Alert></div>
      )}
      {found.nodes.flatMap((node) => (node.problems ?? []).map((problem, index) => <p key={`${node.name}${index}`} className="mb-2 text-sm text-warning">{problem}</p>))}
      <Table label="Model file locations" head={['Location', 'Model files', 'Used / capacity', 'Room left', 'Status']} empty="No model-file locations are available.">
        {found.nodes.flatMap((node) => (node.place_groups.length ? node.place_groups.map((group) => {
          const stored = node.name === found.artifact_machine;
          const title = stored ? 'Storage' : node.label;
          const sum = totals(group);
          const used = sum.total - sum.free;
          return (
            <Tr key={`${node.name}${group.root}`} aria-label={title}>
              <Td>
                <a href={stored ? '/files' : `/files?machine=${encodeURIComponent(node.name)}`}>{title}</a>
                <details id={`files-location-${node.name}`} className="text-sm text-text-muted">
                  <summary className="cursor-pointer">Details</summary>
                  <div className="my-2 break-all font-mono">{group.root}</div>
                  <table className="w-full text-sm"><thead className="sr-only"><tr><th>Folder</th><th>Model files</th></tr></thead>
                    <tbody>{group.places.map((place) => <tr key={place.name}><td title={place.relative}>{place.relative}</td><td className="text-right">{size(place.files)}</td></tr>)}</tbody></table>
                </details>
              </Td>
              <Td><b>{size(sum.files)}</b></Td>
              <Td>
                <small className="text-text-muted">{driveSize(used)} / {driveSize(sum.total)}</small>
                <ProgressBar value={sum.total ? Math.min(100, Math.round((100 * used) / sum.total)) : 0} label={`how full ${title} is`} />
              </Td>
              <Td className="whitespace-nowrap"><b>{driveSize(sum.free)}</b> free{sum.drives > 1 && <small className="block text-text-muted">on {sum.drives} drives</small>}</Td>
              <Td><Badge tone={node.state === 'ready' ? 'success' : 'warning'}>{node.state}</Badge></Td>
            </Tr>
          );
        }) : [(
          <Tr key={node.name}>
            <Td>{node.label}</Td><Td>—</Td><Td>—</Td><Td>—</Td>
            <Td className="text-sm text-text-muted">{!node.answering ? 'This node is offline.' : node.name === 'front' ? 'Control node model storage is optional.' : 'No folders configured.'}
              {' '}<a href={`/settings?file_machine=${encodeURIComponent(node.name)}#model-files`}>Settings</a></Td>
          </Tr>
        )]))}
      </Table>
    </div>
  );
}

/** What a file says it is, for the row and for sorting. */
const says = (row: LibraryRow) => `${row.facts?.name ?? ''} ${row.facts?.size_label ?? ''} ${row.what ?? ''}`.trim().toLowerCase();

/** The Storage view: storage keeps every model file, and each other node holds copies of some (turnstile/library.py). */
function Storage({ found, fileType, machine, ticks, setTicks, selected, setSelected, busy, send }: {
  found: Found; fileType: string; machine: string; ticks: Ticks; setTicks: (ticks: Ticks) => void; selected: Set<string>; setSelected: (rows: Set<string>) => void;
  busy: boolean; send: (body: Record<string, unknown>, after?: () => void) => Promise<void>;
}) {
  const columns = found.library_columns;
  const [search, setSearch] = useAddressState('search', '');
  const [from, setFrom] = useAddressState('from', '');
  const [sort, setSort] = useAddressState('sort', '');
  const source = from || machine;
  const firstNode = columns.find((column) => column.name !== 'storage' && !column.why);
  const [destination, setDestination] = useState(firstNode?.name ?? '');
  const [operation, setOperation] = useState<'copy' | 'move'>('copy');
  useEffect(() => { if (!columns.some((column) => column.name === destination)) setDestination(firstNode?.name ?? ''); }, [columns, destination, firstNode]);
  const moving = Boolean(source) && source !== 'storage';
  const move = moving && operation === 'move';
  const rows = useMemo(() => {
    const shown = found.library.filter((row) => visible(row, search, source));
    const key = sort.replace(/^-/, '') as 'file' | 'size' | 'says';
    if (!sort) return shown;
    const value = (row: LibraryRow) => (key === 'size' ? row.size : key === 'says' ? says(row) : row.relative.toLowerCase());
    return [...shown].sort((a, b) => (value(a) < value(b) ? -1 : value(a) > value(b) ? 1 : 0) * (sort.startsWith('-') ? -1 : 1));
  }, [found.library, search, source, sort]);
  // A file hidden by the search or the location is not selected any more.
  const chosen = rows.filter((row) => selected.has(row.id));
  useEffect(() => {
    if (chosen.length !== selected.size) setSelected(new Set(chosen.map((row) => row.id)));
  }, [chosen.length, selected.size]); // eslint-disable-line react-hooks/exhaustive-deps
  const changes = changesOf(found.library, columns, ticks);
  const rule = transferRule({ selected: chosen, source, destination, move, pending: changes.length, arranging: found.arranging });
  const tick = (row: LibraryRow, column: string, on: boolean) => {
    const next = { ...ticks };
    if (on === Boolean(row.cells[column]?.present)) delete next[boxKey(row.id, column)]; else next[boxKey(row.id, column)] = on;
    setTicks(next);
  };
  const tickColumn = (column: Column, on: boolean) => {
    const next = { ...ticks };
    for (const row of found.library) {
      if (!row.cells[column.name] || row.cells[column.name].why) continue;
      if (on === Boolean(row.cells[column.name].present)) delete next[boxKey(row.id, column.name)]; else next[boxKey(row.id, column.name)] = on;
    }
    setTicks(next);
  };
  const header = (label: string, key: 'file' | 'size' | 'says') => (
    <button type="button" className="font-semibold" aria-sort={sort === key ? 'ascending' : sort === `-${key}` ? 'descending' : undefined}
      onClick={() => setSort(sort === key ? `-${key}` : key as Sort)}>{label}{sort === key ? ' ▲' : sort === `-${key}` ? ' ▼' : ''}</button>
  );
  const everyShown = rows.length > 0 && chosen.length === rows.length;

  return (
    <div id="files-storage" className="mt-3" data-arranging={found.arranging ? 'true' : 'false'}>
      {!columns.some((column) => column.name === 'storage') && (
        <div role="status" className="mb-3"><Alert tone="info" title="No model storage folder is set up.">
          <a href={`/settings?file_machine=${encodeURIComponent(found.artifact_machine)}#model-files`}>Set one</a> to keep every model file there; other nodes then hold copies of some of them.
        </Alert></div>
      )}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Input id="files-search" type="search" className="min-w-48 flex-1" placeholder="Search files…" aria-label="Search files" value={search} onChange={(event) => setSearch(event.target.value)} />
        <NativeSelect id="files-source" aria-label="From" value={source} onChange={(event) => { setFrom(event.target.value); setOperation('copy'); }}
          choices={[{ value: '', label: 'All locations' }, ...columns.map((column) => ({ value: column.name, label: column.label, disabled: Boolean(column.why) }))]} />
        <span className="text-sm text-text-muted" aria-live="polite" data-selected-count>{chosen.length ? `${chosen.length} ${chosen.length === 1 ? 'file' : 'files'} selected` : `${rows.length} files · select to transfer`}</span>
      </div>
      <Table id="files-storage-table" label="Model files" empty={fileType ? 'No matching model files found.' : found.library.length ? 'No files match this search or location.' : 'No model files found.'}
        head={[
          <input type="checkbox" aria-label="Select all visible files" checked={everyShown} disabled={!rows.length}
            ref={(box) => { if (box) box.indeterminate = chosen.length > 0 && !everyShown; }}
            onChange={(event) => setSelected(event.target.checked ? new Set(rows.map((row) => row.id)) : new Set())} />,
          header('File', 'file'), header('Size', 'size'), header('It says it is', 'says'),
          ...columns.map((column, index) => (
            <span key={column.name} className="block whitespace-nowrap text-center" title={column.why}>{column.label}
              <input type="checkbox" className="mx-auto mt-1 block" data-check-column={index} aria-label={`Tick every ${column.label} box`} disabled={Boolean(column.why)}
                checked={found.library.some((row) => row.cells[column.name] && !row.cells[column.name].why) && found.library.every((row) => !row.cells[column.name] || row.cells[column.name].why || ticked(row, column.name, ticks))}
                onChange={(event) => tickColumn(column, event.target.checked)} /></span>
          )),
        ]}>
        {rows.map((row) => <StorageRow key={row.id} row={row} found={found} ticks={ticks} selected={selected.has(row.id)}
          onSelect={(on) => { const next = new Set(selected); if (on) next.add(row.id); else next.delete(row.id); setSelected(next); }} onTick={tick} />)}
      </Table>
      {found.library.length > 0 && (
        <>
          <div className="mt-3 flex flex-wrap items-end gap-2">
            <Labelled id="files-destination" label="To">
              <NativeSelect id="files-destination" value={destination} onChange={(event) => setDestination(event.target.value)}
                choices={columns.map((column) => ({ value: column.name, label: column.label, disabled: Boolean(column.why) }))} />
            </Labelled>
            <Labelled id="files-operation" label="Action">
              <NativeSelect id="files-operation" data-file-operation="" value={move ? 'move' : 'copy'} onChange={(event) => setOperation(event.target.value as 'copy' | 'move')}
                choices={[{ value: 'copy', label: 'Copy' }, { value: 'move', label: 'Move', disabled: !moving }]} />
            </Labelled>
            <TwoClickButton id="files-transfer" variant="primary" label={`${move ? 'Move' : 'Copy'} selected${chosen.length ? ` (${chosen.length})` : ''}`}
              confirm={`${move ? 'Move' : 'Copy'} ${chosen.length} ${chosen.length === 1 ? 'file' : 'files'}?`} disabled={rule.disabled || busy}
              onConfirm={() => void send({ do: 'transfer', rows: chosen.map((row) => row.id), source, destination, mode: move ? 'move' : 'copy' }, () => setSelected(new Set()))} />
            <span className="text-sm text-text-muted" data-transfer-note>{rule.note}</span>
          </div>
          {/* Kept in the page while hidden, so a running change shows Apply changes disabled rather than gone. */}
          <div className="mt-3 flex flex-wrap items-center gap-2" data-matrix-changes hidden={!changes.length}>
              <TwoClickButton id="files-apply" label="Apply changes" confirm="Are you sure? Apply changes" disabled={found.arranging || busy || !changes.length}
                title={found.arranging ? 'A bulk change is running. Wait for it to finish.' : undefined}
                onConfirm={() => void send({ do: 'arrange', changes, type: fileType }, () => setTicks({}))} />
              <Button type="button" variant="ghost" onClick={() => setTicks({})}>Undo changes</Button>
              <span className="text-sm text-text-muted" aria-live="polite" data-file-boxes-summary>{changeSummary(changes)}</span>
          </div>
        </>
      )}
    </div>
  );
}

/** One file of the Storage view: its name and state, what it says it is, and a box for each place it can be. */
function StorageRow({ row, found, ticks, selected, onSelect, onTick }: {
  row: LibraryRow; found: Found; ticks: Ticks; selected: boolean; onSelect: (on: boolean) => void; onTick: (row: LibraryRow, column: string, on: boolean) => void;
}) {
  const copies = Object.values(row.copies).flat();
  const seen = new Set<string>();
  const unique = copies.filter((copy) => { const key = `${copy.machine}:${copy.path}`; if (seen.has(key)) return false; seen.add(key); return true; });
  const used = copies.some((copy) => copy.used_by?.length);
  const stored = row.machine === found.artifact_machine;
  return (
    <Tr data-file-row="" data-name={row.relative.toLowerCase()}>
      <Td><input type="checkbox" aria-label={`Select ${row.name}`} checked={selected} onChange={(event) => onSelect(event.target.checked)} /></Td>
      <Td className="break-all">
        {stored ? <a href={`/file?path=${encodeURIComponent(row.path).replace(/%2F/g, '/')}`}>{row.relative}</a> : row.relative}
        {!row.stored && <> <Badge tone="warning">not in storage</Badge></>}
        {unique.map((copy) => (
          <span key={`${copy.machine}:${copy.path}`}>
            {copy.moving && <> <Badge tone="highlight">{copy.moving.copy ? 'copying' : 'moving'} to {copy.moving.to}, {copy.moving.of ? Math.floor((100 * copy.moving.done) / copy.moving.of) : 100}%</Badge></>}
            {copy.transfer_failure && <span className="block text-danger" role="alert">Transfer failed: {copy.transfer_failure}</span>}
          </span>
        ))}
        {stored && row.what === 'model' && !used && !row.unreadable && (
          <a className="ml-2 text-sm" href={`/models?file=${encodeURIComponent(row.path)}&trained=${row.facts?.trained_context ?? ''}`}>Add model</a>
        )}
      </Td>
      <Td>{size(row.size)}</Td>
      <Td>{row.unreadable ? <span className="text-danger">{row.unreadable}</span> : (
        <>{row.facts?.name ?? ''} <small className="text-text-muted">{row.facts?.size_label ?? ''} · {row.what}</small>
          {row.facts?.conversion && CONVERSIONS[row.facts.conversion] && <> <Badge tone={row.facts.conversion === 'verified' ? 'success' : ['refused', 'failed'].includes(row.facts.conversion) ? 'danger' : 'warning'}>
            <span title={row.facts.why}>{CONVERSIONS[row.facts.conversion]}</span></Badge></>}</>
      )}</Td>
      {found.library_columns.map((column, index) => {
        const box = row.cells[column.name] ?? {};
        return (
          <Td key={column.name} className="text-center" title={box.why}>
            <input type="checkbox" data-column={index} aria-label={`${row.name} in ${column.label}${box.why ? `: ${box.why}` : ''}`}
              checked={ticked(row, column.name, ticks)} disabled={Boolean(box.why)} onChange={(event) => onTick(row, column.name, event.target.checked)} />
            {box.step ? <small className="block text-highlight">{STEPS[box.step.state] ?? box.step.state}{box.step.state === 'copying' && box.step.of ? ` ${Math.floor((100 * (box.step.done ?? 0)) / box.step.of)}%` : ''}</small>
              : box.used ? <small className="block text-text-muted">in use</small> : null}
          </Td>
        );
      })}
    </Tr>
  );
}
