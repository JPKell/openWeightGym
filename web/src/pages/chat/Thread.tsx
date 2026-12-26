import { Alert, Button } from '@jpkell/ui';
import { useState, type ReactNode } from 'react';
import { copied, copyText } from '../../clipboard';
import { Answer } from './Answer';
import { PromptInput } from './Composer';
import type { Attachment, Conversation, LiveAnswer, LiveStep, Memory, Message } from './api';

export type Act = (action: 'again' | 'edit' | 'continue', content?: string) => Promise<boolean>;

const unfinished = (message: Message) => !message.error && Boolean(message.content) && message.finish !== 'stop';

/** Move to a prompt (or the top) smoothly, unless the account or device asks for less motion, and give it focus. */
function jump(id: string) {
  const target = document.getElementById(id);
  if (!target) return;
  const still = document.documentElement.dataset.motion === 'reduce' || matchMedia('(prefers-reduced-motion: reduce)').matches;
  target.tabIndex = -1;
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: 'start', behavior: still ? 'instant' : 'smooth' });
}

/** Previous prompt, Next prompt and Back to top: links to each prompt's own anchor. */
function PromptNav({ index, count }: { index: number; count: number }) {
  const link = (id: string, label: string) => (
    <a href={`#${id}`} className="inline-flex h-7 items-center rounded-sm border border-border-strong px-2 text-xs text-text-muted no-underline hover:text-text"
      onClick={(event) => { event.preventDefault(); jump(id); }}>{label}</a>
  );
  const off = (label: string) => <span aria-disabled="true" className="inline-flex h-7 items-center rounded-sm border border-border px-2 text-xs text-text-faint">{label}</span>;
  return (
    <nav className="inline-flex flex-wrap gap-1" aria-label="Conversation navigation">
      {index > 0 ? link(`prompt-${index - 1}`, 'Previous prompt') : off('Previous prompt')}
      {index + 1 < count ? link(`prompt-${index + 1}`, 'Next prompt') : off('Next prompt')}
      {link('chat-main', 'Back to top')}
    </nav>
  );
}

function Files({ files }: { files?: Attachment[] }) {
  return files?.map((file, i) => (
    <details key={i} className="mt-2 max-w-full">
      <summary className="cursor-pointer text-sm">{file.name} · {file.size} bytes</summary>
      {file.mime === 'text/plain' ? <pre className="max-h-80 overflow-auto whitespace-pre-wrap text-sm">{file.text}</pre>
        : <img src={`data:${file.mime};base64,${file.data}`} alt={file.name} loading="lazy" className="max-h-96 max-w-full object-contain" />}
    </details>
  ));
}

/** A question: what was said, its files, and, for the last one, Edit, which replaces it and its answer. */
function Question({ message, index, editable, act, compare, picker }: {
  message: Message; index: number; editable: boolean; act: Act; compare: boolean; picker?: ReactNode;
}) {
  const [text, setText] = useState(message.content);
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col items-end" id={`prompt-${index}`} data-prompt tabIndex={-1}>
      <div className="max-w-17/20 whitespace-pre-wrap rounded-lg bg-highlight-soft px-4 py-2 text-text" data-said-user>{message.content}</div>
      <div className="max-w-17/20"><Files files={message.attachments} /></div>
      {editable ? (
        <details className="w-full max-w-17/20" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
          <summary className="cursor-pointer text-right text-sm text-text-muted">Edit</summary>
          <form className="mt-1 rounded-lg border border-border-strong bg-surface-raised p-2"
            onSubmit={(event) => { event.preventDefault(); void act('edit', text).then((sent) => { if (sent) setOpen(false); }); }}>
            <PromptInput value={text} onChange={setText} autoFocus={false} />
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {picker}<span className="grow" />
              <Button type="submit" variant="primary">{compare ? 'Ask both instead' : 'Ask this instead'}</Button>
            </div>
          </form>
        </details>
      ) : null}
    </div>
  );
}

/** What is known about a kept answer: its model, tokens, speed, wait and request, and Copy. */
function Facts({ message, full, children }: { message: Message; full: boolean; children?: ReactNode }) {
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-muted" data-turn-facts>
      {full ? (
        <span title={message.because ? `Picked for ${message.asked_as}: ${message.because}` : undefined}>
          {message.model}{message.asked_as ? <small> picked for {message.asked_as}</small> : null}
        </span>
      ) : null}
      {message.prompt_tokens ? <span>{message.prompt_tokens.toLocaleString()} tokens in</span> : null}
      {message.answer_tokens ? <span>{message.answer_tokens.toLocaleString()} out</span> : null}
      {full && message.tokens_per_second ? <span>{message.tokens_per_second} a second</span> : null}
      {full && message.waited ? <span>waited {message.waited} s</span> : null}
      {message.request ? <a href={`/requests/${message.request}`}>request {message.request}</a> : null}
      {message.content ? (
        <button type="button" className="text-highlight underline"
          onClick={(event) => {
            const button = event.currentTarget;
            const text = button.closest('[data-turn]')?.querySelector<HTMLElement>('[data-answer]')?.innerText ?? message.content;
            void copyText(text).then(() => copied(button));
          }}>Copy</button>
      ) : null}
      {children}
    </div>
  );
}

/** A kept answer's notes and failure, around the answer itself. */
function Kept({ message, compare }: { message: Message; compare: boolean }) {
  return (
    <>
      {message.left_out ? <p className="text-sm text-text-muted">{message.left_out} earlier messages were left out of what the model was sent, so that it fitted. The first two exchanges and the latest are always sent.</p> : null}
      <Answer answer={message} />
      {message.summarized ? <p className="text-sm text-warning">Used a summary of {message.summarized} older messages.</p> : null}
      {message.error ? (
        <Alert tone="danger" title={message.error + (!compare && message.error.includes('context size') ? ' Try a shorter message or a model with a larger context.' : '')} />
      ) : null}
      {unfinished(message) ? <p className="text-sm text-text-muted">This answer ended before it was finished.</p> : null}
    </>
  );
}

function Summaries({ talk }: { talk: Conversation }) {
  const memory = talk.memory;
  if (!memory) return null;
  if (!talk.compare?.length) {
    const one = memory as Memory;
    if (!one.covered) return null;
    return (
      <details className="mb-3 text-sm">
        <summary className="cursor-pointer text-warning">Older context summarized · {one.covered} messages</summary>
        <p className="text-text-muted">Original messages remain below. The model receives this summary and recent messages.</p>
        <pre className="whitespace-pre-wrap">{one.text}</pre>
      </details>
    );
  }
  return Object.entries(memory as Record<string, Memory | null>).map(([branch, one]) => one ? (
    <details key={branch} className="mb-3 text-sm">
      <summary className="cursor-pointer text-warning">{talk.compare?.[Number(branch)]} · {one.covered} older messages summarized</summary>
      <pre className="whitespace-pre-wrap">{one.text}</pre>
    </details>
  ) : null);
}

/** Answers side by side, each in its model's column whichever finished first. */
function Columns({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-1 gap-4 md:grid-cols-2" data-chat-comparison>{children}</div>;
}

function Column({ model, children, finished }: { model: string; children: ReactNode; finished?: boolean }) {
  return (
    <div className="min-w-0 rounded-md border border-border bg-surface p-3" data-turn>
      <h2 className="mb-2 text-base font-semibold text-text">{model}{finished ? <span className="ml-2 text-sm font-normal text-text-muted">Finished</span> : null}</h2>
      {children}
    </div>
  );
}

/** The answer on its way, or one per model in a comparison. */
export function Live({ step, pending }: { step: LiveStep | null; pending: string }) {
  if (step && 'answers' in step) {
    return (
      <Columns>
        {step.answers.map((one: LiveAnswer, i) => (
          <Column key={i} model={one.model ?? ''} finished={one.done}>
            <Answer answer={one} live={one.done ? undefined : one.state} />
            {one.error ? <Alert tone="danger" title={one.error} /> : null}
          </Column>
        ))}
      </Columns>
    );
  }
  return <div data-live><Answer answer={step ?? {}} live={step?.state ?? pending} /></div>;
}

/**
 * The conversation: each question, and under it its answer, or a comparison's two answers. The last
 * answer has Ask again (and Continue, when it was cut off) beside its Options; the last question can be edited.
 */
export function Thread({ talk, live, act, picker, retryOptions }: {
  talk: Conversation;
  live: LiveStep | null;
  act: Act;
  picker: (id: string) => ReactNode;
  retryOptions: ReactNode;
}) {
  const pending = talk.pending?.state ?? '';
  const comparing = Boolean(talk.compare?.length);
  if (comparing) {
    const models = talk.compare ?? [];
    const count = talk.exchanges.length;
    return (
      <div id="messages" className="flex flex-col gap-4">
        <Summaries talk={talk} />
        {talk.exchanges.map((exchange, i) => {
          const last = i === count - 1;
          return (
            <div key={i} className="flex flex-col gap-3">
              <Question message={exchange.question} index={i} editable={last && !pending} act={act} compare />
              {last && pending ? null : (
                <>
                  <Columns>
                    {exchange.answers.map((message, j) => (
                      <Column key={j} model={models[j] ?? ''}>
                        {message ? <><Kept message={message} compare /><Facts message={message} full={false} /></> : null}
                      </Column>
                    ))}
                  </Columns>
                  <div className="flex flex-wrap items-center gap-2">
                    {last ? (
                      <div className="flex flex-wrap items-start gap-2">
                        <Button type="button" className="h-7 px-2 text-xs" onClick={() => void act('again')}>Ask both again</Button>
                        {retryOptions}
                      </div>
                    ) : null}
                    <PromptNav index={i} count={count} />
                  </div>
                </>
              )}
            </div>
          );
        })}
        {pending ? <Live step={live} pending={pending} /> : null}
      </div>
    );
  }
  const messages = talk.messages;
  const count = messages.filter((message) => message.role === 'user').length;
  let prompt = -1;
  return (
    <div id="messages" className="flex flex-col gap-4">
      <Summaries talk={talk} />
      {messages.map((message, i) => {
        const end = messages.length - 1;
        if (message.role === 'user') {
          prompt += 1;
          const editable = !pending && (i === end || (i === end - 1 && messages[end]?.role === 'assistant'));
          return <Question key={i} message={message} index={prompt} editable={editable} act={act} compare={false} picker={picker('edit-model')} />;
        }
        const last = i === end && !pending;
        return (
          <div key={i} className="min-w-0" data-turn>
            <Kept message={message} compare={false} />
            <Facts message={message} full>
              {last ? (
                <div className="flex w-full flex-wrap items-start gap-2" data-retry-options>
                  {picker('again-model')}
                  <Button type="button" className="h-7 px-2 text-xs" onClick={() => void act('again')}>Ask again</Button>
                  {unfinished(message) ? <Button type="button" className="h-7 px-2 text-xs" onClick={() => void act('continue')}>Continue</Button> : null}
                  {retryOptions}
                </div>
              ) : null}
              <PromptNav index={prompt} count={count} />
            </Facts>
          </div>
        );
      })}
      {pending ? <Live step={live} pending={pending} /> : null}
    </div>
  );
}
