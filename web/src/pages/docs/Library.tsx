import { cn } from '@jpkell/ui';
import type { ReactNode } from 'react';
import { Pills } from '../../components/links';
import type { DocSection, PageGuide, SearchResult } from './api';
import { marked } from './api';

/** Search, Ask and Gaps: the documentation's three modes, as many as this account may use. */
export function Modes({ selected, can }: { selected: 'search' | 'ask' | 'gaps'; can: { ask: boolean; gaps: boolean } }) {
  const go = (href: string) => () => location.assign(href);
  return (
    <div className="mb-4">
      <Pills label="Documentation mode" items={[
        { label: 'Search', href: '/docs', current: selected === 'search', go: go('/docs') },
        ...(can.ask ? [{ label: 'Ask', href: '/docs/ask', current: selected === 'ask', go: go('/docs/ask') }] : []),
        ...(can.gaps ? [{ label: 'Gaps', href: '/docs/gaps', current: selected === 'gaps', go: go('/docs/gaps') }] : []),
      ]} />
      {!can.ask && <p className="mt-2 text-sm text-text-muted">Ask needs tool access. Search is available to this account.</p>}
    </div>
  );
}

/** One search result or cited source: its section, title, summary and, with a query, the matching text marked. */
export function Result({ result, query = '' }: { result: SearchResult; query?: string }) {
  return (
    <a className="search-result group block border-b border-border py-5 text-text no-underline" href={result.url}>
      <span className="mb-2 block text-xs text-highlight">{result.category}</span>
      <strong className="mb-1.5 block text-base group-hover:text-highlight">{result.title}</strong>
      <p className="mb-1 text-sm leading-relaxed">{result.summary}</p>
      {result.excerpt && (
        <p className="result-excerpt mb-1 text-sm leading-relaxed text-text-muted [overflow-wrap:anywhere]">
          {marked(result.excerpt, query).map((part, index) => part.match
            ? <mark key={index} className="bg-highlight-soft text-highlight">{part.text}</mark> : <span key={index}>{part.text}</span>)}
        </p>
      )}
    </a>
  );
}

/** The three quick routes on the home page: the console, the API, and (for administrators) the installation. */
export function Shortcuts({ sections }: { sections: DocSection[] }) {
  const routes: [string, string, string, string][] = [
    ['/docs/web-app/chat', '↗', 'Use the console', 'Chat, media & workflows'],
    ['/docs/web-app/api-keys', '⌘', 'Connect an application', 'API keys & compatibility'],
    ...(sections.some((one) => one.slug === 'operations') ? [['/docs/operations/installation', '⚙', 'Run your installation', 'Setup, updates & recovery'] as [string, string, string, string]] : []),
  ];
  return (
    <section aria-label="Quick routes" className="mb-8 grid gap-4 border-b border-border pb-8 xl:grid-cols-3">
      {routes.map(([href, icon, title, detail]) => (
        <a key={href} href={href} className="group flex items-center gap-3 text-sm text-text no-underline">
          <span aria-hidden="true" className="rounded-sm bg-highlight-soft p-2 text-base text-highlight">{icon}</span>
          <span><strong className="group-hover:text-highlight group-hover:underline">{title}</strong><small className="mt-1 block text-xs text-text-muted">{detail}</small></span>
          <span aria-hidden="true" className="ml-auto text-highlight">→</span>
        </a>
      ))}
    </section>
  );
}

/** Each console page this account sees, and the guides that cover it. */
export function PageGuides({ rows, open, onToggle }: { rows: PageGuide[]; open: boolean; onToggle: (open: boolean) => void }) {
  return (
    <details open={open} onToggle={(event) => onToggle(event.currentTarget.open)} className="mb-8 rounded-md border border-border bg-surface">
      <summary className="cursor-pointer p-card font-semibold">Find the guide for a page</summary>
      <div className="overflow-x-auto px-card pb-card" tabIndex={0} role="region" aria-label="Pages and their guides">
        <table className="w-full text-sm">
          <caption className="sr-only">Pages and their guides</caption>
          <thead><tr className="border-b border-border text-left text-text-muted"><th scope="col" className="py-2 pr-4">Page</th><th scope="col" className="py-2">Guide</th></tr></thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.path} className="border-b border-border last:border-0">
                <td className="py-2 pr-4 font-semibold">{row.category} · {row.title}</td>
                <td className="py-2">{row.guides.length ? row.guides.map((guide, index) => (
                  <span key={guide.url}>{index > 0 && ', '}<a href={guide.url}>{guide.title}</a></span>
                )) : <span className="text-text-muted">Ask an administrator</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

/** One section of the library on the home page: its number, summary, overview link and first four topics. */
export function Category({ section, number }: { section: DocSection; number: string }) {
  return (
    <section className="library-category min-w-0 rounded-md border border-border bg-surface px-6 py-5" data-category={section.slug}>
      <div className="mb-4 flex items-center justify-between">
        <span aria-hidden="true" className="text-xs tabular-nums text-highlight">{number}</span>
        <span className="text-sm text-text-muted">{section.topics.length} topics</span>
      </div>
      <h2 className="mb-2 text-lg font-semibold">{section.title}</h2>
      <p className="mb-3 text-sm leading-relaxed text-text-muted">{section.summary}</p>
      <a className="mb-3 inline-block text-xs font-semibold no-underline" href={section.url}>Overview & all {section.topics.length} topics <span aria-hidden="true">→</span></a>
      <div className="border-t border-border pt-1">
        {section.topics.slice(0, 4).map((topic) => (
          <a key={topic.url} href={topic.url} className="flex items-center justify-between gap-4 py-2 text-sm text-text no-underline hover:text-highlight hover:underline">
            <span>{topic.title}</span><span aria-hidden="true" className="text-xs text-text-muted">↗</span>
          </a>
        ))}
      </div>
    </section>
  );
}

/** A small capitalised label above a rail list. */
export function RailLabel({ children }: { children: ReactNode }) {
  return <div className="mb-3 text-[.65rem] font-semibold tracking-widest text-text-muted">{children}</div>;
}

/** A link in the article's side rail; the current page is marked. */
export function RailLink({ href, current, children }: { href: string; current?: boolean; children: ReactNode }) {
  return (
    <a href={href} aria-current={current ? 'page' : undefined}
      className={cn('block px-2.5 py-1.5 text-xs leading-normal no-underline [overflow-wrap:anywhere] hover:bg-highlight-soft hover:text-highlight',
        current ? 'bg-highlight-soft text-highlight' : 'text-text-muted')}>{children}</a>
  );
}
