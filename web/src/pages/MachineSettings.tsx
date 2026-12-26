import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Button, Card, Input, PageHeader, Skeleton, Switch } from '@jpkell/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { shellQuery } from '../api';
import { Labelled } from '../components/Labelled';
import { machineValueShown, MachineValues, type MachineProgram } from '../components/MachineValues';
import { NativeSelect } from '../components/NativeSelect';
import { keepInAddress, useAddressState } from '../hooks/address';
import { nodeName } from './requests/api';
import { wordsOf } from './settings/api';

/** `GET /api/v1/settings/machine` (weightroom/app.py `machine_settings_api`). */
export interface MachineSettingsFound { nodes: string[]; machine: string; problem: string; programs: MachineProgram[] }

export const machineSettingsQuery = (machine: string) => ({
  queryKey: ['settings', 'machine', machine] as const,
  queryFn: () => apiFetch<MachineSettingsFound>(`/api/v1/settings/machine${machine ? `?machine=${encodeURIComponent(machine)}` : ''}`),
});

/**
 * Machine configuration (Settings → Machine configuration): one node's file values, read-only, with where each came
 * from, its site override and its default. The node, Find a setting and Changed only are kept in the address.
 */
export function MachineSettings() {
  const [machine] = useAddressState('machine');
  const [query, setQuery] = useAddressState('q');
  const [changedOnly, setChangedOnly] = useAddressState('changed');
  const [said] = useAddressState('said');
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const found = useQuery({ ...machineSettingsQuery(machine), placeholderData: keepPreviousData });
  const data = found.data;
  const words = wordsOf(query);
  const filtering = words.length > 0 || changedOnly === '1';
  const rows = data?.programs.flatMap((program) => program.settings.map((row) => ({ program: program.program, row }))) ?? [];
  const count = rows.filter(({ program, row }) => machineValueShown(program, row, words, changedOnly === '1')).length;

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4">
      <PageHeader title="Machine configuration" />
      {said && <Alert tone="success" title={said} action={<Button variant="ghost" onClick={() => keepInAddress({ said: null })}>Dismiss</Button>} />}
      <Card title="Machine">
        <div className="flex flex-wrap items-end gap-3">
          <Labelled id="machine-settings" label="Filter node">
            <NativeSelect id="machine-settings" value={data?.machine ?? (machine || 'front')} disabled={!data}
              onChange={(event) => keepInAddress({ machine: event.target.value }, { machine: 'front' })}
              choices={(data?.nodes ?? ['front']).map((node) => ({ value: node, label: nodeName(node) }))} />
          </Labelled>
        </div>
        <p className="mb-0 text-sm text-text-muted">File values are read-only. Site overrides appear beside their file values. After editing a machine file, use the service’s restart command on that machine.</p>
      </Card>
      <div className="flex flex-wrap items-end gap-4 rounded-md border border-border bg-surface p-3" aria-label="Filter settings" role="search">
        <Labelled id="settings-search" label="Find a setting" className="min-w-0 grow shrink basis-18rem">
          <Input id="settings-search" type="search" placeholder="Search names, keys and sources…" maxLength={256} autoComplete="off"
            value={query} onChange={(event) => setQuery(event.target.value.slice(0, 256))} />
        </Labelled>
        <Switch id="settings-changed" label="Changed only" checked={changedOnly === '1'} onCheckedChange={(on) => setChangedOnly(on ? '1' : '')} />
        <span className="text-sm text-text-muted" role="status" aria-live="polite">{rows.length ? `${count} setting${count === 1 ? '' : 's'} shown` : ''}</span>
        {filtering && <Button onClick={() => keepInAddress({ q: null, changed: null })}>Clear filters</Button>}
      </div>
      {found.isError && <Alert tone="danger" title={found.error instanceof ApiError ? found.error.message : 'Machine settings could not be loaded.'} />}
      {found.isPending && <Skeleton lines={8} />}
      {data?.problem && <div role="status"><Alert tone="warning" title={data.problem} /></div>}
      {data && filtering && count === 0 && rows.length > 0 && (
        <p className="text-text-muted" role="status" data-settings-no-match>No matching settings. Clear the filters to see every setting in this view.</p>
      )}
      {data && <MachineValues programs={data.programs} node={data.machine} preferences={preferences} words={words} changedOnly={changedOnly === '1'} />}
    </div>
  );
}
