import type { SaveSphereItem, SaveSphereLink, SaveSphereOwnerOp, SaveSphereReplicaOp, SaveSphereReplicaOpEnvelope, SaveSphereReplicaOpOutcome } from '@dude-devtools/contracts/hub';
import { applyResurfaceAction } from '@dude-devtools/savesphere/resurface/model';
import type { SqlConnection } from '../storage/sql';
import { commentRow, threadRow } from './comments';
import type { CommentPrior, ThreadPrior } from './comments';
import { itemRow } from './context';

/**
 * What the Hub's answers and the feed do to an unsent owner operation (32-SS6, Milestone 1080), the twin of the second half of the Agent's `replica-owner-ops.ts` (the writes are in `owner-edits.ts`; apart so the outbox and
 * the feed can use this without a cycle). `outbox.ts` calls `reconcileOwnerApplied` / `reconcileOwnerRejected` inside its result transaction: applied clears the pending state, rejected puts the confirmed state back unless a
 * later live operation stands on the same thing. A refused write leaves its text in the outbox record until dismissed.
 */

export interface OwnerOpRow { op_id: string; op_type: string; item_id: string | null; envelope: string }

export const isOwnerOpType = (type: string): boolean => /^(comment|link|collection)\./.test(type) || type === 'resurface.set' || type === 'pins.unset' || type === 'item.resolve-review';
/** The operations that change item columns of their own (`items.pins`, `resurface`, the review flags). */
const ITEM_OWNER_OPS = "('resurface.set', 'pins.unset', 'item.resolve-review')";

const envelopeOf = (row: OwnerOpRow): SaveSphereReplicaOpEnvelope => JSON.parse(row.envelope) as SaveSphereReplicaOpEnvelope;

// ---- Which live operations touch the same thing ---------------------------------------------------------------------------------------------------

function keysOf(op: SaveSphereReplicaOp): string[] {
  switch (op.type) {
    case 'comment.create': return [`comment:${op.commentId}`, `thread:${op.threadId}`];
    case 'comment.edit': case 'comment.delete': return [`comment:${op.commentId}`];
    case 'comment.thread-resolve': case 'comment.thread-reopen': return [`thread:${op.threadId}`];
    case 'link.create': return op.id === undefined ? [] : [`link:${op.id}`];
    case 'link.update': case 'link.remove': return [`link:${op.id}`];
    case 'collection.create': case 'collection.rename': case 'collection.move': case 'collection.trash': case 'collection.restore': return [`collection:${op.id}`];
    default: return [];
  }
}

/** The keys other unsent operations touch (the answered one excluded). */
async function liveKeys(c: SqlConnection, exceptOpId: string): Promise<Set<string>> {
  const rows = await c.all<{ envelope: string }>("SELECT envelope FROM outbox_ops WHERE state IN ('pending', 'inflight') AND op_id <> ?", exceptOpId);
  return new Set(rows.flatMap((r) => keysOf((JSON.parse(r.envelope) as SaveSphereReplicaOpEnvelope).op)));
}

// ---- Resurfacing, pins and "mark reviewed" --------------------------------------------------------------------------------------------------------

export interface OwnerBase {
  pins: SaveSphereItem['pins'] | null;
  resurface: SaveSphereItem['resurface'] | null;
  needsReview: number;
  deletedEdit: number;
}

export type ItemOwnerOp = Extract<SaveSphereOwnerOp, { type: 'resurface.set' | 'pins.unset' | 'item.resolve-review' }>;

const emptyToNull = <T extends object>(value: T): T | null => (Object.keys(value).length === 0 ? null : value);
const json = (value: object | null | undefined): string | null => (value == null ? null : JSON.stringify(value));

/** What one operation does to the item's owner columns, as the Hub will do it (a resurfacing choice as of the envelope's time). */
export function applyItemOp(state: OwnerBase, op: ItemOwnerOp, at: string): OwnerBase {
  if (op.type === 'item.resolve-review') return { ...state, needsReview: 0, deletedEdit: 0 };
  if (op.type === 'pins.unset') {
    const pins = Object.fromEntries(Object.entries(state.pins ?? {}).filter(([field]) => !(op.fields as readonly string[]).includes(field))) as NonNullable<OwnerBase['pins']>;
    return { ...state, pins: emptyToNull(pins) };
  }
  if (op.action === 'undo') return { ...state, resurface: null };
  const next = applyResurfaceAction(state.resurface, { action: op.action, until: op.until }, at);
  return next.ok ? { ...state, resurface: emptyToNull(next.attr) } : state;
}

export async function readOwnerState(c: SqlConnection, itemId: string): Promise<OwnerBase> {
  const row = (await itemRow(c, itemId))!;
  return {
    pins: row.pins === null ? null : JSON.parse(row.pins) as OwnerBase['pins'],
    resurface: row.resurface === null ? null : JSON.parse(row.resurface) as OwnerBase['resurface'],
    needsReview: row.needs_review,
    deletedEdit: row.deleted_edit,
  };
}

export async function writeOwnerState(c: SqlConnection, itemId: string, state: OwnerBase): Promise<void> {
  await c.run('UPDATE items SET pins = ?, resurface = ?, needs_review = ?, deleted_edit = ? WHERE item_id = ?', json(state.pins), json(state.resurface), state.needsReview, state.deletedEdit, itemId);
}

export async function writeOwnerBase(c: SqlConnection, itemId: string, base: OwnerBase | null): Promise<void> {
  await c.run('UPDATE items SET owner_base_json = ? WHERE item_id = ?', base === null ? null : JSON.stringify(base), itemId);
}

async function liveItemOps(c: SqlConnection, itemId: string, exceptOpId = ''): Promise<Array<{ op: ItemOwnerOp; at: string }>> {
  const rows = await c.all<{ envelope: string }>(`SELECT envelope FROM outbox_ops WHERE item_id = ? AND state IN ('pending', 'inflight') AND op_type IN ${ITEM_OWNER_OPS} AND op_id <> ? ORDER BY ord`, itemId, exceptOpId);
  return rows.map((r) => { const e = JSON.parse(r.envelope) as SaveSphereReplicaOpEnvelope; return { op: e.op as ItemOwnerOp, at: e.at }; });
}

/** After a feed row wrote the Hub's item: the unsent choices stand on top of it, and it becomes what a refusal restores. */
export async function reapplyOwnerItemOps(c: SqlConnection, itemId: string): Promise<void> {
  const live = await liveItemOps(c, itemId);
  if (live.length === 0) { await writeOwnerBase(c, itemId, null); return; }
  const base = await readOwnerState(c, itemId);
  await writeOwnerBase(c, itemId, base);
  await writeOwnerState(c, itemId, live.reduce((state, { op, at }) => applyItemOp(state, op, at), base));
}

// ---- Links ----------------------------------------------------------------------------------------------------------------------------------------

export interface LinkDbRow {
  link_id: string; kind: string; source: string; from_item_id: string; from_block_id: string | null; to_item_id: string | null; to_block_id: string | null; target_text: string | null; label: string | null; created_at: string;
  local_derived: number; sync_state: 'synced' | 'pending'; base_json: string | null;
}
export const linkRow = (c: SqlConnection, id: string): Promise<LinkDbRow | null> => c.first<LinkDbRow>('SELECT * FROM links WHERE link_id = ?', id);

async function restoreLink(c: SqlConnection, linkId: string): Promise<void> {
  const stashed = await c.first<{ body: string }>('SELECT body FROM removed_links WHERE link_id = ?', linkId);
  if (stashed === null) return;
  const l = JSON.parse(stashed.body) as LinkDbRow;
  await c.run(
    'INSERT OR IGNORE INTO links(link_id, kind, source, from_item_id, from_block_id, to_item_id, to_block_id, target_text, label, created_at, local_derived, sync_state, base_json) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    l.link_id, l.kind, l.source, l.from_item_id, l.from_block_id, l.to_item_id, l.to_block_id, l.target_text, l.label, l.created_at, l.local_derived, l.sync_state, l.base_json,
  );
  await c.run('DELETE FROM removed_links WHERE link_id = ?', linkId);
}

/** A feed link while a local change is unsent: true when the row must not be written. A pending removal keeps the link gone (the stash follows the Hub); a pending label keeps the local one and remembers the Hub's. */
export async function holdsFeedLink(c: SqlConnection, link: SaveSphereLink): Promise<boolean> {
  if (await c.first('SELECT 1 AS x FROM removed_links WHERE link_id = ?', link.id) !== null) return true;
  const row = await linkRow(c, link.id);
  if (row === null || row.base_json === null) return false;
  await c.run('UPDATE links SET base_json = ? WHERE link_id = ?', JSON.stringify({ label: link.label }), link.id);
  return true;
}

export async function dropRemovedLink(c: SqlConnection, linkId: string): Promise<void> {
  await c.run('DELETE FROM removed_links WHERE link_id = ?', linkId);
}

// ---- Collections ----------------------------------------------------------------------------------------------------------------------------------

export interface CollectionDbRow {
  collection_id: string; kind: string; name: string; parent_id: string | null; sort: number; revision: number; created_at: string; updated_at: string; trashed_at: string | null;
  sync_state: 'synced' | 'pending'; base_json: string | null;
}
export interface CollectionBase { name: string; parentId: string | null; trashedAt: string | null }

export const collectionRow = (c: SqlConnection, id: string): Promise<CollectionDbRow | null> => c.first<CollectionDbRow>('SELECT * FROM collections WHERE collection_id = ?', id);

// ---- What the Hub's answer does -------------------------------------------------------------------------------------------------------------------

/** The thread is no longer pending once nothing unsent touches it. */
async function settleThread(c: SqlConnection, threadId: string, others: ReadonlySet<string>): Promise<void> {
  if (!others.has(`thread:${threadId}`)) await c.run('UPDATE comment_threads SET local = 0, prior_json = NULL WHERE id = ?', threadId);
}

/** APPLIED (or a `duplicate`, without an outcome). Returns nothing to report: none of these can lose a value. */
export async function reconcileOwnerApplied(c: SqlConnection, row: OwnerOpRow, outcome: SaveSphereReplicaOpOutcome | undefined): Promise<void> {
  const envelope = envelopeOf(row);
  const op = envelope.op;
  const others = await liveKeys(c, row.op_id);
  switch (op.type) {
    case 'comment.create': case 'comment.edit': {
      if (!others.has(`comment:${op.commentId}`)) await c.run('UPDATE comments SET local = 0, prior_json = NULL WHERE id = ?', op.commentId);
      if (op.type === 'comment.create') await settleThread(c, op.threadId, others);
      break;
    }
    case 'comment.delete': {
      const thread = (await commentRow(c, op.commentId))?.thread_id;
      await c.run('DELETE FROM comments WHERE id = ?', op.commentId);
      if (thread !== undefined) await c.run('DELETE FROM comment_threads WHERE id = ? AND withdrawn = 1 AND NOT EXISTS (SELECT 1 FROM comments c WHERE c.thread_id = comment_threads.id)', thread);
      break;
    }
    case 'comment.thread-resolve': case 'comment.thread-reopen': await settleThread(c, op.threadId, others); break;
    case 'resurface.set': case 'pins.unset': case 'item.resolve-review': {
      const itemId = row.item_id!;
      const base = (await itemRow(c, itemId))?.owner_base_json;
      if (base == null) break;
      // The confirmed state now includes this choice; with nothing left unsent there is nothing to restore.
      await writeOwnerBase(c, itemId, (await liveItemOps(c, itemId, row.op_id)).length === 0 ? null : applyItemOp(JSON.parse(base) as OwnerBase, op, envelope.at));
      break;
    }
    case 'link.create': {
      if (op.id === undefined) break;
      // The Hub already had an identical link: its own row comes through the feed.
      if (outcome?.linkId !== undefined && outcome.linkId !== op.id) await c.run('DELETE FROM links WHERE link_id = ?', op.id);
      else if (!others.has(`link:${op.id}`)) await c.run("UPDATE links SET sync_state = 'synced', base_json = NULL WHERE link_id = ?", op.id);
      break;
    }
    case 'link.update': if (!others.has(`link:${op.id}`)) await c.run("UPDATE links SET sync_state = 'synced', base_json = NULL WHERE link_id = ?", op.id); break;
    case 'link.remove': await dropRemovedLink(c, op.id); break;
    case 'collection.create': case 'collection.rename': case 'collection.move': case 'collection.trash': case 'collection.restore':
      if (!others.has(`collection:${op.id}`)) await c.run("UPDATE collections SET sync_state = 'synced', base_json = NULL WHERE collection_id = ?", op.id);
      break;
    default: break;
  }
}

/** REJECTED. The operation's row has already left the live states. */
export async function reconcileOwnerRejected(c: SqlConnection, row: OwnerOpRow, reason: string): Promise<void> {
  const op = envelopeOf(row).op;
  const others = await liveKeys(c, row.op_id);
  switch (op.type) {
    case 'comment.create': {
      await c.run('DELETE FROM comments WHERE id = ?', op.commentId);
      if (op.anchor !== undefined) {
        await c.run('DELETE FROM comments WHERE thread_id = ?', op.threadId);
        await c.run('DELETE FROM comment_threads WHERE id = ?', op.threadId);
      }
      break;
    }
    case 'comment.edit': {
      if (others.has(`comment:${op.commentId}`)) break;
      const prior = (await commentRow(c, op.commentId))?.prior_json;
      if (prior == null) break;
      const before = JSON.parse(prior) as CommentPrior;
      await c.run('UPDATE comments SET body = ?, edited_at = ?, local = 0, prior_json = NULL WHERE id = ?', before.body, before.editedAt, op.commentId);
      break;
    }
    case 'comment.delete': {
      await c.run('UPDATE comments SET withdrawn = 0 WHERE id = ?', op.commentId);
      await c.run('UPDATE comment_threads SET withdrawn = 0 WHERE id = (SELECT thread_id FROM comments WHERE id = ?)', op.commentId);
      break;
    }
    case 'comment.thread-resolve': case 'comment.thread-reopen': {
      if (others.has(`thread:${op.threadId}`)) break;
      const prior = (await threadRow(c, op.threadId))?.prior_json;
      if (prior == null) break;
      const before = JSON.parse(prior) as ThreadPrior;
      await c.run('UPDATE comment_threads SET resolved_at = ?, resolved_by_kind = ?, resolved_by_name = ?, updated_at = ?, local = 0, prior_json = NULL WHERE id = ?',
        before.resolvedAt, before.resolvedByKind, before.resolvedByName, before.updatedAt, op.threadId);
      break;
    }
    case 'resurface.set': case 'pins.unset': case 'item.resolve-review': {
      const itemId = row.item_id!;
      const stored = (await itemRow(c, itemId))?.owner_base_json;
      if (stored == null) break;
      const live = await liveItemOps(c, itemId, row.op_id);
      await writeOwnerState(c, itemId, live.reduce((state, next) => applyItemOp(state, next.op, next.at), JSON.parse(stored) as OwnerBase));
      if (live.length === 0) await writeOwnerBase(c, itemId, null);
      break;
    }
    case 'link.create': if (op.id !== undefined) await c.run("DELETE FROM links WHERE link_id = ? AND sync_state = 'pending'", op.id); break;
    case 'link.update': {
      if (others.has(`link:${op.id}`)) break;
      const prior = (await linkRow(c, op.id))?.base_json;
      if (prior != null) await c.run("UPDATE links SET label = ?, sync_state = 'synced', base_json = NULL WHERE link_id = ?", (JSON.parse(prior) as { label: string | null }).label, op.id);
      break;
    }
    case 'link.remove': if (reason === 'not-found') await dropRemovedLink(c, op.id); else await restoreLink(c, op.id); break;
    case 'collection.create': {
      await c.run("DELETE FROM collections WHERE collection_id = ? AND sync_state = 'pending'", op.id);
      await c.run('DELETE FROM item_collections WHERE collection_id = ?', op.id);
      break;
    }
    case 'collection.rename': case 'collection.move': case 'collection.trash': case 'collection.restore': {
      if (others.has(`collection:${op.id}`)) break;
      const prior = (await collectionRow(c, op.id))?.base_json;
      if (prior == null) break;
      const before = JSON.parse(prior) as CollectionBase;
      await c.run("UPDATE collections SET name = ?, parent_id = ?, kind = ?, trashed_at = ?, sync_state = 'synced', base_json = NULL WHERE collection_id = ?",
        before.name, before.parentId, before.parentId === null ? 'notebook' : 'collection', before.trashedAt, op.id);
      break;
    }
    default: break;
  }
}

/**
 * Whether an outbox operation waits for its item's document updates: a comment anchored in note text, ink or a canvas, which the Hub checks against its own document. A document the Hub refused for now (`last_error`) holds
 * nothing back, so one broken document cannot stall the outbox.
 */
export async function waitsForDocUpdates(c: SqlConnection, op: SaveSphereReplicaOp): Promise<boolean> {
  if (op.type !== 'comment.create' || op.anchor === undefined) return false;
  if (op.anchor.kind !== 'text' && op.anchor.kind !== 'ink' && op.anchor.kind !== 'canvas') return false;
  return await c.first(
    "SELECT 1 AS x FROM doc_pending p JOIN docs d ON d.doc_id = p.doc_id WHERE p.item_id = ? AND p.state IN ('pending', 'inflight') AND d.kind IN ('note-body', 'canvas') AND d.last_error IS NULL LIMIT 1", op.itemId,
  ) !== null;
}
