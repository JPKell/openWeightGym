import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Badge, Button, Card, Checkbox, Input, PageHeader, Skeleton, Switch, TextArea } from '@jpkell/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { shellQuery } from '../api';
import { CredentialForms, type CredentialEntry } from '../components/CredentialForms';
import { DisclosureCard } from '../components/DisclosureCard';
import { Labelled } from '../components/Labelled';
import { ButtonLink } from '../components/links';
import { NativeSelect } from '../components/NativeSelect';
import { Table, Td, Tr } from '../components/Table';
import { TwoClickButton } from '../components/TwoClickButton';
import { draftFor, readArguments, ToolArguments, ToolResult, type ArgumentDraft, type ToolResultValue, type ToolSchema } from '../components/ToolArguments';
import { keepInAddress, useAddressState } from '../hooks/address';
import { formatInstant, type TimePreferences } from '../time';
import { shown, wordsOf, type SettingRow, type SettingsSection } from './settings/api';
import { SectionCard, SettingsFilter, useSectionSaves } from './settings/Sections';

const LEVELS = ['normal', 'sensitive', 'restricted'] as const;

interface RemoteField { name: string; label: string; kind: string; choices: string[]; default: string | boolean }
interface RemoteServer {
  name: string; url: string; description: string; level: string; public: boolean; app_client_id: string; toolset: string;
  credential: { saved: boolean; changed: string | null }; shadowed: boolean; changed: boolean; state: string;
  [field: string]: unknown;
}
export interface ToolsFound {
  seen: string | null;
  call_timeout: number;
  servers: { name: string; description: string; level: string; target: string }[];
  server_source: string;
  tools: { name: string; server_level: string; level: string; schema: ToolSchema & { name?: string; description?: string; inputSchema?: ToolSchema } }[];
  toolsets: Record<string, string[]>;
  changed: { tool_levels: boolean; toolsets: boolean };
  try_sets: string[];
  sections: SettingsSection[];
  may_restart: boolean;
  remote: null | { available: boolean; label: string; credential_label: string; fields: RemoteField[]; servers: RemoteServer[] };
  web_credentials: CredentialEntry[] | null;
}

const toolsQuery = { queryKey: ['tools'] as const, queryFn: () => apiFetch<ToolsFound>('/api/v1/tools') };
const STATES: Record<string, string> = {
  ready: 'Ready', pending: 'Waiting to apply', unavailable: 'Unavailable — check the remote service and key',
  file: 'Machine-file or built-in server takes precedence',
};
type Notice = { tone: 'success' | 'danger'; text: string } | null;
/** Names typed one to a line, or with commas between them, as `names_in` reads them. */
const lines = (text: string) => text.split(/[\n,]/).map((name) => name.trim()).filter(Boolean);
const failure = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);

/**
 * Tools (Settings → Tools): the tool service and its servers, the site-managed remote MCP servers and the web search
 * key (superusers), the tool settings, each tool's level, the tool sets, Try a tool and the recorded tool
 * descriptions. What is typed in a form stays until it is saved or the page is left; a save says beside its button
 * whether it was taken.
 */
export function Tools() {
  const queryClient = useQueryClient();
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const found = useQuery(toolsQuery);
  const data = found.data;
  const refetch = () => queryClient.invalidateQueries({ queryKey: ['tools'] });
  const [query, setQuery] = useAddressState('q');
  const [changedOnly, setChangedOnly] = useAddressState('changed');
  const [said] = useAddressState('said');
  const [failed] = useAddressState('failed');
  const [refused] = useAddressState('refused');
  const clearFilters = () => keepInAddress({ q: null, changed: null });
  const saves = useSectionSaves({ refetch, invalid: clearFilters });
  const words = wordsOf(query);
  const filtering = words.length > 0 || changedOnly === '1';
  const visible = (row: SettingRow) => shown(row, saves.drafts, words, changedOnly === '1');
  const settings = (data?.sections ?? []).flatMap((section) => section.programs.flatMap((program) => program.settings));
  const count = settings.filter(visible).length;
  const remoteWords = 'remote mcp servers';
  const remoteShown = !filtering || (changedOnly !== '1' && words.every((word) => remoteWords.includes(word)))
    || Boolean(data?.remote?.servers.some((row) => (changedOnly !== '1' || row.changed || row.credential.saved) && words.every((word) => `${remoteWords} ${row.name}`.toLowerCase().includes(word))));
  const credentialMatches = (data?.web_credentials ?? []).filter((one) => words.every((word) => `${one.label} ${one.name}`.toLowerCase().includes(word)) && (changedOnly !== '1' || one.saved)).length;

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4">
      <PageHeader title="Tools" description="Manage available tools, access levels and connection checks." />
      <p className="m-0"><a href="/docs/modules/toollocker">ToolLocker setup and adding tools</a>: requirements, control node installation, a Python tool example and troubleshooting.</p>
      {said && (
        <Alert tone={failed ? 'danger' : 'success'} title={said}
          action={<Button variant="ghost" onClick={() => keepInAddress({ said: null, failed: null, refused: null })}>Dismiss</Button>} />
      )}
      {found.isError && <Alert tone="danger" title="Tools could not be loaded">{failure(found.error, 'Try again in a moment.')}</Alert>}
      {found.isPending && <Skeleton lines={8} />}
      {data && (
        <>
          <ToolService data={data} preferences={preferences} />
          {(settings.length > 0 || data.remote) && (
            <SettingsFilter query={query} setQuery={setQuery} changedOnly={changedOnly === '1'} setChangedOnly={(on) => setChangedOnly(on ? '1' : '')}
              shownCount={count} total={settings.length} clear={clearFilters} />
          )}
          {filtering && count === 0 && !remoteShown && !credentialMatches && (
            <p className="text-text-muted" role="status" data-settings-no-match>No matching settings. Clear the filters to see every tool setting.</p>
          )}
          {data.remote && <div hidden={!remoteShown}><RemoteServers remote={data.remote} refetch={refetch} preferences={preferences} /></div>}
          {data.web_credentials && (
            <CredentialForms title="Web search credentials" base="/tools/credentials" program="toollocker" entries={data.web_credentials}
              preferences={preferences} refused={refused} available={!data.web_credentials[0]?.unavailable} words={words} changedOnly={changedOnly === '1'} />
          )}
          {data.sections.map((section) => (
            <SectionCard key={section.key} section={section} saves={saves} mayRestart={data.may_restart} preferences={preferences}
              filtering={filtering} visible={visible} />
          ))}
          {!filtering && <ToolLevels data={data} refetch={refetch} />}
          {!filtering && <ToolSets data={data} refetch={refetch} />}
          {!filtering && <TryTool data={data} />}
          {!filtering && <Descriptions data={data} />}
        </>
      )}
    </div>
  );
}

function ToolService({ data, preferences }: { data: ToolsFound; preferences: TimePreferences }) {
  return (
    <Card title="Tool service">
      <p className="mt-0 text-sm text-text-muted">
        {data.seen ? `Configuration reported ${formatInstant(data.seen, preferences)} · Call timeout ${data.call_timeout} s` : 'The tool service has not reported its configuration yet.'}
      </p>
      <h3 className="text-base font-semibold">Servers</h3>
      <Table label="Servers" head={['Name', 'Description', 'Command or address', 'Sensitivity']} empty="No reported servers.">
        {data.servers.map((server) => (
          <Tr key={server.name}>
            <Td>{server.name}</Td><Td>{server.description}</Td><Td><code>{server.target}</code></Td><Td>{server.level}</Td>
          </Tr>
        ))}
      </Table>
      <p className="mb-0 text-sm text-text-muted">
        Machine-file servers and their descriptions are set in <code>{data.server_source}</code> on the gateway host (the control node, when
        ToolLocker runs there), and change when the tool service restarts.
      </p>
      <div className="mt-3"><ButtonLink href="/settings/machine?machine=front">Tool service settings</ButtonLink></div>
    </Card>
  );
}

/** The site-managed remote MCP servers, each with its own editor, and one to add a server (superusers only). */
function RemoteServers({ remote, refetch, preferences }: { remote: NonNullable<ToolsFound['remote']>; refetch: () => Promise<unknown>; preferences: TimePreferences }) {
  return (
    <Card title={remote.label}>
      <div id="remote-servers" className="flex flex-col gap-4">
        <p className="m-0 text-sm text-text-muted">
          Live · Superusers only. URL servers are stored on the control node; machine-file servers and built-in tools take precedence on a name
          clash. Private servers need a write-only bearer key. Public servers require HTTPS. Commands stay in the machine file. Active calls
          finish when a server is replaced or removed.
        </p>
        {!remote.available ? (
          <p role="status" className="m-0 text-text-muted">The control node tool service is unavailable. Reconnect before editing remote servers; changes are never queued.</p>
        ) : (
          <>
            {remote.servers.length ? remote.servers.map((row) => <RemoteEditor key={row.name} row={row} remote={remote} refetch={refetch} preferences={preferences} />)
              : <p className="m-0 text-text-muted">No site-managed remote servers.</p>}
            <RemoteEditor key="new" remote={remote} refetch={refetch} preferences={preferences} />
          </>
        )}
      </div>
    </Card>
  );
}

function RemoteEditor({ row, remote, refetch, preferences }: { row?: RemoteServer; remote: NonNullable<ToolsFound['remote']>; refetch: () => Promise<unknown>; preferences: TimePreferences }) {
  const name = row?.name ?? '';
  const prefix = `remote-${name || 'new'}`;
  const start = () => Object.fromEntries(remote.fields.map((field) => [field.name, row ? (row[field.name] ?? field.default) : field.default])) as Record<string, string | boolean>;
  const [values, setValues] = useState(start);
  const [credential, setCredential] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const form = useRef<HTMLFormElement>(null);

  const send = async (operation: 'save' | 'remove' | 'remove-key') => {
    if (operation === 'save' && form.current && !form.current.reportValidity()) return;
    setBusy(true);
    setNotice(null);
    const { name: typedName, ...server } = values;
    try {
      const answer = await apiFetch<{ said: string }>('/api/v1/tools/remotes', { method: 'POST', json: { operation, name: name || typedName, server, credential } });
      setCredential('');
      if (!name && operation === 'save') setValues(start());
      await refetch();
      setNotice({ tone: 'success', text: answer.said });
    } catch (error) {
      setCredential('');
      setNotice({ tone: 'danger', text: failure(error, 'The control node tool service is unavailable. No change was queued.') });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form ref={form} className="rounded-md border border-border p-3" data-setting-changed={row?.changed || row?.credential.saved ? 'true' : 'false'}
      onSubmit={(event) => { event.preventDefault(); void send('save'); }}>
      <h3 className="mt-0 text-base font-semibold">{name || 'Add a remote server'}</h3>
      {row && <p className="text-sm" role="status"><Badge tone={row.state === 'ready' ? 'success' : 'neutral'}>{STATES[row.state] ?? 'Waiting to apply'}</Badge></p>}
      {row?.shadowed && <p className="text-sm text-text-muted">A machine-file server or built-in tool has this name and takes precedence. These site values remain saved.</p>}
      <div className="grid gap-3 md:grid-cols-2">
        {remote.fields.map((field) => {
          const id = `${prefix}-${field.name}`;
          const value = values[field.name];
          const set = (next: string | boolean) => setValues((before) => ({ ...before, [field.name]: next }));
          if (field.kind === 'bool') return <div key={field.name} className="pt-6"><Switch id={id} label={field.label} checked={value === true} onCheckedChange={set} /></div>;
          return (
            <Labelled key={field.name} id={id} label={field.label}>
              {field.choices.length ? (
                <NativeSelect id={id} value={String(value)} onChange={(event) => set(event.target.value)} choices={field.choices.map((one) => ({ value: one, label: one }))} />
              ) : (
                <Input id={id} value={String(value ?? '')} type={field.name === 'url' ? 'url' : 'text'} autoComplete="off"
                  required={field.name === 'name' || field.name === 'url'} readOnly={Boolean(name) && field.name === 'name'}
                  onChange={(event) => set(event.target.value)} />
              )}
            </Labelled>
          );
        })}
        <Labelled id={`${prefix}-key`} label={remote.credential_label}>
          <Input id={`${prefix}-key`} type="password" autoComplete="new-password" value={credential} onChange={(event) => setCredential(event.target.value)}
            placeholder={row?.credential.saved ? 'Saved; leave blank to keep it' : ''} />
          <p className="m-0 text-sm text-text-muted">
            {row?.credential.saved ? `Saved${row.credential.changed ? `, last changed ${formatInstant(row.credential.changed, preferences)}` : ''}. ` : ''}
            Blank keeps the saved key. Registered app calls require this key and HTTPS.
          </p>
        </Labelled>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" disabled={busy}>{name ? 'Save server' : 'Add server'}</Button>
        {name && <TwoClickButton label="Remove server" confirm="Remove this site-managed server? Its saved key is retained." variant="danger"
          disabled={busy} onConfirm={() => void send('remove')} />}
        {name && row?.credential.saved && <TwoClickButton label={`Remove saved key · ${name}`} variant="danger" disabled={busy}
          confirm="Remove this server’s saved key? Private calls will stop until a key is saved." onConfirm={() => void send('remove-key')} />}
        {notice && <span role="status" className={notice.tone === 'danger' ? 'text-sm text-danger' : 'text-sm text-success'}>{notice.text}</span>}
      </div>
    </form>
  );
}

/** Each tool's level: its server's unless one is chosen here. */
function ToolLevels({ data, refetch }: { data: ToolsFound; refetch: () => Promise<unknown> }) {
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const levelOf = (tool: ToolsFound['tools'][number]) => typed[tool.name] ?? tool.level;
  const unsent = data.tools.some((tool) => typed[tool.name] !== undefined && typed[tool.name] !== tool.level);
  const save = async () => {
    setBusy(true);
    try {
      const answer = await apiFetch<{ said: string }>('/api/v1/tools', { method: 'POST', json: { do: 'levels', levels: Object.fromEntries(data.tools.map((tool) => [tool.name, levelOf(tool)])) } });
      setTyped({});
      await refetch();
      setNotice({ tone: 'success', text: answer.said });
    } catch (error) {
      setNotice({ tone: 'danger', text: failure(error, 'The levels could not be saved. Try again.') });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="Tool levels">
      <div data-setting-changed={data.changed.tool_levels ? 'true' : 'false'}>
        <p className="mt-0 text-text-muted">
          A tool's level is its server's unless one is chosen here, higher or lower. A caller sees a tool only if their group's highest level of
          work is at least the tool's, and from <code>sensitive</code> up each call is kept in full.
        </p>
        <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <Table label="Tool levels" head={['Tool', 'Level']} empty="No tool descriptions on record yet.">
            {data.tools.map((tool, index) => (
              <Tr key={tool.name}>
                <Td><label htmlFor={`level-${index + 1}`}><code>{tool.name}</code></label></Td>
                <Td>
                  <NativeSelect id={`level-${index + 1}`} value={levelOf(tool)} onChange={(event) => { const next = event.target.value; setTyped((before) => ({ ...before, [tool.name]: next })); }}
                    choices={[{ value: '', label: `as its server (${tool.server_level})` }, ...LEVELS.map((level) => ({ value: level, label: level }))]} />
                </Td>
              </Tr>
            ))}
          </Table>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Button type="submit" variant="primary" disabled={busy || !data.tools.length}>Save levels</Button>
            <span role="status" className={notice?.tone === 'danger' ? 'text-sm text-danger' : notice ? 'text-sm text-success' : 'text-sm text-text-muted'}>
              {notice?.text ?? (unsent ? 'Unsaved changes.' : '')}
            </span>
          </div>
        </form>
      </div>
    </Card>
  );
}

/** The tool sets, one tool to a line, each with Remove, and a new one. Saved whole. */
function ToolSets({ data, refetch }: { data: ToolsFound; refetch: () => Promise<unknown> }) {
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [dropped, setDropped] = useState<Record<string, boolean>>({});
  const [newName, setNewName] = useState('');
  const [newTools, setNewTools] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const names = Object.keys(data.toolsets);
  const textOf = (name: string) => typed[name] ?? data.toolsets[name].join('\n');
  const unsent = names.some((name) => dropped[name] || (typed[name] !== undefined && lines(typed[name]).join('\n') !== data.toolsets[name].join('\n'))) || Boolean(newName.trim());
  const save = async () => {
    const sets = Object.fromEntries(names.filter((name) => !dropped[name]).map((name) => [name, lines(textOf(name))]));
    const fresh = newName.trim();
    if (fresh) {
      if (!/^[a-z0-9][a-z0-9-]*$/.test(fresh) || fresh in sets) {
        setNotice({ tone: 'danger', text: `${fresh}: a tool set's name is lowercase letters, digits and dashes, and not one there is.` });
        return;
      }
      sets[fresh] = lines(newTools);
    }
    if (Object.values(sets).some((tools) => !tools.length)) {
      setNotice({ tone: 'danger', text: 'A tool set needs at least one tool. Tick Remove to take one away.' });
      return;
    }
    setBusy(true);
    try {
      const answer = await apiFetch<{ said: string }>('/api/v1/tools', { method: 'POST', json: { do: 'toolsets', sets } });
      setTyped({}); setDropped({}); setNewName(''); setNewTools('');
      await refetch();
      setNotice({ tone: 'success', text: answer.said });
    } catch (error) {
      setNotice({ tone: 'danger', text: failure(error, 'The tool sets could not be saved. Try again.') });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="Tool sets">
      <div data-setting-changed={data.changed.toolsets ? 'true' : 'false'}>
        <p className="mt-0 text-text-muted">
          A tool set offers only the tools it lists, one to a line; <code>*</code> stands for anything, as in <code>files__*</code>. A harness uses one
          at <code>/mcp/NAME</code>, or chooses several on any address with the header <code>X-ToolLocker-Sets: code,email</code>. A set only narrows:
          it never shows a tool the caller's group and account are not shown. Which tools a group is shown is set on its group page.
        </p>
        <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <div className="grid gap-4 md:grid-cols-2">
            {names.map((name, index) => (
              <div key={name} className="flex flex-col gap-1.5">
                <label htmlFor={`set-${index + 1}`} className="text-sm font-semibold"><code>{name}</code> <small className="text-text-muted">/mcp/{name}</small></label>
                <TextArea id={`set-${index + 1}`} rows={3} className="font-mono" value={textOf(name)}
                  onChange={(event) => { const next = event.target.value; setTyped((before) => ({ ...before, [name]: next })); }} />
                <Checkbox id={`drop-${index + 1}`} label={`Remove ${name}`} checked={Boolean(dropped[name])} onCheckedChange={(on) => setDropped((before) => ({ ...before, [name]: on }))} />
              </div>
            ))}
            <div className="flex flex-col gap-1.5">
              <Labelled id="new_set" label="New tool set">
                <Input id="new_set" placeholder="code" pattern="[a-z0-9][a-z0-9\-]*" value={newName} onChange={(event) => setNewName(event.target.value)} />
              </Labelled>
              <label htmlFor="new_tools" className="sr-only">Its tools</label>
              <TextArea id="new_tools" rows={3} className="font-mono" placeholder={'files__*\nnas__read_file'} value={newTools} onChange={(event) => setNewTools(event.target.value)} />
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Button type="submit" variant="primary" disabled={busy}>Save tool sets</Button>
            <span role="status" className={notice?.tone === 'danger' ? 'text-sm text-danger' : notice ? 'text-sm text-success' : 'text-sm text-text-muted'}>
              {notice?.text ?? (unsent ? 'Unsaved changes.' : '')}
            </span>
          </div>
        </form>
      </div>
    </Card>
  );
}

interface McpTool { name: string; description?: string; inputSchema?: ToolSchema }

/** Try a tool: connect as oneself to all one's tools or one tool set, choose a tool, fill in its arguments and call it. */
function TryTool({ data }: { data: ToolsFound }) {
  const [toolset, setToolset] = useState('');
  const [level, setLevel] = useState('normal');
  const [trace, setTrace] = useState('');
  const [tools, setTools] = useState<McpTool[]>([]);
  const [chosen, setChosen] = useState('');
  const [state, setState] = useState('Connect to list the tools your account may use.');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, ArgumentDraft>>({});
  const [result, setResult] = useState<ToolResultValue | null>(null);
  const session = useRef('');
  const number = useRef(0);
  const tool = tools.find((one) => one.name === chosen);
  const schema = tool?.inputSchema ?? {};
  const draft = drafts[chosen] ?? draftFor(schema);

  const ask = async (method: string, params: object, set = toolset) => {
    const { answer, session: started } = await apiFetch<{ answer: { result?: Record<string, unknown>; error?: string | { message: string } }; session: string }>(
      '/api/v1/tools/message', { method: 'POST', json: { message: { jsonrpc: '2.0', id: ++number.current, method, params }, toolset: set,
        'mcp-session-id': session.current, 'x-loadcoach-trace': trace, 'x-loadcoach-sensitivity': level } });
    if (answer.error) throw new Error(typeof answer.error === 'string' ? answer.error : answer.error.message);
    if (method === 'initialize') session.current = started;
    return answer.result ?? {};
  };

  const connect = async (set = toolset) => {
    session.current = '';
    setTools([]); setChosen(''); setResult(null); setStatus(''); setBusy(true);
    setState('Connecting…');
    try {
      await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'WeightRoom', version: '1' } }, set);
      const listed = ((await ask('tools/list', {}, set)).tools ?? []) as McpTool[];
      setTools(listed);
      setChosen(listed[0]?.name ?? '');
      setState(`${listed.length} tools available to your account.`);
    } catch (error) {
      setState(error instanceof Error ? error.message : 'ToolLocker is not answering.');
    } finally {
      setBusy(false);
    }
  };

  const call = async () => {
    let args: Record<string, unknown>;
    try { args = readArguments(schema, draft); } catch (error) { setStatus((error as Error).message); return; }
    setBusy(true); setStatus('Waiting…');
    try {
      const answer = await ask('tools/call', { name: chosen, arguments: args }) as ToolResultValue;
      setResult(answer);
      setStatus(answer.isError ? 'Tool failed or refused.' : 'Returned.');
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'ToolLocker is not answering.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="Try a tool">
      <div id="tools-console" className="flex flex-col gap-3">
        <div className="grid items-end gap-3 md:grid-cols-[2fr_1.5fr_1.5fr_auto]">
          <Labelled id="tools-set" label="Tool set">
            <NativeSelect id="tools-set" value={toolset} disabled={busy}
              onChange={(event) => { setToolset(event.target.value); void connect(event.target.value); }}
              choices={[{ value: '', label: 'All allowed tools' }, ...data.try_sets.map((name) => ({ value: name, label: name }))]} />
          </Labelled>
          <Labelled id="tools-level" label="Sensitivity">
            <NativeSelect id="tools-level" value={level} onChange={(event) => setLevel(event.target.value)} choices={LEVELS.map((one) => ({ value: one, label: one }))} />
          </Labelled>
          <Labelled id="tools-trace" label="Trace">
            <Input id="tools-trace" maxLength={100} value={trace} onChange={(event) => setTrace(event.target.value)} />
          </Labelled>
          <Button id="tools-connect" variant="primary" disabled={busy} onClick={() => void connect()}>Connect</Button>
        </div>
        <p id="tools-state" className="m-0 text-sm text-text-muted" role="status">{state}</p>
        <Labelled id="tools-tool" label="Tool">
          <NativeSelect id="tools-tool" value={chosen} onChange={(event) => setChosen(event.target.value)} choices={tools.map((one) => ({ value: one.name, label: one.name }))} />
        </Labelled>
        <p id="tools-description" className="m-0 text-text-muted">{tool?.description ?? ''}</p>
        {tool && <ToolArguments schema={schema} draft={draft} onChange={(next) => setDrafts((before) => ({ ...before, [chosen]: next }))} />}
        <div className="flex flex-wrap items-center gap-3">
          <Button id="tools-call" variant="primary" disabled={!tool || busy} onClick={() => void call()}>Call</Button>
          <span id="tools-status" role="status">{status}</span>
        </div>
        <h3 className="m-0 text-base font-semibold">Result</h3>
        <ToolResult result={result} />
      </div>
    </Card>
  );
}

function Descriptions({ data }: { data: ToolsFound }) {
  const [open, setOpen] = useState(false);
  return (
    <DisclosureCard title="Recorded tool descriptions" open={open} onToggle={setOpen}>
      {data.tools.length ? data.tools.map((tool) => (
        <details key={tool.name} className="mb-2">
          <summary className="cursor-pointer"><code>{tool.name}</code></summary>
          <pre className="whitespace-pre-wrap rounded-md border border-border bg-surface-sunken p-2 text-sm">{JSON.stringify(tool.schema, null, 2)}</pre>
        </details>
      )) : <p className="m-0 text-text-muted">No tool descriptions on record yet.</p>}
    </DisclosureCard>
  );
}
