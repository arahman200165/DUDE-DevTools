import type { ItemSaveRow, SaveSummary } from '../save-state';

/** "Waiting to sync" (32-SS6, Milestone 1108; PD-290): what this phone holds that the Hub has not confirmed. Read from the replica's rows, so it survives a restart. */
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export const pendingCount = (save: SaveSummary): number => save.outstanding + save.conflicts;

/** The lines above the list. `rows` are the unsettled items; changes tied to no item (notebooks, collections) are counted apart. */
export function pendingLines(save: SaveSummary, rows: readonly Pick<ItemSaveRow, 'outstanding'>[]): readonly string[] {
  if (pendingCount(save) === 0) return ['Everything on this phone is saved to your Hub.'];
  const lines: string[] = [];
  const waiting = save.outstanding - save.failed;
  if (waiting > 0) lines.push(`${plural(waiting, 'change is', 'changes are')} waiting to upload.`);
  if (save.failed > 0) lines.push(`${plural(save.failed, 'change was', 'changes were')} refused by the Hub.`);
  if (save.conflicts > 0) lines.push(`${plural(save.conflicts, 'conflict', 'conflicts')} to review.`);
  const other = save.outstanding - rows.reduce((sum, row) => sum + row.outstanding, 0);
  if (other > 0) lines.push(`${plural(other, 'change is', 'changes are')} to notebooks or other things that are not items.`);
  return lines;
}
