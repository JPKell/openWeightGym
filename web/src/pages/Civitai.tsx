import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Button, Card, Input, PageHeader } from '@jpkell/ui';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { ButtonLink, ViewLink } from '../components/links';
import { More } from './settings/SettingField';
import { keepInAddress, useAddressState } from '../hooks/address';
import { DownloadActivity, EmptyState, SourceNavigation, type Sources } from './discovery/parts';

/** What `GET /api/v1/civitai` answers: the filter choices, and whether this account may change image preview settings. */
type Choices = { sources: Sources; types: [string, string][]; base_groups: [string, string[]][]; settings: boolean };
/** A model version a Civitai search found. */
type Version = { name: string; repository: string; kind?: string; base_model?: string; url?: string; preview?: string; trigger_words?: string[] };
type Page = { rows: Version[]; next: string };
type CivitaiFile = { file: string; size: number };

const PER_PAGE = 12;
const FORMATS = [{ value: '', label: 'All supported formats' }, { value: '.gguf', label: 'GGUF' }, { value: '.safetensors', label: 'Safetensors' }, { value: '.pth', label: 'PTH upscaler' }];
const PLACES: [string, string][] = [['image', 'Image models'], ['encoders', 'Text encoders']];
const failure = (error: unknown) => (error instanceof ApiError || error instanceof Incomplete ? error.message : 'Discovery is unavailable. Please retry.');

/** A search answer that is missing what each result needs. */
class Incomplete extends Error {}

/** An HTTPS link from provider metadata, which is untrusted; anything else is no link. */
export function sourceLink(url: string | undefined): string {
  try { const link = new URL(url ?? ''); return link.protocol === 'https:' ? link.href : ''; } catch { return ''; }
}

/** Split what one provider page found into pages of at most twelve versions; the last carries the next cursor. */
export function pagesOf(found: Version[], kind: string, base: string, next: string, cursor: string): Page[] {
  const rows = found.filter((one) => (!kind || one.kind === kind) && (!base || one.base_model === base));
  const pages: Page[] = [];
  for (let start = 0; start < rows.length; start += PER_PAGE) pages.push({ rows: rows.slice(start, start + PER_PAGE), next: '' });
  if (!pages.length) pages.push({ rows: [], next: '' });
  pages[pages.length - 1].next = next && next !== cursor ? next : '';
  return pages;
}

/**
 * Civitai (`/civitai`): discover image and video model versions (checkpoints, LoRAs, upscalers), choose a verified
 * file and bring it into model storage. The search, model type, base model and file format are kept in the address,
 * and a bookmark searches again (QA-059). A provider page can hold several versions per model; each page shown here
 * holds at most twelve.
 */
export function Civitai() {
  const choices = useQuery({ queryKey: ['civitai-choices'], queryFn: () => apiFetch<Choices>('/api/v1/civitai') });
  const [query] = useAddressState('q', '');
  const [kind] = useAddressState('kind', '');
  const [base] = useAddressState('base', '');
  const [format] = useAddressState('format', '');
  const [typed, setTyped] = useState(query);
  const [pages, setPages] = useState<Page[]>([]);
  const [current, setCurrent] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [success, setSuccess] = useState('');
  const [status, setStatus] = useState('Search to discover model versions');
  const [extra, setExtra] = useState<{ kinds: string[]; bases: string[] }>({ kinds: [], bases: [] });
  const ticket = useRef(0);

  const load = async (words: string, cursor: string, reset: boolean, filters = { kind, base }) => {
    const mine = ++ticket.current;
    setBusy(true); setMessage(''); setStatus('Searching Civitai…');
    if (reset) setPages([]);
    try {
      const params = new URLSearchParams({ q: words, paged: '1', cursor, kind: filters.kind, base: filters.base });
      const value = await apiFetch<{ found: Version[]; next_cursor?: string }>(`/mirrorwall-discovery?${params}`);
      if (mine !== ticket.current) return;
      if (!Array.isArray(value.found) || value.found.some((one) => !one || typeof one.name !== 'string' || typeof one.repository !== 'string' || !one.repository.startsWith('civitai/'))) {
        throw new Incomplete('Civitai returned incomplete model data. Please retry the search.');
      }
      // Model types and base models are offered as results bring them.
      setExtra((was) => ({
        kinds: [...new Set([...was.kinds, ...value.found.map((one) => one.kind ?? '').filter(Boolean)])],
        bases: [...new Set([...was.bases, ...value.found.map((one) => one.base_model ?? '').filter(Boolean)])],
      }));
      const added = pagesOf(value.found, filters.kind, filters.base, value.next_cursor ?? '', cursor);
      setPages((was) => { setCurrent(reset ? 0 : was.length); return reset ? added : [...was, ...added]; });
    } catch (error) {
      if (mine !== ticket.current) return;
      if (reset) { setPages([]); setCurrent(0); }
      setStatus('Search failed. Please retry.');
      setMessage(failure(error));
      setBusy(false);
      return;
    }
    if (mine === ticket.current) setBusy(false);
  };
  useEffect(() => { if (query) void load(query, '', true); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const page = pages[current];
  useEffect(() => {
    if (page) setStatus(`${page.rows.length} model version${page.rows.length === 1 ? '' : 's'} on this page`);
  }, [page]);
  const filter = (name: 'kind' | 'base', value: string) => {
    keepInAddress({ [name]: value || null });
    if (query) void load(query, '', true, { kind: name === 'kind' ? value : kind, base: name === 'base' ? value : base });
  };
  const known = choices.data;
  const typeChoices = [...(known?.types ?? []), ...[...extra.kinds, kind].filter((one) => one && !(known?.types ?? []).some(([value]) => value === one)).map((one): [string, string] => [one, one])];
  const listedBases = new Set((known?.base_groups ?? []).flatMap(([, bases]) => bases));
  const otherBases = [...new Set([...extra.bases, base])].filter((one) => one && one !== 'Other' && !listedBases.has(one));

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Civitai" actions={known && <SourceNavigation active="civitai" sources={known.sources} />} />
      {message && <div id="mw-message"><Alert tone="danger" title={message} /></div>}
      {success && <div id="mw-success" role="status"><Alert tone="success" title={success} /></div>}
      <Card title="Discover image and video models">
        <p className="mb-3 text-sm text-text-muted">Explore checkpoints, LoRAs and upscalers. Find the right base model, then choose a verified file.</p>
        <form id="mw-search" role="search" aria-label="Search Civitai" className="flex flex-wrap gap-2" onSubmit={(event) => {
          event.preventDefault();
          const words = typed.trim();
          keepInAddress({ q: words || null });
          if (words) void load(words, '', true);
        }}>
          <Input id="mw-q" className="min-w-0 flex-1" aria-label="Search Civitai" placeholder="Search models or styles" required maxLength={200}
            value={typed} onChange={(event) => setTyped(event.target.value)} />
          <Button type="submit" variant="primary" disabled={busy}>Search</Button>
        </form>
      </Card>
      <div className="grid items-start gap-4 lg:grid-cols-[280px_minmax(0,1fr)]">
        <aside className="flex flex-col gap-3">
          <Card title="Refine discovery">
            <div className="flex flex-col gap-3">
              <label className="flex flex-col gap-1 text-sm font-semibold">Model type
                <select id="mw-type" value={kind} onChange={(event) => filter('kind', event.target.value)} className="rounded border border-border bg-surface px-2 py-1.5 font-normal">
                  <option value="">All types</option>
                  {typeChoices.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-sm font-semibold">Base model
                <select id="mw-base" value={base} onChange={(event) => filter('base', event.target.value)} className="rounded border border-border bg-surface px-2 py-1.5 font-normal">
                  <option value="">All base models</option>
                  {(known?.base_groups ?? []).map(([family, bases]) => (
                    <optgroup key={family} label={family}>{bases.map((one) => <option key={one} value={one}>{one}</option>)}</optgroup>
                  ))}
                  <option value="Other">Other</option>
                  {otherBases.map((one) => <option key={one} value={one}>{one}</option>)}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-sm font-semibold">File format
                <select id="mw-format" value={format} onChange={(event) => keepInAddress({ format: event.target.value || null })} className="rounded border border-border bg-surface px-2 py-1.5 font-normal">
                  {FORMATS.map((one) => <option key={one.value} value={one.value}>{one.label}</option>)}
                </select>
                <span className="font-normal text-text-muted">Applies when choosing files.</span>
              </label>
              <div className="flex flex-col gap-1 border-t border-border pt-3 text-sm">
                <a href="/account/workspace#civitai-previews">My preview preferences</a>
                {known?.settings && <a href="/settings/image">Image preview settings</a>}
              </div>
            </div>
          </Card>
          <More summary="Before you download"><p>Check compatibility, base model and license terms on the source page. Downloading a file does not qualify it for a workflow.</p></More>
        </aside>
        <section aria-label="Model results" className="flex min-w-0 flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-text-muted">
            <p id="mw-status" role="status">{status}</p><span>Most downloaded first</span>
          </div>
          {!page?.rows.length && (
            busy ? <EmptyState id="mw-empty" title="Searching Civitai…">Finding model versions that match your search.</EmptyState>
              : status === 'Search failed. Please retry.' ? <EmptyState id="mw-empty" title="Search could not be completed">Please retry your search. Your filters are ready.</EmptyState>
                : page ? <EmptyState id="mw-empty" title="No matching model versions">Try another search or broaden the model type and base model filters.</EmptyState>
                  : <EmptyState id="mw-empty" title="Find your next creative direction">Search for a model or style. Each result includes its base model, source page and available files.</EmptyState>
          )}
          <div id="mw-found" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-busy={busy}>
            {page?.rows.map((one) => <ModelCard key={one.repository} model={one} format={format} onStarted={() => setSuccess('Download started. Progress appears below and on Files.')} onFailed={setMessage} />)}
          </div>
          {pages.length > 0 && (
            <nav id="mw-paging" aria-label="Model result pages" className="flex flex-wrap items-center justify-between gap-2 text-sm">
              {current > 0 ? <ViewLink href="#previous" aria-disabled={busy} go={() => { if (!busy) setCurrent(current - 1); }}>Previous</ViewLink> : <span />}
              <span id="mw-page-label" className="text-text-muted">Page {current + 1} · Up to {PER_PAGE} versions per page</span>
              {page && (current < pages.length - 1 || page.next)
                ? <ViewLink href="#next" aria-disabled={busy} go={() => { if (busy) return; if (current < pages.length - 1) setCurrent(current + 1); else void load(query, page.next, false); }}>Next</ViewLink>
                : <span />}
            </nav>
          )}
        </section>
      </div>
      <DownloadActivity />
    </div>
  );
}

/** One model version: its preview, type and base model, source page, and its files to choose from on demand. */
function ModelCard({ model, format, onStarted, onFailed }: { model: Version; format: string; onStarted: () => void; onFailed: (message: string) => void }) {
  const [files, setFiles] = useState<{ files: CivitaiFile[]; places: { name: string }[] } | null>(null);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState('');
  const [picture, setPicture] = useState(Boolean(model.preview));
  const link = sourceLink(model.url);
  const places = files ? PLACES.flatMap(([kind, label]) => {
    const row = files.places.find((one) => one.name === kind) ?? files.places.find((one) => one.name === `storage_${kind}`);
    return row ? [{ value: row.name, label }] : [];
  }) : [];
  const [place, setPlace] = useState('');
  const choose = async () => {
    if (open) { setOpen(false); return; }
    setLoading(true);
    try {
      const value = await apiFetch<{ files: CivitaiFile[]; places: { name: string }[] }>(`/mirrorwall-discovery?repository=${encodeURIComponent(model.repository)}`);
      setFiles(value); setOpen(true);
    } catch (error) { onFailed(failure(error)); } finally { setLoading(false); }
  };
  const start = async (file: string) => {
    setSending(file);
    try {
      await apiFetch('/mirrorwall-discovery', { method: 'POST', json: { repository: model.repository, files: [file], place: place || places[0]?.value } });
      onStarted();
    } catch (error) { onFailed(failure(error)); } finally { setSending(''); }
  };
  const shown = (files?.files ?? []).filter((one) => !format || one.file.toLowerCase().endsWith(format));
  return (
    <article className="discovery-model flex flex-col overflow-hidden rounded border border-border bg-surface" aria-label={model.name || 'Unnamed model version'}>
      {picture && model.preview
        ? <img className="aspect-[4/3] w-full object-cover" src={model.preview} alt={model.name} referrerPolicy="no-referrer" loading="lazy" onError={() => setPicture(false)} />
        : <div className="aspect-[4/3] w-full bg-surface-sunken" aria-hidden="true" data-model-placeholder="" />}
      <div className="flex flex-1 flex-col gap-2 p-3">
        <h3 className="font-semibold [overflow-wrap:anywhere]">{model.name || 'Unnamed model version'}</h3>
        <p className="text-sm text-text-muted" data-model-meta="">{`${model.kind || 'Type unavailable'} · ${model.base_model || 'Base model unavailable'}`}</p>
        {Boolean(model.trigger_words?.length) && <p className="text-sm">Trigger words: {model.trigger_words?.join(', ')}</p>}
        <div className="mt-auto flex flex-wrap gap-2">
          {link && <ButtonLink href={link} target="_blank" rel="noopener noreferrer">Model page</ButtonLink>}
          <Button type="button" variant="primary" aria-expanded={open} disabled={loading} onClick={() => void choose()}>{loading ? 'Loading…' : 'Choose file'}</Button>
        </div>
        {open && files && (
          <div className="mt-2 flex flex-col gap-2 border-t border-border pt-3" data-model-files="">
            {!shown.length ? <p className="text-sm text-text-muted">No supported file with a SHA-256 checksum is available for this format.</p> : (
              <>
                <label className="flex flex-col gap-1 text-sm">Download destination
                  <select aria-label="Download destination" value={place || places[0]?.value || ''} onChange={(event) => setPlace(event.target.value)}
                    className="rounded border border-border bg-surface px-2 py-1">
                    {places.map((one) => <option key={one.value} value={one.value}>{one.label}</option>)}
                  </select>
                </label>
                <p className="text-sm text-text-muted">{places.length ? 'Downloads go into model storage. Files are verified before use.'
                  : 'Downloads go into model storage. Set a model storage folder in Settings → Model file locations to download files.'}</p>
                {shown.map((one) => (
                  <Button key={one.file} type="button" variant="secondary" className="w-full break-all" disabled={!places.length || sending === one.file}
                    onClick={() => void start(one.file)}>{`${one.file} · ${(one.size / 2 ** 30).toFixed(2)} GiB`}</Button>
                ))}
              </>
            )}
          </div>
        )}
      </div>
    </article>
  );
}
