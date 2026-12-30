import type { SaveSphereItemPatch, SaveSphereMetadataOp, SaveSphereReplicaOp, SaveSphereReplicaOpEnvelope } from '@dude-devtools/contracts/hub';
import { SAVESPHERE_REPLICA_OPS_BODY_LIMIT, SAVESPHERE_REPLICA_OPS_MAX } from '@dude-devtools/contracts/hub';
import { allRows, getRow, transaction } from '@dude-devtools/sqlite-store';
import { COLLECTIONS_PER_ITEM_MAX, TAGS_PER_ITEM_MAX, TITLE_MAX_LENGTH, canvasDocId, isVaultItemType, normalizeTagName } from '@dude-devtools/savesphere';
import type { ReplicaContext } from './replica-context.js';
import { hasLiveItemOps, isoNow, itemRow, readItem } from './replica-context.js';
import { decodeBase, encodeBase } from './replica-base.js';
import { checkInboxPatch, hasInboxFields, planInbox } from './replica-inbox.js';
import { removeItem } from './replica-feed.js';
import { isOwnerOpType, reconcileOwnerApplied, reconcileOwnerRejected, waitsForDocUpdates } from './replica-owner-ops.js';
import { isStructureOpType, reconcileApplied, reconcileRejected } from './replica-structure-reconcile.js';
import { ReplicaError } from './replica-types.js';
import type { OpResultInput, OpState, OutboxSummary, ReplicaItem, ReplicaOp } from './replica-types.js';

/**
 * Metadata edits and the outbox (PD-158, PD-159). A local edit commits an OPTIMISTIC row and its operation in one transaction; the operation
 * carries `basedOnRevision` (the Hub revision the row was last confirmed at) and, for an update, `base` (the Hub-confirmed metadata), so the Hub's
 * `merge3` can keep a removal. Lifecycle of an operation: `pending` -> `inflight` (claimed for a push; an interrupted claim is released again,
 * safely, because `opId` is the idempotency key) -> `acked` (applied, merged, unchanged or duplicate), `conflict` (the Hub settled it with a
 * `conflict-of` copy, or the item was deleted elsewhere and keeps the edit in the trash: PD-159 says nothing is lost, and the owner reviews it) or
 * `rejected` (a service rule refused it: nothing was written; the record stays until dismissed). The Hub's final truth for the row arrives through
 * the feed.
 */

const OP_LIMIT_BYTES = Math.floor(SAVESPHERE_REPLICA_OPS_BODY_LIMIT * 0.75);
const ACKED_KEEP = 100;

interface OpRow {
  op_id: string; ord: number; op_type: string; item_id: string | null; envelope: string; state: OpState; status: string | null; conflict_copy_id: string | null;
  deleted_edit: number; applied_seq: number | null; reason: string | null; message: string | null; created_at: string; updated_at: string;
}

const toOp = (r: OpRow): ReplicaOp => ({
  opId: r.op_id, order: r.ord, type: r.op_type, itemId: r.item_id, envelope: JSON.parse(r.envelope) as SaveSphereReplicaOpEnvelope, state: r.state, status: r.status,
  conflictCopyId: r.conflict_copy_id, deletedEdit: r.deleted_edit === 1, appliedSeq: r.applied_seq, reason: r.reason, message: r.message, createdAt: r.created_at, updatedAt: r.updated_at,
});

const invalid = (message: string): ReplicaError => new ReplicaError('invalid', message);

/** Appends an operation to the outbox (a metadata operation or, from Milestone 1021, a structure operation). Used inside the caller's transaction. */
export function enqueue(ctx: ReplicaContext, op: SaveSphereReplicaOp, itemId: string | null): string {
  const { db } = ctx;
  const next = (getRow<{ n: number }>(db.prepare('SELECT COALESCE(MAX(ord), 0) + 1 AS n FROM outbox_ops'))?.n) ?? 1;
  const opId = ctx.newId();
  const at = isoNow(ctx);
  const envelope: SaveSphereReplicaOpEnvelope = { opId, at, op };
  db.prepare('INSERT INTO outbox_ops(op_id, ord, op_type, item_id, envelope, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?)').run(opId, next, op.type, itemId, JSON.stringify(envelope), at, at);
  return opId;
}

function normalizeTags(tags: readonly string[]): string[] {
  const out = new Set<string>();
  for (const raw of tags) {
    const name = normalizeTagName(raw);
    if (name === null) throw invalid(`"${raw}" is not a usable tag name.`);
    out.add(name);
  }
  if (out.size > TAGS_PER_ITEM_MAX) throw new ReplicaError('limit', `An item holds at most ${TAGS_PER_ITEM_MAX} tags.`);
  return [...out].sort();
}

function checkTitle(title: string): void {
  if (title.length > TITLE_MAX_LENGTH) throw new ReplicaError('limit', `A title is at most ${TITLE_MAX_LENGTH} characters.`);
}

function checkCollections(ids: readonly string[]): string[] {
  const out = [...new Set(ids)].sort();
  if (out.length > COLLECTIONS_PER_ITEM_MAX) throw new ReplicaError('limit', `An item belongs to at most ${COLLECTIONS_PER_ITEM_MAX} collections.`);
  return out;
}

function writeSets(ctx: ReplicaContext, itemId: string, patch: { tags?: readonly string[]; collectionIds?: readonly string[] }): void {
  const { db } = ctx;
  if (patch.tags !== undefined) {
    db.prepare('DELETE FROM item_tags WHERE item_id = ?').run(itemId);
    const add = db.prepare('INSERT OR IGNORE INTO item_tags(item_id, name) VALUES(?, ?)');
    for (const name of patch.tags) add.run(itemId, name);
  }
  if (patch.collectionIds !== undefined) {
    db.prepare('DELETE FROM item_collections WHERE item_id = ?').run(itemId);
    const add = db.prepare('INSERT OR IGNORE INTO item_collections(item_id, collection_id) VALUES(?, ?)');
    for (const id of patch.collectionIds) add.run(itemId, id);
  }
}

export interface CreateItemInput {
  id?: string;
  /** Only a `note`, a `task` (the built-in task type; Milestone 1021) or a `canvas` (Milestone 1080) can be created on a device (a file needs an upload); a vault type is always refused. */
  type: string;
  title?: string;
  pinned?: boolean;
  archived?: boolean;
  tags?: readonly string[];
  collectionIds?: readonly string[];
}

export function createItem(ctx: ReplicaContext, input: CreateItemInput): ReplicaItem {
  const { db } = ctx;
  if (isVaultItemType(input.type)) throw new ReplicaError('vault-type', 'Vault items are never stored on a replica.');
  if (input.type !== 'note' && input.type !== 'task' && input.type !== 'canvas') throw invalid('Only a note, a task or a canvas can be created on this device; a file item needs an upload on the Hub.');
  const title = input.title ?? '';
  checkTitle(title);
  const tags = normalizeTags(input.tags ?? []);
  const collectionIds = checkCollections(input.collectionIds ?? []);
  const id = input.id ?? ctx.newId();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw invalid('The item id has an unusable shape.');
  if (itemRow(db, id) !== undefined) throw invalid('An item with this id already exists.');
  const at = isoNow(ctx);
  transaction(db, () => {
    db.prepare(
      `INSERT INTO items(item_id, type, title, pinned, archived, revision, created_at, updated_at, sync_state) VALUES(?, ?, ?, ?, ?, 1, ?, ?, 'pending')`,
    ).run(id, input.type, title, +(input.pinned ?? false), +(input.archived ?? false), at, at);
    writeSets(ctx, id, { tags, collectionIds });
    // A new canvas has an empty document at once, so it opens offline; the Hub makes its own when it applies the create.
    if (input.type === 'canvas') db.prepare("INSERT INTO docs(doc_id, item_id, kind, updated_at) VALUES(?, ?, 'canvas', ?)").run(canvasDocId(id), id, at);
    enqueue(ctx, { type: 'item.create', id, itemType: input.type, title, pinned: input.pinned ?? false, archived: input.archived ?? false, tags, collectionIds }, id);
  });
  ctx.emit({ kind: 'items', itemIds: [id] });
  ctx.emit({ kind: 'outbox' });
  return readItem(db, id) as ReplicaItem;
}

/** What an optimistic edit is based on (`replica-base.ts`): the metadata the operation carries as `base`, and the local-only inbox copy a refused edit goes back to. */
function baseOfRow(item: ReplicaItem): string {
  return encodeBase(
    { type: item.type, title: item.title, pinned: item.pinned, archived: item.archived, needsReview: item.needsReview, trashedAt: item.trashedAt, collectionIds: item.collectionIds, tags: item.tags },
    { inboxAt: item.inboxAt, inboxReason: item.inboxReason, snoozedUntil: item.snoozedUntil },
  );
}

const sameSet = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** The newest op of an item, when it is still unsent: an edit can be folded into it. */
function foldTarget(ctx: ReplicaContext, itemId: string, type: 'item.create' | 'item.update'): OpRow | undefined {
  const last = getRow<OpRow>(ctx.db.prepare('SELECT * FROM outbox_ops WHERE item_id = ? AND state IN (\'pending\', \'inflight\') ORDER BY ord DESC LIMIT 1'), itemId);
  return last !== undefined && last.state === 'pending' && last.op_type === type ? last : undefined;
}

export function editItem(ctx: ReplicaContext, itemId: string, patch: SaveSphereItemPatch): ReplicaItem {
  const { db } = ctx;
  const before = readItem(db, itemId);
  if (before === null) throw new ReplicaError('unknown-item', 'This item is not on this device.');
  const next: { title?: string; pinned?: boolean; archived?: boolean; tags?: string[]; collectionIds?: string[] } = {};
  if (patch.title !== undefined && patch.title !== before.title) { checkTitle(patch.title); next.title = patch.title; }
  if (patch.pinned !== undefined && patch.pinned !== before.pinned) next.pinned = patch.pinned;
  if (patch.archived !== undefined && patch.archived !== before.archived) next.archived = patch.archived;
  if (patch.tags !== undefined) { const tags = normalizeTags(patch.tags); if (!sameSet(tags, before.tags)) next.tags = tags; }
  if (patch.collectionIds !== undefined) { const ids = checkCollections(patch.collectionIds); if (!sameSet(ids, before.collectionIds)) next.collectionIds = ids; }
  // The inbox fields (PD-183) are last-writer-wins metadata of their own: they go out as a separate `item.update` (never folded into an older operation, whose `at` would
  // make a later triage look older than it is), and a trashed item is skipped, as on the Hub.
  const at = isoNow(ctx);
  const inboxPatch = hasInboxFields(patch) ? checkInboxPatch(patch) : {};
  const addsMembership = (next.tags?.some((t) => !before.tags.includes(t)) ?? false) || (next.collectionIds?.some((c) => !before.collectionIds.includes(c)) ?? false)
    || (next.archived === true);
  const inboxBefore = { inboxAt: before.inboxAt, inboxReason: before.inboxReason, snoozedUntil: before.snoozedUntil };
  const inboxAfter = before.trashedAt !== null ? undefined : planInbox(inboxBefore, inboxPatch, addsMembership, at);
  if (Object.keys(next).length === 0 && inboxAfter === undefined) return before;
  transaction(db, () => {
    db.prepare("UPDATE items SET title = COALESCE(?, title), pinned = COALESCE(?, pinned), archived = COALESCE(?, archived), updated_at = ?, sync_state = CASE WHEN sync_state = 'failed' THEN 'failed' ELSE 'pending' END WHERE item_id = ?")
      .run(next.title ?? null, next.pinned === undefined ? null : +next.pinned, next.archived === undefined ? null : +next.archived, at, itemId);
    if (inboxAfter !== undefined) {
      db.prepare('UPDATE items SET inbox_at = ?, inbox_reason = ?, snoozed_until = ? WHERE item_id = ?').run(inboxAfter.inboxAt, inboxAfter.inboxReason, inboxAfter.snoozedUntil, itemId);
    }
    writeSets(ctx, itemId, next);
    const create = foldTarget(ctx, itemId, 'item.create');
    if (create !== undefined && Object.keys(next).length > 0) {
      const envelope = JSON.parse(create.envelope) as SaveSphereReplicaOpEnvelope;
      envelope.op = { ...envelope.op, ...next } as SaveSphereMetadataOp;
      db.prepare('UPDATE outbox_ops SET envelope = ?, updated_at = ? WHERE op_id = ?').run(JSON.stringify(envelope), at, create.op_id);
    } else if (Object.keys(next).length > 0) {
      ensureBase(ctx, itemId, before);
      const fold = foldTarget(ctx, itemId, 'item.update');
      const envelope = fold === undefined ? undefined : JSON.parse(fold.envelope) as SaveSphereReplicaOpEnvelope;
      if (fold !== undefined && envelope !== undefined && envelope.op.type === 'item.update') {
        envelope.op = { ...envelope.op, patch: { ...envelope.op.patch, ...next } };
        db.prepare('UPDATE outbox_ops SET envelope = ?, updated_at = ? WHERE op_id = ?').run(JSON.stringify(envelope), at, fold.op_id);
      } else {
        enqueueUpdate(ctx, itemId, next);
      }
    }
    // An implicit leave (a tag, a collection or archiving) needs no field of its own: the Hub makes it when it applies the metadata operation above.
    if (inboxAfter !== undefined && hasInboxFields(inboxPatch)) {
      ensureBase(ctx, itemId, before);
      enqueueUpdate(ctx, itemId, inboxOpPatch(inboxPatch));
    }
  });
  ctx.emit({ kind: 'items', itemIds: [itemId] });
  ctx.emit({ kind: 'outbox' });
  return readItem(db, itemId) as ReplicaItem;
}

/** Records what the Hub last confirmed, once, before the first optimistic edit. */
export function ensureBase(ctx: ReplicaContext, itemId: string, before: ReplicaItem): void {
  const row = itemRow(ctx.db, itemId)!;
  if (row.base_json === null) ctx.db.prepare('UPDATE items SET base_json = ? WHERE item_id = ?').run(baseOfRow(before), itemId);
}

/** A new `item.update` for a patch, based on the confirmed metadata and the revision the row was last confirmed at. */
function enqueueUpdate(ctx: ReplicaContext, itemId: string, patch: SaveSphereItemPatch): void {
  const row = itemRow(ctx.db, itemId)!;
  const base = decodeBase(row.base_json as string).meta;
  enqueue(ctx, { type: 'item.update', id: itemId, basedOnRevision: Math.max(1, row.revision), patch, base }, itemId);
}

/** The patch an inbox edit sends: only the fields the caller named, so a null `inboxAt` never carries a stale reason or snooze. */
const inboxOpPatch = (p: Pick<SaveSphereItemPatch, 'inboxAt' | 'inboxReason' | 'snoozedUntil'>): SaveSphereItemPatch => {
  if (p.inboxAt === null) return { inboxAt: null };
  return { ...p };
};

function setTrashed(ctx: ReplicaContext, itemId: string, trashed: boolean): ReplicaItem {
  const { db } = ctx;
  const before = readItem(db, itemId);
  if (before === null) throw new ReplicaError('unknown-item', 'This item is not on this device.');
  if ((before.trashedAt !== null) === trashed) return before;
  const at = isoNow(ctx);
  transaction(db, () => {
    ensureBase(ctx, itemId, before);
    db.prepare("UPDATE items SET trashed_at = ?, updated_at = ?, sync_state = CASE WHEN sync_state = 'failed' THEN 'failed' ELSE 'pending' END WHERE item_id = ?").run(trashed ? at : null, at, itemId);
    // Trashing takes an item out of the inbox (the Hub does the same when it applies the operation); a restore does not put it back.
    if (trashed) db.prepare('UPDATE items SET inbox_at = NULL, inbox_reason = NULL, snoozed_until = NULL WHERE item_id = ?').run(itemId);
    enqueue(ctx, { type: trashed ? 'item.trash' : 'item.restore', id: itemId }, itemId);
  });
  ctx.emit({ kind: 'items', itemIds: [itemId] });
  ctx.emit({ kind: 'outbox' });
  return readItem(db, itemId) as ReplicaItem;
}

export const trashItem = (ctx: ReplicaContext, itemId: string): ReplicaItem => setTrashed(ctx, itemId, true);
export const restoreItem = (ctx: ReplicaContext, itemId: string): ReplicaItem => setTrashed(ctx, itemId, false);

/** Queues a metadata operation that has no optimistic row here (collections, membership, tags, links); its result arrives through the feed. */
export function queueOp(ctx: ReplicaContext, op: SaveSphereMetadataOp): string {
  if (op.type === 'item.create' && (isVaultItemType(op.itemType) || op.itemType !== 'note')) {
    throw isVaultItemType(op.itemType) ? new ReplicaError('vault-type', 'Vault items are never stored on a replica.') : invalid('Only a note can be created on this device.');
  }
  if (op.type === 'item.create' || op.type === 'item.update' || op.type === 'item.trash' || op.type === 'item.restore') {
    throw invalid('Item operations go through createItem, editItem, trashItem and restoreItem.');
  }
  const itemId = 'itemId' in op ? op.itemId : op.type === 'link.create' ? op.fromItemId : null;
  const opId = transaction(ctx.db, () => enqueue(ctx, op, itemId));
  ctx.emit({ kind: 'outbox' });
  return opId;
}

/** Releases claims left by an interrupted push (the operations are resent; the Hub applies each `opId` once). */
export function recoverInflight(ctx: ReplicaContext): number {
  const ops = ctx.db.prepare("UPDATE outbox_ops SET state = 'pending', updated_at = ? WHERE state = 'inflight'").run(isoNow(ctx)).changes;
  const docs = ctx.db.prepare("UPDATE doc_pending SET state = 'pending' WHERE state = 'inflight'").run().changes;
  return Number(ops) + Number(docs);
}

/**
 * Claims the oldest pending operations for one push: at most 100 and about 384 KiB of JSON, in order (at least one). The claim stops before a comment that waits for its item's document updates (Milestone 1080); the
 * driver pushes those and claims again.
 */
export function claimOps(ctx: ReplicaContext, maxOps = SAVESPHERE_REPLICA_OPS_MAX): SaveSphereReplicaOpEnvelope[] {
  const { db } = ctx;
  return transaction(db, () => {
    const rows = allRows<OpRow>(db.prepare("SELECT * FROM outbox_ops WHERE state = 'pending' ORDER BY ord LIMIT ?"), Math.min(maxOps, SAVESPHERE_REPLICA_OPS_MAX));
    const taken: OpRow[] = [];
    let bytes = 0;
    for (const row of rows) {
      if (taken.length > 0 && bytes + row.envelope.length > OP_LIMIT_BYTES) break;
      if (row.op_type === 'comment.create' && waitsForDocUpdates(db, (JSON.parse(row.envelope) as SaveSphereReplicaOpEnvelope).op)) break;
      taken.push(row);
      bytes += row.envelope.length;
    }
    const mark = db.prepare("UPDATE outbox_ops SET state = 'inflight', updated_at = ? WHERE op_id = ?");
    const at = isoNow(ctx);
    for (const row of taken) mark.run(at, row.op_id);
    return taken.map((r) => JSON.parse(r.envelope) as SaveSphereReplicaOpEnvelope);
  });
}

/** True when the oldest unsent operation is a comment waiting for document updates. */
export function hasHeldOps(ctx: ReplicaContext): boolean {
  const first = getRow<OpRow>(ctx.db.prepare("SELECT * FROM outbox_ops WHERE state = 'pending' ORDER BY ord LIMIT 1"));
  return first !== undefined && waitsForDocUpdates(ctx.db, (JSON.parse(first.envelope) as SaveSphereReplicaOpEnvelope).op);
}

/** Items the Hub has not been told about yet (an unsent create): their documents cannot be pushed. */
export function itemsAwaitingCreate(ctx: ReplicaContext): string[] {
  return allRows<{ item_id: string }>(ctx.db.prepare("SELECT DISTINCT item_id FROM outbox_ops WHERE op_type IN ('item.create', 'journal.open') AND state IN ('pending', 'inflight') AND item_id IS NOT NULL")).map((r) => r.item_id);
}

/** Puts claimed operations back (the push failed before the Hub answered). */
export function releaseOps(ctx: ReplicaContext, opIds: readonly string[]): void {
  const stmt = ctx.db.prepare("UPDATE outbox_ops SET state = 'pending', updated_at = ? WHERE op_id = ? AND state = 'inflight'");
  for (const id of opIds) stmt.run(isoNow(ctx), id);
}

export interface ApplyOpResultsSummary {
  applied: number;
  duplicates: number;
  conflicts: number;
  rejected: number;
  unknown: number;
  conflictCopyIds: string[];
  itemIds: string[];
}

function revertOptimistic(ctx: ReplicaContext, itemId: string): void {
  const { db } = ctx;
  const row = itemRow(db, itemId);
  if (row === undefined || row.base_json === null) return;
  const { meta: base, inbox } = decodeBase(row.base_json);
  db.prepare('UPDATE items SET title = ?, pinned = ?, archived = ?, trashed_at = ?, sync_state = \'synced\', base_json = NULL WHERE item_id = ?').run(base.title, +base.pinned, +base.archived, base.trashedAt, itemId);
  // A base written before version 2 has no inbox copy: the inbox is left as it is.
  if (inbox !== undefined) db.prepare('UPDATE items SET inbox_at = ?, inbox_reason = ?, snoozed_until = ? WHERE item_id = ?').run(inbox.inboxAt, inbox.inboxReason, inbox.snoozedUntil, itemId);
  writeSets(ctx, itemId, { tags: base.tags, collectionIds: base.collectionIds });
}

/** Records the Hub's answer for pushed operations: results are matched by `opId`, anything the replica does not know is counted and ignored. */
export function applyOpResults(ctx: ReplicaContext, results: readonly OpResultInput[]): ApplyOpResultsSummary {
  const { db } = ctx;
  const summary: ApplyOpResultsSummary = { applied: 0, duplicates: 0, conflicts: 0, rejected: 0, unknown: 0, conflictCopyIds: [], itemIds: [] };
  transaction(db, () => {
    const touched = new Set<string>();
    const at = isoNow(ctx);
    for (const result of results) {
      const row = getRow<OpRow>(db.prepare('SELECT * FROM outbox_ops WHERE op_id = ?'), result.opId);
      if (row === undefined) { summary.unknown++; continue; }
      if (row.state === 'acked' || row.state === 'conflict' || row.state === 'rejected') continue;
      if (result.status === 'applied') {
        const outcome = result.outcome;
        // A structure operation (Milestone 1021) is reconciled first: the Hub's outcome is adopted, and a property value that lost is a conflict the owner sees, with the reason.
        const lost = isStructureOpType(row.op_type) ? reconcileApplied(ctx, row, outcome) : null;
        if (isOwnerOpType(row.op_type)) reconcileOwnerApplied(ctx, row, outcome);
        const conflict = outcome.status === 'conflict-copied' || outcome.deletedEdit === true || lost !== null;
        db.prepare('UPDATE outbox_ops SET state = ?, status = ?, conflict_copy_id = ?, deleted_edit = ?, applied_seq = ?, reason = ?, message = ?, updated_at = ? WHERE op_id = ?')
          .run(conflict ? 'conflict' : 'acked', outcome.status ?? 'applied', outcome.conflictCopyId ?? null, outcome.deletedEdit === true ? 1 : 0, result.appliedSeq, lost?.reason ?? null, lost?.message ?? null, at, row.op_id);
        if (conflict) summary.conflicts++; else summary.applied++;
        if (outcome.conflictCopyId !== undefined) summary.conflictCopyIds.push(outcome.conflictCopyId);
      } else if (result.status === 'duplicate') {
        if (isStructureOpType(row.op_type)) reconcileApplied(ctx, row, undefined);
        if (isOwnerOpType(row.op_type)) reconcileOwnerApplied(ctx, row, undefined);
        db.prepare("UPDATE outbox_ops SET state = 'acked', status = 'duplicate', applied_seq = ?, updated_at = ? WHERE op_id = ?").run(result.appliedSeq, at, row.op_id);
        summary.duplicates++;
      } else {
        db.prepare("UPDATE outbox_ops SET state = 'rejected', reason = ?, message = ?, updated_at = ? WHERE op_id = ?").run(result.reason, result.message.slice(0, 300), at, row.op_id);
        summary.rejected++;
        if (isStructureOpType(row.op_type)) reconcileRejected(ctx, row);
        if (isOwnerOpType(row.op_type)) reconcileOwnerRejected(ctx, row, result.reason);
        if (row.item_id !== null && !isOwnerOpType(row.op_type) && (!isStructureOpType(row.op_type) || row.op_type === 'journal.open')) {
          // The refused edit leaves the optimistic row (nothing else is queued): the record stays in the outbox until dismissed. A refused create keeps its row, flagged failed.
          if (row.op_type === 'item.create') db.prepare("UPDATE items SET sync_state = 'failed' WHERE item_id = ?").run(row.item_id);
          else if (row.op_type === 'journal.open') {
            // A refused open keeps the entry it created as `failed` until dismissed; one that restored a trashed entry reverts to its base.
            const kept = itemRow(db, row.item_id);
            if (kept !== undefined && kept.base_json !== null) { if (!hasLiveItemOps(db, row.item_id)) revertOptimistic(ctx, row.item_id); } else db.prepare("UPDATE items SET sync_state = 'failed' WHERE item_id = ?").run(row.item_id);
          } else if (!hasLiveItemOps(db, row.item_id)) revertOptimistic(ctx, row.item_id);
        }
      }
      if (row.item_id !== null) touched.add(row.item_id);
    }
    for (const itemId of touched) {
      const row = itemRow(db, itemId);
      if (row === undefined || row.sync_state === 'failed') continue;
      if (!hasLiveItemOps(db, itemId)) db.prepare("UPDATE items SET sync_state = 'synced', base_json = NULL WHERE item_id = ?").run(itemId);
    }
    summary.itemIds.push(...touched);
    // Acknowledged records are history: keep the newest ones for the "what happened" list.
    db.prepare("DELETE FROM outbox_ops WHERE state = 'acked' AND ord NOT IN (SELECT ord FROM outbox_ops WHERE state = 'acked' ORDER BY ord DESC LIMIT ?)").run(ACKED_KEEP);
  });
  if (summary.itemIds.length > 0) ctx.emit({ kind: 'items', itemIds: summary.itemIds });
  ctx.emit({ kind: 'outbox' });
  return summary;
}

export function listOps(ctx: ReplicaContext, states?: readonly OpState[]): ReplicaOp[] {
  const rows = states === undefined || states.length === 0
    ? allRows<OpRow>(ctx.db.prepare('SELECT * FROM outbox_ops ORDER BY ord'))
    : allRows<OpRow>(ctx.db.prepare(`SELECT * FROM outbox_ops WHERE state IN (${states.map(() => '?').join(', ')}) ORDER BY ord`), ...states);
  return rows.map(toOp);
}

/** Removes a `conflict` or `rejected` record after the owner has seen it. A refused create takes its local item (and any local document edits) with it. */
export function dismissOp(ctx: ReplicaContext, opId: string): boolean {
  const { db } = ctx;
  const row = getRow<OpRow>(db.prepare('SELECT * FROM outbox_ops WHERE op_id = ?'), opId);
  if (row === undefined) return false;
  if (row.state !== 'conflict' && row.state !== 'rejected' && row.state !== 'acked') throw new ReplicaError('invalid', 'Only a finished operation can be dismissed.');
  transaction(db, () => {
    db.prepare('DELETE FROM outbox_ops WHERE op_id = ?').run(opId);
    // A refused create, or a refused journal open that made the entry here, takes its local item with it.
    const made = row.op_type === 'journal.open' && row.item_id !== null && itemRow(db, row.item_id)?.sync_state === 'failed';
    if (row.state === 'rejected' && (row.op_type === 'item.create' || made) && row.item_id !== null) {
      db.prepare('DELETE FROM outbox_ops WHERE item_id = ?').run(row.item_id);
      removeItem(ctx, row.item_id);
    }
  });
  ctx.emit({ kind: 'outbox' });
  if (row.item_id !== null) ctx.emit({ kind: 'items', itemIds: [row.item_id] });
  return true;
}

export function outboxSummary(ctx: ReplicaContext): OutboxSummary {
  const { db } = ctx;
  const ops: Record<OpState, number> = { pending: 0, inflight: 0, acked: 0, conflict: 0, rejected: 0 };
  for (const r of allRows<{ state: OpState; n: number }>(db.prepare('SELECT state, COUNT(*) AS n FROM outbox_ops GROUP BY state'))) ops[r.state] = r.n;
  const docUpdates = { pending: 0, inflight: 0, failed: 0 };
  for (const r of allRows<{ state: 'pending' | 'inflight' | 'failed'; n: number }>(db.prepare('SELECT state, COUNT(*) AS n FROM doc_pending GROUP BY state'))) docUpdates[r.state] = r.n;
  return { ops, docUpdates };
}

export function hasPendingChanges(ctx: ReplicaContext): boolean {
  const s = outboxSummary(ctx);
  return s.ops.pending + s.ops.inflight + s.docUpdates.pending + s.docUpdates.inflight + s.docUpdates.failed > 0;
}
