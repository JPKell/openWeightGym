import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Button, Card, Input, PageHeader, Skeleton } from '@jpkell/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { shellQuery } from '../api';
import { Td, Th, Tr } from '../components/Table';
import { money } from './Usage';
import { keepInAddress, useAddressState } from '../hooks/address';
import { shown, wordsOf, type SettingRow, type SettingsSection } from './settings/api';
import { SectionCard, SettingsFilter, useSectionSaves } from './settings/Sections';

/** One allowance target as LoadCoach's report gives it (turnstile/allowances.py `tally`). */
export interface AllowanceRow {
  scope: 'user' | 'key' | 'group';
  subject: string;
  name: string;
  allowance: number;
  recorded: number;
  remaining: number | null;
  over_by: number | null;
  unknown_costs: number;
  unresolved: number;
  manage: boolean;
}

export interface AllowancesFound {
  mode: 'advisory' | 'warn' | 'block' | string;
  window_label: string;
  compute_synchronized: boolean;
  legacy_records: number;
  unattributed_keys: number;
  rows: AllowanceRow[];
  sections: SettingsSection[];
  may_restart: boolean;
}

const allowancesQuery = { queryKey: ['allowances'] as const, queryFn: () => apiFetch<AllowancesFound>('/api/v1/allowances') };

const MODES: Record<string, string> = {
  block: 'An exhausted allowance refuses hosted requests only. Local requests continue.',
  warn: 'Hosted responses carry an allowance header. Configured threshold notices respect personal preferences.',
};

const COLUMNS: { key: keyof AllowanceRow; label: string; end?: boolean }[] = [
  { key: 'scope', label: 'Scope' }, { key: 'name', label: 'Name' }, { key: 'allowance', label: 'Allowance USD', end: true },
  { key: 'recorded', label: 'Recorded USD', end: true }, { key: 'remaining', label: 'Remaining USD', end: true },
  { key: 'unknown_costs', label: 'Unknown costs', end: true }, { key: 'unresolved', label: 'Without ending', end: true },
];

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const Money = ({ value }: { value: number }) => <span title={`$${value.toFixed(6)} USD`}>{money(value)}</span>;

/**
 * Spending allowances (Settings → Spending allowances): the live policy (the allowance settings, for one who may
 * manage settings), then each user, key and group allowance one may see with what is recorded against it in the
 * window, and, where one may manage it, its own Save. The report is read when the page opens and on Refresh only,
 * so what is being typed is never replaced.
 */
export function Allowances() {
  const queryClient = useQueryClient();
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const found = useQuery({ ...allowancesQuery, staleTime: Infinity, refetchOnWindowFocus: false });
  const refetch = () => queryClient.invalidateQueries({ queryKey: ['allowances'] });
  const [query, setQuery] = useAddressState('q');
  const [changedOnly, setChangedOnly] = useAddressState('changed');
  const clearFilters = () => keepInAddress({ q: null, changed: null });
  const saves = useSectionSaves({ refetch, invalid: clearFilters });
  const data = found.data;
  const words = wordsOf(query);
  const filtering = words.length > 0 || changedOnly === '1';
  const visible = (row: SettingRow) => shown(row, saves.drafts, words, changedOnly === '1');
  const settings = (data?.sections ?? []).flatMap((section) => section.programs.flatMap((program) => program.settings));
  const count = settings.filter(visible).length;
  const [sort, setSort] = useState<{ key: keyof AllowanceRow | ''; down: boolean }>({ key: '', down: false });
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const [busy, setBusy] = useState('');

  const rows = [...(data?.rows ?? [])];
  if (sort.key) {
    const key = sort.key;
    rows.sort((a, b) => {
      const [left, right] = [a[key], b[key]];
      const order = typeof left === 'number' || typeof right === 'number' ? (Number(left ?? -1) - Number(right ?? -1)) : String(left).localeCompare(String(right));
      return sort.down ? -order : order;
    });
  }
  const target = (row: AllowanceRow) => `${row.scope}:${row.subject}`;

  const save = async (row: AllowanceRow) => {
    const text = typed[target(row)] ?? String(row.allowance);
    setBusy(target(row));
    setNotice(null);
    try {
      const answer = await apiFetch<{ said: string }>('/api/v1/allowances', { method: 'POST', json: { scope: row.scope, subject: row.subject, amount: Number(text) } });
      setTyped((before) => { const { [target(row)]: _, ...rest } = before; return rest; });
      await refetch();
      setNotice({ tone: 'success', text: `${row.name}: ${answer.said}` });
    } catch (error) {
      setNotice({ tone: 'danger', text: `${row.name}: ${error instanceof ApiError ? error.message : 'The allowance could not be saved. Try again.'}` });
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4">
      <PageHeader title="Spending allowances"
        actions={<Button onClick={() => void refetch()} disabled={found.isFetching}>{found.isFetching && data ? 'Refreshing…' : 'Refresh'}</Button>} />
      {notice && (
        <Alert tone={notice.tone} title={notice.text} action={<Button variant="ghost" onClick={() => setNotice(null)}>Dismiss</Button>} />
      )}
      {found.isError && (
        <Alert tone="danger" title="Allowances could not be loaded">{found.error instanceof ApiError ? found.error.message : 'Try again in a moment.'}</Alert>
      )}
      {found.isPending && <Skeleton lines={6} />}
      {data && (
        <>
          <p>
            {capital(data.mode)} allowances · {data.window_label} · USD. {MODES[data.mode] ?? 'Exceeding an advisory allowance does not refuse a request.'}{' '}
            No money is reserved; unknown and in-flight costs are excluded. Existing hosted spending ceilings still apply.
          </p>
          {settings.length > 0 && (
            <SettingsFilter query={query} setQuery={setQuery} changedOnly={changedOnly === '1'} setChangedOnly={(on) => setChangedOnly(on ? '1' : '')}
              shownCount={count} total={settings.length} clear={clearFilters} />
          )}
          {filtering && count === 0 && (
            <p className="text-text-muted" role="status" data-settings-no-match>No matching settings. Clear the filters to see every allowance setting.</p>
          )}
          {data.sections.map((section) => (
            <SectionCard key={section.key} section={section} saves={saves} mayRestart={data.may_restart} preferences={preferences}
              filtering={filtering} visible={visible} />
          ))}
          {!data.compute_synchronized && (
            <Alert tone="warning" title="Compute did not synchronize its latest records. These amounts may be stale; compute was not woken." />
          )}
          <Card>
            <div className="overflow-x-auto">
              <table id="allowances" aria-label="Spending allowances" className="w-full border-collapse text-sm">
                <thead>
                  <tr className="border-b border-border text-left">
                    {COLUMNS.map((column) => (
                      <th key={column.key} scope="col" className={column.end ? 'px-2 py-2 text-right' : 'px-2 py-2'}
                        aria-sort={sort.key === column.key ? (sort.down ? 'descending' : 'ascending') : undefined}>
                        <button type="button" className="font-semibold"
                          onClick={() => setSort({ key: column.key, down: sort.key === column.key ? !sort.down : Boolean(column.end) })}>
                          {column.label}
                        </button>
                      </th>
                    ))}
                    <th scope="col" className="px-2 py-2 font-semibold">Change</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.length ? rows.map((row) => (
                    <Tr key={target(row)} data-setting-changed={row.allowance ? 'true' : 'false'}>
                      <Td>{capital(row.scope)}</Td>
                      <Th>{row.name}</Th>
                      <Td className="text-right tabular-nums">{row.allowance ? <Money value={row.allowance} /> : 'Disabled'}</Td>
                      <Td className="text-right tabular-nums"><Money value={row.recorded} /></Td>
                      <Td className="text-right tabular-nums">
                        {row.remaining !== null ? <><Money value={row.remaining} />{row.over_by ? <span className="block text-warning"><Money value={row.over_by} /> over</span> : null}</> : '—'}
                      </Td>
                      <Td className="text-right tabular-nums">{row.unknown_costs}</Td>
                      <Td className="text-right tabular-nums">{row.unresolved}</Td>
                      <Td>
                        {row.manage ? (
                          <form className="flex gap-1" onSubmit={(event) => { event.preventDefault(); void save(row); }}>
                            <Input className="min-w-32" type="number" min={0} max={1_000_000_000} step="any" required
                              aria-label={`Allowance USD for ${row.name}`} value={typed[target(row)] ?? String(row.allowance)}
                              onChange={(event) => setTyped((before) => ({ ...before, [target(row)]: event.target.value }))} />
                            <Button type="submit" disabled={busy === target(row)}>Save</Button>
                          </form>
                        ) : <span className="text-sm text-text-muted">View only</span>}
                      </Td>
                    </Tr>
                  )) : (
                    <tr><td colSpan={COLUMNS.length + 1} className="px-2 py-4 text-text-muted">No current allowance targets in your access scope.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </Card>
          <p className="text-sm text-text-muted">
            Remaining is allowance minus recorded request cost, clamped to zero. It may overstate the allowance left: missing costs, unfinished or
            unrecorded requests and delayed delivery can understate spending. Only retained ordinary request records count; mock/model-rate prices,
            isolated benchmark probes and plugin-adaptor estimates are excluded. Recorded costs may include estimates saved at request time; known
            $0 is retained. Cancellation and retries keep their own recorded costs. “Without ending” includes lost endings and does not prove a
            request is still running.
          </p>
          <p className="text-sm text-text-muted">
            Users and persistent keys follow stable identities across account renames. New attribution starts with matching control node and compute
            deployment; older records without stable account attribution are excluded from user/key amounts ({data.legacy_records} in your visible
            history during this window). Pooled groups use the group recorded on each request, without inferring historical membership. Each request
            can contribute to its user, key and group allowance: these rows must not be added together. Requests without key attribution (including
            background work): {data.unattributed_keys} in your visible history. Session-specific policies are not configured here.
          </p>
          <p className="text-sm text-text-muted">
            Set 0 to disable an allowance. Members can view their own user/key rows and their group's pooled allowance; log readers can view all rows.
            Saving requires log access and the corresponding user/group management permission. The page refreshes only when requested.{' '}
            <a href="/usage">Usage report</a>
          </p>
        </>
      )}
    </div>
  );
}
