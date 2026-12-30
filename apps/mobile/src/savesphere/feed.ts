import type { SaveSphereAttachment, SaveSphereBookmark, SaveSphereCollection, SaveSphereItem, SaveSphereLink, SaveSphereReplicaItemPassages, SaveSphereTag } from '@dude-devtools/contracts/hub';
import { boundReplicaPassages, passageAnchor } from '@dude-devtools/savesphere/derived-passages';
import type { DocKind } from '@dude-devtools/savesphere/doc-kinds';
import { docKindOfId, noteBodyDocId } from '@dude-devtools/savesphere/doc-kinds';
import { isNoteLikeItemType, isVaultItemType, normalizeTagName } from '@dude-devtools/savesphere/item';
import { isItemTypeId, isPropertyDefId, isSavedSearchId, isViewId, parseItemPropertyKey } from '@dude-devtools/savesphere/structure';
import type { SqlConnection } from '../storage/sql';
import { removeOrphanBlobs } from './blobs';
import { applyComment, applyCommentThread, applyMark, removeComment, removeCommentThread, removeItemComments, removeMark } from './comments';
import type { ReplicaContext } from './context';
import { hasLiveItemOps, inTransaction, isoNow, itemRow } from './context';
import { dropRemovedLink, holdsFeedLink, reapplyOwnerItemOps } from './owner-reconcile';
import type { CollectionBase } from './owner-reconcile';
import * as structure from './structure';
import { applyLogs, emptyLogChanges, isLogKind, logRefs, noteLogEntry, onItemRemovedLogs } from './structure-store';
import type { LogChanges } from './structure-store';
import type { ApplyFeedResult, ReplicaEntities, ReplicaEntityRef, ReplicaFeedEntry } from './types';

/**
 * Applying the Hub's metadata change feed (PD-158). The feed names entities; it carries no bodies, so a page is applied in two steps: `feedRefs`
 * says which entities to fetch (items, collections, tags, links, attachments), and `applyFeedPage` applies the page with what came back. A page is
 * applied in ONE transaction together with the cursor, so a crash replays it and a replay is harmless (idempotent upserts; entries at or below the
 * stored cursor are skipped).
 *
 * Collapsing: only the LAST entry per entity in a page counts, and hydration returns the entity as it is now. `member` and `item-tag` rows (set
 * elements) are never applied one by one: any of them, upsert or delete, re-reads the item they belong to, whose rows carry the whole sets.
 * `passages` rows (Milestone 988, PD-232) are keyed by the ITEM id: an upsert re-reads the item's derived passages (`ocr` and `annotation` text the Hub produced) and REPLACES every `origin = 'feed'` row of the item with
 * the answer (bounded again here, whatever the Hub sent); an item the Hub answers as missing, or a delete row, removes them. The rows a local note derive wrote (`origin = 'doc'`) are never touched, and a passages row for an
 * item this replica does not hold is dropped. A purge removes them with the item.
 * The structure rows (32-SS5, Milestone 1006; `structure.ts`): `item-type`, `property-def`, `view` and `saved-search` rows are keyed by the entity's own id and name the whole record (a soft delete is an upsert with `deletedAt`, a
 * purge is a `delete`); an `item-property` row is FIELD-LEVEL, its id `<itemId>:<propertyId>` (split at the first colon): an upsert reads that one value again, a delete clears it. A row whose id is malformed is ignored.
 * The log kinds (Milestone 1021: `task-completion`, `reminder`, `card-review`, `card-state`) are collapsed the same way and applied by `structure-store.ts` (unions, last-writer-wins, and the card state recomputed by replay).
 * `doc` rows only raise the document's remote sequence (the driver pulls the updates); their entity id is the ITEM id for a note body and the `doc_id` (which contains `:`) for a canvas or an
 * annotation layer (PD-218), see `feedDocOf`. Tombstones remove the entity; an item tombstone (a purge) removes
 * everything the replica holds for the item, its blobs included.
 * The 32-SS6 kinds (Milestone 1080: `comment-thread`, `comment`, `mark` keyed `<kind>:<id>`) are collapsed the same way and applied by `comments.ts`; an unsent local change (`owner-edits.ts`) stands on top of whatever
 * the page brings, for comments, links, collections and an item's pins, resurfacing choice and review flags.
 */

interface Collapsed {
  items: Set<string>;
  itemDeletes: Set<string>;
  collections: Set<string>;
  collectionDeletes: Set<string>;
  tags: Set<string>;
  tagDeletes: Set<string>;
  links: Set<string>;
  linkDeletes: Set<string>;
  attachments: Set<string>;
  attachmentDeletes: Set<string>;
  /** Item ids whose bookmark row changed (upsert only: a bookmark has no tombstone of its own, the item's purge removes it). */
  bookmarks: Set<string>;
  /** Item ids whose derived passages must be read again (the last row per item was an upsert) and those whose last row was a delete. */
  passages: Set<string>;
  passageDeletes: Set<string>;
  /** Comments and marks (Milestone 1080); a mark is keyed `<kind>:<id>`. */
  threads: Set<string>;
  threadDeletes: Set<string>;
  comments: Set<string>;
  commentDeletes: Set<string>;
  marks: Set<string>;
  markDeletes: Set<string>;
  /** The structure entities (Milestone 1006): the last row per entity decides, as above. `itemProperties` are `<itemId>:<propertyId>` keys. */
  itemTypes: Set<string>;
  itemTypeDeletes: Set<string>;
  propertyDefs: Set<string>;
  propertyDefDeletes: Set<string>;
  views: Set<string>;
  viewDeletes: Set<string>;
  savedSearches: Set<string>;
  savedSearchDeletes: Set<string>;
  itemProperties: Set<string>;
  itemPropertyDeletes: Set<string>;
  /** The completion log, reminders and flashcards (Milestone 1021). */
  logs: LogChanges;
  /** Document rows by `doc_id`, with the highest revision the page carries. */
  docs: Map<string, { revision: number; kind: DocKind; owner: string }>;
  fresh: number;
}

const leftOf = (entityId: string): string => entityId.split(':')[0] ?? entityId;

/**
 * The document a feed `doc` row names (PD-218). The Hub's entity id is the item id for a note body (so every pre-32-SS4 feed row means the same as before) and the `doc_id` for any other
 * kind. `owner` is what locates the owning item: the item id for a note body or a canvas, the ATTACHMENT id for an annotation layer (its item is the attachment's). A well-formed id is
 * checked by the portable package; an id with a `:` that names no kind is not a document of this replica and is dropped.
 */
export function feedDocOf(entityId: string): { docId: string; kind: DocKind; owner: string } | null {
  if (!entityId.includes(':')) return { docId: noteBodyDocId(entityId), kind: 'note-body', owner: entityId };
  const kind = docKindOfId(entityId);
  if (kind === null) return null;
  const rest = entityId.slice(entityId.indexOf(':') + 1);
  return { docId: entityId, kind, owner: kind === 'pdf-annotations' ? (rest.split(':')[0] ?? rest) : rest };
}

function collapse(entries: readonly ReplicaFeedEntry[], cursor: number): Collapsed {
  const out: Collapsed = {
    items: new Set(), itemDeletes: new Set(), collections: new Set(), collectionDeletes: new Set(), tags: new Set(), tagDeletes: new Set(),
    links: new Set(), linkDeletes: new Set(), attachments: new Set(), attachmentDeletes: new Set(), bookmarks: new Set(), passages: new Set(), passageDeletes: new Set(), docs: new Map(), fresh: 0,
    itemTypes: new Set(), itemTypeDeletes: new Set(), propertyDefs: new Set(), propertyDefDeletes: new Set(), views: new Set(), viewDeletes: new Set(), savedSearches: new Set(), savedSearchDeletes: new Set(),
    itemProperties: new Set(), itemPropertyDeletes: new Set(), logs: emptyLogChanges(),
    threads: new Set(), threadDeletes: new Set(), comments: new Set(), commentDeletes: new Set(), marks: new Set(), markDeletes: new Set(),
  };
  const setIn = (live: Set<string>, dead: Set<string>, id: string, op: 'upsert' | 'delete'): void => {
    if (op === 'delete') { live.delete(id); dead.add(id); } else { dead.delete(id); live.add(id); }
  };
  const set = (kind: 'items' | 'collections' | 'tags' | 'links' | 'attachments', id: string, op: 'upsert' | 'delete'): void => {
    const live = out[kind];
    const dead = out[`${kind === 'items' ? 'item' : kind.slice(0, -1)}Deletes` as 'itemDeletes'];
    if (op === 'delete') { live.delete(id); dead.add(id); } else { dead.delete(id); live.add(id); }
  };
  for (const entry of [...entries].sort((a, b) => a.seq - b.seq)) {
    if (entry.seq <= cursor) continue;
    out.fresh++;
    switch (entry.entityKind) {
      case 'item': set('items', entry.entityId, entry.op); break;
      case 'collection': set('collections', entry.entityId, entry.op); break;
      case 'tag': set('tags', entry.entityId, entry.op); break;
      case 'link': set('links', entry.entityId, entry.op); break;
      case 'attachment': set('attachments', entry.entityId, entry.op); break;
      case 'bookmark': if (entry.op === 'upsert' && !out.itemDeletes.has(entry.entityId)) out.bookmarks.add(entry.entityId); break;
      case 'passages':
        if (entry.op === 'upsert') { out.passageDeletes.delete(entry.entityId); out.passages.add(entry.entityId); } else { out.passages.delete(entry.entityId); out.passageDeletes.add(entry.entityId); }
        break;
      case 'item-type': if (isItemTypeId(entry.entityId)) setIn(out.itemTypes, out.itemTypeDeletes, entry.entityId, entry.op); break;
      case 'property-def': if (isPropertyDefId(entry.entityId)) setIn(out.propertyDefs, out.propertyDefDeletes, entry.entityId, entry.op); break;
      case 'view': if (isViewId(entry.entityId)) setIn(out.views, out.viewDeletes, entry.entityId, entry.op); break;
      case 'saved-search': if (isSavedSearchId(entry.entityId)) setIn(out.savedSearches, out.savedSearchDeletes, entry.entityId, entry.op); break;
      case 'item-property': if (parseItemPropertyKey(entry.entityId) !== null) setIn(out.itemProperties, out.itemPropertyDeletes, entry.entityId, entry.op); break;
      case 'task-completion': case 'reminder': case 'card-review': case 'card-state': if (isLogKind(entry.entityKind)) noteLogEntry(out.logs, entry.entityKind, entry.entityId, entry.op); break;
      case 'comment-thread': setIn(out.threads, out.threadDeletes, entry.entityId, entry.op); break;
      case 'comment': setIn(out.comments, out.commentDeletes, entry.entityId, entry.op); break;
      case 'mark': setIn(out.marks, out.markDeletes, entry.entityId, entry.op); break;
      case 'member': case 'item-tag': {
        const item = leftOf(entry.entityId);
        if (!out.itemDeletes.has(item)) out.items.add(item);
        break;
      }
      case 'doc': {
        const doc = entry.op === 'upsert' ? feedDocOf(entry.entityId) : null;
        if (doc !== null) out.docs.set(doc.docId, { ...doc, revision: Math.max(out.docs.get(doc.docId)?.revision ?? 0, entry.revision) });
        break;
      }
    }
  }
  return out;
}

/** The entities a feed page needs fetched before it can be applied. */
export function feedRefs(entries: readonly ReplicaFeedEntry[], cursor: number): ReplicaEntityRef[] {
  const c = collapse(entries, cursor);
  return [
    ...[...c.items].map((id) => ({ kind: 'item' as const, id })),
    ...[...c.collections].map((id) => ({ kind: 'collection' as const, id })),
    ...[...c.tags].map((id) => ({ kind: 'tag' as const, id })),
    ...[...c.links].map((id) => ({ kind: 'link' as const, id })),
    ...[...c.attachments].map((id) => ({ kind: 'attachment' as const, id })),
    ...[...c.bookmarks].map((id) => ({ kind: 'bookmark' as const, id })),
    ...[...c.passages].filter((id) => !c.itemDeletes.has(id)).map((id) => ({ kind: 'passages' as const, id })),
    ...[...c.itemTypes].map((id) => ({ kind: 'item-type' as const, id })),
    ...[...c.propertyDefs].map((id) => ({ kind: 'property-def' as const, id })),
    ...[...c.views].map((id) => ({ kind: 'view' as const, id })),
    ...[...c.savedSearches].map((id) => ({ kind: 'saved-search' as const, id })),
    ...[...c.itemProperties].map((id) => ({ kind: 'item-property' as const, id })),
    ...logRefs(c.logs, c.itemDeletes),
    ...[...c.threads].map((id) => ({ kind: 'comment-thread' as const, id })),
    ...[...c.comments].map((id) => ({ kind: 'comment' as const, id })),
    ...[...c.marks].map((id) => ({ kind: 'mark' as const, id })),
  ];
}

// ---- Item removal (purge) -----------------------------------------------------------------------------------------------------------------------

/** Removes every trace of an item: rows, document log and pending updates, passages (the triggers clear the index), links, attachments and orphaned blob metadata. Returns the orphaned digests (the caller deletes their files after commit). */
export async function removeItem(c: SqlConnection, ctx: ReplicaContext, itemId: string): Promise<string[]> {
  const shas = (await c.all<{ sha256: string }>('SELECT DISTINCT sha256 FROM attachments WHERE item_id = ?', itemId)).map((r) => r.sha256);
  await c.run('DELETE FROM passages WHERE item_id = ?', itemId);
  // Before the attachment rows go: their marks are found through them.
  await removeItemComments(c, itemId);
  await c.run('DELETE FROM removed_links WHERE from_item_id = ?', itemId);
  for (const table of ['docs', 'doc_updates', 'doc_pending', 'item_collections', 'item_tags', 'attachments']) await c.run(`DELETE FROM ${table} WHERE item_id = ?`, itemId);
  await c.run('DELETE FROM links WHERE from_item_id = ?', itemId);
  await c.run('UPDATE links SET to_item_id = NULL, to_block_id = NULL WHERE to_item_id = ?', itemId);
  await c.run("UPDATE outbox_ops SET state = 'rejected', reason = 'not-found', message = 'The item was removed on the Hub.', updated_at = ? WHERE item_id = ? AND state IN ('pending', 'inflight')", isoNow(ctx), itemId);
  // Finished history (acknowledged and conflict records) keeps the operation's envelope, which carries the item's title and tags: a permanent delete must not leave it behind.
  await c.run("DELETE FROM outbox_ops WHERE item_id = ? AND state IN ('acked', 'conflict')", itemId);
  await c.run('DELETE FROM bookmarks WHERE item_id = ?', itemId);
  await structure.deleteItemProperties(c, itemId);
  await onItemRemovedLogs(c, itemId);
  await c.run('DELETE FROM items WHERE item_id = ?', itemId);
  return removeOrphanBlobs(c, shas);
}

// ---- Entity upserts -----------------------------------------------------------------------------------------------------------------------------

const metaOf = (item: SaveSphereItem): string => JSON.stringify({
  type: item.type, title: item.title, pinned: item.pinned, archived: item.archived, needsReview: item.needsReview, trashedAt: item.trashedAt,
  collectionIds: [...item.collectionIds], tags: [...item.tags],
});

async function replaceSets(c: SqlConnection, item: SaveSphereItem): Promise<void> {
  await c.run('DELETE FROM item_collections WHERE item_id = ?', item.id);
  await c.run('DELETE FROM item_tags WHERE item_id = ?', item.id);
  for (const id of item.collectionIds) await c.run('INSERT OR IGNORE INTO item_collections(item_id, collection_id) VALUES(?, ?)', item.id, id);
  for (const name of item.tags) await c.run('INSERT OR IGNORE INTO item_tags(item_id, name) VALUES(?, ?)', item.id, normalizeTagName(name) ?? name);
}

/**
 * The inbox fields of a Hub item as the replica stores them. A Hub from before Milestone 898 sends none (null); `inboxReason` and `snoozedUntil` are only ever kept with an `inboxAt`
 * (the table's CHECK would otherwise fail a whole feed page on one malformed row).
 */
function inboxOf(item: SaveSphereItem): { at: string | null; reason: string | null; until: string | null } {
  const at = item.inboxAt ?? null;
  return at === null ? { at: null, reason: null, until: null } : { at, reason: item.inboxReason ?? null, until: item.snoozedUntil ?? null };
}

/** The item types this replica stores: every base kind but the vault's (32-SS5 added `task`, `journal`, `flashcard`, `person` and `event`; a type a newer Hub adds is refused until a replica version knows it). */
const REPLICA_ITEM_TYPES: ReadonlySet<string> = new Set(['note', 'file', 'bookmark', 'canvas', 'task', 'journal', 'flashcard', 'person', 'event']);

/**
 * The owner-defined type of a Hub item (PD-243): its `type_id`, kept only for base kind `note` (the table's CHECK, and the Hub's rule) and only when it is a well-formed type id. A malformed value is stored as NULL (the
 * built-in type of the base kind) rather than failing the page.
 */
function typeIdOf(item: SaveSphereItem): string | null {
  const id = item.typeId ?? null;
  return id !== null && item.type === 'note' && isItemTypeId(id) ? id : null;
}

/** Returns false when the item was refused (a vault type, or a type this replica does not know). */
async function upsertItem(c: SqlConnection, item: SaveSphereItem): Promise<boolean> {
  if (isVaultItemType(item.type) || !REPLICA_ITEM_TYPES.has(item.type)) return false;
  const inbox = inboxOf(item);
  const typeId = typeIdOf(item);
  const existing = await itemRow(c, item.id);
  const local = existing !== null && (existing.sync_state !== 'synced' || await hasLiveItemOps(c, item.id));
  if (existing === null) {
    await c.run(
      `INSERT INTO items(item_id, type, type_id, title, pinned, archived, needs_review, trashed_at, purge_eligible, revision, created_at, updated_at, deleted_edit, conflict_of, created_by_device, sync_state, inbox_at, inbox_reason, snoozed_until)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'synced', ?, ?, ?)`,
      item.id, item.type, typeId, item.title, +item.pinned, +item.archived, +item.needsReview, item.trashedAt, +item.purgeEligible, item.revision, item.createdAt, item.updatedAt, +item.deletedEdit, item.conflictOf, item.createdByDevice,
      inbox.at, inbox.reason, inbox.until,
    );
    await writeOwnerAttrs(c, item);
    await replaceSets(c, item);
    return true;
  }
  if (existing.revision > item.revision && !local) return true;
  if (local) {
    // An unconfirmed local edit keeps its optimistic fields (the inbox fields included: the edit carries them, and the Hub settles them last-writer-wins); the Hub's revision and metadata become the base the edit will be merged onto.
    await c.run(
      `UPDATE items SET revision = ?, base_json = ?, needs_review = ?, purge_eligible = ?, deleted_edit = ?, conflict_of = ?, created_by_device = ?, created_at = ?
       WHERE item_id = ?`,
      Math.max(item.revision, existing.revision), metaOf(item), +item.needsReview, +item.purgeEligible, +item.deletedEdit, item.conflictOf, item.createdByDevice, item.createdAt, item.id,
    );
    await writeOwnerAttrs(c, item);
    await reapplyOwnerItemOps(c, item.id);
    return true;
  }
  await c.run(
    `UPDATE items SET type_id = ?, title = ?, pinned = ?, archived = ?, needs_review = ?, trashed_at = ?, purge_eligible = ?, revision = ?, created_at = ?, updated_at = ?,
       deleted_edit = ?, conflict_of = ?, created_by_device = ?, sync_state = 'synced', base_json = NULL, inbox_at = ?, inbox_reason = ?, snoozed_until = ? WHERE item_id = ?`,
    typeId, item.title, +item.pinned, +item.archived, +item.needsReview, item.trashedAt, +item.purgeEligible, item.revision, item.createdAt, item.updatedAt, +item.deletedEdit, item.conflictOf, item.createdByDevice,
    inbox.at, inbox.reason, inbox.until, item.id,
  );
  await writeOwnerAttrs(c, item);
  await reapplyOwnerItemOps(c, item.id);
  await replaceSets(c, item);
  return true;
}

/** The item entity's optional owner attributes: absent means empty. */
async function writeOwnerAttrs(c: SqlConnection, item: SaveSphereItem): Promise<void> {
  await c.run('UPDATE items SET pins = ?, resurface = ? WHERE item_id = ?',
    item.pins === undefined ? null : JSON.stringify(item.pins), item.resurface === undefined ? null : JSON.stringify(item.resurface), item.id);
}

/** The URL fields of a bookmark item. The state columns are stored as sent (a cache never refuses a state a newer Hub adds); an `INSERT OR REPLACE` keeps one row per item. */
async function upsertBookmark(c: SqlConnection, b: SaveSphereBookmark): Promise<void> {
  await c.run(
    `INSERT INTO bookmarks(item_id, url, normalized_url, final_url, site_name, description, icon_sha256, image_sha256, fetch_state, fetch_error, fetched_at, archive_state, archive_error)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(item_id) DO UPDATE SET url = excluded.url, normalized_url = excluded.normalized_url, final_url = excluded.final_url, site_name = excluded.site_name,
       description = excluded.description, icon_sha256 = excluded.icon_sha256, image_sha256 = excluded.image_sha256, fetch_state = excluded.fetch_state,
       fetch_error = excluded.fetch_error, fetched_at = excluded.fetched_at, archive_state = excluded.archive_state, archive_error = excluded.archive_error`,
    b.itemId, b.url, b.normalizedUrl, b.finalUrl, b.siteName, b.description, b.iconSha256, b.imageSha256, b.fetchState, b.fetchError, b.fetchedAt, b.archiveState, b.archiveError,
  );
}

async function upsertCollection(c: SqlConnection, col: SaveSphereCollection): Promise<void> {
  // An unsent local change keeps its name, place and trash state; the Hub's become what a refusal restores.
  if (await c.first('SELECT 1 AS x FROM collections WHERE collection_id = ? AND base_json IS NOT NULL', col.id) !== null) {
    const base: CollectionBase = { name: col.name, parentId: col.parentId, trashedAt: col.trashedAt };
    await c.run('UPDATE collections SET base_json = ?, revision = ?, is_deck = ? WHERE collection_id = ?', JSON.stringify(base), col.revision, col.deck === true ? 1 : 0, col.id);
    return;
  }
  await c.run(
    `INSERT INTO collections(collection_id, kind, name, parent_id, sort, revision, created_at, updated_at, trashed_at, is_deck) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(collection_id) DO UPDATE SET kind = excluded.kind, name = excluded.name, parent_id = excluded.parent_id, sort = excluded.sort,
       revision = excluded.revision, updated_at = excluded.updated_at, trashed_at = excluded.trashed_at, is_deck = excluded.is_deck`,
    col.id, col.kind, col.name, col.parentId, col.sort, col.revision, col.createdAt, col.updatedAt, col.trashedAt, col.deck === true ? 1 : 0,
  );
}

async function upsertTag(c: SqlConnection, t: SaveSphereTag): Promise<void> {
  await c.run('DELETE FROM tags WHERE name = ? AND tag_id != ?', t.name, t.id);
  await c.run('INSERT INTO tags(tag_id, name, created_at) VALUES(?, ?, ?) ON CONFLICT(tag_id) DO UPDATE SET name = excluded.name', t.id, t.name, t.createdAt);
}

async function upsertLink(c: SqlConnection, l: SaveSphereLink): Promise<void> {
  // The Hub's derived links replace what this device derived locally for the same item.
  if (l.source === 'wikilink') await c.run('DELETE FROM links WHERE from_item_id = ? AND local_derived = 1', l.fromItemId);
  if (await holdsFeedLink(c, l)) return;
  await c.run(
    `INSERT INTO links(link_id, kind, source, from_item_id, from_block_id, to_item_id, to_block_id, target_text, label, created_at, local_derived) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
     ON CONFLICT(link_id) DO UPDATE SET kind = excluded.kind, source = excluded.source, from_item_id = excluded.from_item_id, from_block_id = excluded.from_block_id,
       to_item_id = excluded.to_item_id, to_block_id = excluded.to_block_id, target_text = excluded.target_text, label = excluded.label, local_derived = 0, sync_state = 'synced'`,
    l.id, l.kind, l.source, l.fromItemId, l.fromBlockId, l.toItemId, l.toBlockId, l.targetText, l.label, l.createdAt,
  );
}

async function upsertAttachment(c: SqlConnection, a: SaveSphereAttachment): Promise<void> {
  await c.run(
    `INSERT INTO attachments(attachment_id, item_id, sha256, name, media_type, size, role, trashed_at, revision, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(attachment_id) DO UPDATE SET trashed_at = excluded.trashed_at, revision = excluded.revision, name = excluded.name, media_type = excluded.media_type`,
    a.id, a.itemId, a.sha256, a.name, a.mediaType, a.size, a.role, a.trashedAt, a.revision, a.createdAt,
  );
  await c.run('INSERT OR IGNORE INTO blobs(sha256, size) VALUES(?, ?)', a.sha256, a.size);
}

/** Replaces the Hub-fed passages of an item with `fed` (undefined: removes them). Bounded again here, and a passage whose kind and block ID do not agree is dropped, so a hostile Hub cannot grow or confuse the index. */
async function replaceFedPassages(c: SqlConnection, itemId: string, fed: SaveSphereReplicaItemPassages | undefined): Promise<void> {
  await c.run("DELETE FROM passages WHERE item_id = ? AND origin = 'feed'", itemId);
  if (fed === undefined) return;
  const checked = fed.passages.filter((p) => passageAnchor(p.kind, p.blockId) !== null);
  for (const p of boundReplicaPassages(checked).passages) {
    await c.run("INSERT INTO passages(item_id, block_id, kind, text, origin, page, attachment_id) VALUES(?, ?, ?, ?, 'feed', ?, ?)", itemId, p.blockId, p.kind, p.text, p.page, p.attachmentId);
  }
}

// ---- The page -----------------------------------------------------------------------------------------------------------------------------------

export interface FeedPage {
  entries: readonly ReplicaFeedEntry[];
  nextSeq: number;
  headSeq: number;
}

/** Applies one feed page and its cursor in one transaction. `entities` holds whatever `feedRefs` asked for; an entity missing from it is gone on the Hub and a tombstone follows. */
export async function applyFeedPage(ctx: ReplicaContext, page: FeedPage, entities: ReplicaEntities): Promise<ApplyFeedResult> {
  const itemIds = new Set<string>();
  const removedBlobs: string[] = [];
  const result = await inTransaction(ctx, async (c) => {
    const cursor = (await c.first<{ feed_seq: number }>('SELECT feed_seq FROM replica_state WHERE id = 1'))?.feed_seq ?? 0;
    const co = collapse(page.entries, cursor);
    let refusedVault = 0;
    let tombstones = 0;

    for (const id of co.itemDeletes) { tombstones++; removedBlobs.push(...await removeItem(c, ctx, id)); itemIds.add(id); }
    for (const item of entities.items ?? []) {
      if (!co.items.has(item.id)) continue;
      if (!await upsertItem(c, item)) refusedVault++;
      else itemIds.add(item.id);
    }
    for (const id of co.collectionDeletes) {
      tombstones++;
      await c.run('DELETE FROM collections WHERE collection_id = ?', id);
      await c.run('DELETE FROM item_collections WHERE collection_id = ?', id);
    }
    for (const collection of entities.collections ?? []) if (co.collections.has(collection.id)) await upsertCollection(c, collection);
    for (const id of co.tagDeletes) { tombstones++; await c.run('DELETE FROM tags WHERE tag_id = ?', id); }
    for (const tag of entities.tags ?? []) if (co.tags.has(tag.id)) await upsertTag(c, tag);
    for (const id of co.linkDeletes) { tombstones++; await c.run('DELETE FROM links WHERE link_id = ?', id); await dropRemovedLink(c, id); }
    for (const link of entities.links ?? []) if (co.links.has(link.id)) await upsertLink(c, link);

    // The structure entities (Milestone 1006): after the items they describe, definitions before the values that need them. Purges first, like every kind above.
    for (const id of co.itemTypeDeletes) { tombstones++; await structure.deleteItemType(c, id); }
    for (const t of entities.itemTypes ?? []) if (co.itemTypes.has(t.id)) await structure.upsertItemType(c, t);
    for (const id of co.propertyDefDeletes) { tombstones++; await structure.deletePropertyDef(c, id); }
    for (const d of entities.propertyDefs ?? []) if (co.propertyDefs.has(d.id)) await structure.upsertPropertyDef(c, d);
    for (const id of co.viewDeletes) { tombstones++; await structure.deleteView(c, id); }
    for (const v of entities.views ?? []) if (co.views.has(v.id)) await structure.upsertView(c, v);
    for (const id of co.savedSearchDeletes) { tombstones++; await structure.deleteSavedSearch(c, id); }
    for (const s of entities.savedSearches ?? []) if (co.savedSearches.has(s.id)) await structure.upsertSavedSearch(c, s);
    for (const key of co.itemPropertyDeletes) {
      tombstones++;
      const parsed = parseItemPropertyKey(key);
      if (parsed !== null) { await structure.deleteItemProperty(c, parsed.itemId, parsed.propertyId); itemIds.add(parsed.itemId); }
    }
    for (const value of entities.itemProperties ?? []) {
      if (!co.itemProperties.has(`${value.itemId}:${value.propertyId}`)) continue;
      if (await structure.upsertItemProperty(c, value)) itemIds.add(value.itemId);
    }

    // The completion log, reminders and flashcards (Milestone 1021): also after the items.
    const logs = await applyLogs(c, ctx, co.logs, entities);
    tombstones += logs.tombstones;
    for (const id of logs.itemIds) itemIds.add(id);

    const touchedShas: string[] = [];
    for (const id of co.attachmentDeletes) {
      tombstones++;
      const row = await c.first<{ sha256: string }>('SELECT sha256 FROM attachments WHERE attachment_id = ?', id);
      if (row !== null) touchedShas.push(row.sha256);
      await c.run('DELETE FROM attachments WHERE attachment_id = ?', id);
    }
    for (const attachment of entities.attachments ?? []) {
      if (!co.attachments.has(attachment.id)) continue;
      // An attachment of an item this replica does not hold (a vault item cannot have one) is dropped.
      if (await itemRow(c, attachment.itemId) === null) continue;
      await upsertAttachment(c, attachment);
      itemIds.add(attachment.itemId);
    }
    removedBlobs.push(...await removeOrphanBlobs(c, touchedShas));

    // Bookmark rows belong to an item this replica holds (the item row is applied above, in the same page); one for an item it does not hold is dropped, like an attachment's.
    for (const bookmark of entities.bookmarks ?? []) {
      if (!co.bookmarks.has(bookmark.itemId)) continue;
      const row = await itemRow(c, bookmark.itemId);
      if (row === null || row.type !== 'bookmark') continue;
      await upsertBookmark(c, bookmark);
      itemIds.add(bookmark.itemId);
    }

    // The derived passages (Milestone 988): after the items, so an item that arrived on this page can hold them; for an item this replica does not hold there is nothing to attach them to.
    const fedPassages = new Map((entities.passages ?? []).map((p) => [p.itemId, p]));
    for (const id of [...co.passages, ...co.passageDeletes]) {
      if (co.itemDeletes.has(id) || await itemRow(c, id) === null) continue;
      await replaceFedPassages(c, id, co.passages.has(id) ? fedPassages.get(id) : undefined);
      itemIds.add(id);
    }

    for (const [docId, { kind, owner, revision }] of co.docs) {
      // An annotation layer belongs to the item of its attachment (the attachment rows of this page were applied above); a note body to a `note`, a canvas to a `canvas`.
      const itemId = kind === 'pdf-annotations' ? (await c.first<{ item_id: string }>('SELECT item_id FROM attachments WHERE attachment_id = ?', owner))?.item_id : owner;
      if (itemId === undefined) continue;
      const item = await itemRow(c, itemId);
      if (item === null || (kind === 'note-body' && !isNoteLikeItemType(item.type)) || (kind === 'canvas' && item.type !== 'canvas')) continue;
      await c.run(
        `INSERT INTO docs(doc_id, item_id, kind, remote_seq, updated_at) VALUES(?, ?, ?, ?, ?)
         ON CONFLICT(doc_id) DO UPDATE SET remote_seq = MAX(remote_seq, excluded.remote_seq)`,
        docId, itemId, kind, revision, isoNow(ctx),
      );
    }

    // Comments and marks (Milestone 1080): after the items; a mark needs nothing to be here yet.
    for (const id of co.threadDeletes) { tombstones++; const item = await removeCommentThread(c, id); if (item !== null) itemIds.add(item); }
    for (const id of co.commentDeletes) { tombstones++; const item = await removeComment(c, id); if (item !== null) itemIds.add(item); }
    for (const thread of entities.commentThreads ?? []) if (co.threads.has(thread.id) && await applyCommentThread(c, thread)) itemIds.add(thread.itemId);
    for (const comment of entities.comments ?? []) if (co.comments.has(comment.id) && await applyComment(c, comment)) itemIds.add(comment.itemId);
    const marked = [...co.markDeletes, ...co.marks];
    for (const ref of co.markDeletes) { tombstones++; await removeMark(c, ref); }
    for (const mark of entities.marks ?? []) if (co.marks.has(`${mark.kind}:${mark.id}`)) await applyMark(c, mark);
    for (const ref of marked) if (ref.startsWith('item:') && await itemRow(c, ref.slice(5)) !== null) itemIds.add(ref.slice(5));

    const next = Math.max(cursor, page.nextSeq);
    await c.run('UPDATE replica_state SET feed_seq = ?, head_seq = MAX(head_seq, ?) WHERE id = 1', next, page.headSeq);
    return { applied: co.fresh, tombstones, refusedVault, cursor: next };
  });
  for (const sha of removedBlobs) await ctx.files.delete(sha);
  const out: ApplyFeedResult = { ...result, itemIds: [...itemIds], removedBlobs };
  if (out.itemIds.length > 0) ctx.emit({ kind: 'items', itemIds: out.itemIds });
  if (removedBlobs.length > 0) ctx.emit({ kind: 'blobs', sha256s: removedBlobs });
  ctx.emit({ kind: 'state' });
  return out;
}
