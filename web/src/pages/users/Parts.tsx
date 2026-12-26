import { Badge, Checkbox } from '@jpkell/ui';
import { useEffect, useRef, type ReactNode } from 'react';
import { Spark } from '../../components/Spark';
import { ABILITY_CATEGORIES, STATES, type Activity, type AppAccess, type Tick } from './api';

const SHAPE: Record<string, string> = { person: 'rounded-full', program: 'rounded-none font-mono', group: 'rounded-md' };
const TONE: Record<string, 'success' | 'warning' | 'danger' | 'neutral' | 'info'> = {
  active: 'success', invited: 'info', disabled: 'danger', editable: 'success', 'read-only': 'neutral',
};

/** Initials. A person is round; a program, which has keys and no password, is square and monospaced; a group is a rounded square. */
export function Initials({ text, kind, large = false }: { text: string; kind: string; large?: boolean }) {
  return (
    <span aria-hidden="true" data-avatar data-kind={kind}
      className={`inline-flex shrink-0 items-center justify-center bg-highlight-soft font-semibold text-highlight ${large ? 'size-12 text-lg' : 'size-8 text-xs'} ${SHAPE[kind] ?? 'rounded-full'}`}>
      {text}
    </span>
  );
}

export function StateBadge({ state }: { state: string }) {
  return <span data-account-status data-state={state}><Badge tone={TONE[state] ?? 'neutral'}>{STATES[state] ?? state}</Badge></span>;
}

/** A row of a directory: a link to the account's or group's own address, chosen in place. */
export function DirectoryLink({ href, current, label, title, sub, kind, initials, attention, unsent, choose, data }: {
  href: string; current: boolean; label: string; title: string; sub: string; kind: string; initials: string;
  attention?: boolean; unsent: boolean; choose: () => void; data: Record<string, string>;
}) {
  return (
    <a href={href} aria-current={current ? 'page' : undefined} aria-label={label} {...data}
      onClick={(event) => { if (event.metaKey || event.ctrlKey || event.shiftKey) return; event.preventDefault(); choose(); }}
      className={`flex items-center gap-3 rounded-md border px-2 py-2 text-text no-underline transition-ui hover:bg-surface-sunken ${current ? 'border-highlight bg-highlight-soft' : 'border-transparent'}`}>
      <Initials text={initials} kind={kind} />
      <span className="min-w-0 flex-1"><strong className="block break-words">{title}</strong><small className="block text-text-muted">{sub}</small></span>
      {attention && <span className="size-2 rounded-full bg-danger" title="Needs attention" role="img" aria-label="Needs attention" />}
      {unsent && <span className="size-2 rounded-full bg-warning" aria-label="Unsaved changes" role="img" />}
    </a>
  );
}

/** Escape calls `close` (an open Add card), unless a dialog is open. */
export function useEscape(close: () => void) {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    const pressed = (event: KeyboardEvent) => { if (event.key === 'Escape' && !document.querySelector('dialog[open], [role=dialog]')) latest.current(); };
    document.addEventListener('keydown', pressed);
    return () => document.removeEventListener('keydown', pressed);
  }, []);
}

/** A muted heading inside a card. */
export function Subheading({ children }: { children: ReactNode }) {
  return <h3 className="mb-2 mt-4 text-sm font-semibold first:mt-0">{children}</h3>;
}

/**
 * A tick box for every ability there is. `ticked` is what is ticked now; with `marks` (an account's page) each box
 * also says whether its group gives it, and whether the tick differs from the group's, given or taken away. A greyed
 * box is one the one looking may not do themselves, so it is not theirs to hand out.
 */
export function AbilityTicks({ ticks, ticked, change, marks = false, disabled = false }: {
  ticks: Tick[]; ticked: string[]; change: (next: string[]) => void; marks?: boolean; disabled?: boolean;
}) {
  const listed = new Set(ABILITY_CATEGORIES.flatMap(([, names]) => names));
  const categories: [string, string[]][] = [...ABILITY_CATEGORIES, ['Other', ticks.filter((row) => !listed.has(row.name)).map((row) => row.name)]];
  const byName = new Map(ticks.map((row) => [row.name, row]));
  return (
    <div className="flex flex-col gap-4">
      {categories.map(([title, names]) => {
        const rows = names.map((name) => byName.get(name)).filter((row): row is Tick => Boolean(row));
        if (!rows.length) return null;
        return (
          <section key={title} data-ability-category aria-label={title}>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-text-muted">{title}</h3>
            <div className="grid gap-2 md:grid-cols-2">
              {rows.map((row) => {
                const on = ticked.includes(row.name);
                const diff = marks && row.group && !on ? 'taken' : marks && on && !row.group ? 'given' : '';
                return (
                  <div key={row.name} data-ability-diff={diff || undefined} data-ability={row.name}>
                    <Checkbox id={`can-${row.name}`} checked={on} disabled={disabled || row.greyed}
                      onCheckedChange={(next) => change(next ? [...ticked, row.name] : ticked.filter((name) => name !== row.name))}
                      label={<span><code>{row.name}</code>
                        {row.group && <> <Badge>group</Badge></>}
                        {diff === 'taken' && <> <Badge tone="danger">taken away</Badge></>}
                        {diff === 'given' && <> <Badge tone="success">given</Badge></>}
                        {row.own_key && <> <Badge tone="warning">a program's own key</Badge></>}
                        <small className="block text-text-muted">{row.words}</small></span>} />
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}

/** Single sign-on apps as tick boxes; with `marks`, as the abilities beside them: its group's marked, and what differs. */
export function AppTicks({ apps, allowed, change, marks = false, disabled = false }: {
  apps: AppAccess[]; allowed: string[]; change: (next: string[]) => void; marks?: boolean; disabled?: boolean;
}) {
  if (!apps.length) return <p className="m-0 text-sm text-text-muted">No apps are registered for single sign-on yet.</p>;
  return (
    <div className="grid gap-2 md:grid-cols-2">
      {apps.map((app) => {
        const on = allowed.includes(app.client_id);
        const diff = marks && app.group && !on ? 'taken' : marks && on && !app.group ? 'given' : '';
        return (
          <div key={app.client_id} data-ability-diff={diff || undefined}>
            <Checkbox id={`app-${app.client_id}`} checked={on} disabled={disabled}
              onCheckedChange={(next) => change(next ? [...allowed, app.client_id] : allowed.filter((id) => id !== app.client_id))}
              label={<span>{app.title}
                {marks && app.group && <> <Badge>group</Badge></>}
                {diff === 'taken' && <> <Badge tone="danger">taken away</Badge></>}
                {diff === 'given' && <> <Badge tone="success">given</Badge></>}
                {!app.enabled && <> <Badge tone="warning">turned off</Badge></>}
                {app.client_id === 'console' && <> <span title="Only whether app lists show it: anyone with an account may still sign in to the console"><Badge tone="neutral">list only</Badge></span></>}
              </span>} />
          </div>
        );
      })}
    </div>
  );
}

/** Model names as tick boxes. */
export function ModelTicks({ models, chosen, change, disabled = false }: { models: string[]; chosen: string[]; change: (next: string[]) => void; disabled?: boolean }) {
  return (
    <div className="mb-3 grid max-h-60 gap-1 overflow-y-auto sm:grid-cols-2" data-models>
      {models.map((model) => (
        <Checkbox key={model} id={`model-${model}`} label={model} checked={chosen.includes(model)} disabled={disabled}
          onCheckedChange={(next) => change(next ? [...chosen, model] : chosen.filter((one) => one !== model))} />
      ))}
      {!models.length && <p className="m-0 text-sm text-text-muted">You may use no models, so there are none to hand out.</p>}
    </div>
  );
}

/** The last 30 days, 24-hour spending against an allowance, and for a group its busiest members. */
export function ActivityTrend({ activity }: { activity: Activity }) {
  if (activity.error) return <p className="m-0 text-sm text-danger" role="status">{activity.error}</p>;
  const days = activity.days ?? [];
  const total = days.reduce((sum, value) => sum + value, 0);
  const most = Math.max(0, ...days);
  const spend = activity.spend;
  const busiest = activity.busiest;
  const top = Math.max(1, ...(busiest ?? []).map((row) => row.requests));
  return (
    <div id="account-trend" className="mt-3 flex flex-col gap-3">
      <div data-figure="requests">
        <div className="flex justify-between gap-2 text-sm text-text-muted"><span>Requests per day · last 30 days</span><span>{total.toLocaleString()} in all</span></div>
        <Spark values={days} label={`Requests per day over the last 30 days: ${total.toLocaleString()} in all, at most ${most.toLocaleString()} in a day`} />
      </div>
      {busiest && (
        <div>
          <span className="text-xs font-semibold uppercase tracking-wide text-text-muted">Busiest members · 30 days</span>
          {busiest.map((row) => (
            <div key={row.name} className="grid grid-cols-[minmax(0,8rem)_1fr_auto] items-center gap-2 text-sm">
              <a href={`/users/${encodeURIComponent(row.name)}`} className="truncate">{row.name}</a>
              <svg className="h-1.5 w-full" viewBox="0 0 100 2" preserveAspectRatio="none" aria-hidden="true"><rect width={(100 * row.requests) / top} height="2" className="fill-highlight" /></svg>
              <span className="text-text-muted">{row.requests.toLocaleString()}</span>
            </div>
          ))}
          {!busiest.length && <p className="m-0 text-sm text-text-muted">No member made a request in the last 30 days.</p>}
        </div>
      )}
      {spend && (
        <div data-figure="output_tokens">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wide text-text-muted">Spend · 24 hours</span>
            <span className="text-sm"><strong>${spend.recorded.toFixed(2)}</strong>{spend.allowance ? <span className="text-text-muted"> of a ${spend.allowance.toFixed(2)} allowance</span> : <span className="text-text-muted"> · no allowance set</span>}
              {spend.manage && <> · <a href="/allowances">{spend.allowance ? 'Change' : 'Set one'}</a></>}</span>
          </div>
          {spend.allowance > 0 && <svg className="mt-1 h-1.5 w-full" viewBox="0 0 100 2" preserveAspectRatio="none" aria-hidden="true"><rect width={spend.share} height="2" className={spend.near ? 'fill-warning' : 'fill-highlight'} /></svg>}
          {spend.near && <p className="mb-0 mt-1 text-sm text-warning">At {Math.round(spend.share)}% of its 24-hour allowance. Allowances are advisory: nothing is refused.</p>}
        </div>
      )}
    </div>
  );
}
