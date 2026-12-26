import { Alert, Button, EmptyState, PageHeader, Skeleton } from '@jpkell/ui';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '@jpkell/auth-client';
import { shellQuery } from '../api';
import { keepInAddress, useAddressState } from '../hooks/address';
import { GROUPS, settingsQuery, shown, wordsOf, type SettingRow } from './settings/api';
import { Downloads, NodeSettings, Notifications, PruneLog, Security } from './settings/Groups';
import { ModelFiles } from './settings/ModelFiles';
import { SectionCard, sectionId, SettingsFilter, useSectionSaves } from './settings/Sections';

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
  const data = found.data;
  const clearFilters = () => keepInAddress({ q: null, changed: null });
  // A save can change the navigation too (Platform services, Site name): the shell is read again with the settings.
  const refetch = () => Promise.all([queryClient.invalidateQueries({ queryKey: ['settings'] }), queryClient.invalidateQueries({ queryKey: ['shell'] })]);
  // A node's settings are saved on that node (Downloads and credentials).
  const saves = useSectionSaves({ node: data?.downloads ? { node: data.downloads.machine } : undefined, refetch, invalid: clearFilters });
  const drafts = saves.drafts;

  const words = wordsOf(query);
  const filtering = words.length > 0 || changedOnly === '1';
  const visible = (row: SettingRow) => shown(row, drafts, words, changedOnly === '1');
  const sections = data?.sections ?? [];
  const showFiles = Boolean(data?.model_files) && !filtering || (changedOnly !== '1' && words.every((word) => MODEL_FILES_TEXT.includes(word)));
  const shownSections = sections.filter((section) => !filtering || section.programs.some((program) => program.settings.some(visible)));
  const rows = sections.flatMap((section) => section.programs.flatMap((program) => program.settings));
  const count = rows.filter(visible).length;
  // Notification credentials are searched with the settings (CredentialForms); a match there is not "no match".
  const credentialMatches = [...(data?.notifications?.credentials ?? []), ...(data?.downloads?.credentials ?? [])].filter((one) =>
    words.every((word) => `${one.label} ${one.name}`.toLocaleLowerCase().includes(word)) && (changedOnly !== '1' || one.saved)).length;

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
      <SettingsFilter query={query} setQuery={setQuery} changedOnly={changedOnly === '1'} setChangedOnly={(on) => setChangedOnly(on ? '1' : '')}
        shownCount={count} total={rows.length} clear={clearFilters} />
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
        <nav aria-label="Settings sections" className="flex flex-wrap gap-2">
          {[{ label: 'All sections', href: '#settings-content' },
            ...(data?.model_files && showFiles ? [{ label: 'Model file locations', href: '#model-files' }] : []),
            ...shownSections.map((section) => ({ label: section.title, href: `#${sectionId(section)}` }))].map((link) => (
            <a key={link.href} href={link.href}
              onClick={() => { const key = link.href.replace('#settings-section-', ''); if (sections.some((section) => section.key === key)) saves.setOpened((before) => ({ ...before, [key]: true })); }}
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
          {sections.map((section) => (
            <SectionCard key={section.key} section={section} saves={saves} mayRestart={data.may_restart} preferences={preferences}
              filtering={filtering} visible={visible} />
          ))}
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
