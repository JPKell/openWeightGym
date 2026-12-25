/**
 * Recorded instants stay UTC; they are shown in the account's zone, clock and date style (My account →
 * Workspace), as `window.suiteFormatTime` in weightroom/static/console.js shows them on the Jinja pages.
 */
export interface TimePreferences { timezone?: string | null; clock?: string | null; date_format?: string | null }

const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The account's zone, or the device's when it is unset, "device" or not one the browser knows. */
export function zoneOf(preferences: TimePreferences = {}): string {
  const chosen = preferences.timezone;
  if (!chosen || chosen === 'device') return deviceZone();
  try {
    return new Intl.DateTimeFormat(undefined, { timeZone: chosen }).resolvedOptions().timeZone;
  } catch {
    return deviceZone();
  }
}

const clock = (preferences: TimePreferences): Intl.DateTimeFormatOptions =>
  preferences.clock === '12' ? { hour12: true } : { hourCycle: 'h23' };

/** The zone's offset at that instant as "UTC−7" or "UTC+5:30": abbreviations such as MST or PDT disagree between sources. */
export function utcOffset(date: Date, timeZone: string): string {
  const name = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'shortOffset' }).formatToParts(date)
    .find((part) => part.type === 'timeZoneName')?.value ?? 'GMT';
  return name.replace(/^GMT/, 'UTC').replace(/^UTC[+-]0$/, 'UTC').replace('-', '\u2212');
}

/** "24 Dec 2026, 09:13 UTC", or "2026-12-24, 09:13 · Europe/London" in ISO style; a dash for no time. `seconds` adds them (a log line's time). */
export function formatInstant(instant: string | null | undefined, preferences: TimePreferences = {}, withZone = true, seconds = false): string {
  if (!instant) return '—';
  const date = new Date(instant);
  if (!Number.isFinite(date.getTime())) return instant;
  const timeZone = zoneOf(preferences);
  const second: Intl.DateTimeFormatOptions = seconds ? { second: '2-digit' } : {};
  if (preferences.date_format === 'iso') {
    const day = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
    const time = new Intl.DateTimeFormat(undefined, { timeZone, hour: '2-digit', minute: '2-digit', ...second, ...clock(preferences) }).format(date);
    return `${day}, ${time}${withZone ? ` · ${timeZone}` : ''}`;
  }
  return new Intl.DateTimeFormat(undefined, {
    timeZone, year: 'numeric', month: preferences.date_format === 'device' ? 'numeric' : 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit', ...second, ...clock(preferences), ...(withZone ? { timeZoneName: 'short' } : {}),
  }).formatToParts(date).map((part) => part.type === 'timeZoneName' ? utcOffset(date, timeZone) : part.value).join('');
}

/** The time of day alone, with seconds, in the account's zone and clock ("09:13:05"); a dash for no time. */
export function formatClock(instant: string | null | undefined, preferences: TimePreferences = {}): string {
  if (!instant) return '—';
  const date = new Date(instant);
  if (!Number.isFinite(date.getTime())) return '—';
  return new Intl.DateTimeFormat(undefined, { timeZone: zoneOf(preferences), hour: '2-digit', minute: '2-digit', second: '2-digit', ...clock(preferences) }).format(date);
}

function wallClock(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const part = (name: string) => parts.find((p) => p.type === name)?.value ?? '00';
  return `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}:${part('second')}`;
}

/** An instant as a `datetime-local` value in the account's zone; empty for no instant. */
export function toLocalInput(instant: string | null | undefined, preferences: TimePreferences = {}): string {
  if (!instant) return '';
  const date = new Date(instant);
  return Number.isFinite(date.getTime()) ? wallClock(date, zoneOf(preferences)) : '';
}

/** A `datetime-local` value read in the account's zone, as a UTC instant ("2026-12-24T09:13:00Z"); empty when unreadable. */
export function fromLocalInput(value: string, preferences: TimePreferences = {}): string {
  if (!value) return '';
  const wanted = Date.parse(`${value.length === 16 ? `${value}:00` : value}Z`);
  if (!Number.isFinite(wanted)) return '';
  const timeZone = zoneOf(preferences);
  let date = new Date(wanted);
  // The zone's offset at that wall time: correct until the wall clock matches (twice covers a DST change).
  for (let pass = 0; pass < 3; pass++) date = new Date(date.getTime() + wanted - Date.parse(`${wallClock(date, timeZone)}Z`));
  return date.toISOString().replace('.000Z', 'Z');
}
