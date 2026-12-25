import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Button, Card } from '@jpkell/ui';
import { useMutation, useQuery } from '@tanstack/react-query';
import { shellQuery } from '../api';
import { useEffect, useState, type FormEvent, type RefObject } from 'react';
import { Labelled } from './Labelled';
import { NativeSelect } from './NativeSelect';

interface Answer { content: string; reasoning: string; number: string | null; model: string }

/**
 * The Jinja `ask.html` card: sends a log and a question to one of the local chat models the person may ask
 * (`POST /api/v1/ask`) and shows the whole answer. Lines selected inside `lines` are sent instead of the
 * whole log; "Use whole log" goes back to sending all of it. `picked` (System logs' "Ask a local model") sends one
 * entry instead, from the moment it changes. The model last chosen is remembered for the account in this browser
 * (`weightroom-diagnostic-model-v1:<identity>`, as the Jinja form kept it). Used by a log entry and System logs.
 */
export function AskModel({ log, models, lines, picked }: {
  log: string; models: string[]; lines: RefObject<HTMLElement | null>; picked?: { text: string; at: number } | null;
}) {
  const [words, setWords] = useState('');
  const identity = useQuery(shellQuery(location.pathname)).data?.person.identity ?? '';
  const key = `weightroom-diagnostic-model-v1:${identity}`;
  const [chosen, setChosen] = useState('');
  useEffect(() => {
    if (!identity) return;
    try { setChosen(localStorage.getItem(key) ?? ''); } catch { /* private storage may be unavailable */ }
  }, [identity, key]);
  const model = models.includes(chosen) ? chosen : models[0] ?? '';
  const setModel = (name: string) => {
    setChosen(name);
    if (identity) try { localStorage.setItem(key, name); } catch { /* keep the form usable */ }
  };
  const [selection, setSelection] = useState('');
  useEffect(() => { if (picked?.text) setSelection(picked.text); }, [picked]);
  useEffect(() => {
    const changed = () => {
      const chosen = document.getSelection();
      const text = chosen?.toString() ?? '';
      if (text && chosen?.anchorNode && lines.current?.contains(chosen.anchorNode)) setSelection(text);
    };
    document.addEventListener('selectionchange', changed);
    return () => document.removeEventListener('selectionchange', changed);
  }, [lines]);
  const asking = useMutation({
    mutationFn: () => apiFetch<Answer>('/api/v1/ask', { method: 'POST', json: { log, selection, words, model } }),
  });
  const submit = (event: FormEvent) => { event.preventDefault(); asking.mutate(); };
  const answer = asking.data;
  return (
    <Card title="Ask a model about this" className="min-w-0">
      {!models.length ? <p className="m-0 text-text-muted">There is no model on compute that you may ask.</p> : (
        <form onSubmit={submit} className="flex flex-col gap-3" aria-label="Ask a model about this log">
          <Labelled id="words" label="What to ask">
            <textarea id="words" name="words" rows={3} value={words} onChange={(event) => setWords(event.target.value)}
              placeholder="What went wrong here, and what should I try?"
              className="w-full rounded-sm border border-border-strong bg-surface-raised p-2 text-text" />
          </Labelled>
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-48 flex-1">
              <NativeSelect id="ask-model" name="model" aria-label="Model" value={model} onChange={(event) => setModel(event.target.value)}
                choices={models.map((name) => ({ value: name, label: name }))} />
            </div>
            <Button type="submit" variant="primary" disabled={asking.isPending}>Ask</Button>
          </div>
          <p className="m-0 text-sm text-text-muted">Select a section of the log to send it to the AI. Otherwise the whole log is sent.</p>
          {selection && (
            <p className="m-0 flex flex-wrap items-center gap-2 text-sm text-text-muted" data-log-selection-note>
              {selection.length.toLocaleString('en-US')} selected characters will be sent.
              <Button variant="ghost" onClick={() => setSelection('')}>Use whole log</Button>
            </p>
          )}
          {asking.isPending && <p className="m-0 text-text-muted" role="status">Asking. The answer shows here when it is whole, which can take a minute or more.</p>}
        </form>
      )}
      {asking.isError && <div className="mt-3"><Alert tone="danger" title={asking.error instanceof ApiError ? asking.error.message : 'The model did not answer.'} /></div>}
      {answer && (
        <div className="mt-3 flex flex-col gap-2" data-answer>
          <h4 className="m-0 text-sm font-semibold text-text-muted">{answer.model} answered
            {answer.number && <small className="ml-1 font-normal">as <a href={`/requests/${answer.number}`}>request {answer.number}</a></small>}</h4>
          <pre className="m-0 max-h-[28rem] overflow-auto rounded-md border border-border bg-surface-sunken p-3 text-sm whitespace-pre-wrap break-words">{answer.content || 'It gave no answer.'}</pre>
          {answer.reasoning && (
            <details><summary className="cursor-pointer text-text-muted">Its thinking</summary>
              <pre className="mt-2 mb-0 max-h-[28rem] overflow-auto rounded-md border border-border bg-surface-sunken p-3 text-sm whitespace-pre-wrap break-words">{answer.reasoning}</pre>
            </details>
          )}
        </div>
      )}
    </Card>
  );
}
