import { cn } from '@jpkell/ui';
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { EMPTY, fileLabel, type FileRef } from './setup';

/**
 * A model file choice with the search the Jinja `option_search` gave it (parts.html, console.js): the
 * words narrow the options, the chosen one stays shown, Enter takes the first match. The same path can be
 * listed on several nodes, so an option is chosen by node and path (`data-machine`), not by value alone.
 */
export function FileSelect({ id, label, placeholder, choices, value, node, locked = false, required = false, invalid, valid, describedBy, onChange }: {
  id: string; label: string; placeholder: string; choices: FileRef[]; value: FileRef; node: string;
  locked?: boolean; required?: boolean; invalid?: boolean; valid?: boolean; describedBy?: string; onChange: (value: FileRef) => void;
}) {
  const [words, setWords] = useState('');
  const select = useRef<HTMLSelectElement>(null);
  // A saved path this node's list does not hold is added, so the model keeps showing its own file.
  const own = value.machine || node;
  const options = value.path && !choices.some((one) => one.path === value.path && one.machine === own) ? [...choices, { path: value.path, machine: own }] : choices;
  const chosen = (() => {
    if (!value.path) return -1;
    const same = options.map((one, index) => [one, index] as const).filter(([one]) => one.path === value.path);
    return (same.find(([one]) => one.machine === own) ?? same[0])?.[1] ?? -1;
  })();
  useLayoutEffect(() => { if (select.current) select.current.selectedIndex = chosen + 1; });
  const terms = words.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const matches = (one: FileRef) => { const text = `${fileLabel(one.path, one.machine)} ${one.path}`.toLocaleLowerCase(); return terms.every((word) => text.includes(word)); };
  const usable = (one: FileRef, index: number) => !(locked && index !== chosen && one.machine !== node);
  const pick = (index: number) => onChange(index < 0 ? EMPTY : options[index]);
  const enter = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') { event.preventDefault(); select.current?.focus(); return; }
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const open = options.map((one, index) => [one, index] as const).filter(([one, index]) => usable(one, index) && (index === chosen || !terms.length || matches(one)));
    const first = open.find(([one]) => matches(one)) ?? open[0];
    if (first && first[1] !== chosen) pick(first[1]);
  };
  return (
    <>
      <input type="search" className="mb-1 w-full rounded-md border border-border bg-surface px-2 py-1 text-sm" data-filter-options={id} aria-controls={id}
        aria-label={`Search ${label}`} placeholder={`Search ${label.toLowerCase()}…`} autoComplete="off" value={words}
        onChange={(event) => setWords(event.target.value)} onKeyDown={enter} />
      <select ref={select} id={id} name={id.replace(/^mw-/, '')} required={required} aria-describedby={describedBy} aria-invalid={invalid || undefined}
        className={cn('w-full rounded-md border bg-surface px-2 py-1.5 text-sm', invalid ? 'border-danger' : valid ? 'border-success' : 'border-border')}
        onChange={(event) => pick(event.target.selectedIndex - 1)}>
        <option value="">{placeholder}</option>
        {options.map((one, index) => (
          <option key={`${one.machine}\n${one.path}`} value={one.path} title={one.path} data-machine={one.machine}
            hidden={index !== chosen && terms.length > 0 && !matches(one)} disabled={!usable(one, index)}>{fileLabel(one.path, one.machine)}</option>
        ))}
      </select>
    </>
  );
}
