import { createHash } from 'node:crypto';
import { HubApiError } from '@dude-devtools/api-client';
import type {
  SaveSphereAttachment, SaveSphereBookmark, SaveSphereCollection, SaveSphereItem, SaveSphereLink, SaveSphereReplicaOpEnvelope, SaveSphereReplicaItemPassages, SaveSphereReplicaOpResult,
  SaveSphereReplicaComment, SaveSphereReplicaCommentThread, SaveSphereReplicaMark, SaveSphereReplicaPassage,
} from '@dude-devtools/contracts/hub';
import { createMemoryBlobStore } from './blob-store.js';
import { openReplicaDatabase } from './replica-db.js';
import { createSaveSphereReplica } from './replica.js';
import type { SaveSphereReplica } from './replica.js';
import type { SaveSphereHubPort } from './replica-sync.js';
import type { ReplicaEntities, ReplicaEntityRef, ReplicaFeedEntry } from './replica-types.js';

/** Test fixtures for the replica specs (also used by `tests/savesphere-agent-log.spec.ts`). Nothing here is shipped: only specs import it. */

export const T0 = '2026-12-06T10:00:00.000Z';

export function makeReplica(options: { now?: () => Date; idPrefix?: string; ownerKey?: string | null } = {}): { replica: SaveSphereReplica; blobs: ReturnType<typeof createMemoryBlobStore>; close(): void } {
  const opened = openReplicaDatabase(':memory:', { now: () => new Date(T0) });
  if (opened.status !== 'ready') throw new Error(opened.message);
  let n = 0;
  const blobs = createMemoryBlobStore();
  const replica = createSaveSphereReplica({ db: opened.db, blobs, now: options.now ?? (() => new Date(T0)), newId: () => `${options.idPrefix ?? 'id'}-${String(++n).padStart(4, '0')}` });
  // The owner key the Hub told this device (Milestone 1021); `null` is a replica that has not heard it yet.
  if (options.ownerKey !== null) replica.setOwnerKey(options.ownerKey ?? OWNER_KEY);
  return { replica, blobs, close: () => replica.close() };
}

export const OWNER_KEY = 'owner-test-1';

export const sha256Of = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

export function hubItem(id: string, overrides: Partial<SaveSphereItem> = {}): SaveSphereItem {
  return {
    id, type: 'note', title: `Item ${id}`, pinned: false, archived: false, needsReview: false, trashedAt: null, purgeEligible: false, revision: 1,
    createdAt: T0, updatedAt: T0, collectionIds: [], tags: [], deletedEdit: false, conflictOf: null, createdByDevice: null, ...overrides,
  };
}

export function hubBookmark(itemId: string, overrides: Partial<SaveSphereBookmark> = {}): SaveSphereBookmark {
  return {
    itemId, url: `https://example.com/${itemId}`, normalizedUrl: `https://example.com/${itemId}`, finalUrl: null, siteName: null, description: null, iconSha256: null, imageSha256: null,
    fetchState: 'pending', fetchError: null, fetchedAt: null, archiveState: 'none', archiveError: null, ...overrides,
  };
}

export function hubAttachment(id: string, itemId: string, bytes: Uint8Array, overrides: Partial<SaveSphereAttachment> = {}): SaveSphereAttachment {
  return { id, itemId, sha256: sha256Of(bytes), name: `${id}.bin`, mediaType: 'application/octet-stream', size: bytes.byteLength, role: 'attachment', trashedAt: null, revision: 1, createdAt: T0, ...overrides };
}

export function feedEntry(seq: number, entityKind: ReplicaFeedEntry['entityKind'], entityId: string, op: 'upsert' | 'delete' = 'upsert', revision = 1): ReplicaFeedEntry {
  return { seq, entityKind, entityId, op, revision };
}

export const bytesOf = (...values: number[]): Uint8Array => Uint8Array.from(values);

/**
 * An in-memory Hub speaking the replica port: numbers the feed, serves entities, applies metadata operations once per `opId`, numbers document updates
 * per item, serves snapshots and blob ranges. Failures are injected with `failNext`. Document bytes are opaque here; `snapshotOf` lets a Yjs-driven spec
 * supply a real merged state.
 */
export class FakeHub implements SaveSphereHubPort {
  items = new Map<string, SaveSphereItem>();
  collections = new Map<string, SaveSphereCollection>();
  links = new Map<string, SaveSphereLink>();
  attachments = new Map<string, SaveSphereAttachment>();
  /** Bookmark rows by item id (Milestone 898). */
  bookmarks = new Map<string, SaveSphereBookmark>();
  /** The derived passages by item id (Milestone 988): what `passages` references are answered with; a missing or empty entry is `missing`. */
  passages = new Map<string, SaveSphereReplicaPassage[]>();
  blobBytes = new Map<string, Uint8Array>();
  /** Comment threads, comments and marks (Milestone 1080; marks by `<kind>:<id>`). */
  commentThreads = new Map<string, SaveSphereReplicaCommentThread>();
  comments = new Map<string, SaveSphereReplicaComment>();
  marks = new Map<string, SaveSphereReplicaMark>();
  feed: Array<ReplicaFeedEntry & { at: string; deviceId: null }> = [];
  docs = new Map<string, { baseSeq: number; entries: Array<{ seq: number; bytes: Uint8Array }>; lastSeq: number }>();
  seenOps = new Map<string, number | null>();
  calls: string[] = [];
  /** Forced results by opId (e.g. a `conflict-copied` outcome); anything else is applied. */
  forced = new Map<string, SaveSphereReplicaOpResult>();
  pushedDocBatches: number[] = [];
  readonly failures: Array<{ method: string; error: unknown }> = [];
  entitiesEnabled = true;
  /** The size of every `readEntities` call, in order. */
  readEntitiesSizes: number[] = [];
  snapshotOf: (itemId: string, doc: { entries: Array<{ seq: number; bytes: Uint8Array }>; lastSeq: number }) => Uint8Array = (_id, doc) => Buffer.concat(doc.entries.map((e) => e.bytes));
  budgetReports: number[] = [];
  private seq = 0;
  /** The compaction floor, and the one the last served page was read under (the Hub's rule, Milestone 1089). */
  private floor = 0;
  private floorSeen = 0;

  /** Removes every delete row, as the Hub's compaction does, and raises the floor. */
  compactFeed(): void {
    for (let i = this.feed.length - 1; i >= 0; i--) if (this.feed[i]!.op === 'delete') { this.floor = Math.max(this.floor, this.feed[i]!.seq); this.feed.splice(i, 1); }
  }

  failNext(method: string, error: unknown): void { this.failures.push({ method, error }); }

  private enter(method: string): void {
    this.calls.push(method);
    const at = this.failures.findIndex((f) => f.method === method);
    if (at >= 0) throw this.failures.splice(at, 1)[0].error;
  }

  addItem(item: SaveSphereItem): SaveSphereItem {
    this.items.set(item.id, item);
    this.push('item', item.id, 'upsert', item.revision);
    return item;
  }

  updateItem(id: string, change: Partial<SaveSphereItem>): SaveSphereItem {
    const next = { ...(this.items.get(id) as SaveSphereItem), ...change };
    next.revision += 1;
    this.items.set(id, next);
    this.push('item', id, 'upsert', next.revision);
    return next;
  }

  /** Adds a bookmark item and its URL row (the Hub writes an `item` feed row, then a `bookmark` one). */
  addBookmark(item: SaveSphereItem, overrides: Partial<SaveSphereBookmark> = {}): SaveSphereBookmark {
    this.addItem({ ...item, type: 'bookmark' });
    const row = hubBookmark(item.id, overrides);
    this.bookmarks.set(item.id, row);
    this.push('bookmark', item.id, 'upsert', this.items.get(item.id)!.revision);
    return row;
  }

  /** A fetch or archive state change: the bookmark row moves and the item's revision does not (PD-182). */
  updateBookmark(itemId: string, change: Partial<SaveSphereBookmark>): SaveSphereBookmark {
    const next = { ...(this.bookmarks.get(itemId) as SaveSphereBookmark), ...change };
    this.bookmarks.set(itemId, next);
    this.push('bookmark', itemId, 'upsert', this.items.get(itemId)?.revision ?? 0);
    return next;
  }

  purgeItem(id: string): void {
    this.bookmarks.delete(id);
    this.items.delete(id);
    this.docs.delete(id);
    for (const [aid, a] of this.attachments) if (a.itemId === id) this.attachments.delete(aid);
    this.push('item', id, 'delete', 0);
  }

  /** The Hub's derived passages of an item changed: stores them and writes the `passages` feed row (an empty list is the delete row). */
  setPassages(itemId: string, passages: SaveSphereReplicaPassage[]): void {
    if (passages.length === 0) this.passages.delete(itemId); else this.passages.set(itemId, passages);
    this.push('passages', itemId, passages.length === 0 ? 'delete' : 'upsert', this.feed.filter((e) => e.entityKind === 'passages' && e.entityId === itemId).length + 1);
  }

  addAttachment(attachment: SaveSphereAttachment, bytes: Uint8Array): void {
    this.attachments.set(attachment.id, attachment);
    this.blobBytes.set(attachment.sha256, bytes);
    this.push('attachment', attachment.id, 'upsert', attachment.revision);
  }

  /** The Hub numbers updates the way `savesphere/doc-store` does: per item, in arrival order; a doc feed row says the body moved. */
  acceptDocUpdates(itemId: string, updates: readonly Uint8Array[], docId?: string): number {
    const key = this.docKey(itemId, docId);
    const doc = this.docs.get(key) ?? this.docs.set(key, { baseSeq: 0, entries: [], lastSeq: 0 }).get(key)!;
    for (const bytes of updates) doc.entries.push({ seq: ++doc.lastSeq, bytes });
    // A note body's feed row names the item (the alias); every other kind names its doc_id (PD-218).
    this.push('doc', key, 'upsert', doc.lastSeq);
    return doc.lastSeq;
  }

  /** The key a document is stored under: the item id for a note body (with or without its `docId`), the `doc_id` for any other kind. */
  private docKey(itemId: string, docId?: string): string {
    return docId === undefined || docId === `note-body:${itemId}` ? itemId : docId;
  }

  compactDoc(itemId: string): void {
    const doc = this.docs.get(itemId);
    if (doc === undefined) return;
    doc.baseSeq = doc.lastSeq;
    doc.entries = [];
  }

  addThread(thread: SaveSphereReplicaCommentThread, comments: readonly SaveSphereReplicaComment[] = []): void {
    this.commentThreads.set(thread.id, thread);
    this.push('comment-thread', thread.id, 'upsert', thread.revision);
    for (const c of comments) this.addComment(c);
  }

  addComment(comment: SaveSphereReplicaComment): void {
    this.comments.set(comment.id, comment);
    this.push('comment', comment.id, 'upsert', comment.revision);
  }

  /** `null` is the delete row. */
  setMark(ref: string, mark: SaveSphereReplicaMark | null): void {
    if (mark === null) this.marks.delete(ref); else this.marks.set(ref, mark);
    this.push('mark', ref, mark === null ? 'delete' : 'upsert', 1);
  }

  addCollection(collection: SaveSphereCollection): void {
    this.collections.set(collection.id, collection);
    this.push('collection', collection.id, 'upsert', collection.revision);
  }

  addLink(link: SaveSphereLink): void {
    this.links.set(link.id, link);
    this.push('link', link.id, 'upsert', 1);
  }

  private push(kind: ReplicaFeedEntry['entityKind'], id: string, op: 'upsert' | 'delete', revision: number): void {
    this.feed.push({ seq: ++this.seq, entityKind: kind, entityId: id, op, revision, at: T0, deviceId: null });
  }

  headSeq(): number { return this.seq; }

  // ---- the port ------------------------------------------------------------------------------------------------------------------------------

  async readFeed(query: { afterSeq: number; limit: number }): Promise<{ entries: Array<ReplicaFeedEntry & { at: string; deviceId: null }>; nextSeq: number; hasMore: boolean; headSeq: number }> {
    this.enter('readFeed');
    if (query.afterSeq > 0 && query.afterSeq < this.floor && this.floorSeen < this.floor) throw new HubApiError(410, 'conflict', 'Resynchronize.', 'cursor-expired');
    this.floorSeen = this.floor;
    const all = this.feed.filter((e) => e.seq > query.afterSeq);
    const entries = all.slice(0, query.limit);
    return { entries, nextSeq: entries.length > 0 ? entries[entries.length - 1].seq : query.afterSeq, hasMore: all.length > entries.length, headSeq: this.seq };
  }

  get readEntities(): SaveSphereHubPort['readEntities'] {
    if (!this.entitiesEnabled) return undefined;
    return async (refs: readonly ReplicaEntityRef[]): Promise<ReplicaEntities & { missing: ReplicaEntityRef[] }> => {
      this.enter('readEntities');
      this.readEntitiesSizes.push(refs.length);
      const out: Required<ReplicaEntities> = {
        items: [], collections: [], tags: [], links: [], attachments: [], bookmarks: [], passages: [], itemTypes: [], propertyDefs: [], itemProperties: [], views: [], savedSearches: [], taskCompletions: [], reminders: [], cardReviews: [], cardStates: [],
        commentThreads: [], comments: [], marks: [],
      };
      const missing: ReplicaEntityRef[] = [];
      const answered = (): number => Object.values(out).reduce((n, list) => n + list.length, 0);
      for (const ref of refs) {
        const before = answered();
        if (ref.kind === 'item') { const v = this.items.get(ref.id); if (v) (out.items as SaveSphereItem[]).push(v); }
        if (ref.kind === 'collection') { const v = this.collections.get(ref.id); if (v) (out.collections as SaveSphereCollection[]).push(v); }
        if (ref.kind === 'link') { const v = this.links.get(ref.id); if (v) (out.links as SaveSphereLink[]).push(v); }
        if (ref.kind === 'bookmark') { const v = this.bookmarks.get(ref.id); if (v) (out.bookmarks as SaveSphereBookmark[]).push(v); }
        if (ref.kind === 'passages') { const v = this.passages.get(ref.id); if (v !== undefined && this.items.has(ref.id)) (out.passages as SaveSphereReplicaItemPassages[]).push({ itemId: ref.id, passages: v, truncated: false }); }
        if (ref.kind === 'comment-thread') { const v = this.commentThreads.get(ref.id); if (v) (out.commentThreads as SaveSphereReplicaCommentThread[]).push(v); }
        if (ref.kind === 'comment') { const v = this.comments.get(ref.id); if (v) (out.comments as SaveSphereReplicaComment[]).push(v); }
        if (ref.kind === 'mark') { const v = this.marks.get(ref.id); if (v) (out.marks as SaveSphereReplicaMark[]).push(v); }
        if (ref.kind === 'attachment') { const v = this.attachments.get(ref.id); if (v) (out.attachments as SaveSphereAttachment[]).push(v); }
        if (answered() === before) missing.push(ref);
      }
      return { ...out, missing };
    };
  }

  async pushOps(ops: readonly SaveSphereReplicaOpEnvelope[]): Promise<{ results: SaveSphereReplicaOpResult[]; headSeq: number }> {
    this.enter('pushOps');
    const results: SaveSphereReplicaOpResult[] = [];
    for (const env of ops) {
      const forced = this.forced.get(env.opId);
      if (this.seenOps.has(env.opId)) { results.push({ opId: env.opId, status: 'duplicate', appliedSeq: this.seenOps.get(env.opId) ?? null }); continue; }
      if (forced !== undefined) { results.push(forced); if (forced.status !== 'rejected') this.seenOps.set(env.opId, null); continue; }
      const op = env.op;
      let appliedSeq: number | null = null;
      if (op.type === 'item.create') {
        this.addItem(hubItem(op.id, { title: op.title ?? '', pinned: op.pinned ?? false, archived: op.archived ?? false, tags: [...(op.tags ?? [])], collectionIds: [...(op.collectionIds ?? [])] }));
        appliedSeq = this.seq;
      } else if (op.type === 'item.update') {
        const cur = this.items.get(op.id);
        if (cur === undefined) { results.push({ opId: env.opId, status: 'rejected', reason: 'not-found', message: 'No such item.' }); continue; }
        const stale = op.basedOnRevision !== cur.revision;
        this.updateItem(op.id, { ...op.patch, tags: op.patch.tags ?? cur.tags, collectionIds: op.patch.collectionIds ?? cur.collectionIds });
        appliedSeq = this.seq;
        this.seenOps.set(env.opId, appliedSeq);
        results.push({ opId: env.opId, status: 'applied', appliedSeq, outcome: { type: op.type, status: stale ? 'merged' : 'applied' } });
        continue;
      } else if (op.type === 'item.trash' || op.type === 'item.restore') {
        if (!this.items.has(op.id)) { results.push({ opId: env.opId, status: 'rejected', reason: 'not-found', message: 'No such item.' }); continue; }
        this.updateItem(op.id, { trashedAt: op.type === 'item.trash' ? T0 : null });
        appliedSeq = this.seq;
      }
      this.seenOps.set(env.opId, appliedSeq);
      results.push({ opId: env.opId, status: 'applied', appliedSeq, outcome: { type: op.type, status: 'applied' } });
    }
    return { results, headSeq: this.seq };
  }

  /** Every `docId` a document call carried, in order (undefined for the item-keyed note-body form). */
  docIdsSeen: Array<string | undefined> = [];

  async getDoc(itemId: string, docId?: string): Promise<{ itemId: string; state: string; seq: number; bytes: number }> {
    this.enter('getDoc');
    this.docIdsSeen.push(docId);
    const doc = this.docs.get(this.docKey(itemId, docId)) ?? { baseSeq: 0, entries: [], lastSeq: 0 };
    const bytes = this.snapshotOf(itemId, doc);
    return { itemId, state: Buffer.from(bytes).toString('base64'), seq: doc.lastSeq, bytes: bytes.byteLength };
  }

  async pushDocUpdates(itemId: string, updates: readonly string[], docId?: string): Promise<{ results: Array<{ seq: number; duplicate: boolean }>; lastSeq: number }> {
    this.enter('pushDocUpdates');
    this.docIdsSeen.push(docId);
    this.pushedDocBatches.push(updates.length);
    const decoded = updates.map((u) => new Uint8Array(Buffer.from(u, 'base64')));
    const first = (this.docs.get(this.docKey(itemId, docId))?.lastSeq ?? 0) + 1;
    const lastSeq = this.acceptDocUpdates(itemId, decoded, docId);
    return { results: decoded.map((_, i) => ({ seq: first + i, duplicate: false })), lastSeq };
  }

  async pullDocUpdates(itemId: string, query: { afterSeq: number; limit: number; docId?: string }): Promise<{ updates: Array<{ seq: number; update: string; origin: 'client'; deviceId: null; at: string }>; lastSeq: number; hasMore: boolean }> {
    this.enter('pullDocUpdates');
    this.docIdsSeen.push(query.docId);
    const doc = this.docs.get(this.docKey(itemId, query.docId)) ?? { baseSeq: 0, entries: [], lastSeq: 0 };
    const rest = doc.entries.filter((e) => e.seq > query.afterSeq);
    const page = rest.slice(0, query.limit);
    return { updates: page.map((e) => ({ seq: e.seq, update: Buffer.from(e.bytes).toString('base64'), origin: 'client' as const, deviceId: null, at: T0 })), lastSeq: doc.lastSeq, hasMore: rest.length > page.length };
  }

  async getBlob(sha256: string, range: { start: number; end: number }): Promise<{ status: 206; bytes: Uint8Array; start: number; end: number; size: number }> {
    this.enter('getBlob');
    const all = this.blobBytes.get(sha256);
    if (all === undefined) throw new HubApiError(404, 'not-found', 'No such blob.', 'not-found');
    const end = Math.min(range.end, all.byteLength - 1);
    return { status: 206, bytes: all.slice(range.start, end + 1), start: range.start, end, size: all.byteLength };
  }

  async reportUsage(usedBytes: number): Promise<void> { this.budgetReports.push(usedBytes); }
  async enable(): Promise<never> { this.calls.push('enable'); return {} as never; }
  async preview(): Promise<never> { this.calls.push('preview'); return {} as never; }
  async confirm(budgetBytes?: number): Promise<never> { this.calls.push('confirm'); return { budgetBytes: budgetBytes ?? 10 * 1024 * 1024 * 1024 } as never; }
  async disable(): Promise<never> { this.calls.push('disable'); return {} as never; }
}
