import { apiFetch } from '@jpkell/auth-client';

/** One conversation in the rail (`GET /api/v1/chat`). `updated` is UTC with its offset. */
export interface ConversationRow { id: string; title: string; updated: string; temporary: boolean }
/** A model or role the composer offers; `plugin` marks a plugin agent, which may keep a persistent session. */
export interface ModelChoice { id: string; plugin: boolean }
export interface Limits { chat_max_files: number; chat_max_file_mib: number; chat_max_total_mib: number; chat_max_text_kib: number }
export interface ChatIndex {
  conversations: ConversationRow[];
  models: ModelChoice[];
  preferred_model: string;
  temporary: boolean;
  limits: Limits;
}

/** A file kept with a message: text is kept as `text`, an image as base64 `data`. */
export interface Attachment { name: string; mime: string; size: number; text?: string; data?: string }
export interface PluginEvent { type: string; text?: string; name?: string; input?: unknown; output?: string; is_error?: boolean; subtype?: string }
/** What an answer holds, kept or on its way. */
export interface AnswerText { content?: string; reasoning?: string; plugin_events?: PluginEvent[] }
export interface Message extends AnswerText {
  role: 'user' | 'assistant';
  content: string;
  attachments?: Attachment[];
  model?: string;
  asked_as?: string;
  because?: string;
  prompt_tokens?: number;
  answer_tokens?: number;
  tokens_per_second?: number;
  waited?: number;
  request?: number | string;
  finish?: string;
  error?: string;
  left_out?: number;
  summarized?: number;
  branch?: number;
}
export interface Memory { covered: number; text: string }
export type Sampling = Partial<Record<SamplingName, number>>;
export const SAMPLING = [['temperature', 0, 2], ['top_k', 0, 1000], ['top_p', 0, 1], ['min_p', 0, 1]] as const;
export type SamplingName = (typeof SAMPLING)[number][0];
/** `GET /api/v1/chat/{ref}`: the conversation service's own view of one conversation. */
export interface Conversation {
  id: string;
  title: string;
  temporary: boolean;
  system: string;
  thinking: boolean;
  sampling: Sampling | null;
  session_mode?: 'fresh' | 'persistent';
  compare: string[] | null;
  messages: Message[];
  exchanges: { question: Message; answers: (Message | null)[] }[];
  memory: Memory | Record<string, Memory | null> | null;
  pending: { state: string } | null;
}
/** One step of `/api/v1/chat/{ref}/stream`: all of the answer so far, or one per model in a comparison. */
export interface LiveAnswer extends AnswerText { state: string; model?: string; done?: boolean; error?: string }
export type LiveStep = LiveAnswer | { answers: LiveAnswer[] };

/** How a conversation is answered, as the Options panel edits it. Sampling values are kept as typed. */
export interface Options {
  system: string;
  thinking: boolean;
  sampling: Record<SamplingName, string>;
  session_mode: 'fresh' | 'persistent';
}

export const chatIndexQuery = { queryKey: ['chat'] as const, queryFn: () => apiFetch<ChatIndex>('/api/v1/chat') };
// Conversations read since they were opened. Opening one renews its activity (the retention policy counts
// from it, and it moves to the top of the rail); reading it again after an answer (`peek=1`) does not.
const readSinceOpened = new Set<string>();
/** Opening a conversation: its next read renews it. */
export const opening = (ref: string) => { readSinceOpened.delete(ref); };
export const conversationQuery = (ref: string) => ({
  queryKey: ['chat', ref] as const,
  queryFn: () => {
    const peek = readSinceOpened.has(ref);
    readSinceOpened.add(ref);
    return apiFetch<Conversation>(`/api/v1/chat/${encodeURIComponent(ref)}${peek ? '?peek=1' : ''}`);
  },
  enabled: ref !== '',
});

/** The options a conversation holds now, or a new conversation's (reasoning on, everything else the model's own). */
export function optionsOf(talk?: Conversation | null): Options {
  const sampling = Object.fromEntries(SAMPLING.map(([name]) => [name, talk?.sampling?.[name] === undefined ? '' : String(talk.sampling[name])])) as Record<SamplingName, string>;
  return { system: talk?.system ?? '', thinking: talk?.thinking ?? true, sampling, session_mode: talk?.session_mode ?? 'fresh' };
}

/** The body the conversation service takes for options: sampling values that were filled in, as numbers. */
export function tuning(options: Options, plugin: boolean) {
  const sampling: Sampling = {};
  for (const [name] of SAMPLING) if (options.sampling[name].trim() !== '') sampling[name] = Number(options.sampling[name]);
  return { system: options.system, thinking: options.thinking, sampling, ...(plugin ? { session_mode: options.session_mode } : {}) };
}

export const sameOptions = (a: Options, b: Options) => JSON.stringify(a) === JSON.stringify(b);

const path = (ref: string, action = '') => `/api/v1/chat/${encodeURIComponent(ref)}${action ? `/${action}` : ''}`;
export const startConversation = (body: object) => apiFetch<{ id: string }>('/api/v1/chat', { method: 'POST', json: body });
export const sayMore = (ref: string, body: { do: 'say' | 'again' | 'edit' | 'continue'; model: string; content?: string; attachments?: { name: string; data: string }[] }) =>
  apiFetch<{ id: string }>(path(ref, 'messages'), { method: 'POST', json: body });
export const changeConversation = (ref: string, body: object) => apiFetch<Conversation>(path(ref), { method: 'POST', json: body });
export const stopAnswer = (ref: string) => apiFetch<{ stopped: string }>(path(ref, 'stop'), { method: 'POST', json: {} });
export const removeConversation = (ref: string) => apiFetch<{ removed: string }>(path(ref), { method: 'DELETE' });

/**
 * Follow the answer on its way. `step` gets all of it so far each time it grows; `done` is called once when it
 * is kept (or the stream could not be followed), and the conversation should then be read again.
 */
export function follow(ref: string, step: (now: LiveStep) => void, done: () => void, connection: (okay: boolean) => void = () => {}): () => void {
  const coming = new EventSource(path(ref, 'stream'));
  let finished = false;
  const finish = () => { if (!finished) { finished = true; coming.close(); done(); } };
  coming.onmessage = (event) => {
    connection(true);
    try { step(JSON.parse(event.data) as LiveStep); } catch { /* a step that is not JSON is skipped */ }
  };
  coming.addEventListener('done', finish);
  // EventSource reconnects by itself while the answer is on its way; once it has given up, read the conversation again.
  coming.onerror = () => { connection(false); if (coming.readyState === EventSource.CLOSED) finish(); };
  return () => { finished = true; coming.close(); };
}

/** The models of the two-column view, or none. */
export const compared = (talk?: Conversation | null) => (talk?.compare && talk.compare.length > 1 ? talk.compare : null);

/** The model last used in a conversation: what answers next unless another is chosen. */
export function lastModel(talk?: Conversation | null): string {
  return [...(talk?.messages ?? [])].reverse().find((message) => message.role === 'assistant' && message.model)?.model ?? '';
}

/** Where the model chosen for a conversation is remembered in this browser (as the Jinja page kept it). */
export const modelKey = (identity: string, ref: string) => `weightroom-chat-model:${identity}:${ref || 'new'}`;

/** Read chosen files as the composer sends them, after checking them against the account's limits. */
export async function readFiles(files: File[], limits: Limits): Promise<{ name: string; data: string }[]> {
  const mib = 1024 * 1024;
  if (files.length > limits.chat_max_files || files.some((file) => file.size > limits.chat_max_file_mib * mib)
      || files.reduce((total, file) => total + file.size, 0) > limits.chat_max_total_mib * mib) {
    throw new Error(`Select up to ${limits.chat_max_files} files, at most ${limits.chat_max_file_mib} MiB each and ${limits.chat_max_total_mib} MiB total.`);
  }
  return Promise.all(files.map((file) => new Promise<{ name: string; data: string }>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read these files. Select them again.'));
    reader.onload = () => resolve({ name: file.name, data: String(reader.result).split(',')[1] ?? '' });
    reader.readAsDataURL(file);
  })));
}

/** A conversation's words for Find a conversation. */
export const matches = (row: ConversationRow, query: string) => query.trim().split(/\s+/).every((word) => row.title.toLowerCase().includes(word.toLowerCase()));
