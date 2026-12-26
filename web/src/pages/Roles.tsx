import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Button, Card, Input, PageHeader, Skeleton } from '@jpkell/ui';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { copyText } from '../clipboard';
import { DisclosureCard } from '../components/DisclosureCard';
import { Labelled } from '../components/Labelled';
import { ViewLink } from '../components/links';
import { NativeSelect } from '../components/NativeSelect';
import { TwoClickButton } from '../components/TwoClickButton';
import { keepInAddress, useAddressState } from '../hooks/address';
import { More } from './settings/SettingField';

export interface Evidence {
  benchmark: string; raw: number | null; normalized: number | null; weight: number; reason?: string; share: number; contribution: number | null;
  run?: string; warnings: string[];
}
/** One candidate as LoadCoach's pick explains it (`GET /loadcoach/pick`). */
export interface Candidate {
  name: string; weight: number; score: number; routing_score?: number; quality: number | null; warm: boolean; resident: boolean; context?: number;
  why_not?: string; fit?: string; evictions?: string[]; speed?: number | null; load?: number | null; decision?: string; estimated_seconds?: number | null;
  estimate?: { wait_seconds: number | null; work_seconds: number | null }; fallback?: string; evidence: Evidence[];
  reliability: { factor: number; state: string; reason: string; regression?: boolean };
  loaded_factor?: number; fast_loaded_factor?: number; fast_preference_seconds?: number;
}
export interface Pick { picked: string | null; because: string; models: Candidate[] }
export interface Role {
  name: string; models: Record<string, number>; loaded_bonus?: number; fast_loaded_bonus?: number; benchmarks?: Record<string, number>;
  benchmark_shares: Record<string, number>; missing?: string; stale?: string; max_age_days?: number;
  requires?: { pictures?: boolean; tools?: boolean; stays?: boolean; tokens?: number };
}
export interface Definition { id: string; name: string; direction: string; summary: string }
/** `GET /api/v1/roles` (`roles_api` in `weightroom/app.py`). */
export interface RolesFound {
  roles: string[]; role: Role | null; picks: Record<string, Pick>; models: string[]; benchmarks: Definition[];
  presets: Record<string, Record<string, number>>; publication_warning: string;
}
/** A role's settings as its form holds them: every value as typed. */
export interface Draft {
  models: { name: string; weight: string }[]; loaded: string; fast: string; benchmarks: Record<string, string>;
  missing: string; stale: string; age: string; tokens: string; pictures: boolean; tools: boolean; stays: boolean;
}

const MODES = [{ value: '', label: 'Default · balanced preference' }, { value: ':best', label: 'Best · highest preference' },
  { value: ':available', label: 'Available · prefer ready models' }, { value: ':fast', label: 'Fast · prefer a quicker answer' }];
const MODE_NOTES: Record<string, string> = {
  '': 'Your model weights, benchmark evidence, and reliability determine preference. Eligible loaded local models get the bonus you set.',
  ':best': 'Highest base score, even if loading or waiting is needed.',
  ':available': 'Prefer the highest-ranked ready model. If none are ready, load the highest-ranked candidate.',
  ':fast': 'Prefer speed using work estimates and the loaded-model reuse preference.',
};
const failure = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);
const round = (value: number | null | undefined, places = 3) => (value === null || value === undefined ? '—' : String(Math.round(value * 10 ** places) / 10 ** places));
/** A model's own page (`model_address`): its name may hold a slash or a colon. */
export const modelHref = (name: string) => `/models/${encodeURIComponent(name).replace(/%2F/g, '/').replace(/%3A/g, ':')}`;
// Numbers compare by value, so a saved 1.0 is the same as the 1 the server keeps.
const same = (value: string) => (/^\s*-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?\s*$/i.test(value) ? String(Number(value)) : value);
export const digest = (draft: Draft) => JSON.stringify({
  ...draft, loaded: same(draft.loaded), fast: same(draft.fast), age: same(draft.age), tokens: same(draft.tokens),
  benchmarks: Object.fromEntries(Object.entries(draft.benchmarks).map(([key, value]) => [key, same(value)])),
  models: [...draft.models].map((model) => ({ ...model, weight: same(model.weight) })).sort((a, b) => a.name.localeCompare(b.name)),
});

/** The saved settings as the form shows them: candidates in the order the pick ranks them, then any it did not score. */
export function savedDraft(role: Role, pick: Pick | undefined, definitions: Definition[]): Draft {
  const ranked = (pick?.models ?? []).map((model) => model.name).filter((name) => name in role.models);
  const order = [...ranked, ...Object.keys(role.models).filter((name) => !ranked.includes(name))];
  const benchmarks = Object.fromEntries([...definitions.map((one) => one.id), ...Object.keys(role.benchmarks ?? {})].map((id) => [id, String(role.benchmarks?.[id] ?? 0)]));
  return {
    models: order.map((name) => ({ name, weight: String(role.models[name]) })), loaded: String(role.loaded_bonus ?? 25), fast: String(role.fast_loaded_bonus ?? 100),
    benchmarks, missing: role.missing ?? 'manual', stale: role.stale ?? 'warn', age: String(role.max_age_days ?? 0), tokens: String(role.requires?.tokens ?? 0),
    pictures: !!role.requires?.pictures, tools: !!role.requires?.tools, stays: !!role.requires?.stays,
  };
}

/** Each benchmark's share of the quality score as the weights stand, or why there is none (role-preferences.js). */
export function shares(weights: Record<string, string>): { shares: Record<string, string>; status: string } {
  const values = Object.entries(weights).map(([id, text]) => [id, text.trim() === '' ? 0 : Number(text)] as const);
  if (values.some(([, value]) => !Number.isFinite(value) || value < 0 || value > 1e100)) {
    return { shares: Object.fromEntries(values.map(([id]) => [id, 'Invalid weights'])), status: 'Use finite weights from 0 to 1e100.' };
  }
  const scale = Math.max(0, ...values.map(([, value]) => value));
  const total = scale ? values.reduce((sum, [, value]) => sum + value / scale, 0) : 0;
  const chosen = values.filter(([, value]) => value > 0).length;
  return {
    shares: Object.fromEntries(values.map(([id, value]) => [id, value > 0 ? `${((value / scale / total) * 100).toFixed(1)}% share` : 'Ignored'])),
    status: `${chosen} benchmarks selected.${total ? '' : ' Manual model weights decide quality order.'}`,
  };
}

/**
 * Roles (Models → Roles): one name an app asks for, answered by the best eligible model among the role's weighted
 * candidates. The chosen role is kept in the address (`role`); unsent changes stay with each role while switching,
 * with Discard. The preview shows what the saved settings would pick now for each way of asking.
 */
export function Roles() {
  const queryClient = useQueryClient();
  const [chosen] = useAddressState('role', '');
  const found = useQuery({ queryKey: ['roles', chosen], queryFn: () => apiFetch<RolesFound>(`/api/v1/roles${chosen ? `?role=${encodeURIComponent(chosen)}` : ''}`), placeholderData: keepPreviousData });
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [said, setSaid] = useState<{ text: string; failed: boolean } | null>(null);
  const [creating, setCreating] = useState<boolean | null>(null);
  const [mode, setMode] = useState('');
  const data = found.data;
  const role = data?.role ?? null;

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (Object.keys(drafts).length) event.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [drafts]);
  // Roles that are gone keep no drafts.
  useEffect(() => {
    if (!data) return;
    setDrafts((all) => (Object.keys(all).every((name) => data.roles.includes(name)) ? all : Object.fromEntries(Object.entries(all).filter(([name]) => data.roles.includes(name)))));
  }, [data]);

  const send = async (body: Record<string, unknown>, done?: () => void) => {
    try {
      const answer = await apiFetch<{ said: string }>('/api/v1/roles', { method: 'POST', json: body });
      done?.();
      setSaid({ text: answer.said, failed: false });
      await queryClient.invalidateQueries({ queryKey: ['roles'] });
    } catch (error) {
      setSaid({ text: failure(error, 'The role could not be saved. Try again.'), failed: true });
    }
  };
  const createOpen = creating ?? (!!data && !data.roles.length);
  const create = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const name = String(form.get('name') ?? '').trim();
    void send({ do: 'add', name, models: { [String(form.get('model') ?? '')]: '1' } }, () => { setCreating(false); keepInAddress({ role: name }); });
  };
  const draftCount = Object.keys(drafts).length;

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-4" data-role-studio data-role={role?.name ?? ''}>
      <PageHeader title="Roles" actions={<Button variant="primary" data-create-role onClick={() => { setCreating(true); setTimeout(() => document.getElementById('new-role')?.focus()); }}>+ Create role</Button>} />
      <div id="role-said" role="status" aria-live="polite">{said && <Alert tone={said.failed ? 'danger' : 'success'} title={said.text} />}</div>
      {found.isError && <Alert tone="danger" title={failure(found.error, 'Roles could not be loaded. Try again.')} />}
      {found.isPending && <Skeleton lines={8} />}
      {data?.publication_warning && <Alert tone="warning" title={data.publication_warning} />}
      {data && (
        <>
          <ol aria-label="How a role works" className="m-0 grid list-none gap-3 p-0 md:grid-cols-3">
            {[['Your app sends', <code key="name" data-request-name>{role?.name ?? 'your role'}</code>, 'A role appears in calling apps just like a model.'],
              ['The role checks', <strong key="checks">Requirements &amp; weights</strong>, ''], ['At request time', <strong key="one">One model is selected</strong>, '']].map(([label, value, note], index) => (
              <li key={index} className="flex gap-3 rounded-md bg-surface-sunken p-3">
                <span aria-hidden="true" className="flex size-7 shrink-0 items-center justify-center rounded-full bg-highlight-soft font-semibold text-highlight">{index + 1}</span>
                <span className="flex flex-col"><small className="text-text-muted">{label}</small>{value}{note && <small className="mt-1 text-text-muted">{note}</small>}</span>
              </li>
            ))}
          </ol>
          <DisclosureCard id="create-role" title="Create role" open={createOpen} onToggle={setCreating}>
            <form className="flex flex-wrap items-end gap-3" onSubmit={create}>
              <Labelled id="new-role" label="New role" className="min-w-48 flex-1">
                <Input id="new-role" name="name" autoCapitalize="none" spellCheck={false} placeholder="such as chat" required maxLength={64} autoComplete="off"
                  pattern="[A-Za-z0-9][A-Za-z0-9._\-]{0,63}" title="Letters, digits, dots, underscores, and dashes. Start with a letter or digit."
                  onInput={(event) => { const field = event.currentTarget; field.setCustomValidity(''); field.setCustomValidity(field.validity.patternMismatch ? field.title : ''); }} />
              </Labelled>
              <Labelled id="first-model" label="Its first model" className="min-w-48 flex-1">
                <NativeSelect id="first-model" name="model" required choices={data.models.map((model) => ({ value: model, label: model }))} />
              </Labelled>
              <Button type="submit" variant="primary" disabled={!data.models.length}>Create role</Button>
              {!data.models.length && <p className="m-0 w-full text-sm text-text-muted">Add a model on the Models page before creating a role.</p>}
            </form>
          </DisclosureCard>
          {role ? (
            <Studio key={role.name} data={data} role={role} draft={drafts[role.name]} drafts={drafts} draftCount={draftCount} mode={mode} setMode={setMode}
              change={(next) => setDrafts(({ [role.name]: _, ...rest }) => (next ? { ...rest, [role.name]: next } : rest))}
              send={send} choose={(name) => { setSaid(null); keepInAddress({ role: name }); }} />
          ) : (
            <Card title="No roles yet."><p className="m-0 text-text-muted">Create role above to give your app one name for a group of models. Until there is one, a model is asked for by its own name.</p></Card>
          )}
        </>
      )}
    </div>
  );
}

function Studio({ data, role, draft, drafts, draftCount, mode, setMode, change, send, choose }: {
  data: RolesFound; role: Role; draft: Draft | undefined; drafts: Record<string, Draft>; draftCount: number; mode: string; setMode: (mode: string) => void;
  change: (draft: Draft | null) => void; send: (body: Record<string, unknown>, done?: () => void) => Promise<void>; choose: (name: string) => void;
}) {
  const name = role.name;
  const pick = data.picks[name];
  const saved = savedDraft(role, pick, data.benchmarks);
  const form = draft ?? saved;
  const changed = !!draft;
  const [tuning, setTuning] = useState(() => !!draft && digest({ ...draft, models: saved.models }) !== digest(saved));
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [adding, setAdding] = useState('');
  const [addWeight, setAddWeight] = useState('1');
  const [copyStatus, setCopyStatus] = useState('');
  const edit = (next: Partial<Draft>) => {
    const merged = { ...form, ...next };
    change(digest(merged) === digest(saved) ? null : merged);
  };
  const facts = Object.fromEntries((pick?.models ?? []).map((model) => [model.name, model]));
  const asked = name + mode;
  const shown = data.picks[asked];
  const benchmarkShares = shares(form.benchmarks);
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const sent = form;
    void send({ do: 'save', name, models: Object.fromEntries(sent.models.map((model) => [model.name, model.weight])), loaded_bonus: sent.loaded, fast_loaded_bonus: sent.fast,
      evidence: { benchmarks: sent.benchmarks, missing: sent.missing, stale: sent.stale, max_age_days: sent.age,
        requires: { pictures: sent.pictures, tools: sent.tools, stays: sent.stays, tokens: sent.tokens } } }, () => change(null));
  };
  const add = () => {
    if (!adding) return;
    edit({ models: [...form.models.filter((model) => model.name !== adding), { name: adding, weight: addWeight }] });
    setAdding('');
    setTimeout(() => document.querySelector<HTMLInputElement>(`[data-role-candidate="${CSS.escape(adding)}"] [data-weight]`)?.focus());
  };
  const listed = form.models.map((model) => model.name);
  return (
    <>
      <div className="grid gap-4 xl:grid-cols-[14rem_minmax(0,1fr)_20rem]">
        <aside aria-label="Your roles" className="flex flex-col gap-2">
          <div className="text-xs font-semibold uppercase text-text-muted">Your roles <span className="ml-1">{data.roles.length}</span></div>
          <nav aria-label="Roles" className="flex flex-col gap-1">
            {data.roles.map((one) => (
              <ViewLink key={one} href={`/roles?role=${encodeURIComponent(one)}`} go={() => choose(one)} data-role-choice={one} aria-label={one} aria-current={one === name ? 'page' : undefined}
                className={`flex items-center gap-2 rounded-md px-2 py-2 text-text no-underline hover:bg-surface-sunken ${one === name ? 'bg-highlight-soft' : ''}`}>
                <span aria-hidden="true" className="flex size-7 shrink-0 items-center justify-center rounded-md bg-surface-sunken text-sm font-semibold">{one[0].toUpperCase()}</span>
                <strong className="min-w-0 break-words">{one}</strong>
                {drafts[one] && <span data-role-draft-mark aria-label="Unsaved changes" className="ml-auto size-2 rounded-full bg-warning" />}
              </ViewLink>
            ))}
          </nav>
          <p className="m-0 text-sm text-text-muted">Apps keep the same name, even when your models change.</p>
          {draftCount > 0 && <p className="m-0 text-sm text-text-muted" data-role-draft-count role="status" aria-live="polite">{draftCount} role{draftCount === 1 ? '' : 's'} with unsaved changes</p>}
        </aside>
        <div className="flex min-w-0 flex-col gap-4">
          <div id="role-identity" className="flex flex-wrap items-end gap-3">
            <Labelled id="role-name" label="Role name:" className="min-w-48 flex-1">
              <Input id="role-name" value={name} readOnly aria-describedby="role-name-hint" />
            </Labelled>
            <div id="role-removal"><TwoClickButton label="Remove the role" confirm="Are you sure?" ariaLabel={`Remove the role ${name}`} variant="danger" onConfirm={() => void send({ do: 'remove', name }, () => keepInAddress({ role: null }))} /></div>
            <p id="role-name-hint" className="m-0 w-full text-sm text-text-muted">Use this name in your app’s model field.</p>
          </div>
          <form id="role-editor" data-role-editor onSubmit={save} className="flex flex-col gap-4">
            <Card title="Which models can answer?">
              <div id="role-models">
                <p className="mt-0 text-sm text-text-muted">Higher weights make a model more preferred. A weight of 0 pauses it.</p>
                <div className="flex flex-col gap-3" data-role-candidates>
                  {form.models.map((model, index) => (
                    <CandidateRow key={model.name} index={index} name={model.name} weight={model.weight} facts={facts[model.name]} picked={!changed && shown?.picked === model.name}
                      setWeight={(weight) => edit({ models: form.models.map((one) => (one.name === model.name ? { ...one, weight } : one)) })}
                      remove={() => { edit({ models: form.models.filter((one) => one.name !== model.name) }); setTimeout(() => document.getElementById('add-role-model')?.focus()); }} />
                  ))}
                </div>
                <p className="mt-3 text-sm text-text-muted" data-role-model-help>Use 0 to pause a model; Remove takes it out of the role. Save to apply changes.</p>
                <div className="mt-3 flex flex-wrap items-end gap-2 border-t border-border pt-3">
                  <Labelled id="add-role-model" label="Add a candidate" className="min-w-48 flex-1">
                    <NativeSelect id="add-role-model" value={adding} onChange={(event) => setAdding(event.target.value)}
                      choices={[{ value: '', label: 'Choose a model…' }, ...[...new Set([...data.models, ...Object.keys(role.models)])].filter((model) => !listed.includes(model)).map((model) => ({ value: model, label: model }))]} />
                  </Labelled>
                  <Labelled id="add-role-weight" label="Weight" className="w-28">
                    <Input id="add-role-weight" type="number" min={0} max={1e100} step="any" inputMode="decimal" value={addWeight} onChange={(event) => setAddWeight(event.target.value)} />
                  </Labelled>
                  <Button data-role-add disabled={!adding} onClick={add}>+ Add model</Button>
                </div>
              </div>
            </Card>
            <DisclosureCard id="role-tuning" title="Fine-tune selection" open={tuning} onToggle={setTuning}
              badge={<span className="text-sm font-normal text-text-muted">Optional · requirements, benchmarks, and loaded-model preferences</span>}>
              <Tuning role={role} form={form} edit={edit} definitions={data.benchmarks} presets={data.presets} shares={benchmarkShares} changed={changed} />
            </DisclosureCard>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" name="do" variant="primary">Save</Button>
              <Button data-role-discard disabled={!changed} onClick={() => change(null)}>Discard changes</Button>
              <span className="text-sm text-text-muted" data-role-save-state role="status" aria-live="polite">{changed ? 'Unsaved changes' : 'No unsaved changes'}</span>
            </div>
          </form>
          <p className="m-0 text-sm text-text-muted" data-role-copy-status role="status" aria-live="polite">{copyStatus}</p>
        </div>
        <aside aria-label="Request preview">
          <Card title="See what gets picked">
            <p className="mt-0 text-sm text-text-muted">Saved settings · current model state</p>
            <Labelled id="role-request-mode" label="How your app asks">
              <NativeSelect id="role-request-mode" value={mode} onChange={(event) => setMode(event.target.value)} choices={MODES} />
            </Labelled>
            {changed && <p className="text-sm text-warning" data-role-preview-stale role="status" aria-live="polite">Unsaved changes. Save to update this preview.</p>}
            {shown && (
              <div data-role-pick={asked} data-picked={shown.picked ?? ''} className="mt-3">
                <div className="flex items-center gap-2"><code>{asked}</code>
                  <Button aria-label={`Copy ${asked}`} onClick={() => copyText(asked).then(() => setCopyStatus(`Copied ${asked}. Paste it into your app’s model field.`),
                    () => setCopyStatus(`Model name: ${asked}. Select and copy it into your app’s model field.`))}>Copy</Button></div>
                <p className="mt-2 text-sm text-text-muted">{MODE_NOTES[mode]}</p>
                <div role="status" aria-live="polite" className="rounded-md bg-surface-sunken p-3">
                  <span className="text-xs font-semibold uppercase text-text-muted" data-role-pick-label>{changed ? 'Last saved pick' : 'Would pick now'}</span>
                  <strong className="block break-words">{shown.picked ? <a href={modelHref(shown.picked)}>{shown.picked}</a> : <span className="text-danger">No eligible model</span>}</strong>
                  <p className="m-0 text-sm">{shown.because}</p>
                </div>
              </div>
            )}
            <p className="mt-3 text-sm text-text-muted">One request → one eligible model. The next request may pick differently as availability changes.</p>
            <More summary="What does this preview check?">
              <p className="mt-0">Uses your permissions, the saved role settings, benchmark evidence, reliability, and current model state. An actual request also checks context, images, tools, and sensitivity requirements.</p>
              <p className="mb-0">Fast mode uses a 400-token output budget. Estimates compare candidates; they are not response-time guarantees.</p>
            </More>
          </Card>
        </aside>
      </div>
      <DisclosureCard id="role-evidence" title="Behind the pick" open={evidenceOpen} onToggle={setEvidenceOpen}
        badge={<span className="text-sm font-normal text-text-muted">Optional · scores, reliability, measurements, and request modes</span>}>
        <div className="flex flex-col gap-3">
          {(pick?.models ?? []).map((model) => <EvidenceCard key={model.name} model={model} role={name} />)}
          <HowModesWork />
        </div>
      </DisclosureCard>
    </>
  );
}

function CandidateRow({ index, name, weight, facts, picked, setWeight, remove }: {
  index: number; name: string; weight: string; facts?: Candidate; picked: boolean; setWeight: (weight: string) => void; remove: () => void;
}) {
  const id = `candidate-${index + 1}-weight`;
  const paused = weight !== '' && Number(weight) === 0;
  return (
    <article data-role-candidate={name} className={`rounded-md border p-3 ${picked ? 'border-highlight' : 'border-border'} ${paused ? 'opacity-75' : ''}`}>
      <div className="flex items-start gap-2">
        <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-md bg-surface-sunken font-semibold">{name[0]?.toUpperCase() || 'M'}</span>
        <div className="min-w-0 flex-1"><strong className="block break-words" data-candidate-name>{name}</strong>
          <span className="text-sm text-text-muted">{facts?.context ? `${facts.context} context tokens` : 'Role candidate'}</span></div>
        <Button aria-label={`Remove ${name} from role`} onClick={remove}>Remove</Button>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <label htmlFor={id} className="text-sm text-text-muted">Preference weight</label>
        <input type="range" min={0} max={10} step={0.1} className="min-w-32 flex-1" value={Math.min(10, Number(weight) || 0)} aria-label={`Adjust preference for ${name}`} onChange={(event) => setWeight(event.target.value)} />
        <Input id={id} name="weight" type="number" min={0} max={1e100} step="any" inputMode="decimal" className="w-28" value={weight} data-weight aria-label={`weight of ${name}`} onChange={(event) => setWeight(event.target.value)} />
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
        <span aria-hidden="true" className={`size-2 rounded-full ${facts?.warm ? 'bg-success' : 'bg-border-strong'}`} />
        <span data-candidate-state>{paused ? 'Paused · weight is 0' : facts ? (facts.warm ? 'Ready now' : facts.resident ? 'Loaded, busy' : 'Not loaded') : 'Save to check availability'}</span>
        {facts && <output className="ml-auto text-text-muted" data-saved-score>Saved score {round(facts.routing_score ?? facts.score)}</output>}
      </div>
      {facts?.why_not && <p className="mt-2 mb-0 text-sm text-warning">{facts.why_not}</p>}
    </article>
  );
}

function Tuning({ role, form, edit, definitions, presets, shares: weighted, changed }: {
  role: Role; form: Draft; edit: (next: Partial<Draft>) => void; definitions: Definition[]; presets: Record<string, Record<string, number>>;
  shares: { shares: Record<string, string>; status: string }; changed: boolean;
}) {
  const name = role.name;
  const preset = (weights: Record<string, number>) => edit({ benchmarks: Object.fromEntries(Object.keys(form.benchmarks).map((id) => [id, String(weights[id] ?? 0)])) });
  const known = definitions.map((one) => one.id);
  return (
    <div className="flex flex-col gap-4">
      <Labelled id={`loaded-${name}`} label="Loaded-model bonus (%)">
        <Input id={`loaded-${name}`} name="loaded_bonus" type="number" min={0} max={100} step="any" value={form.loaded} onChange={(event) => edit({ loaded: event.target.value })} />
        <small className="text-text-muted">For default requests: weighted quality and reliability × (1 + bonus / 100) for an eligible loaded local model, even if busy. Default 25%; 0 disables the bonus. Capability and access requirements still apply. :best keeps quality order; :available and :fast keep their own rules.</small>
      </Labelled>
      <Labelled id={`fast-loaded-${name}`} label="Fast loaded-model bonus (%)">
        <Input id={`fast-loaded-${name}`} name="fast_loaded_bonus" type="number" min={0} max={500} step="any" value={form.fast} onChange={(event) => edit({ fast: event.target.value })} />
        <small className="text-text-muted">For :fast only: default 100% gives a loaded local model ×2 preference, in addition to avoiding its reload time. 0 disables the extra reuse preference. It does not reduce measured latency or bypass role requirements.</small>
      </Labelled>
      <h3 className="m-0 text-base font-semibold">Required for this role</h3>
      <div className="flex flex-wrap items-end gap-4">
        <Labelled id={`context-${name}`} label="Minimum context tokens" className="w-48">
          <Input id={`context-${name}`} name="requires-tokens" type="number" min={0} max={100000000} step={1} value={form.tokens} onChange={(event) => edit({ tokens: event.target.value })} />
        </Labelled>
        {([['pictures', 'Images'], ['tools', 'Tool calls'], ['stays', 'Keep requests local']] as const).map(([key, label]) => (
          <label key={key} className="flex items-center gap-2"><input type="checkbox" name={`requires-${key}`} checked={form[key]} onChange={(event) => edit({ [key]: event.target.checked })} /> {label}</label>
        ))}
      </div>
      <h3 className="m-0 text-base font-semibold">Benchmark preferences for {name}</h3>
      <p className="m-0 text-sm text-text-muted">These weights apply only to <strong>{name}</strong>. Use 0 to ignore a benchmark; 3 gives it three times the influence of 1. For example, code at 3 and instructions at 1 make up 75% and 25% of the quality score. Multiplying all weights by the same factor keeps the same balance. Model weights above are a separate preference.</p>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => preset(presets.coding ?? {})}>Use coding weights</Button>
        <Button onClick={() => preset(presets.chat ?? {})}>Use chat weights</Button>
        <Button onClick={() => preset({})}>Ignore all benchmarks</Button>
      </div>
      <p className="m-0 text-sm text-text-muted">Editable starting points: Coding emphasizes code reading, structured answers and instruction following; Chat emphasizes instructions, recall and generation speed. They set other benchmark weights to 0 in this role. Code reading does not measure code generation or tool use. Use <strong>Save</strong> to apply changes.</p>
      <p className="m-0 text-sm text-text-muted" data-benchmark-status aria-live="polite">{weighted.status}{changed ? ' Unsaved changes: save this role to update its model preview.' : ''}</p>
      <div className="grid gap-3 md:grid-cols-3" data-benchmark-weights>
        {Object.keys(form.benchmarks).map((id) => {
          const definition = definitions.find((one) => one.id === id);
          return (
            <div key={id} className="flex flex-col gap-1">
              <label className="text-sm font-semibold" htmlFor={`bench-${name}-${id}`}>{definition ? definition.name : `${id} (definition unavailable)`}
                {definition && <small className="ml-1 font-normal text-text-muted">{definition.direction === 'high' ? 'higher' : 'lower'} is better</small>}</label>
              <Input id={`bench-${name}-${id}`} name="benchmark-weight" type="number" min={0} max={1e100} step="any" data-benchmark-id={id} value={form.benchmarks[id]}
                onChange={(event) => edit({ benchmarks: { ...form.benchmarks, [id]: event.target.value } })} />
              {definition && <small className="text-text-muted">{id === 'abstention' ? 'Answer from a passage and mark unsupported answers as missing.' : definition.summary}</small>}
              <output className="text-sm" data-benchmark-share={id} aria-label={`quality share of ${definition?.name ?? id} for ${name}`}>{weighted.shares[id]}</output>
            </div>
          );
        })}
        <Labelled id={`missing-${name}`} label="Missing or incompatible evidence">
          <NativeSelect id={`missing-${name}`} name="missing" value={form.missing} onChange={(event) => edit({ missing: event.target.value })}
            choices={[{ value: 'manual', label: 'Use manual weight' }, { value: 'exclude', label: 'Exclude the model' }]} />
        </Labelled>
        <Labelled id={`stale-${name}`} label="Engine, machine or age warning">
          <NativeSelect id={`stale-${name}`} name="stale" value={form.stale} onChange={(event) => edit({ stale: event.target.value })}
            choices={[{ value: 'warn', label: 'Use evidence with a warning' }, { value: 'exclude', label: 'Treat as missing evidence' }]} />
        </Labelled>
        <Labelled id={`age-${name}`} label="Maximum evidence age (days)">
          <Input id={`age-${name}`} name="max_age_days" type="number" min={0} max={36500} step="any" value={form.age} onChange={(event) => edit({ age: event.target.value })} />
          <small className="text-text-muted">0 disables the age limit.</small>
        </Labelled>
      </div>
      {known.length === 0 && <p className="m-0 text-sm text-text-muted">No benchmark definitions are available.</p>}
      <p className="m-0 text-sm text-text-muted">The model preview reflects saved weights. Scores normalize to 0–100% among your permitted candidates, respecting high/low direction; equal results receive 50%. Each normalized score contributes its displayed share to quality; the final score is model weight × (1 + quality), a multiplier from 1 to 2. If any selected measurement is unusable, the missing-evidence policy applies to the whole quality score. Edit benchmark formulas and directions on <a href="/benchmarks/manage">Benchmarks</a>. Routing uses the saved result snapshot on compute.</p>
    </div>
  );
}

function EvidenceCard({ model, role }: { model: Candidate; role: string }) {
  return (
    <Card title={model.name}>
      <div className="grid gap-3 text-sm lg:grid-cols-[7fr_5fr]">
        <div className="flex flex-col gap-1">
          <span>{round(model.score)}{model.quality !== null && <small className="block">Quality {round(model.quality * 100, 1)}%</small>}</span>
          <small>Reliability ×{round(model.reliability.factor)} · {model.reliability.state} · <a href={`/reliability?model=${encodeURIComponent(model.name)}&role=${encodeURIComponent(role)}`}>report</a></small>
          {model.loaded_factor !== undefined ? (
            <>
              <small>Loaded ×{round(model.loaded_factor)} · ordinary-role score {round(model.routing_score)}</small>
              <small>Fast reuse ×{round(model.fast_loaded_factor)} · weighted speed comparison {round(model.fast_preference_seconds, 1)}</small>
            </>
          ) : <small className="text-warning">Loaded-model weights need the matching compute update.</small>}
          <small className="text-text-muted">{model.reliability.reason}</small>
          {model.reliability.regression && <small className="text-warning">Recent reliability regression; inspect the report.</small>}
          {model.fallback && <small className="text-text-muted">{model.fallback}</small>}
          {model.evidence.map((one) => (
            <small key={one.benchmark}>{one.benchmark}: {one.normalized !== null ? `${round(one.raw)} → ${round(one.normalized * 100, 1)}% (weight ${one.weight})` : one.reason}
              <span className="block">{round(one.share * 100, 1)}% of quality weight{one.contribution !== null ? ` · adds ${round(one.contribution * 100, 1)} quality points` : ' · quality contribution unavailable'}</span>
              {one.run && <a href={`/benchmarks/run/${encodeURIComponent(one.run)}`}>run</a>}
              {one.warnings.map((warning) => <span key={warning} className="block text-warning">{warning}</span>)}
            </small>
          ))}
        </div>
        <div className="flex flex-col gap-2">
          <p className="m-0">{model.warm ? 'Ready now' : model.resident ? 'Loaded, busy' : 'Not loaded'} · {model.fit}{model.context ? ` · ${model.context} context tokens` : ''}</p>
          {model.evictions?.length ? <p className="m-0">Would evict: {model.evictions.join(', ')}</p> : null}
          <p className="m-0">Answers at: {model.speed ? `${Math.round(model.speed)} tokens a second` : <span className="text-text-muted">not known yet</span>}<br />
            Loads in: {model.load !== null && model.load !== undefined ? `${Math.round(model.load)} s` : <span className="text-text-muted">not known yet</span>}</p>
          <p className="m-0">{model.decision}</p>
          <p className="m-0">{model.estimated_seconds !== null && model.estimated_seconds !== undefined ? `Estimated ${round(model.estimated_seconds, 1)} s for this preview` : 'Timing estimate unavailable'}</p>
          {model.estimate && <p className="m-0 text-text-muted">Measured rates; inferred work. Queue/load {model.estimate.wait_seconds ?? 'unknown'} s; processing budget {model.estimate.work_seconds ?? 'unknown'} s.</p>}
        </div>
      </div>
    </Card>
  );
}

function HowModesWork() {
  return (
    <More summary="How request modes work">
      <p className="mt-2">A role is a kind of work, such as <code>chat</code> or <code>code</code>. People and programs name the role where a model's name would go, and compute picks the model. Naming a model itself always works too.
        A role's models are ranked by your weights and any selected benchmarks. Equal scores keep the order in which the models were listed; 0 leaves a model out. These are preference weights, rather than percentages of requests. The name can say how much the pick matters:</p>
      <dl className="grid gap-2 md:grid-cols-[10rem_1fr]">
        <dt><code>ROLE</code></dt><dd className="m-0">The highest preference after adding the role's loaded-model bonus to eligible loaded local models. The default 25% bonus lets a loaded candidate with at least 80% of the strongest eligible score win.</dd>
        <dt><code>ROLE:best</code></dt><dd className="m-0">The top of the list. It is waited for, and idle models are pushed off the cards to load it. For work that matters.</dd>
        <dt><code>ROLE:available</code></dt><dd className="m-0">The highest in the list that is warm: loaded and ready. Nothing is loaded or pushed off unless nothing is warm.</dd>
        <dt><code>ROLE:fast</code></dt><dd className="m-0">Prefer speed using queue/load estimates and the request's inferred prompt and maximum output budgets, divided by the role's fast reuse multiplier for eligible loaded local models (×2 by default). This preview uses 400 output tokens. Unknown timing stays unavailable.</dd>
      </dl>
      <p className="mb-0">The <code>:fast</code> estimate uses 60 seconds to load and 10 output tokens/s when measurements are missing. A resident or warm model has no estimated load cost. Its reuse weighting is a preference, not a reduction in measured seconds. Prompt processing and queue wait are not included, so this is a comparison estimate, not a response-time guarantee. The previews below use your permissions and current model state; an actual request also checks its context, images, tools and sensitivity requirements.</p>
    </More>
  );
}
