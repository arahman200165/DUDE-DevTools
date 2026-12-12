import type { Db } from '@dude-devtools/sqlite-store';
import { isVaultItemType } from '@dude-devtools/savesphere';

/**
 * The one vault test every recognition entry point uses (32-SS4, Milestone 983; PD-138, PD-229, PD-236). A vault item is excluded structurally (its rows are not in `items`) and again here, by its id in
 * `vault_items` and by its type, so a future change cannot open the door. The OCR enqueue, the ink recognize job, the re-run, the backfill and the cloud slot all call it; none keeps a private copy.
 */
export function isVaultItem(db: Db, itemId: string): boolean {
  if (db.prepare('SELECT 1 AS x FROM vault_items WHERE id = ?').get(itemId) !== undefined) return true;
  const row = db.prepare('SELECT type FROM items WHERE id = ?').get(itemId) as { type: string } | undefined;
  return row !== undefined && isVaultItemType(row.type);
}
