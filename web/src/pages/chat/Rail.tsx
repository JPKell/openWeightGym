import { Button, SearchBox } from '@jpkell/ui';
import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { ButtonLink } from '../../components/links';
import { TwoClickButton } from '../../components/TwoClickButton';
import { formatInstant, type TimePreferences } from '../../time';
import { matches, type ConversationRow } from './api';

/**
 * Your conversations, the one last spoken in first: New conversation, Find a conversation, and each
 * conversation's link. Double-click a title, or press F2 on it, to rename it; the bin asks once more before it deletes.
 */
export function Rail({ base = '/chat', rows, active, preferences, open, rename, remove, error }: {
  /** Where the conversations live: Text chat's `/chat`, or Tool chat's `/chat/tools`. */
  base?: string;
  rows: ConversationRow[];
  active: string;
  preferences: TimePreferences;
  open: (ref: string) => void;
  rename: (ref: string, title: string) => Promise<void>;
  remove: (ref: string) => void;
  error: string;
}) {
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState('');
  const [returnTo, setReturnTo] = useState('');
  const shown = rows.filter((row) => matches(row, query));
  return (
    <section className="flex min-h-0 flex-1 flex-col gap-2" aria-label="Your conversations">
      <ButtonLink primary href={base} onClick={(event) => { if (plainClick(event)) { event.preventDefault(); open(''); } }}>New conversation</ButtonLink>
      <SearchBox value={query} onChange={setQuery} placeholder="Find a conversation" aria-label="Find a conversation" autoCapitalize="none" />
      <ul className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {shown.map((row) => (
          <li key={row.id} data-conversation={row.id}>
            {editing === row.id
              ? <RenameForm title={row.title} save={(title) => rename(row.id, title)} close={() => { setEditing(''); setReturnTo(row.id); }} />
              : <RailRow base={base} row={row} active={row.id === active} preferences={preferences} open={open} edit={() => setEditing(row.id)} remove={remove}
                  focus={returnTo === row.id} focused={() => setReturnTo('')} />}
          </li>
        ))}
        {rows.length === 0 ? <li className="text-sm text-text-muted">No conversations yet.</li>
          : shown.length === 0 ? <li className="text-sm text-text-muted">No conversation matches.</li> : null}
      </ul>
      <p className="m-0 text-sm text-danger" role="status" data-sidebar-error>{error}</p>
    </section>
  );
}

const plainClick = (event: MouseEvent) => event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;

function RailRow({ base, row, active, preferences, open, edit, remove, focus, focused }: {
  base: string; row: ConversationRow; active: boolean; preferences: TimePreferences; open: (ref: string) => void; edit: () => void; remove: (ref: string) => void;
  focus: boolean; focused: () => void;
}) {
  // A single click waits a moment, so that a double-click can rename instead of opening.
  const opening = useRef<number | undefined>(undefined);
  const link = useRef<HTMLAnchorElement>(null);
  // Back from renaming, the title has the focus again.
  useEffect(() => { if (focus) { link.current?.focus({ preventScroll: true }); focused(); } }, [focus, focused]);
  return (
    <div className="flex min-w-0 items-center">
      <a ref={link} href={`${base}/${row.id}`} aria-current={active ? 'page' : undefined} data-chat-title
        title={`${row.title} · Double-click to rename · ${formatInstant(row.updated, preferences)}`}
        className={`block min-w-0 flex-1 truncate rounded-sm px-2 py-1 text-sm text-text hover:bg-surface-sunken ${active ? 'bg-surface-sunken font-semibold' : ''}`}
        onClick={(event) => {
          if (!plainClick(event)) return;
          event.preventDefault();
          window.clearTimeout(opening.current);
          // A click from the keyboard (detail 0) opens at once.
          if (event.detail === 0) open(row.id);
          else opening.current = window.setTimeout(() => open(row.id), 350);
        }}
        onDoubleClick={(event) => { event.preventDefault(); window.clearTimeout(opening.current); edit(); }}
        onKeyDown={(event) => { if (event.key === 'F2') { event.preventDefault(); edit(); } }}>
        {row.title}{row.temporary ? <span className="ml-1 text-xs text-text-muted">· temporary</span> : null}
      </a>
      <TwoClickButton label={null} icon="delete" confirm="Del?" variant="ghost" className="h-7 shrink-0 px-2 text-xs"
        ariaLabel={`Delete ${row.title}`} title="Delete conversation" onConfirm={() => remove(row.id)} />
    </div>
  );
}

/** The rename form shared by the rail and the conversation's heading: Enter saves, Escape puts the title back. */
export function RenameForm({ title, save, close, className = '' }: { title: string; save: (title: string) => Promise<void>; close: () => void; className?: string }) {
  const [value, setValue] = useState(title);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  return (
    <form className={`flex flex-col gap-1 ${className}`} data-chat-rename
      onSubmit={(event) => {
        event.preventDefault();
        if (saving) return;
        setSaving(true);
        setProblem('');
        save(value.trim()).then(close, (why: unknown) => setProblem(why instanceof Error ? why.message : 'The conversation could not be renamed.')).finally(() => setSaving(false));
      }}>
      <div className="flex gap-1">
        <input name="title" aria-label="Conversation name" value={value} maxLength={120} required autoFocus
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Escape' && !saving) { event.preventDefault(); event.stopPropagation(); close(); } }}
          className="h-control min-w-0 flex-1 rounded-sm border border-border-strong bg-surface-raised px-2 text-text" />
        <Button type="submit" variant="primary" loading={saving} aria-label="Save conversation name">Save</Button>
      </div>
      {problem ? <p className="m-0 text-sm text-danger" role="status" data-chat-rename-error>{problem}</p> : null}
    </form>
  );
}
