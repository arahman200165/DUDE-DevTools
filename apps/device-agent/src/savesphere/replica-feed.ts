import type { SaveSphereAttachment, SaveSphereBookmark, SaveSphereCollection, SaveSphereItem, SaveSphereLink, SaveSphereReplicaItemPassages, SaveSphereTag } from '@dude-devtools/contracts/hub';
import { forgetRemovedItem, rememberRemovedItem } from './mirror/removed-items.js';
import { getRow, transaction } from '@dude-devtools/sqlite-store';
import { boundReplicaPassages, docKindOfId, isItemBaseKind, noteBodyDocId, normalizeTagName, passageAnchor } from '@dude-devtools/savesphere';
import type { ReplicaContext } from './replica-context.js';
import { hasLiveItemOps, hasNoteBody, itemRow, isoNow } from './replica-context.js';
import { removeOrphanBlobs } from './replica-blobs.js';
import { applyComment, applyCommentThread, applyMark, removeComment, removeCommentThread, removeItemComments, removeMark } from './replica-comments.js';
import { dropRemovedLink, holdsFeedLink, reapplyOwnerItemOps } from './replica-owner-ops.js';
import type { CollectionBase } from './replica-owner-ops.js';
import { encodeBase } from './replica-base.js';
import { applyStructure, emptyStructureChanges, noteStructureEntry, onCollectionRemoved, onItemRemoved, structureRefs } from './replica-structure.js';
import type { StructureChanges } from './replica-structure.js';
import { applyLogs, emptyLogChanges, logRefs, noteLogEntry, onItemRemovedLogs } from './replica-structure-store.js';
import type { LogChanges } from './replica-structure-store.js';
import type { ApplyFeedResult, ReplicaEntities, ReplicaEntityRef, ReplicaFeedEntry } from './replica-types.js';

/**
 * Applying the Hub's metadata change feed (PD-158). The feed names entities; it carries no bodies, so a page is applied in two steps: `feedRefs`
 * says which entities to fetch (items, collections, tags, links, attachments), and `applyFeedPage` applies the page with what came back. A page is
 * applied in ONE transaction together with the cursor, so a crash replays it and a replay is harmless (idempotent upserts; entries at or below the
 * stored cursor are skipped).
 *
 * Collapsing: only the LAST entry per entity in a page counts, and hydration returns the entity as it is now. `member` and `item-tag` rows (set
 * elements) are never applied one by one: any of them, upsert or delete, re-reads the item they belong to, whose rows carry the whole sets.
 * `bookmark` rows (Milestone 898) are keyed by the ITEM id and are upsert only: they re-read the bookmark's URL fields (`bookmarks`) and never touch the item row, because a fetch or
 * archive state change does not bump the item's revision. A bookmark row for an item this replica does not hold is dropped (the item's own feed row creates it).
 * `passages` rows (Milestone 988, PD-232) are keyed by the ITEM id: an upsert re-reads the item's derived passages (`ocr` and `annotation` text the Hub produced) and REPLACES every `origin = 'feed'` row of the item with the
 * answer (bounded again here, whatever the Hub sent); an item the Hub answers as missing, or a delete row, removes them. The rows a local note derive wrote (`origin = 'doc'`) are never touched, and a passages row for an item this
 * replica does not hold is dropped. A purge removes them with the item.
 * The 32-SS5 structure kinds (Milestone 1006: `item-type`, `property-def`, `view`, `saved-search`, and the field-level `item-property` keyed `<itemId>:<propertyId>`) are collapsed the same way and applied by `replica-structure.ts`
 * (upsert or tombstone, never regressing a newer revision, ignoring what is malformed or unknown). An item row carries `typeId` (PD-243).
 * The log kinds (Milestone 1021: `task-completion`, `reminder`, `card-review`, `card-state`) are collapsed the same way and applied by `replica-structure-store.ts` (unions, last-writer-wins, and the card state recomputed by replay).
 * `doc` rows only raise the document's remote sequence (the driver pulls the updates). Their entity id is the ITEM id for a note body (the stable alias, PD-218) and the `doc_id` itself
 * (it contains a colon) for every other kind; both are keyed here by `doc_id`. A `pdf-annotations` row for an attachment this replica does not hold yet is kept ownerless (`item_id` NULL)
 * and resolved by the document plan once the attachment arrives. Tombstones remove the entity; an item tombstone (a purge) removes
 * everything the replica holds for the item, its blobs included.
 * The 32-SS6 kinds (Milestone 1080: `comment-thread`, `comment`, `mark` keyed `<kind>:<id>`) are collapsed the same way and applied by `replica-comments.ts`; an unsent local change (`replica-owner-ops.ts`) stands on top
 * of whatever the page brings, for comments, links, collections and an item's pins, resurfacing choice and review flags.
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
  bookmarks: Set<string>;
  passages: Set<string>;
  passageDeletes: Set<string>;
  threads: Set<string>;
  threadDeletes: Set<string>;
  comments: Set<string>;
  commentDeletes: Set<string>;
  marks: Set<string>;
  markDeletes: Set<string>;
  docs: Map<string, number>;
  structure: StructureChanges;
  logs: LogChanges;
  fresh: number;
}

const leftOf = (entityId: string): string => entityId.split(':')[0] ?? entityId;

function collapse(entries: readonly ReplicaFeedEntry[], cursor: number): Collapsed {
  const out: Collapsed = {
    items: new Set(), itemDeletes: new Set(), collections: new Set(), collectionDeletes: new Set(), tags: new Set(), tagDeletes: new Set(),
    links: new Set(), linkDeletes: new Set(), attachments: new Set(), attachmentDeletes: new Set(), bookmarks: new Set(), passages: new Set(), passageDeletes: new Set(),
    threads: new Set(), threadDeletes: new Set(), comments: new Set(), commentDeletes: new Set(), marks: new Set(), markDeletes: new Set(), docs: new Map(), structure: emptyStructureChanges(), logs: emptyLogChanges(), fresh: 0,
  };
  const set = (kind: 'items' | 'collections' | 'tags' | 'links' | 'attachments', id: string, op: 'upsert' | 'delete'): void => {
    const live = out[kind];
    const dead = out[`${kind === 'items' ? 'item' : kind.slice(0, -1)}Deletes` as 'itemDeletes'];
    if (op === 'delete') { live.delete(id); dead.add(id); } else { dead.delete(id); live.add(id); }
  };
  const either = (live: Set<string>, dead: Set<string>, id: string, op: 'upsert' | 'delete'): void => {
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
      // Upsert only on the Hub; a delete (never sent) is ignored, because the item's tombstone removes the row.
      case 'bookmark': if (entry.op === 'upsert') out.bookmarks.add(entry.entityId); break;
      // The last row per item wins: an upsert asks for the current set (the Hub answers a missing item when none is left), a delete clears it without asking.
      case 'passages': if (entry.op === 'upsert') { out.passageDeletes.delete(entry.entityId); out.passages.add(entry.entityId); } else { out.passages.delete(entry.entityId); out.passageDeletes.add(entry.entityId); } break;
      case 'member': case 'item-tag': {
        const item = leftOf(entry.entityId);
        if (!out.itemDeletes.has(item)) out.items.add(item);
        break;
      }
      case 'item-type': case 'property-def': case 'view': case 'saved-search': case 'item-property': noteStructureEntry(out.structure, entry.entityKind, entry.entityId, entry.op); break;
      case 'task-completion': case 'reminder': case 'card-review': case 'card-state': noteLogEntry(out.logs, entry.entityKind, entry.entityId, entry.op); break;
      case 'comment-thread': either(out.threads, out.threadDeletes, entry.entityId, entry.op); break;
      case 'comment': either(out.comments, out.commentDeletes, entry.entityId, entry.op); break;
      case 'mark': either(out.marks, out.markDeletes, entry.entityId, entry.op); break;
      case 'doc': {
        if (entry.op !== 'upsert') break;
        const docId = entry.entityId.includes(':') ? entry.entityId : noteBodyDocId(entry.entityId);
        out.docs.set(docId, Math.max(out.docs.get(docId) ?? 0, entry.revision));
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
    ...[...c.bookmarks].filter((id) => !c.itemDeletes.has(id)).map((id) => ({ kind: 'bookmark' as const, id })),
    ...[...c.passages].filter((id) => !c.itemDeletes.has(id)).map((id) => ({ kind: 'passages' as const, id })),
    ...structureRefs(c.structure, c.itemDeletes),
    ...logRefs(c.logs, c.itemDeletes),
    ...[...c.threads].map((id) => ({ kind: 'comment-thread' as const, id })),
    ...[...c.comments].map((id) => ({ kind: 'comment' as const, id })),
    ...[...c.marks].map((id) => ({ kind: 'mark' as const, id })),
  ];
}

// ---- Item removal (purge) -----------------------------------------------------------------------------------------------------------------------

/** Removes every trace of an item: rows, document log and pending updates, passages (the triggers clear the index), links, attachments and orphaned blobs. */
export function removeItem(ctx: ReplicaContext, itemId: string): string[] {
  const { db } = ctx;
  const shas = (db.prepare('SELECT DISTINCT sha256 FROM attachments WHERE item_id = ?').all(itemId) as Array<{ sha256: string }>).map((r) => r.sha256);
  // An annotation layer that never found its owner (its attachment arrived after it) is removed with the attachment's item.
  for (const a of db.prepare('SELECT attachment_id FROM attachments WHERE item_id = ?').all(itemId) as Array<{ attachment_id: string }>) {
    db.prepare("DELETE FROM docs WHERE item_id IS NULL AND kind = 'pdf-annotations' AND substr(doc_id, 17, length(?) + 1) = ? || ':'").run(a.attachment_id, a.attachment_id);
  }
  db.prepare('DELETE FROM passages WHERE item_id = ?').run(itemId);
  // Before the attachment rows go: their marks are found through them.
  removeItemComments(db, itemId);
  db.prepare('DELETE FROM removed_links WHERE from_item_id = ?').run(itemId);
  for (const table of ['docs', 'doc_updates', 'doc_pending', 'item_collections', 'item_tags', 'attachments', 'bookmarks']) db.prepare(`DELETE FROM ${table} WHERE item_id = ?`).run(itemId);
  onItemRemoved(db, itemId);
  onItemRemovedLogs(db, itemId);
  db.prepare('DELETE FROM links WHERE from_item_id = ?').run(itemId);
  db.prepare('UPDATE links SET to_item_id = NULL, to_block_id = NULL WHERE to_item_id = ?').run(itemId);
  db.prepare("UPDATE outbox_ops SET state = 'rejected', reason = 'not-found', message = 'The item was removed on the Hub.', updated_at = ? WHERE item_id = ? AND state IN ('pending', 'inflight')").run(isoNow(ctx), itemId);
  // Finished history (acknowledged and conflict records) keeps the operation's envelope, which carries the item's title and tags: a permanent delete must not leave it behind.
  db.prepare("DELETE FROM outbox_ops WHERE item_id = ? AND state IN ('acked', 'conflict')").run(itemId);
  db.prepare('DELETE FROM items WHERE item_id = ?').run(itemId);
  return removeOrphanBlobs(ctx, shas);
}

// ---- Entity upserts -----------------------------------------------------------------------------------------------------------------------------

/** The Hub-confirmed state an optimistic edit is based on: the operation's `base` (the metadata) plus the local-only `inbox` copy a refused edit is reverted to (`replica-base.ts`). */
const metaOf = (item: SaveSphereItem): string => encodeBase({
  type: item.type, title: item.title, pinned: item.pinned, archived: item.archived, needsReview: item.needsReview, trashedAt: item.trashedAt,
  collectionIds: [...item.collectionIds], tags: [...item.tags],
}, { inboxAt: item.inboxAt ?? null, inboxReason: item.inboxReason ?? null, snoozedUntil: item.snoozedUntil ?? null });

function replaceSets(ctx: ReplicaContext, item: SaveSphereItem): void {
  const { db } = ctx;
  db.prepare('DELETE FROM item_collections WHERE item_id = ?').run(item.id);
  db.prepare('DELETE FROM item_tags WHERE item_id = ?').run(item.id);
  const addCollection = db.prepare('INSERT OR IGNORE INTO item_collections(item_id, collection_id) VALUES(?, ?)');
  for (const id of item.collectionIds) addCollection.run(item.id, id);
  const addTag = db.prepare('INSERT OR IGNORE INTO item_tags(item_id, name) VALUES(?, ?)');
  for (const name of item.tags) addTag.run(item.id, normalizeTagName(name) ?? name);
}

/** Returns false when the item was refused (not one of the base kinds: a vault type never reaches a replica). */
function upsertItem(ctx: ReplicaContext, item: SaveSphereItem): boolean {
  const { db } = ctx;
  if (!isItemBaseKind(item.type)) return false;
  // Only a `note` carries an owner type (the table's CHECK); anything else is the built-in type of its base kind.
  const typeId = item.type === 'note' ? item.typeId ?? null : null;
  const existing = itemRow(db, item.id);
  const local = existing !== undefined && (existing.sync_state !== 'synced' || hasLiveItemOps(db, item.id));
  if (existing === undefined) {
    db.prepare(
      `INSERT INTO items(item_id, type, type_id, title, pinned, archived, needs_review, trashed_at, purge_eligible, revision, created_at, updated_at, deleted_edit, conflict_of, created_by_device, sync_state,
         inbox_at, inbox_reason, snoozed_until)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'synced', ?, ?, ?)`,
    ).run(item.id, item.type, typeId, item.title, +item.pinned, +item.archived, +item.needsReview, item.trashedAt, +item.purgeEligible, item.revision, item.createdAt, item.updatedAt, +item.deletedEdit, item.conflictOf, item.createdByDevice,
      item.inboxAt ?? null, item.inboxAt == null ? null : item.inboxReason ?? null, item.inboxAt == null ? null : item.snoozedUntil ?? null);
    writeOwnerAttrs(ctx, item);
    replaceSets(ctx, item);
    return true;
  }
  if (existing.revision > item.revision && !local) return true;
  if (local) {
    // An unconfirmed local edit keeps its optimistic fields; the Hub's revision and metadata become the base the edit will be merged onto.
    db.prepare(
      `UPDATE items SET type_id = ?, revision = ?, base_json = ?, needs_review = ?, purge_eligible = ?, deleted_edit = ?, conflict_of = ?, created_by_device = ?, created_at = ?
       WHERE item_id = ?`,
    ).run(typeId, Math.max(item.revision, existing.revision), metaOf(item), +item.needsReview, +item.purgeEligible, +item.deletedEdit, item.conflictOf, item.createdByDevice, item.createdAt, item.id);
    writeOwnerAttrs(ctx, item);
    reapplyOwnerItemOps(db, item.id);
    return true;
  }
  db.prepare(
    `UPDATE items SET type_id = ?, title = ?, pinned = ?, archived = ?, needs_review = ?, trashed_at = ?, purge_eligible = ?, revision = ?, created_at = ?, updated_at = ?,
       deleted_edit = ?, conflict_of = ?, created_by_device = ?, sync_state = 'synced', base_json = NULL, inbox_at = ?, inbox_reason = ?, snoozed_until = ? WHERE item_id = ?`,
  ).run(typeId, item.title, +item.pinned, +item.archived, +item.needsReview, item.trashedAt, +item.purgeEligible, item.revision, item.createdAt, item.updatedAt, +item.deletedEdit, item.conflictOf, item.createdByDevice,
    item.inboxAt ?? null, item.inboxAt == null ? null : item.inboxReason ?? null, item.inboxAt == null ? null : item.snoozedUntil ?? null, item.id);
  writeOwnerAttrs(ctx, item);
  reapplyOwnerItemOps(db, item.id);
  replaceSets(ctx, item);
  return true;
}

/** The item entity's optional owner attributes: absent means empty. */
function writeOwnerAttrs(ctx: ReplicaContext, item: SaveSphereItem): void {
  ctx.db.prepare('UPDATE items SET pins = ?, resurface = ? WHERE item_id = ?')
    .run(item.pins === undefined ? null : JSON.stringify(item.pins), item.resurface === undefined ? null : JSON.stringify(item.resurface), item.id);
}

function upsertBookmark(ctx: ReplicaContext, b: SaveSphereBookmark): void {
  ctx.db.prepare(
    `INSERT INTO bookmarks(item_id, url, normalized_url, final_url, site_name, description, icon_sha256, image_sha256, fetch_state, fetch_error, fetched_at, archive_state, archive_error)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(item_id) DO UPDATE SET url = excluded.url, normalized_url = excluded.normalized_url, final_url = excluded.final_url, site_name = excluded.site_name,
       description = excluded.description, icon_sha256 = excluded.icon_sha256, image_sha256 = excluded.image_sha256, fetch_state = excluded.fetch_state,
       fetch_error = excluded.fetch_error, fetched_at = excluded.fetched_at, archive_state = excluded.archive_state, archive_error = excluded.archive_error`,
  ).run(b.itemId, b.url, b.normalizedUrl, b.finalUrl, b.siteName, b.description, b.iconSha256, b.imageSha256, b.fetchState, b.fetchError, b.fetchedAt, b.archiveState, b.archiveError);
}

/** Replaces the Hub-fed passages of an item with `fed` (null or empty: removes them). Bounded again here, and a passage whose kind and block ID do not agree is dropped, so a hostile Hub cannot grow or confuse the index. */
function replaceFedPassages(ctx: ReplicaContext, itemId: string, fed: SaveSphereReplicaItemPassages | undefined): void {
  const { db } = ctx;
  db.prepare("DELETE FROM passages WHERE item_id = ? AND origin = 'feed'").run(itemId);
  if (fed === undefined) return;
  const insert = db.prepare("INSERT INTO passages(item_id, block_id, kind, text, origin, page, attachment_id) VALUES(?, ?, ?, ?, 'feed', ?, ?)");
  const checked = fed.passages.filter((p) => passageAnchor(p.kind, p.blockId) !== null);
  for (const p of boundReplicaPassages(checked).passages) insert.run(itemId, p.blockId, p.kind, p.text, p.page, p.attachmentId);
}

function upsertCollection(ctx: ReplicaContext, c: SaveSphereCollection): void {
  // An unsent local change keeps its name, place and trash state; the Hub's become what a refusal restores.
  if (getRow(ctx.db.prepare('SELECT 1 AS x FROM collections WHERE collection_id = ? AND base_json IS NOT NULL'), c.id) !== undefined) {
    const base: CollectionBase = { name: c.name, parentId: c.parentId, trashedAt: c.trashedAt };
    ctx.db.prepare('UPDATE collections SET base_json = ?, revision = ?, is_deck = ? WHERE collection_id = ?').run(JSON.stringify(base), c.revision, c.deck === true ? 1 : 0, c.id);
    return;
  }
  ctx.db.prepare(
    `INSERT INTO collections(collection_id, kind, name, parent_id, sort, revision, created_at, updated_at, trashed_at, is_deck) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(collection_id) DO UPDATE SET kind = excluded.kind, name = excluded.name, parent_id = excluded.parent_id, sort = excluded.sort,
       revision = excluded.revision, updated_at = excluded.updated_at, trashed_at = excluded.trashed_at, is_deck = excluded.is_deck`,
  ).run(c.id, c.kind, c.name, c.parentId, c.sort, c.revision, c.createdAt, c.updatedAt, c.trashedAt, c.deck === true ? 1 : 0);
}

function upsertTag(ctx: ReplicaContext, t: SaveSphereTag): void {
  ctx.db.prepare('DELETE FROM tags WHERE name = ? AND tag_id != ?').run(t.name, t.id);
  ctx.db.prepare('INSERT INTO tags(tag_id, name, created_at) VALUES(?, ?, ?) ON CONFLICT(tag_id) DO UPDATE SET name = excluded.name').run(t.id, t.name, t.createdAt);
}

function upsertLink(ctx: ReplicaContext, l: SaveSphereLink): void {
  const { db } = ctx;
  // The Hub's derived links replace what this device derived locally for the same item.
  if (l.source === 'wikilink') db.prepare('DELETE FROM links WHERE from_item_id = ? AND local_derived = 1').run(l.fromItemId);
  if (holdsFeedLink(db, l)) return;
  db.prepare(
    `INSERT INTO links(link_id, kind, source, from_item_id, from_block_id, to_item_id, to_block_id, target_text, label, created_at, local_derived) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
     ON CONFLICT(link_id) DO UPDATE SET kind = excluded.kind, source = excluded.source, from_item_id = excluded.from_item_id, from_block_id = excluded.from_block_id,
       to_item_id = excluded.to_item_id, to_block_id = excluded.to_block_id, target_text = excluded.target_text, label = excluded.label, local_derived = 0, sync_state = 'synced'`,
  ).run(l.id, l.kind, l.source, l.fromItemId, l.fromBlockId, l.toItemId, l.toBlockId, l.targetText, l.label, l.createdAt);
}

function upsertAttachment(ctx: ReplicaContext, a: SaveSphereAttachment): void {
  const { db } = ctx;
  db.prepare(
    `INSERT INTO attachments(attachment_id, item_id, sha256, name, media_type, size, role, trashed_at, revision, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(attachment_id) DO UPDATE SET trashed_at = excluded.trashed_at, revision = excluded.revision, name = excluded.name, media_type = excluded.media_type`,
  ).run(a.id, a.itemId, a.sha256, a.name, a.mediaType, a.size, a.role, a.trashedAt, a.revision, a.createdAt);
  db.prepare('INSERT OR IGNORE INTO blobs(sha256, size) VALUES(?, ?)').run(a.sha256, a.size);
}

// ---- The page -----------------------------------------------------------------------------------------------------------------------------------

export interface FeedPage {
  entries: readonly ReplicaFeedEntry[];
  nextSeq: number;
  headSeq: number;
}

/** Applies one feed page and its cursor in one transaction. `entities` holds whatever `feedRefs` asked for; an entity missing from it is gone on the Hub and a tombstone follows. */
export function applyFeedPage(ctx: ReplicaContext, page: FeedPage, entities: ReplicaEntities, options: { fromHubFeed?: boolean } = {}): ApplyFeedResult {
  const { db } = ctx;
  const itemIds = new Set<string>();
  const removedBlobs: string[] = [];
  const result = transaction(db, () => {
    const cursor = getRow<{ feed_seq: number }>(db.prepare('SELECT feed_seq FROM replica_state WHERE id = 1'))?.feed_seq ?? 0;
    const c = collapse(page.entries, cursor);
    let refusedVault = 0;
    let tombstones = 0;

    // Attachments that vanish in this page (their own tombstone, or their item's purge): a layer row naming one can never get an owner, so it is not kept as an ownerless row below.
    const goneAttachments = new Set<string>(c.attachmentDeletes);
    for (const id of c.itemDeletes) {
      tombstones++;
      for (const a of db.prepare('SELECT attachment_id FROM attachments WHERE item_id = ?').all(id) as Array<{ attachment_id: string }>) goneAttachments.add(a.attachment_id);
      removedBlobs.push(...removeItem(ctx, id));
      // Only a delete the Hub itself wrote proves a permanent removal; a resync's own deletes prove nothing.
      if (options.fromHubFeed !== false) rememberRemovedItem(db, id, isoNow(ctx));
      itemIds.add(id);
    }
    for (const item of entities.items ?? []) {
      if (!c.items.has(item.id)) continue;
      if (!upsertItem(ctx, item)) refusedVault++;
      else { forgetRemovedItem(db, item.id); itemIds.add(item.id); }
    }
    // After the items, so a bookmark whose item arrived on this very page is kept; one for an item this replica does not hold (or that is not a bookmark) is dropped.
    for (const bookmark of entities.bookmarks ?? []) {
      if (!c.bookmarks.has(bookmark.itemId)) continue;
      if (itemRow(db, bookmark.itemId)?.type !== 'bookmark') continue;
      upsertBookmark(ctx, bookmark);
      itemIds.add(bookmark.itemId);
    }
    // The derived passages (Milestone 988): after the items, so an item that arrived on this page can hold them; for an item this replica does not hold there is nothing to attach them to.
    const fedPassages = new Map((entities.passages ?? []).map((p) => [p.itemId, p]));
    for (const id of [...c.passages, ...c.passageDeletes]) {
      if (c.itemDeletes.has(id) || itemRow(db, id) === undefined) continue;
      replaceFedPassages(ctx, id, c.passages.has(id) ? fedPassages.get(id) : undefined);
      itemIds.add(id);
    }
    for (const id of c.collectionDeletes) {
      tombstones++;
      db.prepare('DELETE FROM collections WHERE collection_id = ?').run(id);
      db.prepare('DELETE FROM item_collections WHERE collection_id = ?').run(id);
      onCollectionRemoved(db, id);
    }
    for (const collection of entities.collections ?? []) if (c.collections.has(collection.id)) upsertCollection(ctx, collection);
    for (const id of c.tagDeletes) { tombstones++; db.prepare('DELETE FROM tags WHERE tag_id = ?').run(id); }
    for (const tag of entities.tags ?? []) if (c.tags.has(tag.id)) upsertTag(ctx, tag);
    for (const id of c.linkDeletes) { tombstones++; db.prepare('DELETE FROM links WHERE link_id = ?').run(id); dropRemovedLink(db, id); }
    for (const link of entities.links ?? []) if (c.links.has(link.id)) upsertLink(ctx, link);

    const touchedShas: string[] = [];
    for (const id of c.attachmentDeletes) {
      tombstones++;
      const row = getRow<{ sha256: string }>(db.prepare('SELECT sha256 FROM attachments WHERE attachment_id = ?'), id);
      if (row !== undefined) touchedShas.push(row.sha256);
      db.prepare('DELETE FROM attachments WHERE attachment_id = ?').run(id);
    }
    for (const attachment of entities.attachments ?? []) {
      if (!c.attachments.has(attachment.id)) continue;
      // An attachment of an item this replica does not hold (a vault item cannot have one) is dropped.
      if (itemRow(db, attachment.itemId) === undefined) continue;
      upsertAttachment(ctx, attachment);
      itemIds.add(attachment.itemId);
    }
    removedBlobs.push(...removeOrphanBlobs(ctx, touchedShas));

    // After the items (a value needs its item) and before the documents.
    const structure = applyStructure(ctx, c.structure, entities);
    tombstones += structure.tombstones;
    for (const id of structure.itemIds) itemIds.add(id);
    // The completion log, reminders and flashcards (Milestone 1021): also after the items.
    const logs = applyLogs(ctx, c.logs, entities);
    tombstones += logs.tombstones;
    for (const id of logs.itemIds) itemIds.add(id);

    for (const [docId, revision] of c.docs) {
      const kind = docKindOfId(docId);
      if (kind === null) continue;
      let owner: string | null;
      if (kind === 'pdf-annotations') {
        if (goneAttachments.has(docId.split(':')[1] ?? '')) continue;
        owner = getRow<{ item_id: string }>(db.prepare('SELECT item_id FROM attachments WHERE attachment_id = ?'), docId.split(':')[1] ?? '')?.item_id ?? null;
      } else {
        owner = docId.slice(docId.indexOf(':') + 1);
      }
      if (owner !== null) {
        const item = itemRow(db, owner);
        if (item === undefined) continue;
        if (kind === 'note-body' && !hasNoteBody(item.type)) continue;
        if (kind === 'canvas' && item.type !== 'canvas') continue;
      }
      db.prepare(
        `INSERT INTO docs(doc_id, item_id, kind, remote_seq, updated_at) VALUES(?, ?, ?, ?, ?)
         ON CONFLICT(doc_id) DO UPDATE SET remote_seq = MAX(remote_seq, excluded.remote_seq), item_id = COALESCE(docs.item_id, excluded.item_id)`,
      ).run(docId, owner, kind, revision, isoNow(ctx));
    }

    // Comments and marks (Milestone 1080): after the items; a mark needs nothing to be here yet.
    for (const id of c.threadDeletes) { tombstones++; const item = removeCommentThread(db, id); if (item !== null) itemIds.add(item); }
    for (const id of c.commentDeletes) { tombstones++; const item = removeComment(db, id); if (item !== null) itemIds.add(item); }
    for (const thread of entities.commentThreads ?? []) if (c.threads.has(thread.id) && applyCommentThread(db, thread)) itemIds.add(thread.itemId);
    for (const comment of entities.comments ?? []) if (c.comments.has(comment.id) && applyComment(db, comment)) itemIds.add(comment.itemId);
    const marked = [...c.markDeletes, ...c.marks];
    for (const ref of c.markDeletes) { tombstones++; removeMark(db, ref); }
    for (const mark of entities.marks ?? []) if (c.marks.has(`${mark.kind}:${mark.id}`)) applyMark(db, mark);
    for (const ref of marked) if (ref.startsWith('item:') && itemRow(db, ref.slice(5)) !== undefined) itemIds.add(ref.slice(5));

    const next = Math.max(cursor, page.nextSeq);
    db.prepare('UPDATE replica_state SET feed_seq = ?, head_seq = MAX(head_seq, ?) WHERE id = 1').run(next, page.headSeq);
    return { applied: c.fresh, tombstones, refusedVault, cursor: next };
  });
  const out: ApplyFeedResult = { ...result, itemIds: [...itemIds], removedBlobs };
  if (out.itemIds.length > 0) ctx.emit({ kind: 'items', itemIds: out.itemIds });
  if (removedBlobs.length > 0) ctx.emit({ kind: 'blobs', sha256s: removedBlobs });
  ctx.emit({ kind: 'state' });
  return out;
}
