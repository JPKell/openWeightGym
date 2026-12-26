import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Badge, Button, Card, Input, PageHeader, Skeleton, StatTile } from '@jpkell/ui';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Labelled } from '../components/Labelled';
import { Pills, ViewLink } from '../components/links';
import { NativeSelect } from '../components/NativeSelect';
import { TwoClickButton } from '../components/TwoClickButton';
import { keepInAddress, useAddressState } from '../hooks/address';

export interface CloudModel { theirs: string; in?: number; out?: number; vision?: boolean; json_schema?: boolean; systemone?: boolean }
export interface CloudAccount {
  index: number; name: string; url: string; provider: string; mark: string; ceiling: number | null; spent: number;
  state: 'key' | 'limit' | 'ready'; status: string; percent: number; endpoint_context: string; models: Record<string, CloudModel>; key: boolean;
}
/** `GET /api/v1/cloud-apis` (`cloud_apis_api` in `weightroom/app.py`). */
export interface CloudFound { accounts: CloudAccount[]; endpoints: number; models: number; spent: number }
interface Row { ours: string; theirs: string; capability: string; in: string; out: string }
/** One account's unsent changes, by form: the add form's `name`, `connection` (url), `key`, `models` (the whole table), `limits` (ceiling), `offers`. */
interface Drafts { name?: string; url?: string; key?: string; rows?: Row[]; known?: string[]; ceiling?: string; offers?: string[] }

const SECTIONS = [['connection', '01', 'Connection'], ['access', '02', 'API key'], ['models', '03', 'Models'], ['limits', '04', 'Spending & removal']] as const;
const PRESETS = [['OpenRouter', 'https://openrouter.ai/api/v1'], ['OpenAI', 'https://api.openai.com/v1'], ['Together', 'https://api.together.xyz/v1'],
  ['Groq', 'https://api.groq.com/openai/v1'], ['Fireworks', 'https://api.fireworks.ai/inference/v1'], ['TypeSafe Jev', 'https://api.typesafe.ai/v1'],
  ['Featherless', 'https://api.featherless.ai/v1']];
const STATES = ['all', 'ready', 'key', 'limit'];
const CAPABILITIES = [{ value: 'text', label: 'Text' }, { value: 'vision', label: 'Vision' }, { value: 'schema', label: 'Vision + JSON Schema' }, { value: 'classifier', label: 'Classifier' }];
const EMPTY: Row = { ours: '', theirs: '', capability: 'text', in: '', out: '' };

const failure = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);
const dollars = (value: number) => `$${value.toFixed(2)}`;
const capability = (model: CloudModel) => (model.systemone ? 'classifier' : model.vision ? (model.json_schema ? 'schema' : 'vision') : 'text');
export const rowsOf = (account: CloudAccount): Row[] => [...Object.entries(account.models).map(([ours, model]) => ({
  ours, theirs: model.theirs, capability: capability(model), in: model.in === undefined ? '' : String(model.in), out: model.out === undefined ? '' : String(model.out),
})), EMPTY];

/** An unsent models table with the service models added since it was started (those not in `known`, nor in it). */
export function withAdded(rows: Row[], known: string[], account: CloudAccount): Row[] {
  return [...rows, ...rowsOf(account).filter((row) => row.theirs && !known.includes(row.theirs) && !rows.some((one) => one.theirs === row.theirs))];
}

function Unsaved({ form, on }: { form: string; on: boolean }) {
  return <span className="text-sm text-text-muted" data-draft={form}>{on ? 'Unsaved changes' : ''}</span>;
}

/**
 * Cloud APIs (Models → Cloud APIs): independent accounts at outside OpenAI-compatible services, each with its own
 * endpoint, write-only API key, offered models and prices, and rolling 24-hour spending limit. The account, its
 * settings group (`section`), the directory filters (`find`, `state`) and an open add form (`open=add`) are kept in
 * the address; unsent changes stay with each account while switching, and saving one group keeps the others' drafts.
 */
export function CloudApis() {
  const queryClient = useQueryClient();
  const [chosen] = useAddressState('account', '');
  const [sectionAsked] = useAddressState('section', 'connection');
  const [find, setFind] = useAddressState('find', '');
  const [stateAsked, setState] = useAddressState('state', 'all');
  const [open, setOpen] = useAddressState('open', '');
  const [offersAsked, setOffersAsked] = useAddressState('offers', '');
  const section = SECTIONS.some(([key]) => key === sectionAsked) ? sectionAsked : 'connection';
  const stateFilter = STATES.includes(stateAsked) ? stateAsked : 'all';
  const found = useQuery({ queryKey: ['cloud-apis'], queryFn: () => apiFetch<CloudFound>('/api/v1/cloud-apis'), placeholderData: keepPreviousData });
  const [drafts, setDrafts] = useState<Record<string, Drafts>>({});
  const [said, setSaid] = useState<{ text: string; failed: boolean } | null>(null);
  const [round, setRound] = useState(0);
  const data = found.data;
  const accounts = data?.accounts ?? [];
  const account = accounts.find((one) => one.name === chosen) ?? accounts[0];
  const adding = open === 'add' || (!!data && !accounts.length);

  // Accounts that are gone keep no drafts.
  useEffect(() => {
    if (!data) return;
    const names = new Set(data.accounts.map((one) => one.name));
    setDrafts((all) => (Object.keys(all).every((name) => name === '@add' || names.has(name)) ? all
      : Object.fromEntries(Object.entries(all).filter(([name]) => name === '@add' || names.has(name)))));
  }, [data]);

  const draftOf = (name: string): Drafts => drafts[name] ?? {};
  const change = (name: string, next: Drafts) => setDrafts((all) => {
    const merged = { ...all[name], ...next };
    for (const field of Object.keys(next) as (keyof Drafts)[]) if (next[field] === undefined) delete merged[field];
    const { [name]: _, ...rest } = all;
    return Object.keys(merged).length ? { ...rest, [name]: merged } : rest;
  });
  const send = async (body: Record<string, unknown>, done: () => void) => {
    try {
      const answer = await apiFetch<{ said: string }>('/api/v1/cloud-apis', { method: 'POST', json: body });
      done();
      setSaid({ text: answer.said, failed: false });
      await queryClient.invalidateQueries({ queryKey: ['cloud-apis'] });
      return true;
    } catch (error) {
      setSaid({ text: failure(error, 'The change could not be saved. Try again.'), failed: true });
      return false;
    } finally {
      setRound((one) => one + 1);
    }
  };
  const choose = (name: string) => { setSaid(null); keepInAddress({ account: name, offers: null }); };

  const words = find.trim().toLocaleLowerCase();
  const shown = accounts.filter((one) => `${one.name} ${one.url} ${one.provider}`.toLocaleLowerCase().includes(words) && (stateFilter === 'all' || one.state === stateFilter));
  const groups = [...new Set(shown.map((one) => one.provider))].map((provider) => [provider, shown.filter((one) => one.provider === provider)] as const);

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-4" data-cloud-apis data-cloud-account={account?.name ?? ''} data-cloud-section={section}>
      <PageHeader title="Cloud APIs" actions={<Button variant="primary" data-add aria-controls="add-account" aria-expanded={adding} onClick={() => setOpen('add')}>+ Add account</Button>} />
      {data && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" role="group" aria-label="Cloud account summary">
          <StatTile label="Accounts" value={accounts.length} />
          <StatTile label="Endpoints" value={data.endpoints} />
          <StatTile label="Offered models" value={data.models} />
          <StatTile label="Spent / 24h" value={dollars(data.spent)} />
        </div>
      )}
      <div id="cloud-said" role="status" aria-live="polite">{said && <Alert tone={said.failed ? 'danger' : 'success'} title={said.text} />}</div>
      {found.isError && <Alert tone="danger" title={failure(found.error, 'Cloud APIs could not be loaded. Try again.')} />}
      {found.isPending && <Skeleton lines={8} />}
      {data && adding && (
        <AddAccount draft={draftOf('@add')} change={(next) => change('@add', next)} cancel={accounts.length ? () => setOpen('') : undefined}
          add={(body) => send({ do: 'add', ...body }, () => { change('@add', { name: undefined, url: undefined, ceiling: undefined }); keepInAddress({ open: null, account: body.name, section: 'access' }); })} />
      )}
      {data && !accounts.length && !adding && <p>No cloud API is configured.</p>}
      {data && accounts.length > 0 && account && (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <Input type="search" id="search" aria-label="Find an account or endpoint" placeholder="Find an account or endpoint…" className="min-w-56 flex-1" value={find} onChange={(event) => setFind(event.target.value)} />
            <NativeSelect id="status-filter" aria-label="Account state" value={stateFilter} onChange={(event) => setState(event.target.value)}
              choices={[{ value: 'all', label: 'All accounts' }, { value: 'ready', label: 'Key installed · within limit' }, { value: 'key', label: 'Needs API key' }, { value: 'limit', label: 'Limit reached' }]} />
            <span className="ml-auto text-sm text-text-muted" id="result-count" role="status" aria-live="polite">{shown.length} of {accounts.length} accounts</span>
          </div>
          <div className="grid gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
            <aside aria-label="Cloud accounts" className="flex flex-col gap-3">
              <div className="flex items-center justify-between text-xs font-semibold uppercase text-text-muted"><span>Your accounts</span><Badge>{accounts.length}</Badge></div>
              <div id="account-choices" className="flex flex-col gap-3">
                {groups.map(([provider, ones]) => (
                  <section key={provider} aria-label={provider}>
                    <div className="mb-1 text-xs font-semibold uppercase text-text-muted">{provider}</div>
                    {ones.map((one) => (
                      <ViewLink key={one.name} href={`/cloud-apis?account=${encodeURIComponent(one.name)}&section=${section}`} go={() => choose(one.name)}
                        data-cloud-choice={one.name} data-cloud-state={one.state} aria-current={one.name === account.name ? 'true' : undefined}
                        className={`flex items-center gap-3 rounded-md px-2 py-2 text-text no-underline hover:bg-surface-sunken ${one.name === account.name ? 'bg-highlight-soft' : ''}`}>
                        <Identity account={one} />
                        <span className="ml-auto flex items-center gap-2">
                          {drafts[one.name] && <span className="text-sm text-text-muted" data-draft-mark>Draft</span>}
                          <span aria-label={one.status} className={one.state === 'ready' ? 'text-success' : 'text-warning'}>{one.state === 'ready' ? '●' : '!'}</span>
                        </span>
                      </ViewLink>
                    ))}
                  </section>
                ))}
              </div>
              {!shown.length && <p className="m-0 text-sm text-text-muted" data-no-accounts>No matching accounts. Clear the search or choose All accounts.</p>}
              <Button data-add onClick={() => setOpen('add')} aria-controls="add-account" aria-expanded={adding}>+ Add another account</Button>
              <p className="m-0 text-sm text-text-muted">A separate key, model list and spending limit for every account. Unsaved drafts stay here while you switch.</p>
            </aside>
            <Editor key={account.name} account={account} section={section} setSection={(next) => keepInAddress({ section: next, offers: null }, { section: 'connection' })}
              draft={draftOf(account.name)} change={(next) => change(account.name, next)} send={send} round={round}
              offersOpen={offersAsked === account.name} discover={() => keepInAddress({ section: 'models', offers: account.name })} closeOffers={() => setOffersAsked('')} />
          </div>
        </>
      )}
    </div>
  );
}

function Identity({ account }: { account: CloudAccount }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-md bg-surface-sunken text-xs font-semibold">{account.mark}</span>
      <span className="min-w-0"><strong className="block break-words">{account.name}</strong><small className="block text-text-muted">{account.provider}</small></span>
    </span>
  );
}

function AddAccount({ draft, change, cancel, add }: {
  draft: Drafts; change: (next: Drafts) => void; cancel?: () => void; add: (body: { name: string; url: string; ceiling: string }) => Promise<boolean>;
}) {
  const [name, setName] = useState(draft.name ?? '');
  useEffect(() => { document.getElementById('new-name')?.focus(); }, []);
  useEffect(() => {
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape' && cancel) cancel(); };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [cancel]);
  const submit = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); void add({ name, url: draft.url ?? '', ceiling: draft.ceiling ?? '' }); };
  return (
    <section id="add-account" aria-labelledby="add-account-title">
      <Card title={<span id="add-account-title">Add cloud account</span>}>
        <p className="mt-0 text-sm text-text-muted">Use a unique name for every account. Endpoints can be shared.</p>
        <form id="add-form" className="flex flex-col gap-3" onSubmit={submit}>
          <Labelled id="new-provider" label="Provider preset">
            <NativeSelect id="new-provider" value="" onChange={(event) => { if (event.target.value) change({ url: event.target.value }); }}
              choices={[{ value: '', label: 'Custom endpoint' }, ...PRESETS.map(([label, url]) => ({ value: url, label }))]} />
          </Labelled>
          <Labelled id="new-name" label="Unique account name">
            <Input id="new-name" name="name" value={name} pattern="[a-z0-9][a-z0-9\-]{0,39}" maxLength={40} placeholder="openrouter-research" required autoCapitalize="none" spellCheck={false}
              onChange={(event) => { setName(event.target.value); change({ name: event.target.value || undefined }); }} />
            <p className="m-0 text-sm text-text-muted">Lowercase letters, digits and dashes. For example, openrouter-personal and openrouter-work.</p>
          </Labelled>
          <Labelled id="new-url" label="API endpoint">
            <Input id="new-url" name="url" type="url" required autoCapitalize="none" spellCheck={false} value={draft.url ?? ''} onChange={(event) => change({ url: event.target.value || undefined })} />
          </Labelled>
          <Labelled id="new-ceiling" label="Daily spending limit · USD">
            <Input id="new-ceiling" name="ceiling" type="number" min={0} step="any" placeholder="No limit" value={draft.ceiling ?? ''} onChange={(event) => change({ ceiling: event.target.value || undefined })} />
            <p className="m-0 text-sm text-text-muted">Optional. Each account has its own rolling 24-hour limit.</p>
          </Labelled>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" name="do" variant="primary">Add account & continue to key</Button>
            {cancel && <Button id="cancel-add" onClick={cancel}>Cancel</Button>}
          </div>
        </form>
      </Card>
    </section>
  );
}

/** The chosen account's settings, one group at a time, each saved on its own. */
function Editor({ account, section, setSection, draft, change, send, round, offersOpen, discover, closeOffers }: {
  account: CloudAccount; section: string; setSection: (section: string) => void; draft: Drafts; change: (next: Drafts) => void;
  send: (body: Record<string, unknown>, done: () => void) => Promise<boolean>; round: number; offersOpen: boolean; discover: () => void; closeOffers: () => void;
}) {
  const name = account.name;
  const rows = draft.rows ? withAdded(draft.rows, draft.known ?? [], account) : rowsOf(account);
  // An unsent table remembers the service models it started from, so models added since (Add selected models) join it.
  const known = draft.known ?? Object.values(account.models).map((model) => model.theirs);
  const setRows = (next: Row[]) => change({ rows: next, known });
  const setRow = (index: number, next: Partial<Row>) => setRows(rows.map((row, at) => (at === index ? { ...row, ...next } : row)));
  const offers = useQuery({ queryKey: ['cloud-offers', name], queryFn: () => apiFetch<{ models: string[]; why: string }>(`/api/v1/cloud-apis/${encodeURIComponent(name)}/models`), enabled: offersOpen });
  const [offerFind, setOfferFind] = useState('');
  const have = Object.values(account.models).map((model) => model.theirs);
  const ticked = draft.offers ?? [];
  const panel = (key: string, children: ReactNode) => <div id={`panel-${key}`} data-panel={key} hidden={section !== key}>{children}</div>;
  const submit = (handler: () => void) => (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); handler(); };
  return (
    <section id="account-editor" aria-label="Account settings" className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span aria-hidden="true" className="flex size-12 shrink-0 items-center justify-center rounded-md bg-surface-sunken font-semibold">{account.mark}</span>
          <div className="min-w-0">
            <span className="text-xs font-semibold uppercase text-text-muted">{account.provider}</span>
            <h2 id="editor-title" className="m-0 break-words text-xl font-semibold">{name}</h2>
          </div>
        </div>
        <span id="editor-status"><Badge tone={account.state === 'ready' ? 'success' : 'warning'}>{account.status}</Badge></span>
      </div>
      <Pills label="Settings groups" items={SECTIONS.map(([key, number, label]) => ({
        label: `${number} · ${label}`, href: `/cloud-apis?account=${encodeURIComponent(name)}&section=${key}`, current: key === section, go: () => setSection(key),
      }))} />
      {panel('connection', (
        <>
          <Card title="Connection">
            <p className="mt-0 text-sm text-text-muted">A distinct account, even when the endpoint is shared.</p>
            <form id="connection-form" className="flex flex-col gap-3" onSubmit={submit(() => void send({ do: 'save', name, url: draft.url ?? account.url }, () => change({ url: undefined })))}>
              <Labelled id={`url-${account.index}`} label="API endpoint">
                <Input id={`url-${account.index}`} name="url" type="url" className="font-mono" required autoCapitalize="none" spellCheck={false}
                  value={draft.url ?? account.url} onChange={(event) => change({ url: event.target.value === account.url ? undefined : event.target.value })} />
                <p className="m-0 text-sm text-text-muted">Use the full base address, including /v1 where required.</p>
              </Labelled>
              <Labelled id="account-id" label="Account name">
                <Input id="account-id" value={name} readOnly />
                <p className="m-0 text-sm text-text-muted">The unique saved name identifies this account. Other accounts can use the same endpoint with their own key, models and spending limit.</p>
              </Labelled>
              <div className="flex items-center gap-3"><Button type="submit" variant="primary">Save connection</Button><Unsaved form="connection" on={draft.url !== undefined} /></div>
            </form>
          </Card>
          <div className="flex flex-wrap items-center gap-3 rounded-md bg-surface-sunken p-3">
            <div className="min-w-0 flex-1"><strong>One endpoint. Separate accounts.</strong><p id="endpoint-context" className="m-0 text-sm text-text-muted">{account.endpoint_context}</p></div>
            <ViewLink href={`/cloud-apis?account=${encodeURIComponent(name)}&section=access`} go={() => setSection('access')}>Manage API key →</ViewLink>
          </div>
        </>
      ))}
      {panel('access', (
        <>
          <Card title="API key">
            <p className="mt-0 text-sm text-text-muted">Credentials belong to this account alone.</p>
            <p id="key-state" role="status" data-kind={account.key ? 'ready' : 'key'}>{account.key ? 'API key installed.' : 'No API key installed. Install a key to use this account’s models.'}</p>
            {/* A typed key is sent once and never kept: `round` gives a fresh, empty field after every save. */}
            <form key={round} id="key-form" className="flex flex-col gap-3" onSubmit={(event) => {
              event.preventDefault();
              const field = event.currentTarget.elements.namedItem('api_key') as HTMLInputElement;
              void send({ do: 'key', name, api_key: field.value }, () => undefined);
            }}>
              <Labelled id={`key-${account.index}`} label={account.key ? 'Replace API key' : 'API key'}>
                <Input id={`key-${account.index}`} name="api_key" type="password" autoComplete="new-password" autoCapitalize="none" spellCheck={false} maxLength={8192} required />
                <p className="m-0 text-sm text-text-muted">The saved key is never displayed. A replacement applies to new requests immediately.</p>
              </Labelled>
              <div><Button type="submit" variant="primary">{account.key ? 'Update API key' : 'Install API key'}</Button></div>
            </form>
          </Card>
          <Alert tone="info" title="With a key installed, open Models to choose which models this account offers." />
        </>
      ))}
      {panel('models', (
        <>
          <Card title="Models & pricing">
            <p className="mt-0 text-sm text-text-muted">Choose the names callers use and the fallback token prices. Prices are USD per million tokens, used when the service does not report a cost. Empty a local name to remove a model.</p>
            <form id="models-form" onSubmit={submit(() => void send({ do: 'models', name, models: rows }, () => change({ rows: undefined, known: undefined })))}>
              <div className="mb-3 overflow-x-auto">
                <table className="w-full border-collapse text-sm" aria-label="Local names, service model IDs and input/output token prices">
                  <thead><tr className="border-b border-border text-left">{['Our name', 'Service model ID', 'Price in', 'Price out'].map((head) => <th key={head} scope="col" className="px-2 py-2 font-semibold">{head}</th>)}</tr></thead>
                  <tbody id="model-rows">
                    {rows.map((row, index) => { const saved = index < Object.keys(account.models).length; return (
                      <tr key={index} data-model-row>
                        <td className="px-2 py-2 align-top"><Input name="ours" value={row.ours} placeholder="Name shown here" aria-label={saved ? 'our name' : "another model's name here"} autoCapitalize="none" spellCheck={false} onChange={(event) => setRow(index, { ours: event.target.value })} /></td>
                        <td className="px-2 py-2 align-top">
                          <Input name="theirs" value={row.theirs} placeholder="Model ID at the service" aria-label={saved ? "the service's name" : 'its name at the service'} autoCapitalize="none" spellCheck={false} onChange={(event) => setRow(index, { theirs: event.target.value })} />
                          <NativeSelect name="extraction_capability" className="mt-2" aria-label={`${saved ? row.ours : 'New model'} image extraction support`} value={row.capability} onChange={(event) => setRow(index, { capability: event.target.value })} choices={CAPABILITIES} />
                        </td>
                        <td className="px-2 py-2 align-top"><Input name="in" value={row.in} inputMode="decimal" aria-label={saved ? 'price in' : 'its price in'} onChange={(event) => setRow(index, { in: event.target.value })} /></td>
                        <td className="px-2 py-2 align-top"><Input name="out" value={row.out} inputMode="decimal" aria-label={saved ? 'price out' : 'its price out'} onChange={(event) => setRow(index, { out: event.target.value })} /></td>
                      </tr>
                    ); })}
                  </tbody>
                </table>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button type="submit" name="do" variant="primary">Save models</Button>
                <Button id="add-model-row" onClick={() => setRows([...rows, EMPTY])}>+ Model row</Button>
                <Button id="discover" onClick={discover}>Discover models</Button>
                <Unsaved form="models" on={draft.rows !== undefined} />
              </div>
            </form>
          </Card>
          {offersOpen && (
            <section id="offers" aria-labelledby="offers-title">
              <Card title={<span id="offers-title">Available models</span>} actions={<Button aria-label="Close available models" onClick={closeOffers}>Close</Button>}>
                <p className="mt-0 text-sm text-text-muted">Select the models to offer from this account.</p>
                {offers.isPending && <Skeleton lines={3} />}
                {offers.isError && <Alert tone="danger" title={failure(offers.error, 'The service’s models could not be read. Try again.')} />}
                {offers.data?.why && <Alert tone="danger" title={offers.data.why} />}
                {offers.data && !offers.data.why && (
                  <form id="offers-form" onSubmit={submit(() => void send({ do: 'offer', name, offer: ticked }, () => change({ offers: undefined })))}>
                    <Input type="search" className="mb-3" aria-label="Find a model" placeholder={`Find one of its ${offers.data.models.length} models`} value={offerFind} onChange={(event) => setOfferFind(event.target.value)} />
                    <div className="mb-3 flex max-h-96 flex-col gap-1 overflow-y-auto" id="offers-list">
                      {offers.data.models.length ? offers.data.models.filter((theirs) => theirs.toLocaleLowerCase().includes(offerFind.trim().toLocaleLowerCase())).map((theirs) => (
                        <label key={theirs} className="flex items-center gap-2 break-all">
                          <input type="checkbox" name="offer" value={theirs} disabled={have.includes(theirs)} checked={have.includes(theirs) || ticked.includes(theirs)}
                            onChange={(event) => change({ offers: event.target.checked ? [...ticked, theirs] : ticked.filter((one) => one !== theirs).length ? ticked.filter((one) => one !== theirs) : undefined })} />
                          {theirs}
                        </label>
                      )) : <p className="m-0 text-sm text-text-muted">No models returned by this service.</p>}
                    </div>
                    <Button type="submit" variant="primary" disabled={!ticked.length}>Add selected models</Button>
                  </form>
                )}
              </Card>
            </section>
          )}
        </>
      ))}
      {panel('limits', (
        <>
          <Card title="Daily spending">
            <p className="mt-0 text-sm text-text-muted">A rolling 24-hour limit for this account, in USD.</p>
            <div className="flex flex-wrap items-baseline gap-3"><strong id="spend-value" className="text-2xl">{dollars(account.spent)}</strong>
              <span className="text-sm text-text-muted" id="spend-note">{Object.keys(account.models).length} model{Object.keys(account.models).length === 1 ? '' : 's'} · {dollars(account.spent)} in the last 24 hours{account.ceiling ? ` of ${dollars(account.ceiling)}` : ''}</span></div>
            <progress id="editor-progress" className="my-3 w-full" max={100} value={account.percent} aria-label="Daily spending limit used" />
            {account.state === 'limit' && <div className="mb-3"><Alert tone="warning" title="Daily limit reached. This account’s models are refused until rolling 24-hour spending falls below its limit." /></div>}
            <form id="limits-form" className="flex flex-col gap-3" onSubmit={submit(() => void send({ do: 'save', name, ceiling: draft.ceiling ?? (account.ceiling === null ? '' : String(account.ceiling)) }, () => change({ ceiling: undefined })))}>
              <Labelled id={`ceiling-${account.index}`} label="Daily spending limit (USD)">
                <Input id={`ceiling-${account.index}`} name="ceiling" type="number" min={0} step="any" placeholder="No limit"
                  value={draft.ceiling ?? (account.ceiling === null ? '' : String(account.ceiling))} onChange={(event) => change({ ceiling: event.target.value === (account.ceiling === null ? '' : String(account.ceiling)) ? undefined : event.target.value })} />
                <p className="m-0 text-sm text-text-muted">Leave empty for no limit. This does not set a provider billing limit.</p>
              </Labelled>
              <div className="flex items-center gap-3"><Button type="submit" variant="primary">Save spending limit</Button><Unsaved form="limits" on={draft.ceiling !== undefined} /></div>
            </form>
          </Card>
          <Card title="Remove account">
            <div id="remove-form">
              <p className="mt-0 text-sm text-text-muted">Removes this account, its installed key and its offered models from openWeightGym. Other accounts at the same endpoint are kept. The provider account is not deleted.</p>
              <TwoClickButton label="Remove account" confirm="Are you sure?" ariaLabel={`Remove ${name}`} variant="danger"
                onConfirm={() => void send({ do: 'remove', name }, () => keepInAddress({ account: null, section: null }))} />
            </div>
          </Card>
        </>
      ))}
    </section>
  );
}
