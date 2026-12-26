import { Badge } from '@jpkell/ui';
import type { KeyboardEvent, ReactNode } from 'react';

/**
 * One choice in a Voice page's navigator (the Jinja `voice_choice`): a link kept in the address (`?NAME=key`) that
 * switches in place, its title, an optional badge (green when `ok`) and a note; a dot marks unsent changes. Up and
 * Down (Home, End) move between the navigator's choices.
 */
function step(event: KeyboardEvent<HTMLAnchorElement>) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const links = [...(event.currentTarget.closest('nav')?.querySelectorAll<HTMLAnchorElement>('[data-voice-choice]') ?? [])];
  let index = links.indexOf(event.currentTarget) + (event.key === 'ArrowUp' ? -1 : 1);
  if (event.key === 'Home') index = 0;
  if (event.key === 'End') index = links.length - 1;
  event.preventDefault();
  links[(index + links.length) % links.length]?.focus();
}
export function VoiceChoice({ query, value, title, note, badge, ok = false, current, unsent = false, choose }: {
  query: string; value: string; title: string; note?: ReactNode; badge?: string; ok?: boolean; current: boolean; unsent?: boolean; choose: () => void;
}) {
  return (
    <a href={`?${query}=${encodeURIComponent(value)}`} aria-label={title} data-voice-choice={value} aria-current={current ? 'page' : undefined}
      onKeyDown={step} onClick={(event) => { if (event.metaKey || event.ctrlKey || event.shiftKey) return; event.preventDefault(); choose(); }}
      className={`block rounded-md border px-3 py-2 text-text no-underline transition-ui hover:bg-surface-sunken ${current ? 'border-highlight bg-highlight-soft' : 'border-transparent'}`}>
      <span className="flex flex-wrap items-center justify-between gap-2"><strong className="break-words">{title}</strong>
        <span className="flex items-center gap-2">
          {badge && <Badge tone={ok ? 'success' : 'warning'}>{badge}</Badge>}
          {unsent && <span className="size-2 rounded-full bg-warning" aria-label="Unsaved changes" role="img" />}
        </span></span>
      {note && <small className="mt-1 block break-words text-text-muted">{note}</small>}
    </a>
  );
}
