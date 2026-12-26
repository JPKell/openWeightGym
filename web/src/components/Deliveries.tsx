import { Badge } from '@jpkell/ui';
import { formatInstant, type TimePreferences } from '../time';
import { Table, Td, Tr } from './Table';

/** One notification delivery of an episode (`settings_views.deliveries_view`). */
export interface Delivery { episode: string; channel: string; phase: string; state: string; attempts: number; at: string | null; personal: boolean; href: string; result: string }

const STATE: Record<string, 'danger' | 'success' | 'neutral'> = { failed: 'danger', sent: 'success' };

/**
 * The Jinja `delivery_table`: each episode's deliveries by channel, their state, attempts (automatic retries stop
 * after three), the last attempt and its result. Used by Settings → Alerts and notifications and My account →
 * Alerts & privacy, and by an alert's Notification delivery (`fromEpisode`).
 */
export function Deliveries({ rows, preferences, label = 'Episode deliveries' }: { rows: Delivery[]; preferences: TimePreferences; label?: string }) {
  return (
    <Table label={label} head={['Episode', 'Channel', 'State', 'Attempts', 'Last attempt', 'Result']} empty="No episode deliveries yet.">
      {rows.map((row, index) => (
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
  );
}

/** An alert's delivery as `alert_views` gives it (its `error`, no link), as the shared table draws it. */
export function fromEpisode(row: Omit<Delivery, 'href' | 'result'> & { error: string | null }): Delivery {
  return {
    ...row,
    href: row.phase === 'notice' ? '/account/privacy' : `/alerts?scope=all&selected=${encodeURIComponent(row.episode)}`,
    result: row.error || (row.state === 'sent' ? 'Delivered' : ['pending', 'sending'].includes(row.state) ? 'Waiting' : '—'),
  };
}
