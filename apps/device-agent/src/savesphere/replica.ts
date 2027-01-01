import { randomUUID } from 'node:crypto';
import type {
  SaveSphereBookmark, SaveSphereItemPatch, SaveSphereItemProperty, SaveSphereItemTypeDef, SaveSphereMetadataOp, SaveSpherePropertyDef, SaveSphereReplicaMark, SaveSphereReplicaMarkKind, SaveSphereSavedSearch, SaveSphereView,
} from '@dude-devtools/contracts/hub';
import type { EvictionPlan, ReminderSettings } from '@dude-devtools/savesphere';
import { REPLICA_HELD_REFS_SQL, resyncDeletes } from '@dude-devtools/savesphere';
import { getRow, transaction } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import type { ReplicaBlobStore } from './blob-store.js';
import * as blobs from './replica-blobs.js';
import * as comments from './replica-comments.js';
import * as owner from './replica-owner-ops.js';
import type { ReplicaContext } from './replica-context.js';
import { isoNow, readItem } from './replica-context.js';
import * as docs from './replica-docs.js';
import * as feed from './replica-feed.js';
import * as graph from './replica-graph.js';
import * as outbox from './replica-outbox.js';
import * as query from './replica-query.js';
import * as saves from './replica-save-state.js';
import * as structure from './replica-structure.js';
import { createStructureEdits } from './replica-structure-edits.js';
import type { StructureEdits } from './replica-structure-edits.js';
import { createStructureReads } from './replica-structure-reads.js';
import { rememberedReminderSettings } from './replica-study-settings.js';
import type { StructureReads } from './replica-structure-reads.js';
import { createInboxReads } from './replica-inbox-reads.js';
import type { InboxReads } from './replica-inbox-reads.js';
import { createInboxTriage } from './replica-inbox-triage.js';
import type { InboxTriage } from './replica-inbox-triage.js';
import { createReplicaViews } from './replica-views.js';
import type { ReplicaViews } from './replica-views.js';
import { ReplicaError } from './replica-types.js';
import type {
  ApplyFeedResult, DerivedData, ItemFilter, MaterializedDoc, OpResultInput, OpState, OutboxSummary, ReplicaChange, ReplicaCommentThread, ReplicaEntities, ReplicaEntityRef,
  ReplicaFeedEntry, ReplicaItem, ReplicaOp, ReplicaStateView, ReplicaUsage, SearchOptions, SearchPage,
} from './replica-types.js';

export interface SaveSphereReplicaOptions {
  db: Db;
  blobs: ReplicaBlobStore;
  now?: () => Date;
  /** Mints operation and item ids (a UUID by default; the app passes its UUIDv7 generator). */
  newId?: () => string;
  /** The owner's reminder settings as this device knows them (32-SS5, Milestone 1021). The Hub does not sync them: absent, one `due` reminder in UTC with no quiet hours. */
  reminderSettings?: () => ReminderSettings;
}

/** What a replica assumes of the owner's reminder settings until the host says otherwise (the Hub's own defaults). */
export const DEFAULT_REMINDER_SETTINGS: ReminderSettings = { defaultOffsetsMinutes: [0], ownerTz: 'UTC' };

/**
 * The desktop SaveSphere replica service (32-SS2, Milestone 877, PD-169): everything Milestone 878's IPC calls, over one `savesphere-replica.db`.
 * The Agent stores update bytes and never decodes them; derived data comes from the writer. Every method is synchronous (`node:sqlite`); the
 * network side is `createReplicaSyncDriver` in `replica-sync.ts`, which only calls this service.
 */
export interface SaveSphereReplica {
  readonly db: Db;
  // -- state and budget
  state(): ReplicaStateView;
  /** The owner said yes on this device (the Hub-side `enable` happens in the driver). */
  markEnabled(): void;
  /** The owner turned replication off but keeps the local copy: clears `enabled` and `confirmed` (cursor, rows, blobs and unsent edits stay), so the next enable needs a fresh preview and confirmation. */
  markDisabled(): void;
  /** The first-sync preview and budget prompt were confirmed. */
  markConfirmed(budgetBytes?: number): void;
  setBudget(bytes: number): void;
  /** Wipes every row, document and blob and resets the cursor so the next enable is a full rebase. Refuses while local changes are unsynced unless `discardPending`. */
  reset(options?: { discardPending?: boolean }): void;
  recordSyncResult(result: { ok: boolean; error?: string }): void;
  /** The owner key the Hub derives journal entry ids from (Milestone 1021); stored when the Hub says it, so a journal entry can be opened offline. */
  setOwnerKey(ownerKey: string): void;
  // -- feed
  feedCursor(): number;
  /** Everything held that the Hub should know, to ask it about after an expired cursor (Milestone 1089). */
  heldRefs(): ReplicaEntityRef[];
  /** Removes what the Hub no longer has (`gone`) as its delete rows would, then reads the feed from 0 again. Unsent changes stay. */
  resync(gone: readonly ReplicaEntityRef[]): void;
  feedRefs(entries: readonly ReplicaFeedEntry[]): ReplicaEntityRef[];
  applyFeedPage(page: { entries: readonly ReplicaFeedEntry[]; nextSeq: number; headSeq: number }, entities: ReplicaEntities): ApplyFeedResult;
  // -- metadata edits and the outbox
  createItem(input: outbox.CreateItemInput): ReplicaItem;
  editItem(itemId: string, patch: SaveSphereItemPatch): ReplicaItem;
  trashItem(itemId: string): ReplicaItem;
  restoreItem(itemId: string): ReplicaItem;
  queueOp(op: SaveSphereMetadataOp): string;
  // -- comments, marks, resurfacing, pins, review, manual links and notebooks (32-SS6, Milestone 1080): optimistic local writes with one outbox operation each (`replica-owner-ops.ts`)
  listCommentThreads(itemId: string): ReplicaCommentThread[];
  /** The marks of one kind: of the given ids, or every one. */
  listMarks(kind: SaveSphereReplicaMarkKind, ids?: readonly string[]): SaveSphereReplicaMark[];
  readonly ownerEdits: OwnerEdits;
  /** True when the oldest unsent operation waits for document updates. */
  hasHeldOps(): boolean;
  /** Items whose create the Hub has not seen: their documents cannot be pushed yet. */
  itemsAwaitingCreate(): string[];
  recoverInflight(): number;
  claimOps(maxOps?: number): ReturnType<typeof outbox.claimOps>;
  releaseOps(opIds: readonly string[]): void;
  applyOpResults(results: readonly OpResultInput[]): outbox.ApplyOpResultsSummary;
  listOps(states?: readonly OpState[]): ReplicaOp[];
  dismissOp(opId: string): boolean;
  outbox(): OutboxSummary;
  // -- documents
  /** The document calls take a document REFERENCE: an item id is that item's `note-body` (the stable alias), a `doc_id` addresses any kind (PD-218). */
  appendLocalUpdate(ref: string, bytes: Uint8Array, options?: { opId?: string; derived?: DerivedData }): docs.LocalUpdateResult;
  replaceDerived(itemId: string, derived: DerivedData): void;
  staleDerivedDocs(): string[];
  materializeDoc(ref: string): MaterializedDoc | null;
  applyPulledUpdates(ref: string, updates: readonly docs.PulledUpdate[], hubLastSeq?: number): docs.PullApplyResult;
  applyDocSnapshot(ref: string, bytes: Uint8Array, seq: number): void;
  itemsWithPendingDocs(): string[];
  /** Documents of every kind with updates waiting for a push, as the driver addresses them on the Hub. */
  docsWithPending(): docs.DocPointer[];
  claimDocUpdates(ref: string, maxBytes?: number): ReturnType<typeof docs.claimDocUpdates>;
  releaseDocUpdates(opIds: readonly string[]): void;
  ackDocUpdates(ref: string, opIds: readonly string[], hubLastSeq: number): void;
  failDocUpdates(ref: string, opIds: readonly string[], reason: string): void;
  setDocError(ref: string, message: string | null): void;
  planDocPulls(limit?: number): docs.DocPullPlan;
  // -- reads
  getItem(itemId: string): ReplicaItem | null;
  /** The URL fields of a bookmark item (Milestone 898); null for any other item. */
  getBookmark(itemId: string): SaveSphereBookmark | null;
  listItems(filter?: ItemFilter): ReplicaItem[];
  needsReview(limit?: number): ReplicaItem[];
  search(q: string, options?: SearchOptions): SearchPage;
  backlinks(itemId: string, options?: { includeTrashed?: boolean }): query.BacklinkRow[];
  listLinks(itemId: string): query.LinkRow[];
  /** The graph over this device's rows (32-SS6, Milestone 1103). */
  localGraph(itemId: string, depth?: number): ReturnType<typeof graph.localGraph>;
  globalGraph(q: Parameters<typeof graph.globalGraph>[1]): ReturnType<typeof graph.globalGraph>;
  listAttachments(itemId: string): query.AttachmentRow[];
  getAttachment(attachmentId: string): query.AttachmentRow | null;
  /** PD-164 save state per item (see `replica-save-state.ts`); without ids, every item that is not settled. */
  itemSaveStates(itemIds?: readonly string[], limit?: number): saves.ItemSaveRow[];
  saveSummary(): saves.SaveSummary;
  /** True while operations or document updates have not reached the Hub. */
  hasPendingChanges(): boolean;
  listCollections(options?: { includeTrashed?: boolean }): query.CollectionRow[];
  // -- views, saved searches and smart collections (32-SS5, Milestone 1013): evaluated on this device (`replica-views.ts`)
  /** The same query model, compiler and formula engine as the Hub; computed values at read time; `hub-only` for hybrid or semantic search. */
  evaluateQuery: ReplicaViews['evaluateQuery'];
  evaluateView: ReplicaViews['evaluateView'];
  evaluateSavedSearch: ReplicaViews['evaluateSavedSearch'];
  /** The members of a collection; a smart collection lists its saved search (read-only, at most 5,000, `truncated`). */
  collectionMembers: ReplicaViews['collectionMembers'];
  collectionCounts: ReplicaViews['collectionCounts'];
  smartSearchOf: ReplicaViews['smartSearchOf'];
  // -- structure edits and reads (32-SS5, Milestone 1021): optimistic local writes that queue outbox operations, and local reads that mirror the Hub routes
  readonly structureEdits: StructureEdits;
  readonly structureReads: StructureReads;
  // -- the inbox (32-SS5, Milestone 1022): the list and counts over the replica rows and per-item triage through the existing outbox operations
  readonly inboxReads: InboxReads;
  readonly inboxTriage: InboxTriage;
  // -- structure (32-SS5, Milestone 1006): read-only; the replica holds what the Hub feeds, the nine `builtin:*` types included
  /** The item types in display order (the built-ins first); soft-deleted ones only with `includeDeleted`. */
  listItemTypes(options?: structure.StructureListOptions): SaveSphereItemTypeDef[];
  /** The property definitions of one type row (`builtin:<kind>` or an owner type id), in display order. */
  listPropertyDefs(typeId: string, options?: structure.StructureListOptions): SaveSpherePropertyDef[];
  /** The stored values of the given items (a cleared or computed value has none). */
  itemProperties(itemIds: readonly string[], referrersOf?: { itemId: string; propertyId: string }): SaveSphereItemProperty[];
  listViews(options?: structure.StructureListOptions): SaveSphereView[];
  listSavedSearches(options?: structure.StructureListOptions): SaveSphereSavedSearch[];
  listTags(): ReturnType<typeof query.listTags>;
  counts(): ReturnType<typeof query.countItems>;
  // -- blobs and the budget
  usage(): ReplicaUsage;
  planBlobFetches(): blobs.BlobFetchPlan;
  blobStore(): ReplicaBlobStore;
  markBlobPresent(sha256: string): void;
  markBlobFailed(sha256: string, message: string): void;
  readBlob(sha256: string, start?: number, end?: number): Uint8Array | null;
  /** Evicts unpinned attachment blobs, least recently used first, until usage fits the budget. */
  enforceBudget(): EvictionPlan;
  onChange(listener: (change: ReplicaChange) => void): () => void;
  close(): void;
}

/** The owner operations of `replica-owner-ops.ts`, bound to this replica. */
function createOwnerEdits(ctx: ReplicaContext) {
  return {
    createCommentThread: (input: Parameters<typeof owner.createCommentThread>[1]) => owner.createCommentThread(ctx, input),
    replyToThread: (input: Parameters<typeof owner.replyToThread>[1]) => owner.replyToThread(ctx, input),
    editComment: (input: Parameters<typeof owner.editComment>[1]) => owner.editComment(ctx, input),
    deleteComment: (input: Parameters<typeof owner.deleteComment>[1]) => owner.deleteComment(ctx, input),
    setThreadResolved: (input: Parameters<typeof owner.setThreadResolved>[1]) => owner.setThreadResolved(ctx, input),
    setResurface: (itemId: string, action: Parameters<typeof owner.setResurface>[2], until?: string) => owner.setResurface(ctx, itemId, action, until),
    unsetPins: (itemId: string, fields: Parameters<typeof owner.unsetPins>[2]) => owner.unsetPins(ctx, itemId, fields),
    resolveReview: (itemId: string) => owner.resolveReview(ctx, itemId),
    createLink: (input: Parameters<typeof owner.createLink>[1]) => owner.createLink(ctx, input),
    updateLink: (linkId: string, label: string | null) => owner.updateLink(ctx, linkId, label),
    removeLink: (linkId: string) => owner.removeLink(ctx, linkId),
    createCollection: (input: Parameters<typeof owner.createCollection>[1]) => owner.createCollection(ctx, input),
    renameCollection: (id: string, name: string) => owner.renameCollection(ctx, id, name),
    moveCollection: (id: string, parentId: string | null) => owner.moveCollection(ctx, id, parentId),
    trashCollection: (id: string) => owner.setCollectionTrashed(ctx, id, true),
    restoreCollection: (id: string) => owner.setCollectionTrashed(ctx, id, false),
  };
}
export type OwnerEdits = ReturnType<typeof createOwnerEdits>;

interface StateRow {
  enabled: number; confirmed: number; confirmed_at: string | null; budget_bytes: number; feed_seq: number; head_seq: number;
  last_synced_at: string | null; last_error: string | null; failure_count: number; owner_key: string | null;
}

export function createSaveSphereReplica(options: SaveSphereReplicaOptions): SaveSphereReplica {
  const listeners = new Set<(change: ReplicaChange) => void>();
  const ctx: ReplicaContext = {
    db: options.db,
    now: options.now ?? (() => new Date()),
    newId: options.newId ?? randomUUID,
    blobs: options.blobs,
    reminderSettings: options.reminderSettings ?? (() => rememberedReminderSettings(db) ?? DEFAULT_REMINDER_SETTINGS),
    emit(change) {
      for (const listener of listeners) {
        try { listener(change); } catch { /* a listener must never break a write */ }
      }
    },
  };
  const { db } = ctx;
  const views = createReplicaViews({ db, now: ctx.now });
  const stateRow = (): StateRow => getRow<StateRow>(db.prepare('SELECT * FROM replica_state WHERE id = 1')) as StateRow;
  const budget = (): number => stateRow().budget_bytes;

  const state = (): ReplicaStateView => {
    const r = stateRow();
    return {
      enabled: r.enabled === 1, confirmed: r.confirmed === 1, confirmedAt: r.confirmed_at, budgetBytes: r.budget_bytes, feedSeq: r.feed_seq, headSeq: r.head_seq,
      lastSyncedAt: r.last_synced_at, lastError: r.last_error, failureCount: r.failure_count, ownerKey: r.owner_key,
    };
  };

  return {
    db,
    state,
    structureEdits: createStructureEdits(ctx),
    structureReads: createStructureReads(ctx),
    inboxReads: createInboxReads(ctx),
    inboxTriage: createInboxTriage(ctx),
    markEnabled() {
      db.prepare('UPDATE replica_state SET enabled = 1 WHERE id = 1').run();
      ctx.emit({ kind: 'state' });
    },
    markDisabled() {
      db.prepare('UPDATE replica_state SET enabled = 0, confirmed = 0, confirmed_at = NULL WHERE id = 1').run();
      ctx.emit({ kind: 'state' });
    },
    markConfirmed(budgetBytes) {
      if (stateRow().enabled !== 1) throw new ReplicaError('not-enabled', 'Enable the replica before confirming it.');
      if (budgetBytes !== undefined) blobs.setBudgetBytes(ctx, budgetBytes);
      db.prepare('UPDATE replica_state SET confirmed = 1, confirmed_at = COALESCE(confirmed_at, ?) WHERE id = 1').run(isoNow(ctx));
      ctx.emit({ kind: 'state' });
    },
    setBudget: (bytes) => blobs.setBudgetBytes(ctx, bytes),
    reset(resetOptions = {}) {
      if (outbox.hasPendingChanges(ctx) && resetOptions.discardPending !== true) {
        throw new ReplicaError('pending-changes', 'Some local changes have not reached the Hub yet; sync first or discard them.');
      }
      const shas = db.prepare('SELECT sha256 FROM blobs').all() as Array<{ sha256: string }>;
      transaction(db, () => {
        for (const table of ['passages', 'items', 'collections', 'item_collections', 'tags', 'item_tags', 'links', 'attachments', 'blobs', 'docs', 'doc_updates', 'doc_pending', 'outbox_ops', 'bookmarks', 'item_properties', 'property_defs', 'views', 'saved_searches', 'item_types', 'task_completions', 'reminders', 'card_state', 'card_reviews', 'property_pending', 'comment_threads', 'comments', 'marks', 'removed_links', 'link_text']) {
          db.exec(`DELETE FROM ${table}`);
        }
        structure.seedBuiltinItemTypes(db);
        db.exec("INSERT INTO passages_fts(passages_fts) VALUES('rebuild')");
        db.exec("INSERT INTO items_fts(items_fts) VALUES('rebuild')");
        db.exec("INSERT INTO link_text_fts(link_text_fts) VALUES('rebuild')");
        db.exec('UPDATE replica_state SET enabled = 0, confirmed = 0, confirmed_at = NULL, feed_seq = 0, head_seq = 0, last_synced_at = NULL, last_error = NULL, failure_count = 0 WHERE id = 1');
      });
      for (const { sha256 } of shas) ctx.blobs.delete(sha256);
      ctx.emit({ kind: 'state' });
      ctx.emit({ kind: 'items', itemIds: [] });
    },
    setOwnerKey(ownerKey) {
      if (ownerKey.length === 0 || ownerKey.length > 256) return;
      db.prepare('UPDATE replica_state SET owner_key = ? WHERE id = 1').run(ownerKey);
      ctx.emit({ kind: 'state' });
    },
    recordSyncResult(result) {
      if (result.ok) db.prepare('UPDATE replica_state SET last_synced_at = ?, last_error = NULL, failure_count = 0 WHERE id = 1').run(isoNow(ctx));
      else db.prepare('UPDATE replica_state SET last_error = ?, failure_count = failure_count + 1 WHERE id = 1').run((result.error ?? 'failed').slice(0, 300));
      ctx.emit({ kind: 'state' });
    },
    feedCursor: () => stateRow().feed_seq,
    heldRefs: () => db.prepare(REPLICA_HELD_REFS_SQL).all() as unknown as ReplicaEntityRef[],
    resync(gone) {
      const cursor = stateRow().feed_seq;
      // The cursor moves to 0 only after the removals: a crash between the two asks again.
      feed.applyFeedPage(ctx, { entries: resyncDeletes(gone, cursor), nextSeq: cursor, headSeq: 0 }, {}, { fromHubFeed: false });
      db.prepare('UPDATE replica_state SET feed_seq = 0 WHERE id = 1').run();
    },
    feedRefs: (entries) => feed.feedRefs(entries, stateRow().feed_seq),
    applyFeedPage: (page, entities) => feed.applyFeedPage(ctx, page, entities),
    createItem: (input) => outbox.createItem(ctx, input),
    editItem: (itemId, patch) => outbox.editItem(ctx, itemId, patch),
    trashItem: (itemId) => outbox.trashItem(ctx, itemId),
    restoreItem: (itemId) => outbox.restoreItem(ctx, itemId),
    queueOp: (op) => outbox.queueOp(ctx, op),
    listCommentThreads: (itemId) => comments.listCommentThreads(db, itemId),
    listMarks: (kind, ids) => comments.listMarks(db, kind, ids),
    ownerEdits: createOwnerEdits(ctx),
    hasHeldOps: () => outbox.hasHeldOps(ctx),
    itemsAwaitingCreate: () => outbox.itemsAwaitingCreate(ctx),
    recoverInflight: () => outbox.recoverInflight(ctx),
    claimOps: (maxOps) => outbox.claimOps(ctx, maxOps),
    releaseOps: (opIds) => outbox.releaseOps(ctx, opIds),
    applyOpResults: (results) => outbox.applyOpResults(ctx, results),
    listOps: (states) => outbox.listOps(ctx, states),
    dismissOp: (opId) => outbox.dismissOp(ctx, opId),
    outbox: () => outbox.outboxSummary(ctx),
    appendLocalUpdate: (itemId, bytes, o) => docs.appendLocalUpdate(ctx, itemId, bytes, o),
    replaceDerived: (itemId, derived) => docs.replaceDerived(ctx, itemId, derived),
    staleDerivedDocs: () => docs.staleDerivedDocs(ctx),
    materializeDoc: (itemId) => docs.materializeDoc(ctx, itemId),
    applyPulledUpdates: (itemId, updates, hubLastSeq) => docs.applyPulledUpdates(ctx, itemId, updates, hubLastSeq),
    applyDocSnapshot: (itemId, bytes, seq) => docs.applyDocSnapshot(ctx, itemId, bytes, seq),
    itemsWithPendingDocs: () => docs.itemsWithPendingDocs(ctx),
    docsWithPending: () => docs.docsWithPending(ctx),
    claimDocUpdates: (itemId, maxBytes) => docs.claimDocUpdates(ctx, itemId, maxBytes),
    releaseDocUpdates: (opIds) => docs.releaseDocUpdates(ctx, opIds),
    ackDocUpdates: (itemId, opIds, hubLastSeq) => docs.ackDocUpdates(ctx, itemId, opIds, hubLastSeq),
    failDocUpdates: (itemId, opIds, reason) => docs.failDocUpdates(ctx, itemId, opIds, reason),
    setDocError: (itemId, message) => docs.setDocError(ctx, itemId, message),
    planDocPulls: (limit) => docs.planDocPulls(ctx, limit),
    getItem: (itemId) => readItem(db, itemId),
    getBookmark: (itemId) => query.readBookmark(db, itemId),
    // A smart collection has no `item_collections` rows: its list is its saved search (the other filters do not apply to it).
    listItems(filter) {
      if (filter?.collectionId !== undefined && views.smartSearchOf(filter.collectionId) !== null) {
        return views.smartCollectionItems(filter.collectionId, { limit: Math.min(filter.limit ?? query.LIST_DEFAULT_LIMIT, query.LIST_MAX_LIMIT), offset: filter.offset ?? 0 }).items;
      }
      return query.listItems(db, filter);
    },
    needsReview: (limit) => query.needsReview(db, limit),
    search: (q, o) => query.searchItems(db, q, o),
    backlinks: (itemId, o) => query.backlinks(db, itemId, o),
    listLinks: (itemId) => query.listLinks(db, itemId),
    localGraph: (itemId, depth) => graph.localGraph(db, itemId, depth),
    globalGraph: (q) => graph.globalGraph(db, q),
    listAttachments: (itemId) => query.listAttachments(db, itemId),
    getAttachment: (id) => query.getAttachment(db, id),
    itemSaveStates: (ids, limit) => saves.itemSaveStates(db, ids, limit),
    saveSummary: () => saves.saveSummary(db),
    hasPendingChanges: () => outbox.hasPendingChanges(ctx),
    listCollections: (o) => query.listCollections(db, o),
    evaluateQuery: views.evaluateQuery,
    evaluateView: views.evaluateView,
    evaluateSavedSearch: views.evaluateSavedSearch,
    collectionMembers: views.collectionMembers,
    collectionCounts: views.collectionCounts,
    smartSearchOf: views.smartSearchOf,
    listItemTypes: (o) => structure.listItemTypes(db, o),
    listPropertyDefs: (typeId, o) => structure.listPropertyDefs(db, typeId, o),
    itemProperties: (itemIds, referrersOf) => (referrersOf === undefined ? structure.itemProperties(db, itemIds) : structure.referrerProperties(db, referrersOf)),
    listViews: (o) => structure.listViews(db, o),
    listSavedSearches: (o) => structure.listSavedSearches(db, o),
    listTags: () => query.listTags(db),
    counts: () => query.countItems(db),
    usage: () => blobs.usage(ctx, budget()),
    planBlobFetches: () => blobs.planBlobFetches(ctx, budget()),
    blobStore: () => ctx.blobs,
    markBlobPresent: (sha256) => blobs.markBlobPresent(ctx, sha256),
    markBlobFailed: (sha256, message) => blobs.markBlobFailed(ctx, sha256, message),
    readBlob: (sha256, start, end) => blobs.readBlob(ctx, sha256, start, end),
    enforceBudget: () => blobs.enforceBudget(ctx, budget()),
    onChange(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    close() {
      try { db.close(); } catch { /* already closed */ }
    },
  };
}
