import type { Db } from '@dude-devtools/sqlite-store';
import { appendFeed } from '../change-feed.js';
import { iso } from '../context.js';
import type { SaveSphereContext } from '../context.js';

/**
 * The `property` links of relation values (32-SS5, Milestone 1007, PD-244: "relations create typed `links` rows of a new link kind `property`, so backlinks, the graph and live cards see them; deleting the target
 * leaves a tombstone chip, as live cards do"). A relation value `[B, C]` on item A and property P is the rows `A -> B` and `A -> C` of kind `property`, `source = 'manual'` (system-written), with the property's
 * ID in `target_text` (an ID, never a name: a rename touches no link). The value is the record; the links are its index, kept in the same transaction as the value. A target that is purged takes its link
 * with it (the existing purge removes `manual` links into a purged item) while the value keeps the ID, which is the tombstone chip; a target the value names that does not exist (it was purged before a merge
 * brought the ID back) simply has no link.
 *
 * `property` links do NOT count toward `LINKS_PER_ITEM_MAX` (a relation has its own 100-per-property limit): the links service leaves them out of both of its counts.
 */

interface LinkIdRow { id: string; to_item_id: string }

/** The `property` links an item owns for one property. */
export const propertyLinksOf = (db: Db, itemId: string, propertyId: string): LinkIdRow[] =>
  db.prepare("SELECT id, to_item_id FROM links WHERE from_item_id = ? AND kind = 'property' AND target_text = ? AND to_item_id IS NOT NULL").all(itemId, propertyId) as unknown as LinkIdRow[];

/**
 * Makes the links of (item, property) match `after`; `before` is the value the links were made from (it only decides nothing: the diff is against the rows, which is the truth). Returns the number of link rows
 * added plus removed. Call inside the transaction that writes the value.
 */
export function syncPropertyLinks(ctx: SaveSphereContext, itemId: string, propertyId: string, after: readonly string[], at: number, deviceId: string | null): number {
  const { db } = ctx;
  const have = new Map(propertyLinksOf(db, itemId, propertyId).map((row) => [row.to_item_id, row.id]));
  const want = new Set(after);
  let changed = 0;
  for (const [target, id] of have) {
    if (want.has(target)) continue;
    db.prepare('DELETE FROM links WHERE id = ?').run(id);
    appendFeed(db, { kind: 'link', id, op: 'delete', revision: 0, at, deviceId });
    changed += 1;
  }
  const exists = db.prepare('SELECT 1 AS x FROM items WHERE id = ?');
  for (const target of want) {
    if (have.has(target) || target === itemId || exists.get(target) === undefined) continue;
    const id = ctx.newId();
    db.prepare("INSERT INTO links(id, from_item_id, to_item_id, kind, target_text, source, created_at) VALUES(?, ?, ?, 'property', ?, 'manual', ?)").run(id, itemId, target, propertyId, iso(at));
    appendFeed(db, { kind: 'link', id, op: 'upsert', revision: 0, at, deviceId });
    changed += 1;
  }
  return changed;
}

/** Removes every `property` link of one property (a kind change away from `relation`, an undo). Returns the rows removed. */
export function removePropertyLinks(ctx: SaveSphereContext, propertyId: string, at: number, deviceId: string | null): number {
  const { db } = ctx;
  const rows = db.prepare("SELECT id FROM links WHERE kind = 'property' AND target_text = ?").all(propertyId) as unknown as Array<{ id: string }>;
  for (const { id } of rows) {
    db.prepare('DELETE FROM links WHERE id = ?').run(id);
    appendFeed(db, { kind: 'link', id, op: 'delete', revision: 0, at, deviceId });
  }
  return rows.length;
}

/** Re-points the `property` links of one item from one property to another (the item moved to a type whose property has the same name and kind). */
export function moveItemPropertyLinks(ctx: SaveSphereContext, itemId: string, fromPropertyId: string, toPropertyId: string, at: number, deviceId: string | null): void {
  const { db } = ctx;
  for (const { id } of propertyLinksOf(db, itemId, fromPropertyId)) {
    db.prepare('UPDATE links SET target_text = ? WHERE id = ?').run(toPropertyId, id);
    appendFeed(db, { kind: 'link', id, op: 'upsert', revision: 0, at, deviceId });
  }
}
