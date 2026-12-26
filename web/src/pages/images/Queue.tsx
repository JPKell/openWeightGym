import { Button, cn } from '@jpkell/ui';
import { comparable } from '../../components/comparison';
import type { Job } from './api';

/** One run in the queue, on one compact row: model, state, progress, Pause/Resume, Stop and (for a run of several images) Compare. */
export function QueueRow({ job, act, compare }: { job: Job; act: (action: 'pause' | 'resume' | 'cancel') => void; compare: () => void }) {
  const progress = job.progress ?? {}, counts = job.request_counts ?? {};
  const failed = progress.stage === 'failed' || Boolean(job.error) || Boolean(progress.error) || (counts.failed ?? 0) > 0;
  const title = job.model || job.settings?.request?.model || 'Image job';
  const state = failed ? 'Failed' : job.status === 'in_progress' && progress.stage === 'queued' ? 'Queued' : job.status.replaceAll('_', ' ');
  const detail = job.error || progress.error?.message || [progress.stage, progress.step ? `${progress.step}/${progress.total_steps}` : '',
    counts.total ? `${counts.completed ?? 0} / ${counts.total} images` : ''].filter(Boolean).join(' · ');
  const live = ['in_progress', 'paused'].includes(job.status);
  return (
    <div className="mw-job grid min-h-10 min-w-[670px] grid-cols-[minmax(80px,1fr)_80px_minmax(100px,2fr)_60px_210px] items-center gap-2 py-1">
      <strong data-title title={title} className="truncate text-sm">{title}</strong>
      <span data-state className={cn('justify-self-start rounded-full px-2 py-0.5 text-xs font-semibold capitalize',
        failed ? 'bg-danger-soft text-danger' : 'bg-surface-sunken text-text-muted')}>{state}</span>
      <p data-detail title={detail} className="m-0 truncate text-sm text-text-muted">{detail}</p>
      <progress className="w-full min-w-0 accent-highlight" max={100} aria-label="Job progress" {...(counts.total ? { value: 100 * (counts.completed ?? 0) / counts.total } : {})} />
      <div className="flex justify-end gap-1">
        <Button variant="secondary" data-pause hidden={!live || job.id.startsWith('quiet_')}
          title={job.status === 'paused' ? 'Resume remaining images' : 'Pause after the current image'}
          onClick={() => act(job.status === 'paused' ? 'resume' : 'pause')}>{job.status === 'paused' ? 'Resume' : 'Pause'}</Button>
        <Button variant="secondary" data-stop hidden={!live} onClick={() => act('cancel')}>Stop</Button>
        <Button variant="secondary" data-compare hidden={!comparable(job)} aria-label="Compare the images of this run" onClick={compare}>Compare</Button>
      </div>
    </div>
  );
}
