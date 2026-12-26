import { apiFetch } from '@jpkell/auth-client';

/** A page of the library in lists (weightroom/docs_views.py `_link`). */
export interface DocLink { slug: string; title: string; summary: string; url: string }
export interface DocSection extends DocLink { topics: DocLink[] }

/** One matching page of a search: its section's title is `category`, `excerpt` the text around the first term. */
export interface SearchResult { url: string; title: string; summary: string; category: string; excerpt: string }

/** One console page and the guides that cover it (weightroom/docs_reference.py `page_map`). */
export interface PageGuide { path: string; title: string; category: string; guides: { title: string; url: string }[] }

/** `GET /api/v1/docs…` (weightroom/docs_views.py `documentation_api`). */
export interface DocsPage {
  redirect?: string;
  sections: DocSection[];
  section: DocSection | null;
  topic: DocLink | null;
  q: string;
  scope: string;
  searching: boolean;
  results: SearchResult[];
  search_error: string;
  article_html: string;
  contents: { id: string; label: string }[];
  previous: DocLink | null;
  following: DocLink | null;
  page_count: number;
  page_guides: PageGuide[];
  can: { ask: boolean; gaps: boolean; system: boolean };
}

/** The API address of a documentation page (`/docs/a/b` → `/api/v1/docs/a/b`), with its query. */
export function apiAddress(path: string, query: Record<string, string> = {}): string {
  const search = new URLSearchParams(Object.entries(query).filter(([, value]) => value !== '')).toString();
  return '/api/v1' + path + (search ? '?' + search : '');
}

export const pageQuery = (path: string, module: string) => ({
  queryKey: ['docs', path, module] as const,
  queryFn: () => apiFetch<DocsPage>(apiAddress(path, { module })),
});

export const searchQuery = (q: string, scope: string) => ({
  queryKey: ['docs-search', q, scope] as const,
  queryFn: () => apiFetch<DocsPage>(apiAddress('/docs', { q, scope })),
});

/** Split text around the search terms, so the page can mark each match (as text: nothing is read as markup). */
export function marked(text: string, query: string): { text: string; match: boolean }[] {
  const terms = query.trim().split(/\s+/).filter(Boolean).map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!terms.length) return [{ text, match: false }];
  return text.split(new RegExp('(' + terms.join('|') + ')', 'gi')).map((part, index) => ({ text: part, match: index % 2 === 1 })).filter((part) => part.text);
}

/** One message of the tab's Ask conversation (weightroom/docs_help.py `history_items`). */
export interface Message { role: 'user' | 'assistant'; content: string }

/** The finished answer of `POST /api/v1/docs/ask`: escaped `html`, its visible `sources`, and the history to send next. */
export interface Answer { html: string; sources: SearchResult[]; error: string; text: string; history: Message[] }

/** Keep only text messages, at most 12 and 16,000 characters, as the server accepts. */
export function bounded(value: unknown): Message[] {
  if (!Array.isArray(value)) return [];
  const rows = value.filter((row): row is Message => !!row && typeof row === 'object' && ['user', 'assistant'].includes((row as Message).role)
    && typeof (row as Message).content === 'string').slice(-12).map((row) => ({ role: row.role, content: row.content.slice(0, 6000) }));
  while (rows.reduce((sum, row) => sum + row.content.length, 0) > 16000) rows.shift();
  return rows;
}

/** Pieces of a remembered message: text, and the local documentation links in it (a Markdown link or a bare bracketed
 * `/docs/…` path, as some models write them), so they show as links without reading the message as markup. */
export function messageParts(content: string): { text: string; href?: string }[] {
  const parts: { text: string; href?: string }[] = [];
  let start = 0;
  for (const match of content.matchAll(/\[([^\]]+)\]\((\/docs\/[a-zA-Z0-9_./?=%:#-]+)\)|\[(\/docs\/[a-zA-Z0-9_./?=%:#-]+)\](?!\()|(?<=\[\^[^\]]+\]: ?)(\/docs\/[a-zA-Z0-9_./?=%:#-]+)/g)) {
    if (match.index > start) parts.push({ text: content.slice(start, match.index) });
    parts.push({ text: match[1] || match[4] || 'Source', href: match[2] || match[3] || match[4] });
    start = match.index + match[0].length;
  }
  if (start < content.length) parts.push({ text: content.slice(start) });
  return parts;
}

/** Read server-sent events from a streamed response: each `{event, data}` as it arrives. */
export async function* events(response: Response): AsyncGenerator<{ event: string; data: unknown }> {
  const reader = response.body!.getReader(), decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true }).replace(/\r/g, '');
    if (buffer.length > 2 ** 21) throw new Error('Help returned an oversized event. Use Search.');
    while (buffer.includes('\n\n')) {
      const boundary = buffer.indexOf('\n\n'), frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const data = frame.split('\n').filter((line) => line.startsWith('data: ')).map((line) => line.slice(6)).join('\n');
      const name = frame.split('\n').find((line) => line.startsWith('event: '))?.slice(7) ?? 'message';
      if (data) yield { event: name, data: JSON.parse(data) };
    }
  }
}
