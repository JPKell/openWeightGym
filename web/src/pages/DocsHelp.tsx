import { apiFetch, ApiError, getSession } from '@jpkell/auth-client';
import { Alert, Button, PageHeader, Skeleton, TextArea } from '@jpkell/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { shellQuery } from '../api';
import { Table, Td, Tr } from '../components/Table';
import { formatInstant } from '../time';
import { bounded, events, messageParts, type Answer, type Message } from './docs/api';
import { Modes, Result } from './docs/Library';
import './docs/article.css';

const message = (error: unknown) => error instanceof ApiError || error instanceof Error ? error.message : '';

/** One remembered message, its local documentation links shown as links. */
function Remembered({ row }: { row: Message }) {
  return (
    <p className="mb-3 [overflow-wrap:anywhere]">
      <strong>{row.role === 'user' ? 'You' : 'Documentation'}: </strong>
      {messageParts(row.content).map((part, index) => part.href ? <a key={index} href={part.href}>{part.text}</a> : <span key={index}>{part.text}</span>)}
    </p>
  );
}

/**
 * Ask (Docs → Ask): a question answered by the `docs-help` role from the documentation, with links to its sources.
 * The conversation and an unsent question stay in this browser tab (session storage); the answer streams in as it is
 * written. Clear conversation forgets them. Needs `use-tools`.
 */
export function DocsAsk() {
  const shell = useQuery(shellQuery(location.pathname)).data;
  const owner = shell?.person.identity || shell?.person.name || '';
  const key = 'owg.docs.ask.' + owner;
  const status = useQuery({ queryKey: ['docs-ask'], queryFn: () => apiFetch<{ configured: boolean | null; error: string; gaps: boolean }>('/api/v1/docs/ask') });
  const [rows, setRows] = useState<Message[]>([]);
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [progress, setProgress] = useState('');
  const [busy, setBusy] = useState(false);
  const loaded = useRef(false);
  const controller = useRef<AbortController | null>(null);

  // The tab's conversation and draft, once who is signed in is known.
  useEffect(() => {
    if (!owner || loaded.current) return;
    loaded.current = true;
    try {
      const saved = JSON.parse(sessionStorage.getItem(key) || '{}') as { rows?: unknown; draft?: unknown };
      setRows(bounded(saved.rows));
      if (typeof saved.draft === 'string') setQuestion(saved.draft.slice(0, 2000));
    } catch { /* Start an empty tab. */ }
  }, [owner, key]);
  useEffect(() => {
    if (!loaded.current) return;
    try { sessionStorage.setItem(key, JSON.stringify({ rows, draft: question.slice(0, 2000) })); } catch { /* Private modes may disable storage. */ }
  }, [rows, question, key]);
  useEffect(() => () => controller.current?.abort(), []);

  const ask = async () => {
    const text = question.trim();
    if (!text || busy) return;
    controller.current?.abort();
    const turn = new AbortController();
    controller.current = turn;
    setBusy(true);
    setProgress('Searching documentation…');
    try {
      const session = await getSession() as { csrf_token?: string } | null;
      const response = await fetch('/api/v1/docs/ask', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', signal: turn.signal,
        headers: { 'content-type': 'application/json', accept: 'text/event-stream', ...(session?.csrf_token ? { 'x-csrf-token': session.csrf_token } : {}) },
        body: JSON.stringify({ question: text, history: rows }),
      });
      if (!response.ok) throw new Error(((await response.json().catch(() => ({}))) as { error?: { message?: string } }).error?.message || 'Help is unavailable. Use Search.');
      let finished = false;
      for await (const item of events(response)) {
        if (turn.signal.aborted) return;
        if (item.event === 'progress') setProgress((item.data as { text: string }).text);
        else if (item.event === 'answer') {
          const done = item.data as Answer;
          finished = true;
          setAnswer(done);
          if (!done.error && done.text) { setRows(bounded(done.history)); setQuestion(''); }
        }
      }
      if (!finished) throw new Error('The answer stream was interrupted. Use Search or retry.');
      setProgress('');
    } catch (error) {
      if ((error as Error).name !== 'AbortError' && controller.current === turn) setProgress(message(error) || 'Help is unavailable. Use Search.');
    } finally {
      if (controller.current === turn) setBusy(false);
    }
  };
  const forget = () => {
    controller.current?.abort();
    setRows([]); setQuestion(''); setAnswer(null); setProgress(''); setBusy(false);
    try { sessionStorage.removeItem(key); } catch { /* No tab storage to clear. */ }
    document.getElementById('docs-question')?.focus();
  };
  // The last exchange is the answer shown below, so the remembered list stops before it.
  const earlier = answer && !answer.error ? rows.slice(0, -2) : rows;
  const can = { ask: true, gaps: !!status.data?.gaps };
  return (
    <div id="docs-help-workspace" className="max-w-[1440px]">
      <Modes selected="ask" can={can} />
      <PageHeader title="Ask Documentation" />
      <p className="mb-4 text-text-muted">Ask about openWeightGym. Answers use the documentation and include source links.</p>
      {status.data?.error && <div className="mb-4"><Alert tone="warning" title={status.data.error} /></div>}
      {status.error && <div className="mb-4"><Alert tone="warning" title="Help readiness is unavailable. You can still use Search.">{message(status.error)}</Alert></div>}
      {status.data?.configured === false && (
        <div className="mb-4"><Alert tone="info" title="The docs-help role is not configured">
          {can.gaps ? <>Open <a href="/roles">Models → Roles</a>, add the role <code>docs-help</code> and choose a permitted chat model that supports tools. Save the role, then return here.</>
            : <>Ask an administrator to configure the <code>docs-help</code> role in Roles.</>}
        </Alert></div>
      )}
      <div id="docs-help-history" aria-label="Conversation in this tab">{earlier.map((row, index) => <Remembered key={index} row={row} />)}</div>
      <form id="docs-ask-form" aria-busy={busy || undefined} onSubmit={(event) => { event.preventDefault(); void ask(); }} className="mb-4">
        <label className="mb-1 block font-semibold" htmlFor="docs-question">Question</label>
        <TextArea id="docs-question" name="question" rows={3} maxLength={2000} required value={question} onChange={(event) => setQuestion(event.target.value)}
          aria-describedby="docs-ask-privacy" />
        <p id="docs-ask-privacy" className="mt-2 text-sm text-text-muted">The conversation stays in this browser tab. Normal request usage and logging apply. Unanswered question text is kept anonymously for documentation improvements; leave out private details.</p>
        <div className="my-3 flex flex-wrap gap-2">
          <Button type="submit" disabled={busy}>Ask</Button>
          <Button type="button" variant="secondary" data-docs-new onClick={forget}>Clear conversation</Button>
          <a className="inline-flex h-control items-center rounded-md border border-border-strong px-4 text-sm font-semibold no-underline" href="/docs">Search documentation</a>
        </div>
        <p id="docs-ask-progress" className="text-sm text-text-muted [overflow-wrap:anywhere]" role="status" aria-live="polite">{progress}</p>
      </form>
      <section id="docs-answer" aria-label="Documentation answer" data-help-error={answer?.error ? 'true' : 'false'}>
        {answer?.error && <div className="mb-3"><Alert tone="warning" title={answer.error}><a href="/docs">Search documentation</a></Alert></div>}
        {answer?.html && <div className="docs-article"><div className="docs-prose" dangerouslySetInnerHTML={{ __html: answer.html }} /></div>}
        {!!answer?.sources.length && (
          <>
            <h2 className="mt-6 text-lg font-semibold">Sources</h2>
            <div>{answer.sources.map((source) => <Result key={source.url} result={source} />)}</div>
          </>
        )}
      </section>
    </div>
  );
}

/** One unanswered question (weightroom/docs_gaps.py). */
interface Gap { id: string; question: string; count: number; last_asked: number }

/**
 * Gaps (Docs → Gaps): questions Ask could not answer, kept as text only (no account, no answer), with how often and
 * when last asked, newest first; Dismiss removes one. Needs `manage-settings`.
 */
export function DocsGaps() {
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const client = useQueryClient();
  const list = useQuery({ queryKey: ['docs-gaps'], queryFn: () => apiFetch<{ gaps: Gap[]; error: string }>('/api/v1/docs/gaps') });
  const dismiss = useMutation({
    mutationFn: (id: string) => apiFetch<{ gaps: Gap[]; error: string }>('/api/v1/docs/gaps', { method: 'POST', json: { dismiss: id } }),
    onSuccess: (data) => client.setQueryData(['docs-gaps'], data),
  });
  const error = list.data?.error || message(list.error) || message(dismiss.error);
  return (
    <div id="docs-help-workspace" className="max-w-[1440px]">
      <Modes selected="gaps" can={{ ask: true, gaps: true }} />
      <PageHeader title="Documentation gaps" />
      <section id="docs-gaps" aria-label="Documentation gaps">
        {error && <div className="mb-3"><Alert tone="warning" title={error} /></div>}
        <p className="mb-4 text-text-muted">Only unanswered question text, its count and last-asked time are kept. No account or answer is stored in this list.</p>
        {list.isPending ? <Skeleton lines={4} /> : (
          <Table id="docs-gap-table" label="Unanswered documentation questions" head={['Question', 'Count', 'Last asked', <span key="actions" className="sr-only">Actions</span>]}
            empty={<span data-docs-gaps-empty>No unanswered documentation questions.</span>}>
            {list.data?.gaps.map((gap) => (
              <Tr key={gap.id}>
                <Td className="[overflow-wrap:anywhere]">{gap.question}</Td>
                <Td>{gap.count}</Td>
                <Td>{formatInstant(new Date(gap.last_asked * 1000).toISOString(), preferences)}</Td>
                <Td><Button variant="secondary" disabled={dismiss.isPending} onClick={() => dismiss.mutate(gap.id)}>Dismiss</Button></Td>
              </Tr>
            ))}
          </Table>
        )}
      </section>
    </div>
  );
}
