import { allRows, getRow, transaction } from '@dude-devtools/sqlite-store';
import { canvasDocId, docKindOfId, isVaultItemType, noteBodyDocId } from '@dude-devtools/savesphere';
import type { DocKind } from '@dude-devtools/savesphere';
import { DOC_PUSH_BATCH_BYTES, DOC_STATE_CEILING_BYTES, DOC_UPDATE_CEILING_BYTES } from './ceilings.js';
import type { ReplicaContext } from './replica-context.js';
import { hasNoteBody, isoNow, itemRow } from './replica-context.js';
import { ReplicaError } from './replica-types.js';
import type { DerivedData, MaterializedDoc } from './replica-types.js';

/**
 * Documents in the replica (PD-158, PD-161, PD-169). The Agent stores Yjs updates as OPAQUE bytes and never decodes one:
 * - `doc_updates` is the Hub-numbered log (`seq` after `docs.base_seq`), `docs.snapshot` the Hub-supplied state at `base_seq` (a rebase replaces the log
 *   up to a snapshot) and `doc_pending` the local updates the Hub has not numbered yet (the document half of the outbox, in the order they were made).
 * - `materializeDoc` returns what the renderer applies, in order: snapshot, numbered log, then pending local updates. Applying an update twice is
 *   harmless, so the numbered copy of a pushed update re-entering through a pull needs no special case.
 * - A document has its own identity (PD-218, Milestone 967): `doc_id` and a closed `kind` (`note-body`, `canvas`, `pdf-annotations`). EVERY function here takes a document
 *   REFERENCE: a bare item id is the stable alias of that item's `note-body` (every item-keyed caller keeps working), a string with a colon is a `doc_id`. `docs.item_id` is the owning
 *   item; it is NULL only for a `pdf-annotations` document whose attachment has not reached this replica yet (the owner is found through the attachment, lazily).
 * - Passages and wikilinks are computed by the WRITER and shipped with the update (a local edit) or supplied by the renderer after it applied remote
 *   updates (`replaceDerived`); `docs.derived_stale` says remote updates arrived that no one has re-derived yet.
 */

/** A resolved document reference. `itemId` is the owning item (null only for a `pdf-annotations` layer whose attachment is not on this device yet). */
export interface DocAddress {
  docId: string;
  kind: DocKind;
  itemId: string | null;
}

/** The owner of a `pdf-annotations` document: the item its attachment belongs to, or null while the attachment is unknown here. */
function pdfOwner(ctx: ReplicaContext, docId: string): string | null {
  const attachmentId = docId.split(':')[1] ?? '';
  return getRow<{ item_id: string }>(ctx.db.prepare('SELECT item_id FROM attachments WHERE attachment_id = ?'), attachmentId)?.item_id ?? null;
}

/** Item id of a `note-body` / `canvas` doc id (`<kind>:<itemId>`), the attachment-derived owner of a `pdf-annotations` one. */
export function addressOfDocId(ctx: ReplicaContext, docId: string): DocAddress | null {
  const kind = docKindOfId(docId);
  if (kind === null) return null;
  return { docId, kind, itemId: kind === 'pdf-annotations' ? pdfOwner(ctx, docId) : docId.slice(docId.indexOf(':') + 1) };
}

/** A reference is an item id (the `note-body` alias) or a `doc_id` (it has a colon; item ids never do). */
export function resolveDoc(ctx: ReplicaContext, ref: string): DocAddress {
  if (!ref.includes(':')) return { docId: noteBodyDocId(ref), kind: 'note-body', itemId: ref };
  const address = addressOfDocId(ctx, ref);
  if (address === null) throw new ReplicaError('invalid', 'This is not a document id.');
  return address;
}

/** Refuses a document whose owner this device does not hold or whose kind does not fit the owner; returns the owner. */
function requireDoc(ctx: ReplicaContext, address: DocAddress): string {
  const itemId = address.itemId ?? pdfOwner(ctx, address.docId);
  if (itemId === null) throw new ReplicaError('unknown-item', 'This document\'s item is not on this device.');
  const row = itemRow(ctx.db, itemId);
  if (row === undefined) throw new ReplicaError('unknown-item', 'This item is not on this device.');
  if (isVaultItemType(row.type)) throw new ReplicaError('vault-type', 'A vault item has no document on a replica.');
  if (address.kind === 'note-body' && !hasNoteBody(row.type)) throw new ReplicaError('not-a-note', 'Only a note, a bookmark or a task, journal, flashcard, person or event has a document.');
  if (address.kind === 'canvas' && row.type !== 'canvas') throw new ReplicaError('not-a-note', 'Only a canvas has a canvas document.');
  return itemId;
}

function ensureDoc(ctx: ReplicaContext, address: DocAddress, itemId: string): void {
  ctx.db.prepare('INSERT OR IGNORE INTO docs(doc_id, item_id, kind, updated_at) VALUES(?, ?, ?, ?)').run(address.docId, itemId, address.kind, isoNow(ctx));
  // A layer that arrived through the feed before its attachment now has an owner.
  ctx.db.prepare('UPDATE docs SET item_id = ? WHERE doc_id = ? AND item_id IS NULL').run(itemId, address.docId);
}

export const DERIVED_LIMITS = { passages: 10_000, links: 10_000, passageChars: 64 * 1024 } as const;

export interface LocalUpdateResult {
  opId: string;
  localId: number;
  duplicate: boolean;
}

/**
 * Stores one local update (bytes the renderer produced) and queues it for the next push; `derived` replaces the item's passages and links in the same transaction.
 * A `note-body` derives passages and links; a `canvas` (Milestone 994) derives passages only (see `writeDerived`). The Hub materializes no `pdf-annotations` passages from the renderer, so `derived`
 * for that kind is refused.
 */
export function appendLocalUpdate(ctx: ReplicaContext, ref: string, bytes: Uint8Array, options: { opId?: string; derived?: DerivedData } = {}): LocalUpdateResult {
  const { db } = ctx;
  const address = resolveDoc(ctx, ref);
  const itemId = requireDoc(ctx, address);
  if (options.derived !== undefined) checkDerivedKind(address, options.derived);
  if (bytes.byteLength > DOC_UPDATE_CEILING_BYTES) throw new ReplicaError('update-too-large', 'One update is at most 256 KiB; split a large change into smaller transactions.');
  if (bytes.byteLength === 0) throw new ReplicaError('invalid', 'An update has bytes.');
  const opId = options.opId ?? ctx.newId();
  const existing = getRow<{ local_id: number }>(db.prepare('SELECT local_id FROM doc_pending WHERE op_id = ?'), opId);
  if (existing !== undefined) return { opId, localId: existing.local_id, duplicate: true };
  const localId = transaction(db, () => {
    ensureDoc(ctx, address, itemId);
    const next = getRow<{ n: number }>(db.prepare('SELECT COALESCE(MAX(local_id), 0) + 1 AS n FROM doc_pending WHERE doc_id = ?'), address.docId)?.n ?? 1;
    db.prepare('INSERT INTO doc_pending(doc_id, item_id, local_id, op_id, bytes, created_at) VALUES(?, ?, ?, ?, ?, ?)').run(address.docId, itemId, next, opId, bytes, isoNow(ctx));
    db.prepare('UPDATE docs SET updated_at = ? WHERE doc_id = ?').run(isoNow(ctx), address.docId);
    if (options.derived !== undefined) writeDerived(ctx, itemId, address.docId, options.derived);
    return next;
  });
  ctx.emit({ kind: 'doc', itemId, docId: address.docId });
  ctx.emit({ kind: 'outbox' });
  return { opId, localId, duplicate: false };
}

/** The kinds whose passages this device derives from the document itself: a note body (passages and links) and a canvas (passages only). */
function checkDerivedKind(address: DocAddress, derived: DerivedData): void {
  if (address.kind !== 'note-body' && address.kind !== 'canvas') throw new ReplicaError('invalid', 'Only a note body or a canvas has derived passages.');
  // A canvas has no wikilinks: the Hub materializes none for it, and its cards link by item through the Hub's link rows, so a replica never invents local links for one.
  if (address.kind === 'canvas' && derived.links.length > 0) throw new ReplicaError('invalid', 'A canvas has derived passages only, no links.');
}

function writeDerived(ctx: ReplicaContext, itemId: string, docId: string, derived: DerivedData): void {
  const { db } = ctx;
  if (derived.passages.length > DERIVED_LIMITS.passages || derived.links.length > DERIVED_LIMITS.links) throw new ReplicaError('limit', 'Too many passages or links for one document.');
  // Only the rows this device derived from the document: the Hub-fed derived passages (`origin = 'feed'`, Milestone 988) belong to the feed. A canvas has no note body, so for it every `doc`
  // row of the item is the canvas's own (a note body and a canvas never share an item: the kind follows the item type).
  db.prepare("DELETE FROM passages WHERE item_id = ? AND origin = 'doc'").run(itemId);
  const insert = db.prepare('INSERT INTO passages(item_id, block_id, kind, text) VALUES(?, ?, ?, ?)');
  for (const p of derived.passages) {
    if (typeof p.text !== 'string' || p.text.length > DERIVED_LIMITS.passageChars || p.text.length === 0) continue;
    insert.run(itemId, p.blockId, p.kind, p.text);
  }
  db.prepare('DELETE FROM links WHERE from_item_id = ? AND local_derived = 1').run(itemId);
  const link = db.prepare(
    `INSERT OR REPLACE INTO links(link_id, kind, source, from_item_id, from_block_id, to_item_id, to_block_id, target_text, label, created_at, local_derived)
     VALUES(?, 'wikilink', 'wikilink', ?, ?, ?, ?, NULL, ?, ?, 1)`,
  );
  const at = isoNow(ctx);
  for (const l of derived.links) link.run(`local:${itemId}:${l.blockId}:${l.targetItemId}:${l.targetBlockId ?? ''}`, itemId, l.blockId, l.targetItemId, l.targetBlockId ?? null, l.label ?? null, at);
  db.prepare('UPDATE docs SET derived_stale = 0 WHERE doc_id = ?').run(docId);
}

/** The renderer re-derived the item's passages (and, for a note body, links) after applying remote updates (or opening the document). Note bodies and canvases. */
export function replaceDerived(ctx: ReplicaContext, ref: string, derived: DerivedData): void {
  const address = resolveDoc(ctx, ref);
  checkDerivedKind(address, derived);
  const itemId = requireDoc(ctx, address);
  transaction(ctx.db, () => writeDerived(ctx, itemId, address.docId, derived));
  ctx.emit({ kind: 'doc', itemId, docId: address.docId });
}

/**
 * Documents whose log moved since anyone derived their passages: a note body by its item id (the stable alias, unchanged) and a canvas by its `doc_id` (`canvas:<itemId>`, Milestone 994), which
 * the renderer hands back as the `docId` of `setDerived`. Only these two kinds have passages derived on a replica.
 */
export function staleDerivedDocs(ctx: ReplicaContext): string[] {
  return allRows<{ doc_id: string; item_id: string; kind: DocKind }>(
    ctx.db.prepare("SELECT doc_id, item_id, kind FROM docs WHERE derived_stale = 1 AND kind IN ('note-body', 'canvas') AND item_id IS NOT NULL ORDER BY kind, item_id"),
  ).map((r) => (r.kind === 'canvas' ? r.doc_id : r.item_id));
}

export interface PulledUpdate {
  seq: number;
  bytes: Uint8Array;
}
export interface PullApplyResult {
  appended: number;
  duplicates: number;
  /** The first update skipped ahead of the log: pull from `lastSeq` again, or rebase onto the Hub's snapshot. */
  gap: boolean;
  tooLarge: boolean;
  lastSeq: number;
}

/** Stores Hub-numbered updates in order. A repeat is ignored; a skipped number stops the batch as a gap. */
export function applyPulledUpdates(ctx: ReplicaContext, ref: string, updates: readonly PulledUpdate[], hubLastSeq?: number): PullApplyResult {
  const { db } = ctx;
  const address = resolveDoc(ctx, ref);
  const itemId = requireDoc(ctx, address);
  const result = transaction(db, () => {
    ensureDoc(ctx, address, itemId);
    const doc = getRow<{ last_seq: number }>(db.prepare('SELECT last_seq FROM docs WHERE doc_id = ?'), address.docId)!;
    let last = doc.last_seq;
    const out: PullApplyResult = { appended: 0, duplicates: 0, gap: false, tooLarge: false, lastSeq: last };
    const insert = db.prepare('INSERT INTO doc_updates(doc_id, item_id, seq, bytes) VALUES(?, ?, ?, ?)');
    for (const update of [...updates].sort((a, b) => a.seq - b.seq)) {
      if (update.seq <= last) { out.duplicates++; continue; }
      if (update.bytes.byteLength > DOC_UPDATE_CEILING_BYTES) { out.tooLarge = true; break; }
      if (update.seq !== last + 1) { out.gap = true; break; }
      insert.run(address.docId, itemId, update.seq, update.bytes);
      last = update.seq;
      out.appended++;
    }
    out.lastSeq = last;
    // Only a note body and a canvas have passages to re-derive.
    db.prepare(
      `UPDATE docs SET last_seq = ?, remote_seq = MAX(remote_seq, ?), derived_stale = CASE WHEN ? > 0 AND kind IN ('note-body', 'canvas') THEN 1 ELSE derived_stale END, last_error = NULL, updated_at = ? WHERE doc_id = ?`,
    ).run(last, Math.max(last, hubLastSeq ?? 0), out.appended, isoNow(ctx), address.docId);
    return out;
  });
  if (result.appended > 0) ctx.emit({ kind: 'doc', itemId, docId: address.docId });
  return result;
}

/**
 * The rebase: replaces the log up to `seq` with the Hub's snapshot. Updates after `seq` and every pending local update stay; a snapshot older than
 * the current base is refused. A snapshot beyond the stored log (this device was far behind) leaves an empty log based at `seq`.
 */
export function applyDocSnapshot(ctx: ReplicaContext, ref: string, bytes: Uint8Array, seq: number): void {
  const { db } = ctx;
  const address = resolveDoc(ctx, ref);
  const itemId = requireDoc(ctx, address);
  if (bytes.byteLength > DOC_STATE_CEILING_BYTES) throw new ReplicaError('doc-too-large', 'A document state is at most 4 MiB.');
  transaction(db, () => {
    ensureDoc(ctx, address, itemId);
    const doc = getRow<{ base_seq: number; snapshot: Uint8Array | null }>(db.prepare('SELECT base_seq, snapshot FROM docs WHERE doc_id = ?'), address.docId)!;
    if (seq < doc.base_seq) throw new ReplicaError('stale-snapshot', 'The snapshot is older than this device\'s base.');
    db.prepare('DELETE FROM doc_updates WHERE doc_id = ? AND seq <= ?').run(address.docId, seq);
    const lastKept = getRow<{ s: number | null }>(db.prepare('SELECT MAX(seq) AS s FROM doc_updates WHERE doc_id = ?'), address.docId)?.s ?? null;
    db.prepare('UPDATE docs SET base_seq = ?, snapshot = ?, last_seq = ?, remote_seq = MAX(remote_seq, ?), derived_stale = CASE WHEN kind IN (\'note-body\', \'canvas\') THEN 1 ELSE derived_stale END, last_error = NULL, updated_at = ? WHERE doc_id = ?')
      .run(seq, bytes, Math.max(seq, lastKept ?? 0), seq, isoNow(ctx), address.docId);
  });
  ctx.emit({ kind: 'doc', itemId, docId: address.docId });
}

export function materializeDoc(ctx: ReplicaContext, ref: string): MaterializedDoc | null {
  const { db } = ctx;
  const address = resolveDoc(ctx, ref);
  const doc = getRow<{ item_id: string | null; kind: DocKind; base_seq: number; snapshot: Uint8Array | null; last_seq: number }>(
    db.prepare('SELECT item_id, kind, base_seq, snapshot, last_seq FROM docs WHERE doc_id = ?'), address.docId,
  );
  if (doc === undefined) return null;
  return {
    itemId: doc.item_id ?? address.itemId ?? '',
    docId: address.docId,
    kind: doc.kind,
    snapshot: doc.snapshot,
    updates: allRows<{ seq: number; bytes: Uint8Array }>(db.prepare('SELECT seq, bytes FROM doc_updates WHERE doc_id = ? ORDER BY seq'), address.docId),
    pending: allRows<{ op_id: string; bytes: Uint8Array }>(db.prepare('SELECT op_id, bytes FROM doc_pending WHERE doc_id = ? ORDER BY local_id'), address.docId).map((r) => ({ opId: r.op_id, bytes: r.bytes })),
    baseSeq: doc.base_seq,
    lastSeq: doc.last_seq,
  };
}

// ---- The document half of the outbox ----------------------------------------------------------------------------------------------------------

/** A document as the sync driver addresses it on the Hub: the owning item (the route's `:id`) and the `doc_id` (sent as `docId` unless the kind is `note-body`). */
export interface DocPointer {
  itemId: string;
  docId: string;
  kind: DocKind;
}

/** Documents with local updates waiting for a push, oldest edit first. */
export function docsWithPending(ctx: ReplicaContext): DocPointer[] {
  return allRows<{ doc_id: string; item_id: string; kind: DocKind }>(
    ctx.db.prepare(
      `SELECT p.doc_id, p.item_id, d.kind FROM doc_pending p JOIN docs d ON d.doc_id = p.doc_id WHERE p.state = 'pending' GROUP BY p.doc_id ORDER BY MIN(p.created_at), p.doc_id`,
    ),
  ).map((r) => ({ itemId: r.item_id, docId: r.doc_id, kind: r.kind }));
}

/** Items with local updates waiting for a push (every kind), oldest edit first, each once. */
export function itemsWithPendingDocs(ctx: ReplicaContext): string[] {
  return [...new Set(docsWithPending(ctx).map((d) => d.itemId))];
}

/** Claims the oldest pending updates of one document for a push: at most one 512 KiB batch (always at least one) and 128 updates. */
export function claimDocUpdates(ctx: ReplicaContext, ref: string, maxBytes = DOC_PUSH_BATCH_BYTES): Array<{ opId: string; bytes: Uint8Array }> {
  const { db } = ctx;
  const { docId } = resolveDoc(ctx, ref);
  return transaction(db, () => {
    const rows = allRows<{ op_id: string; bytes: Uint8Array }>(db.prepare("SELECT op_id, bytes FROM doc_pending WHERE doc_id = ? AND state = 'pending' ORDER BY local_id LIMIT 128"), docId);
    const batch: Array<{ opId: string; bytes: Uint8Array }> = [];
    let total = 0;
    for (const r of rows) {
      if (batch.length > 0 && total + r.bytes.byteLength > maxBytes) break;
      batch.push({ opId: r.op_id, bytes: r.bytes });
      total += r.bytes.byteLength;
    }
    const mark = db.prepare("UPDATE doc_pending SET state = 'inflight' WHERE op_id = ?");
    for (const b of batch) mark.run(b.opId);
    return batch;
  });
}

export function releaseDocUpdates(ctx: ReplicaContext, opIds: readonly string[]): void {
  const stmt = ctx.db.prepare("UPDATE doc_pending SET state = 'pending' WHERE op_id = ? AND state = 'inflight'");
  for (const id of opIds) stmt.run(id);
}

/** The Hub numbered these updates: they leave the outbox (their numbered copies come back through a pull) and the document's remote number rises. */
export function ackDocUpdates(ctx: ReplicaContext, ref: string, opIds: readonly string[], hubLastSeq: number): void {
  const { db } = ctx;
  const { docId } = resolveDoc(ctx, ref);
  transaction(db, () => {
    const del = db.prepare('DELETE FROM doc_pending WHERE op_id = ? AND doc_id = ?');
    for (const id of opIds) del.run(id, docId);
    db.prepare('UPDATE docs SET remote_seq = MAX(remote_seq, ?), last_error = NULL WHERE doc_id = ?').run(hubLastSeq, docId);
  });
  ctx.emit({ kind: 'outbox' });
}

/** The Hub refused these updates for good (too large, undecodable): they stay as `failed` (still part of what the renderer shows) and are never resent. */
export function failDocUpdates(ctx: ReplicaContext, ref: string, opIds: readonly string[], reason: string): void {
  const { db } = ctx;
  const { docId } = resolveDoc(ctx, ref);
  const stmt = db.prepare("UPDATE doc_pending SET state = 'failed', reason = ? WHERE op_id = ? AND doc_id = ?");
  for (const id of opIds) stmt.run(reason.slice(0, 120), id, docId);
  db.prepare('UPDATE docs SET last_error = ? WHERE doc_id = ?').run(reason.slice(0, 120), docId);
  ctx.emit({ kind: 'outbox' });
}

export function setDocError(ctx: ReplicaContext, ref: string, message: string | null): void {
  const { docId } = resolveDoc(ctx, ref);
  ctx.db.prepare('UPDATE docs SET last_error = ? WHERE doc_id = ?').run(message === null ? null : message.slice(0, 200), docId);
}

// ---- What the driver should pull ----------------------------------------------------------------------------------------------------------------

export interface DocPullPlan {
  /** Documents the Hub has numbered updates for that this device lacks: pull after `afterSeq`. */
  pull: Array<DocPointer & { afterSeq: number }>;
  /** Documents that should exist here (a note, bookmark or canvas) and have no row at all: fetch the Hub's state once. */
  snapshot: DocPointer[];
}

/**
 * A `pdf-annotations` document that arrived through the feed before its attachment has no owner yet; once the attachment is here it gets one. Called by the plan, so an
 * unresolved layer costs one indexed lookup a run and never blocks the others.
 */
function resolvePdfOwners(ctx: ReplicaContext): void {
  ctx.db.prepare(
    `UPDATE docs SET item_id = (SELECT a.item_id FROM attachments a WHERE a.attachment_id = substr(docs.doc_id, 17, instr(substr(docs.doc_id, 17), ':') - 1))
     WHERE item_id IS NULL AND kind = 'pdf-annotations'
       AND EXISTS (SELECT 1 FROM attachments a WHERE a.attachment_id = substr(docs.doc_id, 17, instr(substr(docs.doc_id, 17), ':') - 1))`,
  ).run();
}

export function planDocPulls(ctx: ReplicaContext, limit = 200): DocPullPlan {
  const { db } = ctx;
  resolvePdfOwners(ctx);
  const pull = allRows<{ doc_id: string; item_id: string; kind: DocKind; last_seq: number }>(
    db.prepare(
      `SELECT d.doc_id, d.item_id, d.kind, d.last_seq FROM docs d JOIN items i ON i.item_id = d.item_id
       WHERE d.remote_seq > d.last_seq AND i.sync_state != 'pending' ORDER BY d.updated_at, d.doc_id LIMIT ?`,
    ),
    limit,
  ).map((r) => ({ itemId: r.item_id, docId: r.doc_id, kind: r.kind, afterSeq: r.last_seq }));
  const snapshot = allRows<{ item_id: string; type: string }>(
    db.prepare(
      `SELECT i.item_id, i.type FROM items i
       LEFT JOIN docs d ON d.item_id = i.item_id AND d.kind = CASE i.type WHEN 'canvas' THEN 'canvas' ELSE 'note-body' END
       WHERE i.type IN ('note', 'bookmark', 'canvas', 'task', 'journal', 'flashcard', 'person', 'event') AND i.sync_state = 'synced' AND d.doc_id IS NULL ORDER BY i.created_at, i.item_id LIMIT ?`,
    ),
    limit,
  ).map((r) => (r.type === 'canvas'
    ? { itemId: r.item_id, docId: canvasDocId(r.item_id), kind: 'canvas' as const }
    : { itemId: r.item_id, docId: noteBodyDocId(r.item_id), kind: 'note-body' as const }));
  return { pull, snapshot };
}
