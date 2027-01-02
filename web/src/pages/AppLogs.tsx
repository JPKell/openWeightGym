import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Button, PageHeader, Skeleton } from '@jpkell/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { shellQuery } from '../api';
import { Labelled } from '../components/Labelled';
import { ButtonLink } from '../components/links';
import { exportEntries, LogExplorer, LogWindow, useLogView, type Entries, type Entry } from '../components/LogExplorer';
import { NativeSelect } from '../components/NativeSelect';
import { keepInAddress, useAddress } from '../hooks/address';

/** `GET /api/v1/apps/logs`. */
export interface AppLog {
  apps: { name: string; title: string }[]; app: string; services: string[]; service: string; lines: string;
  at: string; before: number; after: number; truncated: boolean; problem: string; journal: Entries;
}

const NONE: Entry[] = [];
const FETCHED = ['app', 'service', 'lines', 'at', 'before', 'after'];

/** The address's own parameters as the API takes them; the view's (find, level, order, wrap, page) stay in the page. */
export function appLogQuery(search: string): string {
  const asked = new URLSearchParams(search);
  return new URLSearchParams(FETCHED.flatMap((name) => asked.get(name) ? [[name, asked.get(name)!]] : [])).toString();
}

/**
 * App logs (Apps → Logs, `/apps/logs`): what one app of the suite printed, from its containers on the front machine, in the
 * same explorer as System logs. Read-only; the address holds the app, the container, how much is read and the view.
 */
export function AppLogs() {
  const query = appLogQuery(useAddress());
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const result = useQuery({
    queryKey: ['app-logs', query], placeholderData: keepPreviousData,
    queryFn: () => apiFetch<AppLog>('/api/v1/apps/logs' + (query ? `?${query}` : '')),
  });
  const data = result.data;
  const { filtered } = useLogView(data?.journal.entries ?? NONE);
  const [exported, setExported] = useState('');
  const title = data?.apps.find((one) => one.name === data.app)?.title ?? data?.app ?? '';
  const services = data ? [...new Set([...data.services, ...(data.service ? [data.service] : [])])] : [];
  return (
    <div id="app-log-explorer" className="flex flex-col gap-4">
      <PageHeader title="App logs" actions={<>
        <ButtonLink href="/docs/monitoring/apps">Help</ButtonLink>
        <Button id="export" disabled={!filtered.length} onClick={() => data && setExported(exportEntries(filtered, `app-logs-${data.app}`))}>Export filtered logs</Button>
        <Button id="refresh" variant="primary" onClick={() => void result.refetch()} disabled={result.isFetching}>Refresh</Button>
      </>} />
      {result.isError && <Alert tone="danger" title={result.error instanceof ApiError ? result.error.message : "The apps' logs are not answering."} />}
      {!data ? !result.isError && <Skeleton className="h-96" /> : (
        <>
          {data.problem && <Alert tone="danger" title={data.problem} />}
          {data.apps.length > 0 && (
            <LogWindow data={data} preferences={preferences}>
              <Labelled id="app" label="App">
                <NativeSelect id="app" value={data.app} onChange={(event) => keepInAddress({ app: event.target.value, service: null, page: null })}
                  choices={data.apps.map((one) => ({ value: one.name, label: one.title }))} />
              </Labelled>
              <Labelled id="service" label="Container">
                <NativeSelect id="service" value={data.service} onChange={(event) => keepInAddress({ service: event.target.value, page: null })}
                  choices={[{ value: '', label: 'All containers' }, ...services.map((name) => ({ value: name, label: name }))]} />
              </Labelled>
            </LogWindow>
          )}
          {data.truncated && <p id="older-left-out" className="m-0 text-sm text-text-muted">Only the newest {data.lines} lines of each container are shown.
            Choose more lines or a shorter time to see others.</p>}
          {data.app && <LogExplorer journal={data.journal} preferences={preferences} note={exported}
            facts={(entry) => [['App', title], ['Container', entry.source]]} where={(entry) => `${title}, ${entry.source}`}
            empty={{ title: 'Nothing printed', text: 'Choose another container or time window. A deployment starts a new log.' }} />}
        </>
      )}
    </div>
  );
}
