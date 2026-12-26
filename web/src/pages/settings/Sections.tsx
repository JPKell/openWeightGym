import { ApiError } from '@jpkell/auth-client';
import { Alert, Badge, Button, Input, Switch } from '@jpkell/ui';
import { useEffect, useRef, useState } from 'react';
import { DisclosureCard } from '../../components/DisclosureCard';
import { Labelled } from '../../components/Labelled';
import { TwoClickSubmit } from '../../components/TwoClickSubmit';
import { formatInstant, type TimePreferences } from '../../time';
import { dirty, draftKey, saveBody, saveProgram, type Drafts, type SettingRow, type SettingsSection, type Value } from './api';
import { SettingField } from './SettingField';

type Status = { tone: 'muted' | 'success' | 'danger'; text: string };
export const sectionId = (section: SettingsSection) => `settings-section-${section.key}`;

/**
 * What the settings sections of one page share: the drafts (what has been typed and not saved, by `program:name`),
 * the refusals beside their fields, each section's status line and whether it is open, and the saves themselves.
 * A section saves its services one after another; a field that fails its check is opened and pointed out
 * (`invalid` first clears the page's filters). General settings, the other settings groups and the pages that
 * hold a few settings of their own (Allowances …) use it.
 */
export function useSectionSaves({ node, nodeFor, refetch, invalid: clear }: {
  node?: { node: string };
  /** Where each service saves, when they differ (Voice on its node, the voice gateway on the control node). */
  nodeFor?: (program: string) => { node?: string };
  refetch: () => Promise<unknown>;
  invalid?: () => void;
}) {
  const [drafts, setDrafts] = useState<Drafts>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [statuses, setStatuses] = useState<Record<string, Status>>({});
  const [busy, setBusy] = useState('');
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const forms = useRef<Record<string, HTMLFormElement | null>>({});
  const [invalid, setInvalid] = useState<HTMLElement | null>(null);

  useEffect(() => {
    if (!invalid) return;
    for (let parent = invalid.closest('details'); parent; parent = parent.parentElement?.closest('details') ?? null) parent.open = true;
    if (invalid instanceof HTMLInputElement || invalid instanceof HTMLTextAreaElement || invalid instanceof HTMLSelectElement) invalid.reportValidity();
    invalid.focus();
    setInvalid(null);
  }, [invalid]);

  const change = (key: string, value: Value) => {
    setDrafts((before) => ({ ...before, [key]: value }));
    setErrors((before) => { const { [key]: _, ...rest } = before; return rest; });
  };
  const status = (key: string, next: Status | null) =>
    setStatuses((before) => { const { [key]: _, ...rest } = before; return next ? { ...rest, [key]: next } : rest; });
  const forget = (sent: string[]) => setDrafts((before) => Object.fromEntries(Object.entries(before).filter(([key]) => !sent.includes(key))));

  const save = async (section: SettingsSection) => {
    const form = forms.current[section.key];
    const bad = form ? [...form.elements].find((field) => (field as HTMLInputElement).willValidate && !(field as HTMLInputElement).checkValidity()) : undefined;
    if (bad) {
      clear?.();
      setOpened((before) => ({ ...before, [section.key]: true }));
      setInvalid(bad as HTMLElement);
      return;
    }
    setBusy(section.key);
    status(section.key, { tone: 'muted', text: 'Saving…' });
    let saved = 0;
    let said = '';
    let program = '';
    const sent: string[] = [];
    try {
      for (const one of section.programs) {
        const body = saveBody(one.settings, drafts);
        if (!Object.keys(body.values).length && !body.services) continue;
        program = one.program;
        const answer = await saveProgram(one.program, { ...body, ...node, ...nodeFor?.(one.program) });
        said = answer.said;
        sent.push(...one.settings.map(draftKey));
        saved++;
      }
      forget(sent);
      await refetch();
      status(section.key, { tone: 'success', text: saved ? said : 'Nothing was changed.' });
    } catch (error) {
      forget(sent);
      if (error instanceof ApiError) {
        const fields = (error.details.fields ?? {}) as Record<string, string>;
        setErrors((before) => ({ ...before, ...Object.fromEntries(Object.entries(fields).map(([name, why]) => [`${program}:${name}`, why])) }));
      }
      if (saved) await refetch();
      const message = error instanceof ApiError ? error.message : 'A service did not answer. Try again.';
      status(section.key, { tone: 'danger', text: (saved ? `${saved} service${saved === 1 ? '' : 's'} saved. ` : '') + message });
    } finally {
      setBusy('');
    }
  };

  const revert = async (section: SettingsSection, row: SettingRow) => {
    setBusy(section.key);
    status(section.key, { tone: 'muted', text: 'Reverting…' });
    try {
      const answer = await saveProgram(row.program, { reset: row.name, ...node, ...nodeFor?.(row.program) });
      setDrafts((before) => { const { [draftKey(row)]: _, ...rest } = before; return rest; });
      await refetch();
      status(section.key, { tone: 'success', text: answer.said === 'Saved.' ? `${row.label} now holds the value in its file.` : answer.said });
    } catch (error) {
      status(section.key, { tone: 'danger', text: error instanceof ApiError ? error.message : 'The change could not be taken away. Try again.' });
    } finally {
      setBusy('');
    }
  };

  return { drafts, change, errors, statuses, busy, opened, setOpened, forms, save, revert };
}

export type SectionSaves = ReturnType<typeof useSectionSaves>;

/**
 * One settings section as a card that opens and closes: its services' pending restarts (with Restart when one may),
 * its typed rows, and its Save button with the status line. While the page is filtered, `visible` says which rows show.
 */
export function SectionCard({ section, saves, mayRestart, preferences, filtering = false, visible = () => true }: {
  section: SettingsSection;
  saves: SectionSaves;
  mayRestart: boolean;
  preferences: TimePreferences;
  filtering?: boolean;
  visible?: (row: SettingRow) => boolean;
}) {
  const { drafts, change, errors, statuses, busy, opened, setOpened, forms, save, revert } = saves;
  const members = section.programs.flatMap((program) => program.settings);
  const hidden = filtering && !members.some(visible);
  const open = filtering || (opened[section.key] ?? section.open);
  const sectionStatus = statuses[section.key];
  return (
    <div hidden={hidden}>
      <DisclosureCard id={sectionId(section)} title={section.title} open={open}
        onToggle={(next) => setOpened((before) => ({ ...before, [section.key]: next }))}
        badge={section.needs_restart ? <Badge tone="warning">Needs restart</Badge> : undefined}>
        <form ref={(form) => { forms.current[section.key] = form; }} noValidate data-settings-section={section.key}
          onSubmit={(event) => { event.preventDefault(); void save(section); }}>
          {section.programs.map((program) => (
            <div key={program.program} aria-label={`${program.program} settings`}>
              {program.pending_since && (
                <div className="mb-3">
                  <Alert tone="warning" title={`Waiting for restart since ${formatInstant(program.pending_since, preferences)} · ${program.program}.`}
                    action={mayRestart ? (
                      <TwoClickSubmit action={`/machine/services/${encodeURIComponent(program.program)}/restart`}
                        fields={{ return_to: location.pathname, ...(program.restart_control ? { control_node: '1' } : { node: '' }) }}
                        label={`Restart ${program.program}`} confirm={`Restart ${program.program} now? Active work may be interrupted.`} />
                    ) : undefined} />
                </div>
              )}
              <div className="grid gap-x-6 md:grid-cols-2">
                {program.settings.map((row) => (
                  <SettingField key={row.name} row={row} drafts={drafts} onChange={change} preferences={preferences}
                    onRevert={(target) => void revert(section, target)} reverting={busy === section.key}
                    error={errors[draftKey(row)]} hidden={filtering && !visible(row)} />
                ))}
              </div>
            </div>
          ))}
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Button type="submit" variant="primary" disabled={busy === section.key}>Save {section.title.toLowerCase()}</Button>
            <span role="status" className={sectionStatus?.tone === 'danger' ? 'text-sm text-danger' : sectionStatus?.tone === 'success' ? 'text-sm text-success' : 'text-sm text-text-muted'}>
              {sectionStatus?.text ?? (members.some((row) => dirty(row, drafts)) ? 'Unsaved changes.' : '')}
            </span>
          </div>
        </form>
      </DisclosureCard>
    </div>
  );
}

/**
 * Find a setting and Changed only over a page's settings, with how many are shown and Clear filters. The page keeps
 * both in its address (`q`, `changed`) and passes them in.
 */
export function SettingsFilter({ query, setQuery, changedOnly, setChangedOnly, shownCount, total, clear }: {
  query: string;
  setQuery: (value: string) => void;
  changedOnly: boolean;
  setChangedOnly: (on: boolean) => void;
  shownCount: number;
  total: number;
  clear: () => void;
}) {
  return (
    <div className="flex flex-wrap items-end gap-4 rounded-md border border-border bg-surface p-3" aria-label="Filter settings" role="search">
      <Labelled id="settings-search" label="Find a setting" className="min-w-0 grow shrink basis-18rem">
        <Input id="settings-search" type="search" placeholder="Search names, keys and help…" maxLength={256} autoComplete="off"
          value={query} onChange={(event) => setQuery(event.target.value.slice(0, 256))} />
      </Labelled>
      <Switch id="settings-changed" label="Changed only" checked={changedOnly} onCheckedChange={setChangedOnly} />
      <span className="text-sm text-text-muted" role="status" aria-live="polite">{total ? `${shownCount} setting${shownCount === 1 ? '' : 's'} shown` : ''}</span>
      {(query.trim() || changedOnly) && <Button onClick={clear}>Clear filters</Button>}
    </div>
  );
}
