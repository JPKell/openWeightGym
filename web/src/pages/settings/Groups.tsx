import { Alert, Badge, Button, Card } from '@jpkell/ui';
import { useState } from 'react';
import { CredentialForms } from '../../components/CredentialForms';
import { DisclosureCard } from '../../components/DisclosureCard';
import { MachineValues } from '../../components/MachineValues';
import { Labelled } from '../../components/Labelled';
import { NativeSelect } from '../../components/NativeSelect';
import { SessionForm } from '../../components/SessionForm';
import { Table, Td, Th, Tr } from '../../components/Table';
import { formatInstant, type TimePreferences } from '../../time';
import type { DownloadNode, GeneralSettings } from './api';

/** Per-node settings: what each compute node holds for this group's settings. Each is changed on Compute nodes. */
export function NodeSettings({ nodes }: { nodes: GeneralSettings['nodes'] }) {
  const [open, setOpen] = useState(false);
  return (
    <DisclosureCard id="settings-per-node" title="Per-node settings" open={open} onToggle={setOpen}>
      <p className="mt-0 text-sm text-text-muted">Each node keeps its own values. Open Compute nodes to change them.</p>
      {nodes.unavailable.length > 0 && <p className="text-warning" role="status">Not answering: {nodes.unavailable.join(', ')}. Their last reported values may be shown.</p>}
      <Table label="Per-node settings" head={['Node', 'Setting', 'Value', 'Applies']} empty="No node values reported for this section.">
        {nodes.settings.map((row) => (
          <Tr key={`${row.node}:${row.program}:${row.name}`} data-setting-changed={row.changed ? 'true' : 'false'}>
            <Th scope="row"><a href={`/compute-nodes?machine=${encodeURIComponent(row.node)}`}>{row.node}</a></Th>
            <Td>{row.label}</Td>
            <Td className="break-words"><code>{row.value}</code></Td>
            <Td>{row.restart ? 'After restart' : 'Live'}</Td>
          </Tr>
        ))}
      </Table>
    </DisclosureCard>
  );
}

/** Retention and privacy's Prune the event log: removes older entries once, now, with a second click to confirm. */
export function PruneLog({ days }: { days: number }) {
  const [kept, setKept] = useState(String(days));
  const [armed, setArmed] = useState(false);
  return (
    <Card title="Prune the event log">
      <p className="mt-0 text-sm text-text-muted">Removes every event-log entry older than the number of days below, once, now. It does not change the retention setting above. This cannot be undone; recovery backups keep their own copies.</p>
      <SessionForm action="/settings/retention/prune-log" fields={{}}>
        {(ready) => (
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1">
              <label htmlFor="prune-log-days" className="text-sm font-semibold">Keep only the last (days)</label>
              <input id="prune-log-days" name="days" type="number" min={1} max={36500} step={1} required value={kept}
                onChange={(event) => { setKept(event.target.value); setArmed(false); }}
                className="h-control w-40 rounded-md border border-border-strong bg-surface-raised px-3 text-text" />
            </div>
            {armed
              ? <Button key="confirm" type="submit" variant="danger" disabled={!ready}>Remove event-log entries older than this many days?</Button>
              : <Button key="arm" onClick={() => setArmed(true)}>Prune now</Button>}
          </div>
        )}
      </SessionForm>
    </Card>
  );
}

const STATE: Record<string, 'danger' | 'success' | 'neutral'> = { failed: 'danger', sent: 'success' };

/** Alerts and notifications' cards: the write-only channel credentials, test sends and the latest deliveries. */
export function Notifications({ found, preferences, refused, words, changedOnly }: {
  found: NonNullable<GeneralSettings['notifications']>; preferences: TimePreferences; refused: string; words: string[]; changedOnly: boolean;
}) {
  const filtering = words.length > 0 || changedOnly;
  return (
    <>
      <CredentialForms title="Notification credentials" base="/settings/alerts/credentials" program="weightroom"
        entries={found.credentials} preferences={preferences} refused={refused} words={words} changedOnly={changedOnly} />
      {!filtering && <section id="notification-delivery" aria-label="Test and delivery status">
        <Card title="Test and delivery status">
          <p className="mt-0 text-sm text-text-muted">Send a test after saving a channel. Episodes are delivered when they open or resolve; automatic retries stop after three attempts.</p>
          <div className="mb-3 flex flex-wrap gap-2">
            {(['webhook', 'ntfy', 'email'] as const).map((channel) => (
              <SessionForm key={channel} action={`/settings/alerts/test/${channel}`} fields={{}}>
                {(ready) => <Button type="submit" disabled={!ready}>Send test {channel}</Button>}
              </SessionForm>
            ))}
          </div>
          <Table label="Episode deliveries" head={['Episode', 'Channel', 'State', 'Attempts', 'Last attempt', 'Result']} empty="No episode deliveries yet.">
            {found.deliveries.map((row, index) => (
              <Tr key={`${row.episode}:${row.channel}:${index}`}>
                <Td><a href={row.href}>{row.phase}</a></Td>
                <Td>{row.channel}{row.personal && <span className="ml-1 text-sm text-text-muted">Mine</span>}</Td>
                <Td><Badge tone={STATE[row.state] ?? 'neutral'}>{row.state}</Badge></Td>
                <Td>{row.attempts} / 3</Td>
                <Td>{row.at ? formatInstant(row.at, preferences) : 'Pending'}</Td>
                <Td className="break-words">{row.result}</Td>
              </Tr>
            ))}
          </Table>
        </Card>
      </section>}
    </>
  );
}

/** Security and sign-in's read-only part: the proxy warning, where connection security is set, and its file values. */
export function Security({ found, preferences }: { found: GeneralSettings; preferences: TimePreferences }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      {found.proxy_warning && (
        <Alert tone="warning" title="Sign-ins are arriving through loopback or a proxy while trusted proxies is empty.">
          Per-address locks may affect everyone behind that address. Set <code>trusted_proxies</code> in the control node’s <code>settings/weightroom.toml</code> to the actual proxy addresses, then restart WeightRoom. Trust only proxies you operate.
        </Alert>
      )}
      <DisclosureCard id="connection-security" title="Connection security" open={open} onToggle={setOpen}>
        <p className="m-0">Cookie security and browser origins are controlled by the machine files. <a href="/settings/machine">Inspect machine configuration</a> before changing listeners or proxy settings.</p>
      </DisclosureCard>
      <MachineValues programs={found.machine_values ?? []} node="front" preferences={preferences} />
    </>
  );
}

/**
 * Downloads and credentials' node card and its provider credentials: they stay on the chosen node and are read for
 * each operation. Choosing a node shows it at once; saving a credential posts straight to that node.
 */
export function Downloads({ found, choose, preferences, refused, words, changedOnly }: {
  found: DownloadNode; choose: (node: string) => void; preferences: TimePreferences; refused: string; words: string[]; changedOnly: boolean;
}) {
  const filtering = words.length > 0 || changedOnly;
  return (
    <>
      {!filtering && (
        <Card title="Download node">
          <Labelled id="download-machine" label="Node" className="max-w-md">
            <NativeSelect id="download-machine" value={found.machine} disabled={!found.nodes.length}
              choices={found.nodes.map((node) => ({ value: node.name, label: node.label }))} onChange={(event) => choose(event.target.value)} />
          </Labelled>
          <p className="mb-0 mt-3 text-sm text-text-muted">Provider credentials stay on this node and are read for each operation. Configured token-file paths stay in its machine file. Set its download storage folder in <a href={`/settings?file_machine=${encodeURIComponent(found.machine)}`}>Model files</a>. <a href="/settings">Platform services</a> controls whether model downloads are enabled.</p>
        </Card>
      )}
      {found.problem && <Alert tone="warning" title={found.problem} />}
      <CredentialForms title="Download credentials" base={`/settings/downloads/${encodeURIComponent(found.machine)}/credentials`} program="loadcoach"
        entries={found.credentials} preferences={preferences} refused={refused} available={found.available} words={words} changedOnly={changedOnly} />
    </>
  );
}
