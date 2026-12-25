import { Badge, Card } from '@jpkell/ui';
import type { TimePreferences } from '../time';
import { formatInstant } from '../time';
import { Sub, Table, Td, Th, Tr } from './Table';

/** One read-only file value with where it came from (`weightroom/settings_views.py` `machine_values_view`). */
export interface MachineValue {
  name: string; label: string; tier: string; file: string; source: string; override: string | null; default: string | null;
  differs: boolean; retired: boolean; derived: boolean; deprecated: boolean; pending_since: string | null; changed: boolean;
}
export interface MachineProgram { program: string; seen: string | null; settings: MachineValue[] }

/**
 * The Jinja `settings_machine_values.html` inspection: a card per program with each setting's file value and source,
 * its site override, its default (and whether it differs) and its status marks. `node` names where to restart:
 * `front` is the control node. A settings search (`words`, every one in the program, name, label or source) and
 * Changed only (differs from its default, or overridden) narrow the rows; a card with none left is left out.
 * Used by Security and sign-in and Machine configuration.
 */
export function machineValueShown(program: string, row: MachineValue, words: string[], changedOnly: boolean): boolean {
  const text = `${program} ${row.name} ${row.label} ${row.source}`.toLocaleLowerCase();
  return words.every((word) => text.includes(word)) && (!changedOnly || row.changed);
}

export function MachineValues({ programs, node, preferences, words = [], changedOnly = false }: {
  programs: MachineProgram[]; node: string; preferences: TimePreferences; words?: string[]; changedOnly?: boolean;
}) {
  if (!programs.length) return <Card title="Machine configuration"><p className="m-0 text-text-muted">No settings reported by this machine yet.</p></Card>;
  const filtering = words.length > 0 || changedOnly;
  const shown = (program: MachineProgram, row: MachineValue) => !filtering || machineValueShown(program.program, row, words, changedOnly);
  return (
    <>
      {programs.filter((program) => !filtering || program.settings.some((row) => shown(program, row))).map((program) => (
        <section key={program.program} aria-label={`${program.program} machine configuration`}>
          <Card title={`${program.program} configuration`}>
            <p className="mt-0 text-sm text-text-muted">
              {program.program === 'machines'
                ? <>Wake settings apply immediately through Turnstile on the control node. File section: <code>[machines.{node}]</code>.</>
                : <>Restart on {node === 'front' ? 'the control node' : node}: <code>owg restart {program.program}</code></>}
              {program.seen && <> · Last report {formatInstant(program.seen, preferences)}</>}
            </p>
            <Table label={`${program.program} file values`} head={['Setting', 'File value and source', 'Default and status']}
              empty="No file values reported by this service.">
              {program.settings.map((row) => (
                <Tr key={row.name} data-setting-changed={row.changed ? 'true' : 'false'} hidden={!shown(program, row)}>
                  <Th scope="row" className="font-normal break-words">
                    <strong>{row.label}</strong><code className="block">{row.name}</code><Badge tone="neutral">{row.tier}</Badge>
                  </Th>
                  <Td className="break-words">
                    {row.file.length > 120
                      ? <details><summary className="cursor-pointer">Show file value</summary><pre className="m-0 whitespace-pre-wrap">{row.file}</pre></details>
                      : <code>{row.file}</code>}
                    <Sub>{row.source || 'Source not reported by this service'}</Sub>
                    {row.override !== null && <span className="block text-sm">Site override: <code>{row.override}</code></span>}
                  </Td>
                  <Td className="break-words">
                    {row.default !== null
                      ? <><code>{row.default}</code><span className={`block text-sm ${row.differs ? 'text-warning' : 'text-text-muted'}`}>{row.differs ? 'Differs from default' : 'Matches default'}</span></>
                      : <span className="text-sm text-text-muted">No default reported</span>}
                    <span className="flex flex-wrap gap-1">
                      {row.retired && <Badge tone="neutral">Retired · ignored</Badge>}
                      {row.derived && <Badge tone="neutral">Derived</Badge>}
                      {row.deprecated && <Badge tone="warning">Deprecated</Badge>}
                    </span>
                    {row.pending_since && <span className="block text-sm text-warning">Waiting for restart since {formatInstant(row.pending_since, preferences)}.</span>}
                  </Td>
                </Tr>
              ))}
            </Table>
          </Card>
        </section>
      ))}
    </>
  );
}
