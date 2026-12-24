import { Badge, Button, Card, cn, ProgressBar, type Tone } from '@jpkell/ui';
import { useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { ButtonLink, ViewLink } from '../../components/links';
import { SessionForm } from '../../components/SessionForm';
import { formatInstant, type TimePreferences } from '../../time';
import type { BatchRecord, LogEvent, LogPage, TraceChoice } from './api';

const TONES: Record<LogEvent['badge'], Tone> = { red: 'danger', orange: 'warning', green: 'success', secondary: 'neutral' };
/** An event's outcome: Failed, Denied, Completed or Activity. */
export const Outcome = ({ event }: { event: LogEvent }) => <Badge tone={TONES[event.badge]}>{event.outcome}</Badge>;

/** How a page asks for one event to be opened: its address, and the change made in place. */
export type Opener = (event: LogEvent, focus: 'detail-title' | 'timeline-title') => { href: string; go: () => void };

const RecordLink = ({ event, primary }: { event: LogEvent; primary?: boolean }) => (
  primary ? <ButtonLink primary href={event.record_url} data-log-record aria-label={`${event.record_label} for event #${event.id}`}>{event.record_label} →</ButtonLink>
    : <a href={event.record_url} className="text-sm" data-log-record aria-label={`${event.record_label} for event #${event.id}`}>{event.record_label} →</a>
);

/** The Trace workspace's left column: each trace (or untraced event) in the result window, its worst outcome shown. */
export function TraceList({ page, open, filtered }: { page: LogPage; open: Opener; filtered: boolean }) {
  return (
    <section id="trace-list" aria-labelledby="trace-list-title" className="min-w-0 overflow-hidden rounded-md border border-border bg-surface">
      <h3 id="trace-list-title" className="px-card pt-card text-lg font-semibold text-text">Traces &amp; untraced events</h3>
      <p id="trace-count" className="border-b border-border px-card py-2 text-sm text-text-muted">
        {page.counts.traces} trace{page.counts.traces === 1 ? '' : 's'} · {page.counts.untraced} untraced event{page.counts.untraced === 1 ? '' : 's'}
      </p>
      <div id="trace-choices" className="max-h-[49rem] overflow-auto">
        {page.traces.map((choice: TraceChoice) => {
          const target = open(choice.event, 'timeline-title');
          return (
            <ViewLink key={`${choice.label}`} href={target.href} go={target.go} data-log-select aria-current={choice.active || undefined}
              className={cn('block border-b border-border p-4 text-text no-underline hover:bg-surface-sunken [overflow-wrap:anywhere]',
                choice.active && 'bg-highlight-soft shadow-[inset_3px_0_var(--color-highlight)]')}>
              <span className="flex justify-between gap-2"><strong className="font-mono text-sm">{choice.label}</strong><Outcome event={choice.event} /></span>
              <span className="mt-2 block">{choice.event.model || `${choice.event.kind} activity`}</span>
              <span className="mt-1 block text-sm text-text-muted">{choice.count} matching event{choice.count === 1 ? '' : 's'} · {choice.event.user}</span>
            </ViewLink>
          );
        })}
        {page.traces.length === 0 && (
          <div className="p-4">
            <strong className="mb-2 block">Nothing on record{filtered ? ' that fits' : ''}.</strong>
            <span className="text-sm text-text-muted">Try a wider time range or </span><a href="/log">reset the filters</a>.
          </div>
        )}
      </div>
    </section>
  );
}

/** The selected event's trace, oldest first, across every filter (up to 1,000 events). */
export function Timeline({ page, open, preferences }: { page: LogPage; open: Opener; preferences: TimePreferences }) {
  const selected = page.selected;
  const note = !selected ? 'Choose a trace or an event to inspect its recorded evidence.'
    : !selected.context_trace ? 'No trace ID was recorded. This event is shown on its own.'
      : `${page.timeline.length} recorded events · ${page.context_matches} in this result window · oldest first`
        + (selected.trace ? '' : ` · linked by recorded ${selected.kind === 'task' ? 'task' : 'batch'} ID`);
  return (
    <section id="trace-timeline" aria-labelledby="timeline-title" className="min-w-0 overflow-hidden rounded-md border border-border bg-surface">
      <div className="border-b border-border p-card">
        <p className="mb-1 text-sm text-text-muted">Trace timeline</p>
        <h3 id="timeline-title" tabIndex={-1} className="font-mono text-lg font-semibold text-text [overflow-wrap:anywhere]">
          {selected ? selected.context_trace || `Untraced event #${selected.id}` : 'Select a trace'}
        </h3>
        <p id="timeline-note" className="mt-1 text-sm text-text-muted">{note}</p>
        {page.context_capped && <p className="mt-2 text-sm text-warning">Trace limit reached. The timeline may be incomplete.</p>}
      </div>
      {page.context_error && (
        <p role="alert" className="m-3 rounded-md border border-warning bg-warning-soft p-3 text-sm text-text">
          Trace context could not be loaded. Only the selected event is shown. Use Refresh now to retry.
        </p>
      )}
      <ol id="timeline-events" className="m-0 list-none py-6 pl-8 pr-5">
        {page.timeline.map((event) => {
          const target = open(event, 'detail-title');
          const current = event.id === selected?.id;
          return (
            <li key={event.id} data-event-id={event.id} className="relative border-l border-border pb-6 pl-4 last:border-l-transparent last:pb-0">
              <span aria-hidden className="absolute -left-[0.3rem] top-[0.9rem] size-[0.55rem] rounded-full bg-highlight" />
              <ViewLink href={target.href} go={target.go} data-log-select aria-current={current || undefined}
                className={cn('block rounded-md border p-3 text-text no-underline hover:bg-surface-sunken [overflow-wrap:anywhere]',
                  current ? 'border-highlight bg-highlight-soft' : 'border-border')}>
                <span className="flex flex-wrap justify-between gap-2"><strong>{event.title}</strong>
                  <span className="font-mono text-xs text-text-muted"><time dateTime={event.instant ?? undefined}>{formatInstant(event.instant, preferences)}</time></span></span>
                <span className="mt-1 block text-sm text-text-muted">{event.summary}</span>
                <span className="mt-2 flex items-center gap-2"><Outcome event={event} /><span className="text-sm text-text-muted">{event.node}</span></span>
              </ViewLink>
              <div className="mt-2"><RecordLink event={event} /></div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

const Fact = ({ label, value }: { label: string; value: string }) => (
  <div className="min-w-0"><dt className="mb-0.5 text-xs text-text-muted">{label}</dt><dd className="m-0 text-sm [overflow-wrap:anywhere]">{value}</dd></div>
);

/** Everything recorded about the selected event, except captured request and response bodies, which stay on its record page. */
export function Inspector({ page, preferences, tell }: { page: LogPage; preferences: TimePreferences; tell: (message: string) => void }) {
  const record = page.selected;
  const json = record ? JSON.stringify(record.raw, null, 2) : '{}';
  const copy = () => navigator.clipboard.writeText(json).then(() => tell('Copied.'),
    () => tell('Clipboard unavailable. Select and copy the JSON or browser address.'));
  return (
    <div id="inspector">
      <Card title="Event inspector" actions={<Badge>Recorded evidence</Badge>} className="overflow-hidden p-0 [&>header]:px-card [&>header]:pt-card">
        {!record ? (
          <p id="inspector-empty" className="p-4 text-text-muted">Select an event to inspect its recorded fields and related activity.</p>
        ) : (
          <div id="inspector-content">
            <div className="border-b border-border p-3">
              <div className="mb-3 flex items-center justify-between gap-2"><Outcome event={record} /><code id="detail-id">#{record.id}</code></div>
              <h3 id="detail-title" tabIndex={-1} className="text-lg font-semibold text-text [overflow-wrap:anywhere]">{record.title}</h3>
              <p id="detail-summary" className="mb-0 text-sm text-text-muted [overflow-wrap:anywhere]">{record.summary}</p>
              <div className="mt-3"><RecordLink event={record} primary /></div>
            </div>
            <dl id="detail-facts" className="m-0 grid grid-cols-2 gap-4 border-b border-border p-3">
              <Fact label="Recorded at" value={formatInstant(record.instant, preferences)} />
              <Fact label="Node" value={record.node} />
              <Fact label="User" value={record.user} />
              <Fact label="Model" value={record.model || 'Not recorded'} />
              <Fact label="Caller" value={record.caller || 'Not recorded'} />
              <Fact label="Trace ID" value={record.trace || 'Not recorded'} />
              <Fact label="Request reference" value={record.request_id ? `#${record.request_id}` : 'Not recorded'} />
              <Fact label="Sensitivity" value={record.level || 'Not recorded'} />
            </dl>
            <div className="border-b border-border p-3">
              <h4 className="mb-2 font-semibold text-text">Recorded details</h4>
              <dl id="detail-payload" className="m-0 grid gap-3">
                {Object.entries(record.details).map(([key, value]) => (
                  <div key={key} className="grid grid-cols-[minmax(6rem,.8fr)_minmax(0,1.2fr)] gap-2">
                    <dt className="text-xs text-text-muted">{key}</dt><dd className="m-0 font-mono text-xs [overflow-wrap:anywhere]">{value}</dd>
                  </div>
                ))}
                {Object.keys(record.details).length === 0 && <Fact label="Details" value="No additional fields recorded" />}
              </dl>
            </div>
            <details id="log-raw" className="p-3">
              <summary className="cursor-pointer font-semibold">Raw event JSON</summary>
              <pre id="detail-json" tabIndex={0} className="mt-3 mb-0 max-h-[22rem] overflow-auto whitespace-pre-wrap rounded-sm bg-surface-sunken p-3 text-xs [overflow-wrap:anywhere]">{json}</pre>
            </details>
            <div className="flex flex-wrap gap-2 border-t border-border p-3">
              <Button onClick={copy}>Copy JSON</Button>
              <ButtonLink href={page.export.json} download>Download event</ButtonLink>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}

const COLUMNS = ['Time ↓', 'Event', 'Outcome', 'Model', 'Node', 'User', 'Details', 'Trace'];

/**
 * Every event in the result window, newest first, one line each. Double-click a row, or press Enter
 * on it, to open it in the Trace workspace; `hold` pauses the refresh while a double-click lands.
 */
export function EventTable({ page, open, preferences, hold }: { page: LogPage; open: Opener; preferences: TimePreferences; hold: () => void }) {
  const openRow = (event: LogEvent) => (action: MouseEvent | KeyboardEvent) => {
    if ((action.target as HTMLElement).closest('a,button,input,select,textarea,summary')) return;
    if ('key' in action && action.key !== 'Enter') return;
    action.preventDefault();
    open(event, 'detail-title').go();
  };
  return (
    <Card title="All matching events" className="p-0 [&>header]:px-card [&>header]:pt-card">
      <p className="-mt-2 mb-2 px-card text-sm text-text-muted">Newest first. Double-click a row or follow its event link to open it in the Trace workspace.</p>
      <div id="event-list">
        <div id="log-table-scroll" tabIndex={0} role="region" aria-label="AI event table" className="max-h-[calc(100vh-10rem)] overflow-auto">
          <table id="log-table" className="w-full border-collapse text-[0.8125rem]">
            <caption className="sr-only">All events in the current result window, newest first. Double-click a row, press Enter on a focused row, or follow its event link to open the Trace workspace.</caption>
            <thead className="sticky top-0 z-[1] bg-surface">
              <tr>{COLUMNS.map((label, index) => <th key={label} scope="col" aria-sort={index === 0 ? 'descending' : undefined}
                className="whitespace-nowrap border-b border-border px-2 py-1 text-left text-xs font-semibold text-text-muted">{label}</th>)}</tr>
            </thead>
            <tbody>
              {page.events.map((event) => {
                const target = open(event, 'detail-title');
                return (
                  <tr key={event.id} data-log-table-row data-event-id={event.id} tabIndex={0} onDoubleClick={openRow(event)} onKeyDown={openRow(event)}
                    onPointerDown={(_: PointerEvent) => hold()}
                    className="cursor-pointer border-b border-border hover:bg-surface-sunken focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus [&>td]:whitespace-nowrap [&>td]:px-2 [&>td]:py-1 [&>td]:align-middle">
                    <td className="tabular"><time dateTime={event.instant ?? undefined}>{formatInstant(event.instant, preferences, false)}</time></td>
                    <td>
                      <ViewLink href={target.href} go={target.go} data-log-select className="font-semibold text-text no-underline hover:text-highlight hover:underline">
                        {event.title} <span className="font-mono text-text-muted">#{event.id}</span><span className="sr-only"> · Open in Trace workspace</span>
                      </ViewLink>
                      <span className="ml-2"><RecordLink event={event} /></span>
                    </td>
                    <td><Outcome event={event} /></td>
                    <td><span className="block max-w-[12rem] truncate" title={event.model || 'No model'}>{event.model || 'No model'}</span></td>
                    <td>{event.node}</td>
                    <td>{event.user}</td>
                    <td><span className="block max-w-[22rem] truncate" title={event.summary}>{event.summary}</span></td>
                    <td><span className="block max-w-[12rem] truncate font-mono text-xs" title={event.trace || '—'}>{event.trace || '—'}</span></td>
                  </tr>
                );
              })}
              {page.events.length === 0 && (
                <tr><td colSpan={8} className="p-4 text-text-muted">No events match these filters. Try a wider time range or reset the filters.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </Card>
  );
}

/** A batch trace with no events left: its saved state, files for its owner, and Cancel while it runs (which returns to Batches). */
export function BatchCard({ batch, preferences }: { batch: BatchRecord; preferences: TimePreferences }) {
  const [armed, setArmed] = useState(false);
  const done = batch.counts.completed + batch.counts.failed;
  return (
    <div id="batch-history-record" className="mb-4">
      <Card title="Retained batch record">
        <p className="text-sm text-text-muted">No event history is retained for this batch. Its saved state and available results are shown below.</p>
        <div className="mb-3 flex flex-wrap items-center gap-2"><strong>{batch.name}</strong><Badge>{batch.state}</Badge></div>
        <code className="mb-3 block [overflow-wrap:anywhere]">{batch.id}</code>
        <div className="grid gap-3 md:grid-cols-2">
          <ProgressBar value={done} max={batch.counts.total || 1}
            label={`${done.toLocaleString()} / ${batch.counts.total.toLocaleString()} processed: ${batch.counts.completed.toLocaleString()} successful, ${batch.counts.failed.toLocaleString()} errors`} />
          <div className="text-sm">
            <div>Submitted: {formatInstant(batch.submitted, preferences)}</div>
            <div>Finished: {formatInstant(batch.finished, preferences)}</div>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {batch.output_file && <ButtonLink href={`/batches/${encodeURIComponent(batch.output_file)}`}>Answers</ButtonLink>}
          {batch.error_file && <ButtonLink href={`/batches/${encodeURIComponent(batch.error_file)}`}>Errors</ButtonLink>}
          {batch.may_cancel && (
            <SessionForm action="/batches" fields={{ batch: batch.id, return_to: '/batches', ...(batch.node ? { node: batch.node } : {}) }}>
              {(ready) => armed
                ? <Button type="submit" name="do" value="cancel" variant="danger" disabled={!ready}>Confirm cancel</Button>
                : <Button onClick={() => setArmed(true)} aria-label={`Cancel ${batch.name}`}>Cancel</Button>}
            </SessionForm>
          )}
          {!batch.owner ? <span className="text-sm text-text-muted">Files visible to owner</span>
            : !batch.output_file && !batch.error_file && (
              <span className="text-sm text-text-muted">{['in_progress', 'paused', 'cancelling'].includes(batch.status) ? 'Files available when finished' : 'No result files'}</span>
            )}
        </div>
      </Card>
    </div>
  );
}
