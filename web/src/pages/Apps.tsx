import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Badge, Card, PageHeader, Skeleton, StatTile } from '@jpkell/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ButtonLink } from '../components/links';
import { Sub, Table, Td, Tr } from '../components/Table';
import { usePolling } from '../hooks/polling';

/** One app's catalogue entry (weightroom/suite_apps.py `Entry`, without its health address). */
export interface AppEntry {
  key: string; title: string; url: string; machine: string; lan_ip: string;
  address: string; port: number; sensitivity: string; note: string;
}

export type AppState = 'ok' | 'degraded' | 'down' | 'unreachable';

/** One row of `GET /api/v1/apps`: the entry and how it last answered /health/ready. */
export interface AppRow {
  entry: AppEntry; state: AppState; state_for: string; detail?: string | null;
  version?: string | null; standards?: string | null; up_for: string; took_ms?: number | null;
}

export interface AppsPage { rows: AppRow[]; counts: Record<AppState, number>; total: number; problems: string[] }

export const appsQuery = { queryKey: ['apps'] as const, queryFn: () => apiFetch<AppsPage>('/api/v1/apps') };

const STATE: Record<AppState, { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral' }> = {
  ok: { label: 'Healthy', tone: 'success' },
  degraded: { label: 'Degraded', tone: 'warning' },
  down: { label: 'Down', tone: 'danger' },
  unreachable: { label: 'Not answering', tone: 'neutral' },
};

const bare = (url: string) => url.replace(/^https?:\/\//, '');

/**
 * Apps (Monitoring → Apps): the suite's apps from the `[apps.NAME]` tables of the settings file and
 * how each answers /health/ready, refreshed every ten seconds. Read-only: nothing here changes an app.
 */
export function Apps() {
  const every = usePolling(10_000);
  const page = useQuery({ ...appsQuery, placeholderData: keepPreviousData, refetchInterval: every });
  const data = page.data;
  const error = page.error instanceof ApiError || page.error instanceof Error ? page.error.message : '';
  return (
    <div data-apps-page>
      <PageHeader title="Apps" actions={<ButtonLink href="/docs/monitoring/apps">Help</ButtonLink>} />
      {error && <div className="mb-4"><Alert tone="danger" title="The apps could not be checked">{error}</Alert></div>}
      {!data && !error && <Skeleton lines={6} />}
      {data && (
        <div id="apps-status">
          <section aria-label="Apps by state" className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
            <StatTile label="Apps" value={data.total} unit="in the catalogue" />
            <StatTile label="Healthy" value={data.counts.ok} tone="success" />
            <StatTile label="Degraded" value={data.counts.degraded} unit="working with reduced function" tone="warning" />
            <StatTile label="Down" value={data.counts.down} tone="danger" />
            <StatTile label="Not answering" value={data.counts.unreachable} />
          </section>
          {data.problems.map((problem) => <div key={problem} className="mb-3"><Alert tone="warning" title={problem} /></div>)}
          <Card title="Status">
            <Table id="apps-table" label="Apps" head={['App', 'State', 'Where it runs', 'Version', 'Up for', 'Latency', 'Level']} empty={
              <>No apps are listed. Add an [apps.NAME] table for each one to settings/weightroom.toml and restart Weight Room;
                settings/examples/weightroom.toml has the suite's apps.</>}>
              {data.rows.map(({ entry, ...row }) => (
                <Tr key={entry.key} data-app={entry.key}>
                  <Td>
                    {entry.url ? <a href={entry.url} rel="noopener">{entry.title}</a> : entry.title}
                    <Sub>{bare(entry.url)}{entry.note ? ` · ${entry.note}` : ''}</Sub>
                  </Td>
                  <Td>
                    <Badge tone={STATE[row.state].tone}>{STATE[row.state].label}</Badge>
                    <Sub>for {row.state_for}{row.detail ? ` · ${row.detail}` : ''}</Sub>
                  </Td>
                  <Td>
                    {entry.machine || '—'}
                    <Sub>{entry.lan_ip ? `${entry.lan_ip} · ` : ''}{entry.address}{entry.port ? `:${entry.port}` : ''}</Sub>
                  </Td>
                  <Td>{row.version || '—'}{row.standards && <Sub>standards {row.standards}</Sub>}</Td>
                  <Td className="tabular whitespace-nowrap">{row.up_for}</Td>
                  <Td className="tabular whitespace-nowrap">{row.took_ms != null ? `${row.took_ms} ms` : '—'}</Td>
                  <Td>{entry.sensitivity || '—'}</Td>
                </Tr>
              ))}
            </Table>
          </Card>
        </div>
      )}
    </div>
  );
}
