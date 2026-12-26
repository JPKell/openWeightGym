import { cn, Input } from '@jpkell/ui';
import type { ReactNode } from 'react';

/**
 * Controls the media model setups share (Audio models, Images and Video): a labelled number with its
 * unit, and the hardware placement the Jinja `hardware` macro drew (parts.html), keeping its
 * `data-hardware*` attributes, `PREFIX-mode` radios and `PREFIX-alone` switch.
 */

export type Mode = 'auto' | 'pin' | 'cpu';

export function NumberField({ id, label, unit, min, max, step = '1', value, help, required = true, disabled, className, onChange }: {
  id: string; label: ReactNode; unit?: string; min?: number; max?: number; step?: string; value: string; help?: ReactNode;
  required?: boolean; disabled?: boolean; className?: string; onChange: (value: string) => void;
}) {
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <label htmlFor={id} className="text-sm font-semibold">{label}</label>
      <div className="flex items-center gap-2">
        <Input id={id} type="number" step={step} min={min} max={max} required={required} disabled={disabled} value={value}
          aria-describedby={help ? `${id}-help` : undefined} onChange={(event) => onChange(event.target.value)} />
        {unit && <span className="text-sm text-text-muted">{unit}</span>}
      </div>
      {help && <p id={`${id}-help`} className="m-0 text-sm text-text-muted">{help}</p>}
    </div>
  );
}

/** Automatic GPU, pinned cards (one card when `single`) or CPU only, and "Keep GPUs to itself". */
export function Placement({ prefix, mode, cards, pins, single = false, alone, aloneLocked = false, aloneWhy, onMode, onPins, onAlone, children }: {
  prefix: string; mode: Mode; cards: string[]; pins: string[]; single?: boolean; alone: boolean; aloneLocked?: boolean; aloneWhy?: string;
  onMode: (mode: Mode) => void; onPins: (pins: string[]) => void; onAlone: (alone: boolean) => void; children?: ReactNode;
}) {
  const shown = [...new Set([...cards, ...pins])];
  return (
    <div data-hardware data-hardware-prefix={prefix} className="flex flex-col gap-3">
      <div role="radiogroup" aria-label="Hardware placement" className="flex flex-wrap gap-2">
        {([['auto', 'Automatic GPU'], ['pin', 'Pin to GPUs'], ['cpu', 'CPU only']] as const).map(([value, label]) => (
          <label key={value} className={cn('inline-flex cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5 text-sm', mode === value ? 'border-highlight bg-highlight-soft' : 'border-border')}>
            <input type="radio" name={`${prefix}-mode`} value={value} data-hardware-mode className="sr-only" checked={mode === value} onChange={() => onMode(value)} />
            <span>{label}</span>
          </label>
        ))}
      </div>
      <fieldset id={`${prefix}-placement`} data-hardware-pins hidden={mode !== 'pin'} disabled={mode !== 'pin'} className="m-0 border-0 p-0">
        <legend className="mb-1 text-sm font-semibold">GPUs</legend>
        <div className="flex flex-wrap gap-3">
          {shown.map((card) => (
            <label key={card} className="inline-flex items-center gap-2 text-sm">
              <input type={single ? 'radio' : 'checkbox'} name={`${prefix}-gpu`} value={card} data-gpu-card checked={pins.includes(card)}
                required={mode === 'pin' && card === shown[0] && (single || !pins.length)}
                onChange={(event) => onPins(single ? [card] : event.target.checked ? [...pins, card] : pins.filter((one) => one !== card))} />
              <span>{card}</span>
            </label>
          ))}
        </div>
        {!shown.length && <p className="m-0 text-sm text-text-muted" data-hardware-empty>No enabled GPUs reported for this node.</p>}
      </fieldset>
      <label className="inline-flex items-center gap-2 text-sm">
        <input id={`${prefix}-alone`} name="alone" type="checkbox" checked={alone || aloneLocked} disabled={aloneLocked} onChange={(event) => onAlone(event.target.checked)} />
        <span>Keep GPUs to itself</span>
      </label>
      {aloneWhy && <p id={`${prefix}-alone-why`} className="m-0 text-sm text-text-muted">{aloneWhy}</p>}
      {children}
    </div>
  );
}
