import { randomBytes } from 'node:crypto';
import * as Y from 'yjs';
import { transaction } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { canvasDocId, createUuidv7Generator, docKindOfId, noteBodyDocId, pdfAnnotationsDocId, shouldSnapshot, isNoteLikeItemType } from '@dude-devtools/savesphere';
import { CANVAS_LIMITS, ELEMENTS_MAP } from '@dude-devtools/savesphere-canvas';
import type { DocKind } from '@dude-devtools/savesphere';
import { DOC_STATE_CEILING_BYTES, DOC_UPDATE_CEILING_BYTES, RESTORE_ORIGIN, RESTORE_TRANSACTION_BYTES, collectOrphanedInk, createNoteDoc, repairDuplicateBlockIds, restoreAsBatchedForwardEdit } from '@dude-devtools/savesphere-doc';
import { recordGuestWrite, copyGuestRecords } from '../sharing/guest-records.js';
import type { GuestWrite } from '../sharing/guest-records.js';
import { captureGuestWrite, recordGuestContent } from '../sharing/provenance.js';
import { createAnnotationIndexer } from './annotation-passages.js';
import type { AnnotationIndexer } from './annotation-passages.js';
import { createMaterializer } from './materializer.js';
import { createCanvasCardIndexer } from './canvas-cards.js';
import type { CanvasCardIndexer } from './canvas-cards.js';
import type { DocHost, Materializer, Scheduler } from './materializer.js';

/** The HTTP batch ceiling of PD-158 (a push of several updates for one document), twice the single-update ceiling of PD-161. */
export const DOC_BATCH_CEILING_BYTES = 512 * 1024;
/** Updates one `pullUpdates` page returns at most, and the soft byte cap that ends a page early (at least one update is always returned). */
export const DOC_PULL_LIMIT_DEFAULT = 100;
export const DOC_PULL_LIMIT_MAX = 500;
export const DOC_PULL_PAGE_BYTES = 1024 * 1024;
/** Documents kept decoded in memory. */
export const DOC_CACHE_SIZE = 32;

/** Transaction origin of an update the Hub applies on behalf of a writer (the Yjs side of `source`). */
const REMOTE_ORIGIN = 'savesphere:remote';

export type DocErrorCode = 'not-found' | 'unsupported-type' | 'update-too-large' | 'doc-too-large' | 'batch-too-large' | 'invalid-update';

/**
 * A refused document write. `update-too-large`, `doc-too-large` and `batch-too-large` are the PD-161 ceilings (the routes answer 413);
 * `invalid-update` is bytes Yjs could not decode (400). Nothing was stored when one is thrown. `bytes` and `limit` describe the ceiling.
 */
export class DocError extends Error {
  constructor(readonly code: DocErrorCode, message: string, readonly bytes?: number, readonly limit?: number) {
    super(message);
    this.name = 'DocError';
  }
}

export type UpdateOrigin = 'client' | 'hub-repair' | 'restore';

export interface AppliedUpdate {
  /** The per-document number of the update (the newest number when it changed nothing). */
  seq: number;
  /** The update changed nothing (a replay): it was not stored and consumed no number. */
  duplicate: boolean;
}

/**
 * A document address (PD-218). A bare string is an item ID and means the item's note body, the pre-32-SS4 form every existing caller uses; the object form names any document of the item
 * by its `doc_id` and is checked against the item (a `note-body` ID must be the item's own, a `canvas` ID the canvas item's, a `pdf-annotations` ID one registered in `pdf_annotation_layers`).
 */
export type DocRef = string | { itemId: string; docId: string };

/** `docRefOf(itemId, docId)` for a route that takes an optional `doc_id`: absent means the note body. */
export const docRefOf = (itemId: string, docId?: string | undefined): DocRef => (docId === undefined ? itemId : { itemId, docId });

export interface DocAppliedEvent {
  itemId: string;
  /** The document that changed (`noteBodyDocId(itemId)` for a note body). */
  docId: string;
  kind: DocKind;
  seq: number;
  update: Uint8Array;
  origin: UpdateOrigin;
  deviceId: string | null;
  /** The guest who wrote it (32-SS6, Milestone 1068), else null. */
  guestId: string | null;
  /** The `source` the caller passed to `applyUpdate` (the socket subscription that wrote it), so a broadcast can skip the writer. */
  source: unknown;
}

export interface DocStateView {
  docId: string;
  kind: DocKind;
  /** `Y.encodeStateAsUpdate` of the merged document: a replica that rebases replaces its log with this at `seq`. */
  state: Uint8Array;
  seq: number;
  bytes: number;
}

export type DecodedUpdate = ReturnType<typeof Y.decodeUpdate>;

export interface UpdateEffect {
  changes: boolean;
  chars: number;
}

/** The characters of the strings a new struct carries: text, and attribute or field values. */
function textLength(value: unknown, depth = 0): number {
  if (typeof value === 'string') return value.length;
  if (depth >= 4 || typeof value !== 'object' || value === null || value instanceof Uint8Array) return 0;
  return Object.values(value).reduce((sum: number, part) => sum + textLength(part, depth + 1), 0);
}

/** Each range of a delete set is looked at once, however often the update repeats or overlaps it. */
function effectOf(doc: Y.Doc, decoded: DecodedUpdate): UpdateEffect {
  let changes = false;
  let chars = 0;
  for (const struct of decoded.structs) {
    const known = Y.getState(doc.store, struct.id.client);
    const end = struct.id.clock + struct.length;
    if (!(struct instanceof Y.Skip) && end <= known) continue;
    changes = true;
    if (!(struct instanceof Y.Item)) continue;
    const content = struct.content;
    if (content instanceof Y.ContentString) chars += Math.min(content.str.length, end - known);
    else if (content instanceof Y.ContentAny || content instanceof Y.ContentJSON) chars += textLength(content.arr);
  }
  for (const [client, ranges] of decoded.ds.clients) {
    if (changes) break;
    const known = Y.getState(doc.store, client);
    const structs = doc.store.clients.get(client);
    let done = 0;
    for (const { clock, len } of [...ranges].sort((a, b) => a.clock - b.clock)) {
      const end = clock + len;
      if (end > known) changes = true;
      const from = Math.max(clock, done);
      if (changes || structs === undefined || from >= end) continue;
      for (let i = Y.findIndexSS(structs as Y.Item[], from); i < structs.length && structs[i]!.id.clock < end; i++) {
        const struct = structs[i]!;
        if (!struct.deleted) changes = true;
        done = struct.id.clock + struct.length;
        if (changes) break;
      }
    }
  }
  return { changes, chars };
}

export interface PulledUpdate {
  seq: number;
  update: Uint8Array;
  origin: UpdateOrigin;
  deviceId: string | null;
  at: string;
}

export interface PulledUpdates {
  updates: PulledUpdate[];
  /** The newest update number of the document (not of the page). */
  lastSeq: number;
  hasMore: boolean;
}

export const SNAPSHOT_KINDS_STORED = ['idle', 'pre-restore', 'named', 'restore-base'] as const;
export type StoredSnapshotKind = (typeof SNAPSHOT_KINDS_STORED)[number];

export interface DocRestoreResult {
  /** The live document changed (a restore to the current content changes nothing and writes no `pre-restore` snapshot). */
  changed: boolean;
  /** The `pre-restore` snapshot written first (PD-166), or null when nothing changed. */
  preRestoreId: string | null;
  /** The forward updates the restore stored (each at most 64 KiB, PD-161). */
  updates: number;
  /** The document's newest update number afterwards. */
  seq: number;
}

export interface DocAuditEvent {
  event: 'savesphere.doc-refused' | 'savesphere.doc-repaired' | 'savesphere.annotation-layer-created';
  outcome: 'success' | 'denied';
  deviceId: string | null;
  /** The guest who asked, when it was one (never with a `deviceId`). */
  guestId?: string;
  /** Identifiers and counts only. */
  detail: Record<string, string | number>;
  at: number;
}

export interface DocLimits {
  stateBytes: number;
  updateBytes: number;
  batchBytes: number;
  /** Elements one canvas document holds (PD-233, enforced on the Hub since Milestone 1094). */
  canvasElements: number;
}

export interface DocStoreOptions {
  /** The open `savesphere.db`. */
  db: Db;
  now?: () => number;
  host: DocHost;
  /** Debounce clock of the materializer; specs inject a manual one so nothing waits on a real timer. */
  scheduler?: Scheduler;
  materialize?: { quietMs?: number; maxWaitMs?: number; retryMs?: number };
  /** The PD-161 ceilings; specs lower them to test the exact boundary without building 4 MiB. */
  limits?: Partial<DocLimits>;
  cacheSize?: number;
  newId?: () => string;
  audit?: (event: DocAuditEvent) => void;
  onMaterializeError?: (itemId: string, error: unknown) => void;
}

export interface DocStore {
  /**
   * Creates the empty document of an item that has none (`createNoteDoc`) and returns its sequence number (0 for a new one). The items
   * service calls it when it creates a note, so a new note's body starts empty; every other method creates it on first use.
   */
  ensureDoc(ref: DocRef): number;
  /**
   * Registers the annotation layer of one PDF attachment (PD-218, PD-226) and returns its `doc_id`: `pdf-annotations:<attachmentId>:<sha256>`, for the exact bytes the attachment holds now. Idempotent (a
   * second call returns the same ID); the layer's document is created on first use. `not-found` for an attachment that does not exist, is trashed or belongs to another item (a vault item has none), `unsupported-type` for one that is
   * not a PDF. A new layer is audited (`savesphere.annotation-layer-created`: item, attachment and document ids, never a name; `deviceId` names the device that asked, null for the owner; `guestId` the guest who asked). The PDF blob is never touched.
   */
  ensurePdfAnnotationLayer(itemId: string, attachmentId: string, deviceId?: string | null, guestId?: string): { docId: string; created: boolean };
  /**
   * Gives a new item (a conflict copy, PD-159) the merged body of another: its state is the original's at its newest number, stored as the
   * copy's first update (origin `restore`, no device) so a replica that pulls from 0 receives the whole body. A source without edits yields an
   * empty body. A copy that already has a body is left alone. The materializer's catch-up derives its passages and links.
   */
  copyDoc(fromItemId: string, toItemId: string, kind?: 'note-body' | 'canvas'): void;
  /**
   * Gives a new note the EXACT Yjs state of an export package (Milestone 886, PD-179): it replaces the empty body `ensureDoc` made (a note that already has edits is refused with
   * `invalid-update`), checks that the bytes decode and fit the state ceiling (`doc-too-large`), stores them as the document's first update (origin
   * `restore`, no device: a replica that pulls from 0 receives the whole body, like `copyDoc`) and as an `idle` snapshot, and leaves materialization (passages, links, the
   * `doc` feed row) to `materializer.run`. With a `canvas` reference (`{ itemId, docId: canvasDocId(itemId) }`, Milestone 990) it does the same for a canvas item's document, which has nothing to materialize: its `doc`
   * feed row is appended here, as for every other applied canvas update. It queues no event, so nothing touches the item's metadata. Runs inside the caller's transaction.
   */
  importDoc(ref: DocRef, state: Uint8Array, at: number): void;
  /**
   * Gives a NEW note or bookmark the body a capture built (Milestone 894, PD-161, PD-184): `updates` are the transactions of `markdownToDoc` in order (each at most the update
   * ceiling), stored as numbered updates 1 to n (origin `restore`, no device, so a replica that pulls from 0 receives the whole body), the document state after them as the state
   * (at most the state ceiling, `doc-too-large`) and nothing else: no snapshot, and NO event queued, so nothing touches the item's metadata and a rolled-back capture leaves nothing behind
   * in memory. A body that already has edits is refused (`invalid-update`). Runs inside the caller's transaction; the caller runs the materializer.
   */
  importUpdates(itemId: string, updates: readonly Uint8Array[], at: number): void;
  /** Delivers the events of updates applied inside a transaction that has now committed (a capture appends to a live document in its own transaction). A no-op inside a transaction. */
  flushEvents(): void;
  /**
   * Applies one writer's update: refuses it over the ceilings, merges it into the document, numbers it (`last_seq + 1`) and stores it in the
   * log in one transaction, then notifies `onApplied` and schedules materialization. Yjs makes a replay a no-op, which is answered as
   * `duplicate` without consuming a number. The first load of a document repairs duplicate block IDs and stores the repair as a Hub-authored update.
   * The writer's own derived data (passages, links) is never an input here; the Hub recomputes it (see `materializer.ts`).
   */
  applyUpdate(ref: DocRef, update: Uint8Array, deviceId: string | null, options?: { source?: unknown; origin?: UpdateOrigin; guest?: GuestWrite }): AppliedUpdate;
  /** The PD-158 HTTP batch push: all updates or none, at most 512 KiB in total and 256 KiB each. */
  batchPush(ref: DocRef, updates: readonly Uint8Array[], deviceId: string | null): { results: AppliedUpdate[]; lastSeq: number };
  /** Updates after `afterSeq` in order (the log a replica extends). */
  pullUpdates(ref: DocRef, afterSeq: number, limit?: number): PulledUpdates;
  /** The merged state and its sequence number (what a replica rebases onto). */
  getState(ref: DocRef): DocStateView;
  /** The state vector of the merged document (sync step 1 of the live socket). */
  stateVector(ref: DocRef): Uint8Array;
  /**
   * What an update would do, from the loaded document and without copying, encoding or walking it: whether it changes anything (a structure the document lacks, or a delete of something still
   * there) and how many text characters it adds. The guest socket asks this before it spends anything on a write (Milestone 1077).
   */
  updateEffect(ref: DocRef, decoded: DecodedUpdate): UpdateEffect;
  /** What a peer with `stateVector` is missing (sync step 2 of the live socket). */
  diffSince(ref: DocRef, stateVector: Uint8Array): Uint8Array;
  /** Stores a full-state snapshot of the document now and marks it covered; the history milestone's `named`, `pre-restore` and `restore-base` writers use it. */
  createSnapshot(ref: DocRef, kind: StoredSnapshotKind, options?: { label?: string }): string;
  /** The idle snapshot sweep (PD-166): returns how many documents were snapshotted. */
  snapshotIfIdle(now?: number): number;
  /**
   * Restores a stored snapshot of the item as a forward edit (PD-166), in one transaction: writes a `pre-restore` snapshot of the live state first, forks the
   * chosen snapshot, and stores the difference as numbered updates of origin `restore`, split into transactions of at most 64 KiB (PD-161). Nothing is
   * rewound: the log and the history only grow, and the `pre-restore` snapshot makes the restore itself undoable. Subscribers (the socket) see each update like
   * any other. `not-found` for a snapshot of another item.
   */
  restoreSnapshot(ref: DocRef, snapshotId: string): DocRestoreResult;
  /**
   * Authors a Hub update (32-SS4, Milestone 973, PD-224): `edit` runs on the loaded document in one or more local transactions, and what it changed is stored as ONE numbered update with
   * origin `hub-repair` and no device (the same mechanism as the block-ID repair and the orphaned-ink collection: no migration, no new origin, broadcast to every subscriber, never a `touchContent`
   * of the item). It returns whatever `edit` returned and the new sequence number, or null when `edit` changed nothing (nothing is stored). The PD-161 ceilings apply: an update over
   * `limits.updateBytes` or a state over `limits.stateBytes` throws `update-too-large` / `doc-too-large` (audited as a refusal) and the document is left as it was. `edit` must not throw after it has
   * changed the document in a way it cannot undo: a throw evicts the cached copy, so nothing it did is kept. The caller audits its own event.
   */
  hubEdit<T>(ref: DocRef, edit: (doc: Y.Doc) => T): { result: T; seq: number | null };
  /** Subscribes to every applied update (including the Hub's own repair). */
  onApplied(listener: (event: DocAppliedEvent) => void): () => void;
  materializer: Materializer;
  /** The search passages of an item's PDF annotation layers (Milestone 976, PD-232): debounced like the materializer, caught up by the periodic sweep. */
  annotations: AnnotationIndexer;
  /** The links of a canvas's item cards (Milestone 993, PD-234): derived from the Hub's own merged canvas document, debounced like the others, caught up by the periodic sweep. */
  canvasCards: CanvasCardIndexer;
  /** The PD-161 ceilings in force (the defaults, or what the specs lowered them to). */
  readonly limits: Readonly<DocLimits>;
  /** Drops the decoded copies of every document of an item (it was purged or restored); the next call reloads them. */
  evict(itemId: string): void;
  dispose(): void;
}

interface CacheEntry {
  doc: Y.Doc;
  seq: number;
  itemId: string;
  kind: DocKind;
}

interface ResolvedDoc {
  itemId: string;
  docId: string;
  kind: DocKind;
}

/** A note body is the rich-text schema; a canvas and an annotation layer are plain Yjs documents whose shape their writers own (PD-219, PD-233). */
const createDocOf = (kind: DocKind): Y.Doc => (kind === 'note-body' ? createNoteDoc() : new Y.Doc());

const iso = (ms: number): string => new Date(ms).toISOString();

export function createDocStore(options: DocStoreOptions): DocStore {
  const { db } = options;
  const now = options.now ?? Date.now;
  const limits: DocLimits = { stateBytes: DOC_STATE_CEILING_BYTES, updateBytes: DOC_UPDATE_CEILING_BYTES, batchBytes: DOC_BATCH_CEILING_BYTES, canvasElements: CANVAS_LIMITS.maxElements, ...options.limits };
  const elementsOf = (doc: Y.Doc): number => doc.getMap(ELEMENTS_MAP).size;
  const tooManyElements = (elements: number): DocError => new DocError('doc-too-large', `The change would put more than ${limits.canvasElements} elements on the canvas.`, elements, limits.canvasElements);
  const cacheSize = options.cacheSize ?? DOC_CACHE_SIZE;
  const newId = options.newId ?? createUuidv7Generator(now, (length) => randomBytes(length));
  /** Decoded documents, by `doc_id`. */
  const cache = new Map<string, CacheEntry>();
  const listeners = new Set<(event: DocAppliedEvent) => void>();
  const refusedAt = new Map<string, number>();

  const materializer: Materializer = createMaterializer({
    db, host: options.host, now,
    load: (itemId) => load(resolve(itemId), false),
    collectOrphans: (itemId, doc) => collectOrphans(resolve(itemId), doc),
    settle: (itemId, ok) => {
      if (ok) release();
      else {
        pendingEvents.length = 0;
        evict(itemId);
      }
    },
    ...(options.scheduler ? { scheduler: options.scheduler } : {}),
    ...(options.materialize?.quietMs === undefined ? {} : { quietMs: options.materialize.quietMs }),
    ...(options.materialize?.maxWaitMs === undefined ? {} : { maxWaitMs: options.materialize.maxWaitMs }),
    ...(options.materialize?.retryMs === undefined ? {} : { retryMs: options.materialize.retryMs }),
    ...(options.onMaterializeError ? { onError: options.onMaterializeError } : {}),
  });

  const annotations: AnnotationIndexer = createAnnotationIndexer({
    db, now,
    load: (itemId, docId) => { const entry = load(resolve({ itemId, docId }), false); return { doc: entry.doc, seq: entry.seq }; },
    ...(options.scheduler ? { scheduler: options.scheduler } : {}),
    ...(options.materialize?.quietMs === undefined ? {} : { quietMs: options.materialize.quietMs }),
    ...(options.materialize?.maxWaitMs === undefined ? {} : { maxWaitMs: options.materialize.maxWaitMs }),
    ...(options.materialize?.retryMs === undefined ? {} : { retryMs: options.materialize.retryMs }),
    ...(options.onMaterializeError ? { onError: options.onMaterializeError } : {}),
  });

  const canvasCards: CanvasCardIndexer = createCanvasCardIndexer({
    db, now, host: options.host,
    load: (itemId, docId) => { const entry = load(resolve({ itemId, docId }), false); return { doc: entry.doc, seq: entry.seq }; },
    ...(options.scheduler ? { scheduler: options.scheduler } : {}),
    ...(options.materialize?.quietMs === undefined ? {} : { quietMs: options.materialize.quietMs }),
    ...(options.materialize?.maxWaitMs === undefined ? {} : { maxWaitMs: options.materialize.maxWaitMs }),
    ...(options.materialize?.retryMs === undefined ? {} : { retryMs: options.materialize.retryMs }),
    ...(options.onMaterializeError ? { onError: options.onMaterializeError } : {}),
  });

  function evictDoc(docId: string): void {
    const entry = cache.get(docId);
    if (entry === undefined) return;
    cache.delete(docId);
    entry.doc.destroy();
  }

  /** Drops every decoded document of an item. */
  function evict(itemId: string): void {
    for (const [docId, entry] of [...cache]) if (entry.itemId === itemId) evictDoc(docId);
  }

  function remember(docId: string, entry: CacheEntry): void {
    cache.delete(docId);
    cache.set(docId, entry);
    while (cache.size > cacheSize) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      evictDoc(oldest);
    }
  }

  function requireNote(itemId: string): void {
    const row = db.prepare('SELECT type FROM items WHERE id = ?').get(itemId) as { type: string } | undefined;
    if (row === undefined) throw new DocError('not-found', 'That item does not exist.');
    // A bookmark has a body of its own for the owner's notes (PD-182); a file and a vault item have none.
    // The five 32-SS5 kinds (task, journal, flashcard, person, event) are note-like: they have the same body (PD-243).
    if (!isNoteLikeItemType(row.type) && row.type !== 'bookmark') throw new DocError('unsupported-type', 'Only a note, a note-like item or a bookmark has a document body.');
  }

  function requireCanvas(itemId: string): void {
    const row = db.prepare('SELECT type FROM items WHERE id = ?').get(itemId) as { type: string } | undefined;
    if (row === undefined) throw new DocError('not-found', 'That item does not exist.');
    if (row.type !== 'canvas') throw new DocError('unsupported-type', 'Only a canvas has a canvas document.');
  }

  /** Checks a document address against the store and returns the identity every other function works on. */
  function resolve(ref: DocRef): ResolvedDoc {
    if (typeof ref === 'string') {
      requireNote(ref);
      return { itemId: ref, docId: noteBodyDocId(ref), kind: 'note-body' };
    }
    const missing = (): DocError => new DocError('not-found', 'That document does not exist.');
    const kind = docKindOfId(ref.docId);
    if (kind === null) throw missing();
    if (kind === 'note-body') {
      if (ref.docId !== noteBodyDocId(ref.itemId)) throw missing();
      requireNote(ref.itemId);
    } else if (kind === 'canvas') {
      if (ref.docId !== canvasDocId(ref.itemId)) throw missing();
      requireCanvas(ref.itemId);
    } else if (db.prepare('SELECT 1 AS x FROM pdf_annotation_layers WHERE doc_id = ? AND item_id = ?').get(ref.docId, ref.itemId) === undefined) {
      throw missing();
    }
    return { itemId: ref.itemId, docId: ref.docId, kind };
  }

  const itemOf = (ref: DocRef): string => (typeof ref === 'string' ? ref : ref.itemId);

  function audit(event: DocAuditEvent['event'], outcome: DocAuditEvent['outcome'], deviceId: string | null, detail: DocAuditEvent['detail'], throttleKey?: string, guestId?: string): void {
    if (options.audit === undefined) return;
    const at = now();
    if (throttleKey !== undefined) {
      const last = refusedAt.get(throttleKey);
      if (last !== undefined && at - last < 60_000) return;
      refusedAt.set(throttleKey, at);
      if (refusedAt.size > 1024) refusedAt.clear();
    }
    try { options.audit({ event, outcome, deviceId, ...(guestId === undefined ? {} : { guestId }), detail, at }); } catch { /* auditing never changes what the writer sees */ }
  }

  /** The audit detail of a document: identifiers only; the `docId` is added for the kinds that are not the item's body. */
  const detailOf = (d: ResolvedDoc, extra: Record<string, string | number>): Record<string, string | number> =>
    (d.kind === 'note-body' ? { itemId: d.itemId, ...extra } : { itemId: d.itemId, docId: d.docId, ...extra });

  function emit(event: DocAppliedEvent): void {
    for (const listener of [...listeners]) {
      try { listener(event); } catch { /* a broken subscriber must not fail a committed write */ }
    }
  }

  const nextNumber = (docId: string): number => (db.prepare('SELECT last_seq FROM doc_state WHERE doc_id = ?').get(docId) as { last_seq: number }).last_seq + 1;

  /**
   * Writes one numbered update and the state it produced; returns the number. The caller is inside a transaction. A note body's passages and links are derived later by the
   * materializer, which also appends its feed row; the other kinds have nothing to materialize yet (PD-232 adds their passages), so their feed row is appended here, in the same
   * transaction, and the document is marked materialized (a feed entry per applied update; a later milestone may debounce it if ink volume asks for it).
   */
  function persist(d: ResolvedDoc, update: Uint8Array, state: Uint8Array, origin: UpdateOrigin, deviceId: string | null, at: number, guest?: GuestWrite): number {
    const seq = nextNumber(d.docId);
    const stamp = iso(at);
    db.prepare('INSERT INTO doc_updates(doc_id, item_id, seq, update_bytes, bytes, origin, device_id, at, guest_id) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(d.docId, d.itemId, seq, update, update.byteLength, origin, deviceId, stamp, guest?.guestId ?? null);
    // The actor and what only a guest's write needs remembering commit with the update itself (PD-274).
    if (guest !== undefined) recordGuestWrite(db, d.itemId, d.docId, guest, stamp, update.byteLength);
    db.prepare('UPDATE doc_state SET state = ?, state_bytes = ?, last_seq = ?, last_edit_at = ?, updated_at = ?, materialized_seq = CASE WHEN kind IN (\'note-body\', \'pdf-annotations\', \'canvas\') THEN materialized_seq ELSE ? END WHERE doc_id = ?')
      .run(state, state.byteLength, seq, stamp, stamp, seq, d.docId);
    if (d.kind !== 'note-body') options.host.appendDocFeed({ itemId: d.itemId, docId: d.docId, seq, at, deviceId });
    return seq;
  }

  function ensureDoc(d: ResolvedDoc): number {
    const row = db.prepare('SELECT last_seq FROM doc_state WHERE doc_id = ?').get(d.docId) as { last_seq: number } | undefined;
    if (row !== undefined) return row.last_seq;
    const doc = createDocOf(d.kind);
    const state = Y.encodeStateAsUpdate(doc);
    doc.destroy();
    const stamp = iso(now());
    db.prepare('INSERT INTO doc_state(doc_id, item_id, kind, state, state_bytes, last_seq, last_edit_at, snapshotted_seq, materialized_seq, updated_at) VALUES(?, ?, ?, ?, ?, 0, NULL, 0, 0, ?)')
      .run(d.docId, d.itemId, d.kind, state, state.byteLength, stamp);
    return 0;
  }

  /** Loads the decoded document (a cached one when it still matches the stored sequence number). Inside a transaction. */
  function load(d: ResolvedDoc, open: boolean): CacheEntry {
    ensureDoc(d);
    const seq = (db.prepare('SELECT last_seq FROM doc_state WHERE doc_id = ?').get(d.docId) as { last_seq: number }).last_seq;
    let entry = cache.get(d.docId);
    let fresh = false;
    if (entry === undefined || entry.seq !== seq) {
      evictDoc(d.docId);
      const row = db.prepare('SELECT state FROM doc_state WHERE doc_id = ?').get(d.docId) as { state: Uint8Array };
      const doc = createDocOf(d.kind);
      Y.applyUpdate(doc, row.state, REMOTE_ORIGIN);
      entry = { doc, seq, itemId: d.itemId, kind: d.kind };
      fresh = true;
    }
    remember(d.docId, entry);
    // Block-ID repair is the rich-text schema's; an ink or canvas document has no blocks.
    if ((fresh || open) && d.kind === 'note-body') repair(d, entry);
    return entry;
  }

  /** Repairs duplicate (and missing) block IDs in a local-origin transaction and stores the repair as a Hub-authored update (PD-162). */
  function repair(d: ResolvedDoc, entry: CacheEntry): void {
    let emitted: Uint8Array | null = null;
    const capture = (update: Uint8Array): void => { emitted = update; };
    entry.doc.on('update', capture);
    let repaired = 0;
    try {
      repaired = repairDuplicateBlockIds(entry.doc).repaired;
    } finally {
      entry.doc.off('update', capture);
    }
    if (repaired === 0 || emitted === null) return;
    const update: Uint8Array = emitted;
    const at = now();
    entry.seq = persist(d, update, Y.encodeStateAsUpdate(entry.doc), 'hub-repair', null, at);
    audit('savesphere.doc-repaired', 'success', null, { itemId: d.itemId, repaired, seq: entry.seq });
    pendingEvents.push({ itemId: d.itemId, docId: d.docId, kind: d.kind, seq: entry.seq, update, origin: 'hub-repair', deviceId: null, guestId: null, source: null });
  }

  /** Clears the strokes of deleted ink blocks and images (PD-223) and stores that as a Hub-authored update, like a repair. Returns the new sequence number, or null when nothing was orphaned. */
  function collectOrphans(d: ResolvedDoc, doc: Y.Doc): number | null {
    if (d.kind !== 'note-body') return null;
    let emitted: Uint8Array | null = null;
    const capture = (update: Uint8Array): void => { emitted = emitted === null ? update : Y.mergeUpdates([emitted, update]); };
    doc.on('update', capture);
    let collected = 0;
    try {
      collected = collectOrphanedInk(doc).length;
    } finally {
      doc.off('update', capture);
    }
    const entry = cache.get(d.docId);
    if (collected === 0 || emitted === null || entry === undefined) return null;
    const update: Uint8Array = emitted;
    entry.seq = persist(d, update, Y.encodeStateAsUpdate(doc), 'hub-repair', null, now());
    audit('savesphere.doc-repaired', 'success', null, { itemId: d.itemId, orphanedInk: collected, seq: entry.seq });
    pendingEvents.push({ itemId: d.itemId, docId: d.docId, kind: d.kind, seq: entry.seq, update, origin: 'hub-repair', deviceId: null, guestId: null, source: null });
    return entry.seq;
  }

  /** Events of the transaction in flight; released after the outermost commit so a subscriber never sees an update that rolled back. */
  const pendingEvents: DocAppliedEvent[] = [];

  function release(): void {
    if (db.isTransaction) return;
    for (const event of pendingEvents.splice(0)) {
      emit(event);
      if (event.kind === 'note-body') materializer.schedule(event.itemId);
      else if (event.kind === 'pdf-annotations') annotations.schedule(event.itemId);
      else if (event.kind === 'canvas') canvasCards.schedule(event.itemId);
    }
  }

  function guarded<T>(itemId: string, run: () => T): T {
    const queued = pendingEvents.length;
    try {
      const result = transaction(db, run);
      release();
      return result;
    } catch (error) {
      pendingEvents.length = queued;
      evict(itemId);
      throw error;
    }
  }

  function applyOne(d: ResolvedDoc, update: Uint8Array, deviceId: string | null, source: unknown, origin: UpdateOrigin = 'client', guest?: GuestWrite): AppliedUpdate {
    const deviceOf = deviceId;
    if (update.byteLength > limits.updateBytes) {
      // A guest's refusal is recorded by the guest socket under the guest (`guest.refused`), not here as the owner's.
      if (guest === undefined) audit('savesphere.doc-refused', 'denied', deviceOf, detailOf(d, { reason: 'update-too-large', bytes: update.byteLength, limit: limits.updateBytes }), `${d.docId}:update`);
      throw new DocError('update-too-large', 'The change is larger than one update may be.', update.byteLength, limits.updateBytes);
    }
    const entry = load(d, false);
    // Who wrote what (Milestone 1076): what was there before, so guest content is recorded with the update that stores it.
    const capture = captureGuestWrite(db, d.docId, entry.doc, guest !== undefined);
    // A restore or a Hub repair rewrites content that was already accepted; only a writer's update can be refused for the element cap.
    const elementsBefore = d.kind === 'canvas' && origin === 'client' ? elementsOf(entry.doc) : undefined;
    let changed = false;
    const mark = (): void => { changed = true; };
    entry.doc.on('update', mark);
    try {
      Y.applyUpdate(entry.doc, update, REMOTE_ORIGIN);
    } catch {
      throw new DocError('invalid-update', 'The update could not be read.');
    } finally {
      entry.doc.off('update', mark);
    }
    const pendingStructs = entry.doc.store.pendingStructs !== null || entry.doc.store.pendingDs !== null;
    if (!changed && !pendingStructs) return { seq: entry.seq, duplicate: true };
    const state = Y.encodeStateAsUpdate(entry.doc);
    if (state.byteLength > limits.stateBytes) {
      if (guest === undefined) audit('savesphere.doc-refused', 'denied', deviceOf, detailOf(d, { reason: 'doc-too-large', bytes: state.byteLength, limit: limits.stateBytes }), `${d.docId}:state`);
      throw new DocError('doc-too-large', 'The change would make the note larger than a note may be.', state.byteLength, limits.stateBytes);
    }
    if (elementsBefore !== undefined) {
      // Only growth is refused, so a canvas that is already over the cap can still be edited and trimmed.
      const elements = elementsOf(entry.doc);
      if (elements > limits.canvasElements && elements > elementsBefore) {
        if (guest === undefined) audit('savesphere.doc-refused', 'denied', deviceOf, detailOf(d, { reason: 'too-many-elements', limit: limits.canvasElements }), `${d.docId}:elements`);
        throw tooManyElements(elements);
      }
    }
    entry.seq = persist(d, update, state, origin, deviceId, now(), guest);
    if (capture !== null) recordGuestContent(db, { itemId: d.itemId, docId: d.docId, doc: entry.doc, capture, update, author: guest });
    pendingEvents.push({ itemId: d.itemId, docId: d.docId, kind: d.kind, seq: entry.seq, update, origin, deviceId, guestId: guest?.guestId ?? null, source });
    return { seq: entry.seq, duplicate: false };
  }

  /** Who wrote the newest update of a document: the actor a saved version records. */
  const actorOf = (docId: string): { device_id: string | null; guest_id: string | null } =>
    (db.prepare('SELECT device_id, guest_id FROM doc_updates WHERE doc_id = ? ORDER BY seq DESC LIMIT 1').get(docId) as { device_id: string | null; guest_id: string | null } | undefined) ?? { device_id: null, guest_id: null };

  /** Stores a full-state snapshot of the loaded document and marks it covered. The caller is inside a transaction and has loaded the document. */
  function insertSnapshot(d: ResolvedDoc, kind: StoredSnapshotKind, label: string | null): string {
    const row = db.prepare('SELECT state, state_bytes, last_seq FROM doc_state WHERE doc_id = ?').get(d.docId) as { state: Uint8Array; state_bytes: number; last_seq: number };
    const id = newId();
    const actor = actorOf(d.docId);
    db.prepare('INSERT INTO doc_snapshots(id, doc_id, item_id, seq, state, bytes, kind, label, created_at, device_id, guest_id) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, d.docId, d.itemId, row.last_seq, row.state, row.state_bytes, kind, label, iso(now()), actor.device_id, actor.guest_id);
    db.prepare('UPDATE doc_state SET snapshotted_seq = ? WHERE doc_id = ?').run(row.last_seq, d.docId);
    return id;
  }

  function restoreSnapshot(d: ResolvedDoc, snapshotId: string): DocRestoreResult {
    const snapshot = db.prepare('SELECT state FROM doc_snapshots WHERE id = ? AND doc_id = ?').get(snapshotId, d.docId) as { state: Uint8Array } | undefined;
    if (snapshot === undefined) throw new DocError('not-found', 'That version does not exist.');
    const entry = load(d, false);
    // The difference is computed on a scratch copy, then stored through the same path as any update, so the ceilings and the cached document hold.
    const scratch = createDocOf(d.kind);
    let planned: ReturnType<typeof restoreAsBatchedForwardEdit>;
    try {
      Y.applyUpdate(scratch, Y.encodeStateAsUpdate(entry.doc), REMOTE_ORIGIN);
      planned = restoreAsBatchedForwardEdit(scratch, snapshot.state, RESTORE_TRANSACTION_BYTES, RESTORE_ORIGIN);
    } finally {
      scratch.destroy();
    }
    if (!planned.changed) return { changed: false, preRestoreId: null, updates: 0, seq: entry.seq };
    const preRestoreId = insertSnapshot(d, 'pre-restore', null);
    for (const update of planned.updates) applyOne(d, update, null, null, 'restore');
    return { changed: true, preRestoreId, updates: planned.updates.length, seq: load(d, false).seq };
  }

  function copyDoc(fromItemId: string, toItemId: string, kind: 'note-body' | 'canvas' = 'note-body'): void {
    transaction(db, () => {
      // A canvas conflict copy takes the original's canvas document (Milestone 994); a note takes its body
      const to = resolve(kind === 'canvas' ? { itemId: toItemId, docId: canvasDocId(toItemId) } : toItemId);
      if (db.prepare('SELECT 1 AS x FROM doc_state WHERE doc_id = ?').get(to.docId) !== undefined) return;
      const source = db.prepare('SELECT state, state_bytes, last_seq FROM doc_state WHERE doc_id = ?').get(kind === 'canvas' ? canvasDocId(fromItemId) : noteBodyDocId(fromItemId)) as { state: Uint8Array; state_bytes: number; last_seq: number } | undefined;
      if (source === undefined || source.last_seq === 0) {
        ensureDoc(to);
        return;
      }
      const stamp = iso(now());
      db.prepare('INSERT INTO doc_state(doc_id, item_id, kind, state, state_bytes, last_seq, last_edit_at, snapshotted_seq, materialized_seq, updated_at) VALUES(?, ?, ?, ?, ?, 1, ?, 0, 0, ?)')
        .run(to.docId, toItemId, kind, source.state, source.state_bytes, stamp, stamp);
      db.prepare("INSERT INTO doc_updates(doc_id, item_id, seq, update_bytes, bytes, origin, device_id, at) VALUES(?, ?, 1, ?, ?, 'restore', NULL, ?)")
        .run(to.docId, toItemId, source.state, source.state_bytes, stamp);
      // The copy holds what guests wrote in the original, so it remembers it too.
      copyGuestRecords(db, { itemId: fromItemId, docId: kind === 'canvas' ? canvasDocId(fromItemId) : noteBodyDocId(fromItemId) }, { itemId: toItemId, docId: to.docId });
      if (kind === 'canvas') {
        // a replica learns of the copy's document through the feed, and the copy's links and search passages are derived like any canvas's
        options.host.appendDocFeed({ itemId: toItemId, docId: to.docId, seq: 1, at: now(), deviceId: null });
        canvasCards.schedule(toItemId);
      }
    });
  }

  function importDoc(ref: DocRef, state: Uint8Array, at: number): void {
    if (state.byteLength > limits.stateBytes) throw new DocError('doc-too-large', 'The note is larger than a note may be.', state.byteLength, limits.stateBytes);
    const scratch = createNoteDoc();
    try {
      Y.applyUpdate(scratch, state, REMOTE_ORIGIN);
      if (docKindOfId(typeof ref === 'string' ? noteBodyDocId(ref) : ref.docId) === 'canvas' && elementsOf(scratch) > limits.canvasElements) throw tooManyElements(elementsOf(scratch));
    } catch (error) {
      if (error instanceof DocError) throw error;
      throw new DocError('invalid-update', 'The note state could not be read.');
    } finally {
      scratch.destroy();
    }
    transaction(db, () => {
      const d = resolve(ref);
      const itemId = d.itemId;
      ensureDoc(d);
      const row = db.prepare('SELECT last_seq FROM doc_state WHERE doc_id = ?').get(d.docId) as { last_seq: number };
      if (row.last_seq !== 0) throw new DocError('invalid-update', 'The note already has edits.');
      const stamp = iso(at);
      // A note's passages and links are derived later by the materializer; a canvas (and a layer) has nothing to derive here, so it is marked materialized and gets its feed row now, as `persist` does.
      const derived = d.kind === 'note-body' || d.kind === 'pdf-annotations' || d.kind === 'canvas';
      db.prepare('UPDATE doc_state SET state = ?, state_bytes = ?, last_seq = 1, last_edit_at = ?, snapshotted_seq = 0, materialized_seq = ?, updated_at = ? WHERE doc_id = ?')
        .run(state, state.byteLength, stamp, derived ? 0 : 1, stamp, d.docId);
      db.prepare("INSERT INTO doc_updates(doc_id, item_id, seq, update_bytes, bytes, origin, device_id, at) VALUES(?, ?, 1, ?, ?, 'restore', NULL, ?)")
        .run(d.docId, itemId, state, state.byteLength, stamp);
      evict(itemId);
      insertSnapshot(d, 'idle', null);
      if (d.kind === 'canvas') {
        options.host.appendDocFeed({ itemId, docId: d.docId, seq: 1, at, deviceId: null });
        canvasCards.schedule(itemId); // the card links of an imported canvas (Milestone 993)
      }
    });
  }

  function importUpdates(itemId: string, updates: readonly Uint8Array[], at: number): void {
    for (const update of updates) {
      if (update.byteLength > limits.updateBytes) throw new DocError('update-too-large', 'The change is larger than one update may be.', update.byteLength, limits.updateBytes);
    }
    const scratch = createNoteDoc();
    let state: Uint8Array;
    try {
      for (const update of updates) Y.applyUpdate(scratch, update, REMOTE_ORIGIN);
      state = Y.encodeStateAsUpdate(scratch);
    } catch {
      throw new DocError('invalid-update', 'The note body could not be read.');
    } finally {
      scratch.destroy();
    }
    if (state.byteLength > limits.stateBytes) throw new DocError('doc-too-large', 'The note is larger than a note may be.', state.byteLength, limits.stateBytes);
    transaction(db, () => {
      const d = resolve(itemId);
      ensureDoc(d);
      const row = db.prepare('SELECT last_seq FROM doc_state WHERE doc_id = ?').get(d.docId) as { last_seq: number };
      if (row.last_seq !== 0) throw new DocError('invalid-update', 'The note already has edits.');
      if (updates.length === 0) return;
      const stamp = iso(at);
      const insert = db.prepare("INSERT INTO doc_updates(doc_id, item_id, seq, update_bytes, bytes, origin, device_id, at) VALUES(?, ?, ?, ?, ?, 'restore', NULL, ?)");
      updates.forEach((update, index) => insert.run(d.docId, itemId, index + 1, update, update.byteLength, stamp));
      db.prepare('UPDATE doc_state SET state = ?, state_bytes = ?, last_seq = ?, last_edit_at = ?, snapshotted_seq = 0, materialized_seq = 0, updated_at = ? WHERE doc_id = ?')
        .run(state, state.byteLength, updates.length, stamp, stamp, d.docId);
      evict(itemId);
    });
  }

  function ensurePdfAnnotationLayer(itemId: string, attachmentId: string, deviceId: string | null = null, guestId?: string): { docId: string; created: boolean } {
    const layer = transaction(db, () => {
      // A vault item is never reachable here (PD-138): it has no `items` row and so no attachment, and the check keeps it that way if that ever changes.
      if (annotations.isVaultItem(itemId)) throw new DocError('not-found', 'That attachment does not exist.');
      const attachment = db.prepare('SELECT item_id, blob_sha256, media_type, trashed_at FROM attachments WHERE id = ?').get(attachmentId) as
        { item_id: string; blob_sha256: string; media_type: string; trashed_at: string | null } | undefined;
      if (attachment === undefined || attachment.item_id !== itemId || attachment.trashed_at !== null) throw new DocError('not-found', 'That attachment does not exist.');
      if (attachment.media_type !== 'application/pdf') throw new DocError('unsupported-type', 'Only a PDF has an annotation layer.');
      const docId = pdfAnnotationsDocId(attachmentId, attachment.blob_sha256);
      const result = db.prepare('INSERT INTO pdf_annotation_layers(doc_id, item_id, attachment_id, source_sha256, created_at) VALUES(?, ?, ?, ?, ?) ON CONFLICT(doc_id) DO NOTHING')
        .run(docId, itemId, attachmentId, attachment.blob_sha256, iso(now()));
      return { docId, created: result.changes > 0 };
    });
    if (layer.created) audit('savesphere.annotation-layer-created', 'success', deviceId, { itemId, attachmentId, docId: layer.docId }, undefined, guestId);
    return layer;
  }

  return {
    ensureDoc: (ref) => transaction(db, () => ensureDoc(resolve(ref))),
    ensurePdfAnnotationLayer: (itemId, attachmentId, deviceId, guestId) => ensurePdfAnnotationLayer(itemId, attachmentId, deviceId ?? null, guestId),
    copyDoc,
    importDoc,
    importUpdates,
    flushEvents: release,
    applyUpdate: (ref, update, deviceId, opts) => guarded(itemOf(ref), () => applyOne(resolve(ref), update, deviceId, opts?.source ?? null, opts?.origin, opts?.guest)),
    batchPush(ref, updates, deviceId) {
      const total = updates.reduce((sum, u) => sum + u.byteLength, 0);
      if (total > limits.batchBytes) {
        const itemId = itemOf(ref);
        audit('savesphere.doc-refused', 'denied', deviceId, { itemId, ...(typeof ref === 'string' ? {} : { docId: ref.docId }), reason: 'batch-too-large', bytes: total, limit: limits.batchBytes }, `${typeof ref === 'string' ? noteBodyDocId(itemId) : ref.docId}:batch`);
        throw new DocError('batch-too-large', 'The batch is larger than one push may be.', total, limits.batchBytes);
      }
      return guarded(itemOf(ref), () => {
        const d = resolve(ref);
        const results = updates.map((update) => applyOne(d, update, deviceId, null));
        return { results, lastSeq: load(d, false).seq };
      });
    },
    pullUpdates(ref, afterSeq, limit = DOC_PULL_LIMIT_DEFAULT) {
      return guarded(itemOf(ref), () => {
        const d = resolve(ref);
        const entry = load(d, true);
        const after = Number.isSafeInteger(afterSeq) && afterSeq > 0 ? afterSeq : 0;
        const size = Math.min(Math.max(Math.trunc(limit) || DOC_PULL_LIMIT_DEFAULT, 1), DOC_PULL_LIMIT_MAX);
        const rows = db.prepare('SELECT seq, update_bytes, origin, device_id, at FROM doc_updates WHERE doc_id = ? AND seq > ? ORDER BY seq LIMIT ?')
          .all(d.docId, after, size + 1) as Array<{ seq: number; update_bytes: Uint8Array; origin: UpdateOrigin; device_id: string | null; at: string }>;
        const updates: PulledUpdate[] = [];
        let bytes = 0;
        let hasMore = rows.length > size;
        for (const row of rows.slice(0, size)) {
          if (updates.length > 0 && bytes + row.update_bytes.byteLength > DOC_PULL_PAGE_BYTES) { hasMore = true; break; }
          bytes += row.update_bytes.byteLength;
          updates.push({ seq: row.seq, update: row.update_bytes, origin: row.origin, deviceId: row.device_id, at: row.at });
        }
        return { updates, lastSeq: entry.seq, hasMore };
      });
    },
    getState(ref) {
      return guarded(itemOf(ref), () => {
        const d = resolve(ref);
        load(d, true);
        const row = db.prepare('SELECT state, state_bytes, last_seq FROM doc_state WHERE doc_id = ?').get(d.docId) as { state: Uint8Array; state_bytes: number; last_seq: number };
        return { docId: d.docId, kind: d.kind, state: row.state, seq: row.last_seq, bytes: row.state_bytes };
      });
    },
    updateEffect: (ref, decoded) => guarded(itemOf(ref), () => effectOf(load(resolve(ref), false).doc, decoded)),
    stateVector: (ref) => guarded(itemOf(ref), () => Y.encodeStateVector(load(resolve(ref), true).doc)),
    diffSince: (ref, stateVector) => guarded(itemOf(ref), () => {
      const d = resolve(ref);
      try {
        return Y.encodeStateAsUpdate(load(d, false).doc, stateVector);
      } catch {
        throw new DocError('invalid-update', 'The state vector could not be read.');
      }
    }),
    createSnapshot(ref, kind, opts) {
      return guarded(itemOf(ref), () => {
        const d = resolve(ref);
        load(d, false);
        return insertSnapshot(d, kind, opts?.label ?? null);
      });
    },
    restoreSnapshot: (ref, snapshotId) => guarded(itemOf(ref), () => restoreSnapshot(resolve(ref), snapshotId)),
    snapshotIfIdle(at = now()) {
      const dirty = db.prepare('SELECT doc_id, item_id, last_edit_at FROM doc_state WHERE snapshotted_seq < last_seq AND last_edit_at IS NOT NULL ORDER BY last_edit_at').all() as Array<{ doc_id: string; item_id: string; last_edit_at: string }>;
      let taken = 0;
      for (const row of dirty) {
        const last = db.prepare("SELECT MAX(created_at) AS at FROM doc_snapshots WHERE doc_id = ? AND kind = 'idle'").get(row.doc_id) as { at: string | null };
        const due = shouldSnapshot({ dirty: true, lastEditAt: Date.parse(row.last_edit_at), lastSnapshotAt: last.at === null ? null : Date.parse(last.at), now: at });
        if (!due) continue;
        transaction(db, () => {
          const state = db.prepare('SELECT state, state_bytes, last_seq FROM doc_state WHERE doc_id = ?').get(row.doc_id) as { state: Uint8Array; state_bytes: number; last_seq: number };
          const actor = actorOf(row.doc_id);
          db.prepare("INSERT INTO doc_snapshots(id, doc_id, item_id, seq, state, bytes, kind, label, created_at, device_id, guest_id) VALUES(?, ?, ?, ?, ?, ?, 'idle', NULL, ?, ?, ?)")
            .run(newId(), row.doc_id, row.item_id, state.last_seq, state.state, state.state_bytes, iso(at), actor.device_id, actor.guest_id);
          db.prepare('UPDATE doc_state SET snapshotted_seq = ? WHERE doc_id = ?').run(state.last_seq, row.doc_id);
        });
        taken += 1;
      }
      return taken;
    },
    hubEdit<T>(ref: DocRef, edit: (doc: Y.Doc) => T): { result: T; seq: number | null } {
      return guarded(itemOf(ref), () => {
        const d = resolve(ref);
        const entry = load(d, false);
        const guestBefore = captureGuestWrite(db, d.docId, entry.doc, false);
        let emitted: Uint8Array | null = null;
        const capture = (update: Uint8Array): void => { emitted = emitted === null ? update : Y.mergeUpdates([emitted, update]); };
        entry.doc.on('update', capture);
        let result: T;
        try {
          result = edit(entry.doc);
        } finally {
          entry.doc.off('update', capture);
        }
        if (emitted === null) return { result, seq: null };
        const update: Uint8Array = emitted;
        if (update.byteLength > limits.updateBytes) {
          audit('savesphere.doc-refused', 'denied', null, detailOf(d, { reason: 'update-too-large', bytes: update.byteLength, limit: limits.updateBytes }), `${d.docId}:update`);
          throw new DocError('update-too-large', 'The change is larger than one update may be.', update.byteLength, limits.updateBytes);
        }
        const state = Y.encodeStateAsUpdate(entry.doc);
        if (state.byteLength > limits.stateBytes) {
          audit('savesphere.doc-refused', 'denied', null, detailOf(d, { reason: 'doc-too-large', bytes: state.byteLength, limit: limits.stateBytes }), `${d.docId}:state`);
          throw new DocError('doc-too-large', 'The change would make the note larger than a note may be.', state.byteLength, limits.stateBytes);
        }
        entry.seq = persist(d, update, state, 'hub-repair', null, now());
        // A Hub edit that rewrites guest text (a pinned link) keeps its mark.
        if (guestBefore !== null) recordGuestContent(db, { itemId: d.itemId, docId: d.docId, doc: entry.doc, capture: guestBefore, update });
        pendingEvents.push({ itemId: d.itemId, docId: d.docId, kind: d.kind, seq: entry.seq, update, origin: 'hub-repair', deviceId: null, guestId: null, source: null });
        return { result, seq: entry.seq };
      });
    },
    onApplied(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    materializer,
    annotations,
    canvasCards,
    limits,
    evict,
    dispose() {
      materializer.dispose();
      annotations.dispose();
      canvasCards.dispose();
      listeners.clear();
      for (const id of [...cache.keys()]) evictDoc(id);
    },
  };
}
