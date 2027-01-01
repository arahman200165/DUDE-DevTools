import { transaction } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { iso } from './context.js';

/**
 * The SaveSphere metadata change feed (32-SS2, Milestone 865, PD-158, PD-171). One row per committed metadata change, written in the
 * transaction that makes the change; `seq` is the global monotonic order. A removal also writes a tombstone, and re-adding the same
 * key clears it (add-wins), so a replica that was offline learns of a deletion and of its reversal. Vault items never write here (PD-176).
 * A `doc` row (written by the document materializer) is an upsert whose `revision` is the document's newest update number and whose id is the
 * item's: it tells a replica the body moved, and the replica pulls `afterSeq` from the document's update log. It carries no tombstone.
 * An `attachment` row (Milestone 868) is an upsert of the attachment's own record at its revision (1 when added, one more for each trash and restore);
 * an attachment is never deleted before the purge of Milestone 874, so it has no tombstone yet. A `bookmark` row (32-SS3, Milestone 898) is an upsert of a bookmark item's URL fields: its id is the item's and
 * its `revision` the item's revision at that time (the bookmark has none of its own; a Hub job that changes its row does not move the item). It has no tombstone, because the item's own one removes it.
 * A `passages` row (32-SS4, Milestone 988, `replica-passages.ts`) says an item's derived `ocr` and `annotation` passages changed: its id is the item's and its `revision` counts that item's passage changes; a `delete` (with a
 * tombstone, add-wins) means none is left. It is never written for a vault id, and an item purge needs no row of its own.
 * The comment kinds (32-SS6, Milestone 1073, PD-276): `comment-thread` and `comment` are upserts of one row at its `revision`; a `delete` (with a tombstone) means it was deleted. A purge of the item removes both with no
 * row of its own. Never written for a vault id.
 * A `mark` row (32-SS6, Milestone 1080, `replica-marks.ts`) says what is marked on one thing changed (shared, guest, open suggestions): its id is `<kind>:<id>`; a `delete` means nothing is marked any more.
 * The structure kinds (32-SS5, Milestone 1006, PD-243 to PD-246; written from Milestone 1007): `item-type`, `property-def`, `view` and `saved-search` are upserts of the entity's own record at its `revision`
 * (a soft delete is an upsert with `deleted_at` set; a purge is a `delete` with a tombstone; a seeded built-in `item_types` row is never written until the owner edits it). `item-property` is FIELD-LEVEL: its id is
 * `pairKey(itemId, propertyId)` (the first colon splits it: an item id has none, a built-in property id has), its `revision` the value's own, an `upsert` means "read this one value again" and a `delete` (with a tombstone,
 * add-wins) means the value was cleared. A computed value (a formula or a rollup) is never in the feed, and a vault id never writes a structure row.
 * A `task-completion` row (32-SS5, Milestone 1015, PD-247) is an upsert of one append-only completion log row (`revision` always 1); a `delete` (with a tombstone, add-wins) means an undo withdrew it. A prune to the
 * newest 1,000 rows per task writes no row (a replica prunes by the same rule). Never written for a vault id.
 * A `reminder` row (Milestone 1016, PD-248) is an upsert of one reminder (`revision` bumped on every write; last writer wins by its `updatedAt`); a `delete` (with a tombstone) means a derived reminder no longer
 * applies or a custom one was deleted. Never written for a vault id.
 * A `card-review` row (Milestone 1018, PD-250) is an upsert of one row of the append-only review log (`revision` always 1; an undo is a compensating row, never a `delete`); a `card-state` row (id `<itemId>:<ordinal>`) is an
 * upsert of a card's DERIVED scheduling state at its `revision` (bumped on every recompute). A purge of the item removes both with no row of its own. Never written for a vault id.
 */
export const FEED_ENTITY_KINDS = [
  'item', 'collection', 'member', 'tag', 'item-tag', 'link', 'doc', 'attachment', 'bookmark', 'passages', 'comment-thread', 'comment', 'item-type', 'property-def', 'view', 'saved-search', 'item-property', 'task-completion', 'reminder', 'card-review', 'card-state', 'mark',
] as const;
export type FeedEntityKind = (typeof FEED_ENTITY_KINDS)[number];
export type FeedOp = 'upsert' | 'delete';

export interface FeedEntry {
  seq: number;
  entityKind: FeedEntityKind;
  /** The key; a set element is a `<left>:<right>` pair (`member`: item then collection, `item-tag`: item then tag). */
  entityId: string;
  op: FeedOp;
  /** The entity's revision after the change; a set element carries its item's new revision. */
  revision: number;
  at: string;
  deviceId: string | null;
}

export interface FeedAppend {
  kind: FeedEntityKind;
  id: string;
  op: FeedOp;
  revision: number;
  at: number;
  deviceId: string | null;
}

export const FEED_PAGE_DEFAULT = 500;
export const FEED_PAGE_MAX = 1000;

export const pairKey = (left: string, right: string): string => `${left}:${right}`;

/** Appends one feed row and maintains the tombstone; returns its `seq`. Call inside the transaction that makes the change. */
export function appendFeed(db: Db, entry: FeedAppend): number {
  if (!db.isTransaction) throw new Error('appendFeed must run inside the transaction that makes the change.');
  const at = iso(entry.at);
  const result = db.prepare('INSERT INTO change_feed(entity_kind, entity_id, op, revision, at, device_id) VALUES(?, ?, ?, ?, ?, ?)')
    .run(entry.kind, entry.id, entry.op, entry.revision, at, entry.deviceId);
  if (entry.op === 'delete') {
    db.prepare(
      `INSERT INTO tombstones(entity_kind, entity_id, deleted_at, revision) VALUES(?, ?, ?, ?)
       ON CONFLICT(entity_kind, entity_id) DO UPDATE SET deleted_at = excluded.deleted_at, revision = excluded.revision`,
    ).run(entry.kind, entry.id, at, entry.revision);
  } else {
    db.prepare('DELETE FROM tombstones WHERE entity_kind = ? AND entity_id = ?').run(entry.kind, entry.id);
  }
  return Number(result.lastInsertRowid);
}

export interface FeedPage {
  entries: FeedEntry[];
  /** The cursor to ask for next: the last `seq` returned, or `afterSeq` when there was nothing new. */
  nextSeq: number;
  /** True when more rows exist beyond this page. */
  hasMore: boolean;
}

interface FeedRow {
  seq: number;
  entity_kind: string;
  entity_id: string;
  op: string;
  revision: number;
  at: string;
  device_id: string | null;
}

/** The feed after `afterSeq`, in `seq` order, at most `limit` rows (default 500, capped at 1000). */
export function readFeed(db: Db, afterSeq: number, limit: number = FEED_PAGE_DEFAULT): FeedPage {
  const cursor = Number.isSafeInteger(afterSeq) && afterSeq > 0 ? afterSeq : 0;
  const size = Math.min(Math.max(Math.trunc(limit) || FEED_PAGE_DEFAULT, 1), FEED_PAGE_MAX);
  const rows = db.prepare(
    'SELECT seq, entity_kind, entity_id, op, revision, at, device_id FROM change_feed WHERE seq > ? ORDER BY seq LIMIT ?',
  ).all(cursor, size + 1) as unknown as FeedRow[];
  const page = rows.slice(0, size);
  return {
    entries: page.map((row) => ({
      seq: row.seq,
      entityKind: row.entity_kind as FeedEntityKind,
      entityId: row.entity_id,
      op: row.op as FeedOp,
      revision: row.revision,
      at: row.at,
      deviceId: row.device_id,
    })),
    nextSeq: page.length === 0 ? cursor : page[page.length - 1]!.seq,
    hasMore: rows.length > size,
  };
}

/** The newest `seq` (0 for an empty feed). */
export function latestFeedSeq(db: Db): number {
  const row = db.prepare('SELECT MAX(seq) AS seq FROM change_feed').get() as { seq: number | null };
  return row.seq ?? 0;
}

/** The highest `seq` of a removed `delete` row (0 before the first compaction). A cursor below it may have missed a deletion. */
export function feedFloor(db: Db): number {
  return (db.prepare('SELECT floor FROM feed_compaction WHERE id = 1').get() as { floor: number } | undefined)?.floor ?? 0;
}

export interface FeedCompaction { floor: number; changeFeed: number; tombstones: number }

/**
 * Compacts what is older than `cutoffIso` (32-SS6, Milestone 1089, PD-286). A row a later row of the same entity supersedes goes without a trace: the later one carries the state. A `delete` row goes too, and raises the floor,
 * so a replica behind it is answered `cursor-expired` and resynchronizes. An item's `delete` row stays for good. The newest row of every live entity stays, so reading from 0 still yields the whole library. An `item-property` tombstone stays while its item
 * exists: it holds the revision and the edit time of a cleared value.
 */
export function compactFeed(db: Db, cutoffIso: string): FeedCompaction {
  return transaction(db, () => {
    const superseded = Number(db.prepare(
      `DELETE FROM change_feed WHERE at < ? AND seq < (SELECT MAX(f.seq) FROM change_feed f WHERE f.entity_kind = change_feed.entity_kind AND f.entity_id = change_feed.entity_id)`,
    ).run(cutoffIso).changes);
    // An item's delete row is never compacted (Milestone 1116): only a purge and a move to the vault write one, and a replica's Markdown mirror deletes its plaintext copies on that proof alone.
    const compacted = "at < ? AND op = 'delete' AND entity_kind <> 'item'";
    const removed = (db.prepare(`SELECT MAX(seq) AS seq FROM change_feed WHERE ${compacted}`).get(cutoffIso) as { seq: number | null }).seq ?? 0;
    const deletes = Number(db.prepare(`DELETE FROM change_feed WHERE ${compacted}`).run(cutoffIso).changes);
    db.prepare('UPDATE feed_compaction SET floor = MAX(floor, ?) WHERE id = 1').run(removed);
    const tombstones = Number(db.prepare(
      `DELETE FROM tombstones WHERE deleted_at < ? AND (entity_kind <> 'item-property' OR substr(entity_id, 1, instr(entity_id, ':') - 1) NOT IN (SELECT id FROM items))`,
    ).run(cutoffIso).changes);
    return { floor: feedFloor(db), changeFeed: superseded + deletes, tombstones };
  });
}

export type AppliedOutcome<T> =
  | { replayed: false; value: T; appliedSeq: number | null }
  /** The operation was applied before: nothing ran, and `appliedSeq` is the feed row the first application produced (null when it changed nothing). */
  | { replayed: true; appliedSeq: number | null };

/**
 * Runs a pushed metadata operation at most once per `(deviceId, opId)`. The check, the operation and the `applied_ops` row share one
 * transaction, so a crash or a thrown refusal leaves no memory of it and the replica may push it again. `appliedSeq` is the newest feed
 * row the operation wrote, or null when it changed nothing; a replay answers the same value.
 */
export function applyOnce<T>(db: Db, deviceId: string, opId: string, at: number, run: () => T): AppliedOutcome<T> {
  return transaction(db, () => {
    const seen = db.prepare('SELECT applied_seq FROM applied_ops WHERE device_id = ? AND op_id = ?').get(deviceId, opId) as { applied_seq: number | null } | undefined;
    if (seen !== undefined) return { replayed: true, appliedSeq: seen.applied_seq };
    const before = latestFeedSeq(db);
    const value = run();
    const after = latestFeedSeq(db);
    const appliedSeq = after > before ? after : null;
    db.prepare('INSERT INTO applied_ops(device_id, op_id, applied_seq, applied_at) VALUES(?, ?, ?, ?)').run(deviceId, opId, appliedSeq, iso(at));
    return { replayed: false, value, appliedSeq };
  });
}
