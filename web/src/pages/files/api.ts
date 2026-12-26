/**
 * What the Files page and a file's own page read and send (`files_api`, `files_change_api`, `file_api` and
 * `file_change_api` in weightroom/app.py), and the Storage view's rules: which boxes changed, and when a
 * transfer of the selected files can go ahead (as pages/files_parts.html and static/files.js had them).
 */

export interface Place { name: string; folder: string; free: number; total: number; files: number; filesystem?: string; relative?: string }
export interface FileNode {
  name: string; label: string; state?: string; answering?: boolean; checked?: number | string | null; problems?: string[];
  place_groups: { root: string; places: Place[] }[]; places?: Place[];
}
export interface Moving { to: string; done: number; of: number; copy?: boolean }
export interface Copy { machine: string; path: string; moving?: Moving | null; transfer_failure?: string; used_by?: string[] }
export interface Box { present?: boolean; why?: string; used?: boolean; step?: { state: string; done?: number; of?: number } }
export interface Facts {
  what?: string; name?: string; size_label?: string; trained_context?: number; conversion?: string; why?: string; kind?: string;
  architecture?: string; layers?: number; license?: string; made_for?: string; image_identity?: { family?: string; variant?: string };
  [more: string]: unknown;
}
export interface LibraryRow {
  id: string; name: string; path: string; machine: string; relative: string; stored?: boolean; size: number; what?: string;
  facts?: Facts; unreadable?: string; copies: Record<string, Copy[]>; cells: Record<string, Box>;
}
export interface Column { name: string; label: string; why?: string }
export interface Step { state: string; action: string; file: string; label: string; done?: number; of?: number; why?: string }
export interface Job {
  id: string; kind?: string; state: string; file?: string; name?: string; machine?: string; source?: string; finished?: boolean;
  progress?: string; error?: string; why?: string; steps?: Step[];
  targets?: Record<string, { done: number; of: number; why?: string }>;
  parity?: { verified?: boolean; reason?: string; argmax_agreement?: number; mean_absolute_probability_delta?: number };
}
export interface Found {
  nodes: FileNode[]; library: LibraryRow[]; library_columns: Column[]; distributions: Job[]; cleanable: number; arranging: boolean;
  artifact_machine: string; store_available?: boolean;
}
/** `GET /api/v1/files`. */
export interface FilesAnswer { found: Found; type: string; machine: string; downloads: boolean; file_types: { value: string; label: string }[] }

/** A file as the inventory lists it, with its use across nodes. */
export interface StoredFile {
  path: string; size: number; place: string; modified?: number | null; last_used?: number | null; facts?: Facts; moving?: Moving | null;
  transfer_failure?: string; used_by?: string[]; used_by_all?: string[]; used_nodes?: string[];
}
export interface Destination { name: string; answering: boolean; available: boolean; present: boolean; free: number | null; place: string }
/** `GET /api/v1/file?path=`. */
export interface FileAnswer {
  file: StoredFile; told: { facts: Facts; metadata: [string, string][] } | null; unread: string; places: Place[]; models: string[]; fits: string[];
  artifact_machine: string; destinations: Destination[]; video: boolean; nodes: { name: string; label: string }[];
}

export const CONVERSIONS: Record<string, string> = { verified: 'Verified conversion', unverified: 'Unverified conversion', failed: 'Failed conversion', refused: 'Refused (remote code)' };

/** A drive's size: as `size`, but in TB from 1000 GB up, so a big drive fits a narrow cell. */
export function driveSize(count: number): string {
  return count >= 1000 * 2 ** 30 ? `${(count / 2 ** 40).toFixed(1)} TB` : count >= 1000 * 2 ** 20 ? `${(count / 2 ** 30).toFixed(1)} GB` : `${(count / 2 ** 20).toFixed(0)} MB`;
}

/** A location's totals: its files, and each drive counted once. */
export function totals(group: { places: Place[] }) {
  let files = 0, total = 0, free = 0;
  const drives: string[] = [];
  for (const place of group.places) {
    files += place.files;
    const drive = place.filesystem || place.folder;
    if (!drives.includes(drive)) { drives.push(drive); total += place.total; free += place.free; }
  }
  return { files, total, free, drives: drives.length };
}

/** The boxes as ticked now: what the page drew, with each change. */
export type Ticks = Record<string, boolean>;
export const boxKey = (row: string, column: string) => `${row}\n${column}`;
export const ticked = (row: LibraryRow, column: string, ticks: Ticks) => ticks[boxKey(row.id, column)] ?? Boolean(row.cells[column]?.present);

/** The Storage view's changes: a copy for each box ticked, a removal for each cleared; a box that cannot change is left. */
export function changesOf(rows: LibraryRow[], columns: Column[], ticks: Ticks) {
  const changes: { row: string; at: string; keep: boolean }[] = [];
  for (const row of rows) {
    for (const column of columns) {
      const box = row.cells[column.name];
      if (!box || box.why) continue;
      if (ticked(row, column.name, ticks) !== Boolean(box.present)) changes.push({ row: row.id, at: column.name, keep: !box.present });
    }
  }
  return changes;
}

/** What the line by Apply changes says. */
export function changeSummary(changes: { keep: boolean }[]): string {
  const copies = changes.filter((one) => one.keep).length, removals = changes.length - copies;
  const parts = [copies ? `${copies} ${copies === 1 ? 'copy' : 'copies'} to make` : '', removals ? `${removals} ${removals === 1 ? 'copy' : 'copies'} to remove` : ''].filter(Boolean);
  return parts.length ? `${parts.join(', ')}. The storage copy always stays.` : 'Tick a box to copy a file there; clear one to remove that copy. The storage copy always stays.';
}

/** Whether a row shows under the search and the From location. */
export const visible = (row: LibraryRow, search: string, source: string) =>
  row.relative.toLowerCase().includes(search.trim().toLowerCase()) && (!source || Object.keys(row.copies).includes(source));

/** Whether the selected files can be copied or moved, and what the note by Transfer says. */
export function transferRule({ selected, source, destination, move, pending, arranging }: {
  selected: LibraryRow[]; source: string; destination: string; move: boolean; pending: number; arranging: boolean;
}): { disabled: boolean; note: string } {
  const locked = (row: LibraryRow, column: string, removing: boolean) => {
    const box = row.cells[column];
    return !box || (Boolean(box.why) && (removing || !box.present));
  };
  const blocked = selected.some((row) => locked(row, destination, false) || (move && locked(row, source, true)));
  return {
    disabled: arranging || !selected.length || source === destination || blocked || pending > 0,
    note: pending ? 'Apply or undo the matrix checkbox changes before transferring selected files.'
      : source === destination ? 'Choose a different destination.'
        : blocked ? 'A selected copy is in use, protected, or unavailable at the destination. Choose another action or selection.'
          : move ? 'Source copies stay until destination copies succeed. Storage originals always stay.'
            : 'Storage originals always stay.',
  };
}

/** The metadata entries a search and a group keep: every word in the name or value. */
export function metadataShown(entries: [string, string][], search: string, group: string): [string, string][] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  return entries.filter(([name, value]) => (group === 'all' || name.split('.')[0] === group)
    && words.every((word) => `${name} ${value}`.toLowerCase().includes(word)));
}

/** The groups of the metadata (the name before its first dot), in order. */
export const metadataGroups = (entries: [string, string][]) => [...new Set(entries.map(([name]) => name.split('.')[0]))];
