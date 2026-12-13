import type { DocKind } from '@dude-devtools/savesphere/doc-kinds';
import { docKindOfId, noteBodyDocId, canvasDocId } from '@dude-devtools/savesphere/doc-kinds';
import { isNoteLikeItemType, isVaultItemType } from '@dude-devtools/savesphere/item';
import type { SqlConnection } from '../storage/sql';
import { DOC_PUSH_BATCH_BYTES, DOC_STATE_CEILING_BYTES, DOC_UPDATE_CEILING_BYTES } from './constants';
import type { ReplicaContext } from './context';
import { inTransaction, isoNow, itemRow } from './context';
import { ReplicaError } from './types';
import type { DerivedData, DocRef, DocTarget, MaterializedDoc } from './types';

/**
 * Documents in the replica (PD-158, PD-161, PD-169). Android native code stores Yjs updates as OPAQUE bytes and never decodes one (the editor WebView applies them, PD-173):
 * - `doc_updates` is the Hub-numbered log (`seq` after `docs.base_seq`), `docs.snapshot` the Hub-supplied state at `base_seq` (a rebase replaces the log
 *   up to a snapshot) and `doc_pending` the local updates the Hub has not numbered yet (the document half of the outbox, in the order they were made).
 * - `materializeDoc` returns what the editor host applies, in order: snapshot, numbered log, then pending local updates. Applying an update twice is
 *   harmless, so the numbered copy of a pushed update re-entering through a pull needs no special case.
 * - Since 32-SS4 (Milestone 967, PD-218) a document has its own identity: every table is keyed by `doc_id` (`note-body:<itemId>`, `canvas:<itemId>`, `pdf-annotations:<attachmentId>:<sha256>`) and
 *   carries its `kind` and its owning `item_id`. Every function below takes a `DocTarget`: an item id string is the note-body alias (what every caller before 32-SS4 passes), an `{ itemId, docId }`
 *   addresses any document. Only a `note-body` has derived passages and links; a `canvas` or an annotation layer is opaque bytes the way a note body is, and never goes stale.
 * - Passages and wikilinks are computed by the WRITER and shipped with the update (a local edit) or supplied by the editor host after it applied remote
 *   updates (`replaceDerived`); `docs.derived_stale` says remote updates arrived that no one has re-derived yet.
 */

/** The document a caller addresses: an item id string is the note body of that item (the alias every pre-32-SS4 caller uses), `{ itemId, docId }` is any document. */
export function resolveDoc(target: DocTarget): DocRef {
  if (typeof target === 'string') return { itemId: target, docId: noteBodyDocId(target), kind: 'note-body' };
  const kind = docKindOfId(target.docId);
  if (kind === null) throw new ReplicaError('invalid', 'This is not a document id.');
  const expected: Record<Exclude<DocKind, 'pdf-annotations'>, string> = { 'note-body': noteBodyDocId(target.itemId), canvas: canvasDocId(target.itemId) };
  if (kind !== 'pdf-annotations' && target.docId !== expected[kind]) throw new ReplicaError('invalid', 'This document does not belong to that item.');
  return { itemId: target.itemId, docId: target.docId, kind };
}

/** The document's owner must be a live item of the kind that can hold it: a `note` for a note body, a `canvas` for a canvas, any replicated item for an annotation layer (it follows an attachment). */
async function requireOwner(c: SqlConnection, ref: DocRef): Promise<void> {
  const row = await itemRow(c, ref.itemId);
  if (row === null) throw new ReplicaError('unknown-item', 'This item is not on this device.');
  if (isVaultItemType(row.type)) throw new ReplicaError('not-a-note', 'A vault item has no document here.');
  if (ref.kind === 'note-body' && !isNoteLikeItemType(row.type)) throw new ReplicaError('not-a-note', 'Only a note has a document.');
  if (ref.kind === 'canvas' && row.type !== 'canvas') throw new ReplicaError('not-a-canvas', 'Only a canvas has a canvas document.');
}

async function ensureDoc(c: SqlConnection, ctx: ReplicaContext, ref: DocRef): Promise<void> {
  await c.run('INSERT OR IGNORE INTO docs(doc_id, item_id, kind, updated_at) VALUES(?, ?, ?, ?)', ref.docId, ref.itemId, ref.kind, isoNow(ctx));
}

export const DERIVED_LIMITS = { passages: 10_000, links: 10_000, passageChars: 64 * 1024 } as const;

export interface LocalUpdateResult {
  opId: string;
  localId: number;
  duplicate: boolean;
}

/** Stores one local update (bytes the editor host produced) and queues it for the next push; `derived` replaces the item's passages and links in the same transaction. */
export async function appendLocalUpdate(ctx: ReplicaContext, target: DocTarget, bytes: Uint8Array, options: { opId?: string; derived?: DerivedData } = {}): Promise<LocalUpdateResult> {
  const ref = resolveDoc(target);
  if (bytes.byteLength > DOC_UPDATE_CEILING_BYTES) throw new ReplicaError('update-too-large', 'One update is at most 256 KiB; split a large change into smaller transactions.');
  if (bytes.byteLength === 0) throw new ReplicaError('invalid', 'An update has bytes.');
  if (options.derived !== undefined && ref.kind !== 'note-body') throw new ReplicaError('invalid', 'Only a note body has passages and links.');
  const result = await inTransaction(ctx, async (c) => {
    await requireOwner(c, ref);
    const opId = options.opId ?? ctx.newId();
    const existing = await c.first<{ local_id: number }>('SELECT local_id FROM doc_pending WHERE op_id = ?', opId);
    if (existing !== null) return { opId, localId: existing.local_id, duplicate: true };
    await ensureDoc(c, ctx, ref);
    const next = (await c.first<{ n: number }>('SELECT COALESCE(MAX(local_id), 0) + 1 AS n FROM doc_pending WHERE doc_id = ?', ref.docId))?.n ?? 1;
    await c.run('INSERT INTO doc_pending(doc_id, item_id, kind, local_id, op_id, bytes, created_at) VALUES(?, ?, ?, ?, ?, ?, ?)', ref.docId, ref.itemId, ref.kind, next, opId, bytes, isoNow(ctx));
    await c.run('UPDATE docs SET updated_at = ? WHERE doc_id = ?', isoNow(ctx), ref.docId);
    if (options.derived !== undefined) await writeDerived(c, ctx, ref.itemId, options.derived);
    return { opId, localId: next, duplicate: false };
  });
  if (!result.duplicate) { ctx.emit({ kind: 'doc', itemId: ref.itemId, docId: ref.docId }); ctx.emit({ kind: 'outbox' }); }
  return result;
}

async function writeDerived(c: SqlConnection, ctx: ReplicaContext, itemId: string, derived: DerivedData): Promise<void> {
  if (derived.passages.length > DERIVED_LIMITS.passages || derived.links.length > DERIVED_LIMITS.links) throw new ReplicaError('limit', 'Too many passages or links for one document.');
  // Only the rows this device derived from the body: the Hub-fed derived passages (`origin = 'feed'`, Milestone 988) belong to the feed.
  await c.run("DELETE FROM passages WHERE item_id = ? AND origin = 'doc'", itemId);
  for (const p of derived.passages) {
    if (typeof p.text !== 'string' || p.text.length > DERIVED_LIMITS.passageChars || p.text.length === 0) continue;
    await c.run('INSERT INTO passages(item_id, block_id, kind, text) VALUES(?, ?, ?, ?)', itemId, p.blockId, p.kind, p.text);
  }
  await c.run('DELETE FROM links WHERE from_item_id = ? AND local_derived = 1', itemId);
  const at = isoNow(ctx);
  for (const l of derived.links) {
    await c.run(
      `INSERT OR REPLACE INTO links(link_id, kind, source, from_item_id, from_block_id, to_item_id, to_block_id, target_text, label, created_at, local_derived)
       VALUES(?, 'wikilink', 'wikilink', ?, ?, ?, ?, NULL, ?, ?, 1)`,
      `local:${itemId}:${l.blockId}:${l.targetItemId}:${l.targetBlockId ?? ''}`, itemId, l.blockId, l.targetItemId, l.targetBlockId ?? null, l.label ?? null, at,
    );
  }
  await c.run('UPDATE docs SET derived_stale = 0 WHERE doc_id = ?', noteBodyDocId(itemId));
}

/** The editor host re-derived the item's passages and links after applying remote updates (or opening the document). */
export async function replaceDerived(ctx: ReplicaContext, itemId: string, derived: DerivedData): Promise<void> {
  await inTransaction(ctx, async (c) => {
    await requireOwner(c, resolveDoc(itemId));
    await writeDerived(c, ctx, itemId, derived);
  });
  ctx.emit({ kind: 'doc', itemId, docId: noteBodyDocId(itemId) });
}

/** Notes whose body log moved since anyone derived their passages (only a `note-body` is ever stale). */
export async function staleDerivedDocs(c: SqlConnection): Promise<string[]> {
  return (await c.all<{ item_id: string }>("SELECT item_id FROM docs WHERE derived_stale = 1 AND kind = 'note-body' ORDER BY item_id")).map((r) => r.item_id);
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
export async function applyPulledUpdates(ctx: ReplicaContext, target: DocTarget, updates: readonly PulledUpdate[], hubLastSeq?: number): Promise<PullApplyResult> {
  const ref = resolveDoc(target);
  const result = await inTransaction(ctx, async (c) => {
    await requireOwner(c, ref);
    await ensureDoc(c, ctx, ref);
    const doc = (await c.first<{ last_seq: number }>('SELECT last_seq FROM docs WHERE doc_id = ?', ref.docId))!;
    let last = doc.last_seq;
    const out: PullApplyResult = { appended: 0, duplicates: 0, gap: false, tooLarge: false, lastSeq: last };
    for (const update of [...updates].sort((a, b) => a.seq - b.seq)) {
      if (update.seq <= last) { out.duplicates++; continue; }
      if (update.bytes.byteLength > DOC_UPDATE_CEILING_BYTES) { out.tooLarge = true; break; }
      if (update.seq !== last + 1) { out.gap = true; break; }
      await c.run('INSERT INTO doc_updates(doc_id, item_id, kind, seq, bytes) VALUES(?, ?, ?, ?, ?)', ref.docId, ref.itemId, ref.kind, update.seq, update.bytes);
      last = update.seq;
      out.appended++;
    }
    out.lastSeq = last;
    await c.run(
      `UPDATE docs SET last_seq = ?, remote_seq = MAX(remote_seq, ?), derived_stale = CASE WHEN ? > 0 AND kind = 'note-body' THEN 1 ELSE derived_stale END, last_error = NULL, updated_at = ? WHERE doc_id = ?`,
      last, Math.max(last, hubLastSeq ?? 0), out.appended, isoNow(ctx), ref.docId,
    );
    return out;
  });
  if (result.appended > 0) ctx.emit({ kind: 'doc', itemId: ref.itemId, docId: ref.docId });
  return result;
}

/**
 * The rebase: replaces the log up to `seq` with the Hub's snapshot. Updates after `seq` and every pending local update stay; a snapshot older than
 * the current base is refused. A snapshot beyond the stored log (this device was far behind) leaves an empty log based at `seq`.
 */
export async function applyDocSnapshot(ctx: ReplicaContext, target: DocTarget, bytes: Uint8Array, seq: number): Promise<void> {
  const ref = resolveDoc(target);
  if (bytes.byteLength > DOC_STATE_CEILING_BYTES) throw new ReplicaError('doc-too-large', 'A document state is at most 4 MiB.');
  await inTransaction(ctx, async (c) => {
    await requireOwner(c, ref);
    await ensureDoc(c, ctx, ref);
    const doc = (await c.first<{ base_seq: number }>('SELECT base_seq FROM docs WHERE doc_id = ?', ref.docId))!;
    if (seq < doc.base_seq) throw new ReplicaError('stale-snapshot', 'The snapshot is older than this device\'s base.');
    await c.run('DELETE FROM doc_updates WHERE doc_id = ? AND seq <= ?', ref.docId, seq);
    const lastKept = (await c.first<{ s: number | null }>('SELECT MAX(seq) AS s FROM doc_updates WHERE doc_id = ?', ref.docId))?.s ?? null;
    await c.run(`UPDATE docs SET base_seq = ?, snapshot = ?, last_seq = ?, remote_seq = MAX(remote_seq, ?), derived_stale = CASE WHEN kind = 'note-body' THEN 1 ELSE derived_stale END, last_error = NULL, updated_at = ? WHERE doc_id = ?`,
      seq, bytes, Math.max(seq, lastKept ?? 0), seq, isoNow(ctx), ref.docId);
  });
  ctx.emit({ kind: 'doc', itemId: ref.itemId, docId: ref.docId });
}

export async function materializeDoc(ctx: ReplicaContext, target: DocTarget): Promise<MaterializedDoc | null> {
  const ref = resolveDoc(target);
  return inTransaction(ctx, async (c) => {
    const doc = await c.first<{ base_seq: number; snapshot: Uint8Array | null; last_seq: number }>('SELECT base_seq, snapshot, last_seq FROM docs WHERE doc_id = ?', ref.docId);
    if (doc === null) return null;
    return {
      itemId: ref.itemId,
      docId: ref.docId,
      kind: ref.kind,
      snapshot: doc.snapshot,
      updates: await c.all<{ seq: number; bytes: Uint8Array }>('SELECT seq, bytes FROM doc_updates WHERE doc_id = ? ORDER BY seq', ref.docId),
      pending: (await c.all<{ op_id: string; bytes: Uint8Array }>('SELECT op_id, bytes FROM doc_pending WHERE doc_id = ? ORDER BY local_id', ref.docId)).map((r) => ({ opId: r.op_id, bytes: r.bytes })),
      baseSeq: doc.base_seq,
      lastSeq: doc.last_seq,
    };
  });
}

// ---- The document half of the outbox ----------------------------------------------------------------------------------------------------------

/** Documents with local updates waiting for a push, oldest edit first. */
export async function docsWithPendingUpdates(c: SqlConnection): Promise<DocRef[]> {
  return (await c.all<{ doc_id: string; item_id: string; kind: DocKind }>("SELECT doc_id, item_id, kind FROM doc_pending WHERE state = 'pending' GROUP BY doc_id ORDER BY MIN(created_at), doc_id"))
    .map((r) => ({ docId: r.doc_id, itemId: r.item_id, kind: r.kind }));
}

/** Claims the oldest pending updates of one document for a push: at most one 512 KiB batch (always at least one) and 128 updates. */
export async function claimDocUpdates(ctx: ReplicaContext, target: DocTarget, maxBytes = DOC_PUSH_BATCH_BYTES): Promise<Array<{ opId: string; bytes: Uint8Array }>> {
  const ref = resolveDoc(target);
  return inTransaction(ctx, async (c) => {
    const rows = await c.all<{ op_id: string; bytes: Uint8Array }>("SELECT op_id, bytes FROM doc_pending WHERE doc_id = ? AND state = 'pending' ORDER BY local_id LIMIT 128", ref.docId);
    const batch: Array<{ opId: string; bytes: Uint8Array }> = [];
    let total = 0;
    for (const r of rows) {
      if (batch.length > 0 && total + r.bytes.byteLength > maxBytes) break;
      batch.push({ opId: r.op_id, bytes: r.bytes });
      total += r.bytes.byteLength;
    }
    for (const b of batch) await c.run("UPDATE doc_pending SET state = 'inflight' WHERE op_id = ?", b.opId);
    return batch;
  });
}

export async function releaseDocUpdates(ctx: ReplicaContext, opIds: readonly string[]): Promise<void> {
  await inTransaction(ctx, async (c) => {
    for (const id of opIds) await c.run("UPDATE doc_pending SET state = 'pending' WHERE op_id = ? AND state = 'inflight'", id);
  });
}

/** The Hub numbered these updates: they leave the outbox (their numbered copies come back through a pull) and the document's remote number rises. */
export async function ackDocUpdates(ctx: ReplicaContext, target: DocTarget, opIds: readonly string[], hubLastSeq: number): Promise<void> {
  const ref = resolveDoc(target);
  await inTransaction(ctx, async (c) => {
    for (const id of opIds) await c.run('DELETE FROM doc_pending WHERE op_id = ? AND doc_id = ?', id, ref.docId);
    await c.run('UPDATE docs SET remote_seq = MAX(remote_seq, ?), last_error = NULL WHERE doc_id = ?', hubLastSeq, ref.docId);
  });
  ctx.emit({ kind: 'outbox' });
}

/** The Hub refused these updates for good (too large, undecodable): they stay as `failed` (still part of what the editor shows) and are never resent. */
export async function failDocUpdates(ctx: ReplicaContext, target: DocTarget, opIds: readonly string[], reason: string): Promise<void> {
  const ref = resolveDoc(target);
  await inTransaction(ctx, async (c) => {
    for (const id of opIds) await c.run("UPDATE doc_pending SET state = 'failed', reason = ? WHERE op_id = ? AND doc_id = ?", reason.slice(0, 120), id, ref.docId);
    await c.run('UPDATE docs SET last_error = ? WHERE doc_id = ?', reason.slice(0, 120), ref.docId);
  });
  ctx.emit({ kind: 'outbox' });
}

export async function setDocError(c: SqlConnection, target: DocTarget, message: string | null): Promise<void> {
  await c.run('UPDATE docs SET last_error = ? WHERE doc_id = ?', message === null ? null : message.slice(0, 200), resolveDoc(target).docId);
}

// ---- What the driver should pull ----------------------------------------------------------------------------------------------------------------

export interface DocPullPlan {
  /** Documents the Hub has numbered updates for that this device lacks: pull after `afterSeq`. */
  pull: Array<DocRef & { afterSeq: number }>;
  /** Notes and canvases with no document row at all: fetch the Hub's state once. (An annotation layer is learned from its feed row: nothing here names one before the Hub does.) */
  snapshot: DocRef[];
}

export async function planDocPulls(c: SqlConnection, limit = 200): Promise<DocPullPlan> {
  const pull = (await c.all<{ doc_id: string; item_id: string; kind: DocKind; last_seq: number }>(
    "SELECT d.doc_id, d.item_id, d.kind, d.last_seq FROM docs d JOIN items i ON i.item_id = d.item_id WHERE d.remote_seq > d.last_seq AND i.sync_state != 'pending' ORDER BY d.updated_at, d.doc_id LIMIT ?",
    limit,
  )).map((r) => ({ docId: r.doc_id, itemId: r.item_id, kind: r.kind, afterSeq: r.last_seq }));
  const snapshot = (await c.all<{ item_id: string; type: string }>(
    `SELECT i.item_id, i.type FROM items i LEFT JOIN docs d ON d.item_id = i.item_id AND d.kind = CASE i.type WHEN 'canvas' THEN 'canvas' ELSE 'note-body' END
      WHERE i.type IN ('note', 'task', 'journal', 'flashcard', 'person', 'event', 'canvas') AND i.sync_state = 'synced' AND d.doc_id IS NULL ORDER BY i.created_at, i.item_id LIMIT ?`,
    limit,
  )).map((r): DocRef => (r.type === 'canvas' ? { itemId: r.item_id, docId: canvasDocId(r.item_id), kind: 'canvas' } : { itemId: r.item_id, docId: noteBodyDocId(r.item_id), kind: 'note-body' }));
  return { pull, snapshot };
}
