import { Card } from '@jpkell/ui';
import type { ReactNode } from 'react';
import { Downloads } from '../../components/Downloads';
import { ButtonLink, Pills } from '../../components/links';

/** Which model sources Platform services offer now. */
export type Sources = { hub: boolean; civitai: boolean };

/**
 * The Jinja `source_navigation`: Hugging Face and Civitai as pills, each only while Platform services offer it.
 * Each is its own page, so a pill is an ordinary link.
 */
export function SourceNavigation({ active, sources }: { active: 'hub' | 'civitai'; sources: Sources }) {
  const items = [
    ...(sources.hub ? [{ label: 'Hugging Face', href: '/hub', current: active === 'hub', go: () => location.assign('/hub') }] : []),
    ...(sources.civitai ? [{ label: 'Civitai', href: '/civitai', current: active === 'civitai', go: () => location.assign('/civitai') }] : []),
  ];
  return items.length ? <Pills label="Model sources" items={items} /> : null;
}

/** The Jinja `empty_state`: a title and a line saying what to do. */
export function EmptyState({ title, children, id }: { title: string; children: ReactNode; id?: string }) {
  return (
    <div id={id} className="flex flex-col items-center gap-1 rounded border border-dashed border-border px-4 py-10 text-center">
      <p className="font-semibold" data-empty-title="">{title}</p>
      <p className="text-text-muted" data-empty-description="">{children}</p>
    </div>
  );
}

/** The Jinja `download_queue`: the downloads under way, which go on while browsing, and a way to Files. */
export function DownloadActivity() {
  return (
    <Card title="Download activity" actions={<ButtonLink href="/files">Open Files</ButtonLink>}>
      <p className="mb-3 text-sm text-text-muted">Transfers continue while you browse. Manage downloaded files in model storage.</p>
      <Downloads />
      <p className="text-sm text-text-muted">Downloads go to model storage. Files are checked before they become available.</p>
    </Card>
  );
}
