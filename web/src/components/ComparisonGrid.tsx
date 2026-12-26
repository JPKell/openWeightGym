import { Button, Card, cn } from '@jpkell/ui';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { part, TITLES, type Line } from './comparison';

const keep = (store: string, key: string, value: unknown) => { try { localStorage.setItem(`${store}:${key}`, JSON.stringify(value)); } catch { /* storage blocked */ } };
const kept = (store: string, key: string): unknown => { try { return JSON.parse(localStorage.getItem(`${store}:${key}`) ?? 'null'); } catch { return null; } };
const asset = (id: string, kind: 'thumbnail' | 'content') => `/mirrorwall-api/assets/${encodeURIComponent(id)}/${kind}`;
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/**
 * The images of one image job in a grid with one zoom and one focus point for every image, so each
 * shows the same region; image size (remembered per browser under `store`), Lock position, Selected
 * only and a filter over the values the run varied act on the whole grid. `prefix` names every id, as
 * the Jinja `comparison_viewer` did. `run` names the open run: a new one clears the filter and picks.
 * `captions` orders the varied settings in each caption (the filter keeps `varied`'s order); `tools`
 * joins the zoom and size controls (Sampler comparison's Hide settings).
 */
export function ComparisonGrid({ prefix, store, run, varied, captions, lines, active, progress, title, help, before, tools: more }: {
  prefix: string; store: string; run: string; varied: string[]; captions?: string[]; lines: Line[]; active?: number | null;
  progress?: { stage?: string; step?: number } | null; title: ReactNode; help: ReactNode; before?: ReactNode; tools?: ReactNode;
}) {
  const named = captions ?? varied;
  const [zoom, setZoomValue] = useState(1);
  const [focus, setFocusValue] = useState({ x: 50, y: 50 });
  const [lock, setLock] = useState(false);
  const [only, setOnly] = useState(false);
  const [size, setSizeValue] = useState(() => { const value = Number(kept(store, 'size')); return value >= 80 && value <= 800 ? value : 180; });
  const [open, setOpen] = useState(false);
  const [hidden, setHidden] = useState<Record<string, string[]>>({});  // the values ticked off, per varied setting
  const [picked, setPicked] = useState<number[]>([]);
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => { setHidden({}); setPicked([]); setOpen(false); }, [run]);

  const setZoom = (value: number) => setZoomValue(clamp(value, 1, 8));
  const setFocus = (x: number, y: number) => setFocusValue({ x: clamp(x, 0, 100), y: clamp(y, 0, 100) });
  const setSize = (value: number) => { setSizeValue(value); keep(store, 'size', value); };

  // Ctrl + wheel zooms (the listener must not be passive to keep the page from scrolling); plain scrolling still scrolls.
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  useEffect(() => {
    const node = grid.current;
    if (!node) return undefined;
    const wheel = (event: WheelEvent) => {
      if (!(event.target as Element).closest('.cg-frame') || !event.ctrlKey) return;
      event.preventDefault();
      setZoom(zoomRef.current + (event.deltaY < 0 ? 0.5 : -0.5));
    };
    node.addEventListener('wheel', wheel, { passive: false });
    return () => node.removeEventListener('wheel', wheel);
  }, []);

  const values = (row: Line) => Object.fromEntries(varied.map((key) => [key, String(row[key] ?? '')]));
  const offered = useMemo(() => Object.fromEntries(varied.map((key) => [key, [...new Set(lines.map((row) => String(row[key] ?? '')))]])), [varied, lines]);
  const shownLine = (row: Line) => !(only && !picked.includes(row.line)) && varied.every((key) => !(hidden[key] ?? []).includes(values(row)[key]));
  const visible = lines.filter(shownLine).length;
  const toggle = (key: string, value: string, on: boolean) => setHidden((now) => ({
    ...now, [key]: on ? (now[key] ?? []).filter((one) => one !== value) : [...(now[key] ?? []), value],
  }));

  const point = (event: PointerEvent<HTMLDivElement>) => {
    const frame = (event.target as Element).closest('.cg-frame');
    if (!frame || zoom <= 1) return;
    const box = frame.getBoundingClientRect();
    setFocus((event.clientX - box.left) / box.width * 100, (event.clientY - box.top) / box.height * 100);
  };
  const keys = (event: KeyboardEvent<HTMLDivElement>, line: number) => {
    const moves: Record<string, [number, number]> = { ArrowLeft: [-5, 0], ArrowRight: [5, 0], ArrowUp: [0, -5], ArrowDown: [0, 5] };
    if (moves[event.key]) {
      event.preventDefault();
      if (zoom === 1) setZoom(2);
      setFocus(focus.x + moves[event.key][0], focus.y + moves[event.key][1]);
    } else if (event.key === '+' || event.key === '=') { event.preventDefault(); setZoom(zoom + 0.5); }
    else if (event.key === '-') { event.preventDefault(); setZoom(zoom - 0.5); }
    else if (event.key === ' ' || event.key === 'Enter') { event.preventDefault(); pick(line, !picked.includes(line)); }
  };
  const pick = (line: number, on: boolean) => setPicked((now) => (on ? [...now, line] : now.filter((one) => one !== line)));
  const aspect = lines.find((row) => row.state === 'done' && row.width && row.height);
  const style = {
    '--cg-zoom': zoom, '--cg-x': `${focus.x}%`, '--cg-y': `${focus.y}%`, '--cg-tile': `${size}px`,
    ...(aspect ? { '--cg-aspect': `${aspect.width} / ${aspect.height}` } : {}),
  } as CSSProperties;
  const tools = (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm font-normal">
      <label htmlFor={`${prefix}-zoom`} className="text-sm">Zoom <output id={`${prefix}-zoom-value`} htmlFor={`${prefix}-zoom`}>{zoom}×</output></label>
      <input id={`${prefix}-zoom`} type="range" className="w-36 accent-highlight" min={1} max={8} step={0.5} value={zoom} onChange={(event) => setZoom(Number(event.target.value))} />
      <label className="flex items-center gap-1.5" title="Keep the zoomed region still while the pointer moves; click an image to move it">
        <input id={`${prefix}-lock`} type="checkbox" className="size-4 accent-highlight" checked={lock} onChange={(event) => setLock(event.target.checked)} />Lock position
      </label>
      <label className="flex items-center gap-1.5">
        <input id={`${prefix}-selected-only`} type="checkbox" className="size-4 accent-highlight" checked={only} onChange={(event) => setOnly(event.target.checked)} />Selected only
      </label>
      <Button id={`${prefix}-filter-toggle`} variant="secondary" aria-expanded={open} aria-controls={`${prefix}-filter`} disabled={!lines.length || !varied.length}
        onClick={() => setOpen(!open)}>{visible < lines.length && !only ? `Filter · ${visible}/${lines.length}` : 'Filter'}</Button>
      <label htmlFor={`${prefix}-size`} className="text-sm">Image size <output id={`${prefix}-size-value`} htmlFor={`${prefix}-size`}>{size} px</output></label>
      <input id={`${prefix}-size`} type="range" className="w-40 accent-highlight" min={80} max={800} step={10} value={size} onChange={(event) => setSize(Number(event.target.value))} />
      {more}
    </div>
  );

  return (
    <section aria-labelledby={`${prefix}-viewer-title`} className="min-w-0">
      <Card title={<span id={`${prefix}-viewer-title`}>{title}</span>} actions={tools}>
        {before}
        <p id={`${prefix}-viewer-help`} className="mb-3 text-sm text-text-muted">
          {help} With zoom above 1×, point at any image, or focus one and use the arrow keys: every image shows the same region.
          Lock position keeps that region still; click an image to move it. Tick the box under an image to select it, then Selected only shows just those.
        </p>
        <div id={`${prefix}-filter`} hidden={!open} className="mb-3 rounded-md border border-border px-3 py-2.5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <span id={`${prefix}-filter-count`} aria-live="polite" className="text-sm text-text-muted">
              {lines.length ? `Showing ${visible} of ${lines.length} image${lines.length === 1 ? '' : 's'}` : ''}
            </span>
            <button type="button" id={`${prefix}-filter-reset`} className="text-sm text-highlight" onClick={() => setHidden({})}>Show all</button>
          </div>
          <div id={`${prefix}-filter-groups`}>
            {varied.map((key) => (
              <fieldset key={key} data-axis={key} className="mb-2 last:mb-0">
                <legend className="mb-1 flex items-center gap-2 text-sm font-semibold">
                  <span>{(TITLES[key] ?? key) + ' in this run'}</span>
                  <button type="button" className="text-highlight" data-cg-filter-all={key} onClick={() => setHidden((now) => ({ ...now, [key]: [] }))}>All</button>
                  <button type="button" className="text-highlight" data-cg-filter-none={key} onClick={() => setHidden((now) => ({ ...now, [key]: offered[key] }))}>None</button>
                </legend>
                <div id={`${prefix}-filter-${key}s`} className="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-x-3 gap-y-1">
                  {offered[key].map((value) => (
                    <label key={value} className="flex items-center gap-1.5 font-mono text-sm [overflow-wrap:anywhere]">
                      <input type="checkbox" className="size-4 accent-highlight" name={`${prefix}-filter-${key}`} value={value}
                        checked={!(hidden[key] ?? []).includes(value)} onChange={(event) => toggle(key, value, event.target.checked)} />
                      <span className="form-check-label">{part(key, value)}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
            ))}
          </div>
        </div>
        <div id={`${prefix}-grid`} ref={grid} aria-live="off" data-locked={String(lock)} style={style}
          className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,var(--cg-tile,180px)),1fr))] content-start gap-2.5 overflow-auto min-[1000px]:max-h-[calc(100vh-170px)]"
          onPointerMove={(event) => { if (!lock) point(event); }} onClick={(event) => { if (lock) point(event as unknown as PointerEvent<HTMLDivElement>); }}>
          {lines.map((row) => {
            const label = named.map((key) => part(key, row[key] ?? '—')).join(' · ') || `image ${row.line + 1}`;
            const state = row.state === 'waiting' && row.line === active ? 'running' : row.state;
            const done = row.state === 'done' && row.asset_id;
            const isPicked = picked.includes(row.line);
            const detail = [
              !varied.includes('seed') && `seed ${row.seed ?? '—'}`, !varied.includes('steps') && row.steps != null && `${row.steps} steps`,
              !varied.includes('cfg_scale') && row.cfg_scale != null && `CFG ${row.cfg_scale}`,
              !varied.includes('guidance') && row.guidance != null && `guidance ${row.guidance}`].filter(Boolean).join(' · ');
            const placeholder = state === 'failed' ? (row.error || 'Failed') : state === 'deleted' ? 'Image deleted'
              : state === 'running' ? (progress?.stage === 'queued' ? 'Waiting for the GPU' : 'Generating' + (progress?.step ? ` · step ${progress.step}` : '')) : 'Waiting';
            return (
              <figure key={row.line} className="cg-tile m-0 min-w-0" data-state={state} data-line={row.line} data-picked={isPicked ? '' : undefined} hidden={!shownLine(row)}>
                <div tabIndex={0} role="img" onKeyDown={(event) => keys(event, row.line)}
                  aria-label={label + (state === 'failed' ? ', failed' : state === 'deleted' ? ', image deleted' : state === 'done' ? '' : ', not finished')}
                  className={cn('cg-frame relative aspect-[var(--cg-aspect,1)] overflow-hidden rounded-md border bg-surface-sunken focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus',
                    lock ? 'cursor-pointer' : 'cursor-crosshair', state === 'running' ? 'border-highlight' : state === 'failed' ? 'border-danger' : 'border-border',
                    isPicked && 'ring-2 ring-highlight')}>
                  {done ? (
                    <img src={asset(row.asset_id!, zoom > 1 ? 'content' : 'thumbnail')} alt={label + (varied.includes('seed') ? '' : `, seed ${row.seed}`)} draggable={false}
                      className="absolute inset-0 size-full select-none object-contain [transform-origin:var(--cg-x,50%)_var(--cg-y,50%)] [transform:scale(var(--cg-zoom,1))]" />
                  ) : (
                    <span data-placeholder className={cn('absolute inset-0 grid place-items-center p-2 text-center text-xs', state === 'failed' ? 'text-danger' : 'text-text-muted')}>{placeholder}</span>
                  )}
                </div>
                <figcaption className="mt-1 text-xs [overflow-wrap:anywhere]">
                  <label className="flex items-start gap-1.5">
                    <input type="checkbox" className="mt-0.5 size-4 accent-highlight" data-pick aria-label={`Select ${label}`} checked={isPicked}
                      onChange={(event) => pick(row.line, event.target.checked)} />
                    <span data-caption className="font-mono">
                      {named.length ? named.map((key, index) => (
                        <span key={key}>{index ? ' · ' : ''}{index ? <span data-axis={key}>{part(key, row[key] ?? '—')}</span> : <strong data-axis={key}>{part(key, row[key] ?? '—')}</strong>}</span>
                      )) : label}
                    </span>
                  </label>
                  <span data-detail className="block text-text-muted">{detail}</span>
                </figcaption>
              </figure>
            );
          })}
        </div>
      </Card>
    </section>
  );
}
