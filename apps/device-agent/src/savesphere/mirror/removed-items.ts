import type { Db } from '@dude-devtools/sqlite-store';
import { allRows, getRow } from '@dude-devtools/sqlite-store';

/**
 * The items this replica LEARNED from the Hub's change feed were permanently removed (32-SS6, Milestone 1116). The Hub writes an item `delete` row only for a purge and a move to the vault, and never compacts
 * it, so it is the one proof the Markdown mirror deletes its copies on. An item that is merely absent (a partial or rebuilding copy, a resync after an expired cursor) is never listed. Kept in the replica's
 * `meta` table, so a rebuild of the rows does not forget it. Ids only.
 */
const PREFIX = 'removed-item:';
const END = 'removed-item;';

export function rememberRemovedItem(db: Db, itemId: string, at: string): void {
  db.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO NOTHING').run(PREFIX + itemId, at);
}

export function forgetRemovedItem(db: Db, itemId: string): void {
  db.prepare('DELETE FROM meta WHERE key = ?').run(PREFIX + itemId);
}

export function removedItemsAmong(db: Db, itemIds: readonly string[]): Set<string> {
  const select = db.prepare('SELECT 1 AS x FROM meta WHERE key = ?');
  return new Set(itemIds.filter((id) => getRow(select, PREFIX + id) !== undefined));
}

/** One page of removed ids in order, after `after` (exclusive). */
export function pageRemovedItems(db: Db, after: string | null, limit: number): string[] {
  return allRows<{ key: string }>(db.prepare('SELECT key FROM meta WHERE key > ? AND key < ? ORDER BY key LIMIT ?'), PREFIX + (after ?? ''), END, limit).map((r) => r.key.slice(PREFIX.length));
}
