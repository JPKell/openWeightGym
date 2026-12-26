import { ApiError } from '@jpkell/auth-client';
import { Alert, Button, PageHeader, Skeleton } from '@jpkell/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { copied, copyText } from '../clipboard';
import { NativeSelect } from '../components/NativeSelect';
import { setAddress, useAddress } from '../hooks/address';
import { pageQuery, searchQuery, type DocsPage } from './docs/api';
import { Category, Modes, PageGuides, RailLabel, RailLink, Result, Shortcuts } from './docs/Library';
import './docs/article.css';

const message = (error: unknown) => error instanceof ApiError || error instanceof Error ? error.message : '';

/** The search form: words, a section to search within, Search and Clear. */
function SearchForm({ page, typed, scope, onType, onScope, onSearch, onClear, busy }: {
  page: DocsPage; typed: string; scope: string; busy: boolean;
  onType: (value: string) => void; onScope: (value: string) => void; onSearch: () => void; onClear: () => void;
}) {
  return (
    <form id="docs-search" role="search" aria-busy={busy || undefined} onSubmit={(event) => { event.preventDefault(); onSearch(); }}
      className="mb-7 flex flex-wrap items-center gap-2 rounded-md border border-border bg-surface px-3 py-2 shadow-sm focus-within:border-highlight">
      <label htmlFor="docs-query" className="sr-only">Search documentation</label>
      <span aria-hidden="true" className="text-2xl leading-none text-text-muted">⌕</span>
      <input id="docs-query" name="q" type="search" value={typed} maxLength={300} autoComplete="off" aria-controls="docs-search-results"
        placeholder="Search guides, endpoints, commands…" onChange={(event) => onType(event.target.value)}
        className="h-control min-w-0 flex-1 basis-36 bg-transparent px-1 text-text outline-none" />
      <kbd aria-hidden="true" className="hidden rounded-sm border border-border bg-surface-sunken px-1.5 text-xs text-text-muted md:inline">/</kbd>
      <label htmlFor="docs-scope" className="sr-only">Search section</label>
      <NativeSelect id="docs-scope" name="scope" value={scope} onChange={(event) => onScope(event.target.value)} className="w-full border-0 border-t border-border md:w-48 md:border-l md:border-t-0"
        choices={[{ value: '', label: 'All documentation' }, ...page.sections.map((one) => ({ value: one.slug, label: one.title }))]} />
      <Button type="submit" variant="secondary">Search</Button>
      {(typed || scope) && <a href="/docs" className="text-sm" data-docs-clear onClick={(event) => { if (plain(event)) { event.preventDefault(); onClear(); } }}>Clear</a>}
    </form>
  );
}

/** Whether a click is a plain one, which the page takes; a modified click opens the link as usual. */
const plain = (event: MouseEvent) => event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;

/**
 * Documentation (Docs): search-first library. The home page has quick routes, a map of the console's pages to their
 * guides and every visible section; a section or topic shows its server-rendered article with its contents and
 * neighbours. Search runs as you type (the words and section are kept in the address) and replaces the reading view
 * until cleared; Escape clears it and `/` jumps to it. A code reference (`?module=`) reads one module in full.
 */
export function Docs() {
  const path = location.pathname.replace(/\/+$/, '') || '/docs';
  const search = new URLSearchParams(useAddress());
  const q = search.get('q') ?? '', scope = search.get('scope') ?? '', module = search.get('module') ?? '';
  const [typed, setTyped] = useState(q);
  const [guidesOpen, setGuidesOpen] = useState(false);
  const page = useQuery(pageQuery(path, module));
  const searching = !!(q.trim() || scope);
  const results = useQuery({ ...searchQuery(q.trim(), scope), enabled: searching, placeholderData: keepPreviousData, retry: false });
  const timer = useRef<number>(undefined);
  const article = useRef<HTMLElement>(null);
  const data = page.data;
  const home = path === '/docs';

  const keep = (words: string, section: string) => setAddress({ ...(module ? { module } : {}), q: words.trim(), scope: section });
  const type = (value: string) => {
    setTyped(value);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => keep(value, scope), 250);
  };
  const clear = () => { window.clearTimeout(timer.current); setTyped(''); keep('', ''); document.getElementById('docs-query')?.focus(); };
  const submit = () => { window.clearTimeout(timer.current); keep(typed, scope); if (searching) void results.refetch(); };

  useEffect(() => () => window.clearTimeout(timer.current), []);
  // Keyboard: `/` jumps to the search box from anywhere but a field; Escape clears a search.
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey && !target.matches('input, textarea, select, [contenteditable]')) {
        event.preventDefault();
        document.getElementById('docs-query')?.focus();
      } else if (event.key === 'Escape' && target.closest('#docs-workspace') && (typed || scope)) {
        event.preventDefault();
        clear();
      }
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  });
  // An address that moved, and the fragments of older bookmarks: the map is on the System page, the inline code
  // reference on its own page.
  useEffect(() => {
    if (!data) return;
    if (data.redirect) location.replace(data.redirect + location.hash);
    else if (home && location.hash === '#system-map' && data.can.system) location.replace('/docs/system#system-map');
  }, [data, home]);
  // The article arrives after the browser looked for the address's #fragment, so go to it once it is drawn.
  useLayoutEffect(() => {
    if (!data?.article_html || !article.current) return;
    const code = article.current.querySelector<HTMLAnchorElement>('.docs-code-reference a');
    if (code && ['#source', '#source-title'].includes(location.hash)) { location.replace(code.getAttribute('href') + location.hash); return; }
    const target = location.hash.length > 1 ? document.getElementById(decodeURIComponent(location.hash.slice(1))) : null;
    target?.scrollIntoView();
  }, [data?.article_html]);

  const copy = (event: MouseEvent<HTMLElement>) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-copy-target]');
    const source = button && document.getElementById(button.dataset.copyTarget ?? '');
    if (button && source) void copyText(source.textContent ?? '').then(() => copied(button));
  };

  if (page.isPending) return <Skeleton lines={8} />;
  if (!data) return <Alert tone="danger" title="This documentation page could not be read">{message(page.error)}</Alert>;
  if (data.redirect) return <Skeleton lines={8} />;
  const found = results.data;
  const failed = searching && results.isError;
  const count = found?.results.length ?? 0;
  return (
    <div id="docs-workspace" className="max-w-[1440px]" data-docs-home={home} data-docs-searching={searching}>
      {home && !searching && (
        <div className="docs-hero pb-1 pt-2 md:pt-6">
          <div className="mb-5 flex items-center gap-2.5 text-[.65rem] font-semibold tracking-[.14em] text-text-muted"><span aria-hidden="true" className="h-0.5 w-7 bg-highlight" />THE OPENWEIGHTGYM HANDBOOK</div>
          <PageHeader title="A clear path to what you need." />
          <p className="mb-6 leading-relaxed text-text-muted">Use the console, connect an application, or run your installation.<br className="hidden md:block" /> Find the guide, then get back to your work.</p>
        </div>
      )}
      <Modes selected="search" can={data.can} />
      <SearchForm page={data} typed={typed} scope={scope} busy={searching && results.isFetching} onType={type} onSearch={submit} onClear={clear}
        onScope={(value) => { window.clearTimeout(timer.current); keep(typed, value); }} />
      {searching && (
        <section id="docs-search-results" aria-labelledby="docs-results-title">
          <div className="mb-4 flex flex-wrap items-baseline justify-between gap-3">
            <h1 id="docs-results-title" className="text-2xl font-bold">Search results</h1>
            <span id="docs-result-count" className="text-sm text-text-muted" role="status" aria-live="polite">
              {failed ? 'Search unavailable. Press Search to retry.' : !found ? 'Searching…' : `${count} ${count === 1 ? 'page' : 'pages'}`}
            </span>
          </div>
          {found?.search_error && <Alert tone="warning" title={found.search_error}><a href="/docs">Browse documentation</a></Alert>}
          <div id="docs-results-list">{found?.results.map((result) => <Result key={result.url} result={result} query={found.q} />)}</div>
          {found && !failed && !count && !found.search_error && (
            <div id="docs-search-empty" className="py-4">
              <p>No matching documentation.</p>
              <p className="mb-3 text-text-muted">Try a shorter phrase, a command such as “owg”, or search all sections.</p>
              <Button variant="secondary" data-docs-clear onClick={clear}>Clear search & filters</Button>
            </div>
          )}
        </section>
      )}
      <div id="docs-reading" hidden={searching}>
        {home ? (
          <>
            <Shortcuts sections={data.sections} />
            <PageGuides rows={data.page_guides} open={guidesOpen} onToggle={setGuidesOpen} />
            <div className="mb-4 flex flex-wrap items-baseline justify-between gap-3">
              <h2 className="text-lg font-semibold">Browse documentation</h2>
              <span className="text-sm text-text-muted">{data.sections.length} {data.sections.length === 1 ? 'section' : 'sections'} · {data.page_count} pages</span>
            </div>
            <div className="grid gap-4 md:grid-cols-2">
              {data.sections.map((one, index) => <Category key={one.slug} section={one} number={String(index + 1).padStart(2, '0')} />)}
            </div>
          </>
        ) : data.section && (
          <div className="gap-8 xl:grid xl:grid-cols-[minmax(0,1fr)_190px]">
            <div className="min-w-0">
              <nav aria-label="Documentation location" className="mb-5 flex flex-wrap gap-2.5 text-xs text-text-muted">
                <a href="/docs" className="no-underline">Documentation</a><span aria-hidden="true">/</span>
                {data.topic ? <><a href={data.section.url} className="no-underline">{data.section.title}</a><span aria-hidden="true">/</span><span>{data.topic.title}</span></> : <span>{data.section.title}</span>}
              </nav>
              <article id="docs-article" ref={article} className="docs-article" onClick={copy} dangerouslySetInnerHTML={{ __html: data.article_html }} />
              <nav aria-label="Adjacent documentation" className="flex justify-between gap-6 pt-4 text-sm">
                {data.previous && <a href={data.previous.url} className="max-w-[48%] no-underline">← {data.previous.title}</a>}
                {data.following && <a href={data.following.url} className="ml-auto max-w-[48%] text-right no-underline">Next: {data.following.title} →</a>}
              </nav>
            </div>
            <aside aria-label="Article navigation" className="mt-8 self-start xl:sticky xl:top-36 xl:mt-0 xl:max-h-[calc(100vh-10rem)] xl:overflow-y-auto xl:border-l xl:border-border xl:pl-4">
              <div className="hidden xl:block">
                <RailLabel>ON THIS PAGE</RailLabel>
                <nav aria-label="Article contents" className="grid gap-1">{data.contents.map((one) => <RailLink key={one.id} href={'#' + one.id}>{one.label}</RailLink>)}</nav>
              </div>
              <div className="xl:mt-8">
                <RailLabel>IN THIS SECTION</RailLabel>
                <nav aria-label="Related topics" className="grid gap-1">
                  <RailLink href={data.section.url} current={!data.topic}>Overview</RailLink>
                  {data.section.topics.map((one) => <RailLink key={one.url} href={one.url} current={data.topic?.url === one.url}>{one.title}</RailLink>)}
                </nav>
              </div>
            </aside>
          </div>
        )}
      </div>
      <footer className="mt-10 flex flex-wrap justify-between gap-4 border-t border-border pt-6 text-xs text-text-muted">
        <span>openWeightGym documentation</span>
        {data.can.system ? <a href="/docs/system#system-map" className="no-underline">Explore the system map →</a> : <a href="/docs/web-app" className="no-underline">Explore the Web app guides →</a>}
      </footer>
    </div>
  );
}
