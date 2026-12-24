import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Badge, Button, PageHeader, Skeleton } from '@jpkell/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { TwoClickSubmit } from '../components/TwoClickSubmit';
import { keepInAddress, useAddressState } from '../hooks/address';
import { usePolling } from '../hooks/polling';

/** One service, engine or tool as a node reports it (loadcoach/components.py). */
export interface ComponentRow {
  id: string; label: string; installed: boolean;
  version?: string | null; version_error?: string | null;
  state?: string | null; unit?: string | null; scope?: string | null; detail?: string | null;
  available?: boolean; enabled?: boolean; build?: string | null; why?: string | null;
}

export interface ComponentNode {
  name: string; state: string; state_words: string; hostname?: string | null; with_front?: boolean;
  answering: boolean; why?: string | null;
  receipt?: { topology?: string; mode?: string; installed?: string; services?: string } | null;
  services?: ComponentRow[]; engines?: ComponentRow[]; tools?: ComponentRow[];
}

/** `GET /api/v1/components`. */
export interface ComponentsPage {
  nodes: ComponentNode[]; services: ComponentRow[]; engines: ComponentRow[];
  may_restart: boolean; control_restarts: string[];
}

export const componentsQuery = { queryKey: ['components'] as const, queryFn: () => apiFetch<ComponentsPage>('/api/v1/components') };

const TOPOLOGY: Record<string, string> = { all: 'control node and compute', front: 'Control node', compute: 'compute' };
const TONE = { good: 'text-success', bad: 'text-danger', other: 'text-text-muted' } as const;

function Have({ installed }: { installed: boolean | null }) {
  if (installed === null) return <Badge tone="warning">Unknown</Badge>;
  return installed ? <Badge tone="success" icon="check">Installed</Badge> : <Badge>Not installed</Badge>;
}

/** How an installed service or engine is doing; where it was found, or why it cannot be used, on hover. */
function How({ row, kind }: { row: ComponentRow; kind: string }) {
  if (!row.installed) return null;
  let word: string, tone: keyof typeof TONE, told: string;
  if (kind === 'services') {
    word = row.state || 'unknown';
    tone = row.state === 'running' ? 'good' : row.state === 'failed' ? 'bad' : 'other';
    told = [row.unit, row.scope === 'system' ? 'system manager' : row.scope === 'user' ? 'own manager' : '', row.detail].filter(Boolean).join(' · ');
  } else {
    word = row.available ? 'ready' : !row.enabled ? 'turned off' : 'not usable';
    tone = row.available ? 'good' : !row.enabled ? 'other' : 'bad';
    told = [row.build && `build ${row.build}`, row.why].filter(Boolean).join(' · ');
  }
  return <span className={`text-xs ${TONE[tone]}`} title={told || undefined}>{word}</span>;
}

function Listing({ title, kind, rows, answering, listed = [], node, page }: {
  title: string; kind: 'services' | 'engines' | 'tools'; rows: ComponentRow[]; answering: boolean; listed?: string[]; node: string; page: ComponentsPage;
}) {
  const count = rows.filter((row) => row.installed).length;
  const restartable = (row: ComponentRow) => kind === 'services' && row.installed && page.may_restart
    && (node !== 'front' || page.control_restarts.includes(row.id));
  return (
    <table className="mb-3 w-full text-[0.8125rem] last:mb-0" aria-label={`${title} ${kind}`}>
      <caption className="pb-1 text-left font-semibold">
        {kind[0].toUpperCase() + kind.slice(1)}{answering && <span className="font-normal text-text-muted"> · {count} of {rows.length} installed</span>}
      </caption>
      <tbody>
        {rows.map((row) => {
          const installed = answering ? row.installed : null;
          return (
            <tr key={row.id} data-component={row.id}>
              <th scope="row" className="py-1 pr-1 text-left font-normal">
                <span className={installed === false ? 'text-text-muted' : undefined}>{row.label}</span>
                {kind === 'services' && <> <code className="text-xs text-text-muted">{row.id}</code></>}
                {installed && <div className="break-all text-xs text-text-muted" title={row.version_error || undefined}>Version: {row.version || 'Unknown'}</div>}
                {installed === false && listed.includes(row.id) && (
                  <div className="text-xs text-warning">The install receipt lists it, but systemd has no unit for it.</div>
                )}
              </th>
              <td className="w-px whitespace-nowrap px-1 py-1 text-right"><Have installed={installed} /></td>
              <td className="w-px min-w-[4.5rem] whitespace-nowrap py-1 pl-1 text-right">
                {answering && <How row={row} kind={kind} />}
                {restartable(row) && (
                  <div className="mt-2">
                    <TwoClickSubmit action={`/machine/services/${encodeURIComponent(row.id)}/restart`}
                      fields={{ return_to: '/system/components', ...(node === 'front' ? { control_node: '1' } : { node }) }}
                      label={`Restart ${row.id}`} confirm={`Restart ${row.id}? Active work may be interrupted.`} />
                  </div>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function NodeCard({ node, page }: { node: ComponentNode; page: ComponentsPage }) {
  const title = node.name === 'front' ? 'Control node' : node.name;
  const receipt = node.receipt ?? {};
  return (
    <article aria-label={title} className="min-w-0 rounded-lg border border-border bg-surface-raised p-3 shadow-sm">
      <div className="flex items-start gap-2">
        <h2 className="truncate text-base font-semibold" title={title}>{title}</h2>
        {node.name !== 'front' && <span className="ml-auto"><Badge tone={node.state === 'ready' ? 'success' : 'warning'}>{node.state_words}</Badge></span>}
      </div>
      <div className="mb-2 flex flex-wrap gap-x-3 text-sm text-text-muted">
        {node.hostname && <span>{node.hostname}</span>}
        {node.name !== 'front' && node.with_front && <span>Same machine as the control node</span>}
        {receipt.topology ? (
          <span>
            Installed as {TOPOLOGY[receipt.topology] ?? receipt.topology}{receipt.mode ? `, ${receipt.mode} mode` : ''}{receipt.installed ? `, ${receipt.installed.slice(0, 10)}` : ''}
          </span>
        ) : node.answering && <span>No install receipt</span>}
      </div>
      {!node.answering && <div className="mb-2"><Alert tone="warning" title={node.why || 'This machine did not answer.'} /></div>}
      <Listing title={title} kind="services" rows={(node.answering ? node.services : page.services) ?? []} answering={node.answering}
        listed={(receipt.services ?? '').split(',')} node={node.name} page={page} />
      <Listing title={title} kind="engines" rows={(node.answering ? node.engines : page.engines) ?? []} answering={node.answering} node={node.name} page={page} />
      {node.tools && node.tools.length > 0 && <Listing title={title} kind="tools" rows={node.tools} answering={node.answering} node={node.name} page={page} />}
    </article>
  );
}

/**
 * Components (System → Components): every service and engine on the control node and on each
 * compute node, installed or not, refreshed every 30 seconds. Reading it changes nothing and wakes
 * nothing; someone with `restart-services` may restart an installed service (two clicks).
 */
export function Components() {
  const every = usePolling(30_000);
  const page = useQuery({ ...componentsQuery, placeholderData: keepPreviousData, refetchInterval: every });
  const [said] = useAddressState('said');
  const [failed] = useAddressState('failed');
  const data = page.data;
  const error = page.error instanceof ApiError || page.error instanceof Error ? page.error.message : '';
  return (
    <div data-components-page>
      <PageHeader title="Components" description="Which services and engines control node and each compute node have installed, and which they do not." />
      {said && (
        <div className="mb-4" role="status">
          <Alert tone={failed ? 'danger' : 'info'} title={said}
            action={<Button variant="ghost" onClick={() => keepInAddress({ said: null, failed: null })}>Dismiss</Button>} />
        </div>
      )}
      {error && <Alert tone="danger" title="The machines could not be asked">{error}</Alert>}
      {!data && !error && (
        <div aria-busy="true"><p className="mb-2 text-text-muted">Asking each machine what it has installed…</p><Skeleton lines={8} /></div>
      )}
      {data && (
        <div id="components-report" className="@container">
          {data.nodes.length ? (
            <div className="grid grid-cols-1 gap-3 @[40rem]:grid-cols-2 @[62rem]:grid-cols-3 @[84rem]:grid-cols-4">
              {data.nodes.map((node) => <NodeCard key={node.name} node={node} page={data} />)}
            </div>
          ) : <p className="text-text-muted">No machines are configured.</p>}
        </div>
      )}
    </div>
  );
}
