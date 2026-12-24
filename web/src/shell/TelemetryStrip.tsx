import { cn } from '@jpkell/ui';
import { useEffect, useState } from 'react';
import type { Meter } from '../api';

/** Two stacked bars per physical host (VRAM and GPU, or RAM and CPU), each linked to its graphs; streamed every 5 s. */
export function TelemetryStrip() {
  const [meters, setMeters] = useState<Meter[] | null>(null);
  useEffect(() => {
    const stream = new EventSource('/api/v1/strip/stream');
    const say = (okay: boolean, closed = false) =>
      document.dispatchEvent(new CustomEvent('suite:connection', { detail: { source: 'telemetry', okay, retrying: !closed, closed } }));
    stream.onmessage = (event) => {
      say(true);
      try { setMeters(JSON.parse(event.data as string) as Meter[]); } catch { /* a malformed frame is skipped */ }
    };
    stream.onerror = () => say(false, stream.readyState === EventSource.CLOSED);
    return () => stream.close();
  }, []);
  return (
    <div aria-label="Machine telemetry" aria-live="off" className="flex min-h-8 items-center gap-4 overflow-x-auto border-t border-border px-3 py-1 text-xs">
      {meters === null ? null : meters.length === 0 ? <span className="text-text-muted">Telemetry unavailable</span> : meters.map((meter) => (
        <a key={meter.href + meter.hostname} href={meter.href} className="flex items-center gap-2 text-text"
          title={`${meter.hostname} · ${meter.state}${meter.disabled_nodes.length ? ` · disabled: ${meter.disabled_nodes.join(', ')}` : ''}`}>
          <b className={cn('font-semibold', meter.state !== 'awake' && 'text-text-muted')}>{meter.hostname}</b>
          <span className="flex flex-col gap-0.5">
            <Bar label={meter.gpu ? 'VRAM' : 'RAM'} host={meter.hostname} value={meter.memory_percent} />
            <Bar label={meter.gpu ? 'GPU' : 'CPU'} host={meter.hostname} value={meter.load} />
          </span>
        </a>
      ))}
    </div>
  );
}

/** One small bar: the token colours from calm to warning as the value rises. */
function Bar({ label, host, value }: { label: string; host: string; value: number | null }) {
  const shown = Math.max(0, Math.min(100, value ?? 0));
  const tone = shown >= 90 ? 'bg-danger' : shown >= 70 ? 'bg-warning' : 'bg-highlight';
  return (
    <span className="flex items-center gap-1">
      <span className="w-8 text-text-muted">{label}</span>
      <span role="progressbar" aria-label={`${host} ${label}${label === 'GPU' || label === 'CPU' ? ' load' : ''}`} aria-valuenow={shown} aria-valuemin={0} aria-valuemax={100}
        className="relative h-1.5 w-16 overflow-hidden rounded-full bg-surface-sunken">
        <span className={cn('absolute inset-y-0 left-0 rounded-full', tone, WIDTHS[Math.round(shown / 5)])} />
      </span>
    </span>
  );
}

// Widths as classes, never inline styles (the strict policy allows no style attributes): 0–100 % in steps of 5.
const WIDTHS = ['w-0', 'w-[5%]', 'w-[10%]', 'w-[15%]', 'w-[20%]', 'w-[25%]', 'w-[30%]', 'w-[35%]', 'w-[40%]', 'w-[45%]', 'w-[50%]',
  'w-[55%]', 'w-[60%]', 'w-[65%]', 'w-[70%]', 'w-[75%]', 'w-[80%]', 'w-[85%]', 'w-[90%]', 'w-[95%]', 'w-full'];
