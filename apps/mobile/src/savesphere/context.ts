import type { ReminderSettings } from '@dude-devtools/savesphere/reminder';
import type { SqlConnection, SqlDatabase } from '../storage/sql';
import type { ReplicaChange, ReplicaInboxReason, ReplicaItem, ReplicaItemType } from './types';

/**
 * The attachment bytes of the Android replica are files owned by the native file layer (Milestone 880, a later chunk). The replica keeps only metadata (`blobs`) and
 * asks this port to forget a file once the metadata that referenced it is gone, and how many bytes an interrupted download already left (for resume).
 */
export interface ReplicaBlobFiles {
  delete(sha256: string): Promise<void>;
  partialSize(sha256: string): Promise<number>;
}

export const NO_BLOB_FILES: ReplicaBlobFiles = { delete: async () => undefined, partialSize: async () => 0 };

/** What every replica module shares: the database, an injected clock and id source, the blob file port and a change emitter. */
export interface ReplicaContext {
  readonly db: SqlDatabase;
  readonly now: () => Date;
  readonly newId: () => string;
  readonly files: ReplicaBlobFiles;
  /** The owner's reminder settings as this device knows them (32-SS5, Milestone 1021): the Hub does not sync them, so the default is one `due` reminder in UTC unless the host injects the owner's. */
  readonly reminderSettings: () => ReminderSettings;
  emit(change: ReplicaChange): void;
}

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

/** SQLite's default bound-variable limit is 999 on older builds, so batches stay well under it. */
const CHUNK = 400;

/** Builds the API items for rows, loading their collection and tag sets in batches. */
export async function hydrateItems(c: SqlConnection, rows: readonly ItemRow[]): Promise<ReplicaItem[]> {
  const collections = new Map<string, string[]>();
  const tags = new Map<string, string[]>();
  for (let at = 0; at < rows.length; at += CHUNK) {
    const ids = rows.slice(at, at + CHUNK).map((r) => r.item_id);
    const marks = ids.map(() => '?').join(', ');
    for (const row of await c.all<{ item_id: string; collection_id: string }>(`SELECT item_id, collection_id FROM item_collections WHERE item_id IN (${marks}) ORDER BY collection_id`, ...ids)) {
      (collections.get(row.item_id) ?? collections.set(row.item_id, []).get(row.item_id)!).push(row.collection_id);
    }
    for (const row of await c.all<{ item_id: string; name: string }>(`SELECT item_id, name FROM item_tags WHERE item_id IN (${marks}) ORDER BY name`, ...ids)) {
      (tags.get(row.item_id) ?? tags.set(row.item_id, []).get(row.item_id)!).push(row.name);
    }
  }
  return rows.map((r) => ({
    id: r.item_id, type: r.type, typeId: r.type_id, title: r.title, pinned: r.pinned === 1, archived: r.archived === 1, needsReview: r.needs_review === 1,
    trashedAt: r.trashed_at, purgeEligible: r.purge_eligible === 1, revision: r.revision, createdAt: r.created_at, updatedAt: r.updated_at,
    collectionIds: collections.get(r.item_id) ?? [], tags: tags.get(r.item_id) ?? [], deletedEdit: r.deleted_edit === 1, conflictOf: r.conflict_of,
    createdByDevice: r.created_by_device, inboxAt: r.inbox_at, inboxReason: r.inbox_reason, snoozedUntil: r.snoozed_until, syncState: r.sync_state,
    ...(r.pins === null ? {} : { pins: JSON.parse(r.pins) as ReplicaItem['pins'] }),
    ...(r.resurface === null ? {} : { resurface: JSON.parse(r.resurface) as ReplicaItem['resurface'] }),
  }));
}

export async function readItem(c: SqlConnection, itemId: string): Promise<ReplicaItem | null> {
  const row = await c.first<ItemRow>(`SELECT ${ITEM_COLUMNS} FROM items i WHERE i.item_id = ?`, itemId);
  return row === null ? null : (await hydrateItems(c, [row]))[0];
}

export async function itemRow(c: SqlConnection, itemId: string): Promise<ItemRow | null> {
  return c.first<ItemRow>(`SELECT ${ITEM_COLUMNS} FROM items i WHERE i.item_id = ?`, itemId);
}

export async function hasLiveOps(c: SqlConnection, itemId: string): Promise<boolean> {
  return (await c.first("SELECT 1 AS x FROM outbox_ops WHERE item_id = ? AND state IN ('pending', 'inflight') LIMIT 1", itemId)) !== null;
}

/**
 * A live (unsent) METADATA operation on the item: the ones whose optimistic fields a feed row must not overwrite. A structure operation (a property, a task, a reminder, a card) keeps its own optimistic rows, and an owner
 * operation (a comment, a resurfacing choice, a pin removal, "mark reviewed"; `owner-reconcile.ts`) does too, so neither counts.
 */
export async function hasLiveItemOps(c: SqlConnection, itemId: string): Promise<boolean> {
  return (await c.first("SELECT 1 AS x FROM outbox_ops WHERE item_id = ? AND state IN ('pending', 'inflight') AND op_type IN ('item.create', 'item.update', 'item.trash', 'item.restore') LIMIT 1", itemId)) !== null;
}

/** Runs `work` in one exclusive transaction; the handle is the only connection `work` may use. */
export const inTransaction = <T>(ctx: ReplicaContext, work: (tx: SqlConnection) => Promise<T>): Promise<T> => ctx.db.exclusive(work);
