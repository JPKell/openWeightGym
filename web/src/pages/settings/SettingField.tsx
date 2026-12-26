import { Badge, Checkbox, cn, Input, Switch, TextArea } from '@jpkell/ui';
import { NativeSelect } from '../../components/NativeSelect';
import { formatInstant, type TimePreferences } from '../../time';
import { current, dirty, draftKey, type Drafts, type SettingRow, type Value } from './api';

/** A disclosure in the Jinja `more()` style: a quiet summary line that opens to its text. */
export function More({ summary, children, open }: { summary: string; children: React.ReactNode; open?: boolean }) {
  return (
    <details className="mt-1 text-sm" open={open}>
      <summary className="cursor-pointer text-text-muted hover:text-text">{summary}</summary>
      <div className="mt-2 text-text-muted">{children}</div>
    </details>
  );
}

/**
 * One setting (setting_row.html): its label and key, Live or Needs restart, the control its value
 * needs, why it is there, and who changed it here and when. Fields keep their `value-NAME` names and
 * `setting-PROGRAM-NAME` ids, so links and checks that find a setting by either still do.
 */
export function SettingField({ row, drafts, onChange, onRevert, reverting, error, preferences, hidden }: {
  row: SettingRow;
  drafts: Drafts;
  onChange: (key: string, value: Value) => void;
  onRevert: (row: SettingRow) => void;
  reverting: boolean;
  error?: string;
  preferences: TimePreferences;
  hidden: boolean;
}) {
  const value = current(row, drafts);
  const set = (next: Value) => onChange(draftKey(row), next);
  const unsent = dirty(row, drafts);
  const label = row.label;
  let control: React.ReactNode;
  if (row.control === 'services') {
    const chosen = value as string[];
    control = (
      <div className="flex flex-wrap gap-3">
        {(row.services ?? []).map((service) => (
          <Checkbox key={service.name} id={`third-party-${service.name}`} label={service.label} disabled={row.disabled}
            checked={chosen.includes(service.name)}
            onCheckedChange={(on) => set(on ? [...chosen, service.name] : chosen.filter((name) => name !== service.name))} />
        ))}
      </div>
    );
  } else if (row.control === 'select') {
    control = <NativeSelect id={row.id} name={`value-${row.name}`} aria-label={label} disabled={row.disabled}
      value={value as string} onChange={(event) => set(event.target.value)} choices={row.choices ?? []} />;
  } else if (row.control === 'switch') {
    control = <Switch id={row.id} checked={value as boolean} onCheckedChange={set} disabled={row.disabled} />;
  } else if (row.control === 'structured') {
    control = (
      <More summary={`Advanced · ${label}`}>
        <TextArea id={row.id} name={`value-${row.name}`} aria-label={row.name} rows={4} spellCheck={false} disabled={row.disabled}
          className="font-mono" value={value as string} onChange={(event) => set(event.target.value)} />
      </More>
    );
  } else if (row.control === 'multiline') {
    control = <TextArea id={row.id} name={`value-${row.name}`} aria-label={label} rows={3} disabled={row.disabled}
      value={value as string} onChange={(event) => set(event.target.value)} />;
  } else {
    const number = row.control === 'number';
    control = (
      <div className="flex items-center gap-2">
        <Input id={row.id} name={`value-${row.name}`} aria-label={label} className="font-mono" disabled={row.disabled}
          type={number ? 'number' : 'text'} min={number ? row.min : undefined} max={number ? row.max ?? undefined : undefined}
          step={number ? row.step : undefined} placeholder={row.placeholder || undefined} autoCapitalize="none" spellCheck={false}
          value={value as string} onChange={(event) => set(event.target.value)} />
        {row.unit && <span className="shrink-0 text-sm text-text-muted">{row.unit}</span>}
      </div>
    );
  }
  return (
    <div hidden={hidden} data-setting-row={row.name} data-setting-changed={row.changed || row.pending_since ? 'true' : 'false'}
      data-setting-pending={row.pending_since ? 'true' : 'false'} data-setting-refused={row.refused ? 'true' : 'false'}
      className={cn('min-w-0 border-b pb-3 pt-2', row.refused ? 'border-danger' : row.changed || unsent ? 'border-highlight' : 'border-border')}>
      <div className="mb-1.5 flex flex-wrap items-baseline gap-1.5">
        {row.control === 'services'
          ? <span className="text-sm font-semibold text-text">{label}</span>
          : <label htmlFor={row.id} className="text-sm font-semibold text-text">{label}</label>}
        {row.show_key && <code className="text-xs text-text-muted [overflow-wrap:anywhere]">{row.name}</code>}
        {row.when === 'now' && <Badge tone="success">Live</Badge>}
        {row.when === 'restart' && <Badge tone="warning">Needs restart · {row.program}</Badge>}
        {unsent && <Badge tone="highlight">Not saved</Badge>}
      </div>
      {control}
      {row.help && <More summary="Why?">{row.help}</More>}
      {row.changed && (
        <p className="mt-1 text-sm text-text-muted">
          Changed here by {row.changed.by || 'someone at the node'}, {formatInstant(row.changed.at, preferences)}.{' '}
          <button type="button" className="font-semibold text-highlight hover:underline disabled:opacity-50" disabled={reverting}
            onClick={() => onRevert(row)}>Revert to file</button>
        </p>
      )}
      {(error || row.refused) && <p className="mt-1 text-sm text-danger" role="alert">{error || row.refused}</p>}
      {row.pending_since && <p className="mt-1 text-sm text-warning">Waiting for restart since {formatInstant(row.pending_since, preferences)}.</p>}
    </div>
  );
}
