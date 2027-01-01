import type { SaveSphereItemPatch, SaveSphereMetadataOp, SaveSphereReplicaMark, SaveSphereReplicaMarkKind } from '@dude-devtools/contracts/hub';
import type { EvictionPlan } from '@dude-devtools/savesphere/budget';
import { createUuidv7Generator } from '@dude-devtools/savesphere/ids';
import type { GraphSource } from '@dude-devtools/savesphere/graph/graph-read';
import { REPLICA_HELD_REFS_SQL, resyncDeletes } from '@dude-devtools/savesphere/replica-resync';
import type { ReminderSettings } from '@dude-devtools/savesphere/reminder';
import { BUILTIN_ITEM_TYPES, BUILTIN_ITEM_TYPE_SEEDED_AT } from '@dude-devtools/savesphere/structure';
import type { ItemPropertyRecord, ItemTypeRecord, PropertyDefRecord, SavedSearchRecord, ViewRecord } from '@dude-devtools/savesphere/structure';
import type { SqlConnection, SqlDatabase } from '../storage/sql';
import * as blobs from './blobs';
import * as comments from './comments';
import { createOwnerEdits } from './owner-edits';
import type { OwnerEdits } from './owner-edits';
import type { ReplicaBlobFiles, ReplicaContext } from './context';
import { NO_BLOB_FILES, inTransaction, isoNow, readItem } from './context';
import * as docs from './docs';
import * as feed from './feed';
import * as outbox from './outbox';
import * as query from './query';
import * as saves from './save-state';
import * as structure from './structure';
import { createStructureEdits } from './structure-edits';
import type { StructureEdits } from './structure-edits';
import { readGraphSource } from './graph-reads';
import { createInboxReads } from './inbox-reads';
import type { InboxReads } from './inbox-reads';
import { createInboxTriage } from './inbox-triage';
import type { InboxTriage } from './inbox-triage';
import { createStructureReads } from './structure-reads';
import type { StructureReads } from './structure-reads';
import { createReplicaViews } from './views';
import type { ReplicaViews } from './views';
import { ReplicaError } from './types';
import type {
  ApplyFeedResult, DerivedData, DocRef, DocTarget, ItemFilter, MaterializedDoc, OpResultInput, OpState, OutboxSummary, ReplicaBookmark, ReplicaChange, ReplicaCommentThread, ReplicaEntities, ReplicaEntityRef,
  ReplicaFeedEntry, ReplicaItem, ReplicaOp, ReplicaStateView, ReplicaUsage, SearchOptions, SearchPage,
} from './types';

export interface MobileReplicaOptions {
  /** The shared `dude-devtools-mobile.db` handle (migration 2 created the replica tables). Every statement already goes through its serial gate. */
  db: SqlDatabase;
  now?: () => Date;
  /** Mints operation and item ids; a UUIDv7 over `crypto.getRandomValues` by default (the app passes its own generator). */
  newId?: () => string;
  /** The native file layer for attachment bytes; the replica only asks it to forget a file whose metadata is gone. */
  blobFiles?: ReplicaBlobFiles;
  /** The owner's reminder settings as this device knows them (32-SS5, Milestone 1021). The Hub does not sync them: absent, one `due` reminder in UTC with no quiet hours. */
  reminderSettings?: () => ReminderSettings;
}

/** What a replica assumes of the owner's reminder settings until the host says otherwise (the Hub's own defaults). */
export const DEFAULT_REMINDER_SETTINGS: ReminderSettings = { defaultOffsetsMinutes: [0], ownerTz: 'UTC' };

/**
 * The Android SaveSphere replica (32-SS2, Milestone 880, PD-158, PD-169, PD-173, PD-174): the same logical API and rules as the Agent's `SaveSphereReplica`, over the
 * async mobile SQL abstraction. Native code stores Yjs updates as opaque bytes and never decodes them (the editor WebView applies them); derived data (passages and
 * links) arrives from the writer. Every mutation is one exclusive transaction; reads use the shared connection. The network side is NOT here: a sync engine calls this
 * API through the `ReplicaCategoryEngine` seam (`engine.ts`).
 */
export interface MobileReplica {
  // -- state and budget
  state(): Promise<ReplicaStateView>;
  /** The owner said yes on this device (the Hub-side `enable` happens in the sync engine). */
  markEnabled(): Promise<void>;
  /** The owner turned replication off but keeps the local copy: clears `enabled` and `confirmed` (cursor, rows, blobs and unsent edits stay). */
  markDisabled(): Promise<void>;
  /** The first-sync preview and budget prompt were confirmed. Needs `markEnabled` first. */
  markConfirmed(budgetBytes?: number): Promise<void>;
  setBudget(bytes: number): Promise<void>;
  /** Wipes every row, document and blob record and resets the cursor so the next enable is a full rebase. Refuses while local changes are unsynced unless `discardPending`. */
  reset(options?: { discardPending?: boolean }): Promise<void>;
  recordSyncResult(result: { ok: boolean; error?: string }): Promise<void>;
  /** The owner key the Hub derives journal entry ids from (Milestone 1021); stored when the Hub says it, so a journal entry can be opened offline. */
  setOwnerKey(ownerKey: string): Promise<void>;
  // -- feed
  feedCursor(): Promise<number>;
  /** Everything held that the Hub should know, to ask it about after an expired cursor (Milestone 1089). */
  heldRefs(): Promise<ReplicaEntityRef[]>;
  /** Removes what the Hub no longer has (`gone`) as its delete rows would, then reads the feed from 0 again. Unsent changes stay. */
  resync(gone: readonly ReplicaEntityRef[]): Promise<void>;
  /** Which entities to fetch for a page of feed entries (those above the cursor, collapsed to the last entry per entity). */
  feedRefs(entries: readonly ReplicaFeedEntry[]): Promise<ReplicaEntityRef[]>;
  /** Applies one feed page plus the fetched entities and the cursor in ONE transaction; a replay is harmless. Tombstones remove every trace, outbox records included. */
  applyFeedPage(page: { entries: readonly ReplicaFeedEntry[]; nextSeq: number; headSeq: number }, entities: ReplicaEntities): Promise<ApplyFeedResult>;
  // -- metadata edits and the outbox
  createItem(input: outbox.CreateItemInput): Promise<ReplicaItem>;
  editItem(itemId: string, patch: SaveSphereItemPatch): Promise<ReplicaItem>;
  trashItem(itemId: string): Promise<ReplicaItem>;
  restoreItem(itemId: string): Promise<ReplicaItem>;
  queueOp(op: SaveSphereMetadataOp): Promise<string>;
  // -- comments, marks, resurfacing, pins, review, manual links and notebooks (32-SS6, Milestone 1080): optimistic local writes with one outbox operation each (`owner-edits.ts`)
  listCommentThreads(itemId: string): Promise<ReplicaCommentThread[]>;
  /** The marks of one kind: of the given ids, or every one. */
  listMarks(kind: SaveSphereReplicaMarkKind, ids?: readonly string[]): Promise<SaveSphereReplicaMark[]>;
  readonly ownerEdits: OwnerEdits;
  /** True when the oldest unsent operation waits for document updates. */
  hasHeldOps(): Promise<boolean>;
  /** Items whose create the Hub has not seen: their documents cannot be pushed yet. */
  itemsAwaitingCreate(): Promise<string[]>;
  recoverInflight(): Promise<number>;
  claimOps(maxOps?: number): ReturnType<typeof outbox.claimOps>;
  releaseOps(opIds: readonly string[]): Promise<void>;
  applyOpResults(results: readonly OpResultInput[]): Promise<outbox.ApplyOpResultsSummary>;
  listOps(states?: readonly OpState[]): Promise<ReplicaOp[]>;
  dismissOp(opId: string): Promise<boolean>;
  outbox(): Promise<OutboxSummary>;
  // -- documents (opaque bytes)
  /** Every document call takes a `DocTarget`: an item id is that item's note body, `{ itemId, docId }` addresses any document (PD-218). */
  appendLocalUpdate(itemId: DocTarget, bytes: Uint8Array, options?: { opId?: string; derived?: DerivedData }): Promise<docs.LocalUpdateResult>;
  replaceDerived(itemId: string, derived: DerivedData): Promise<void>;
  staleDerivedDocs(): Promise<string[]>;
  materializeDoc(doc: DocTarget): Promise<MaterializedDoc | null>;
  applyPulledUpdates(doc: DocTarget, updates: readonly docs.PulledUpdate[], hubLastSeq?: number): Promise<docs.PullApplyResult>;
  applyDocSnapshot(doc: DocTarget, bytes: Uint8Array, seq: number): Promise<void>;
  docsWithPendingUpdates(): Promise<DocRef[]>;
  claimDocUpdates(doc: DocTarget, maxBytes?: number): ReturnType<typeof docs.claimDocUpdates>;
  releaseDocUpdates(opIds: readonly string[]): Promise<void>;
  ackDocUpdates(doc: DocTarget, opIds: readonly string[], hubLastSeq: number): Promise<void>;
  failDocUpdates(doc: DocTarget, opIds: readonly string[], reason: string): Promise<void>;
  setDocError(doc: DocTarget, message: string | null): Promise<void>;
  planDocPulls(limit?: number): Promise<docs.DocPullPlan>;
  // -- reads
  getItem(itemId: string): Promise<ReplicaItem | null>;
  /** The URL fields of a bookmark item (Milestone 898); null when the item is not a bookmark or its row has not arrived. */
  getBookmark(itemId: string): Promise<ReplicaBookmark | null>;
  listItems(filter?: ItemFilter): Promise<ReplicaItem[]>;
  needsReview(limit?: number): Promise<ReplicaItem[]>;
  search(q: string, options?: SearchOptions): Promise<SearchPage>;
  backlinks(itemId: string, options?: { includeTrashed?: boolean }): Promise<query.BacklinkRow[]>;
  listLinks(itemId: string): Promise<query.LinkRow[]>;
  /** A note's text in block order as last derived (read-only view; Milestone 881 replaces it with the editor). */
  listPassages(itemId: string): Promise<query.PassageRow[]>;
  listAttachments(itemId: string): Promise<query.AttachmentRow[]>;
  getAttachment(attachmentId: string): Promise<query.AttachmentRow | null>;
  /** PD-164 save state per item; without ids, every item that is not settled. */
  itemSaveStates(itemIds?: readonly string[], limit?: number): Promise<saves.ItemSaveRow[]>;
  saveSummary(): Promise<saves.SaveSummary>;
  /** True while operations or document updates have not reached the Hub. */
  hasPendingChanges(): Promise<boolean>;
  listCollections(options?: { includeTrashed?: boolean }): Promise<query.CollectionRow[]>;
  // -- views, saved searches and smart collections (32-SS5, Milestone 1013): evaluated on this device (`views.ts`)
  /** The same query model, compiler and formula engine as the Hub; computed values at read time; `hub-only` for hybrid or semantic search. */
  evaluateQuery: ReplicaViews['evaluateQuery'];
  evaluateView: ReplicaViews['evaluateView'];
  evaluateSavedSearch: ReplicaViews['evaluateSavedSearch'];
  /** The members of a collection; a smart collection lists its saved search (read-only, at most 5,000, `truncated`). */
  collectionMembers: ReplicaViews['collectionMembers'];
  collectionCounts: ReplicaViews['collectionCounts'];
  smartSearchOf: ReplicaViews['smartSearchOf'];
  listTags(): ReturnType<typeof query.listTags>;
  // -- structure (32-SS5, Milestone 1006: read-only here; the Hub is canonical)
  /** Every item type in `position` order: the nine seeded `builtin:*` rows and the owner types (soft-deleted ones only with `includeDeleted`). */
  listItemTypes(options?: structure.StructureListOptions): Promise<ItemTypeRecord[]>;
  /** The property definitions of one type row, in `position` order. */
  listPropertyDefs(typeId: string, options?: structure.StructureListOptions): Promise<PropertyDefRecord[]>;
  /** The stored property values of the given items (computed values are never stored; a value whose definition is not on this device is left out). */
  listItemProperties(itemIds: readonly string[]): Promise<ItemPropertyRecord[]>;
  listViews(options?: structure.StructureListOptions): Promise<ViewRecord[]>;
  listSavedSearches(options?: structure.StructureListOptions): Promise<SavedSearchRecord[]>;
  counts(): ReturnType<typeof query.countItems>;
  // -- structure edits and reads (32-SS5, Milestone 1021): optimistic local writes that queue outbox operations (property values, tasks, reminders, the journal, flashcards), and local reads that mirror the Hub routes
  // (the agenda, the completion log, reminders, journal entries, decks and the day's queue). The twin of the Agent's `structureEdits` and `structureReads`. A queue card carries the item's title and its scheduling
  // preview but no front and back: the WebView host reads the item's document for them.
  readonly structureEdits: StructureEdits;
  readonly structureReads: StructureReads;
  // -- the inbox (32-SS5, Milestone 1022): the list and counts over this device's rows, snooze evaluated at read time, and per-item triage through the EXISTING outbox operations; the twin of the Agent's `inboxReads` and `inboxTriage`
  readonly inboxReads: InboxReads;
  /** The live items and links of this phone, for the global graph (32-SS6, Milestone 1111; `graph-reads.ts`). */
  graphSource(): Promise<GraphSource>;
  readonly inboxTriage: InboxTriage;
  // -- blobs and the budget
  usage(): Promise<ReplicaUsage>;
  planBlobFetches(): Promise<blobs.BlobFetchPlan>;
  markBlobPresent(sha256: string): Promise<void>;
  markBlobFailed(sha256: string, message: string): Promise<void>;
  /** Counts a use of a stored blob for the LRU; false when the blob is not on this device. */
  touchBlob(sha256: string): Promise<boolean>;
  /** Evicts unpinned attachment blobs, least recently used first, until usage fits the budget. */
  enforceBudget(): Promise<EvictionPlan>;
  onChange(listener: (change: ReplicaChange) => void): () => void;
}

interface StateRow {
  enabled: number; confirmed: number; confirmed_at: string | null; budget_bytes: number; feed_seq: number; head_seq: number;
  last_synced_at: string | null; last_error: string | null; failure_count: number; owner_key: string | null;
}

const TABLES_TO_CLEAR = [
  'passages', 'items', 'collections', 'item_collections', 'tags', 'item_tags', 'links', 'attachments', 'blobs', 'docs', 'doc_updates', 'doc_pending', 'outbox_ops', 'bookmarks',
  'item_properties', 'property_defs', 'item_types', 'views', 'saved_searches', 'task_completions', 'reminders', 'card_state', 'card_reviews', 'property_pending',
  'comment_threads', 'comments', 'marks', 'removed_links', 'link_text',
] as const;

function defaultNewId(now: () => Date): () => string {
  const random = (length: number): Uint8Array => {
    const source = (globalThis as { crypto?: { getRandomValues?<T extends ArrayBufferView>(array: T): T } }).crypto;
    if (source?.getRandomValues === undefined) throw new Error('A secure random source is required to create SaveSphere ids.');
    return source.getRandomValues(new Uint8Array(length));
  };
  return createUuidv7Generator(() => now().getTime(), random);
}

export function createMobileReplica(options: MobileReplicaOptions): MobileReplica {
  const listeners = new Set<(change: ReplicaChange) => void>();
  const now = options.now ?? (() => new Date());
  const ctx: ReplicaContext = {
    db: options.db,
    now,
    newId: options.newId ?? defaultNewId(now),
    files: options.blobFiles ?? NO_BLOB_FILES,
    reminderSettings: options.reminderSettings ?? (() => DEFAULT_REMINDER_SETTINGS),
    emit(change) {
      for (const listener of listeners) {
        try { listener(change); } catch { /* a listener must never break a write */ }
      }
    },
  };
  const { db } = ctx;
  const views = createReplicaViews({ db, now });
  const stateRow = async (c: SqlConnection = db): Promise<StateRow> => (await c.first<StateRow>('SELECT * FROM replica_state WHERE id = 1')) as StateRow;
  const budget = async (): Promise<number> => (await stateRow()).budget_bytes;

  const state = async (): Promise<ReplicaStateView> => {
    const r = await stateRow();
    return {
      enabled: r.enabled === 1, confirmed: r.confirmed === 1, confirmedAt: r.confirmed_at, budgetBytes: r.budget_bytes, feedSeq: r.feed_seq, headSeq: r.head_seq,
      lastSyncedAt: r.last_synced_at, lastError: r.last_error, failureCount: r.failure_count, ownerKey: r.owner_key,
    };
  };

  return {
    state,
    structureEdits: createStructureEdits(ctx),
    structureReads: createStructureReads(ctx),
    inboxReads: createInboxReads(ctx),
    graphSource: () => readGraphSource(db),
    inboxTriage: createInboxTriage(ctx),
    async setOwnerKey(ownerKey) {
      if (ownerKey.length === 0 || ownerKey.length > 256) return;
      await db.run('UPDATE replica_state SET owner_key = ? WHERE id = 1', ownerKey);
      ctx.emit({ kind: 'state' });
    },
    async markEnabled() {
      await db.run('UPDATE replica_state SET enabled = 1 WHERE id = 1');
      ctx.emit({ kind: 'state' });
    },
    async markDisabled() {
      await db.run('UPDATE replica_state SET enabled = 0, confirmed = 0, confirmed_at = NULL WHERE id = 1');
      ctx.emit({ kind: 'state' });
    },
    async markConfirmed(budgetBytes) {
      if ((await stateRow()).enabled !== 1) throw new ReplicaError('not-enabled', 'Enable the replica before confirming it.');
      if (budgetBytes !== undefined) await blobs.setBudgetBytes(ctx, budgetBytes);
      await db.run('UPDATE replica_state SET confirmed = 1, confirmed_at = COALESCE(confirmed_at, ?) WHERE id = 1', isoNow(ctx));
      ctx.emit({ kind: 'state' });
    },
    setBudget: (bytes) => blobs.setBudgetBytes(ctx, bytes),
    async reset(resetOptions = {}) {
      if (await outbox.hasPendingChanges(db) && resetOptions.discardPending !== true) {
        throw new ReplicaError('pending-changes', 'Some local changes have not reached the Hub yet; sync first or discard them.');
      }
      const shas = (await db.all<{ sha256: string }>('SELECT sha256 FROM blobs')).map((r) => r.sha256);
      await inTransaction(ctx, async (tx) => {
        for (const table of TABLES_TO_CLEAR) await tx.exec(`DELETE FROM ${table}`);
        // The seeded built-in types come back exactly as migration 6 wrote them (an edited one returns with the feed rebase).
        for (const t of BUILTIN_ITEM_TYPES) {
          await tx.run(
            'INSERT INTO item_types(id, name, icon, base_kind, builtin, position, revision, created_at, updated_at) VALUES(?, ?, ?, ?, 1, ?, 1, ?, ?)',
            t.id, t.name, t.icon, t.baseKind, t.position, BUILTIN_ITEM_TYPE_SEEDED_AT, BUILTIN_ITEM_TYPE_SEEDED_AT,
          );
        }
        await tx.exec("INSERT INTO passages_fts(passages_fts) VALUES('rebuild')");
        await tx.exec("INSERT INTO items_fts(items_fts) VALUES('rebuild')");
        await tx.exec("INSERT INTO link_text_fts(link_text_fts) VALUES('rebuild')");
        await tx.exec('UPDATE replica_state SET enabled = 0, confirmed = 0, confirmed_at = NULL, feed_seq = 0, head_seq = 0, last_synced_at = NULL, last_error = NULL, failure_count = 0 WHERE id = 1');
      });
      for (const sha of shas) await ctx.files.delete(sha);
      ctx.emit({ kind: 'state' });
      ctx.emit({ kind: 'items', itemIds: [] });
    },
    async recordSyncResult(result) {
      if (result.ok) await db.run('UPDATE replica_state SET last_synced_at = ?, last_error = NULL, failure_count = 0 WHERE id = 1', isoNow(ctx));
      else await db.run('UPDATE replica_state SET last_error = ?, failure_count = failure_count + 1 WHERE id = 1', (result.error ?? 'failed').slice(0, 300));
      ctx.emit({ kind: 'state' });
    },
    feedCursor: async () => (await stateRow()).feed_seq,
    heldRefs: () => db.all<ReplicaEntityRef>(REPLICA_HELD_REFS_SQL),
    async resync(gone) {
      const cursor = (await stateRow()).feed_seq;
      // The cursor moves to 0 only after the removals: a crash between the two asks again.
      await feed.applyFeedPage(ctx, { entries: resyncDeletes(gone, cursor), nextSeq: cursor, headSeq: 0 }, {});
      await db.run('UPDATE replica_state SET feed_seq = 0 WHERE id = 1');
    },
    feedRefs: async (entries) => feed.feedRefs(entries, (await stateRow()).feed_seq),
    applyFeedPage: (page, entities) => feed.applyFeedPage(ctx, page, entities),
    createItem: (input) => outbox.createItem(ctx, input),
    editItem: (itemId, patch) => outbox.editItem(ctx, itemId, patch),
    trashItem: (itemId) => outbox.trashItem(ctx, itemId),
    restoreItem: (itemId) => outbox.restoreItem(ctx, itemId),
    queueOp: (op) => outbox.queueOp(ctx, op),
    listCommentThreads: (itemId) => comments.listCommentThreads(db, itemId),
    listMarks: (kind, ids) => comments.listMarks(db, kind, ids),
    ownerEdits: createOwnerEdits(ctx),
    hasHeldOps: () => outbox.hasHeldOps(db),
    itemsAwaitingCreate: () => outbox.itemsAwaitingCreate(db),
    recoverInflight: () => outbox.recoverInflight(ctx),
    claimOps: (maxOps) => outbox.claimOps(ctx, maxOps),
    releaseOps: (opIds) => outbox.releaseOps(ctx, opIds),
    applyOpResults: (results) => outbox.applyOpResults(ctx, results),
    listOps: (states) => outbox.listOps(ctx, states),
    dismissOp: (opId) => outbox.dismissOp(ctx, opId),
    outbox: () => outbox.outboxSummary(db),
    appendLocalUpdate: (doc, bytes, o) => docs.appendLocalUpdate(ctx, doc, bytes, o),
    replaceDerived: (itemId, derived) => docs.replaceDerived(ctx, itemId, derived),
    staleDerivedDocs: () => docs.staleDerivedDocs(db),
    materializeDoc: (doc) => docs.materializeDoc(ctx, doc),
    applyPulledUpdates: (doc, updates, hubLastSeq) => docs.applyPulledUpdates(ctx, doc, updates, hubLastSeq),
    applyDocSnapshot: (doc, bytes, seq) => docs.applyDocSnapshot(ctx, doc, bytes, seq),
    docsWithPendingUpdates: () => docs.docsWithPendingUpdates(db),
    claimDocUpdates: (doc, maxBytes) => docs.claimDocUpdates(ctx, doc, maxBytes),
    releaseDocUpdates: (opIds) => docs.releaseDocUpdates(ctx, opIds),
    ackDocUpdates: (doc, opIds, hubLastSeq) => docs.ackDocUpdates(ctx, doc, opIds, hubLastSeq),
    failDocUpdates: (doc, opIds, reason) => docs.failDocUpdates(ctx, doc, opIds, reason),
    setDocError: (doc, message) => docs.setDocError(db, doc, message),
    planDocPulls: (limit) => docs.planDocPulls(db, limit),
    getItem: (itemId) => readItem(db, itemId),
    getBookmark: (itemId) => query.getBookmark(db, itemId),
    // A smart collection has no `item_collections` rows: its list is its saved search (the other filters do not apply to it).
    async listItems(filter) {
      if (filter?.collectionId !== undefined && await views.smartSearchOf(filter.collectionId) !== null) {
        return (await views.smartCollectionItems(filter.collectionId, { limit: Math.min(filter.limit ?? query.LIST_DEFAULT_LIMIT, query.LIST_MAX_LIMIT), offset: filter.offset ?? 0 })).items;
      }
      return query.listItems(db, filter);
    },
    needsReview: (limit) => query.needsReview(db, limit),
    search: (q, o) => query.searchItems(db, q, o),
    backlinks: (itemId, o) => query.backlinks(db, itemId, o),
    listLinks: (itemId) => query.listLinks(db, itemId),
    listPassages: (itemId) => query.listPassages(db, itemId),
    listAttachments: (itemId) => query.listAttachments(db, itemId),
    getAttachment: (id) => query.getAttachment(db, id),
    itemSaveStates: (ids, limit) => saves.itemSaveStates(db, ids, limit),
    saveSummary: () => saves.saveSummary(db),
    hasPendingChanges: () => outbox.hasPendingChanges(db),
    listCollections: (o) => query.listCollections(db, o),
    evaluateQuery: views.evaluateQuery,
    evaluateView: views.evaluateView,
    evaluateSavedSearch: views.evaluateSavedSearch,
    collectionMembers: views.collectionMembers,
    collectionCounts: views.collectionCounts,
    smartSearchOf: views.smartSearchOf,
    listTags: () => query.listTags(db),
    listItemTypes: (o) => structure.listItemTypes(db, o),
    listPropertyDefs: (typeId, o) => structure.listPropertyDefs(db, typeId, o),
    listItemProperties: (itemIds) => structure.listItemProperties(db, itemIds),
    listViews: (o) => structure.listViews(db, o),
    listSavedSearches: (o) => structure.listSavedSearches(db, o),
    counts: () => query.countItems(db),
    usage: async () => blobs.usage(db, await budget()),
    planBlobFetches: async () => blobs.planBlobFetches(ctx, await budget()),
    markBlobPresent: (sha256) => blobs.markBlobPresent(ctx, sha256),
    markBlobFailed: (sha256, message) => blobs.markBlobFailed(ctx, sha256, message),
    touchBlob: (sha256) => blobs.touchBlob(ctx, sha256),
    enforceBudget: async () => blobs.enforceBudget(ctx, await budget()),
    onChange(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
