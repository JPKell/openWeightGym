import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Badge, Button, Card, Checkbox, Input, PageHeader, Skeleton, Switch, TextArea } from '@jpkell/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { shellQuery } from '../api';
import { Labelled } from '../components/Labelled';
import { ButtonLink } from '../components/links';
import { NativeSelect } from '../components/NativeSelect';
import { TwoClickButton } from '../components/TwoClickButton';
import { formatInstant } from '../time';

/** `/plugins/NAME` and `/plugins/NAME/instances/INSTANCE` (weightroom/web_console.py `PLUGIN`; slugs as plugins/_sdk.py). */
export const PLUGIN = /^\/plugins\/([a-z][a-z0-9_-]{0,47})(?:\/instances\/([a-z][a-z0-9_-]{0,47}))?$/;

interface PluginRow { id: string; name: string; valid: boolean; enabled: boolean; version: string; instances: number; capabilities: string[]; error: string }
interface PluginList { synchronized_at: string | null; plugins: PluginRow[] }
interface InstanceRow { name: string; url: string; enabled: boolean; revision: number; applied_revision: number; restart_required: boolean; error: string }
interface PluginFound { id: string; name: string; enabled: boolean; instances: InstanceRow[] }
interface Property { type?: string; enum?: string[]; description?: string; minimum?: number; maximum?: number; default?: unknown }
interface Field { key: string; schema: Property; value: unknown }
interface Health { enabled: boolean; interval: number; allow_start: boolean; allow_restart: boolean; auto_start: boolean; auto_restart: boolean }
interface Model { profile: string; label: string; alias: string; enabled: boolean; available: boolean }
interface InstanceFound {
  plugin: { id: string; name: string; capabilities: string[] };
  instance: string; url: string; enabled: boolean; sensitivity: string; revision: number; applied_revision: number;
  restart_required: boolean; error: string; health: Health;
  health_result: { external?: { state?: string; chat_available?: boolean }; active_runs?: number } | null;
  health_checked_at: string | null; fields: Field[]; models: Model[]; levels: string[];
}
type Notice = { tone: 'success' | 'danger'; text: string } | null;

const failure = (error: unknown) => (error instanceof ApiError ? error.message : 'The plugin service did not answer. Try again.');
const synced = (row: { revision: number; applied_revision: number }) => (row.revision !== row.applied_revision ? 'Pending' : 'Synchronized');
const MONO = ['cli', 'venv', 'repository', 'workspace', 'hermes_home'];
const HEALTH: [keyof Health, string, string][] = [
  ['enabled', 'Enable optional health checks', 'health'], ['allow_start', 'Allow service start', 'start'],
  ['allow_restart', 'Allow service restart', 'restart'], ['auto_start', 'Automatically start a stopped service', 'start'],
  ['auto_restart', 'Automatically restart an unhealthy service', 'restart'],
];

/** Plugins (System → Plugins), one plugin, or one of its instances, by address. */
export function Plugins() {
  const match = PLUGIN.exec(location.pathname);
  if (!match) return <PluginDirectory />;
  return match[2] ? <InstancePage plugin={match[1]} instance={match[2]} /> : <PluginPage plugin={match[1]} />;
}

function Said({ notice, clear }: { notice: Notice; clear: () => void }) {
  return notice ? <Alert tone={notice.tone} title={notice.text} action={<Button variant="ghost" onClick={clear}>Dismiss</Button>} /> : null;
}

function Loading({ found, what, children }: { found: { isPending: boolean; isError: boolean; error: unknown }; what: string; children: ReactNode }) {
  if (found.isError) return <Alert tone="danger" title={`${what} could not be loaded`}>{failure(found.error)}</Alert>;
  if (found.isPending) return <Skeleton lines={6} />;
  return <>{children}</>;
}

/** The plugin folders: each valid one with its version, instances and capabilities, an invalid one with why. No plugin code runs. */
function PluginDirectory() {
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const found = useQuery({ queryKey: ['plugins'], queryFn: () => apiFetch<PluginList>('/api/v1/plugins') });
  const data = found.data;
  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4">
      <PageHeader title="Plugins" description="Manage external agents and services offered through the model API."
        actions={<ButtonLink href="/plugins/activity">Adaptor activity</ButtonLink>} />
      <Loading found={found} what="Plugins">
        {data && (
          <>
            <p className="m-0 text-sm text-text-muted">
              Authorization last synchronized: {data.synchronized_at ? formatInstant(data.synchronized_at, preferences) : 'Not synchronized yet'}.
            </p>
            {data.plugins.length ? data.plugins.map((plugin) => (
              <Card key={plugin.id}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <h2 className="m-0 text-lg font-semibold">
                    {plugin.valid ? <a href={`/plugins/${plugin.id}`}>{plugin.name}</a> : plugin.name}{' '}
                    <small className="text-sm font-normal text-text-muted">{plugin.enabled ? 'Enabled' : 'Disabled'}{plugin.valid ? '' : ' · Invalid'}</small>
                  </h2>
                  {plugin.valid && <ButtonLink href={`/plugins/${plugin.id}`} aria-label={`Edit ${plugin.name}`}>Edit</ButtonLink>}
                </div>
                {plugin.valid
                  ? <p className="mb-0 text-sm text-text-muted">Version {plugin.version} · {plugin.instances} instance{plugin.instances === 1 ? '' : 's'} · {plugin.capabilities.join(', ')}</p>
                  : <p className="mb-0 text-danger">{plugin.error}</p>}
              </Card>
            )) : <p className="text-text-muted">No plugin manifests found in the plugin folder.</p>}
          </>
        )}
      </Loading>
    </div>
  );
}

/** One plugin: Enable this plugin, and its instances with their settings revisions. */
function PluginPage({ plugin }: { plugin: string }) {
  const queryClient = useQueryClient();
  const found = useQuery({ queryKey: ['plugins', plugin], queryFn: () => apiFetch<PluginFound>(`/api/v1/plugins/${plugin}`) });
  const data = found.data;
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const answer = await apiFetch<{ said: string }>(`/api/v1/plugins/${plugin}`, { method: 'POST', json: { enabled: enabled ?? data?.enabled ?? false } });
      setEnabled(null);
      await queryClient.invalidateQueries({ queryKey: ['plugins'] });
      setNotice({ tone: 'success', text: answer.said });
    } catch (error) {
      setNotice({ tone: 'danger', text: failure(error) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4">
      <nav aria-label="Breadcrumb" className="text-sm"><a href="/plugins">Plugins</a> / {data?.name ?? plugin}</nav>
      <PageHeader title={data?.name ?? 'Plugin'} description="Configure this plugin and manage its instances."
        actions={<ButtonLink href={`/plugins/${plugin}/instances/new`} primary>Add instance</ButtonLink>} />
      <Said notice={notice} clear={() => setNotice(null)} />
      <Loading found={found} what="The plugin">
        {data && (
          <>
            <Card>
              <form className="flex flex-wrap items-center gap-3" onSubmit={(event) => { event.preventDefault(); void save(); }}>
                <Checkbox id="plugin-enabled" label="Enable this plugin" checked={enabled ?? data.enabled} onCheckedChange={setEnabled} />
                <Button type="submit" disabled={busy}>Save</Button>
              </form>
            </Card>
            {data.instances.length ? data.instances.map((row) => (
              <Card key={row.name}>
                <h2 className="mt-0 text-lg font-semibold">
                  <a href={`/plugins/${plugin}/instances/${row.name}`}>{row.name}</a>{' '}
                  <small className="text-sm font-normal text-text-muted">{row.enabled ? 'Enabled' : 'Disabled'}</small>
                </h2>
                <p className="mb-1"><code>{row.url}</code></p>
                <p className="mb-0 text-sm">
                  Settings: desired {row.revision}, applied {row.applied_revision} · {synced(row)}{row.restart_required ? ' · Adapter restart required' : ''}
                </p>
                {row.error && <p className="mb-0 text-sm text-danger">{row.error}</p>}
              </Card>
            )) : <p className="text-text-muted">Add a local or remote adapter installation to begin.</p>}
          </>
        )}
      </Loading>
    </div>
  );
}

/** What has been typed in an instance's settings form. */
interface Draft { instance: string; url: string; enabled: boolean; sensitivity: string; settings: Record<string, string | boolean>; health: Health }

const draftOf = (data: InstanceFound): Draft => ({
  instance: '', url: data.url, enabled: data.enabled, sensitivity: data.sensitivity, health: { ...data.health },
  settings: Object.fromEntries(data.fields.map((field) => [field.key,
    field.schema.type === 'boolean' ? Boolean(field.value)
      : field.schema.type === 'object' || field.schema.type === 'array' ? JSON.stringify(field.value ?? null, null, 2) : String(field.value ?? '')])),
});

/** One adapter instance (or a new one): connection and settings, health and recovery, operations and its public models. */
function InstancePage({ plugin, instance }: { plugin: string; instance: string }) {
  const queryClient = useQueryClient();
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const fresh = instance === 'new';
  const found = useQuery({ queryKey: ['plugins', plugin, instance], queryFn: () => apiFetch<InstanceFound>(`/api/v1/plugins/${plugin}/instances/${instance}`) });
  const data = found.data;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState('');
  const shown = draft ?? (data ? draftOf(data) : null);
  const change = (next: Partial<Draft>) => shown && setDraft({ ...shown, ...next });

  const act = async (body: Record<string, unknown>) => {
    setBusy(String(body.do));
    setNotice(null);
    try {
      const answer = await apiFetch<{ said: string; instance: string }>(`/api/v1/plugins/${plugin}/instances/${instance}`, { method: 'POST', json: body });
      if (fresh && body.do === 'save') {
        location.assign(`/plugins/${plugin}/instances/${answer.instance}`);
        return;
      }
      if (body.do === 'save') setDraft(null);
      await queryClient.invalidateQueries({ queryKey: ['plugins', plugin] });
      setNotice({ tone: 'success', text: answer.said });
    } catch (error) {
      setNotice({ tone: 'danger', text: failure(error) });
    } finally {
      setBusy('');
    }
  };
  const capable = (what: string) => Boolean(data?.plugin.capabilities.includes(what));

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4">
      <nav aria-label="Breadcrumb" className="text-sm">
        <a href="/plugins">Plugins</a> / <a href={`/plugins/${plugin}`}>{data?.plugin.name ?? plugin}</a> / {fresh ? 'New instance' : instance}
      </nav>
      <PageHeader title={fresh ? 'New instance' : instance} description="Configure an adapter instance and its model access."
        actions={fresh ? undefined : <ButtonLink href={`/plugins/${plugin}/instances/${instance}/installer`}>Download Linux installer</ButtonLink>} />
      <Said notice={notice} clear={() => setNotice(null)} />
      <Loading found={found} what="The instance">
        {data && shown && (
          <>
            {!fresh && (
              <p className="m-0">
                Settings: <strong>desired {data.revision}</strong>, applied {data.applied_revision} · {synced(data)}
                {data.restart_required && <> · <span className="text-warning">Restart the adapter service on its machine to apply its listening address/port.</span></>}
              </p>
            )}
            {data.error && <Alert tone="warning" title={data.error} />}
            <Card title="Connection and settings">
              <form className="flex flex-col gap-3" onSubmit={(event) => {
                event.preventDefault();
                if (!event.currentTarget.reportValidity()) return;
                void act({ do: 'save', ...shown });
              }}>
                {fresh && (
                  <Labelled id="instance-name" label="Instance name">
                    <Input id="instance-name" required pattern="[a-z][a-z0-9_\-]{0,47}" placeholder="local" value={shown.instance} onChange={(event) => change({ instance: event.target.value })} />
                  </Labelled>
                )}
                <Labelled id="instance-url" label="Adapter HTTP URL">
                  <Input id="instance-url" type="url" required value={shown.url} onChange={(event) => change({ url: event.target.value })} />
                  <p className="m-0 text-sm text-text-muted">The address turnstile reaches, locally or remotely. Use the listening port configured below.</p>
                </Labelled>
                <Checkbox id="instance-enabled" label="Enable this instance" checked={shown.enabled} onCheckedChange={(on) => change({ enabled: on })} />
                <Labelled id="instance-sensitivity" label="Maximum request sensitivity">
                  <NativeSelect id="instance-sensitivity" value={shown.sensitivity} onChange={(event) => change({ sensitivity: event.target.value })}
                    choices={data.levels.map((level) => ({ value: level, label: level }))} />
                </Labelled>
                {data.fields.map((field) => {
                  const id = `setting-${field.key}`;
                  const label = field.key.replace(/_/g, ' ');
                  const value = shown.settings[field.key];
                  const set = (next: string | boolean) => change({ settings: { ...shown.settings, [field.key]: next } });
                  const kind = field.schema.type;
                  return (
                    <div key={field.key} className="flex flex-col gap-1">
                      {kind === 'boolean' ? <Checkbox id={id} label={label} checked={value === true} onCheckedChange={set} /> : (
                        <Labelled id={id} label={label}>
                          {field.schema.enum ? (
                            <NativeSelect id={id} value={String(value)} onChange={(event) => set(event.target.value)}
                              choices={field.schema.enum.map((one) => ({ value: one, label: one || 'Profile default' }))} />
                          ) : kind === 'object' || kind === 'array' ? (
                            <TextArea id={id} rows={5} className="font-mono" value={String(value)} onChange={(event) => set(event.target.value)} />
                          ) : (
                            <Input id={id} className={MONO.includes(field.key) ? 'font-mono' : undefined} value={String(value)} onChange={(event) => set(event.target.value)}
                              {...(kind === 'integer' || kind === 'number' ? { type: 'number', min: field.schema.minimum ?? 0, max: field.schema.maximum } : {})} />
                          )}
                        </Labelled>
                      )}
                      {field.schema.description && <small className="text-text-muted">{field.schema.description}</small>}
                    </div>
                  );
                })}
                <h3 className="mb-0 text-base font-semibold">Health and recovery</h3>
                <Labelled id="health-interval" label="Polling interval (seconds)">
                  <Input id="health-interval" type="number" min={5} max={86400} value={String(shown.health.interval)}
                    onChange={(event) => change({ health: { ...shown.health, interval: Number(event.target.value) } })} />
                </Labelled>
                {HEALTH.filter(([, , needs]) => capable(needs)).map(([key, label]) => (
                  <Switch key={key} id={`health-${key}`} label={label} checked={shown.health[key] === true}
                    onCheckedChange={(on) => change({ health: { ...shown.health, [key]: on } })} />
                ))}
                <p className="m-0 text-sm text-text-muted">Health controls operate the external service. The adapter's installed OS service handles its own process recovery.</p>
                <div><Button type="submit" variant="primary" disabled={Boolean(busy)}>{fresh ? 'Add instance' : 'Save settings'}</Button></div>
              </form>
            </Card>
            {!fresh && (
              <>
                <Card title="Operations">
                  <div className="flex flex-wrap gap-2">
                    <Button disabled={Boolean(busy)} onClick={() => void act({ do: 'sync' })}>Synchronize settings</Button>
                    {capable('models') && <Button disabled={Boolean(busy)} onClick={() => void act({ do: 'discover' })}>Discover profiles/models</Button>}
                    {capable('health') && <Button disabled={Boolean(busy)} onClick={() => void act({ do: 'health' })}>Check health</Button>}
                    {capable('start') && data.health.allow_start && <Button disabled={Boolean(busy)} onClick={() => void act({ do: 'start' })}>Start service</Button>}
                    {capable('restart') && data.health.allow_restart && (
                      <TwoClickButton label="Restart service" confirm="Restart the service now? Active runs may be interrupted." disabled={Boolean(busy)} onConfirm={() => void act({ do: 'restart' })} />
                    )}
                  </div>
                  {data.health_result && (
                    <p className="mb-0 mt-3">
                      External service: {data.health_result.external?.state} · {data.health_result.active_runs} active runs · Checked {formatInstant(data.health_checked_at, preferences)}
                      {data.health_result.external?.chat_available ? ' · CLI chat available' : ''}
                    </p>
                  )}
                </Card>
                <PublicModels data={data} busy={Boolean(busy)} act={act} />
              </>
            )}
          </>
        )}
      </Loading>
    </div>
  );
}

function PublicModels({ data, busy, act }: { data: InstanceFound; busy: boolean; act: (body: Record<string, unknown>) => Promise<void> }) {
  const [typed, setTyped] = useState<Record<string, { alias: string; enabled: boolean }>>({});
  const [profile, setProfile] = useState('');
  return (
    <Card title="Public models">
      <p className="mt-0 text-sm text-text-muted"><Badge tone="neutral">Adaptor</Badge></p>
      {data.models.length ? data.models.map((model) => {
        const shown = typed[model.profile] ?? { alias: model.alias, enabled: model.enabled };
        const id = `alias-${model.profile}`;
        return (
          <form key={model.profile} className="mb-3 flex flex-wrap items-end gap-2 border-b border-border pb-3"
            onSubmit={(event) => { event.preventDefault(); void act({ do: 'model', profile: model.profile, ...shown }).then(() => setTyped(({ [model.profile]: _, ...rest }) => rest)); }}>
            <Labelled id={id} className="min-w-64 flex-1"
              label={<>{model.label} · <code>{model.profile}</code>{!model.available && <span className="text-warning"> Unavailable in latest discovery</span>}</>}>
              <Input id={id} required value={shown.alias} onChange={(event) => setTyped((before) => ({ ...before, [model.profile]: { ...shown, alias: event.target.value } }))} />
            </Labelled>
            <Checkbox id={`enabled-${model.profile}`} label="Enabled" checked={shown.enabled}
              onCheckedChange={(on) => setTyped((before) => ({ ...before, [model.profile]: { ...shown, enabled: on } }))} />
            <Button type="submit" disabled={busy}>Save model</Button>
          </form>
        );
      }) : <p className="text-text-muted">Discover profiles/models, or add an explicit entry.</p>}
      <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => { event.preventDefault(); void act({ do: 'add-model', profile }).then(() => setProfile('')); }}>
        <Labelled id="underlying-profile" label="Underlying profile/model ID" className="min-w-64 flex-1">
          <Input id="underlying-profile" required placeholder="Profile or model ID" value={profile} onChange={(event) => setProfile(event.target.value)} />
        </Labelled>
        <Button type="submit" disabled={busy}>Add entry</Button>
      </form>
      <p className="mb-0 mt-3 text-sm text-text-muted">Renaming a public name preserves its underlying profile. Update restricted model allowlists when changing a name.</p>
    </Card>
  );
}
