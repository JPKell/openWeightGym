import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Badge, Button, Card, cn, Input, Modal, PageHeader, Skeleton, StatTile } from '@jpkell/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { shellQuery } from '../api';
import { DisclosureCard } from '../components/DisclosureCard';
import { Labelled } from '../components/Labelled';
import { ButtonLink, ViewLink } from '../components/links';
import { NativeSelect } from '../components/NativeSelect';
import { Pager } from '../components/Pager';
import { Table, Td, Th, Tr, Sub } from '../components/Table';
import { TwoClickSubmit } from '../components/TwoClickSubmit';
import { keepInAddress, setAddress, useAddress } from '../hooks/address';
import { formatInstant, type TimePreferences } from '../time';

export type Outcome = 'success' | 'error' | 'timeout' | 'empty';
const FAULTS = ['error', 'timeout', 'empty'] as const;
type Fault = typeof FAULTS[number];

/** One candidate: a model fingerprint in a role (`''` for direct model requests), from `/loadcoach/reliability`. */
export interface Candidate {
  candidate: string; model: string; model_id?: string; fingerprint: string; role: string; current: boolean;
  counts: Record<Outcome, number>; success_rate: number | null; factor: number; state: string; regression: boolean;
  reason?: string; positive: number; negative: number; ignored?: Record<string, number>;
  last_request: number | null; last_at: string | null; may_manage?: boolean; faults: number; scored: number;
}
export interface Rating {
  model: string; fingerprint: string; current: boolean; good: number; bad: number; score: number;
  explanations?: { request: number; value: number; rater: string; explanation: string }[];
}
export interface IssueRequest { request: number; at: string | null; outcome: Fault; recovery: boolean; model: string; fingerprint: string; role: string; current: boolean }
export interface Issues {
  rows: IssueRequest[]; total: number; page: number; pages: number; start: number; end: number; selected: string; outcome: string;
  candidates: { value: string; role: string; fingerprint: string; current: boolean }[]; unavailable: boolean;
}
/** `GET /api/v1/reliability`. */
export interface Report {
  scope: string; window_days: number; sample_limit: number; compute_unavailable: boolean;
  filters: { model: string; role: string; issues: string; q: string; fingerprints: string; sort: string };
  summary: { counts: Record<Outcome, number>; scored: number; success_rate: number | null; faults: number; excluded: number | null; regressions: number | null };
  rows: Candidate[]; attention: string[]; quality: Rating[]; issues: Issues | null; models: string[];
}

/** The report's filters; the issue view's three only matter with a model. */
export const FILTERS = ['q', 'model', 'role', 'fingerprints', 'issues', 'sort'] as const;
export const ISSUE_FILTERS = ['issue_candidate', 'issue_outcome', 'issue_page'] as const;
const DEFAULTS: Record<string, string> = { fingerprints: 'current', sort: 'attention', issue_page: '1' };
const LABELS: Record<Fault, string> = { error: 'Error', timeout: 'Timeout', empty: 'Empty response' };
const PLURAL: Record<Fault, string> = { error: 'Errors', timeout: 'Timeouts', empty: 'Empty' };

/** The address's report parameters, as the API takes them. */
export function reportQuery(search: string): string {
  const asked = new URLSearchParams(search);
  return new URLSearchParams([...FILTERS, ...ISSUE_FILTERS].flatMap((name) => asked.get(name) ? [[name, asked.get(name)!]] : [])).toString();
}

export const reliabilityQuery = (query: string) => ({
  queryKey: ['reliability', query] as const,
  queryFn: () => apiFetch<Report>('/api/v1/reliability' + (query ? `?${query}` : '')),
});

/** The address that opens a candidate's issue requests, one outcome or all of them. */
export function issuesAddress(row: Candidate, offline: boolean, outcome = ''): Record<string, string> {
  return { model: row.model, fingerprints: offline ? 'all' : row.current ? 'current' : 'historical', issue_candidate: row.candidate, issue_outcome: outcome };
}

const percent = (value: number | null) => value === null ? '—' : `${value.toFixed(1)}%`;
const factor = (row: Candidate, offline: boolean) => offline ? '—' : `×${row.factor.toFixed(3)}`;
const roleName = (role: string) => role || 'Direct model request';
const kind = (row: { current: boolean }, offline: boolean) => offline ? 'saved fingerprint' : row.current ? 'current' : 'historical';
const shown = (values: Record<string, string>) => Object.fromEntries(Object.entries(values).filter(([name, value]) => value && value !== DEFAULTS[name]));
const go = (values: Record<string, string>) => setAddress(shown(values));
const href = (values: Record<string, string>) => '/reliability?' + new URLSearchParams(shown(values));

function Identity({ row, offline }: { row: { model: string; fingerprint: string; current: boolean }; offline: boolean }) {
  return (
    <>
      <strong data-model className="break-words">{row.model}</strong>
      <Sub><span data-identity title={row.fingerprint}>{row.fingerprint.slice(0, 12)} · {kind(row, offline)}</span></Sub>
    </>
  );
}

function State({ row, offline }: { row: Candidate; offline: boolean }) {
  const tone = offline ? 'neutral' : row.state === 'eligible' ? 'success' : row.state === 'cooldown' ? 'warning' : 'danger';
  return <span data-state><Badge tone={tone}>{offline ? 'State unavailable' : row.state}</Badge></span>;
}

/** A fault count that opens the requests behind it, when there are any. */
function FaultCount({ row, fault, offline }: { row: Candidate; fault: Fault; offline: boolean }) {
  const count = row.counts[fault] ?? 0;
  if (!count) return <>{count}</>;
  const target = issuesAddress(row, offline, fault);
  return (
    <ViewLink href={href(target) + '#reliability-issues'} go={() => { go(target); scrollToIssues(); }}
      aria-label={`View ${fault} requests for ${row.model}, ${row.role || 'direct requests'}`}>{count}</ViewLink>
  );
}

function scrollToIssues() {
  requestAnimationFrame(() => document.getElementById('reliability-issues')?.scrollIntoView?.({ block: 'start' }));
}

/** One candidate's share of successful, errored, timed-out and empty outcomes. */
function OutcomeBar({ row }: { row: Candidate }) {
  const said = `${row.counts.success} successful, ${row.counts.error} errors, ${row.counts.timeout} timeouts, ${row.counts.empty} empty`;
  return (
    <div role="img" aria-label={said} title={said} className="flex h-3 min-w-0 overflow-hidden rounded-full bg-surface-sunken">
      {(['success', ...FAULTS] as Outcome[]).map((part) => (
        <span key={part} data-segment={part} className={FILL[part]} style={{ width: `${row.scored ? 100 * (row.counts[part] ?? 0) / row.scored : 0}%` }} />
      ))}
    </div>
  );
}
const FILL: Record<Outcome, string> = { success: 'bg-success', error: 'bg-danger', timeout: 'bg-warning', empty: 'bg-text-muted' };

function Filters({ report }: { report: Report }) {
  const { filters } = report;
  const offline = report.compute_unavailable;
  const [draft, setDraft] = useState(filters);
  useEffect(() => setDraft(filters), [filters]);
  const apply = (event: FormEvent) => {
    event.preventDefault();
    go({ ...draft, issues: draft.issues === '1' ? '1' : '' });
  };
  const models = [...report.models, ...(filters.model && !report.models.includes(filters.model) ? [filters.model] : [])];
  return (
    <form id="reliability-filters" onSubmit={apply} aria-label="Report filters"
      className="grid grid-cols-[minmax(0,1fr)] items-end gap-3 rounded-lg border border-border bg-surface p-3 sm:grid-cols-2 xl:grid-cols-[minmax(12rem,2fr)_repeat(3,minmax(9rem,1fr))_auto_auto]">
      <Labelled id="reliability-search" label="Find a candidate">
        <Input id="reliability-search" type="search" value={draft.q} placeholder="Model, role or fingerprint…" onChange={(event) => setDraft({ ...draft, q: event.target.value })} />
      </Labelled>
      <Labelled id="reliability-model" label="Model">
        <NativeSelect id="reliability-model" value={draft.model} onChange={(event) => setDraft({ ...draft, model: event.target.value })}
          choices={[{ value: '', label: 'All models' }, ...models.map((name) => ({ value: name, label: name }))]} />
      </Labelled>
      <Labelled id="reliability-role" label="Role">
        <Input id="reliability-role" value={draft.role} placeholder="All roles / direct requests" onChange={(event) => setDraft({ ...draft, role: event.target.value })} />
      </Labelled>
      <Labelled id="reliability-fingerprints" label="Fingerprint">
        <NativeSelect id="reliability-fingerprints" disabled={offline} value={offline ? 'all' : draft.fingerprints}
          onChange={(event) => setDraft({ ...draft, fingerprints: event.target.value })}
          choices={offline ? [{ value: 'all', label: 'All saved fingerprints' }]
            : [{ value: 'current', label: 'Current' }, { value: 'all', label: 'Current & historical' }, { value: 'historical', label: 'Historical' }]} />
      </Labelled>
      <label className="flex h-control items-center gap-2 text-sm font-semibold">
        <input id="reliability-issues-only" type="checkbox" checked={draft.issues === '1'} onChange={(event) => setDraft({ ...draft, issues: event.target.checked ? '1' : '' })} />
        Issues only
      </label>
      <div className="flex gap-2">
        <Button type="submit" variant="primary">Apply report filters</Button>
        <ButtonLink href="/reliability" onClick={(event) => { event.preventDefault(); setAddress({}); }}>Clear</ButtonLink>
      </div>
    </form>
  );
}

function AttentionChoice({ row, offline, onOpen }: { row: Candidate; offline: boolean; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} data-candidate={row.candidate}
      className="block w-full border-b border-border px-card py-3 text-left last:border-0 hover:bg-surface-sunken">
      <span className="flex justify-between gap-2"><span className="min-w-0"><Identity row={row} offline={offline} /></span><State row={row} offline={offline} /></span>
      <span className="mt-2 flex justify-between gap-2 text-sm"><span data-role>{roleName(row.role)}</span><span><strong data-rate>{percent(row.success_rate)}</strong> success</span></span>
      <span className="mt-1 flex justify-between gap-2 text-sm text-text-muted"><span data-faults>{row.faults} faults / {row.scored} scored</span><span data-factor>{factor(row, offline)}</span></span>
      {row.regression && <small className="mt-1 block font-semibold text-warning" data-regression>Regression warning</small>}
    </button>
  );
}

function IssueRequests({ report, preferences }: { report: Report; preferences: TimePreferences }) {
  const found = report.issues!;
  const offline = report.compute_unavailable;
  const here = Object.fromEntries([...FILTERS].map((name) => [name, report.filters[name]])) as Record<string, string>;
  const choose = (values: Record<string, string>) => go({ ...here, issue_candidate: found.selected, issue_outcome: found.outcome, ...values, issue_page: '' });
  return (
    <section id="reliability-issues" className="scroll-mt-24 lg:col-span-2" aria-labelledby="reliability-issues-heading">
      <Card title={`Issue requests · ${report.filters.model}`} className="min-w-0">
        <p id="reliability-issues-heading" className="mt-0 mb-3 text-sm text-text-muted">Requests counted in this report · last {report.window_days} days · latest {report.sample_limit} scored outcomes per fingerprint and role</p>
        <div className="mb-3 grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-[minmax(0,1fr)_14rem]">
          <Labelled id="reliability-issue-candidate" label="Candidate">
            <NativeSelect id="reliability-issue-candidate" value={found.selected} onChange={(event) => choose({ issue_candidate: event.target.value })}
              choices={[{ value: '', label: 'All shown candidates' },
                ...found.candidates.map((one) => ({ value: one.value, label: `${roleName(one.role)} · ${one.fingerprint.slice(0, 12)} · ${offline ? 'saved' : one.current ? 'current' : 'historical'}` })),
                ...(found.unavailable ? [{ value: found.selected, label: 'Candidate no longer in this view' }] : [])]} />
          </Labelled>
          <Labelled id="reliability-issue-outcome" label="Outcome">
            <NativeSelect id="reliability-issue-outcome" value={found.outcome} onChange={(event) => choose({ issue_outcome: event.target.value })}
              choices={[{ value: '', label: 'All issues' }, { value: 'error', label: 'Errors' }, { value: 'timeout', label: 'Timeouts' }, { value: 'empty', label: 'Empty responses' }]} />
          </Labelled>
        </div>
        <Table id="reliability-issue-table" label={`${report.scope}: error, timeout and empty-response requests behind the selected model's report counts`}
          head={['Request', 'Recorded', 'Outcome', 'Role', 'Model / fingerprint']} empty="No matching issue requests in the current scoring sample.">
          {found.rows.map((one) => (
            <Tr key={`${one.request}-${one.fingerprint}-${one.role}`}>
              <Th><a href={`/requests/${one.request}`}>#{one.request}</a>{one.recovery && <Sub>Recovery check</Sub>}</Th>
              <Td>{one.at ? <time dateTime={one.at}>{formatInstant(one.at, preferences)}</time> : '—'}</Td>
              <Td><Badge tone={one.outcome === 'error' ? 'danger' : one.outcome === 'timeout' ? 'warning' : 'neutral'}>{LABELS[one.outcome]}</Badge></Td>
              <Td>{roleName(one.role)}</Td>
              <Td><Identity row={one} offline={offline} /></Td>
            </Tr>
          ))}
        </Table>
        {found.total > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <span className="text-sm text-text-muted">{found.start}–{found.end} of {found.total} issue requests · {report.scope}</span>
            <Pager total={found.total} page={found.page} pages={found.pages} link={(page) => {
              const values = { ...here, issue_candidate: found.selected, issue_outcome: found.outcome, issue_page: String(page) };
              return { href: href(values) + '#reliability-issues', go: () => go(values) };
            }} />
          </div>
        )}
      </Card>
    </section>
  );
}

const MANAGE_NOTES: Record<string, string> = {
  cooldown: 'Five-minute cooldown in progress. Recovery becomes available when it ends.',
  'recovery required': 'This candidate is ready for a controlled recovery check.',
  eligible: 'This candidate is eligible.',
};

/** What the inspector says about recovery, and why its controls are absent when they are. */
export function manageNote(row: Candidate, offline: boolean): string {
  if (offline) return 'Recovery controls are unavailable while compute is not answering.';
  if (!row.current) return 'Historical fingerprint; controls apply to current candidates.';
  if (!row.may_manage) return 'Model management permission is required for recovery and reset.';
  return MANAGE_NOTES[row.state] ?? 'A recovery check is already running.';
}

function Inspector({ row, report, preferences }: { row: Candidate; report: Report; preferences: TimePreferences }) {
  const offline = report.compute_unavailable;
  const asked = new URLSearchParams(reportQuery(location.search));
  const back = Object.fromEntries([...asked].map(([name, value]) => [`filter_${name}`, value]));
  const fields = { model: row.model, fingerprint: row.fingerprint, role: row.role, ...back };
  const ignored = Object.entries(row.ignored ?? {});
  const issues = issuesAddress(row, offline);
  return (
    <div id="reliability-inspector" className="flex flex-col gap-3">
      <div className="flex justify-between gap-3">
        <div className="min-w-0"><Identity row={row} offline={offline} /><span className="text-sm" data-role>{roleName(row.role)}</span></div>
        <State row={row} offline={offline} />
      </div>
      {row.reason && <p className="m-0 text-sm" data-reason>{row.reason}</p>}
      <div className="grid grid-cols-2 gap-3">
        <StatTile label="Success rate" value={percent(row.success_rate)} />
        <StatTile label="Preference" value={offline ? 'Unavailable' : `×${row.factor.toFixed(3)}`} />
      </div>
      <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
        <dt className="text-text-muted">Successful</dt><dd className="m-0">{row.counts.success}</dd>
        {FAULTS.map((fault) => (
          <Fact key={fault} label={fault === 'empty' ? 'Empty answers' : PLURAL[fault]}><FaultCount row={row} fault={fault} offline={offline} /></Fact>
        ))}
        {row.faults > 0 && (
          <Fact label="Issue requests">
            <ViewLink href={href(issues) + '#reliability-issues'} go={() => { go(issues); scrollToIssues(); }}>View errors, timeouts & empty responses</ViewLink>
          </Fact>
        )}
        <Fact label="Recent feedback">{row.positive} positive / {row.negative} negative</Fact>
        <Fact label="Ignored outcomes">{ignored.length ? ignored.map(([name, count]) => `${name}: ${count}`).join(' · ') : 'None'}</Fact>
        <Fact label="Latest request">{row.last_request ? <a href={`/requests/${row.last_request}`}>Latest request #{row.last_request}</a> : 'No recent request in scope'}</Fact>
        <Fact label="Last recorded">{row.last_at ? <time dateTime={row.last_at}>{formatInstant(row.last_at, preferences)}</time> : '—'}</Fact>
      </dl>
      <details className="text-sm">
        <summary className="cursor-pointer font-semibold">Fingerprint identity</summary>
        <code className="mt-1 block break-all">{row.fingerprint}</code>
      </details>
      {row.regression && <p className="m-0 border-l-4 border-warning pl-3 text-sm" data-regression>Regression warning: the fault rate rose at least 20 percentage points versus the preceding sample.</p>}
      <section aria-labelledby="reliability-recovery-heading" className="border-t border-border pt-3">
        <h3 id="reliability-recovery-heading" className="mt-0 mb-2 text-base font-semibold">Recovery & scoring</h3>
        <p className="mt-0 text-sm text-text-muted" data-manage-note>{manageNote(row, offline)}</p>
        {row.may_manage && !offline && (
          <div className="flex flex-wrap gap-2">
            {row.state === 'recovery required' && <TwoClickSubmit action="/reliability" fields={fields} name="action" value="recover" label="Run recovery" confirm="Run recovery?" />}
            <TwoClickSubmit action="/reliability" fields={fields} name="action" value="reset" label="Reset reliability" confirm="Reset reliability?" />
          </div>
        )}
        <p className="mt-3 mb-0 text-sm text-text-muted">A recovery check sends a short request as you, at low priority: up to 16 output tokens and 60 seconds. It may load the model or incur hosted cost. Reset starts a fresh scoring window and retains history.</p>
      </section>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <><dt className="text-text-muted">{label}</dt><dd className="m-0 min-w-0 break-words">{children}</dd></>;
}

const SORTS = [
  { value: 'attention', label: 'Attention first' }, { value: 'rate', label: 'Lowest success rate' },
  { value: 'faults', label: 'Most faults' }, { value: 'model', label: 'Model name' },
];

export function Reliability() {
  const address = useAddress();
  const query = reportQuery(address);
  const asked = new URLSearchParams(address);
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const result = useQuery({ ...reliabilityQuery(query), placeholderData: keepPreviousData });
  const report = result.data;
  const [notes, setNotes] = useState(false);
  const said = asked.get('said');
  const failed = asked.get('failed') === '1';
  const inspected = report?.rows.find((row) => row.candidate === asked.get('inspect')) ?? null;
  const offline = report?.compute_unavailable ?? false;
  const open = (row: Candidate) => keepInAddress({ inspect: row.candidate });
  const exportUrl = `/api/v1/reliability?${new URLSearchParams([...new URLSearchParams(query)].filter(([name]) => !name.startsWith('issue_')).concat([['export', 'csv']]))}`;
  const attention = report ? report.attention.map((key) => report.rows.find((row) => row.candidate === key)!).filter(Boolean) : [];
  return (
    <div id="reliability-workspace" className="flex flex-col gap-4">
      <PageHeader title="Reliability" actions={
        <div className="flex flex-wrap gap-2">
          <ButtonLink href="/log?kind=reliability">Reliability events</ButtonLink>
          <ButtonLink href={exportUrl} download>Export CSV</ButtonLink>
        </div>
      } />
      {said && <div data-said><Alert tone={failed ? 'danger' : 'success'} title={said} action={<Button variant="ghost" onClick={() => keepInAddress({ said: null, failed: null })}>Dismiss</Button>} /></div>}
      {result.isError && <Alert tone="danger" title={result.error instanceof ApiError ? result.error.message : 'The reliability report is not answering.'}
        action={<ButtonLink href="/reliability" onClick={(event) => { event.preventDefault(); setAddress({}); }}>Clear filters</ButtonLink>} />}
      {!report && !result.isError && <Skeleton className="h-64" />}
      {report && (
        <>
          {offline && <Alert tone="warning" title="Compute is not answering. Showing saved evidence; fingerprint identity, live state and recovery controls are unavailable." />}
          <p className="m-0 text-sm text-text-muted" data-scope>Last {report.window_days} days · {report.scope} · up to {report.sample_limit} scored outcomes per fingerprint and role</p>
          <div aria-label="Filtered seven-day reliability" className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <div id="kpi-success"><StatTile label="Successful answers" value={percent(report.summary.success_rate)} />
              <Sub>{report.summary.counts.success} of {report.summary.scored} scored outcomes</Sub></div>
            <div id="kpi-faults"><StatTile label="Model faults" value={report.summary.faults} />
              <Sub>{report.summary.counts.error} errors · {report.summary.counts.timeout} timeouts · {report.summary.counts.empty} empty</Sub></div>
            <div id="kpi-excluded"><StatTile label="Excluded candidates" value={report.summary.excluded ?? '—'} /><Sub>Current fingerprints in this view</Sub></div>
            <div id="kpi-regressions"><StatTile label="Regression warnings" value={report.summary.regressions ?? '—'} /><Sub>Current fingerprints in this view</Sub></div>
          </div>
          <Filters report={report} />
          <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(16rem,22rem)_minmax(0,1fr)]" aria-label="Reliability report">
            <Card title="Needs attention" actions={<Badge tone="neutral">{attention.length} {attention.length === 1 ? 'candidate' : 'candidates'}</Badge>} className="min-w-0">
              <div id="attention" className="-mx-card max-h-[28rem] overflow-y-auto border-y border-border">
                {attention.length ? attention.map((row) => <AttentionChoice key={row.candidate} row={row} offline={offline} onOpen={() => open(row)} />)
                  : <p className="m-0 px-card py-3 text-sm text-text-muted">{report.rows.length ? 'No exclusions or regression warnings in this view.' : 'No reliability outcomes in this view.'}</p>}
              </div>
            </Card>
            <Card title="Outcome comparison" className="min-w-0">
              <div className="mb-2 flex flex-wrap gap-3 text-sm text-text-muted" data-legend>
                {(['success', ...FAULTS] as Outcome[]).map((part) => (
                  <span key={part} className="inline-flex items-center gap-1"><span aria-hidden="true" className={cn('size-2.5 rounded-sm', FILL[part])} />{part === 'success' ? 'Successful' : PLURAL[part as Fault]}</span>
                ))}
                <span>Share of scored outcomes</span>
              </div>
              <div id="reliability-chart" role="region" aria-label="Recent successful answers and model faults; exact values in Candidate evidence" tabIndex={0} className="flex max-h-[28rem] flex-col gap-2 overflow-y-auto">
                {report.rows.length ? report.rows.map((row) => (
                  <div key={row.candidate} data-outcome-row className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)_3.5rem] items-center gap-3 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_4rem]">
                    <button type="button" onClick={() => open(row)} className="min-w-0 text-left">
                      <span className="block truncate font-semibold" data-model>{row.model}</span>
                      <Sub>{row.role || 'Direct'} · {offline ? 'saved' : row.current ? 'current' : 'historical'} · n={row.scored}</Sub>
                    </button>
                    <OutcomeBar row={row} />
                    <strong className="text-right text-sm" data-rate>{percent(row.success_rate)}</strong>
                  </div>
                )) : <p className="m-0 text-sm text-text-muted">No scored outcomes to compare.</p>}
              </div>
            </Card>
            {report.issues && <IssueRequests report={report} preferences={preferences} />}
            <section className="min-w-0 lg:col-span-2" aria-labelledby="reliability-heading">
              <Card title="Candidate evidence" className="min-w-0" actions={
                <div className="flex flex-wrap items-center gap-3 text-sm">
                  <span id="reliability-heading" className="text-text-muted">{report.rows.length} candidates</span>
                  <label className="flex items-center gap-2">Sort
                    <NativeSelect id="reliability-sort" className="w-auto" value={report.filters.sort} choices={SORTS}
                      onChange={(event) => keepInAddress({ sort: event.target.value }, DEFAULTS)} />
                  </label>
                </div>
              }>
                <Table id="reliability-table" label="Seven-day reliability counts by model fingerprint and role" end={[2, 3, 4, 5, 6, 7]}
                  head={['Model / fingerprint', 'Role', 'Success rate', 'Successful', 'Errors', 'Timeouts', 'Empty', 'Preference', 'Routing state', 'Inspect']}
                  empty="No reliability outcomes in this view. Clear filters or make a new logged request.">
                  {report.rows.map((row) => (
                    <Tr key={row.candidate} data-candidate={row.candidate}>
                      <Th><Identity row={row} offline={offline} /></Th>
                      <Td>{roleName(row.role)}</Td>
                      <Td className="text-right tabular-nums">{percent(row.success_rate)}</Td>
                      <Td className="text-right tabular-nums">{row.counts.success}</Td>
                      {FAULTS.map((fault) => <Td key={fault} className="text-right tabular-nums"><FaultCount row={row} fault={fault} offline={offline} /></Td>)}
                      <Td className="text-right tabular-nums">{factor(row, offline)}</Td>
                      <Td><State row={row} offline={offline} />{row.regression && <Sub><span data-regression>Regression warning</span></Sub>}</Td>
                      <Td><Button variant="secondary" onClick={() => open(row)} aria-label={`Inspect ${row.model}, ${roleName(row.role)}`}>Inspect</Button></Td>
                    </Tr>
                  ))}
                </Table>
              </Card>
            </section>
            <section className="min-w-0 lg:col-span-2" aria-labelledby="quality-heading">
              <Card title="Answer quality" className="min-w-0">
                <p id="quality-heading" className="mt-0 mb-3 text-sm text-text-muted">Lifetime ratings · across all roles · model and fingerprint filters only</p>
                <Table id="quality-table" label="Lifetime ratings by model fingerprint; score is the share rated good" end={[1, 2, 3]}
                  head={['Model / fingerprint', 'Good', 'Bad', 'Score', 'Latest explanations']} empty="No answers rated yet for this model selection.">
                  {report.quality.map((row) => (
                    <Tr key={`${row.model}-${row.fingerprint}`}>
                      <Th><Identity row={row} offline={offline} /></Th>
                      <Td className="text-right tabular-nums">{row.good}</Td>
                      <Td className="text-right tabular-nums">{row.bad}</Td>
                      <Td className="text-right tabular-nums">{row.score}%</Td>
                      <Td>{row.explanations === undefined ? <Sub>Reading explanations needs the ability to read everyone's log.</Sub>
                        : row.explanations.length ? row.explanations.map((one) => (
                          <small key={one.request} className="block"><a href={`/requests/${one.request}`}>#{one.request}</a> {one.value > 0 ? 'good' : 'bad'} · {one.rater}: {one.explanation}</small>
                        )) : <Sub>No explanations</Sub>}</Td>
                    </Tr>
                  ))}
                </Table>
              </Card>
            </section>
          </div>
          <DisclosureCard title="How scoring, scope and recovery work" open={notes} onToggle={setNotes}>
            <p className="mt-0">Role preference is multiplied by 0.5–1.1 using recent faults and optional feedback. Three consecutive faults exclude a candidate from that role. After a five-minute cooldown, a successful recovery check restores eligibility.</p>
            <p>Counts and feedback follow your log permissions; preference and recovery are shared routing state. Cancelled requests, interrupted benchmarks, restarts, admission refusals and unrecognized answers do not reduce preference. Historical fingerprints stay separate.</p>
            <p className="mb-0">Issues only keeps candidates with an error, timeout or empty answer. A regression is a fault-rate increase of at least 20 percentage points versus the preceding sample.</p>
          </DisclosureCard>
          <Modal open={inspected !== null} onOpenChange={(shown) => { if (!shown) keepInAddress({ inspect: null }); }} title="Candidate evidence" wide>
            {inspected && <Inspector row={inspected} report={report} preferences={preferences} />}
          </Modal>
        </>
      )}
    </div>
  );
}
