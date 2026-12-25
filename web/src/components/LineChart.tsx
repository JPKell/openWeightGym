import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';

/**
 * A time series drawn as SVG: one line per series over evenly spaced steps, with the steps that have
 * no reading bridged rather than invented. A series with `heat` is coloured by its value, from the
 * palette's success colour at `heat[0]` to danger at `heat[1]`. Dragging across the plot zooms to
 * that span (`zoom` is the start and end as percentages of the whole range); arrow keys move the
 * readout, + and − zoom about its centre. Strict CSP allows it: no inline style attributes, only the
 * CSSOM through React and palette tokens through classes.
 */
export interface ChartLine { name: string; values: (number | null)[]; heat?: [number, number] | null; top?: number | null }

export interface LineChartProps {
  lines: ChartLine[];
  /** Seconds since the epoch: the first step, the range's end and the length of a step. */
  begin: number; end: number; step: number;
  unit: string;
  zoom: [number, number];
  onZoom: (zoom: [number, number]) => void;
  label: string;
  timeZone: string;
  clock12?: boolean;
  height?: number;
  /** Told when a drag starts and ends, so a refresh can wait. */
  onDragging?: (dragging: boolean) => void;
  /** A name for each step (calendar days, say): shown on the axis and in the readout instead of times. */
  labels?: string[];
  /** How a value is written, instead of `reading(value, unit)`. */
  format?: (value: number) => string;
}

const STROKES = ['stroke-highlight', 'stroke-info', 'stroke-success', 'stroke-warning', 'stroke-danger'];
const DASHES = [undefined, '6 3', '2 3'];
const LEFT = 52, RIGHT = 12, TOP = 8, BOTTOM = 24;

/** A reading with its unit: sizes to a tenth of a GB, the rest to whole numbers. */
export function reading(value: number | null | undefined, unit: string): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${unit === ' GB' ? value.toFixed(1) : Math.round(value)}${unit}`;
}

/** The value scale: from 0 to the largest known ceiling, or around the readings when no ceiling is known. */
export function valueRange(lines: ChartLine[]): [number, number] {
  const tops = lines.map((line) => line.top).filter((top): top is number => top != null && top > 0);
  if (tops.length) return [0, Math.max(...tops)];
  const values = lines.flatMap((line) => line.values).filter((value): value is number => value != null);
  if (!values.length) return [0, 1];
  const low = Math.min(...values), high = Math.max(...values);
  const pad = high === low ? Math.max(1, Math.abs(high) * 0.1) : (high - low) * 0.1;
  return [low - pad, high + pad];
}

/** The path through a series' readings, skipping the steps without one. */
export function linePath(values: (number | null)[], x: (index: number) => number, y: (value: number) => number): string {
  return values.flatMap((value, index) => value == null ? [] : [[x(index), y(value)]])
    .map(([px, py], index) => `${index ? 'L' : 'M'}${px.toFixed(1)} ${py.toFixed(1)}`).join(' ');
}

export function LineChart({ lines, begin, end, step, unit, zoom, onZoom, label, timeZone, clock12, height = 180, onDragging, labels, format }: LineChartProps) {
  const written = (value: number | null | undefined) => (format && value != null && Number.isFinite(value) ? format(value) : reading(value, unit));
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [point, setPoint] = useState<number | null>(null);
  const [drag, setDrag] = useState<[number, number] | null>(null);
  const id = useId().replace(/:/g, '');
  useEffect(() => {
    const element = box.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => entry && setWidth(Math.max(200, Math.round(entry.contentRect.width))));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const span = Math.max(end - begin, step || 1);
  const from = begin + span * zoom[0] / 100, to = begin + span * zoom[1] / 100;
  const plotWidth = width - LEFT - RIGHT, plotHeight = height - TOP - BOTTOM;
  const [low, high] = valueRange(lines);
  const xAt = (seconds: number) => LEFT + (seconds - from) / Math.max(to - from, 1e-9) * plotWidth;
  const x = (index: number) => xAt(begin + step * index);
  const y = (value: number) => TOP + (1 - (value - low) / Math.max(high - low, 1e-9)) * plotHeight;
  const steps = Math.max(0, ...lines.map((line) => line.values.length));
  const clock: Intl.DateTimeFormatOptions = clock12 ? { hour12: true } : { hourCycle: 'h23' };
  const tick = new Intl.DateTimeFormat(undefined, { timeZone, month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', ...clock });
  const full = new Intl.DateTimeFormat(undefined, { timeZone, dateStyle: 'medium', timeStyle: 'medium', ...clock });
  const utc = new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23' });
  const yTicks = [0, 1, 2, 3].map((n) => low + (high - low) * n / 3);
  const xTicks = [0, 1, 2, 3, 4].map((n) => from + (to - from) * n / 4);
  const indexAt = (px: number) => Math.max(0, Math.min(steps - 1, Math.round((from + (px - LEFT) / plotWidth * (to - from) - begin) / (step || 1))));
  const local = (event: PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return Math.max(LEFT, Math.min(width - RIGHT, (event.clientX - rect.left) * width / Math.max(rect.width, 1)));
  };
  const zoomTo = (a: number, b: number) => {
    const at = (px: number) => zoom[0] + (zoom[1] - zoom[0]) * (px - LEFT) / plotWidth;
    let [start, finish] = [at(Math.min(a, b)), at(Math.max(a, b))];
    if (finish - start < 1) [start, finish] = [Math.max(0, (start + finish) / 2 - 0.5), Math.min(100, (start + finish) / 2 + 0.5)];
    onZoom([Math.max(0, start), Math.min(100, finish)]);
  };
  const keyed = (event: KeyboardEvent<HTMLDivElement>) => {
    const middle = (zoom[0] + zoom[1]) / 2, half = (zoom[1] - zoom[0]) / 2;
    const first = Math.max(0, Math.ceil((from - begin) / (step || 1))), last = Math.min(steps - 1, Math.floor((to - begin) / (step || 1)));
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const move = event.key === 'ArrowRight' ? 1 : -1;
      setPoint((current) => Math.max(first, Math.min(last, current == null ? (move > 0 ? first : last) : current + move)));
    } else if (event.key === '+' || event.key === '=') {
      onZoom([Math.max(0, middle - Math.max(0.5, half / 2)), Math.min(100, middle + Math.max(0.5, half / 2))]);
    } else if (event.key === '-') {
      onZoom([Math.max(0, middle - half * 2), Math.min(100, middle + half * 2)]);
    } else if (event.key === 'Escape') {
      setPoint(null);
    } else return;
    event.preventDefault();
  };
  const shownPoint = point != null && point < steps ? point : null;
  const at = shownPoint == null ? null : (begin + step * shownPoint) * 1000;

  return (
    <div ref={box} className="relative min-w-0 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-focus" tabIndex={0}
      role="group" aria-roledescription="chart" aria-label={label} onKeyDown={keyed} onBlur={() => setPoint(null)}>
      {lines.length > 1 && (
        <ul className="mb-1 flex flex-wrap gap-3 text-xs text-text-muted" data-legend>
          {lines.map((line, index) => (
            <li key={line.name} className="flex items-center gap-1">
              <svg width="18" height="6" aria-hidden="true"><line x1="0" x2="18" y1="3" y2="3" strokeWidth="2" className={STROKES[index % STROKES.length]} strokeDasharray={DASHES[index % DASHES.length]} /></svg>
              {line.name}
            </li>
          ))}
        </ul>
      )}
      <svg viewBox={`0 0 ${width} ${height}`} width="100%" height={height} className="block touch-none select-none overflow-visible text-[10px]"
        data-zoom={`${zoom[0]},${zoom[1]}`} aria-hidden="true"
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture?.(event.pointerId);
          const px = local(event);
          setDrag([px, px]);
          onDragging?.(true);
        }}
        onPointerMove={(event) => {
          const px = local(event);
          if (drag) setDrag([drag[0], px]);
          setPoint(indexAt(px));
        }}
        onPointerUp={(event) => {
          if (drag && Math.abs(drag[1] - drag[0]) > 6) zoomTo(drag[0], local(event));
          setDrag(null);
          onDragging?.(false);
        }}
        onPointerCancel={() => { setDrag(null); onDragging?.(false); }}
        onPointerLeave={() => { if (!drag) setPoint(null); }}>
        <defs>
          <clipPath id={`${id}-plot`}><rect x={LEFT} y={TOP - 2} width={plotWidth} height={plotHeight + 4} /></clipPath>
          {lines.map((line, index) => line.heat && (
            <linearGradient key={index} id={`${id}-heat-${index}`} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1={y(line.heat[0])} y2={y(line.heat[1])} data-heat={line.heat.join(',')}>
              <stop offset="0" className="[stop-color:var(--color-success)]" />
              <stop offset="0.5" className="[stop-color:var(--color-warning)]" />
              <stop offset="1" className="[stop-color:var(--color-danger)]" />
            </linearGradient>
          ))}
        </defs>
        {yTicks.map((value) => (
          <g key={value}>
            <line x1={LEFT} x2={width - RIGHT} y1={y(value)} y2={y(value)} className="stroke-border" strokeWidth="1" />
            <text x={LEFT - 6} y={y(value)} dy="0.32em" textAnchor="end" className="fill-text-muted">{written(value)}</text>
          </g>
        ))}
        {xTicks.map((seconds, index) => (
          <text key={index} x={xAt(seconds)} y={height - 6} textAnchor={index === 0 ? 'start' : index === 4 ? 'end' : 'middle'} className="fill-text-muted">
            {labels ? labels[Math.max(0, Math.min(labels.length - 1, Math.round((seconds - begin) / (step || 1))))] : tick.format(seconds * 1000)}
          </text>
        ))}
        <g clipPath={`url(#${id}-plot)`}>
          {lines.map((line, index) => {
            const d = linePath(line.values, x, y);
            if (!d) return null;
            const paint = line.heat ? `url(#${id}-heat-${index})` : undefined;
            const known = line.values.flatMap((value, step) => value == null ? [] : [step]);
            const first = known[0] ?? 0, last = known[known.length - 1] ?? 0;
            return (
              <g key={line.name} data-series={line.name}>
                {lines.length === 1 && (
                  <path d={`${d} L${x(last).toFixed(1)} ${(TOP + plotHeight).toFixed(1)} L${x(first).toFixed(1)} ${(TOP + plotHeight).toFixed(1)} Z`}
                    fill={paint} fillOpacity="0.18" className={paint ? undefined : 'fill-highlight'} />
                )}
                <path d={d} fill="none" strokeWidth="1.5" stroke={paint} strokeDasharray={DASHES[index % DASHES.length]}
                  className={paint ? undefined : STROKES[index % STROKES.length]} data-line />
              </g>
            );
          })}
          {shownPoint != null && (
            <g data-readout-mark>
              <line x1={x(shownPoint)} x2={x(shownPoint)} y1={TOP} y2={TOP + plotHeight} className="stroke-text-muted" strokeDasharray="3 3" />
              {lines.map((line, index) => line.values[shownPoint] != null && (
                <circle key={index} cx={x(shownPoint)} cy={y(line.values[shownPoint] as number)} r="3" className="fill-surface-raised stroke-text" />
              ))}
            </g>
          )}
        </g>
        {drag && <rect x={Math.min(...drag)} y={TOP} width={Math.abs(drag[1] - drag[0])} height={plotHeight} className="fill-highlight" fillOpacity="0.15" data-selecting />}
      </svg>
      {at != null && shownPoint != null && (
        <div role="status" data-readout
          className="pointer-events-none absolute top-2 z-10 rounded-md border border-border bg-surface-raised px-2 py-1 text-xs shadow-sm"
          style={x(shownPoint) > width / 2 ? { right: `${Math.max(0, width - x(shownPoint) + 8)}px` } : { left: `${x(shownPoint) + 8}px` }}>
          {labels ? <div>{labels[shownPoint]}</div> : <><div>{full.format(at)}</div><div className="text-text-muted">{utc.format(at)} UTC</div></>}
          {lines.map((line) => <div key={line.name}>{line.name}: {written(line.values[shownPoint])}</div>)}
        </div>
      )}
    </div>
  );
}
