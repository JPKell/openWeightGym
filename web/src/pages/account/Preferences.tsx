import { ApiError, apiFetch } from '@jpkell/auth-client';
import { Alert, Badge, Button, Card, Input, Skeleton, ThemePicker, useTheme } from '@jpkell/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { shellQuery } from '../../api';
import { siteDefault, followSiteDefault } from '../../shell/theme';
import { CredentialForms } from '../../components/CredentialForms';
import { Deliveries } from '../../components/Deliveries';
import { DisclosureCard } from '../../components/DisclosureCard';
import { Labelled } from '../../components/Labelled';
import { ButtonLink } from '../../components/links';
import { SessionForm } from '../../components/SessionForm';
import { formatInstant, type TimePreferences } from '../../time';
import { audio, type AudioState } from '../audio/api';
import { accountQuery, preferencesQuery, savePreferences, type Choices, type PreferencesFound } from './api';
import { AccountDesk, SaveActions, saidInAddress, SelectField, Toggle, useDraft, useKeptDraft, type Said } from './Desk';

const failure = (problem: unknown, fallback: string) => (problem instanceof ApiError || problem instanceof Error ? problem.message : fallback);

/**
 * One section of preferences as a form: its fields drawn by `children` from the draft, Save sending the whole
 * section, then the account and the shell read again (a saved time zone or text size applies at once).
 */
function Section({ id, section, names, saved, label, setSaid, children }: {
  id: string; section: string; names: readonly string[]; saved: Choices; label: string; setSaid: (said: Said) => void;
  children: (draft: ReturnType<typeof useDraft>) => ReactNode;
}) {
  const client = useQueryClient();
  const who = useQuery(accountQuery).data?.me.identity ?? '';
  const draft = useDraft(saved, names, `${who}:${section}`);
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      const answer = await savePreferences(section, draft.all());
      setSaid({ text: answer.said, failed: false });
      await Promise.all([client.invalidateQueries({ queryKey: ['account'] }), client.invalidateQueries({ queryKey: ['shell'] })]);
      draft.discard();
    } catch (problem) {
      setSaid({ text: failure(problem, 'Your preferences could not be saved. Try again.'), failed: true });
    } finally { setBusy(false); }
  };
  return (
    <form id={id} onSubmit={submit} data-dirty={draft.dirty ? 'true' : 'false'}>
      {children(draft)}
      <SaveActions label={label} dirty={draft.dirty} busy={busy} onDiscard={draft.discard} />
    </form>
  );
}

const flag = (value: unknown) => value === true;
const text = (value: unknown) => (typeof value === 'string' ? value : '');

function usePreferences(page: 'appearance' | 'workspace' | 'privacy') {
  const found = useQuery(preferencesQuery(page));
  const preferences = useQuery(shellQuery(window.location.pathname)).data?.preferences ?? {};
  return { found, preferences };
}

function Loading({ found }: { found: { isPending: boolean; isError: boolean } }) {
  if (found.isPending) return <Skeleton lines={5} />;
  if (found.isError) return <Alert tone="danger" title="Your preferences could not be read. Reload to retry." />;
  return null;
}

/**
 * My account → Appearance (`/account/appearance`): the suite theme picker (kept for this account in this browser)
 * and Display & accessibility: the telemetry meters, text size and motion, saved to the account.
 */
export function AccountAppearance() {
  const [said, setSaid] = useState<Said>(saidInAddress);
  const { found } = usePreferences('appearance');
  const theme = useTheme();
  const defaults = useQuery(shellQuery(window.location.pathname)).data?.theme_defaults;
  const site = defaults ? siteDefault(defaults) : null;
  return (
    <AccountDesk title="Appearance" said={said} hint="Theme choices belong to your account in this browser. Display and accessibility choices follow your account.">
      <Card title="Themes">
        <p className="mt-0 text-sm text-text-muted">All suite themes support light, dark or following your device. A choice applies at once.</p>
        <ThemePicker />
        {site && <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button onClick={() => { followSiteDefault(theme.set, site); setSaid({ text: 'This browser follows the site’s default theme again.', failed: false }); }}>Use default</Button>
          <span className="text-sm text-text-muted">The site’s default: {site.theme}, {site.mode === 'system' ? 'following your device' : site.mode}.</span>
        </div>}
      </Card>
      <Loading found={found} />
      {found.data && (
        <Card title="Display & accessibility">
          <Section id="account-display" section="appearance" names={['show_telemetry', 'text_size', 'motion']} saved={found.data.choices}
            label="Save display preferences" setSaid={setSaid}>
            {(draft) => <div className="flex flex-col gap-3">
              <Toggle id="show_telemetry" label="Machine meters in the top navigation" checked={flag(draft.value('show_telemetry'))} onChange={(value) => draft.set('show_telemetry', value)} />
              <SelectField id="text_size" label="Text size" hint="Use a larger reading size throughout the console." value={text(draft.value('text_size'))}
                onChange={(value) => draft.set('text_size', value)} choices={[{ value: 'standard', label: 'Standard' }, { value: 'large', label: 'Large' }]} />
              <SelectField id="motion" label="Motion" hint="Limit nonessential transitions and smooth scrolling." value={text(draft.value('motion'))}
                onChange={(value) => draft.set('motion', value)} choices={[{ value: 'system', label: 'Follow my device' }, { value: 'reduce', label: 'Reduce motion' }]} />
            </div>}
          </Section>
        </Card>
      )}
    </AccountDesk>
  );
}

/** A time as the chosen zone, date format and clock would show it, for the preview beside them. */
function preview(draft: ReturnType<typeof useDraft>): string {
  const zone = text(draft.value('timezone'));
  const chosen: TimePreferences = { timezone: zone === 'device' ? null : zone, date_format: text(draft.value('date_format')), clock: text(draft.value('clock')) };
  try { return formatInstant(new Date().toISOString(), chosen); } catch { return ''; }
}

/** Civitai's adult-preview opt-in, saved through the image policy. */
function CivitaiPreviews({ found, setSaid }: { found: PreferencesFound['image_preferences']; setSaid: (said: Said) => void }) {
  const [adult, setAdult] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const client = useQueryClient();
  return (
    <section id="civitai-previews" aria-label="Civitai previews">
      <Card title="Civitai previews">
        {found?.adult_previews_allowed ? (
          <form onSubmit={(event) => {
            event.preventDefault();
            setBusy(true);
            void apiFetch<{ said: string }>('/api/v1/account/images', { method: 'POST', json: { adult_previews: adult ?? found.adult_previews } })
              .then((answer) => { setSaid({ text: answer.said, failed: false }); setAdult(null); return client.invalidateQueries({ queryKey: ['account', 'workspace'] }); },
                (problem) => setSaid({ text: failure(problem, 'Preview preferences could not be saved. Try again.'), failed: true }))
              .finally(() => setBusy(false));
          }}>
            <Toggle id="mw-adult" label="Enable adult previews" hint="Allow adult model previews on Civitai for your account." checked={adult ?? found.adult_previews} onChange={setAdult} />
            <Button type="submit" variant="primary" className="mt-3" disabled={busy}>Save preview preferences</Button>
          </form>
        ) : found && found.adult_previews_allowed !== undefined
          ? <p className="m-0 text-text-muted">Adult previews are disabled in system settings.</p>
          : <p className="m-0 text-text-muted">Preview preferences are temporarily unavailable. Retry shortly.</p>}
      </Card>
    </section>
  );
}

/**
 * My account → Workspace (`/account/workspace`): the page opened after sign-in, the default chat model or role,
 * time zone, date format and clock (with a preview), and, with Civitai and `manage-models`, Civitai previews.
 */
export function AccountWorkspace() {
  const [said, setSaid] = useState<Said>(saidInAddress);
  const { found } = usePreferences('workspace');
  const data = found.data;
  return (
    <AccountDesk title="Workspace" said={said} hint="These defaults apply to your account. Explicit links and choices made on a page take precedence.">
      <Loading found={found} />
      {data && <>
        <Section id="account-workspace" section="workspace" names={['start_page', 'chat_model', 'timezone', 'date_format', 'clock']} saved={data.choices}
          label="Save workspace defaults" setSaid={setSaid}>
          {(draft) => {
            const model = text(draft.value('chat_model'));
            const models = data.models ?? [];
            return <div className="flex flex-col gap-4">
              <Card title="Starting choices">
                <div className="flex flex-col gap-3">
                  <SelectField id="start_page" label="Open after sign-in" value={text(draft.value('start_page'))} onChange={(value) => draft.set('start_page', value)}
                    choices={data.destinations ?? []} />
                  <SelectField id="chat_model" label="Default chat model or role" value={model} onChange={(value) => draft.set('chat_model', value)}
                    hint="New chats use this choice when it is available. Existing conversations keep their model."
                    choices={[{ value: '', label: 'Page default' }, ...(model && !models.includes(model) ? [{ value: model, label: `${model} · currently unavailable` }] : []),
                      ...models.map((name) => ({ value: name, label: name }))]} />
                </div>
              </Card>
              <Card title="Region & time">
                <div className="flex flex-col gap-3">
                  <SelectField id="timezone" label="Time zone" value={text(draft.value('timezone'))} onChange={(value) => draft.set('timezone', value)}
                    choices={[{ value: 'device', label: 'Follow my device' }, ...(data.zones ?? []).map((zone) => ({ value: zone, label: zone }))]} />
                  <div className="grid gap-3 sm:grid-cols-2">
                    <SelectField id="date_format" label="Date format" value={text(draft.value('date_format'))} onChange={(value) => draft.set('date_format', value)}
                      choices={[{ value: 'readable', label: '14 Nov 2026' }, { value: 'iso', label: '2026-11-14' }, { value: 'device', label: 'Device format' }]} />
                    <SelectField id="clock" label="Clock" value={text(draft.value('clock'))} onChange={(value) => draft.set('clock', value)}
                      choices={[{ value: '24', label: '24 hour · 16:30' }, { value: '12', label: '12 hour · 4:30 PM' }]} />
                  </div>
                  <div><span className="text-sm text-text-muted">Timestamp preview</span><strong className="block" id="account-time-preview">{preview(draft)}</strong></div>
                </div>
              </Card>
            </div>;
          }}
        </Section>
        {'image_preferences' in data && <CivitaiPreviews found={data.image_preferences} setSaid={setSaid} />}
      </>}
    </AccountDesk>
  );
}

/**
 * My account → Alerts & privacy (`/account/privacy`): which personal notices appear, their optional ntfy or email
 * delivery (with test sends and the write-only ntfy token), the delivery status, recent notices with Mark all read,
 * and the account's data and retention with a preferences export.
 */
export function AccountPrivacy() {
  const [said, setSaid] = useState<Said>(saidInAddress);
  const { found, preferences } = usePreferences('privacy');
  const [deliveries, setDeliveries] = useState(false);
  const client = useQueryClient();
  const data = found.data;
  const refused = new URLSearchParams(window.location.search).get('refused') ?? '';
  const settings = data?.notification_settings ?? [];
  const readAll = async () => {
    try {
      const answer = await apiFetch<{ said: string }>('/api/v1/account/notices/read', { method: 'POST' });
      setSaid({ text: answer.said, failed: false });
      await client.invalidateQueries({ queryKey: ['account', 'privacy'] });
    } catch (problem) { setSaid({ text: failure(problem, 'Could not mark notices as read. Retry shortly.'), failed: true }); }
  };
  return (
    <AccountDesk title="Alerts & privacy" said={said} hint="Choose in-app notices and optional ntfy or email delivery. History retention follows the deployment policy.">
      <Loading found={found} />
      {data && <>
        <Card title="Personal alerts">
          <p className="mt-0 text-sm text-text-muted">Choose which notices appear here and in your account menu.</p>
          <Section id="account-alerts" section="privacy" names={['alert_security', 'alert_spending', 'alert_jobs']} saved={data.choices} label="Save alert preferences" setSaid={setSaid}>
            {(draft) => <>
              <Toggle id="alert_security" label="Sign-in and credential changes" hint="New sign-ins, password and key changes, and ended sign-ins."
                checked={flag(draft.value('alert_security'))} onChange={(value) => draft.set('alert_security', value)} />
              <Toggle id="alert_spending" label="Approaching my spending allowance" hint="Warn at 80% of recorded 24-hour advisory allowances for your account, keys or group."
                checked={flag(draft.value('alert_spending'))} onChange={(value) => draft.set('alert_spending', value)} />
              <Toggle id="alert_jobs" label="My long-running work is complete" hint="Completed or failed batches, workflows and generated audio."
                checked={flag(draft.value('alert_jobs'))} onChange={(value) => draft.set('alert_jobs', value)} />
            </>}
          </Section>
        </Card>
        {data.notification_settings && <>
          <Card title="Send my notices">
            <p className="mt-0 text-sm text-text-muted">Optional delivery for your selected security, spending and work notices. Email uses the control node’s SMTP channel.</p>
            <Section id="account-delivery" section="notifications" names={settings.map((row) => row.name)}
              saved={Object.fromEntries(settings.map((row) => [row.name, row.value]))} label="Save delivery preferences" setSaid={setSaid}>
              {(draft) => <div className="flex flex-col gap-2">
                {settings.map((row) => row.kind === 'bool'
                  ? <Toggle key={row.name} id={`setting-account-${row.name}`} label={row.label} checked={flag(draft.value(row.name))} disabled={row.disabled}
                      onChange={(value) => draft.set(row.name, value)} />
                  : <Labelled key={row.name} id={`setting-account-${row.name}`} label={row.label}>
                      <Input id={`setting-account-${row.name}`} name={`value-${row.name}`} value={text(draft.value(row.name))} disabled={row.disabled}
                        type={row.name === 'notify_email' ? 'email' : row.name === 'notify_ntfy_url' ? 'url' : 'text'} onChange={(event) => draft.set(row.name, event.target.value)} />
                    </Labelled>)}
              </div>}
            </Section>
            <div className="mt-3 flex flex-wrap gap-2">
              {(['ntfy', 'email'] as const).map((channel) => (
                <SessionForm key={channel} action={`/account/notifications/test/${channel}`} fields={{}}>
                  {(ready) => <Button type="submit" disabled={!ready}>Send test {channel}</Button>}
                </SessionForm>
              ))}
            </div>
          </Card>
          <CredentialForms title="Notification credentials" base="/account/notifications/credentials" program="account" entries={data.credentials ?? []}
            preferences={preferences} refused={refused} />
          <DisclosureCard id="account-delivery-status" title="My delivery status" open={deliveries} onToggle={setDeliveries}>
            <Deliveries rows={data.deliveries ?? []} preferences={preferences} />
          </DisclosureCard>
        </>}
        <section id="account-notices" aria-label="Recent notices">
          <Card title="Recent notices" actions={<Button onClick={() => void readAll()}>Mark all read</Button>}>
            <p className="mt-0 text-sm text-text-muted">Up to 50 notices from the past 7 days. Spending warnings reflect current recorded totals.</p>
            {data.notices_error && <Alert tone="warning" title={data.notices_error} />}
            {(data.notices ?? []).map((item) => (
              <div key={item.id} className="flex items-center justify-between gap-2 border-t border-border py-2 first:border-t-0">
                <div><a href={item.href}>{item.title}</a>
                  <span className="block text-sm text-text-muted">{item.category}{item.at ? ` · ${formatInstant(item.at, preferences)}` : ''}</span></div>
                {item.unread && <Badge tone="info">New</Badge>}
              </div>
            ))}
            {!(data.notices ?? []).length && !data.notices_error && <p className="m-0 text-text-muted">No notices to show.</p>}
          </Card>
        </section>
        <Card title="Data & access">
          <dl className="m-0 grid gap-3 sm:grid-cols-2">
            <div><dt className="text-sm text-text-muted">Event log retention</dt>
              <dd className="m-0 font-semibold">{data.retention_days === undefined ? 'Set by this deployment' : data.retention_days ? `${data.retention_days} days` : 'No automatic expiry'}</dd></div>
          </dl>
          <p className="text-sm text-text-muted">Personal preferences do not change permissions, logging or retained records. Other content stores follow their own retention policies.</p>
          <ButtonLink href="/account/preferences.json" download>Export my preferences</ButtonLink>
          <p className="mb-0 mt-2 text-sm text-text-muted">Includes account and audio preferences. Excludes credentials, requests and conversation content.</p>
        </Card>
      </>}
    </AccountDesk>
  );
}

const FORMATS = [{ value: 'wav', label: 'WAV' }, { value: 'flac', label: 'FLAC' }, { value: 'mp3', label: 'MP3' }, { value: 'opus', label: 'Opus' }];

/**
 * My account → Audio (`/account/audio`): the download format, speech and transcription models, voice (when speech is
 * offered) and autoplay that Music, Sounds, Voice generation and Transcribe start from, saved to SoundRoom.
 */
export function AccountAudio() {
  const [said, setSaid] = useState<Said>(saidInAddress);
  const found = useQuery({ queryKey: ['account', 'audio'], queryFn: () => audio<AudioState>('state?kinds=speech') });
  const who = useQuery(accountQuery).data?.me.identity ?? '';
  const [typed, update, discard] = useKeptDraft<Record<string, string | boolean>>(`${who}:audio`);
  const [busy, setBusy] = useState(false);
  const state = found.data;
  const saved = (state?.preferences ?? {}) as Record<string, string | boolean | null | undefined>;
  const value = (name: string) => (name in typed ? typed[name] : saved[name]);
  const dirty = Object.keys(typed).some((name) => typed[name] !== (saved[name] ?? (name === 'format' ? 'wav' : name === 'autoplay' ? false : '')));
  const set = (name: string) => (next: string | boolean) => update((now) => ({ ...now, [name]: next }));
  const choices = (rows: [string, string][], chosen: string) => [{ value: '', label: 'Page default' }, ...rows.map(([id, label]) => ({ value: id, label })),
    ...(chosen && !rows.some(([id]) => id === chosen) ? [{ value: chosen, label: `${chosen} · currently unavailable` }] : [])];
  const of = (kinds: string[]) => (state?.models ?? []).filter((row) => kinds.includes(row.capabilities?.audio ?? '')).map((row): [string, string] => [row.id, row.id]);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      await audio('preferences', { format: text(value('format')) || 'wav', autoplay: value('autoplay') === true,
        ...(state?.speech !== false ? { speech_model: text(value('speech_model')) || null, transcription_model: text(value('transcription_model')) || null, voice: text(value('voice')) || null } : {}) });
      setSaid({ text: 'Saved.', failed: false });
      await found.refetch();
      discard();
    } catch (problem) { setSaid({ text: failure(problem, 'Could not save.'), failed: true }); } finally { setBusy(false); }
  };
  return (
    <AccountDesk title="Audio" said={said} hint="These choices initialize Music, Sounds, Voice generation and Transcribe. Pages can override them for individual work.">
      {found.isPending && <Skeleton lines={4} />}
      {found.isError && <Alert tone="danger" title={failure(found.error, 'Audio preferences could not be read. Reload to retry.')} />}
      {state && (
        <Card title="Audio defaults">
          <form id="ap-form" onSubmit={submit} className="flex flex-col gap-3">
            <SelectField id="ap-format" label="Download format" value={text(value('format')) || 'wav'} onChange={set('format')} choices={FORMATS} />
            {state.speech !== false && <>
              <SelectField id="ap-speech" label="Speech model" value={text(value('speech_model'))} onChange={set('speech_model')} choices={choices(of(['speech', 'clone', 'design']), text(value('speech_model')))} />
              <SelectField id="ap-transcription" label="Transcription model" value={text(value('transcription_model'))} onChange={set('transcription_model')}
                choices={choices(of(['transcription']), text(value('transcription_model')))} />
              <SelectField id="ap-voice" label="Voice" value={text(value('voice'))} onChange={set('voice')}
                choices={choices((state.voices ?? []).map((voice): [string, string] => [voice.id, voice.name]), text(value('voice')))} />
            </>}
            <Toggle id="ap-autoplay" label="Play new generated audio automatically" hint="Off by default. Your browser may require you to press Play."
              checked={value('autoplay') === true} onChange={set('autoplay')} />
            <SaveActions label="Save audio preferences" dirty={dirty} busy={busy} onDiscard={discard} />
          </form>
        </Card>
      )}
    </AccountDesk>
  );
}
