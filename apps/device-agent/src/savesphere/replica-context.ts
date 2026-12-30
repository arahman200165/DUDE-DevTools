import { isNoteLikeItemType } from '@dude-devtools/savesphere';
import type { ReminderSettings } from '@dude-devtools/savesphere';
import type { Db } from '@dude-devtools/sqlite-store';
import { allRows, getRow } from '@dude-devtools/sqlite-store';
import type { ReplicaBlobStore } from './blob-store.js';
import type { ReplicaChange, ReplicaInboxReason, ReplicaItem, ReplicaItemType } from './replica-types.js';

/** What every replica module shares: the database, an injected clock and id source, the blob files and a change emitter. */
export interface ReplicaContext {
  readonly db: Db;
  readonly now: () => Date;
  readonly newId: () => string;
  readonly blobs: ReplicaBlobStore;
  /** The owner's reminder settings as this device knows them (32-SS5, Milestone 1021): the Hub does not sync them, so the default is one `due` reminder in UTC unless the host injects the owner's. */
  readonly reminderSettings: () => ReminderSettings;
  emit(change: ReplicaChange): void;
}

/** An item with a note body (a Yjs document of kind `note-body`): a note, a bookmark and the five 32-SS5 note-like kinds (Milestone 1006: they behave as a note everywhere the replica switches on type). */
export const hasNoteBody = (type: string): boolean => type === 'bookmark' || isNoteLikeItemType(type);

export const isoNow = (ctx: ReplicaContext): string => ctx.now().toISOString();

export interface ItemRow {
  item_id: string;
  type: ReplicaItemType;
  type_id: string | null;
  title: string;
  pinned: number;
  archived: number;
  needs_review: number;
  trashed_at: string | null;
  purge_eligible: number;
  revision: number;
  created_at: string;
  updated_at: string;
  deleted_edit: number;
  conflict_of: string | null;
  created_by_device: string | null;
  sync_state: 'synced' | 'pending' | 'failed';
  base_json: string | null;
  inbox_at: string | null;
  inbox_reason: ReplicaInboxReason | null;
  snoozed_until: string | null;
  pins: string | null;
  resurface: string | null;
  owner_base_json: string | null;
}

export const ITEM_COLUMNS =
  'i.item_id, i.type, i.type_id, i.title, i.pinned, i.archived, i.needs_review, i.trashed_at, i.purge_eligible, i.revision, i.created_at, i.updated_at, i.deleted_edit, i.conflict_of, i.created_by_device, i.sync_state, i.base_json, i.inbox_at, i.inbox_reason, i.snoozed_until, i.pins, i.resurface, i.owner_base_json';

const CHUNK = 400;

/** Builds the API items for rows, loading their collection and tag sets in batches. */
export function hydrateItems(db: Db, rows: readonly ItemRow[]): ReplicaItem[] {
  const collections = new Map<string, string[]>();
  const tags = new Map<string, string[]>();
  for (let at = 0; at < rows.length; at += CHUNK) {
    const ids = rows.slice(at, at + CHUNK).map((r) => r.item_id);
    const marks = ids.map(() => '?').join(', ');
    for (const row of allRows<{ item_id: string; collection_id: string }>(db.prepare(`SELECT item_id, collection_id FROM item_collections WHERE item_id IN (${marks}) ORDER BY collection_id`), ...ids)) {
      (collections.get(row.item_id) ?? collections.set(row.item_id, []).get(row.item_id)!).push(row.collection_id);
    }
    for (const row of allRows<{ item_id: string; name: string }>(db.prepare(`SELECT item_id, name FROM item_tags WHERE item_id IN (${marks}) ORDER BY name`), ...ids)) {
      (tags.get(row.item_id) ?? tags.set(row.item_id, []).get(row.item_id)!).push(row.name);
    }
  }
  return rows.map((r) => ({
    id: r.item_id, type: r.type, typeId: r.type_id, title: r.title, pinned: r.pinned === 1, archived: r.archived === 1, needsReview: r.needs_review === 1,
    trashedAt: r.trashed_at, purgeEligible: r.purge_eligible === 1, revision: r.revision, createdAt: r.created_at, updatedAt: r.updated_at,
    collectionIds: collections.get(r.item_id) ?? [], tags: tags.get(r.item_id) ?? [], deletedEdit: r.deleted_edit === 1, conflictOf: r.conflict_of,
    createdByDevice: r.created_by_device, syncState: r.sync_state, inboxAt: r.inbox_at, inboxReason: r.inbox_reason, snoozedUntil: r.snoozed_until,
    ...(r.pins === null ? {} : { pins: JSON.parse(r.pins) as ReplicaItem['pins'] }),
    ...(r.resurface === null ? {} : { resurface: JSON.parse(r.resurface) as ReplicaItem['resurface'] }),
  }));
}

export function readItem(db: Db, itemId: string): ReplicaItem | null {
  const row = getRow<ItemRow>(db.prepare(`SELECT ${ITEM_COLUMNS} FROM items i WHERE i.item_id = ?`), itemId);
  return row === undefined ? null : hydrateItems(db, [row])[0];
}

export function itemRow(db: Db, itemId: string): ItemRow | undefined {
  return getRow<ItemRow>(db.prepare(`SELECT ${ITEM_COLUMNS} FROM items i WHERE i.item_id = ?`), itemId);
}

export const hasLiveOps = (db: Db, itemId: string): boolean =>
  getRow(db.prepare("SELECT 1 AS x FROM outbox_ops WHERE item_id = ? AND state IN ('pending', 'inflight') LIMIT 1"), itemId) !== undefined;

/**
 * A live (unsent) METADATA operation on the item: the ones whose optimistic fields a feed row must not overwrite. A structure operation (a property, a task, a reminder, a card) keeps its own optimistic rows, and an owner
 * operation (a comment, a resurfacing choice, a pin removal, "mark reviewed"; `replica-owner-ops.ts`) does too, so neither counts.
 */
export const hasLiveItemOps = (db: Db, itemId: string): boolean =>
  getRow(db.prepare("SELECT 1 AS x FROM outbox_ops WHERE item_id = ? AND state IN ('pending', 'inflight') AND op_type IN ('item.create', 'item.update', 'item.trash', 'item.restore') LIMIT 1"), itemId) !== undefined;
