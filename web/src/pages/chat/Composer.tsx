import { Button, Checkbox, Combobox } from '@jpkell/ui';
import { useId, useRef, useState, type ReactNode } from 'react';
import { NativeSelect } from '../../components/NativeSelect';
import { readFiles, SAMPLING, type Limits, type ModelChoice, type Options } from './api';

export type Upload = { name: string; data: string };

/**
 * The message box. Enter sends and Shift with Enter makes a new line where there is a keyboard; on a phone
 * Enter makes a new line. The form's own checks run first, so an empty message is pointed out, not sent.
 */
export function PromptInput({ value, onChange, rows = 3, placeholder = 'Ask something', autoFocus = true }: {
  value: string; onChange: (text: string) => void; rows?: number; placeholder?: string; autoFocus?: boolean;
}) {
  return (
    <textarea name="content" aria-label="Message" rows={rows} placeholder={placeholder} required autoFocus={autoFocus} value={value} data-enter
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || matchMedia('(pointer: coarse)').matches) return;
        event.preventDefault();
        event.currentTarget.form?.requestSubmit();
      }}
      className="w-full resize-y bg-transparent px-1 py-1 text-text outline-none placeholder:text-text-faint" />
  );
}

/** Which model answers: a searchable list of the models and roles this account may chat with. */
export function ModelPicker({ models, value, onChange, id }: { models: ModelChoice[]; value: string; onChange: (model: string) => void; id?: string }) {
  const own = useId();
  const pickerId = id ?? own;
  return (
    <div className="min-w-0 grow shrink basis-12rem" data-chat-model>
      <label htmlFor={pickerId} className="sr-only">Model</label>
      <Combobox id={pickerId} value={value} onValueChange={onChange} placeholder="Choose a model" searchPlaceholder="Find a model" empty="No model matches."
        options={models.map((model) => ({ value: model.id, label: model.plugin ? `${model.id} · Plugin` : model.id }))} />
    </div>
  );
}

/** A box that frames a composer: the message and, under it, its actions. */
export function ComposerBox({ children, onSubmit, label }: { children: ReactNode; onSubmit: () => void; label: string }) {
  return (
    <form aria-label={label} className="rounded-lg border border-border-strong bg-surface-raised p-2 shadow-sm focus-within:border-highlight"
      onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
      {children}
    </form>
  );
}

/**
 * Options: how the conversation is answered. The composer's panel and Ask again's edit one draft; in a kept
 * conversation it is saved as it is changed. A new conversation's panel also offers a comparison model,
 * and Temporary where the site allows unlogged conversations.
 */
export function OptionsPanel({ prefix, options, change, status, plugin, open, setOpen, compare, attachments, temporary }: {
  prefix: string;
  options: Options;
  change: (options: Options) => void;
  status?: { text: string; failed: boolean };
  plugin: boolean;
  open: boolean;
  setOpen: (open: boolean) => void;
  compare?: { models: ModelChoice[]; value: string; change: (model: string) => void };
  attachments?: ReactNode;
  temporary?: { shown: boolean; checked: boolean; change?: (checked: boolean) => void };
}) {
  const set = (more: Partial<Options>) => change({ ...options, ...more });
  return (
    <details className="min-w-0 basis-full" open={open} onToggle={(event) => setOpen(event.currentTarget.open)} data-composer-options>
      <summary className="inline-flex h-7 cursor-pointer items-center rounded-sm border border-border-strong px-2 text-sm text-text-muted">Options</summary>
      <div className="mt-2 flex flex-col gap-3">
        {compare ? (
          <div className="flex flex-col gap-1">
            <label htmlFor={`${prefix}-compare`} className="text-sm text-text-muted">Comparison model</label>
            <NativeSelect id={`${prefix}-compare`} value={compare.value} onChange={(event) => compare.change(event.target.value)}
              choices={[{ value: '', label: 'One model' }, ...compare.models.map((model) => ({ value: model.id, label: model.plugin ? `${model.id} · Plugin` : model.id }))]} />
          </div>
        ) : null}
        <div className="flex flex-wrap items-start gap-4">
          {attachments ? <div className="min-w-0 grow-2 shrink basis-16rem">{attachments}</div> : null}
          <div className="flex flex-wrap gap-4">
            <Checkbox id={`${prefix}-thinking`} label="Reasoning" checked={options.thinking} onCheckedChange={(thinking) => set({ thinking })} />
            {temporary?.shown ? <Checkbox id={`${prefix}-temporary`} label="Temporary" checked={temporary.checked} disabled={!temporary.change}
              onCheckedChange={(checked) => temporary.change?.(checked)} /> : null}
          </div>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={`${prefix}-system`} className="text-sm font-semibold text-text">System prompt</label>
          <textarea id={`${prefix}-system`} name="system" rows={3} placeholder="How the model should respond" value={options.system}
            onChange={(event) => set({ system: event.target.value })}
            className="rounded-sm border border-border-strong bg-surface-raised px-2 py-1.5 text-text" />
        </div>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
          {SAMPLING.map(([name, least, most]) => (
            <div key={name} className="flex flex-col gap-0.5">
              <label htmlFor={`${prefix}-${name}`} className="text-sm text-text">{name} <small className="text-text-muted">{least}–{most}</small></label>
              <input id={`${prefix}-${name}`} name={name} type="number" min={least} max={most} step={name === 'top_k' ? 1 : 'any'} inputMode="decimal"
                placeholder="the model's own" value={options.sampling[name]}
                onChange={(event) => set({ sampling: { ...options.sampling, [name]: event.target.value } })}
                className="h-control rounded-sm border border-border-strong bg-surface-raised px-2 text-text invalid:border-danger" />
            </div>
          ))}
        </div>
        {plugin ? (
          <div className="flex flex-col gap-1">
            <label htmlFor={`${prefix}-session`} className="text-sm text-text">Plugin conversation</label>
            <NativeSelect id={`${prefix}-session`} name="session_mode" value={options.session_mode}
              onChange={(event) => set({ session_mode: event.target.value as Options['session_mode'] })}
              choices={[{ value: 'fresh', label: 'Fresh run with supplied history' }, { value: 'persistent', label: 'Persistent agent session' }]} />
          </div>
        ) : null}
        <small role="status" className={status?.failed ? 'text-danger' : 'text-text-muted'} data-options-status>{status?.text ?? ''}</small>
      </div>
    </details>
  );
}

const ACCEPT = 'image/png,image/jpeg,image/webp,text/*,.md,.py,.js,.ts,.json,.csv,.toml,.yaml,.yml,.log,.sh,.html,.css';

/** Attach: images or text files, checked against the account's limits and read in the browser before sending. */
export function Attachments({ files, change, limits, reading, setReading, prefix }: {
  files: Upload[]; change: (files: Upload[]) => void; limits: Limits; reading: boolean; setReading: (reading: boolean) => void; prefix: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState('');
  return (
    <div className="flex flex-col gap-1 text-sm" data-uploads>
      <div className="flex flex-wrap items-baseline gap-2">
        <strong>Attach</strong>
        <small className="text-text-muted">Images or text · up to {limits.chat_max_files}, {limits.chat_max_file_mib} MiB each, {limits.chat_max_total_mib} MiB total; text up to {limits.chat_max_text_kib} KiB</small>
      </div>
      <input ref={input} id={`${prefix}-files`} type="file" multiple accept={ACCEPT} className="sr-only" aria-label="Attach images or text files"
        onChange={(event) => {
          const chosen = [...(event.target.files ?? [])];
          event.target.value = '';
          setProblem('');
          setReading(true);
          readFiles(chosen, limits).then(change, (why: Error) => setProblem(why.message)).finally(() => setReading(false));
        }} />
      <div className="flex items-center gap-2">
        <Button type="button" className="h-7 px-2 text-xs" onClick={() => input.current?.click()} loading={reading}>Choose</Button>
        {files.length ? <span>({files.length} selected)</span> : null}
      </div>
      {files.map((file, i) => (
        <div key={`${file.name}-${i}`}>{file.name} <Button type="button" variant="ghost" className="h-6 px-1 text-xs" onClick={() => change(files.filter((_, j) => j !== i))}>Remove</Button></div>
      ))}
      <div className="text-danger" role="alert">{problem}</div>
    </div>
  );
}
