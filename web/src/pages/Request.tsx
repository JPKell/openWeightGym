import { ApiError } from '@jpkell/auth-client';
import { Alert, Button, Card, PageHeader, Skeleton, StatTile } from '@jpkell/ui';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { shellQuery } from '../api';
import { ButtonLink, ChoicePills } from '../components/links';
import { SessionForm } from '../components/SessionForm';
import { Sub, Table, Td, Tr } from '../components/Table';
import { TwoClickSubmit } from '../components/TwoClickSubmit';
import { keepInAddress, useAddress } from '../hooks/address';
import { usePolling } from '../hooks/polling';
import { formatInstant, type TimePreferences } from '../time';
import { cost, fact, ledgerReturn, nodeName, requestQueryOptions, seconds, tokens, type RequestRecord } from './requests/api';
import { SecurityBadge, StatusBadge, Spans } from './Requests';
import { copyText } from '../clipboard';

const VIEWS = [
  { value: 'diagnostics', label: 'Diagnostics' },
  { value: 'content', label: 'Request & response' },
  { value: 'activity', label: 'Related activity' },
  { value: 'raw', label: 'Raw metadata' },
] as const;
type View = typeof VIEWS[number]['value'];
// The Jinja page's anchors still open their view.
const ANCHORS: Record<string, View> = { '#request-related': 'activity', '#request-activity-panel': 'activity', '#request-content-panel': 'content', '#request-raw-panel': 'raw' };

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="mb-0.5 text-xs text-text-muted">{label}</dt>
      <dd className="m-0 text-sm break-words">{children === null || children === undefined || children === '' ? '—' : children}</dd>
    </div>
  );
}

function Passport({ record, preferences, onView }: { record: RequestRecord; preferences: TimePreferences; onView: (view: View) => void }) {
  const { asked, ended, links } = record;
  const fingerprint = typeof ended?.fingerprint === 'string' ? ended.fingerprint : '';
  return (
    <Card title="Request facts" className="min-w-0">
      <dl className="m-0 grid grid-cols-2 gap-4 lg:grid-cols-1">
        <Fact label="Security level"><SecurityBadge level={asked.level as string | null} /></Fact>
        <Fact label="User">{fact(asked.user)}</Fact>
        <Fact label="From / IP">{fact(asked.caller)}</Fact>
        <Fact label="Model">
          {links.model ? <a href={links.model}>{fact(asked.model)}</a> : fact(asked.model)}
          {Boolean(asked.hosted) && <Sub>answered off this machine as {fact(asked.hosted)}{asked.instead_of ? `, in place of ${fact(asked.instead_of)}` : ''}</Sub>}
        </Fact>
        <Fact label="Node">{nodeName(asked.machine)}</Fact>
        <Fact label="Asked at">{formatInstant(asked.at, preferences)}</Fact>
        {ended && <>
          <Fact label="Ended at">{formatInstant(ended.at, preferences)}</Fact>
          <Fact label="HTTP status">{fact(ended.status)}</Fact>
          {Boolean(ended.by) && <Fact label="Ended by">{fact(ended.by)}</Fact>}
        </>}
        <Fact label="Path">{fact(asked.path)}</Fact>
        {Boolean(asked.trace) && <Fact label="Piece of work">{fact(asked.trace)}</Fact>}
        {ended && <>
          {ended.waited !== undefined && <Fact label="Admission incl. loading">{`${fact(ended.waited)} s`}</Fact>}
          {ended.ran !== undefined && <Fact label="Upstream request">{`${fact(ended.ran)} s`}</Fact>}
          {ended.prompt_tokens !== undefined && <Fact label="Tokens in">{tokens(ended.prompt_tokens)}</Fact>}
          {ended.answer_tokens !== undefined && <Fact label="Tokens out">{tokens(ended.answer_tokens)}</Fact>}
          {ended.cost !== undefined && <Fact label="Recorded cost">{cost(ended.cost)}</Fact>}
          {fingerprint && <Fact label="Fingerprint">{links.fingerprints
            ? <a href={`/fingerprints?start=${encodeURIComponent(fingerprint)}`}><code>{fingerprint.slice(0, 12)}</code></a>
            : <code>{fingerprint.slice(0, 12)}</code>}</Fact>}
          {Boolean(ended.build) && <Fact label="llama-server">{fact(ended.build)}</Fact>}
        </>}
        {record.looked_at.map((look, index) => <Fact key={index} label="Looked at">by {look.user} at {formatInstant(look.at, preferences)}</Fact>)}
      </dl>
      {Boolean(asked.request_id) && (
        <div className="mt-5 border-t border-border pt-4">
          <span className="text-sm text-text-muted">Ingress ID</span>
          <a className="block" href={`/requests?${new URLSearchParams({ request_id: String(asked.request_id), since: '0', observe: '1' })}`}><code className="text-xs break-all">{fact(asked.request_id)}</code></a>
        </div>
      )}
      <nav aria-label="Request sections" className="mt-5 grid gap-2 border-t border-border pt-4 text-sm">
        {([['diagnostics', '01', 'Timing & diagnostics'], ['content', '02', 'Request & response'], ['activity', '03', 'Related activity']] as const).map(([view, number, label]) => (
          <button key={view} type="button" className="flex gap-3 text-left text-highlight" onClick={() => onView(view)}>{number} <span>{label}</span></button>
        ))}
      </nav>
    </Card>
  );
}

function Diagnostics({ record }: { record: RequestRecord }) {
  const { asked, ended, view, links } = record;
  const diagnostic = record.diagnostics;
  const estimate = ended?.admission_estimate as { seconds?: number | null; basis?: string; unknown?: string[] } | undefined;
  const context = diagnostic.context;
  const at = encodeURIComponent(String(ended?.at ?? asked.at ?? ''));
  const node = asked.machine ? `node=${encodeURIComponent(String(asked.machine))}&` : '';
  return (
    <Card title="Diagnostics" className="min-w-0">
      <div id="request-diagnostics" className="flex flex-col gap-3">
        <p className="m-0 text-sm text-text-muted">Wall-clock stages are measured on compute, starting at admission. Control node authentication, waking compute and delivery to your app are outside this measurement. Native timings overlap these stages.</p>
        {!diagnostic.available && <p className="m-0 text-text-muted">Detailed timing was not recorded for this request. Legacy measurements and inferred totals are labelled below.</p>}
        {diagnostic.truncated && <p className="m-0 text-warning">The stage history reached its limit; some later stage boundaries are unavailable.</p>}
        {estimate && (
          <p className="m-0 text-sm"><strong>Wait estimated at admission:</strong> {typeof estimate.seconds === 'number' ? `${estimate.seconds} s` : 'Unavailable'}.
            {' '}{estimate.basis}. This is a prediction, separate from the measured stages below.
            {estimate.unknown?.length ? <span className="text-text-muted"> {estimate.unknown.join(' ')}</span> : null}</p>
        )}
        <Table id="request-timeline" className="min-w-[490px]" label="Measured stages" head={['Stage', 'Duration', 'Evidence']} empty="Stage durations unavailable.">
          {(diagnostic.phases ?? []).map((phase, index) => (
            <Tr key={index}>
              <Td>{phase.label}</Td>
              <Td className="whitespace-nowrap">{phase.seconds.toFixed(3)} s
                {diagnostic.available && view.total ? (
                  <div aria-hidden="true" className="mt-1 h-1.5 min-w-20 rounded-sm bg-surface-sunken">
                    <div className="h-full rounded-sm bg-highlight" style={{ width: `${Math.min(100, (phase.seconds / view.total) * 100).toFixed(2)}%` }} />
                  </div>
                ) : null}
              </Td>
              <Td>{phase.basis}</Td>
            </Tr>
          ))}
        </Table>
        <Table id="request-measurements" className="min-w-[550px]" label="Measurements" head={['Measurement', 'Duration', 'Evidence']} empty="No measurements recorded.">
          {(diagnostic.metrics ?? []).map((metric) => (
            <Tr key={metric.label}>
              <Td>{metric.label}</Td>
              <Td className="whitespace-nowrap">{metric.seconds !== null ? `${metric.seconds.toFixed(3)} s` : 'Unavailable'}</Td>
              <Td className="text-sm text-text-muted">{metric.seconds !== null ? metric.basis : 'Not recorded or not observed separately'}</Td>
            </Tr>
          ))}
        </Table>
        {Boolean(asked.role) && <p className="m-0"><strong>Requested role:</strong> {fact(asked.role)} · <strong>Selected:</strong> {fact(asked.picked || asked.model)}<br />
          <span className="text-text-muted">{fact(asked.because)}</span></p>}
        {context && Object.keys(context).length > 0 && (
          <>
            <dl className="m-0 grid grid-cols-2 gap-x-4 gap-y-2 text-sm md:grid-cols-4">
              <dt className="font-semibold">Route</dt><dd className="m-0">{context.source}</dd>
              <dt className="font-semibold">Images sent</dt><dd className="m-0">{context.images ? 'Yes' : 'No'}</dd>
              <dt className="font-semibold">Tools offered</dt><dd className="m-0">{context.tools_offered}</dd>
              {context.vision_configured !== undefined && <><dt className="font-semibold">Projector</dt><dd className="m-0 break-words">{context.projector || 'Not configured'}</dd></>}
              {context.context_tokens ? <><dt className="font-semibold">Context</dt><dd className="m-0">{context.context_tokens.toLocaleString('en-US')} tokens</dd></> : null}
              {context.cards !== undefined && <><dt className="font-semibold">Placement</dt><dd className="m-0">{context.cards.join(', ') || 'CPU'}</dd></>}
            </dl>
            {context.images && context.source === 'local' && !context.vision_configured &&
              <p className="m-0 text-warning">Images were sent with no projector configured. An image-capable GGUF needs its matching projector to read them.</p>}
          </>
        )}
        {(diagnostic.tools ?? []).map((tool, index) => (
          <p key={index} className="m-0 text-sm"><strong>Model requested tool:</strong> <code>{tool.tool}</code> · observed {tool.offset.toFixed(3)} s after admission. Execution is only confirmed by a separate tool record.</p>
        ))}
        {Boolean(ended?.why) && <p className="m-0 break-words"><strong>Failure detail:</strong> {fact(ended?.why)}</p>}
        <div className="flex flex-wrap gap-2">
          {Boolean(asked.trace) && <ButtonLink href={`/log?trace=${encodeURIComponent(String(asked.trace))}`}>Trace {fact(asked.trace)}</ButtonLink>}
          {links.output && <>
            <ButtonLink href={`/output?${node}source=loadcoach&at=${at}`}>LoadCoach output around this request</ButtonLink>
            <ButtonLink href={`/output?${node}source=kernel&at=${at}&before=300&after=60`}>GPU / memory journal</ButtonLink>
          </>}
        </div>
      </div>
    </Card>
  );
}

function Kept({ title, length, text, live }: { title: string; length?: number; text: string; live?: boolean }) {
  return (
    <div className="flex flex-col gap-1">
      <h4 className="m-0 text-sm font-semibold text-text-muted">{title}{length !== undefined && <small className="ml-2 font-normal">{length.toLocaleString('en-US')} characters{live ? ' so far' : ''}</small>}</h4>
      <pre data-kept className="m-0 max-h-[28rem] overflow-auto rounded-md border border-border bg-surface-sunken p-3 text-sm whitespace-pre-wrap break-words">{text}</pre>
    </div>
  );
}

function Sent({ record }: { record: RequestRecord }) {
  const sent = record.sent;
  if (!sent) return null;
  return (
    <Card title="Request" className="min-w-0">
      {sent.too_big ? <p className="m-0 text-text-muted">It was {sent.too_big.toLocaleString('en-US')} bytes, too large to keep in full.</p> : (
        <div className="flex flex-col gap-3">
          <p className="m-0 text-text-muted">
            {sent.settings.map(([name, value], index) => <span key={name}>{index > 0 && ' · '}{name} <code>{value}</code></span>)}
            {sent.tools.length > 0 && <> · {sent.tools.length} tool{sent.tools.length === 1 ? '' : 's'} offered: {sent.tools.map((tool, index) => <span key={index}>{index > 0 && ', '}<code>{tool}</code></span>)}</>}
          </p>
          {sent.messages.map((message, index) => (
            <Kept key={index} title={message.role + (message.name ? ` ${message.name}` : '')}
              text={message.content + message.tool_calls.map((call) => `\n[asks for the tool ${call.name}: ${call.arguments}]`).join('')} />
          ))}
        </div>
      )}
    </Card>
  );
}

function Feedback({ record }: { record: RequestRecord }) {
  const { feedback } = record;
  const [explanation, setExplanation] = useState(feedback.explanation ?? '');
  const [armed, setArmed] = useState(false);
  if (feedback.unavailable) return <p className="mt-3 mb-0 text-sm text-text-muted">Answer feedback is unavailable while current model eligibility cannot be checked.</p>;
  if (!feedback.may_feedback) return null;
  return (
    <SessionForm action={`/requests/${record.id}/feedback`} fields={{}}>
      {(ready) => (
        <div className="mt-3 flex flex-col gap-2" role="group" aria-label="Answer feedback">
          <label className="sr-only" htmlFor="feedback-explanation">Why (optional)</label>
          <textarea id="feedback-explanation" name="explanation" maxLength={2000} rows={2} placeholder="Why (optional)" value={explanation}
            onChange={(event) => setExplanation(event.target.value)}
            className="w-full rounded-sm border border-border-strong bg-surface-raised p-2 text-text" />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" name="value" value="1" variant={feedback.feedback === 1 ? 'primary' : 'secondary'} disabled={!ready} aria-pressed={feedback.feedback === 1}>Helpful</Button>
            <Button type="submit" name="value" value="-1" variant={feedback.feedback === -1 ? 'danger' : 'secondary'} disabled={!ready} aria-pressed={feedback.feedback === -1}>Unhelpful</Button>
            {feedback.feedback ? (armed
              ? <Button key="confirm" type="submit" name="value" value="0" variant="danger" disabled={!ready}>Remove rating?</Button>
              : <Button key="arm" onClick={() => setArmed(true)}>Remove rating</Button>) : null}
          </div>
        </div>
      )}
    </SessionForm>
  );
}

function Response({ record }: { record: RequestRecord }) {
  const parts = record.so_far;
  const said = record.said;
  return (
    <Card title="Response" className="min-w-0">
      <div id="request-response" className="flex flex-col gap-3">
        {record.state ? (
          <>
            {record.unreadable && <p className="m-0 text-text-muted">{record.unreadable}</p>}
            {parts?.reasoning.length ? <Kept title="Thinking" length={parts.reasoning.length} text={parts.reasoning.tail} live /> : null}
            {parts?.content.length ? <Kept title="Answer" length={parts.content.length} text={parts.content.tail} live /> : null}
            {parts?.raw.length ? <Kept title="What came back so far" text={parts.raw.tail} /> : null}
            {!(parts?.reasoning.length || parts?.content.length || parts?.raw.length || record.unreadable) &&
              <p className="m-0 text-text-muted">Nothing has come back yet. An answer that is not streamed shows nothing until it ends.</p>}
          </>
        ) : said ? (
          <>
            {said.reasoning && <Kept title="Thinking" length={said.reasoning.length} text={said.reasoning} />}
            {said.content && <Kept title="Answer" length={said.content.length} text={said.content} />}
            {said.calls.map((call, index) => <Kept key={index} title={`Asked for the tool ${call.tool}`} text={call.arguments} />)}
            {said.raw && <Kept title="What came back, as it came" text={said.raw} />}
          </>
        ) : (
          <p className="m-0 text-text-muted">
            {record.text_kept && !record.has_text ? "What this request was answered is kept. Reading someone else's needs the ability to read kept text."
              : record.has_text ? 'Nothing came back to keep.' : 'What it was answered is no longer kept: only the latest requests are kept in full.'}
          </p>
        )}
        {!record.state && <Feedback key={`${record.feedback.feedback ?? ''}-${record.feedback.explanation ?? ''}`} record={record} />}
      </div>
    </Card>
  );
}

function Activity({ record, preferences }: { record: RequestRecord; preferences: TimePreferences }) {
  const { related, asked } = record;
  return (
    <>
      <Card title="Related activity" className="min-w-0">
        <div id="request-related">
          <p className="mt-0 text-sm text-text-muted">Trace entries share a correlation ID; they are not necessarily child operations of this request. Model events match the selected model and request time window. Tool durations are shown only when ToolLocker recorded them.</p>
          <Table id="request-activity" label="Correlated activity" head={['When', 'Source', 'Activity', 'Duration', 'Detail']} empty="No correlated activity is available in your log scope.">
            {related.events.map((event) => (
              <Tr key={`${event.kind}-${event.id}`}>
                <Td className="whitespace-nowrap">{formatInstant(event.at, preferences)}</Td>
                <Td>{event.kind}</Td>
                <Td><a href={event.href}>{event.what}</a></Td>
                <Td className="whitespace-nowrap">{event.took !== undefined ? `${event.took} s` : 'Unavailable'}</Td>
                <Td className="break-words">{event.tool || event.model || ''}{event.why && ` · ${event.why}`}</Td>
              </Tr>
            ))}
          </Table>
          {related.truncated && <p className="mb-0 text-sm text-text-muted">Recent activity is capped at 200 trace entries and 50 model events. Open the trace log for more.</p>}
        </div>
      </Card>
      {Boolean(asked.request_id) && (
        <Card title="Distributed timeline" className="min-w-0">
          <p className="mt-0 text-sm">Ingress ID: <a href={`/requests?${new URLSearchParams({ request_id: String(asked.request_id), since: '0', observe: '1' })}`}><code>{fact(asked.request_id)}</code></a></p>
          {record.observation && <Spans report={record.observation} />}
        </Card>
      )}
    </>
  );
}

function History({ record, preferences }: { record: RequestRecord; preferences: TimePreferences }) {
  const { distribution } = record;
  const p = (value: number | null) => value !== null ? `${value.toFixed(3)} s` : 'Unavailable';
  return (
    <>
      {distribution && (
        <Card title="Recent latency and errors" className="min-w-0">
          <p className="mt-0 text-sm text-text-muted">{distribution.scope} · latest {distribution.examined} retained request endings, capped at {distribution.limit}. Benchmarks are excluded. Percentiles use only measured compute totals; errors are server failures, timeouts and restarts. Refusals and cancellations remain in the request count.</p>
          <Table id="request-distribution-table" label="Recent latency and errors by group" end={[2, 3, 4, 5, 6]}
            head={['Group', 'Value', 'Requests', 'Errors', 'Measured', 'p50', 'p95']} empty="No matching completed requests in this recent window.">
            {distribution.groups.map((group) => (
              <Tr key={`${group.dimension}-${group.value}`}>
                <Td>{group.dimension}</Td><Td className="break-words">{group.value}</Td>
                <Td className="text-right tabular-nums">{group.requests}</Td>
                <Td className="text-right tabular-nums">{group.errors} ({group.error_percent}%)</Td>
                <Td className="text-right tabular-nums">{group.measured}</Td>
                <Td className="text-right tabular-nums">{p(group.p50)}</Td><Td className="text-right tabular-nums">{p(group.p95)}</Td>
              </Tr>
            ))}
          </Table>
          <p className="mb-0 text-sm text-text-muted">This summary is a snapshot from when the page opened. Reload to update it.</p>
        </Card>
      )}
      {record.tools.length > 0 && (
        <Card title="Tool calls" className="min-w-0">
          <Table id="tools" label="Tool calls" head={['When', 'What', 'Tool']} empty="No tool calls.">
            {record.tools.map((tool, index) => (
              <Tr key={index}><Td>{formatInstant(tool.at, preferences)}</Td><Td>{tool.what}</Td><Td>{tool.tool}</Td></Tr>
            ))}
          </Table>
        </Card>
      )}
    </>
  );
}

/** The number in `/requests/NUMBER`. */
const numberOf = (path: string) => /^\/requests\/(\d+)\/?$/.exec(path)?.[1] ?? '';

/** One request (`/requests/NUMBER`): its record, outcome and timing, what it sent and was answered, and what happened around it. */
export function Request() {
  const address = useAddress();
  const asked = new URLSearchParams(address);
  const number = numberOf(location.pathname);
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  // The page opens with the recent distribution, then follows a request under way every second without it.
  const first = useQuery({ ...requestQueryOptions(number, true), refetchOnWindowFocus: false });
  const active = Boolean(first.data?.state);
  const every = usePolling(1000);
  const live = useQuery({ ...requestQueryOptions(number, false), enabled: active, refetchInterval: (query) => query.state.data && !query.state.data.state ? false : every });
  const record = live.data && live.dataUpdatedAt > first.dataUpdatedAt ? { ...live.data, distribution: first.data?.distribution ?? null } : first.data;
  const [note, setNote] = useState('');
  const said = asked.get('said');
  const failed = asked.get('failed') === '1';
  const view: View = (VIEWS.find((one) => one.value === asked.get('view'))?.value) ?? ANCHORS[location.hash] ?? 'diagnostics';
  const choose = (next: View) => keepInAddress({ view: next === 'diagnostics' ? null : next });
  const copy = async (what: 'link' | 'metadata') => {
    try {
      await copyText(what === 'link' ? location.href : JSON.stringify(record?.view.metadata ?? {}, null, 2));
      setNote(what === 'link' ? 'Request link copied.' : 'Request metadata copied.');
    } catch { setNote('Clipboard unavailable. Use Export metadata to save the evidence.'); }
  };
  const error = first.error ?? live.error;
  return (
    <div id="request" data-request-id={number} className="flex flex-col gap-4">
      <a href={ledgerReturn()} data-request-back className="self-start">← Back to model requests</a>
      {said && <div data-said><Alert tone={failed ? 'danger' : 'success'} title={said} action={<Button variant="ghost" onClick={() => keepInAddress({ said: null, failed: null })}>Dismiss</Button>} /></div>}
      {error && !record && <Alert tone="danger" title={error instanceof ApiError ? error.message : 'This request is not answering.'} />}
      {!record && !error && <Skeleton className="h-64" />}
      {record && (
        <>
          <PageHeader title={`Request #${record.id}`} actions={
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => void copy('link')}>Copy link</Button>
              <ButtonLink href={`/api/v1/requests/${record.id}?export=metadata`} download>Export metadata</ButtonLink>
            </div>
          } />
          <div data-request-meta className="flex flex-wrap items-center gap-3">
            <StatusBadge outcome={record.ended?.what as string | undefined} state={record.view.active ? record.state : 'No ending recorded'} error={record.view.error} />
            <span data-request-security><SecurityBadge level={record.asked.level as string | null} /></span>
            <strong>{fact(record.asked.model)}</strong>
            <span className="text-text-muted">{nodeName(record.asked.machine)}</span>
            {Boolean(record.asked.path) && <code className="break-all sm:ml-auto">{fact(record.asked.path)}</code>}
          </div>
          <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-[16rem_minmax(0,1fr)]">
            <aside className="order-3 min-w-0 lg:order-none lg:row-span-4"><Passport record={record} preferences={preferences} onView={choose} /></aside>
            <section aria-label="Request outcome" data-error={String(record.view.error)}
              className={`rounded-md border border-l-4 border-border bg-surface p-4 break-words ${record.view.error ? 'border-l-danger' : 'border-l-highlight'}`}>
              <span className="text-xs font-semibold tracking-wide text-text-muted">{record.view.active ? 'IN PROGRESS' : 'RECORDED OUTCOME'}</span>
              <h3 className="mt-2 mb-1 text-lg font-semibold">{record.view.title}</h3>
              <p className="m-0 text-text-muted">{record.view.note}</p>
            </section>
            <section aria-label="Request measurements" className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <div><StatTile label={record.view.active ? 'Elapsed on compute' : 'Request total'} value={seconds(record.view.total)} /><Sub>{record.view.total_basis}</Sub></div>
              <div><StatTile label="Queue wait" value={seconds(record.view.queue)} /><Sub>measured separately from loading</Sub></div>
              <div><StatTile label="First output" value={seconds(record.view.first_output)} /><Sub>from compute admission</Sub></div>
              <div><StatTile label="Output rate" value={record.view.rate !== null ? `${record.view.rate.toFixed(1)} tok/s` : '—'} /><Sub>reported by the model server</Sub></div>
            </section>
            <section aria-label="Request evidence" className="order-4 flex min-w-0 flex-col gap-4 lg:order-none">
              <ChoicePills label="Request evidence views" value={view} onChange={choose}
                items={VIEWS.map((one) => ({ ...one, controls: `request-${one.value}-panel` }))} />
              <div id="request-diagnostics-panel" data-request-panel="diagnostics" hidden={view !== 'diagnostics'} className="flex flex-col gap-4"><Diagnostics record={record} /></div>
              <div id="request-content-panel" data-request-panel="content" hidden={view !== 'content'} className="flex flex-col gap-4"><Sent record={record} /><Response record={record} /></div>
              <div id="request-activity-panel" data-request-panel="activity" hidden={view !== 'activity'} className="flex flex-col gap-4"><Activity record={record} preferences={preferences} /></div>
              <div id="request-raw-panel" data-request-panel="raw" hidden={view !== 'raw'}>
                <Card title="Raw metadata" className="min-w-0">
                  <p className="mt-0 text-sm text-text-muted">Authorized metadata only; retained prompts, replies and tool arguments are excluded.</p>
                  <Button onClick={() => void copy('metadata')}>Copy JSON</Button>
                  <pre id="request-raw-metadata" className="mt-3 mb-0 max-h-[28rem] overflow-auto rounded-md border border-border bg-surface-sunken p-3 text-sm whitespace-pre-wrap break-words">{JSON.stringify(record.view.metadata, null, 2)}</pre>
                </Card>
              </div>
              {record.state && record.may_stop && record.view.active && (
                <Card title="Stop this request" className="min-w-0">
                  <p className="mt-0 text-text-muted">Ends this request. Other requests carry on.</p>
                  <TwoClickSubmit action={`/requests/${record.id}/stop`} fields={{}} label="Stop this request" confirm="Stop this request?" />
                </Card>
              )}
            </section>
          </div>
          <History record={record} preferences={preferences} />
          <p className="m-0 text-sm text-text-muted" data-request-feedback role="status" aria-live="polite">{note}</p>
        </>
      )}
    </div>
  );
}
