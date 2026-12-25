import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Button, Card, PageHeader, Skeleton } from '@jpkell/ui';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { shellQuery } from '../api';
import { ButtonLink } from '../components/links';
import { Sub, Table, Td, Th, Tr } from '../components/Table';
import { TwoClickButton } from '../components/TwoClickButton';
import { keepInAddress, useAddressState } from '../hooks/address';
import { usePolling } from '../hooks/polling';
import { formatInstant } from '../time';
import { nodeName } from './requests/api';

/** One recorded change (`GET /api/v1/settings/history`): its old and new override as written. */
export interface Change { id: number; at: string | null; user: string; node: string; program: string; name: string; old: string; new: string; can_revert: boolean }
export interface History { before: number; changes: Change[] }
/** What a preview, an import or a revert said (`POST /api/v1/settings/history`). */
export interface Transfer {
  said: string; failed: boolean; document: string;
  preview: { node: string; program: string; name: string; old: string; new: string }[];
  ignored: { node: string; program: string; name: string }[];
}

export const historyQuery = (before: string) => ({
  queryKey: ['settings', 'history', before] as const,
  queryFn: () => apiFetch<History>(`/api/v1/settings/history${before ? `?before=${encodeURIComponent(before)}` : ''}`),
});
const transfer = (body: Record<string, string | number>) => apiFetch<Transfer>('/api/v1/settings/history', { method: 'POST', json: body });

/**
 * Settings history (Settings → Settings history): every recorded change with a guarded Revert, and a transfer of the
 * site overrides — Export JSON, then Preview import and Confirm import, each change checked by its own service first.
 * The list is read again every 15 seconds; what is typed into Import JSON and a preview stay while it is.
 */
export function SettingsHistory() {
  const [before] = useAddressState('before');
  const [said, setSaid] = useAddressState('said');
  const [failed] = useAddressState('failed');
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const queryClient = useQueryClient();
  const found = useQuery({ ...historyQuery(before), placeholderData: keepPreviousData, refetchInterval: usePolling(15_000) });
  const [document, setDocument] = useState('');
  const [result, setResult] = useState<Transfer | null>(null);
  const [problem, setProblem] = useState('');
  const act = useMutation({
    mutationFn: transfer,
    onSuccess: (answer) => {
      setResult(answer); setProblem('');
      if (!answer.preview.length) setDocument('');
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
    onError: (error) => { setResult(null); setProblem(error instanceof ApiError ? error.message : 'Settings are unavailable. Retry after the service answers.'); },
  });
  const data = found.data;
  const message = problem || result?.said || said;
  const bad = Boolean(problem) || (!result && failed === '1');

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4">
      <PageHeader title="Settings history" />
      {message && (
        <Alert tone={bad ? 'danger' : 'success'} title={message}
          action={<Button variant="ghost" onClick={() => { setProblem(''); setResult(null); keepInAddress({ said: null, failed: null }); setSaid(''); }}>Dismiss</Button>} />
      )}
      <Card title="Transfer settings">
        <p className="mt-0 text-sm text-text-muted">Export site overrides across the control node and compute nodes. Machine files and secrets are excluded. Import changes only the listed overrides; retired settings are ignored.</p>
        <ButtonLink href="/settings/history?export=json">Export JSON</ButtonLink>
        <form className="mt-3 flex flex-col gap-2" onSubmit={(event) => { event.preventDefault(); act.mutate({ do: 'preview', document }); }}>
          <label className="text-sm font-semibold" htmlFor="settings-import">Import JSON</label>
          <textarea id="settings-import" name="document" rows={5} required maxLength={65536} spellCheck={false} value={document}
            onChange={(event) => { setDocument(event.target.value); setResult(null); }}
            className="w-full rounded-md border border-border-strong bg-surface-raised p-2 font-mono text-sm text-text" />
          <div><Button type="submit" variant="primary" disabled={act.isPending}>Preview import</Button></div>
        </form>
      </Card>
      {result && result.ignored.length > 0 && (
        <Card title="Ignored retired settings">
          <ul className="m-0">{result.ignored.map((row) => <li key={`${row.node}:${row.program}:${row.name}`}>{nodeName(row.node)} · {row.program} · {row.name}</li>)}</ul>
        </Card>
      )}
      {result && result.preview.length > 0 && (
        <Card title="Validated preview">
          <Table label="Validated preview" head={['Node / service', 'Setting', 'Previous override', 'New override']} empty="">
            {result.preview.map((row) => (
              <Tr key={`${row.node}:${row.program}:${row.name}`}>
                <Td>{nodeName(row.node)} · {row.program}</Td>
                <Th scope="row"><code>{row.name}</code></Th>
                <Td className="break-words"><code>{row.old}</code></Td>
                <Td className="break-words"><code>{row.new}</code></Td>
              </Tr>
            ))}
          </Table>
          <div className="mt-3">
            <TwoClickButton variant="primary" label="Confirm import" confirm="Apply the settings in this preview?" disabled={act.isPending}
              onConfirm={() => act.mutate({ do: 'confirm', document: result.document })} />
          </div>
        </Card>
      )}
      <section id="settings-history-list" aria-label="Changes">
        <Card title="Changes">
          {found.isError && <Alert tone="danger" title={found.error instanceof ApiError ? found.error.message : 'Settings history is unavailable. Refresh to retry.'} />}
          {found.isPending ? <Skeleton lines={6} /> : data && (
            <>
              <Table label="Settings changes" head={['When / who', 'Node / service', 'Setting', 'Old → new override', 'Action']} empty="No settings changes on record.">
                {data.changes.map((row) => (
                  <Tr key={row.id} data-setting-changed="true">
                    <Td className="break-words">{row.at ? formatInstant(row.at, preferences) : '—'}<Sub>{row.user}</Sub></Td>
                    <Td className="break-words">{nodeName(row.node)}<Sub>{row.program}</Sub></Td>
                    <Th scope="row"><code>{row.name}</code></Th>
                    <Td className="break-words"><code>{row.old}</code> → <code>{row.new}</code></Td>
                    <Td>{row.can_revert
                      ? <TwoClickButton label="Revert change" confirm={`Restore the prior override for ${row.name}?`} disabled={act.isPending}
                          onConfirm={() => act.mutate({ do: 'revert', entry: row.id, name: row.name })} />
                      : <span className="text-sm text-text-muted">Prior value unavailable</span>}</Td>
                  </Tr>
                ))}
              </Table>
              <div className="mt-3 flex gap-2">
                <ButtonLink href="/settings/history">Latest changes</ButtonLink>
                {data.before > 0 && <ButtonLink href={`/settings/history?before=${data.before}`}>Older changes</ButtonLink>}
              </div>
            </>
          )}
        </Card>
      </section>
    </div>
  );
}
