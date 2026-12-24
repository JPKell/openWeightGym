import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import type { ComponentType } from 'react';
import { vi } from 'vitest';

/**
 * A page against a stubbed server, for the read-only pages' tests: each GET is answered from `pages`
 * by its path without the query (a function may change its answer; a number answers with that status).
 * Returns the requested addresses, in order; a request other than a GET is recorded as `METHOD path`.
 * Pages are keyed by path, or by `METHOD path` for another method.
 */
export function serve(pages: Record<string, unknown>, at: string) {
  history.replaceState(null, '', at);
  const asked: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const path = String(url);
    const method = init.method ?? 'GET';
    asked.push(method === 'GET' ? path : `${method} ${path}`);
    const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (path.startsWith('/auth/session')) return reply(200, { csrf_token: 'token', user: {} });
    const page = pages[method === 'GET' ? path.split('?')[0] : `${method} ${path.split('?')[0]}`];
    if (page === undefined) return reply(404, { error: { code: 'not_found', message: 'Nothing here.' } });
    const body = typeof page === 'function' ? (page as (path: string) => unknown)(path) : page;
    return typeof body === 'number' ? reply(body, { error: { code: 'forbidden', message: 'Refused.' } }) : reply(200, body);
  }));
  return asked;
}

/** Draw a page with a fresh query cache that does not retry. */
export function show(Page: ComponentType) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><Page /></QueryClientProvider>);
}
