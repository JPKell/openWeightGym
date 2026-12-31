import { ApiError } from '@jpkell/auth-client';
import { Alert, Badge, Button, cn, Drawer, EmptyState, Skeleton } from '@jpkell/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { shellQuery } from '../api';
import { ButtonLink } from '../components/links';
import { TwoClickButton } from '../components/TwoClickButton';
import { CONVERSATION } from '../routes';
import { SHELL_PATH } from '../shell/path';
import {
  changeConversation, chatIndexQuery, compared, conversationQuery, follow, lastModel, modelKey, opening, optionsOf,
  removeConversation, sayMore, startConversation, stopAnswer, tuning,
  type ChatIndex, type Conversation, type LiveStep, type Options,
} from './chat/api';
import { Attachments, ComposerBox, ModelPicker, OptionsPanel, PromptInput, type Upload } from './chat/Composer';
import { Rail, RenameForm } from './chat/Rail';
import { Thread, type Act } from './chat/Thread';

const LEAD = 'Talk with your permitted models and keep your conversations.';
const refOf = (path: string) => CONVERSATION.exec(path.replace(/\/+$/, ''))?.[1] ?? '';
const problem = (why: unknown, fallback: string) => (why instanceof Error && why.message ? why.message : fallback);

/** What has been typed for one conversation (or the new one) and not sent: it stays while other conversations are opened. */
interface Draft { prompt: string; files: Upload[]; model: string; options: Options; compareModel: string; temporary: boolean }

/** Whether the reader is close enough to the end of the page to be kept there as an answer grows. */
const atEnd = () => {
  const page = document.scrollingElement;
  return !page || page.scrollHeight - page.clientHeight - page.scrollTop <= 150;
};
const scrollToEnd = () => { const page = document.scrollingElement; if (page) page.scrollTop = page.scrollHeight; };

/**
 * The composer moves out of the way while someone scrolls back up to read, and comes back when they scroll
 * down again or reach the end. Its space stays in the page, so hiding it cannot make the page jump.
 */
function useComposerHidden(): boolean {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    let last = scrollY, direction = 0, travelled = 0;
    const atBottom = () => { const page = document.scrollingElement; return !page || page.scrollHeight - page.clientHeight - page.scrollTop <= 2; };
    const moved = () => {
      const now = Math.max(0, scrollY), delta = now - last;
      last = now;
      if (!delta) return;
      const way = Math.sign(delta);
      if (way !== direction) travelled = 0;
      direction = way;
      travelled += Math.abs(delta);
      const line = parseFloat(getComputedStyle(document.body).lineHeight) || 24;
      if (travelled >= line * 7) { setHidden(way < 0); travelled = 0; }
      if (atBottom()) setHidden(false);
    };
    // A page that becomes shorter without scrolling sends no scroll event.
    const resized = new ResizeObserver(() => { if (atBottom()) setHidden(false); });
    resized.observe(document.body);
    addEventListener('scroll', moved, { passive: true });
    return () => { removeEventListener('scroll', moved); resized.disconnect(); };
  }, []);
  return hidden;
}

/**
 * Text chat: your conversations beside one of them, or beside the box that starts a new one. An answer on
 * its way is followed as it is written; each conversation keeps its unsent message, model and options while
 * others are opened. Options are saved to the conversation as they are changed.
 */
export function Chat() {
  const [ref, setRef] = useState(() => { const first = refOf(location.pathname); opening(first); return first; });
  const queryClient = useQueryClient();
  const shell = useQuery(shellQuery(SHELL_PATH)).data;
  const index = useQuery(chatIndexQuery);
  const found = useQuery(conversationQuery(ref));
  const talk = ref ? found.data : undefined;
  const identity = shell?.person.identity ?? '';
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [said, setSaid] = useState('');
  const [railError, setRailError] = useState('');
  const [drawer, setDrawer] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState<LiveStep | null>(null);
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const [optionStatus, setOptionStatus] = useState<Record<string, { text: string; failed: boolean }>>({});
  const askedModel = useRef(new URLSearchParams(location.search).get('model'));
  const scrolledFor = useRef<string | null>(null);
  const hidden = useComposerHidden();
  const heading = useRef<HTMLSpanElement>(null);
  const wasRenaming = useRef(false);
  // Back from renaming, the title has the focus again.
  useEffect(() => {
    if (wasRenaming.current && !renaming) heading.current?.focus({ preventScroll: true });
    wasRenaming.current = renaming;
  }, [renaming]);

  // Back and Forward move between conversations without loading the page again.
  useEffect(() => {
    const moved = () => { const next = refOf(location.pathname); opening(next); setRef(next); };
    addEventListener('popstate', moved);
    return () => removeEventListener('popstate', moved);
  }, []);
  const open = useCallback((next: string) => {
    const address = next ? `/chat/${next}` : '/chat';
    if (location.pathname !== address) history.pushState(null, '', address);
    opening(next);
    setRef(next);
    setSaid('');
    setRenaming(false);
    setDrawer(false);
    setLive(null);
    askedModel.current = null;  // a model named in the address chose for the conversation it opened, not for later ones
  }, []);

  const models = index.data?.models ?? [];
  const offered = (name?: string | null) => Boolean(name) && models.some((model) => model.id === name);
  const comparison = compared(talk);
  const draft: Draft = drafts[ref] ?? {
    prompt: '', files: [], compareModel: '', temporary: false, options: optionsOf(talk),
    model: [askedModel.current, remembered(identity, ref), lastModel(talk), ref ? '' : index.data?.preferred_model].find(offered) ?? models[0]?.id ?? '',
  };
  const model = comparison ? comparison[0] : draft.model;
  const plugin = models.find((one) => one.id === model)?.plugin ?? false;
  const update = (more: Partial<Draft>) => setDrafts((all) => ({ ...all, [ref]: { ...draft, ...all[ref], ...more } }));

  useEffect(() => {
    if (!shell) return undefined;
    const label = shell.links.flatMap((link) => [link, ...link.children]).find((link) => link.href === shell.active)?.label;
    // After the shell's own title, which its effect sets in the same commit as this one.
    const timer = window.setTimeout(() => {
      document.title = talk ? `${talk.title} · ${shell.site_name}` : label ? `${label} · ${shell.site_name}` : shell.site_name;
    }, 0);
    return () => window.clearTimeout(timer);
  }, [shell, talk?.title, talk]);

  // A conversation opens at its latest words.
  useEffect(() => {
    if (!talk || scrolledFor.current === ref) return;
    scrolledFor.current = ref;
    requestAnimationFrame(scrollToEnd);
  }, [talk, ref]);

  const refresh = useCallback(async (which: string) => {
    await Promise.all([queryClient.invalidateQueries({ queryKey: ['chat'], exact: true }), which ? queryClient.invalidateQueries({ queryKey: ['chat', which] }) : null]);
  }, [queryClient]);

  // Follow the answer on its way; when it is kept, read the conversation again. If it is still on its way then
  // (the stream broke), follow it again.
  const pending = Boolean(talk?.pending);
  const [round, setRound] = useState(0);
  // Scrolled once the new words are drawn: a frame asked for beforehand can come first, which leaves the reader
  // at the old end and stops the following.
  const keepEnd = useRef(false);
  useLayoutEffect(() => {
    if (!keepEnd.current) return;
    keepEnd.current = false;
    scrollToEnd();
  }, [live, round, talk]);
  useEffect(() => {
    if (!ref || !pending) return undefined;
    return follow(ref, (step) => {
      keepEnd.current = atEnd();
      setLive(step);
    }, () => {
      const stay = atEnd();
      void refresh(ref).then(() => {
        // The finished answer stays on the page until the conversation can be read; then it is read again shortly.
        if (queryClient.getQueryState(['chat', ref])?.status === 'error') { window.setTimeout(() => setRound((n) => n + 1), 1500); return; }
        keepEnd.current = stay;
        setLive(null);
        setRound((n) => n + 1);
      });
    }, (okay) => document.dispatchEvent(new CustomEvent('suite:connection', { detail: { source: 'chat-stream', okay, retrying: !okay } })));
  }, [ref, pending, refresh, round, queryClient]);

  // Options are saved to a kept conversation a moment after they change, one save after another.
  const saving = useRef<Promise<void>>(Promise.resolve());
  const timer = useRef<number | undefined>(undefined);
  const saveOptions = useCallback((target: string, options: Options, isPlugin: boolean): Promise<void> => {
    window.clearTimeout(timer.current);
    const body = tuning(options, isPlugin);
    const status = (text: string, failed = false) => setOptionStatus((all) => ({ ...all, [target]: { text, failed } }));
    const run = saving.current.catch(() => undefined).then(async () => {
      const kept = queryClient.getQueryData<Conversation>(['chat', target]);
      if (JSON.stringify(tuning(optionsOf(kept), isPlugin)) === JSON.stringify(body)) return;
      status('Saving…');
      try {
        const now = await changeConversation(target, body);
        queryClient.setQueryData(['chat', target], (was: Conversation | undefined) => (was ? { ...was, system: now.system, thinking: now.thinking, sampling: now.sampling, session_mode: now.session_mode } : was));
        status('Saved.');
      } catch (why) {
        status(problem(why, 'Could not save options.'), true);
        throw why;
      }
    });
    saving.current = run;
    return run;
  }, [queryClient]);
  const changeOptions = (options: Options) => {
    update({ options });
    if (!ref || !talk) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { void saveOptions(ref, options, plugin).catch(() => undefined); }, 400);
  };
  const chooseModel = (name: string) => {
    update({ model: name });
    try { localStorage.setItem(modelKey(identity, ref), name); } catch { /* the choice still holds on this page */ }
  };

  /** Ask again, Edit or Continue in the open conversation: the options are saved first, so they hold for this answer. */
  const act: Act = async (action, content) => {
    if (!ref || busy) return false;
    setSaid('');
    setBusy(true);
    try {
      await saveOptions(ref, draft.options, plugin);
      await sayMore(ref, { do: action, model, ...(content === undefined ? {} : { content }) });
      keepEnd.current = true;
      await refresh(ref);
      return true;
    } catch (why) {
      setSaid(problem(why, 'The message could not be sent.'));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const send = async () => {
    if (busy) return;
    if (reading) { setSaid('Wait for the files to finish loading.'); return; }
    setSaid('');
    setBusy(true);
    const here = ref;
    try {
      if (!here) {
        const started = await startConversation({
          content: draft.prompt, model, compare_model: draft.compareModel, temporary: draft.temporary,
          ...tuning(draft.options, plugin), attachments: draft.files,
        });
        setDrafts((all) => { const rest = { ...all }; delete rest['']; return rest; });
        await refresh('');
        open(started.id);
      } else {
        await saveOptions(here, draft.options, plugin);
        await sayMore(here, { do: 'say', model, content: draft.prompt, attachments: draft.files });
        setDrafts((all) => ({ ...all, [here]: { ...draft, ...all[here], prompt: '', files: [] } }));
        keepEnd.current = true;
        await refresh(here);
      }
    } catch (why) {
      setSaid(problem(why, 'The message could not be sent.'));
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    try { await stopAnswer(ref); } catch (why) {
      // Stopping what has just ended is no failure.
      if (!(why instanceof ApiError && why.status === 409)) setSaid(problem(why, 'The answer could not be stopped.'));
    }
    await refresh(ref);
  };

  const rename = async (target: string, title: string) => {
    const now = await changeConversation(target, { title });
    queryClient.setQueryData<ChatIndex>(['chat'], (was) => (was ? { ...was, conversations: was.conversations.map((row) => (row.id === target ? { ...row, title: now.title } : row)) } : was));
    queryClient.setQueryData<Conversation>(['chat', target], (was) => (was ? { ...was, title: now.title } : was));
  };
  const remove = async (target: string) => {
    setRailError('');
    try {
      await removeConversation(target);
      if (target === ref) open('');
      queryClient.removeQueries({ queryKey: ['chat', target] });
      queryClient.setQueryData<ChatIndex>(['chat'], (was) => (was ? { ...was, conversations: was.conversations.filter((row) => row.id !== target) } : was));
    } catch (why) {
      setRailError(problem(why, 'The conversation could not be changed.'));
    }
  };

  const rail = (
    <Rail rows={index.data?.conversations ?? []} active={ref} preferences={shell?.preferences ?? {}} open={open}
      rename={rename} remove={(target) => void remove(target)} error={railError} />
  );
  const picker = (id: string) => <ModelPicker id={id} models={models} value={model} onChange={chooseModel} />;
  const panel = (prefix: string, retry: boolean) => (
    <OptionsPanel prefix={prefix} options={draft.options} change={changeOptions} status={optionStatus[ref]} plugin={plugin}
      open={Boolean(opened[prefix]) || Boolean(said && !retry)} setOpen={(value) => setOpened((all) => ({ ...all, [prefix]: value }))}
      compare={ref ? undefined : { models, value: draft.compareModel, change: (compareModel) => update({ compareModel }) }}
      temporary={index.data?.temporary ? { shown: true, checked: ref ? Boolean(talk?.temporary) : draft.temporary, change: ref ? undefined : (temporary) => update({ temporary }) } : undefined}
      attachments={retry || !index.data ? undefined : (
        <Attachments prefix={prefix} files={draft.files} limits={index.data.limits} reading={reading} setReading={setReading}
          change={(files) => { update({ files }); if (files.length) setOpened((all) => ({ ...all, [prefix]: true })); }} />
      )} />
  );
  const noModels = index.isSuccess && models.length === 0;
  const composer = (prefix: string, placeholder: string, rows: number) => (
    <ComposerBox label={ref ? 'Say more' : 'New conversation'} onSubmit={() => void send()}>
      <PromptInput value={draft.prompt} onChange={(prompt) => update({ prompt })} rows={rows} placeholder={placeholder} />
      <div className="mt-2 flex flex-wrap items-center gap-2" data-composer-actions>
        {comparison ? <span className="min-w-0 grow shrink basis-12rem text-sm text-text-muted">Models: {comparison.join(' · ')}</span> : picker(`${prefix}-model`)}
        <Button type="submit" variant="primary" loading={busy} disabled={noModels} aria-describedby={noModels ? 'chat-no-models' : undefined}>Send</Button>
        {panel(prefix, false)}
      </div>
    </ComposerBox>
  );

  const missing = ref && found.error instanceof ApiError && found.error.status === 404;
  const wide = Boolean(comparison);
  return (
    <div className={cn('grid gap-4', wide ? 'xl:grid-cols-chat-1' : 'xl:grid-cols-chat-2')}>
      <aside className="sticky top-4 hidden h-workspace min-w-0 flex-col xl:flex" aria-label="Conversation controls">{rail}</aside>
      <section id="chat-main" tabIndex={-1} className="flex min-h-workspace min-w-0 scroll-mt-4 flex-col gap-4" data-chat-ref={ref}>
        <div className="xl:hidden">
          <Button type="button" onClick={() => setDrawer(true)} aria-haspopup="dialog">Conversations</Button>
          <Drawer open={drawer} onOpenChange={setDrawer} title="Conversations">{rail}</Drawer>
        </div>
        {noModels ? <div id="chat-no-models"><Alert tone="info" title="No models are available to your account.">Ask your administrator to grant model access.</Alert></div> : null}
        {index.error && !(index.error instanceof ApiError && index.error.status === 503) ? <Alert tone="danger" title={problem(index.error, 'Your conversations could not be read.')} /> : null}
        {!ref ? (
          <div className="my-auto flex flex-col gap-4">
            <header>
              <h1 className="text-xl font-semibold text-text">New conversation</h1>
              <p className="mt-1 text-sm text-text-muted">{LEAD}</p>
            </header>
            {said ? <Alert tone="danger" title={said} /> : null}
            {index.isPending ? <Skeleton lines={3} /> : composer('new', 'Ask something', 3)}
          </div>
        ) : missing ? (
          <EmptyState title="No such conversation" description={problem(found.error, 'You have no such conversation.')}
            action={<ButtonLink primary href="/chat" onClick={(event) => { event.preventDefault(); open(''); }}>New conversation</ButtonLink>} />
        ) : !talk ? (
          found.error ? <Alert tone="danger" title={problem(found.error, 'This conversation could not be read.')} /> : <Skeleton lines={6} />
        ) : (
          <>
            <header>
              {renaming ? <RenameForm title={talk.title} save={(title) => rename(ref, title)} close={() => setRenaming(false)} className="mb-2" /> : (
                <h1 className="text-xl font-semibold text-text [overflow-wrap:anywhere]">
                  <span ref={heading} tabIndex={0} aria-keyshortcuts="F2" title="Double-click or press F2 to rename" data-conversation-heading
                    onDoubleClick={() => setRenaming(true)}
                    onKeyDown={(event) => { if (event.key === 'F2' || event.key === 'Enter') { event.preventDefault(); setRenaming(true); } }}>{talk.title}</span>
                  {talk.temporary ? <span className="ml-2 align-middle"><Badge tone="neutral">temporary</Badge></span> : null}
                </h1>
              )}
              <p className="mt-1 text-sm text-text-muted">{LEAD}</p>
            </header>
            {said ? <Alert tone="danger" title={said} /> : null}
            <Thread talk={talk} live={live} act={act} picker={picker} retryOptions={panel('again', true)} />
            <div className={cn('sticky bottom-0 mt-auto bg-bg pb-3 pt-2 transition-ui', hidden && !pending && 'pointer-events-none translate-y-full opacity-0')}
              inert={hidden && !pending} data-composer>
              {pending ? (
                <div className="flex justify-center">
                  <TwoClickButton label={comparison ? 'Stop both' : 'Stop'} confirm="Are you sure?" variant="secondary" onConfirm={() => void stop()} />
                </div>
              ) : composer('main', 'Say more', 2)}
            </div>
          </>
        )}
      </section>
    </div>
  );
}

/** The model last chosen for this conversation in this browser, if any. */
function remembered(identity: string, ref: string): string | null {
  try { return identity ? localStorage.getItem(modelKey(identity, ref)) : null; } catch { return null; }
}
