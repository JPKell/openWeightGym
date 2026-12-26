/**
 * The rules of an image comparison: which settings a run varied, how many images it makes, whether it
 * can be compared and how its lines read. Shared by Image generation's Compare view and, when it moves,
 * Sampler comparison (which still loads weightroom/static/comparison-grid.js until then).
 */

/** One line of an image job (`GET /mirrorwall-api/jobs/ID/lines`): its settings, state and image. */
export interface Line {
  line: number; state: 'waiting' | 'done' | 'failed' | 'deleted' | string; asset_id?: string; error?: string;
  seed?: number | string | null; steps?: number | null; cfg_scale?: number | null; guidance?: number | null;
  sampler?: string; scheduler?: string; width?: number; height?: number; [key: string]: unknown;
}
export interface Lines { status: string; progress?: { stage?: string; step?: number } | null; lines: Line[] }
export interface ComparableJob {
  id: string; settings?: { request?: { n?: number | string; model?: string }; sweep?: Record<string, unknown> } | null;
  request_counts?: { total?: number } | null;
}

export const NAMES: Record<string, string> = { seed: 'seed', steps: 'steps', cfg_scale: 'CFG', guidance: 'guidance', width: 'width', height: 'height' };
export const TITLES: Record<string, string> = {
  sampler: 'Samplers', scheduler: 'Schedulers', seed: 'Seeds', steps: 'Steps', cfg_scale: 'CFG scale', guidance: 'Guidance', width: 'Widths', height: 'Heights',
};

/** How one varied value reads in a caption: names stand alone, numbers carry their setting's name. */
export const part = (key: string, value: unknown) => (NAMES[key] ? `${NAMES[key]} ${String(value)}` : String(value));

/** The settings a run varied, in sweep order, from its saved settings or, failing that, its lines. */
export function axes(settings: ComparableJob['settings'], lines: Line[] = []): string[] {
  const sweep = Object.keys(settings?.sweep ?? {});
  if (sweep.length) return sweep;
  return [...Object.keys(NAMES), 'sampler', 'scheduler'].filter((key) => new Set(lines.map((line) => String(line[key] ?? ''))).size > 1);
}

/** The number of images an image job makes: its sweep's combinations times the images per combination. */
export const total = (job?: ComparableJob | null) => job?.request_counts?.total || (Number(job?.settings?.request?.n) || 1) *
  Object.values(job?.settings?.sweep ?? {}).reduce<number>((all, values) => all * (Array.isArray(values) ? values.length : 1), 1);

/** A saved image job of more than one image can be compared; a temporary (no-log) one keeps no lines. */
export const comparable = (job?: ComparableJob | null) => Boolean(job?.settings) && !String(job?.id).startsWith('quiet_') && total(job) > 1;

/** "3 of 4 done · 1 failed · 2 deleted": a line whose image was deleted after it finished is not waiting (QA-076). */
export function summary(lines: Line[]) {
  const count = (state: string) => lines.filter((line) => line.state === state).length;
  const failed = count('failed'), deleted = count('deleted');
  return `${count('done')} of ${lines.length} done` + (failed ? ` · ${failed} failed` : '') + (deleted ? ` · ${deleted} deleted` : '');
}

/** A job that is still making images (or is paused part-way). */
export const running = (status?: string) => ['validating', 'in_progress', 'finalizing', 'cancelling', 'paused'].includes(status ?? '');
