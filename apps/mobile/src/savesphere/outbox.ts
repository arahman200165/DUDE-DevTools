import type { SaveSphereItemMeta, SaveSphereItemPatch, SaveSphereMetadataOp, SaveSphereReplicaOp, SaveSphereReplicaOpEnvelope } from '@dude-devtools/contracts/hub';
import { SAVESPHERE_REPLICA_OPS_BODY_LIMIT, SAVESPHERE_REPLICA_OPS_MAX } from '@dude-devtools/contracts/hub';
import { COLLECTIONS_PER_ITEM_MAX, TAGS_PER_ITEM_MAX, TITLE_MAX_LENGTH } from '@dude-devtools/savesphere/limits';
import { isVaultItemType, normalizeTagName } from '@dude-devtools/savesphere/item';
import { canvasDocId } from '@dude-devtools/savesphere/doc-kinds';
import type { SqlConnection } from '../storage/sql';
import type { ReplicaContext } from './context';
import { hasLiveItemOps, inTransaction, isoNow, itemRow, readItem } from './context';
import { removeItem } from './feed';
import { isOwnerOpType, reconcileOwnerApplied, reconcileOwnerRejected, waitsForDocUpdates } from './owner-reconcile';
import { isStructureOpType, reconcileApplied, reconcileRejected } from './structure-reconcile';
import { ReplicaError } from './types';
import type { OpResultInput, OpState, OutboxSummary, ReplicaInboxReason, ReplicaItem, ReplicaOp } from './types';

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
export async function enqueue(c: SqlConnection, ctx: ReplicaContext, op: SaveSphereReplicaOp, itemId: string | null): Promise<string> {
  const next = ((await c.first<{ n: number }>('SELECT COALESCE(MAX(ord), 0) + 1 AS n FROM outbox_ops'))?.n) ?? 1;
  const opId = ctx.newId();
  const at = isoNow(ctx);
  const envelope: SaveSphereReplicaOpEnvelope = { opId, at, op };
  await c.run('INSERT INTO outbox_ops(op_id, ord, op_type, item_id, envelope, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?)', opId, next, op.type, itemId, JSON.stringify(envelope), at, at);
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

async function writeSets(c: SqlConnection, itemId: string, patch: { tags?: readonly string[]; collectionIds?: readonly string[] }): Promise<void> {
  if (patch.tags !== undefined) {
    await c.run('DELETE FROM item_tags WHERE item_id = ?', itemId);
    for (const name of patch.tags) await c.run('INSERT OR IGNORE INTO item_tags(item_id, name) VALUES(?, ?)', itemId, name);
  }
  if (patch.collectionIds !== undefined) {
    await c.run('DELETE FROM item_collections WHERE item_id = ?', itemId);
    for (const id of patch.collectionIds) await c.run('INSERT OR IGNORE INTO item_collections(item_id, collection_id) VALUES(?, ?)', itemId, id);
  }
}

export interface CreateItemInput {
  id?: string;
  /** Only a `note`, a `task` (the built-in task type; Milestone 1021, the quick add) or a `canvas` (Milestone 1080) can be created on a device (a file needs an upload); a vault type is always refused. */
  type: string;
  title?: string;
  pinned?: boolean;
  archived?: boolean;
  tags?: readonly string[];
  collectionIds?: readonly string[];
}

/** The body of `createItem` inside the caller's transaction (the caller emits the change after it commits). */
export async function createItemIn(ctx: ReplicaContext, c: SqlConnection, input: CreateItemInput): Promise<ReplicaItem> {
  if (isVaultItemType(input.type)) throw new ReplicaError('vault-type', 'Vault items are never stored on a replica.');
  if (input.type !== 'note' && input.type !== 'task' && input.type !== 'canvas') throw invalid('Only a note, a task or a canvas can be created on this device; a file item needs an upload on the Hub.');
  const kind: 'note' | 'task' | 'canvas' = input.type;
  const title = input.title ?? '';
  checkTitle(title);
  const tags = normalizeTags(input.tags ?? []);
  const collectionIds = checkCollections(input.collectionIds ?? []);
  const id = input.id ?? ctx.newId();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw invalid('The item id has an unusable shape.');
  const at = isoNow(ctx);
  if (await itemRow(c, id) !== null) throw invalid('An item with this id already exists.');
  await c.run(
    `INSERT INTO items(item_id, type, title, pinned, archived, revision, created_at, updated_at, sync_state) VALUES(?, ?, ?, ?, ?, 1, ?, ?, 'pending')`,
    id, kind, title, +(input.pinned ?? false), +(input.archived ?? false), at, at,
  );
  await writeSets(c, id, { tags, collectionIds });
  // A new canvas has an empty document at once, so it opens offline; the Hub makes its own when it applies the create.
  if (kind === 'canvas') await c.run("INSERT INTO docs(doc_id, item_id, kind, updated_at) VALUES(?, ?, 'canvas', ?)", canvasDocId(id), id, at);
  await enqueue(c, ctx, { type: 'item.create', id, itemType: kind, title, pinned: input.pinned ?? false, archived: input.archived ?? false, tags, collectionIds }, id);
  return (await readItem(c, id)) as ReplicaItem;
}

export async function createItem(ctx: ReplicaContext, input: CreateItemInput): Promise<ReplicaItem> {
  const created = await inTransaction(ctx, (c) => createItemIn(ctx, c, input));
  ctx.emit({ kind: 'items', itemIds: [created.id] });
  ctx.emit({ kind: 'outbox' });
  return created;
}

function metaOfRow(item: ReplicaItem): SaveSphereItemMeta {
  return { type: item.type, title: item.title, pinned: item.pinned, archived: item.archived, needsReview: item.needsReview, trashedAt: item.trashedAt, collectionIds: item.collectionIds, tags: item.tags };
}

/**
 * `items.base_json`: the Hub-confirmed state an optimistic local edit was made on. The metadata part is exactly the `base` an `item.update` carries (so the Hub's three-way merge can keep a removed tag or
 * collection); the `inbox` part (32-SS5, Milestone 1022, the twin of the Agent's `replica-base.ts`) is local only, so a refused edit or trash can put the inbox back. It is stripped before anything goes on
 * the wire. A `base_json` written before Milestone 1022 has no `inbox`: a revert leaves the inbox as it is.
 */
interface InboxBase { inboxAt: string | null; inboxReason: ReplicaInboxReason | null; snoozedUntil: string | null }
const baseOfRow = (item: ReplicaItem): string => JSON.stringify({ ...metaOfRow(item), inbox: { inboxAt: item.inboxAt, inboxReason: item.inboxReason, snoozedUntil: item.snoozedUntil } });
function decodeBase(json: string): { meta: SaveSphereItemMeta; inbox: InboxBase | undefined } {
  const { inbox, ...meta } = JSON.parse(json) as SaveSphereItemMeta & { inbox?: InboxBase };
  return { meta, inbox };
}

const INBOX_REASONS: readonly string[] = ['capture', 'duplicate', 'needs-review', 'import-report'];

interface InboxChange { inboxAt?: string | null; inboxReason?: ReplicaInboxReason | null; snoozedUntil?: string | null }

/**
 * The inbox part of a patch (PD-183, Milestone 898), validated by the Hub's wire rules and reduced to what changes: `inboxAt: null` leaves (reason and snooze go with it); an `inboxAt` string
 * re-enters and needs a reason; `snoozedUntil` alone changes the snooze of an item that is in the inbox; a reason without an `inboxAt` is invalid. Returns the optimistic row values (`null` fields
 * are the new value) or `null` when nothing changes. An item in the trash is ignored, like the Hub does.
 */
function inboxChange(patch: SaveSphereItemPatch, before: ReplicaItem): { wire: InboxChange; row: { at: string | null; reason: ReplicaInboxReason | null; until: string | null } } | null {
  const { inboxAt, inboxReason, snoozedUntil } = patch;
  if (inboxAt === undefined && inboxReason === undefined && snoozedUntil === undefined) return null;
  if (inboxReason !== undefined && inboxReason !== null && !INBOX_REASONS.includes(inboxReason)) throw invalid('The inbox reason is not one the Hub knows.');
  if (inboxAt === null && ((inboxReason !== undefined && inboxReason !== null) || (snoozedUntil !== undefined && snoozedUntil !== null))) throw invalid('An item that leaves the inbox carries no reason and no snooze.');
  if (typeof inboxAt === 'string') {
    if (inboxAt === '' || Number.isNaN(Date.parse(inboxAt))) throw invalid('The inbox time is not an instant.');
    if (inboxReason === undefined || inboxReason === null) throw invalid('An item that enters the inbox needs a reason.');
  } else if (inboxAt === undefined && inboxReason !== undefined && inboxReason !== null) throw invalid('An inbox reason needs an inbox time.');
  if (typeof snoozedUntil === 'string' && Number.isNaN(Date.parse(snoozedUntil))) throw invalid('The snooze time is not an instant.');
  if (before.trashedAt !== null) return null;
  if (typeof inboxAt === 'string') {
    const at = new Date(inboxAt).toISOString();
    // An entry is only applied if newer than the current one (the Hub's last-writer-wins rule): an older re-entry changes nothing.
    if (before.inboxAt !== null && before.inboxAt >= at) return null;
    const until = snoozedUntil === undefined || snoozedUntil === null ? null : new Date(snoozedUntil).toISOString();
    return { wire: { inboxAt: at, inboxReason: inboxReason as ReplicaInboxReason, ...(until === null ? {} : { snoozedUntil: until }) }, row: { at, reason: inboxReason as ReplicaInboxReason, until } };
  }
  if (inboxAt === null) {
    if (before.inboxAt === null) return null;
    return { wire: { inboxAt: null }, row: { at: null, reason: null, until: null } };
  }
  // A snooze change alone: only for an item that is in the inbox, and only if it differs.
  if (before.inboxAt === null) return null;
  const until = snoozedUntil === undefined || snoozedUntil === null ? null : new Date(snoozedUntil).toISOString();
  if (until === before.snoozedUntil) return null;
  return { wire: { snoozedUntil: until }, row: { at: before.inboxAt, reason: before.inboxReason, until } };
}

/** Records what the Hub last confirmed, once, before the first optimistic edit. */
export async function ensureBase(c: SqlConnection, itemId: string, before: ReplicaItem): Promise<void> {
  const row = (await itemRow(c, itemId))!;
  if (row.base_json === null) await c.run('UPDATE items SET base_json = ? WHERE item_id = ?', baseOfRow(before), itemId);
}

const sameSet = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** The newest op of an item, when it is still unsent: an edit can be folded into it. */
async function foldTarget(c: SqlConnection, itemId: string, type: 'item.create' | 'item.update'): Promise<OpRow | undefined> {
  const last = await c.first<OpRow>("SELECT * FROM outbox_ops WHERE item_id = ? AND state IN ('pending', 'inflight') ORDER BY ord DESC LIMIT 1", itemId);
  return last !== null && last.state === 'pending' && last.op_type === type ? last : undefined;
}

/** The body of `editItem` inside the caller's transaction (32-SS5, Milestone 1022: a triage plan runs several steps in ONE transaction); the caller emits the change after it commits. */
export async function editItemIn(ctx: ReplicaContext, c: SqlConnection, itemId: string, patch: SaveSphereItemPatch): Promise<{ item: ReplicaItem; changed: boolean }> {
  const before = await readItem(c, itemId);
  if (before === null) throw new ReplicaError('unknown-item', 'This item is not on this device.');
  const next: { title?: string; pinned?: boolean; archived?: boolean; tags?: string[]; collectionIds?: string[] } & InboxChange = {};
  if (patch.title !== undefined && patch.title !== before.title) { checkTitle(patch.title); next.title = patch.title; }
  if (patch.pinned !== undefined && patch.pinned !== before.pinned) next.pinned = patch.pinned;
  if (patch.archived !== undefined && patch.archived !== before.archived) next.archived = patch.archived;
  if (patch.tags !== undefined) { const tags = normalizeTags(patch.tags); if (!sameSet(tags, before.tags)) next.tags = tags; }
  if (patch.collectionIds !== undefined) { const ids = checkCollections(patch.collectionIds); if (!sameSet(ids, before.collectionIds)) next.collectionIds = ids; }
  const inbox = inboxChange(patch, before);
  // Adding a tag or a collection, or archiving, ALSO leaves the inbox without naming it (PD-183), by the same rule as the Hub applies.
  const leaves = before.trashedAt === null && before.inboxAt !== null && inbox === null
    && ((next.tags !== undefined && next.tags.some((t) => !before.tags.includes(t))) || (next.collectionIds !== undefined && next.collectionIds.some((id) => !before.collectionIds.includes(id))) || next.archived === true);
  const inboxRow = inbox?.row ?? (leaves ? { at: null, reason: null, until: null } : null);
  if (inbox !== null) Object.assign(next, inbox.wire);
  if (Object.keys(next).length === 0) return { item: before, changed: false };
  const create = await foldTarget(c, itemId, 'item.create');
  // A note that is not on the Hub yet has no inbox entry to change, and an inbox field is not part of `item.create`.
  if (create !== undefined && inbox !== null) throw invalid('An item that is not on the Hub yet cannot be moved in or out of the inbox.');
  const at = isoNow(ctx);
  await c.run("UPDATE items SET title = COALESCE(?, title), pinned = COALESCE(?, pinned), archived = COALESCE(?, archived), updated_at = ?, sync_state = CASE WHEN sync_state = 'failed' THEN 'failed' ELSE 'pending' END WHERE item_id = ?",
    next.title ?? null, next.pinned === undefined ? null : +next.pinned, next.archived === undefined ? null : +next.archived, at, itemId);
  if (inboxRow !== null) await c.run('UPDATE items SET inbox_at = ?, inbox_reason = ?, snoozed_until = ? WHERE item_id = ?', inboxRow.at, inboxRow.reason, inboxRow.until, itemId);
  await writeSets(c, itemId, next);
  if (create !== undefined) {
    const envelope = JSON.parse(create.envelope) as SaveSphereReplicaOpEnvelope;
    envelope.op = { ...envelope.op, ...next } as SaveSphereMetadataOp;
    await c.run('UPDATE outbox_ops SET envelope = ?, updated_at = ? WHERE op_id = ?', JSON.stringify(envelope), at, create.op_id);
  } else {
    const row = (await itemRow(c, itemId))!;
    if (row.base_json === null) await c.run('UPDATE items SET base_json = ? WHERE item_id = ?', baseOfRow(before), itemId);
    const fold = await foldTarget(c, itemId, 'item.update');
    const envelope = fold === undefined ? undefined : JSON.parse(fold.envelope) as SaveSphereReplicaOpEnvelope;
    if (fold !== undefined && envelope !== undefined && envelope.op.type === 'item.update') {
      // An inbox change is last-writer-wins by the operation's `at`, so a folded edit that carries one is stamped with the time of the newest edit.
      const earlier: SaveSphereItemPatch = { ...envelope.op.patch };
      if (inbox !== null) {
        // The newest inbox edit replaces the earlier one, except a snooze change on top of an earlier re-entry, which completes it (keeping a stale reason beside `inboxAt: null` would be invalid).
        if ('inboxAt' in inbox.wire) { delete earlier.inboxAt; delete earlier.inboxReason; delete earlier.snoozedUntil; }
        else if (typeof earlier.inboxAt === 'string') delete earlier.snoozedUntil;
        envelope.at = at;
      }
      envelope.op = { ...envelope.op, patch: { ...earlier, ...next } };
      await c.run('UPDATE outbox_ops SET envelope = ?, updated_at = ? WHERE op_id = ?', JSON.stringify(envelope), at, fold.op_id);
    } else {
      const base = decodeBase((await itemRow(c, itemId) as { base_json: string }).base_json).meta;
      await enqueue(c, ctx, { type: 'item.update', id: itemId, basedOnRevision: Math.max(1, row.revision), patch: next, base }, itemId);
    }
  }
  return { item: (await readItem(c, itemId)) as ReplicaItem, changed: true };
}

export async function editItem(ctx: ReplicaContext, itemId: string, patch: SaveSphereItemPatch): Promise<ReplicaItem> {
  const result = await inTransaction(ctx, (c) => editItemIn(ctx, c, itemId, patch));
  if (result.changed) { ctx.emit({ kind: 'items', itemIds: [itemId] }); ctx.emit({ kind: 'outbox' }); }
  return result.item;
}

/** The body of `trashItem` and `restoreItem` inside the caller's transaction; the caller emits the change after it commits. */
export async function setTrashedIn(ctx: ReplicaContext, c: SqlConnection, itemId: string, trashed: boolean): Promise<{ item: ReplicaItem; changed: boolean }> {
  const before = await readItem(c, itemId);
  if (before === null) throw new ReplicaError('unknown-item', 'This item is not on this device.');
  if ((before.trashedAt !== null) === trashed) return { item: before, changed: false };
  const at = isoNow(ctx);
  const row = (await itemRow(c, itemId))!;
  if (row.base_json === null) await c.run('UPDATE items SET base_json = ? WHERE item_id = ?', baseOfRow(before), itemId);
  await c.run("UPDATE items SET trashed_at = ?, updated_at = ?, sync_state = CASE WHEN sync_state = 'failed' THEN 'failed' ELSE 'pending' END WHERE item_id = ?", trashed ? at : null, at, itemId);
  // Trashing takes an item out of the inbox (the Hub does the same when it applies the operation); a restore does not put it back (the twin of the Agent's `setTrashed`).
  if (trashed) await c.run('UPDATE items SET inbox_at = NULL, inbox_reason = NULL, snoozed_until = NULL WHERE item_id = ?', itemId);
  await enqueue(c, ctx, { type: trashed ? 'item.trash' : 'item.restore', id: itemId }, itemId);
  return { item: (await readItem(c, itemId)) as ReplicaItem, changed: true };
}

async function setTrashed(ctx: ReplicaContext, itemId: string, trashed: boolean): Promise<ReplicaItem> {
  const result = await inTransaction(ctx, (c) => setTrashedIn(ctx, c, itemId, trashed));
  if (result.changed) { ctx.emit({ kind: 'items', itemIds: [itemId] }); ctx.emit({ kind: 'outbox' }); }
  return result.item;
}

export const trashItem = (ctx: ReplicaContext, itemId: string): Promise<ReplicaItem> => setTrashed(ctx, itemId, true);
export const restoreItem = (ctx: ReplicaContext, itemId: string): Promise<ReplicaItem> => setTrashed(ctx, itemId, false);

/** Queues a metadata operation that has no optimistic row here (collections, membership, tags, links); its result arrives through the feed. */
export async function queueOp(ctx: ReplicaContext, op: SaveSphereMetadataOp): Promise<string> {
  if (op.type === 'item.create' && (isVaultItemType(op.itemType) || (op.itemType !== 'note' && op.itemType !== 'task' && op.itemType !== 'canvas'))) {
    throw isVaultItemType(op.itemType) ? new ReplicaError('vault-type', 'Vault items are never stored on a replica.') : invalid('Only a note, a task or a canvas can be created on this device.');
  }
  if (op.type === 'item.create' || op.type === 'item.update' || op.type === 'item.trash' || op.type === 'item.restore') {
    throw invalid('Item operations go through createItem, editItem, trashItem and restoreItem.');
  }
  const itemId = 'itemId' in op ? op.itemId : op.type === 'link.create' ? op.fromItemId : null;
  const opId = await inTransaction(ctx, (c) => enqueue(c, ctx, op, itemId));
  ctx.emit({ kind: 'outbox' });
  return opId;
}

/** Releases claims left by an interrupted push (the operations are resent; the Hub applies each `opId` once). */
export async function recoverInflight(ctx: ReplicaContext): Promise<number> {
  return inTransaction(ctx, async (c) => {
    const ops = (await c.first<{ n: number }>("SELECT COUNT(*) AS n FROM outbox_ops WHERE state = 'inflight'"))?.n ?? 0;
    const docs = (await c.first<{ n: number }>("SELECT COUNT(*) AS n FROM doc_pending WHERE state = 'inflight'"))?.n ?? 0;
    await c.run("UPDATE outbox_ops SET state = 'pending', updated_at = ? WHERE state = 'inflight'", isoNow(ctx));
    await c.run("UPDATE doc_pending SET state = 'pending' WHERE state = 'inflight'");
    return ops + docs;
  });
}

/**
 * Claims the oldest pending operations for one push: at most 100 and about 384 KiB of JSON, in order (at least one). The claim stops before a comment that waits for its item's document updates (Milestone 1080); the
 * engine pushes those and claims again.
 */
export async function claimOps(ctx: ReplicaContext, maxOps = SAVESPHERE_REPLICA_OPS_MAX): Promise<SaveSphereReplicaOpEnvelope[]> {
  return inTransaction(ctx, async (c) => {
    const rows = await c.all<OpRow>("SELECT * FROM outbox_ops WHERE state = 'pending' ORDER BY ord LIMIT ?", Math.min(maxOps, SAVESPHERE_REPLICA_OPS_MAX));
    const taken: OpRow[] = [];
    let bytes = 0;
    for (const row of rows) {
      if (taken.length > 0 && bytes + row.envelope.length > OP_LIMIT_BYTES) break;
      if (row.op_type === 'comment.create' && await waitsForDocUpdates(c, (JSON.parse(row.envelope) as SaveSphereReplicaOpEnvelope).op)) break;
      taken.push(row);
      bytes += row.envelope.length;
    }
    const at = isoNow(ctx);
    for (const row of taken) await c.run("UPDATE outbox_ops SET state = 'inflight', updated_at = ? WHERE op_id = ?", at, row.op_id);
    return taken.map((r) => JSON.parse(r.envelope) as SaveSphereReplicaOpEnvelope);
  });
}

/** True when the oldest unsent operation is a comment waiting for document updates. */
export async function hasHeldOps(c: SqlConnection): Promise<boolean> {
  const first = await c.first<OpRow>("SELECT * FROM outbox_ops WHERE state = 'pending' ORDER BY ord LIMIT 1");
  return first !== null && waitsForDocUpdates(c, (JSON.parse(first.envelope) as SaveSphereReplicaOpEnvelope).op);
}

/** Items the Hub has not been told about yet (an unsent create): their documents cannot be pushed. */
export async function itemsAwaitingCreate(c: SqlConnection): Promise<string[]> {
  return (await c.all<{ item_id: string }>("SELECT DISTINCT item_id FROM outbox_ops WHERE op_type IN ('item.create', 'journal.open') AND state IN ('pending', 'inflight') AND item_id IS NOT NULL")).map((r) => r.item_id);
}

/** Puts claimed operations back (the push failed before the Hub answered). */
export async function releaseOps(ctx: ReplicaContext, opIds: readonly string[]): Promise<void> {
  await inTransaction(ctx, async (c) => {
    for (const id of opIds) await c.run("UPDATE outbox_ops SET state = 'pending', updated_at = ? WHERE op_id = ? AND state = 'inflight'", isoNow(ctx), id);
  });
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

async function revertOptimistic(c: SqlConnection, itemId: string): Promise<void> {
  const row = await itemRow(c, itemId);
  if (row === null || row.base_json === null) return;
  const { meta: base, inbox } = decodeBase(row.base_json);
  await c.run("UPDATE items SET title = ?, pinned = ?, archived = ?, trashed_at = ?, sync_state = 'synced', base_json = NULL WHERE item_id = ?", base.title, +base.pinned, +base.archived, base.trashedAt, itemId);
  // A base written before Milestone 1022 has no inbox copy: the inbox is left as it is.
  if (inbox !== undefined) await c.run('UPDATE items SET inbox_at = ?, inbox_reason = ?, snoozed_until = ? WHERE item_id = ?', inbox.inboxAt, inbox.inboxReason, inbox.snoozedUntil, itemId);
  await writeSets(c, itemId, { tags: base.tags, collectionIds: base.collectionIds });
}

/** Records the Hub's answer for pushed operations: results are matched by `opId`, anything the replica does not know is counted and ignored. */
export async function applyOpResults(ctx: ReplicaContext, results: readonly OpResultInput[]): Promise<ApplyOpResultsSummary> {
  const summary: ApplyOpResultsSummary = { applied: 0, duplicates: 0, conflicts: 0, rejected: 0, unknown: 0, conflictCopyIds: [], itemIds: [] };
  await inTransaction(ctx, async (c) => {
    const touched = new Set<string>();
    const at = isoNow(ctx);
    for (const result of results) {
      const row = await c.first<OpRow>('SELECT * FROM outbox_ops WHERE op_id = ?', result.opId);
      if (row === null) { summary.unknown++; continue; }
      if (row.state === 'acked' || row.state === 'conflict' || row.state === 'rejected') continue;
      if (result.status === 'applied') {
        const outcome = result.outcome;
        // A structure operation (Milestone 1021) is reconciled first: the Hub's outcome is adopted, and a property value that lost is a conflict the owner sees, with the reason.
        const lost = isStructureOpType(row.op_type) ? await reconcileApplied(c, ctx, row, outcome) : null;
        if (isOwnerOpType(row.op_type)) await reconcileOwnerApplied(c, row, outcome);
        const conflict = outcome.status === 'conflict-copied' || outcome.deletedEdit === true || lost !== null;
        await c.run('UPDATE outbox_ops SET state = ?, status = ?, conflict_copy_id = ?, deleted_edit = ?, applied_seq = ?, reason = ?, message = ?, updated_at = ? WHERE op_id = ?',
          conflict ? 'conflict' : 'acked', outcome.status ?? 'applied', outcome.conflictCopyId ?? null, outcome.deletedEdit === true ? 1 : 0, result.appliedSeq, lost?.reason ?? null, lost?.message ?? null, at, row.op_id);
        if (conflict) summary.conflicts++; else summary.applied++;
        if (outcome.conflictCopyId !== undefined) summary.conflictCopyIds.push(outcome.conflictCopyId);
      } else if (result.status === 'duplicate') {
        if (isStructureOpType(row.op_type)) await reconcileApplied(c, ctx, row, undefined);
        if (isOwnerOpType(row.op_type)) await reconcileOwnerApplied(c, row, undefined);
        await c.run("UPDATE outbox_ops SET state = 'acked', status = 'duplicate', applied_seq = ?, updated_at = ? WHERE op_id = ?", result.appliedSeq, at, row.op_id);
        summary.duplicates++;
      } else {
        await c.run("UPDATE outbox_ops SET state = 'rejected', reason = ?, message = ?, updated_at = ? WHERE op_id = ?", result.reason, result.message.slice(0, 300), at, row.op_id);
        summary.rejected++;
        if (isStructureOpType(row.op_type)) await reconcileRejected(c, ctx, row);
        if (isOwnerOpType(row.op_type)) await reconcileOwnerRejected(c, row, result.reason);
        if (row.item_id !== null && !isOwnerOpType(row.op_type) && (!isStructureOpType(row.op_type) || row.op_type === 'journal.open')) {
          // The refused edit leaves the optimistic row (nothing else is queued): the record stays in the outbox until dismissed. A refused create keeps its row, flagged failed.
          if (row.op_type === 'item.create') await c.run("UPDATE items SET sync_state = 'failed' WHERE item_id = ?", row.item_id);
          else if (row.op_type === 'journal.open') {
            // A refused open keeps the entry it created as `failed` until dismissed; one that restored a trashed entry reverts to its base.
            const kept = await itemRow(c, row.item_id);
            if (kept !== null && kept.base_json !== null) { if (!await hasLiveItemOps(c, row.item_id)) await revertOptimistic(c, row.item_id); } else await c.run("UPDATE items SET sync_state = 'failed' WHERE item_id = ?", row.item_id);
          } else if (!await hasLiveItemOps(c, row.item_id)) await revertOptimistic(c, row.item_id);
        }
      }
      if (row.item_id !== null) touched.add(row.item_id);
    }
    for (const itemId of touched) {
      const row = await itemRow(c, itemId);
      if (row === null || row.sync_state === 'failed') continue;
      if (!await hasLiveItemOps(c, itemId)) await c.run("UPDATE items SET sync_state = 'synced', base_json = NULL WHERE item_id = ?", itemId);
    }
    summary.itemIds.push(...touched);
    // Acknowledged records are history: keep the newest ones for the "what happened" list.
    await c.run("DELETE FROM outbox_ops WHERE state = 'acked' AND ord NOT IN (SELECT ord FROM outbox_ops WHERE state = 'acked' ORDER BY ord DESC LIMIT ?)", ACKED_KEEP);
  });
  if (summary.itemIds.length > 0) ctx.emit({ kind: 'items', itemIds: summary.itemIds });
  ctx.emit({ kind: 'outbox' });
  return summary;
}

export async function listOps(ctx: ReplicaContext, states?: readonly OpState[]): Promise<ReplicaOp[]> {
  const rows = states === undefined || states.length === 0
    ? await ctx.db.all<OpRow>('SELECT * FROM outbox_ops ORDER BY ord')
    : await ctx.db.all<OpRow>(`SELECT * FROM outbox_ops WHERE state IN (${states.map(() => '?').join(', ')}) ORDER BY ord`, ...states);
  return rows.map(toOp);
}

/** Removes a `conflict` or `rejected` record after the owner has seen it. A refused create takes its local item (and any local document edits) with it. */
export async function dismissOp(ctx: ReplicaContext, opId: string): Promise<boolean> {
  let removedBlobs: string[] = [];
  const row = await inTransaction(ctx, async (c) => {
    const found = await c.first<OpRow>('SELECT * FROM outbox_ops WHERE op_id = ?', opId);
    if (found === null) return null;
    if (found.state !== 'conflict' && found.state !== 'rejected' && found.state !== 'acked') throw new ReplicaError('invalid', 'Only a finished operation can be dismissed.');
    await c.run('DELETE FROM outbox_ops WHERE op_id = ?', opId);
    // A refused create, or a refused journal open that made the entry here, takes its local item with it.
    const made = found.op_type === 'journal.open' && found.item_id !== null && (await itemRow(c, found.item_id))?.sync_state === 'failed';
    if (found.state === 'rejected' && (found.op_type === 'item.create' || made) && found.item_id !== null) {
      await c.run('DELETE FROM outbox_ops WHERE item_id = ?', found.item_id);
      removedBlobs = await removeItem(c, ctx, found.item_id);
    }
    return found;
  });
  if (row === null) return false;
  for (const sha of removedBlobs) await ctx.files.delete(sha);
  ctx.emit({ kind: 'outbox' });
  if (row.item_id !== null) ctx.emit({ kind: 'items', itemIds: [row.item_id] });
  return true;
}

export async function outboxSummary(c: SqlConnection): Promise<OutboxSummary> {
  const ops: Record<OpState, number> = { pending: 0, inflight: 0, acked: 0, conflict: 0, rejected: 0 };
  for (const r of await c.all<{ state: OpState; n: number }>('SELECT state, COUNT(*) AS n FROM outbox_ops GROUP BY state')) ops[r.state] = r.n;
  const docUpdates = { pending: 0, inflight: 0, failed: 0 };
  for (const r of await c.all<{ state: 'pending' | 'inflight' | 'failed'; n: number }>('SELECT state, COUNT(*) AS n FROM doc_pending GROUP BY state')) docUpdates[r.state] = r.n;
  return { ops, docUpdates };
}

export async function hasPendingChanges(c: SqlConnection): Promise<boolean> {
  const s = await outboxSummary(c);
  return s.ops.pending + s.ops.inflight + s.docUpdates.pending + s.docUpdates.inflight + s.docUpdates.failed > 0;
}
