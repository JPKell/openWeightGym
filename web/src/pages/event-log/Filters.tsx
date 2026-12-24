import { Button, Input, Tag } from '@jpkell/ui';
import { Labelled } from '../../components/Labelled';
import { useState, type FormEvent } from 'react';
import { NativeSelect, type Choice } from '../../components/NativeSelect';
import { ButtonLink } from '../../components/links';
import { fromLocalInput, toLocalInput, zoneOf, type TimePreferences } from '../../time';
import { FILTERS, type LogChoices, type LogPage } from './api';

const PERIODS: Choice[] = [
  { value: '', label: 'All retained activity' }, { value: '15', label: 'Last 15 minutes' },
  { value: '60', label: 'Last hour' }, { value: '1440', label: 'Last 24 hours' },
];
const ADVANCED = ['kind', 'what', 'user', 'group', 'trace', 'start', 'end'];
const nodeLabel = (name: string) => (name === 'front' ? 'Control node' : name);

/** "All …" first, then the values; a value in the address that is no longer offered stays chosen, marked. */
function withChosen(all: string, values: string[], chosen: string, label: (v: string) => string = (v) => v, gone = ' (unavailable)'): Choice[] {
  return [{ value: '', label: all }, ...(chosen && !values.includes(chosen) ? [{ value: chosen, label: label(chosen) + gone }] : []),
    ...values.map((value) => ({ value, label: label(value) }))];
}

/** What the form starts with: the applied address, its start and end shown in the account's zone. */
function draftOf(params: URLSearchParams, page: LogPage | undefined, preferences: TimePreferences): Record<string, string> {
  const draft: Record<string, string> = Object.fromEntries(FILTERS.map((key) => [key, params.get(key) ?? '']));
  draft.start = toLocalInput(page?.instants.start || params.get('start'), preferences);
  draft.end = toLocalInput(page?.instants.end || params.get('end'), preferences);
  draft.period = params.get('period') ?? '';
  draft.limit = params.get('limit') ?? String(page?.limit ?? 100);
  return draft;
}

/**
 * The filter form (search, time range, node, model, and under More filters the rest). Nothing is
 * asked for until Apply: a draft never moves under a refresh, and applying keeps the view and drops
 * the selected event and any paging, as the Jinja form did.
 */
export function Filters({ params, page, choices, preferences, apply, link }: {
  params: URLSearchParams; page: LogPage | undefined; choices: LogChoices | undefined; preferences: TimePreferences;
  apply: (values: Record<string, string>) => void; link: (values: Record<string, string>) => { href: string; go: () => void };
}) {
  const [draft, setDraft] = useState(() => draftOf(params, page, preferences));
  const [more, setMore] = useState(() => ADVANCED.some((key) => params.get(key)));
  const set = (key: string, value: string) => setDraft((current) => {
    const next = { ...current, [key]: value };
    if ((key === 'start' || key === 'end') && value) next.period = '';
    if (key === 'period' && value) Object.assign(next, { start: '', end: '' });
    return next;
  });
  const view = params.get('view') === 'table' ? 'table' : '';
  const submit = (event: FormEvent) => {
    event.preventDefault();
    apply({
      ...draft, start: fromLocalInput(draft.start, preferences), end: fromLocalInput(draft.end, preferences),
      limit: draft.limit === '100' ? '' : draft.limit, view,
    });
  };
  const zone = zoneOf(preferences);
  const users = Object.entries(choices?.user_groups ?? {})
    .filter(([, groups]) => !draft.group || (Array.isArray(groups) ? groups : [groups]).includes(draft.group))
    .map(([name]) => name).sort();
  const applied = FILTERS.filter((key) => params.get(key)).map((key) => [key, params.get(key) ?? ''] as const);
  const kept = Object.fromEntries(['view', 'limit', 'period', ...FILTERS].filter((key) => params.get(key) && key !== 'kind' && key !== 'what')
    .map((key) => [key, params.get(key) ?? '']));
  const select = (key: string, label: string, options: Choice[], className?: string) => (
    <Labelled id={`log-${key}`} label={label} className={className}>
      <NativeSelect id={`log-${key}`} name={key} value={draft[key]} onChange={(event) => set(key, event.target.value)} choices={options} />
    </Labelled>
  );

  return (
    <form role="search" aria-label="Event log filters" onSubmit={submit}
      className="grid grid-cols-2 gap-3 rounded-md border border-border bg-surface p-card md:grid-cols-3 xl:grid-cols-[minmax(15rem,2.5fr)_minmax(10rem,1fr)_minmax(8rem,.9fr)_minmax(10rem,1fr)_auto]">
      <div className="col-span-2 md:col-span-3 xl:col-span-1">
        <label htmlFor="log-q" className="mb-1 block text-sm font-semibold text-text">Search activity</label>
        <div className="flex gap-1">
          <NativeSelect id="log-q-field" name="q_field" aria-label="Search field" className="w-auto max-w-[45%] shrink-0"
            value={draft.q_field} onChange={(event) => set('q_field', event.target.value)}
            choices={[{ value: '', label: 'All fields' }, ...(choices?.search_fields ?? []).map(([group, fields]) => ({
              group, choices: fields.map(([value, label]) => ({ value, label })),
            }))]} />
          <Input type="search" id="log-q" name="q" value={draft.q} placeholder="Search recorded activity…"
            onChange={(event) => set('q', event.target.value)} />
        </div>
      </div>
      {select('period', 'Time range', PERIODS)}
      {select('node', 'Node', withChosen('All nodes', choices?.nodes ?? [], draft.node, nodeLabel))}
      {select('model', 'Model', withChosen('All models', choices?.models ?? [], draft.model))}
      <div className="flex items-end">
        <Button aria-expanded={more} aria-controls="advanced-filters" data-log-more onClick={() => setMore(!more)}>More filters</Button>
      </div>
      <div id="advanced-filters" hidden={!more} className="col-span-full grid grid-cols-1 gap-3 pt-1 sm:grid-cols-2 lg:grid-cols-3">
        {select('kind', 'Kind', withChosen('All', choices?.kinds ?? [], draft.kind))}
        {select('what', 'What happened', withChosen('All', choices?.whats ?? [], draft.what))}
        <div>
          <span className="mb-1 block text-sm font-semibold text-text" id="log-people">Users and Groups</span>
          <div className="flex gap-1" role="group" aria-labelledby="log-people">
            <NativeSelect id="log-group" name="group" aria-label="Group" value={draft.group}
              onChange={(event) => set('group', event.target.value)} choices={withChosen('All groups', choices?.groups ?? [], draft.group)} />
            {choices?.may_choose_user !== false && (
              <NativeSelect id="log-user" name="user" aria-label="User" value={draft.user}
                onChange={(event) => set('user', event.target.value)} choices={withChosen('All users', users, draft.user, undefined, '')} />
            )}
          </div>
        </div>
        <Labelled id="log-trace" label="Exact trace ID">
          <Input id="log-trace" name="trace" value={draft.trace} autoComplete="off" onChange={(event) => set('trace', event.target.value)} />
        </Labelled>
        {(['start', 'end'] as const).map((key) => (
          <Labelled key={key} id={`log-${key}`} label={`${key === 'start' ? 'From' : 'Through'} · ${zone}`}>
            <Input type="datetime-local" id={`log-${key}`} name={key} step={1} value={draft[key]} onChange={(event) => set(key, event.target.value)} />
          </Labelled>
        ))}
        {select('limit', 'Latest matching events', (page?.sizes ?? [10, 25, 50, 100, 250, 500, 1000]).map((n) => ({ value: String(n), label: String(n) })))}
      </div>
      <div className="col-span-full flex flex-wrap justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary">Apply filters</Button>
          <ButtonLink {...link(view ? { view } : {})}>Reset</ButtonLink>
        </div>
        <div className="flex flex-wrap gap-2">
          {(page?.quick_views ?? []).map((item) => {
            const target = link({ ...kept, ...item.filters });
            return <ButtonLink key={item.label} href={target.href} onClick={(event) => { event.preventDefault(); target.go(); }}>{item.label}</ButtonLink>;
          })}
        </div>
      </div>
      {applied.length > 0 && (
        <div className="col-span-full flex flex-wrap gap-2" aria-label="Applied filters">
          {applied.map(([key, value]) => <Tag key={key}>{key}: {value}</Tag>)}
        </div>
      )}
    </form>
  );
}

