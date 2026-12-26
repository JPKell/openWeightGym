import { Button, cn } from '@jpkell/ui';
import { imageURL } from './api';

/**
 * One chosen reference image: its thumbnail, place and file name, its size, an optional state
 * (Conditioning, Too small …), and buttons to move it earlier or remove it. Shared by Image
 * generation's references and Sampler comparison's.
 */
export function ReferenceRow({ id, index, name, size, state, bad = false, unused = false, className, onUp, onRemove }: {
  id: string; index: number; name?: string; size?: { width: number; height: number }; state?: string; bad?: boolean; unused?: boolean;
  className?: string; onUp: () => void; onRemove: () => void;
}) {
  return (
    <div className={cn('flex items-center gap-2 rounded-md border p-1.5', bad ? 'border-danger' : 'border-border', unused && 'opacity-60', className)}>
      <img src={imageURL(id)} alt={`Reference ${index + 1}`} className="size-11 rounded object-cover" />
      <span className="min-w-0 flex-1">
        <strong data-name className="block truncate text-sm">{index + 1}. {name || 'Reference image'}</strong>
        <small data-detail className="text-text-muted">{size ? `${size.width} × ${size.height}` : 'Saved reference'}</small>
        {state && (
          <span data-reference-state className={cn('mt-1 block w-fit rounded-full px-2 text-xs font-semibold', bad ? 'bg-danger-soft text-danger' : 'bg-surface-sunken text-text-muted')}>
            {state}
          </span>
        )}
      </span>
      <div className="flex">
        <Button variant="secondary" data-up aria-label="Move reference earlier" disabled={!index} onClick={onUp}>↑</Button>
        <Button variant="secondary" data-remove aria-label="Remove reference" onClick={onRemove}>×</Button>
      </div>
    </div>
  );
}

/** The list with the reference at `index` moved one place earlier. */
export const movedEarlier = (list: string[], index: number) => {
  const next = [...list];
  [next[index - 1], next[index]] = [next[index], next[index - 1]];
  return next;
};
