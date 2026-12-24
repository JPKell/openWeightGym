import { Markdown } from '@jpkell/ui';
import { useEffect, useRef } from 'react';
import type { AnswerText } from './api';

const STATES: Record<string, string> = {
  starting: 'Starting', 'in line': 'Waiting in line', 'sent, nothing back yet': 'The model is reading', 'being answered': 'Being answered', answering: 'Being answered',
};

/** Copy text; a page not served over HTTPS has no clipboard, so there the older way is used. */
export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  const box = Object.assign(document.createElement('textarea'), { value: text });
  document.body.append(box);
  box.select();
  document.execCommand('copy');
  box.remove();
}

/** Say "Copied" on a button for a moment. */
export function copied(button: HTMLButtonElement) {
  const was = button.textContent;
  button.textContent = 'Copied';
  setTimeout(() => { button.textContent = was; }, 1200);
}

/**
 * One answer of a model: its thinking, folded away once the answer itself has begun, a plugin agent's
 * activity, and the answer, formatted. `live` is the state of an answer still being written.
 * A kept answer's code blocks each get a Copy button.
 */
export function Answer({ answer, live }: { answer: AnswerText; live?: string }) {
  const body = useRef<HTMLDivElement>(null);
  const writing = live !== undefined;
  useEffect(() => {
    if (writing || !body.current) return;
    for (const block of body.current.querySelectorAll('pre')) {
      if (block.querySelector(':scope > [data-copy-code]')) continue;
      const button = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Copy' });
      button.dataset.copyCode = 'true';
      button.className = 'float-right ml-2 rounded-sm border border-border px-2 text-xs text-text-muted hover:text-text';
      button.onclick = () => { void copyText(block.querySelector('code')?.innerText ?? '').then(() => copied(button)); };
      block.prepend(button);
    }
  }, [answer.content, writing]);
  return (
    <>
      {answer.reasoning ? (
        <details className="group mb-2 rounded-md border border-border bg-surface-sunken" open={writing && !answer.content}>
          <summary className="cursor-pointer px-3 py-1.5 text-sm text-text-muted">
            {writing && !answer.content ? 'Thinking' : 'Thought first'} <small>{answer.reasoning.length.toLocaleString()} characters</small>
          </summary>
          {/* While it is written it grows whole; once kept it is no taller than the others and scrolls. */}
          <pre className={`whitespace-pre-wrap px-3 pb-2 text-sm text-text-muted ${writing ? '' : 'max-h-80 overflow-auto'}`}>{answer.reasoning}</pre>
        </details>
      ) : null}
      {answer.plugin_events?.length ? (
        <details className="mb-2 rounded-md border border-border bg-surface-sunken" open={writing}>
          <summary className="cursor-pointer px-3 py-1.5 text-sm text-text-muted">Agent activity <small>{answer.plugin_events.length} events</small></summary>
          <div className={`flex flex-col gap-1 px-3 pb-2 text-sm ${writing ? '' : 'max-h-80 overflow-auto'}`}>
            {answer.plugin_events.map((event, i) => (
              event.type === 'preview' ? <pre key={i} className="whitespace-pre-wrap">{event.text}</pre>
                : event.type === 'tool_use' ? (
                  <div key={i}><div className="font-semibold">Tool: {event.name}</div>{event.input ? <pre className="whitespace-pre-wrap">{JSON.stringify(event.input, null, 2)}</pre> : null}</div>
                ) : event.type === 'tool_result' ? (
                  <div key={i}><div className="font-semibold">Result: {event.name}{event.is_error ? ' · error' : ''}</div><pre className="whitespace-pre-wrap">{event.output}</pre></div>
                ) : <div key={i} className="text-text-muted">{event.subtype || event.name || event.type}</div>
            ))}
          </div>
        </details>
      ) : null}
      {answer.content
        ? <div ref={body} className="answer min-w-0 break-words" data-answer><Markdown>{answer.content}</Markdown></div>
        : writing && !answer.reasoning ? <p className="text-text-muted">{STATES[live] ?? live}…</p> : null}
    </>
  );
}
