import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Button, Card, Drawer, Input, TextArea } from '@jpkell/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { shellQuery } from '../api';
import { Labelled } from '../components/Labelled';
import { NativeSelect } from '../components/NativeSelect';
import { draftFor, readArguments, ToolArguments, ToolResult, type ArgumentDraft, type ToolResultValue, type ToolSchema } from '../components/ToolArguments';
import { TwoClickButton } from '../components/TwoClickButton';
import { SHELL_PATH } from '../shell/path';
import { PromptInput } from './chat/Composer';
import { Rail, RenameForm } from './chat/Rail';

/** One tool the caller may run (`GET /api/v1/chat/tools/tools`). */
export interface Tool { name: string; description?: string; inputSchema?: ToolSchema }
interface Call { id: string; type?: string; function: { name: string; arguments: string } }
/** One kept message: a question, a model's reply, or a tool's exact result with the call and decision behind it. */
export interface ToolMessage {
  role: string; content: string; model?: string; error?: string; exact?: ToolResultValue | null;
  tool_call?: Call | null; executed_call?: Call | null; decision?: unknown;
}
/** One tool conversation (`GET /api/v1/chat/tools/{ref}`); `pending` while a task runs, proposals in `tool_state.pending`. */
export interface ToolTalk { id: string; title: string; pending: boolean; messages: ToolMessage[]; tool_state: { toolset?: string; pending?: Call[] } }
/** `GET /api/v1/chat/tools`: the caller's tool conversations and the models that may propose tool calls. */
export interface ToolChatIndex { conversations: { id: string; title: string; updated: string }[]; models: string[] }

const BASE = '/chat/tools';
const API = '/api/v1/chat/tools';
const LEAD = 'Call a tool directly, or review each call proposed by a model.';
const refOf = (path: string) => path.match(/^\/chat\/tools\/(\d{1,18})\/?$/)?.[1] ?? '';
const problem = (why: unknown, fallback: string) => (why instanceof Error && why.message ? why.message : fallback);
const send = <T,>(path: string, json: unknown) => apiFetch<T>(`${API}${path}`, { method: 'POST', json });
/** Whether a tool matches the search, by its name or description. */
export const matchesTool = (tool: Tool, search: string) => `${tool.name} ${tool.description ?? ''}`.toLowerCase().includes(search.trim().toLowerCase());
/** Tools by their server: the part of the name before `__`. */
export function byServer(tools: Tool[]): [string, Tool[]][] {
  const groups = new Map<string, Tool[]>();
  for (const tool of tools) {
    const server = tool.name.split('__')[0];
    groups.set(server, [...(groups.get(server) ?? []), tool]);
  }
  return [...groups];
}

/**
 * Tool chat: your tool conversations beside one of them. Run a tool yourself, or ask a model that may propose
 * calls; each proposed call waits for Run, Edit arguments or Decline. Arguments typed for a tool and an edited
 * proposal stay while the conversation is checked.
 */
export function ToolChat() {
  const queryClient = useQueryClient();
  const shell = useQuery(shellQuery(SHELL_PATH)).data;
  const [ref, setRef] = useState(() => refOf(location.pathname));
  const [toolset, setToolset] = useState('');
  const [search, setSearch] = useState('');
  const [chosen, setChosen] = useState('');
  const [drafts, setDrafts] = useState<Record<string, ArgumentDraft>>({});
  const [prompt, setPrompt] = useState('');
  const [model, setModel] = useState('');
  const [status, setStatus] = useState('');
  const [railError, setRailError] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [busy, setBusy] = useState(false);
  const index = useQuery({ queryKey: ['tool-chat'], queryFn: () => apiFetch<ToolChatIndex>(API) });
  const catalogue = useQuery({
    queryKey: ['tool-chat', 'tools', toolset],
    queryFn: () => apiFetch<{ tools: Tool[]; toolsets: string[] }>(`${API}/tools?toolset=${encodeURIComponent(toolset)}`),
  });
  const found = useQuery({
    queryKey: ['tool-chat', ref], enabled: !!ref, queryFn: () => apiFetch<ToolTalk>(`${API}/${ref}`),
    // A running task is checked often; the page is still while proposals wait for you.
    refetchInterval: (state) => (state.state.data?.pending ? 700 : false),
  });
  const talk = ref ? found.data : undefined;
  const tools = catalogue.data?.tools ?? [];
  const tool = tools.find((one) => one.name === chosen) ?? tools[0];
  const schema = tool?.inputSchema ?? {};
  const draft = tool ? drafts[tool.name] ?? draftFor(schema) : draftFor({});
  const models = index.data?.models ?? [];
  const picked = models.includes(model) ? model : models[0] ?? '';
  const proposals = talk?.tool_state?.pending ?? [];
  const pending = Boolean(talk?.pending);
  // The conversation's own narrowing set is offered first, as it was saved.
  const saved = talk?.tool_state?.toolset ?? '';
  const sets = [...new Set([...(saved ? [saved] : []), ...(catalogue.data?.toolsets ?? [])])];
  const heading = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const moved = () => { setRef(refOf(location.pathname)); setRenaming(false); };
    addEventListener('popstate', moved);
    return () => removeEventListener('popstate', moved);
  }, []);
  useEffect(() => { if (saved) setToolset((now) => now || saved); }, [saved]);
  const open = (next: string) => {
    const address = next ? `${BASE}/${next}` : BASE;
    if (location.pathname !== address) history.pushState(null, '', address);
    setRef(next); setStatus(''); setRenaming(false); setDrawer(false);
  };
  const refresh = async (here: string) => {
    await queryClient.invalidateQueries({ queryKey: ['tool-chat', here] });
    await queryClient.invalidateQueries({ queryKey: ['tool-chat'], exact: true });
  };
  // A conversation is kept only once something is run or asked in it.
  const ensure = async () => ref || (await send<{ id: string }>('', {})).id;
  const act = async (body: Record<string, unknown>, done?: () => void) => {
    setBusy(true); setStatus('');
    try {
      const here = await ensure();
      await send(`/${here}/actions`, { ...body, toolset });
      done?.();
      if (here !== ref) open(here);
      await refresh(here);
    } catch (why) {
      setStatus(problem(why, 'Tool chat is unavailable.'));
    } finally {
      setBusy(false);
    }
  };
  const runTool = () => {
    if (!tool) return;
    let args: Record<string, unknown>;
    try { args = readArguments(schema, draft); } catch (why) { setStatus(problem(why, 'Correct the arguments.')); return; }
    void act({ do: 'direct', name: tool.name, arguments: args });
  };
  const rename = async (target: string, title: string) => {
    await send(`/${target}`, { title });
    await refresh(target);
  };
  const remove = async (target: string) => {
    setRailError('');
    try {
      await send(`/${target}`, { delete: true });
      if (target === ref) open('');
      queryClient.removeQueries({ queryKey: ['tool-chat', target] });
      await queryClient.invalidateQueries({ queryKey: ['tool-chat'], exact: true });
    } catch (why) {
      setRailError(problem(why, 'The conversation could not be changed.'));
    }
  };
  const stop = async () => {
    try { await send(`/${ref}/actions`, { do: 'stop' }); } catch (why) {
      if (!(why instanceof ApiError && why.status === 409)) setStatus(problem(why, 'The request could not be stopped.'));
    }
    await refresh(ref);
  };

  const said = status || (index.error ? problem(index.error, 'Tool chat is unavailable.') : catalogue.error ? problem(catalogue.error, 'Tool chat is unavailable.')
    : catalogue.isPending ? 'Loading your tools…' : pending ? 'Working…' : proposals.length ? 'Review each proposed call before it runs.'
      : tools.length ? 'Ready.' : 'No tools are visible in this set.');
  const held = busy || pending || proposals.length > 0;
  const rail = (
    <Rail base={BASE} rows={(index.data?.conversations ?? []).map((row) => ({ ...row, temporary: false }))} active={ref}
      preferences={shell?.preferences ?? {}} open={open} rename={rename} remove={(target) => void remove(target)} error={railError} />
  );
  const shown = tools.filter((one) => matchesTool(one, search));
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4 xl:grid-cols-[minmax(12rem,1fr)_minmax(0,50rem)_minmax(0,1fr)]">
      <aside className="sticky top-4 hidden h-[calc(100dvh-8rem)] min-w-0 flex-col xl:flex" aria-label="Conversation controls">{rail}</aside>
      <section id="chat-main" className="flex min-w-0 flex-col gap-4" data-chat-ref={ref}>
        <div className="xl:hidden">
          <Button type="button" onClick={() => setDrawer(true)} aria-haspopup="dialog">Conversations</Button>
          <Drawer open={drawer} onOpenChange={setDrawer} title="Conversations">{rail}</Drawer>
        </div>
        <header>
          {talk && renaming ? <RenameForm title={talk.title} save={(title) => rename(ref, title)} close={() => { setRenaming(false); setTimeout(() => heading.current?.focus()); }} className="mb-2" /> : (
            <h1 className="m-0 text-xl font-semibold text-text [overflow-wrap:anywhere]">
              {talk ? (
                <span ref={heading} tabIndex={0} aria-keyshortcuts="F2" title="Double-click or press F2 to rename" data-conversation-heading
                  onDoubleClick={() => setRenaming(true)}
                  onKeyDown={(event) => { if (event.key === 'F2' || event.key === 'Enter') { event.preventDefault(); setRenaming(true); } }}>{talk.title}</span>
              ) : 'Tool chat'}
            </h1>
          )}
          <p className="mt-1 text-sm text-text-muted">{talk ? 'Tools run only after your approval.' : LEAD}</p>
        </header>
        {ref && found.error ? <Alert tone="danger" title={problem(found.error, 'This conversation could not be read.')} /> : null}
        <p id="tool-chat-status" role="status" aria-live="polite" className="m-0 text-sm text-text-muted">{said}</p>
        <Card title="Tools">
          <div className="flex flex-col gap-3">
            <div className="grid grid-cols-[minmax(0,1fr)] gap-2 sm:grid-cols-2">
              <Labelled id="tool-chat-set" label="Tool set">
                <NativeSelect id="tool-chat-set" value={toolset} onChange={(event) => setToolset(event.target.value)}
                  choices={[{ value: '', label: 'All allowed tools' }, ...sets.map((name) => ({ value: name, label: name }))]} />
              </Labelled>
              <Labelled id="tool-chat-search" label="Search tools">
                <Input id="tool-chat-search" type="search" placeholder="Name or description" value={search} onChange={(event) => setSearch(event.target.value)} />
              </Labelled>
            </div>
            <div id="tool-chat-list" className="flex flex-col gap-1">
              {byServer(shown).map(([server, entries]) => (
                <div key={server} className="flex flex-col gap-1">
                  <h3 className="m-0 text-base font-semibold" data-server-heading>{server}</h3>
                  {entries.map((one) => (
                    <details key={one.name}>
                      <summary className="cursor-pointer break-all">{one.name}</summary>
                      <p className="m-0 text-sm text-text-muted" data-description>{one.description ?? ''}</p>
                      <dl className="m-0 grid grid-cols-[minmax(0,1fr)] gap-x-3 text-sm sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
                        {Object.entries(one.inputSchema?.properties ?? {}).map(([name, property]) => (
                          <div key={name} className="contents">
                            <dt className="break-all">{name} · {property.type || 'JSON'}{one.inputSchema?.required?.includes(name) ? ' · required' : ''}</dt>
                            <dd className="m-0 break-words">{[property.description, property.enum ? `Values: ${property.enum.map((value) => JSON.stringify(value)).join(', ')}` : ''].filter(Boolean).join(' · ')}</dd>
                          </div>
                        ))}
                      </dl>
                      <details><summary className="cursor-pointer text-sm">Parameter schema JSON</summary>
                        <pre className="whitespace-pre-wrap break-all rounded-md border border-border bg-surface-sunken p-2 text-sm">{JSON.stringify(one.inputSchema ?? {}, null, 2)}</pre></details>
                    </details>
                  ))}
                </div>
              ))}
              {catalogue.isSuccess && !shown.length && <p className="m-0 text-sm text-text-muted">No tools match this search.</p>}
            </div>
            <Labelled id="tool-chat-tool" label="Tool">
              <NativeSelect id="tool-chat-tool" value={tool?.name ?? ''} onChange={(event) => setChosen(event.target.value)} choices={tools.map((one) => ({ value: one.name, label: one.name }))} />
            </Labelled>
            <p id="tool-chat-description" className="m-0 text-sm text-text-muted">{tool?.description ?? ''}</p>
            <form id="tool-chat-direct" className="flex flex-col gap-3" onSubmit={(event) => { event.preventDefault(); runTool(); }}>
              <div id="tool-chat-parameters">
                <ToolArguments prefix="tool-chat" schema={schema} draft={draft} onChange={(next) => tool && setDrafts((all) => ({ ...all, [tool.name]: next }))} />
              </div>
              <div><Button type="submit" variant="primary" disabled={held || !tools.length}>Run tool</Button></div>
            </form>
          </div>
        </Card>
        <div id="tool-chat-history" aria-live="polite" aria-label="Conversation history" className="flex flex-col gap-3">
          {(talk?.messages ?? []).map((message, number) => <Message key={number} message={message} number={number} />)}
        </div>
        <div id="tool-chat-proposals" aria-live="polite" className="flex flex-col gap-3">
          {proposals.map((call) => (
            <Proposal key={call.id} call={call} description={tools.find((one) => one.name === call.function.name)?.description ?? ''}
              decide={(decision) => send(`/${ref}/actions`, { do: 'decision', call_id: call.id, ...decision }).then(() => refresh(ref))} />
          ))}
        </div>
        {index.isSuccess && !models.length && <Alert tone="info" title="No tool-capable model is available to your account. You can still call tools directly." />}
        <form id="tool-chat-composer" aria-label="Ask with tools" className="rounded-lg border border-border-strong bg-surface-raised p-2 shadow-sm focus-within:border-highlight"
          onSubmit={(event) => { event.preventDefault(); void act({ do: 'say', content: prompt, model: picked }, () => setPrompt('')); }}>
          <PromptInput value={prompt} onChange={setPrompt} rows={3} placeholder="Ask with tools" autoFocus={false} />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <div className="min-w-0 flex-[1_1_12rem]">
              <label htmlFor="tool-chat-model" className="sr-only">Model</label>
              <NativeSelect id="tool-chat-model" value={picked} disabled={!models.length} onChange={(event) => setModel(event.target.value)} choices={models.map((one) => ({ value: one, label: one }))} />
            </div>
            <Button type="submit" variant="primary" disabled={held || !models.length}>Send</Button>
          </div>
        </form>
        {pending && <div><TwoClickButton label="Stop" confirm="Are you sure?" variant="secondary" onConfirm={() => void stop()} /></div>}
      </section>
    </div>
  );
}

/** One kept message: who said it, its text or the tool's exact result, any error, and the call and decision behind it. */
function Message({ message, number }: { message: ToolMessage; number: number }) {
  return (
    <article className="flex flex-col gap-1 border-b border-border pb-3">
      <strong data-role>{message.model || message.role}</strong>
      {message.exact ? <ToolResult prefix={`history-${number}`} result={message.exact} />
        : <div data-content className="whitespace-pre-wrap break-words">{message.content}</div>}
      {message.error && <p data-error className="m-0 text-danger" role="status">{message.error}</p>}
      {message.tool_call && (
        <details data-call><summary className="cursor-pointer text-sm">Tool call and decision</summary>
          <pre className="whitespace-pre-wrap break-all rounded-md border border-border bg-surface-sunken p-2 text-sm">
            {JSON.stringify({ proposed: message.tool_call, executed: message.executed_call, decision: message.decision }, null, 2)}
          </pre></details>
      )}
    </article>
  );
}

/** A call a model proposed: Run it as proposed, Edit arguments then Run, or Decline with an optional reason. */
function Proposal({ call, description, decide }: {
  call: Call; description: string; decide: (decision: { approve: boolean; arguments?: unknown; reason: string }) => Promise<unknown>;
}) {
  const [text, setText] = useState(call.function.arguments);
  const [editing, setEditing] = useState(false);
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  const fieldId = `proposal-${call.id}`;
  const choose = async (approve: boolean) => {
    let args: unknown;
    if (approve) {
      try { args = JSON.parse(text); } catch { setNote('Arguments must be valid JSON.'); return; }
    }
    setSending(true); setNote('');
    try { await decide({ approve, arguments: args, reason }); } catch (why) { setNote(problem(why, 'The decision was not saved.')); setSending(false); }
  };
  return (
    <Card title={call.function.name}>
      <form className="flex flex-col gap-2" onSubmit={(event) => { event.preventDefault(); void choose(true); }}>
        <p className="m-0" data-description>{description}</p>
        <Labelled id={`${fieldId}-arguments`} label="Arguments">
          <TextArea id={`${fieldId}-arguments`} name="arguments" className="font-mono" rows={5} required readOnly={!editing} value={text} onChange={(event) => setText(event.target.value)} />
        </Labelled>
        <Labelled id={`${fieldId}-reason`} label="Decline reason (optional)">
          <Input id={`${fieldId}-reason`} name="reason" maxLength={4000} value={reason} onChange={(event) => setReason(event.target.value)} />
        </Labelled>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" disabled={sending}>Run</Button>
          <Button type="button" variant="secondary" disabled={sending}
            onClick={() => { setEditing(true); setNote('Edit arguments, then choose Run.'); setTimeout(() => document.getElementById(`${fieldId}-arguments`)?.focus()); }}>Edit arguments</Button>
          <Button type="button" variant="ghost" disabled={sending} onClick={() => void choose(false)}>Decline</Button>
        </div>
        <p className="m-0 text-sm text-text-muted" data-status role="status">{note}</p>
      </form>
    </Card>
  );
}
