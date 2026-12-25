/** The Jinja `number(value, unit)` of benchmark_parts.html: fractions to four places, subsecond times exact, the rest compact. */
export function number(value: unknown, unit = ''): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  if (unit === 'fraction') return value.toFixed(4);
  if (unit === 's' && value > 0 && value < 1) return value < 0.001 ? '<0.001' : value.toFixed(3);
  let compact = value;
  let suffix = '';
  for (const next of ['K', 'M', 'B', 'T']) {
    if (Math.abs(compact) >= 999.95) { compact /= 1000; suffix = next; }
  }
  return compact.toFixed(1) + suffix;
}

/** A saved run as the Results page shows it (`benchmark_views.result_view`). */
export interface ResultRun {
  id: string; score: number | null; metrics: Record<string, number | null>; ended: string | null;
  version: number; latest_version?: number | null; rerun: string[]; settings_changed: boolean; context_size?: number | null;
  status_label?: string | null; colour?: string | null;
}

/** The Jinja `flags(run)`: † when the model's settings changed since the run, * when a rerun is recommended. */
export function Flags({ run }: { run: ResultRun | null | undefined }) {
  if (!run) return null;
  const rerun = run.rerun.join(', ');
  return (
    <>
      {run.settings_changed && (
        <span className="ml-0.5 text-warning" role="img" aria-label="Settings changed; saved result uses recorded configuration"
          title={`Settings changed. Saved result uses its recorded configuration${run.context_size ? `; configured context ${run.context_size}` : ''}. No automatic rerun.`}>†</span>
      )}
      {run.rerun.length > 0 && (
        <span className={`ml-0.5 ${run.latest_version != null && run.version !== run.latest_version ? 'text-danger' : 'text-info'}`} role="img"
          aria-label={`Rerun recommended: ${rerun}`} title={`Rerun recommended: ${rerun}`}
          data-flag={run.latest_version != null && run.version !== run.latest_version ? 'version' : 'environment'}>*</span>
      )}
    </>
  );
}
