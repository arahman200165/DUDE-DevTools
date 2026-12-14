import { COLLECTIONS_PER_ITEM_MAX, TAGS_PER_ITEM_MAX, normalizeTagName } from '@dude-devtools/savesphere';
import { appendFeed, pairKey } from './change-feed.js';
import { SaveSphereError, iso } from './context.js';
import type { SaveSphereContext } from './context.js';

/**
 * The shared low-level writes of an item's two add-wins sets, collection membership and tags, and of the item revision they move. Items,
 * collections and tags services all go through here so a membership or tag change is written one way: the item's revision and
 * `updated_at` move, the element's feed row (or tombstone) carries that revision, and a change that reached a trashed item keeps it
 * in the trash with the clock reset (PD-159). None of this opens a transaction; callers run it inside `commit`.
 */
export interface SetDiff {
  add: string[];
  remove: string[];
}

export const isEmptyDiff = (diff: SetDiff): boolean => diff.add.length === 0 && diff.remove.length === 0;

export interface Bumped {
  revision: number;
  /** The item was in the trash: it stays there with its clock reset, `needs_review` and `deleted_edit` set. */
  trashEdited: boolean;
}

/** Moves an item's revision and `updated_at` for a metadata edit. Throws `not-found` for an unknown item. */
export function bumpItem(ctx: SaveSphereContext, itemId: string, at: number): Bumped {
  const row = ctx.db.prepare('SELECT revision, trashed_at FROM items WHERE id = ?').get(itemId) as { revision: number; trashed_at: string | null } | undefined;
  if (row === undefined) throw new SaveSphereError('not-found', 'That item does not exist.');
  const stamp = iso(at);
  const trashEdited = row.trashed_at !== null;
  // A deleted-edit item (PD-159) also enters the inbox with reason `needs-review` (PD-183, Milestone 898): it stays where it was in the inbox when it already was, and a snooze ends.
  ctx.db.prepare(
    `UPDATE items SET revision = revision + 1, updated_at = ?, purge_eligible = 0,
       trashed_at = CASE WHEN trashed_at IS NULL THEN NULL ELSE ? END,
       deleted_edit = CASE WHEN trashed_at IS NULL THEN deleted_edit ELSE 1 END,
       needs_review = CASE WHEN trashed_at IS NULL THEN needs_review ELSE 1 END,
       inbox_at = CASE WHEN trashed_at IS NULL THEN inbox_at ELSE COALESCE(inbox_at, ?) END,
       inbox_reason = CASE WHEN trashed_at IS NULL THEN inbox_reason ELSE 'needs-review' END,
       snoozed_until = CASE WHEN trashed_at IS NULL THEN snoozed_until ELSE NULL END
     WHERE id = ?`,
  ).run(stamp, stamp, stamp, itemId);
  return { revision: row.revision + 1, trashEdited };
}

/** Takes an item out of the inbox (PD-183): clears the three inbox fields. True when it WAS in the inbox. The caller moves the revision and writes the item's feed row. */
export function leaveInboxRow(ctx: SaveSphereContext, itemId: string): boolean {
  const result = ctx.db.prepare('UPDATE items SET inbox_at = NULL, inbox_reason = NULL, snoozed_until = NULL WHERE id = ? AND inbox_at IS NOT NULL').run(itemId);
  return Number(result.changes) > 0;
}

/** Feeds the item row itself when an element change flipped its trash or review flags (the element row alone would not tell a replica). */
export function feedItemIfTrashEdited(ctx: SaveSphereContext, itemId: string, bumped: Bumped, at: number, deviceId: string | null): void {
  if (bumped.trashEdited) appendFeed(ctx.db, { kind: 'item', id: itemId, op: 'upsert', revision: bumped.revision, at, deviceId });
}

/**
 * Bumps the item once and runs `write` with the new revision; the single path of every add/remove on a set. `leavesInbox` is for an ADD (a tag, a collection: PD-183 says filing or tagging an
 * untriaged item triages it): the item leaves the inbox in the same revision and, because the set element's own feed row does not carry the inbox fields, its item row is fed too. A live item only: an
 * edit that reached the trash is the deleted-edit rule (it enters the inbox instead).
 */
export function changeItemSets(
  ctx: SaveSphereContext, itemId: string, at: number, deviceId: string | null, write: (revision: number) => void, options: { leavesInbox?: boolean } = {},
): Bumped {
  const bumped = bumpItem(ctx, itemId, at);
  write(bumped.revision);
  const left = options.leavesInbox === true && !bumped.trashEdited && leaveInboxRow(ctx, itemId);
  if (left) appendFeed(ctx.db, { kind: 'item', id: itemId, op: 'upsert', revision: bumped.revision, at, deviceId });
  else feedItemIfTrashEdited(ctx, itemId, bumped, at, deviceId);
  return bumped;
}

export function loadTagNames(ctx: SaveSphereContext, itemId: string): string[] {
  const rows = ctx.db.prepare('SELECT t.name AS name FROM item_tags it JOIN tags t ON t.id = it.tag_id WHERE it.item_id = ? ORDER BY t.name').all(itemId) as unknown as { name: string }[];
  return rows.map((row) => row.name);
}

export function loadCollectionIds(ctx: SaveSphereContext, itemId: string): string[] {
  const rows = ctx.db.prepare('SELECT collection_id FROM collection_members WHERE item_id = ? ORDER BY collection_id').all(itemId) as unknown as { collection_id: string }[];
  return rows.map((row) => row.collection_id);
}

/** Normalizes and de-duplicates tag names; an unusable name is `invalid`. */
export function normalizeTagNames(names: readonly string[]): string[] {
  const out = new Set<string>();
  for (const name of names) {
    const normalized = normalizeTagName(name);
    if (normalized === null) throw new SaveSphereError('invalid', 'A tag name is empty, too long or contains a comma or control character.');
    out.add(normalized);
  }
  return [...out];
}

/** What changes to make an item's tags exactly `desired` (names, any case). */
export function tagDiff(ctx: SaveSphereContext, itemId: string, desired: readonly string[]): SetDiff {
  const wanted = normalizeTagNames(desired);
  if (wanted.length > TAGS_PER_ITEM_MAX) throw new SaveSphereError('limit-exceeded', `An item holds at most ${TAGS_PER_ITEM_MAX} tags.`);
  const have = new Set(loadTagNames(ctx, itemId));
  return { add: wanted.filter((name) => !have.has(name)), remove: [...have].filter((name) => !wanted.includes(name)) };
}

/** What changes to make an item's collections exactly `desired`; every id must name a collection. */
export function memberDiff(ctx: SaveSphereContext, itemId: string, desired: readonly string[]): SetDiff {
  const wanted = [...new Set(desired)];
  if (wanted.length > COLLECTIONS_PER_ITEM_MAX) throw new SaveSphereError('limit-exceeded', `An item belongs to at most ${COLLECTIONS_PER_ITEM_MAX} collections.`);
  const exists = ctx.db.prepare('SELECT 1 AS x FROM collections WHERE id = ?');
  for (const id of wanted) if (exists.get(id) === undefined) throw new SaveSphereError('not-found', 'A collection does not exist.');
  const have = new Set(loadCollectionIds(ctx, itemId));
  const add = wanted.filter((id) => !have.has(id));
  // A smart collection's membership is its saved search (32-SS5, Milestone 1013, PD-246): it takes no stored member, whichever route (a collection route, an item's `collectionIds`, a replica operation) asks.
  const smart = ctx.db.prepare('SELECT 1 AS x FROM saved_searches WHERE smart_collection_of = ? AND deleted_at IS NULL AND conflict_of IS NULL');
  for (const id of add) if (smart.get(id) !== undefined) throw new SaveSphereError('smart-collection-readonly', 'A smart collection is read-only: its members come from its saved search.');
  return { add, remove: [...have].filter((id) => !wanted.includes(id)) };
}

export interface TagRow {
  id: string;
  name: string;
  created_at: string;
}

/** Create-on-use: the tag with this (already normalized) name, created when missing. The unique NOCASE index makes the lookup the identity. */
export function ensureTagRow(ctx: SaveSphereContext, name: string, at: number, deviceId: string | null): { tag: TagRow; created: boolean } {
  const found = ctx.db.prepare('SELECT id, name, created_at FROM tags WHERE name = ?').get(name) as TagRow | undefined;
  if (found !== undefined) return { tag: found, created: false };
  const tag: TagRow = { id: ctx.newId(), name, created_at: iso(at) };
  ctx.db.prepare('INSERT INTO tags(id, name, created_at) VALUES(?, ?, ?)').run(tag.id, tag.name, tag.created_at);
  appendFeed(ctx.db, { kind: 'tag', id: tag.id, op: 'upsert', revision: 0, at, deviceId });
  return { tag, created: true };
}

export function writeTagChanges(ctx: SaveSphereContext, itemId: string, diff: SetDiff, revision: number, at: number, deviceId: string | null): void {
  const stamp = iso(at);
  for (const name of diff.add) {
    const { tag } = ensureTagRow(ctx, name, at, deviceId);
    const added = ctx.db.prepare('INSERT OR IGNORE INTO item_tags(item_id, tag_id, added_at) VALUES(?, ?, ?)').run(itemId, tag.id, stamp);
    if (Number(added.changes) > 0) appendFeed(ctx.db, { kind: 'item-tag', id: pairKey(itemId, tag.id), op: 'upsert', revision, at, deviceId });
  }
  for (const name of diff.remove) {
    const tag = ctx.db.prepare('SELECT id FROM tags WHERE name = ?').get(name) as { id: string } | undefined;
    if (tag === undefined) continue;
    const removed = ctx.db.prepare('DELETE FROM item_tags WHERE item_id = ? AND tag_id = ?').run(itemId, tag.id);
    if (Number(removed.changes) > 0) appendFeed(ctx.db, { kind: 'item-tag', id: pairKey(itemId, tag.id), op: 'delete', revision, at, deviceId });
  }
}

export function writeMemberChanges(ctx: SaveSphereContext, itemId: string, diff: SetDiff, revision: number, at: number, deviceId: string | null): void {
  const stamp = iso(at);
  for (const collectionId of diff.add) {
    const added = ctx.db.prepare('INSERT OR IGNORE INTO collection_members(item_id, collection_id, added_at) VALUES(?, ?, ?)').run(itemId, collectionId, stamp);
    if (Number(added.changes) > 0) appendFeed(ctx.db, { kind: 'member', id: pairKey(itemId, collectionId), op: 'upsert', revision, at, deviceId });
  }
  for (const collectionId of diff.remove) {
    const removed = ctx.db.prepare('DELETE FROM collection_members WHERE item_id = ? AND collection_id = ?').run(itemId, collectionId);
    if (Number(removed.changes) > 0) appendFeed(ctx.db, { kind: 'member', id: pairKey(itemId, collectionId), op: 'delete', revision, at, deviceId });
  }
}
