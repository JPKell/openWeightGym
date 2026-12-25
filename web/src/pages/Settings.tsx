import { ApiError } from '@jpkell/auth-client';
import { Alert, Badge, Button, EmptyState, Input, PageHeader, Skeleton, Switch } from '@jpkell/ui';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { shellQuery } from '../api';
import { DisclosureCard } from '../components/DisclosureCard';
import { Labelled } from '../components/Labelled';
import { TwoClickSubmit } from '../components/TwoClickSubmit';
import { keepInAddress, useAddressState } from '../hooks/address';
import { formatInstant } from '../time';
import {
  dirty, draftKey, GROUPS, saveBody, saveProgram, settingsQuery, shown, wordsOf,
  type Drafts, type SettingRow, type SettingsSection, type Value,
} from './settings/api';
import { Downloads, NodeSettings, Notifications, PruneLog, Security } from './settings/Groups';
import { ModelFiles } from './settings/ModelFiles';
import { SettingField } from './settings/SettingField';

type Status = { tone: 'muted' | 'success' | 'danger'; text: string };
const sectionId = (section: SettingsSection) => `settings-section-${section.key}`;
const MODEL_FILES_TEXT = 'model file locations node model storage path former second model folder';

/**
 * General settings (Settings → General) and the other settings groups (Requests and queue, Retention and privacy,
 * Alerts and notifications, Security and sign-in, Uploads and limits, Video settings, Downloads and credentials), by
 * address: the control node's own settings in purpose sections; General adds each node's model storage path, the
 * others what each node holds for the group and their own cards. Downloads shows the chosen node's own download
 * settings (`machine` in the address) and saves them on that node. Find a setting and Changed only filter every section and are kept
 * in the address; a section saves its services one after another, and what has been typed but not
 * saved stays on the page, marked "Not saved", until it is saved or the page is left.
 */
export function Settings() {
  const [query, setQuery] = useAddressState('q');
  const [changedOnly, setChangedOnly] = useAddressState('changed');
  const [fileMachine, setFileMachine] = useAddressState('file_machine');
  const [said] = useAddressState('said');
  const [failed] = useAddressState('failed');
  const [refused] = useAddressState('refused');
  const [machine, setMachine] = useAddressState('machine');
  const group = GROUPS[location.pathname] ?? 'general';
  const queryClient = useQueryClient();
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const found = useQuery({ ...settingsQuery(group === 'downloads' ? machine : fileMachine, group), placeholderData: keepPreviousData });
  const [drafts, setDrafts] = useState<Drafts>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [statuses, setStatuses] = useState<Record<string, Status>>({});
  const [busy, setBusy] = useState('');
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const forms = useRef<Record<string, HTMLFormElement | null>>({});
  const [invalid, setInvalid] = useState<HTMLElement | null>(null);
  const data = found.data;

  const words = wordsOf(query);
  const filtering = words.length > 0 || changedOnly === '1';
  const visible = (row: SettingRow) => shown(row, drafts, words, changedOnly === '1');
  const sections = data?.sections ?? [];
  const showFiles = Boolean(data?.model_files) && !filtering || (changedOnly !== '1' && words.every((word) => MODEL_FILES_TEXT.includes(word)));
  const shownSections = sections.filter((section) => !filtering || section.programs.some((program) => program.settings.some(visible)));
  const rows = sections.flatMap((section) => section.programs.flatMap((program) => program.settings));
  const count = rows.filter(visible).length;
  // Notification credentials are searched with the settings (CredentialForms); a match there is not "no match".
  // A node's settings are saved on that node (Downloads and credentials).
  const node = data?.downloads ? { node: data.downloads.machine } : {};
  const credentialMatches = [...(data?.notifications?.credentials ?? []), ...(data?.downloads?.credentials ?? [])].filter((one) =>
    words.every((word) => `${one.label} ${one.name}`.toLocaleLowerCase().includes(word)) && (changedOnly !== '1' || one.saved)).length;

  // A field that failed its check is shown with the filters cleared, then pointed out.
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
  const clearFilters = () => keepInAddress({ q: null, changed: null });
  const status = (key: string, next: Status | null) =>
    setStatuses((before) => { const { [key]: _, ...rest } = before; return next ? { ...rest, [key]: next } : rest; });
  // A save can change the navigation too (Platform services, Site name): the shell is read again with the settings.
  const refetch = () => Promise.all([queryClient.invalidateQueries({ queryKey: ['settings'] }), queryClient.invalidateQueries({ queryKey: ['shell'] })]);

  const save = async (section: SettingsSection) => {
    const form = forms.current[section.key];
    const bad = form ? [...form.elements].find((field) => (field as HTMLInputElement).willValidate && !(field as HTMLInputElement).checkValidity()) : undefined;
    if (bad) {
      clearFilters();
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
        const answer = await saveProgram(one.program, { ...body, ...node });
        said = answer.said;
        sent.push(...one.settings.map(draftKey));
        saved++;
      }
      setDrafts((before) => Object.fromEntries(Object.entries(before).filter(([key]) => !sent.includes(key))));
      await refetch();
      status(section.key, { tone: 'success', text: saved ? said : 'Nothing was changed.' });
    } catch (error) {
      setDrafts((before) => Object.fromEntries(Object.entries(before).filter(([key]) => !sent.includes(key))));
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
      const answer = await saveProgram(row.program, { reset: row.name, ...node });
      setDrafts((before) => { const { [draftKey(row)]: _, ...rest } = before; return rest; });
      await refetch();
      status(section.key, { tone: 'success', text: answer.said === 'Saved.' ? `${row.label} now holds the value in its file.` : answer.said });
    } catch (error) {
      status(section.key, { tone: 'danger', text: error instanceof ApiError ? error.message : 'The change could not be taken away. Try again.' });
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4">
      <PageHeader title={data?.title ?? (group === 'general' ? 'General settings' : 'Settings')}
        description={group === 'general' ? 'Manage request handling, retention, monitoring and display preferences.' : undefined} />
      {said && (
        <Alert tone={failed ? 'danger' : 'success'} title={said}
          action={<Button variant="ghost" onClick={() => keepInAddress({ said: null, failed: null })}>Dismiss</Button>} />
      )}
      {data && (
        <nav aria-label="Settings groups" className="flex flex-wrap gap-4 text-sm">
          {data.groups.map((link) => <a key={link.href} href={link.href}>{link.label}</a>)}
        </nav>
      )}
      <div className="flex flex-wrap items-end gap-4 rounded-md border border-border bg-surface p-3" aria-label="Filter settings" role="search">
        <Labelled id="settings-search" label="Find a setting" className="min-w-0 flex-[1_1_18rem]">
          <Input id="settings-search" type="search" placeholder="Search names, keys and help…" maxLength={256} autoComplete="off"
            value={query} onChange={(event) => setQuery(event.target.value.slice(0, 256))} />
        </Labelled>
        <Switch id="settings-changed" label="Changed only" checked={changedOnly === '1'} onCheckedChange={(on) => setChangedOnly(on ? '1' : '')} />
        <span className="text-sm text-text-muted" role="status" aria-live="polite">{rows.length ? `${count} setting${count === 1 ? '' : 's'} shown` : ''}</span>
        {filtering && <Button onClick={clearFilters}>Clear filters</Button>}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
        <nav aria-label="Settings sections" className="flex flex-wrap gap-2">
          {[{ label: 'All sections', href: '#settings-content' },
            ...(data?.model_files && showFiles ? [{ label: 'Model file locations', href: '#model-files' }] : []),
            ...shownSections.map((section) => ({ label: section.title, href: `#${sectionId(section)}` }))].map((link) => (
            <a key={link.href} href={link.href}
              onClick={() => { const key = link.href.replace('#settings-section-', ''); if (sections.some((section) => section.key === key)) setOpened((before) => ({ ...before, [key]: true })); }}
              className="rounded-full border border-border px-3 py-1 text-sm font-semibold text-text-muted no-underline transition-ui hover:bg-surface-sunken hover:text-text">
              {link.label}
            </a>
          ))}
        </nav>
        {data && (
          <div className="flex flex-wrap gap-4 text-sm">
            {data.references.map((link) => <a key={link.href} href={link.href}>{link.label}</a>)}
          </div>
        )}
      </div>
      {found.isError && (
        <Alert tone="danger" title="Settings could not be loaded">
          {found.error instanceof ApiError ? found.error.message : 'Try again in a moment.'}
        </Alert>
      )}
      {found.isPending && <Skeleton lines={8} />}
      {data && filtering && count === 0 && !showFiles && !credentialMatches && (
        <p className="text-text-muted" role="status" data-settings-no-match>No matching settings. Clear the filters to see every setting in this view.</p>
      )}
      {data && (
        <div id="settings-content" className="flex flex-col gap-4">
          {data.downloads && <Downloads found={data.downloads} choose={setMachine} preferences={preferences} refused={refused} words={words} changedOnly={changedOnly === '1'} />}
          {showFiles && data.model_files && <ModelFiles key={data.model_files.node} found={data.model_files} choose={setFileMachine} saved={refetch} />}
          {sections.map((section) => {
            const members = section.programs.flatMap((program) => program.settings);
            const hidden = filtering && !members.some(visible);
            const open = filtering || (opened[section.key] ?? section.open);
            const sectionStatus = statuses[section.key];
            return (
              <div key={section.key} hidden={hidden}>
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
                              action={data.may_restart ? (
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
          })}
          {!sections.length && <EmptyState title="No settings reported yet" description="Settings appear after the services report their configuration." />}
          {!filtering && (data.nodes.settings.length > 0 || data.nodes.unavailable.length > 0) && <NodeSettings nodes={data.nodes} />}
          {!filtering && data.prune_days !== undefined && <PruneLog days={data.prune_days} />}
          {data.notifications && <Notifications found={data.notifications} preferences={preferences} refused={refused} words={words} changedOnly={changedOnly === '1'} />}
          {!filtering && data.page === 'security' && <Security found={data} preferences={preferences} />}
        </div>
      )}
    </div>
  );
}
