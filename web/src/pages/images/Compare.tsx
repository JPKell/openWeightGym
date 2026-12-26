import { apiFetch } from '@jpkell/auth-client';
import { useEffect, useRef, useState } from 'react';
import { ComparisonGrid } from '../../components/ComparisonGrid';
import { axes, comparable, running, summary, total, type Lines } from '../../components/comparison';
import { NativeSelect } from '../../components/NativeSelect';
import { formatInstant, type TimePreferences } from '../../time';
import type { Job } from './api';

const NAMES: Record<string, string> = { seed: 'seed', steps: 'steps', cfg_scale: 'CFG', guidance: 'guidance', width: 'width', height: 'height', sampler: 'sampler', scheduler: 'scheduler' };

/** How a run reads in the chooser: model, what it varied, its image count and when it started. */
const label = (job: Job, preferences: TimePreferences) => {
  const varied = Object.keys(job.settings?.sweep ?? {}).map((key) => NAMES[key] ?? key).join(' × ') || 'images';
  return `${job.model || job.settings?.request?.model || 'Image run'} · ${varied} · ${total(job)} images · ${job.created ? formatInstant(new Date(job.created * 1000).toISOString(), preferences) : ''}`;
};
/** With nothing chosen, Compare opens the newest run with a sweep, or else the newest run. */
const newest = (runs: Job[]) => (runs.find((job) => Object.keys(job.settings?.sweep ?? {}).length) ?? runs[0])?.id ?? '';

/**
 * Image generation → Compare: the images of one run (a parameter sweep, or several images of one
 * prompt) in the shared comparison grid, filtered by the settings the run varied. `asked` is a run a
 * queue row's Compare button opened; lines are polled while the run is still making images.
 */
export function Compare({ jobs, shown, asked, preferences }: { jobs: Job[]; shown: boolean; asked: { id: string } | null; preferences: TimePreferences }) {
  const runs = jobs.filter(comparable);
  const [open, setOpen] = useState('');
  const [chosen, setChosen] = useState(false);
  const [found, setFound] = useState<Lines | null>(null);
  const [problem, setProblem] = useState('');
  const openRef = useRef(open);
  openRef.current = open;

  useEffect(() => { if (asked) { setChosen(true); setOpen(asked.id); } }, [asked]);
  useEffect(() => { if (shown && !open && !chosen && runs.length) setOpen(newest(runs)); }, [shown, open, chosen, runs]);
  useEffect(() => { setFound(null); setProblem(''); }, [open]);

  useEffect(() => {
    if (!open || !shown) return undefined;
    let stopped = false, timer = 0;
    const read = async () => {
      try {
        const answer = await apiFetch<Lines>(`/mirrorwall-api/jobs/${encodeURIComponent(open)}/lines`);
        if (stopped || openRef.current !== open) return;
        setFound(answer); setProblem('');
        if (running(answer.status)) timer = window.setTimeout(read, answer.status === 'paused' ? 4000 : 1500);
      } catch (error) {
        if (stopped) return;
        setProblem((error as Error).message);
        timer = window.setTimeout(read, 4000);
      }
    };
    void read();
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [open, shown]);

  const job = runs.find((one) => one.id === open);
  const lines = found?.lines ?? [];
  const varied = found ? axes(job?.settings, lines) : [];
  const next = found && running(found.status) && found.status !== 'paused' ? lines.find((line) => line.state === 'waiting')?.line : null;
  const status = problem || (found ? (running(found.status) ? (found.status === 'paused' ? 'Paused · ' : 'Running · ') + summary(lines) : summary(lines) + '.')
    : !runs.length && !open ? 'Run a parameter sweep, or generate more than one image, to compare its images here.' : '');
  const choices = [{ value: '', label: runs.length ? 'Choose a run…' : 'No runs to compare yet' }, ...runs.map((one) => ({ value: one.id, label: label(one, preferences) }))];
  return (
    <ComparisonGrid prefix="mw-cmp" store="image-comparison" run={open} varied={varied} lines={lines} active={next} progress={found?.progress}
      title="Compare a run" help="Choose a run of more than one image, such as a parameter sweep. The filter lists the settings it varied."
      before={(
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <label htmlFor="mw-cmp-run" className="text-sm font-semibold">Run</label>
          <div className="w-full max-w-[420px]">
            <NativeSelect id="mw-cmp-run" className="mw-cmp-run" choices={choices} value={runs.some((one) => one.id === open) ? open : ''}
              onChange={(event) => { setChosen(true); setOpen(event.target.value); }} />
          </div>
          <span id="mw-cmp-status" role="status" aria-live="polite" className="text-sm text-text-muted">{status}</span>
        </div>
      )} />
  );
}
