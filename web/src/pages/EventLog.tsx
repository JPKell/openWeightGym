import { ApiError } from '@jpkell/auth-client';
import { Alert, Button, PageHeader, Skeleton, StatTile } from '@jpkell/ui';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { shellQuery } from '../api';
import { ButtonLink, Pills } from '../components/links';
import { keepInAddress, setAddress, useAddress } from '../hooks/address';
import { usePolling } from '../hooks/polling';
import { choicesQuery, FILTERS, logQuery, type LogEvent } from './event-log/api';
import { BatchCard, EventTable, Inspector, Timeline, TraceList, type Opener } from './event-log/Evidence';
import { Filters } from './event-log/Filters';
import { copyText } from '../clipboard';

const href = (values: Record<string, string>) => {
  const query = new URLSearchParams(Object.entries(values).filter(([, value]) => value !== '')).toString();
  return `/log${query ? `?${query}` : ''}`;
};

/**
 * Event log (Logs → Event log): authorized events, a trace's chronological timeline and an inspector,
 * or the same result window as a one-line-per-event table. The view lives in the address, so a
 * bookmark or a `/log?…` link from another page opens it; the latest events refresh every five
 * seconds, and going back to older events stops the refresh so what is being read stays still.
 */
export function EventLog() {
  const search = useAddress();
  const params = new URLSearchParams(search);
  const queryClient = useQueryClient();
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const [held, setHeld] = useState(false);
  const holding = useRef<number | undefined>(undefined);
  const goingBack = params.has('before');
  const every = usePolling(5000, held || goingBack);
  const page = useQuery({ ...logQuery(search), placeholderData: keepPreviousData, refetchInterval: every, staleTime: 2000 });
  const choices = useQuery(choicesQuery);
  const [feedback, setFeedback] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [focusNext, setFocusNext] = useState<{ id: number; target: string } | null>(null);
  const data = page.data;
  const view = params.get('view') === 'table' ? 'table' : 'traces';

  // The selection the server chose (the first failure, else the newest event) stays chosen as new events arrive.
  useEffect(() => {
    if (!data?.selected || page.isPlaceholderData || params.get('selected')) return;
    const pinned = new URLSearchParams(search);
    pinned.set('selected', String(data.selected.id));
    queryClient.setQueryData(logQuery(`?${pinned}`).queryKey, data);
    keepInAddress({ selected: String(data.selected.id) });
  }, [data, page.isPlaceholderData, search]);

  // An event opened from the timeline or the table takes focus to the inspector; a trace, to its timeline.
  useEffect(() => {
    if (!focusNext || page.isPlaceholderData || data?.selected?.id !== focusNext.id || view !== 'traces') return;
    const target = document.getElementById(focusNext.target);
    setFocusNext(null);
    target?.focus({ preventScroll: true });
    if (matchMedia('(max-width: 850px)').matches) target?.scrollIntoView({ block: 'center' });
  }, [focusNext, data, page.isPlaceholderData, view]);

  const current = Object.fromEntries(params.entries());
  const link = useCallback((values: Record<string, string>) => ({ href: href(values), go: () => setAddress(values) }), []);
  const open: Opener = (event: LogEvent, focus) => {
    const values = { ...current, selected: String(event.id), view: '' };
    return { href: href(values), go: () => { setFocusNext({ id: event.id, target: focus }); setAddress(values); } };
  };
  const hold = () => {
    setHeld(true);
    window.clearTimeout(holding.current);
    holding.current = window.setTimeout(() => setHeld(false), 600);
  };
  const copyView = () => copyText(location.href).then(() => setFeedback('Copied.'),
    () => setFeedback('Clipboard unavailable. Select and copy the JSON or browser address.'));
  const filterKey = [...FILTERS, 'period', 'limit'].map((key) => params.get(key) ?? '').join('\u0000') + (data ? '' : '\u0000loading');
  const filtered = FILTERS.some((key) => params.get(key));
  const error = page.error instanceof ApiError || page.error instanceof Error ? page.error.message : '';

  return (
    <div data-log-page>
      <PageHeader title="Event log" />
      <Filters key={filterKey} params={params} page={data} choices={choices.data} preferences={preferences} link={link}
        apply={(values) => setAddress(values)} />
      {error && <div className="mt-4"><Alert tone="danger" title="The event log could not be loaded">{error}</Alert></div>}
      {!data && !error && <div className="mt-4"><Skeleton lines={8} /></div>}
      {data && (
        <div id="log" data-layout={view} data-selected={data.selected?.id ?? ''} className="mt-4">
          {data.batch && <BatchCard batch={data.batch} preferences={preferences} />}
          <div className="mb-4 flex flex-wrap justify-between gap-3 text-sm">
            <span>{goingBack ? 'Historical results · automatic refresh paused' : 'Latest matching activity · refreshes every 5 seconds'}</span>
            <span className="text-text-muted">Counts cover these {data.counts.events} events{data.counts.events === data.limit ? ' · result limit reached' : ''}</span>
          </div>
          <section aria-label="Loaded matching activity" className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div id="metric-events"><StatTile label="Recorded events" value={data.counts.events} unit="in this result window" /></div>
            <div id="metric-failed"><StatTile label="Failed events" value={data.counts.failed} tone="danger" /></div>
            <div id="metric-denied"><StatTile label="Denied events" value={data.counts.denied} tone="warning" /></div>
            <div id="metric-traces"><StatTile label="Distinct traces" value={data.counts.traces} /></div>
          </section>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-2">
              <Button onClick={copyView}>Copy view link</Button>
              <ButtonLink href={data.export.csv} download>Export shown CSV ↓</ButtonLink>
            </div>
            <div className="flex flex-wrap gap-2">
              {goingBack && <Button onClick={() => keepInAddress({ before: null, selected: null })}>Latest events</Button>}
              {data.older !== null && <Button onClick={() => keepInAddress({ before: String(data.older), selected: null })}>Older</Button>}
              <Button onClick={() => { setRefreshing(true); void page.refetch().finally(() => setRefreshing(false)); }} loading={refreshing}>Refresh now</Button>
            </div>
          </div>
          <div className="mb-3">
            <Pills label="Event log view" items={[
              { label: 'Trace workspace', ...link({ ...current, view: '' }), current: view === 'traces' },
              { label: 'Table', ...link({ ...current, view: 'table' }), current: view === 'table' },
            ]} />
          </div>
          {view === 'table' ? <EventTable page={data} open={open} preferences={preferences} hold={hold} /> : (
            <div className="grid items-start gap-5 md:grid-cols-[minmax(14rem,.8fr)_minmax(0,1.4fr)] xl:grid-cols-[minmax(15rem,.8fr)_minmax(20rem,1.5fr)_minmax(20rem,1fr)]">
              <TraceList page={data} open={open} filtered={filtered} />
              <Timeline page={data} open={open} preferences={preferences} />
              <aside aria-label="Selected event" className="min-w-0 md:col-span-2 xl:sticky xl:top-4 xl:col-span-1 xl:max-h-[calc(100vh-2rem)] xl:overflow-auto">
                <Inspector page={data} preferences={preferences} tell={setFeedback} />
              </aside>
            </div>
          )}
        </div>
      )}
      <div className="mt-6 flex flex-wrap items-start justify-between gap-6">
        <p id="log-feedback" role="status" aria-live="polite" className="mb-0 text-sm text-text-muted">{feedback}</p>
        <details className="max-w-[32rem] text-sm">
          <summary className="cursor-pointer font-semibold">About this evidence</summary>
          <p className="mt-2 text-text-muted">
            Counts and exports cover the latest matching events loaded here, up to the selected limit. Search covers retained event
            fields and details, excluding captured request and response bodies. A timeline links exact trace IDs and recorded
            batch/task references across filters, with up to 1,000 events. Other untraced events remain separate. Open the complete
            record for retained request content, subject to your permissions.
          </p>
        </details>
      </div>
    </div>
  );
}
