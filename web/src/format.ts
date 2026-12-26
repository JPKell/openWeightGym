/** How the Jinja pages' display filters wrote values (weightroom/display.py, weightroom/app.py), for the React pages. */

/** A count with thousands separators (`|count`), or a dash when there is none. */
export function count(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  const number = Number(value);
  return Number.isFinite(number) ? Math.trunc(number).toLocaleString('en-US') : '—';
}

/** A size in bytes as a person reads it (`|size`): MB, and GB from 1000 MB up; "missing" when there is no file. */
export function size(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return 'missing';
  return bytes >= 1000 * 2 ** 20 ? `${(bytes / 2 ** 30).toFixed(1)} GB` : `${(bytes / 2 ** 20).toFixed(0)} MB`;
}

/** A setting's value as it is typed into a box (`|shown`): text as it is, anything else as JSON. */
export function shown(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/** An epoch in seconds, or an ISO text, as ISO 8601 for `formatInstant`; null when there is none. */
export function isoOf(value: number | string | null | undefined): string | null {
  if (value === null || value === undefined || value === '') return null;
  return typeof value === 'number' ? new Date(value * 1000).toISOString() : value;
}

/** Observed memory in bytes, with binary units matching MiB telemetry (`|memory_size`): GiB from 1 GiB, else MiB. */
export function memory(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return 'unavailable';
  return bytes >= 2 ** 30 ? `${(bytes / 2 ** 30).toFixed(1)} GiB` : `${(bytes / 2 ** 20).toFixed(0)} MiB`;
}

/** Observed memory in MiB (`|memory_mib`). */
export const memoryMib = (mib: number | null | undefined) => memory(typeof mib === 'number' ? mib * 2 ** 20 : null);

/** A storage allocation (`|disk_size`): B, KiB, MiB or GiB with one decimal; "unavailable" when unknown. */
export function diskSize(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return 'unavailable';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
}
