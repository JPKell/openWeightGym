import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Button, PageHeader, Skeleton } from '@jpkell/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { shellQuery } from '../api';
import { AskModel } from '../components/AskModel';
import { Labelled } from '../components/Labelled';
import { exportEntries, LogExplorer, LogWindow, useLogView, type Entries, type Entry } from '../components/LogExplorer';
import { NativeSelect } from '../components/NativeSelect';
import { keepInAddress, useAddress } from '../hooks/address';
import { formatInstant } from '../time';
import { nodeName } from './requests/api';

const NONE: Entry[] = [];
/** `GET /api/v1/output`. */
export interface Journal {
  nodes: string[]; node: string; sources: string[]; source: string; lines: string; at: string; before: number; after: number;
  offline: boolean; fetched: string | null; problem: string; command: string; log: string; models: string[];
  journal: Entries;
}

const FETCHED = ['node', 'source', 'lines', 'at', 'before', 'after'];

/** The address's journal parameters, as the API takes them; the view's own (find, level, order, wrap, page) stay in the page. */
export function journalQuery(search: string): string {
  const asked = new URLSearchParams(search);
  return new URLSearchParams(FETCHED.flatMap((name) => asked.get(name) ? [[name, asked.get(name)!]] : [])).toString();
}
export const journalQueryOptions = (query: string) => ({
  queryKey: ['system-logs', query] as const,
  queryFn: () => apiFetch<Journal>('/api/v1/output' + (query ? `?${query}` : '')),
});

/**
 * System logs (`/output`): one program's journal on one node, searchable and paged, with the selected entry's whole
 * output and surroundings, and a local model to ask about it. The address holds what is fetched (node, source,
 * lines, the moment and its window) and the view (find, level, order, wrap, page).
 */
export function SystemLogs() {
  const query = journalQuery(useAddress());
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const result = useQuery({ ...journalQueryOptions(query), placeholderData: keepPreviousData });
  const data = result.data;
  const { filtered } = useLogView(data?.journal.entries ?? NONE);
  const [picked, setPicked] = useState<{ text: string; at: number } | null>(null);
  const [exported, setExported] = useState('');
  const area = useRef<HTMLDivElement>(null);

  return (
    <div id="system-log-explorer" className="flex flex-col gap-4">
      <PageHeader title="System logs" actions={<>
        <Button id="export" disabled={!filtered.length} onClick={() => data && setExported(exportEntries(filtered, `system-logs-${data.node}-${data.source}`))}>Export filtered logs</Button>
        <Button id="refresh" variant="primary" onClick={() => void result.refetch()} disabled={result.isFetching}>Refresh</Button>
      </>} />
      {result.isError && <Alert tone="danger" title={result.error instanceof ApiError ? result.error.message : 'System logs are not answering.'} />}
      {!data ? !result.isError && <Skeleton className="h-96" /> : (
        <>
          {data.problem && <Alert tone="danger" title={data.problem} />}
          {data.offline && <div id="journal-offline"><Alert tone="warning" title={`Node ${nodeName(data.node)} is unavailable.${data.fetched
            ? ` Showing logs last fetched ${formatInstant(data.fetched, preferences)}. These lines may be out of date.` : ' No logs have been fetched for these filters yet.'}`} /></div>}
          <LogWindow data={data} preferences={preferences}>
            <Labelled id="node" label="Node">
              <NativeSelect id="node" value={data.node} onChange={(event) => keepInAddress({ node: event.target.value })}
                choices={data.nodes.map((node) => ({ value: node, label: nodeName(node) }))} />
            </Labelled>
            <Labelled id="source" label="Source">
              <NativeSelect id="source" value={data.source} onChange={(event) => keepInAddress({ source: event.target.value })}
                choices={data.sources.map((name) => ({ value: name, label: name }))} />
            </Labelled>
          </LogWindow>
          <LogExplorer journal={data.journal} offline={data.offline} preferences={preferences} area={area}
            facts={(entry) => [['Node', nodeName(entry.node)], ['Source', entry.source]]} where={(entry) => `${entry.source} on ${nodeName(entry.node)}`}
            empty={{ title: data.offline ? 'No saved journal entries' : 'No journal entries', text: 'Choose another source or time window.' }}
            note={exported} actions={(entry) => data.models.length > 0 && !data.offline && <Button id="ask-entry" onClick={() => {
              setPicked({ text: entry.raw, at: Date.now() });
              requestAnimationFrame(() => { document.getElementById('analysis-panel')?.scrollIntoView?.({ block: 'nearest' }); document.getElementById('words')?.focus(); });
            }}>Ask a local model</Button>} />
          {data.command && (
            <details id="journal-command-disclosure" className="min-w-0">
              <summary className="cursor-pointer font-semibold">Journal command</summary>
              <pre className="mt-2 mb-2 overflow-auto rounded-md border border-border bg-surface-sunken p-2 text-xs"><code>{data.command}</code></pre>
              <p className="m-0 text-sm text-text-muted">Levels are inferred from text. Original output is preserved.{data.fetched ? ` Fetched ${formatInstant(data.fetched, preferences)}.` : ''}</p>
            </details>
          )}
          {data.log && !data.offline && <div id="analysis-panel"><AskModel log={data.log} models={data.models} lines={area} picked={picked} /></div>}
        </>
      )}
    </div>
  );
}
