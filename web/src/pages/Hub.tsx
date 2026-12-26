import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Badge, Button, Card, Input, PageHeader, Skeleton } from '@jpkell/ui';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { ButtonLink, ViewLink } from '../components/links';
import { NativeSelect } from '../components/NativeSelect';
import { Table, Td, Tr } from '../components/Table';
import { size } from '../format';
import { setAddressParams, useAddress } from '../hooks/address';
import { DownloadActivity, EmptyState, SourceNavigation, type Sources } from './discovery/parts';

/** A repository a search found. */
type Repository = { repository: string; downloads: number; likes: number; made?: string };
/** A file of one repository, `here` naming the place that already holds it. */
type HubFile = { file: string; size: number; parts?: number; here?: string; decision_ready?: boolean };
/** What `GET /api/v1/hub` answers. */
export type HubAnswer = {
  words: string; kind: string; repository: string; sources: Sources;
  files: { repository: string; files: HubFile[]; places: { name: string; free: number }[] } | null;
  found: Repository[] | null; next_cursor: string;
  sort: { key: 'downloads' | 'likes' | 'createdAt'; direction: '1' | '-1'; description: string };
};

const KINDS = [{ value: '', label: 'All GGUFs' }, { value: 'rerank', label: 'Reranker' }, { value: 'classifier', label: 'Classifier' }];
const COLUMNS = [['downloads', 'Downloads'], ['likes', 'Likes'], ['createdAt', 'Created']] as const;
const failure = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);
const number = (value: number) => value.toLocaleString('en-US');

/**
 * Hugging Face (`/hub`): search GGUF repositories, or open one by `owner/name`, and bring its ticked files down into
 * model storage. The words, the model type, the order and the provider's page cursors are kept in the address, so a
 * result page can be bookmarked and Back goes to the page before. The downloads under way are shown below.
 */
export function Hub() {
  const params = new URLSearchParams(useAddress());
  const words = params.get('q') ?? '', kind = params.get('kind') ?? '', repository = params.get('repository') ?? '';
  const cursors = params.getAll('cursor');
  const client = useQueryClient();
  const asked = params.toString();
  const found = useQuery({
    queryKey: ['hub', asked], placeholderData: keepPreviousData,
    queryFn: () => apiFetch<HubAnswer>(`/api/v1/hub${asked ? `?${asked}` : ''}`),
  });
  const data = found.data;
  const [said, setSaid] = useState<{ text: string; failed?: boolean } | null>(null);
  const [typed, setTyped] = useState(words || repository);
  const [type, setType] = useState(kind);
  useEffect(() => { setTyped(words || repository); setType(kind); }, [words, repository, kind]);

  const go = (values: [string, string][]) => { setSaid(null); setAddressParams(new URLSearchParams(values.filter(([, value]) => value !== ''))); };
  const trail = (more: string[], sort = data?.sort.key ?? 'downloads', direction = data?.sort.direction ?? '-1'): [string, string][] =>
    [['kind', kind], ['q', words], ['sort', sort], ['direction', direction], ...more.map((one): [string, string] => ['cursor', one])];
  const href = (values: [string, string][]) => `/hub?${new URLSearchParams(values.filter(([, value]) => value !== ''))}`;

  const download = async (files: string[], place: string) => {
    if (!data?.files) return;
    try {
      const answer = await apiFetch<{ said: string }>('/api/v1/hub', { method: 'POST', json: { repository: data.files.repository, files, place } });
      setSaid({ text: answer.said });
      await client.invalidateQueries({ queryKey: ['hub'] });
      await client.invalidateQueries({ queryKey: ['downloads'] });
    } catch (error) {
      setSaid({ text: failure(error, 'The download could not be started. Try again.'), failed: true });
    }
  };

  const refused = found.error && failure(found.error, 'Hugging Face could not be searched. Try again.');
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Hugging Face" actions={data && <SourceNavigation active="hub" sources={data.sources} />} />
      <div id="hub-said" role="status" aria-live="polite">
        {said && <Alert tone={said.failed ? 'danger' : 'success'} title={said.text} />}
        {refused && <Alert tone="danger" title={refused} />}
      </div>
      <div id="hub-found" className="flex flex-col gap-4">
        <Card title="Find your next model">
          <p className="mb-3 text-sm text-text-muted">Search GGUF repositories by name, or open a repository directly with owner/name.</p>
          <form role="search" aria-label="Search Hugging Face" className="flex flex-wrap gap-2" onSubmit={(event) => {
            event.preventDefault();
            go([['q', typed.trim()], ['kind', type], ['sort', data?.sort.key ?? 'downloads'], ['direction', data?.sort.direction ?? '-1']]);
          }}>
            <input type="hidden" name="sort" value={data?.sort.key ?? 'downloads'} />
            <input type="hidden" name="direction" value={data?.sort.direction ?? '-1'} />
            <Input id="hub-query" name="q" className="min-w-0 flex-1" aria-label="what to look for" placeholder="Search models or enter owner/name"
              required value={typed} onChange={(event) => setTyped(event.target.value)} />
            <NativeSelect id="hub-kind" aria-label="Model type" value={type} choices={KINDS} onChange={(event) => setType(event.target.value)} />
            <Button type="submit" variant="primary">Search</Button>
          </form>
          {kind === 'rerank' && <p className="mt-2 text-sm text-text-muted">Some conversions lack a ranking tag. Choose All GGUFs if a model is missing.</p>}
        </Card>
        {!data && !found.error && <Skeleton className="h-40" aria-label="Searching Hugging Face…" />}
        {data?.files && <Files files={data.files} kind={kind} onDownload={download} />}
        {data?.found && (
          <Card title="Repositories" actions={<span className="text-sm text-text-muted">{data.sort.description} · 20 per page</span>}>
            <p className="mb-3 text-sm text-text-muted">Sort all matching models by downloads, likes or creation date. Downloads and likes show highest first; click Created again to reverse date order.</p>
            {data.found.length ? (
              <div className="overflow-x-auto">
                <table id="hub-results" aria-label="Repositories" className="w-full border-collapse text-sm">
                  <thead><tr className="border-b border-border text-left">
                    <th scope="col" className="px-2 py-2">Repository</th>
                    {COLUMNS.map(([key, label]) => {
                      const current = data.sort.key === key;
                      const direction = key === 'createdAt' && current && data.sort.direction === '-1' ? '1' : '-1';
                      return (
                        <th key={key} scope="col" className={`px-2 py-2 ${key === 'createdAt' ? '' : 'text-right'}`}
                          aria-sort={current ? (data.sort.direction === '1' ? 'ascending' : 'descending') : 'none'}>
                          <ViewLink href={href(trail([], key, direction))} go={() => go(trail([], key, direction))} className="text-inherit no-underline">
                            {label}{current && <span aria-hidden="true"> {data.sort.direction === '1' ? '▲' : '▼'}</span>}
                          </ViewLink>
                        </th>
                      );
                    })}
                  </tr></thead>
                  <tbody>
                    {data.found.map((one) => {
                      const open: [string, string][] = [...trail(cursors), ['repository', one.repository]];
                      return (
                        <tr key={one.repository} className="border-b border-border">
                          <td className="px-2 py-2 [overflow-wrap:anywhere]">
                            <ViewLink className="discovery-repository font-semibold" href={href(open)} go={() => go(open)}
                              aria-current={one.repository === repository ? 'true' : undefined}>{one.repository}</ViewLink>
                            <div className="mt-1 text-sm text-text-muted">GGUF · {one.repository.split('/')[0]}</div>
                          </td>
                          <td className="px-2 py-2 text-right tabular-nums">{number(one.downloads)}</td>
                          <td className="px-2 py-2 text-right tabular-nums">{number(one.likes)}</td>
                          <td className="whitespace-nowrap px-2 py-2 text-text-muted">{one.made || 'Unknown'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : <EmptyState title="Nothing found for those words.">Try a model family, publisher, or a shorter search. You can also enter an exact repository name.</EmptyState>}
            <nav aria-label="Result pages" className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm">
              {cursors.length ? <ViewLink href={href(trail(cursors.slice(0, -1)))} go={() => go(trail(cursors.slice(0, -1)))}>Previous</ViewLink> : <span />}
              <span className="text-text-muted">Page {cursors.length + 1} · {data.found.length} repositories</span>
              {data.next_cursor && !cursors.includes(data.next_cursor)
                ? <ViewLink href={href(trail([...cursors, data.next_cursor]))} go={() => go(trail([...cursors, data.next_cursor]))}>Next</ViewLink> : <span />}
            </nav>
          </Card>
        )}
        {data && !data.files && !data.found && !words && !refused && (
          <EmptyState title="A model library, ready to explore">Find a model family or paste a repository name. Choose the files you need and download them directly to model storage.</EmptyState>
        )}
      </div>
      <DownloadActivity />
    </div>
  );
}

/** One repository's files to tick, sortable by name or size, and the model-storage place to bring them into. */
function Files({ files, kind, onDownload }: { files: NonNullable<HubAnswer['files']>; kind: string; onDownload: (files: string[], place: string) => Promise<void> }) {
  const wanted = kind === 'classifier' ? 'classifier' : 'llm';
  const fallback = (files.places.find((one) => one.name === wanted) ?? files.places.find((one) => one.name === `storage_${wanted}`))?.name ?? files.places[0]?.name ?? '';
  const [place, setPlace] = useState(fallback);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [order, setOrder] = useState<'file' | '-file' | 'size' | '-size' | ''>('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { setTicked(new Set()); setPlace(fallback); }, [files.repository]); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = useMemo(() => [...files.files].sort((a, b) => {
    const sign = order.startsWith('-') ? -1 : 1;
    return order.endsWith('size') ? sign * (a.size - b.size) : order.endsWith('file') ? sign * a.file.localeCompare(b.file) : 0;
  }), [files.files, order]);
  const header = (key: 'file' | 'size', label: string) => (
    <button type="button" className="font-semibold" aria-label={`Sort by ${label.toLowerCase()}`}
      onClick={() => setOrder(order === key ? `-${key}` : key)}>{label}{order.endsWith(key) && <span aria-hidden="true"> {order.startsWith('-') ? '▼' : '▲'}</span>}</button>
  );
  return (
    <section id="hub-repository" aria-label={files.repository}>
      <Card title={files.repository} actions={<ButtonLink href={`https://huggingface.co/${files.repository}`} target="_blank" rel="noopener noreferrer">Model page ↗</ButtonLink>}>
        <p className="mb-3 text-sm text-text-muted">Select a file or quantization. Split weights download together as a complete set.</p>
        <form aria-label={`Download from ${files.repository}`} onSubmit={(event) => {
          event.preventDefault();
          setBusy(true);
          void onDownload([...ticked], place).finally(() => setBusy(false));
        }}>
          <Table id="hub-files" label="Repository files" head={['', header('file', 'File'), header('size', 'Size'), '']} empty="This repository has no supported model files.">
            {rows.map((row, index) => (
              <Tr key={row.file}>
                <Td><input id={`file-${index + 1}`} type="checkbox" name="file" value={row.file} disabled={Boolean(row.here)} checked={ticked.has(row.file)}
                  onChange={(event) => setTicked((was) => { const next = new Set(was); if (event.target.checked) next.add(row.file); else next.delete(row.file); return next; })} /></Td>
                <Td className="[overflow-wrap:anywhere]">
                  <label htmlFor={`file-${index + 1}`}>{row.file}</label>
                  {row.decision_ready && <> <Badge tone="success">Ready for llama.cpp</Badge></>}
                  {(row.parts ?? 1) > 1 && <small className="text-text-muted"> and the other {(row.parts ?? 1) - 1} of its {row.parts} parts</small>}
                </Td>
                <Td className="whitespace-nowrap">{size(row.size)}</Td>
                <Td>{row.here && <Badge tone="neutral">in {row.here}</Badge>}</Td>
              </Tr>
            ))}
          </Table>
          {files.places.length ? (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <label htmlFor="place" className="text-sm font-semibold">Download to model storage:</label>
              <NativeSelect id="place" name="place" value={place} onChange={(event) => setPlace(event.target.value)}
                choices={files.places.map((one) => ({ value: one.name, label: `${one.name}, ${size(one.free)} free` }))} />
              <Button type="submit" variant="primary" disabled={busy}>Download selected files</Button>
            </div>
          ) : (
            <div className="mt-3"><Alert tone="info" title="Downloads go into model storage.">
              <a href="/settings#model-files">Set a model storage folder</a> to download files.</Alert></div>
          )}
        </form>
      </Card>
    </section>
  );
}
