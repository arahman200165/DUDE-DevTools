import { SAVESPHERE_COMMENT_LIMITS } from '@dude-devtools/contracts/hub';
import type { SaveSphereCommentAnchorInput, SaveSphereItem, SaveSphereLink, SaveSphereOwnerOp, SaveSphereReplicaOp, SaveSphereReplicaOpEnvelope, SaveSphereReplicaOpOutcome } from '@dude-devtools/contracts/hub';
import {
  COLLECTION_DEPTH_MAX, LINKS_PER_ITEM_MAX, LINK_LABEL_MAX_LENGTH, applyResurfaceAction, isValidCollectionName, parseCommentAnchor, parseResurface, resurfaceEqual,
} from '@dude-devtools/savesphere';
import type { ResurfaceAction } from '@dude-devtools/savesphere';
import { allRows, getRow, transaction } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { commentRow, threadRow } from './replica-comments.js';
import type { CommentPrior, ThreadPrior } from './replica-comments.js';
import type { ReplicaContext } from './replica-context.js';
import { isoNow, itemRow, readItem } from './replica-context.js';
import { enqueue } from './replica-outbox.js';
import { ReplicaError } from './replica-types.js';
import type { ReplicaItem } from './replica-types.js';

/**
 * The offline owner operations (32-SS6, Milestone 1080, spike 1053): comments, resurfacing choices, pin removal, "mark reviewed", manual links and notebook changes. Each writes its optimistic rows and appends ONE outbox
 * operation in one transaction; the Hub applies it through the services of its owner routes. `replica-outbox.ts` calls `reconcileOwnerApplied` / `reconcileOwnerRejected` inside its result transaction: applied clears the
 * pending state, rejected puts the confirmed state back unless a later live operation stands on the same thing. A refused write leaves its text in the outbox record until dismissed.
 */

export interface OwnerOpRow { op_id: string; op_type: string; item_id: string | null; envelope: string }

export const isOwnerOpType = (type: string): boolean => /^(comment|link|collection)\./.test(type) || type === 'resurface.set' || type === 'pins.unset' || type === 'item.resolve-review';
/** The operations that change item columns of their own (`items.pins`, `resurface`, the review flags). */
const ITEM_OWNER_OPS = "('resurface.set', 'pins.unset', 'item.resolve-review')";

const invalid = (message: string): ReplicaError => new ReplicaError('invalid', message);
const notFound = (message: string): ReplicaError => new ReplicaError('not-found', message);

function requireItem(ctx: ReplicaContext, itemId: string): ReplicaItem {
  const item = readItem(ctx.db, itemId);
  if (item === null) throw new ReplicaError('unknown-item', 'This item is not on this device.');
  return item;
}

function announce(ctx: ReplicaContext, itemIds: readonly string[]): void {
  if (itemIds.length > 0) ctx.emit({ kind: 'items', itemIds: [...itemIds] });
  ctx.emit({ kind: 'outbox' });
}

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
function liveKeys(db: Db, exceptOpId: string): Set<string> {
  const rows = allRows<{ envelope: string }>(db.prepare("SELECT envelope FROM outbox_ops WHERE state IN ('pending', 'inflight') AND op_id <> ?"), exceptOpId);
  return new Set(rows.flatMap((r) => keysOf((JSON.parse(r.envelope) as SaveSphereReplicaOpEnvelope).op)));
}

// ---- Comments -------------------------------------------------------------------------------------------------------------------------------------

function checkBody(body: string): void {
  if (typeof body !== 'string' || body.trim() === '' || body.length > SAVESPHERE_COMMENT_LIMITS.bodyMax || body.includes('\u0000')) throw invalid('A comment is 1 to 10,000 characters of text.');
}

function checkRoom(db: Db, itemId: string): void {
  const n = getRow<{ n: number }>(db.prepare('SELECT COUNT(*) AS n FROM comments WHERE item_id = ? AND withdrawn = 0'), itemId)?.n ?? 0;
  if (n >= SAVESPHERE_COMMENT_LIMITS.commentsPerItem) throw new ReplicaError('limit', 'This item has as many comments as it can hold.');
}

/** The owner's name as the Hub last wrote it here; the replica is told no other way. */
const ownerName = (db: Db): string => getRow<{ author_name: string }>(db.prepare('SELECT author_name FROM comments WHERE mine = 1 AND local = 0 ORDER BY created_at DESC LIMIT 1'))?.author_name ?? 'You';

function insertComment(db: Db, at: string, itemId: string, threadId: string, commentId: string, body: string): void {
  db.prepare("INSERT INTO comments(id, thread_id, item_id, author_kind, author_name, mine, body, created_at, local) VALUES(?, ?, ?, 'owner', ?, 1, ?, ?, 1)")
    .run(commentId, threadId, itemId, ownerName(db), body, at);
}

export interface NewCommentResult { opId: string; threadId: string; commentId: string }

/** A new thread. `quote` is what the screen selected, shown until the Hub derives its own; it is never sent for a text or canvas anchor. */
export function createCommentThread(ctx: ReplicaContext, input: { itemId: string; anchor: SaveSphereCommentAnchorInput; body: string; quote?: string }): NewCommentResult {
  const { db } = ctx;
  requireItem(ctx, input.itemId);
  checkBody(input.body);
  const parsed = parseCommentAnchor(input.anchor);
  if (parsed === null) throw invalid('That anchor is not valid.');
  checkRoom(db, input.itemId);
  const threadId = ctx.newId();
  const commentId = ctx.newId();
  const at = isoNow(ctx);
  const quote = (parsed.anchor.kind === 'pdf' ? parsed.quote : input.quote ?? '').slice(0, SAVESPHERE_COMMENT_LIMITS.quoteMax);
  const opId = transaction(db, () => {
    db.prepare('INSERT INTO comment_threads(id, item_id, anchor, quote, created_at, updated_at, local) VALUES(?, ?, ?, ?, ?, ?, 1)').run(threadId, input.itemId, JSON.stringify(parsed.anchor), quote, at, at);
    insertComment(db, at, input.itemId, threadId, commentId, input.body);
    return enqueue(ctx, { type: 'comment.create', itemId: input.itemId, threadId, commentId, body: input.body, anchor: input.anchor }, input.itemId);
  });
  announce(ctx, [input.itemId]);
  return { opId, threadId, commentId };
}

function liveThread(db: Db, itemId: string, threadId: string): NonNullable<ReturnType<typeof threadRow>> {
  const row = threadRow(db, threadId);
  if (row === undefined || row.item_id !== itemId || row.withdrawn === 1) throw notFound('That thread is not on this device.');
  return row;
}

function liveComment(db: Db, itemId: string, commentId: string): NonNullable<ReturnType<typeof commentRow>> {
  const row = commentRow(db, commentId);
  if (row === undefined || row.item_id !== itemId || row.withdrawn === 1) throw notFound('That comment is not on this device.');
  return row;
}

export function replyToThread(ctx: ReplicaContext, input: { itemId: string; threadId: string; body: string }): NewCommentResult {
  const { db } = ctx;
  requireItem(ctx, input.itemId);
  liveThread(db, input.itemId, input.threadId);
  checkBody(input.body);
  checkRoom(db, input.itemId);
  const commentId = ctx.newId();
  const at = isoNow(ctx);
  const opId = transaction(db, () => {
    insertComment(db, at, input.itemId, input.threadId, commentId, input.body);
    return enqueue(ctx, { type: 'comment.create', itemId: input.itemId, threadId: input.threadId, commentId, body: input.body }, input.itemId);
  });
  announce(ctx, [input.itemId]);
  return { opId, threadId: input.threadId, commentId };
}

/** `opId` is null when nothing changed (also for the other operations below). */
export function editComment(ctx: ReplicaContext, input: { itemId: string; commentId: string; body: string }): { opId: string | null } {
  const { db } = ctx;
  const row = liveComment(db, input.itemId, input.commentId);
  if (row.mine !== 1) throw invalid('Only your own comment can be changed.');
  checkBody(input.body);
  if (row.body === input.body) return { opId: null };
  const opId = transaction(db, () => {
    const prior: CommentPrior = { body: row.body, editedAt: row.edited_at };
    db.prepare('UPDATE comments SET body = ?, edited_at = ?, local = 1, prior_json = COALESCE(prior_json, ?) WHERE id = ?').run(input.body, isoNow(ctx), JSON.stringify(prior), input.commentId);
    return enqueue(ctx, { type: 'comment.edit', itemId: input.itemId, commentId: input.commentId, body: input.body }, input.itemId);
  });
  announce(ctx, [input.itemId]);
  return { opId };
}

/** The owner removes any comment; a thread goes with its last one. */
export function deleteComment(ctx: ReplicaContext, input: { itemId: string; commentId: string }): { opId: string } {
  const { db } = ctx;
  const row = liveComment(db, input.itemId, input.commentId);
  const opId = transaction(db, () => {
    db.prepare('UPDATE comments SET withdrawn = 1 WHERE id = ?').run(input.commentId);
    db.prepare('UPDATE comment_threads SET withdrawn = 1 WHERE id = ? AND NOT EXISTS (SELECT 1 FROM comments c WHERE c.thread_id = comment_threads.id AND c.withdrawn = 0)').run(row.thread_id);
    return enqueue(ctx, { type: 'comment.delete', itemId: input.itemId, commentId: input.commentId }, input.itemId);
  });
  announce(ctx, [input.itemId]);
  return { opId };
}

export function setThreadResolved(ctx: ReplicaContext, input: { itemId: string; threadId: string; resolved: boolean }): { opId: string | null } {
  const { db } = ctx;
  const row = liveThread(db, input.itemId, input.threadId);
  if ((row.resolved_at !== null) === input.resolved) return { opId: null };
  const at = isoNow(ctx);
  const opId = transaction(db, () => {
    const prior: ThreadPrior = { resolvedAt: row.resolved_at, resolvedByKind: row.resolved_by_kind, resolvedByName: row.resolved_by_name, updatedAt: row.updated_at };
    db.prepare('UPDATE comment_threads SET resolved_at = ?, resolved_by_kind = ?, resolved_by_name = ?, updated_at = ?, local = 1, prior_json = COALESCE(prior_json, ?) WHERE id = ?')
      .run(input.resolved ? at : null, input.resolved ? 'owner' : null, input.resolved ? ownerName(db) : null, at, JSON.stringify(prior), input.threadId);
    return enqueue(ctx, { type: input.resolved ? 'comment.thread-resolve' : 'comment.thread-reopen', itemId: input.itemId, threadId: input.threadId }, input.itemId);
  });
  announce(ctx, [input.itemId]);
  return { opId };
}

// ---- Resurfacing, pins and "mark reviewed" --------------------------------------------------------------------------------------------------------

interface OwnerBase {
  pins: SaveSphereItem['pins'] | null;
  resurface: SaveSphereItem['resurface'] | null;
  needsReview: number;
  deletedEdit: number;
}

type ItemOwnerOp = Extract<SaveSphereOwnerOp, { type: 'resurface.set' | 'pins.unset' | 'item.resolve-review' }>;

const emptyToNull = <T extends object>(value: T): T | null => (Object.keys(value).length === 0 ? null : value);
const json = (value: object | null | undefined): string | null => (value == null ? null : JSON.stringify(value));

/** What one operation does to the item's owner columns, as the Hub will do it (a resurfacing choice as of the envelope's time). */
function applyItemOp(state: OwnerBase, op: ItemOwnerOp, at: string): OwnerBase {
  if (op.type === 'item.resolve-review') return { ...state, needsReview: 0, deletedEdit: 0 };
  if (op.type === 'pins.unset') {
    const pins = Object.fromEntries(Object.entries(state.pins ?? {}).filter(([field]) => !(op.fields as readonly string[]).includes(field))) as NonNullable<OwnerBase['pins']>;
    return { ...state, pins: emptyToNull(pins) };
  }
  if (op.action === 'undo') return { ...state, resurface: null };
  const next = applyResurfaceAction(state.resurface, { action: op.action, until: op.until }, at);
  return next.ok ? { ...state, resurface: emptyToNull(next.attr) } : state;
}

function readState(db: Db, itemId: string): OwnerBase {
  const row = itemRow(db, itemId)!;
  return {
    pins: row.pins === null ? null : JSON.parse(row.pins) as OwnerBase['pins'],
    resurface: row.resurface === null ? null : JSON.parse(row.resurface) as OwnerBase['resurface'],
    needsReview: row.needs_review,
    deletedEdit: row.deleted_edit,
  };
}

function writeState(db: Db, itemId: string, state: OwnerBase): void {
  db.prepare('UPDATE items SET pins = ?, resurface = ?, needs_review = ?, deleted_edit = ? WHERE item_id = ?').run(json(state.pins), json(state.resurface), state.needsReview, state.deletedEdit, itemId);
}

const writeOwnerBase = (db: Db, itemId: string, base: OwnerBase | null): void => {
  db.prepare('UPDATE items SET owner_base_json = ? WHERE item_id = ?').run(base === null ? null : JSON.stringify(base), itemId);
};

function liveItemOps(db: Db, itemId: string, exceptOpId = ''): Array<{ op: ItemOwnerOp; at: string }> {
  return allRows<{ envelope: string }>(db.prepare(`SELECT envelope FROM outbox_ops WHERE item_id = ? AND state IN ('pending', 'inflight') AND op_type IN ${ITEM_OWNER_OPS} AND op_id <> ? ORDER BY ord`), itemId, exceptOpId)
    .map((r) => { const e = JSON.parse(r.envelope) as SaveSphereReplicaOpEnvelope; return { op: e.op as ItemOwnerOp, at: e.at }; });
}

/** After a feed row wrote the Hub's item: the unsent choices stand on top of it, and it becomes what a refusal restores. */
export function reapplyOwnerItemOps(db: Db, itemId: string): void {
  const live = liveItemOps(db, itemId);
  if (live.length === 0) { writeOwnerBase(db, itemId, null); return; }
  const base = readState(db, itemId);
  writeOwnerBase(db, itemId, base);
  writeState(db, itemId, live.reduce((state, { op, at }) => applyItemOp(state, op, at), base));
}

function itemOp(ctx: ReplicaContext, itemId: string, op: ItemOwnerOp): string {
  const { db } = ctx;
  return transaction(db, () => {
    const before = readState(db, itemId);
    if (itemRow(db, itemId)!.owner_base_json === null) writeOwnerBase(db, itemId, before);
    writeState(db, itemId, applyItemOp(before, op, isoNow(ctx)));
    return enqueue(ctx, op, itemId);
  });
}

export function setResurface(ctx: ReplicaContext, itemId: string, action: ResurfaceAction | 'undo', until?: string): { opId: string | null; item: ReplicaItem } {
  const item = requireItem(ctx, itemId);
  if (action === 'undo') {
    if (resurfaceEqual(item.resurface, null)) return { opId: null, item };
  } else {
    const next = applyResurfaceAction(item.resurface, { action, until }, isoNow(ctx));
    if (!next.ok) throw invalid('A snooze needs a date in the future, at most a year away.');
    if (resurfaceEqual(parseResurface(item.resurface), next.attr)) return { opId: null, item };
  }
  const opId = itemOp(ctx, itemId, { type: 'resurface.set', itemId, action, ...(action === 'snooze' ? { until: until! } : {}) });
  announce(ctx, [itemId]);
  return { opId, item: requireItem(ctx, itemId) };
}

export function unsetPins(ctx: ReplicaContext, itemId: string, fields: ReadonlyArray<'title' | 'type' | 'tags' | 'destination'>): { opId: string | null; item: ReplicaItem } {
  const item = requireItem(ctx, itemId);
  const present = fields.filter((field) => item.pins?.[field] === true);
  if (present.length === 0) return { opId: null, item };
  const opId = itemOp(ctx, itemId, { type: 'pins.unset', itemId, fields: present });
  announce(ctx, [itemId]);
  return { opId, item: requireItem(ctx, itemId) };
}

/** "Mark reviewed": clears needs-review and edited-after-delete. */
export function resolveReview(ctx: ReplicaContext, itemId: string): { opId: string | null; item: ReplicaItem } {
  const item = requireItem(ctx, itemId);
  if (!item.needsReview && !item.deletedEdit) return { opId: null, item };
  const opId = itemOp(ctx, itemId, { type: 'item.resolve-review', id: itemId });
  announce(ctx, [itemId]);
  return { opId, item: requireItem(ctx, itemId) };
}

// ---- Manual links ---------------------------------------------------------------------------------------------------------------------------------

interface LinkDbRow {
  link_id: string; kind: string; source: string; from_item_id: string; from_block_id: string | null; to_item_id: string | null; to_block_id: string | null; target_text: string | null; label: string | null; created_at: string;
  local_derived: number; sync_state: 'synced' | 'pending'; base_json: string | null;
}
const linkRow = (db: Db, id: string): LinkDbRow | undefined => getRow<LinkDbRow>(db.prepare('SELECT * FROM links WHERE link_id = ?'), id);

function checkLabel(label: string | null | undefined): void {
  if (label != null && (label.length === 0 || label.length > LINK_LABEL_MAX_LENGTH)) throw invalid(`A link label is 1 to ${LINK_LABEL_MAX_LENGTH} characters.`);
}

/** Only an owner-authored `related` or `source` link is changed here; a derived one is edited in its document. */
function manualLink(db: Db, linkId: string): LinkDbRow {
  const row = linkRow(db, linkId);
  if (row === undefined) throw notFound('That link is not on this device.');
  if (row.source !== 'manual' || (row.kind !== 'related' && row.kind !== 'source')) throw invalid('Only a link you made can be changed.');
  return row;
}

export function createLink(ctx: ReplicaContext, input: { fromItemId: string; toItemId: string; kind: 'related' | 'source'; fromBlockId?: string | null; toBlockId?: string | null; label?: string | null }): { opId: string | null; linkId: string } {
  const { db } = ctx;
  requireItem(ctx, input.fromItemId);
  requireItem(ctx, input.toItemId);
  if (input.kind !== 'related' && input.kind !== 'source') throw invalid('A link you make is related or a source.');
  if (input.fromItemId === input.toItemId) throw invalid('An item cannot link to itself.');
  checkLabel(input.label);
  const from = input.fromBlockId ?? null;
  const to = input.toBlockId ?? null;
  const existing = getRow<{ link_id: string }>(
    db.prepare('SELECT link_id FROM links WHERE from_item_id = ? AND to_item_id = ? AND kind = ? AND from_block_id IS ? AND to_block_id IS ?'), input.fromItemId, input.toItemId, input.kind, from, to,
  );
  if (existing !== undefined) return { opId: null, linkId: existing.link_id };
  if ((getRow<{ n: number }>(db.prepare('SELECT COUNT(*) AS n FROM links WHERE from_item_id = ?'), input.fromItemId)?.n ?? 0) >= LINKS_PER_ITEM_MAX) throw new ReplicaError('limit', `An item owns at most ${LINKS_PER_ITEM_MAX} links.`);
  const id = ctx.newId();
  const opId = transaction(db, () => {
    db.prepare("INSERT INTO links(link_id, kind, source, from_item_id, from_block_id, to_item_id, to_block_id, label, created_at, sync_state) VALUES(?, ?, 'manual', ?, ?, ?, ?, ?, ?, 'pending')")
      .run(id, input.kind, input.fromItemId, from, input.toItemId, to, input.label ?? null, isoNow(ctx));
    return enqueue(ctx, { type: 'link.create', id, fromItemId: input.fromItemId, toItemId: input.toItemId, kind: input.kind, fromBlockId: from, toBlockId: to, label: input.label ?? null }, input.fromItemId);
  });
  announce(ctx, [input.fromItemId, input.toItemId]);
  return { opId, linkId: id };
}

export function updateLink(ctx: ReplicaContext, linkId: string, label: string | null): { opId: string | null } {
  const { db } = ctx;
  const row = manualLink(db, linkId);
  checkLabel(label);
  if (row.label === label) return { opId: null };
  const opId = transaction(db, () => {
    db.prepare("UPDATE links SET label = ?, sync_state = 'pending', base_json = COALESCE(base_json, ?) WHERE link_id = ?").run(label, JSON.stringify({ label: row.label }), linkId);
    return enqueue(ctx, { type: 'link.update', id: linkId, label }, row.from_item_id);
  });
  announce(ctx, [row.from_item_id]);
  return { opId };
}

export function removeLink(ctx: ReplicaContext, linkId: string): { opId: string } {
  const { db } = ctx;
  const row = manualLink(db, linkId);
  const opId = transaction(db, () => {
    db.prepare('INSERT OR REPLACE INTO removed_links(link_id, from_item_id, body) VALUES(?, ?, ?)').run(linkId, row.from_item_id, JSON.stringify(row));
    db.prepare('DELETE FROM links WHERE link_id = ?').run(linkId);
    return enqueue(ctx, { type: 'link.remove', id: linkId }, row.from_item_id);
  });
  announce(ctx, [row.from_item_id]);
  return { opId };
}

function restoreLink(db: Db, linkId: string): void {
  const stashed = getRow<{ body: string }>(db.prepare('SELECT body FROM removed_links WHERE link_id = ?'), linkId);
  if (stashed === undefined) return;
  const l = JSON.parse(stashed.body) as LinkDbRow;
  db.prepare(
    `INSERT OR IGNORE INTO links(link_id, kind, source, from_item_id, from_block_id, to_item_id, to_block_id, target_text, label, created_at, local_derived, sync_state, base_json) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(l.link_id, l.kind, l.source, l.from_item_id, l.from_block_id, l.to_item_id, l.to_block_id, l.target_text, l.label, l.created_at, l.local_derived, l.sync_state, l.base_json);
  db.prepare('DELETE FROM removed_links WHERE link_id = ?').run(linkId);
}

/**
 * A feed link while a local change is unsent: true when the row must not be written. A pending removal keeps the link gone (the stash follows the Hub); a pending label keeps the local one and remembers the Hub's.
 */
export function holdsFeedLink(db: Db, link: SaveSphereLink): boolean {
  if (getRow(db.prepare('SELECT 1 AS x FROM removed_links WHERE link_id = ?'), link.id) !== undefined) return true;
  const row = linkRow(db, link.id);
  if (row === undefined || row.base_json === null) return false;
  db.prepare('UPDATE links SET base_json = ? WHERE link_id = ?').run(JSON.stringify({ label: link.label }), link.id);
  return true;
}

export function dropRemovedLink(db: Db, linkId: string): void {
  db.prepare('DELETE FROM removed_links WHERE link_id = ?').run(linkId);
}

// ---- Notebooks and collections --------------------------------------------------------------------------------------------------------------------

interface CollectionDbRow {
  collection_id: string; kind: string; name: string; parent_id: string | null; sort: number; revision: number; created_at: string; updated_at: string; trashed_at: string | null;
  sync_state: 'synced' | 'pending'; base_json: string | null;
}
export interface CollectionBase { name: string; parentId: string | null; trashedAt: string | null }

const collectionRow = (db: Db, id: string): CollectionDbRow | undefined => getRow<CollectionDbRow>(db.prepare('SELECT * FROM collections WHERE collection_id = ?'), id);

function requireCollection(db: Db, id: string): CollectionDbRow {
  const row = collectionRow(db, id);
  if (row === undefined) throw notFound('That collection is not on this device.');
  return row;
}

function checkName(name: string): string {
  if (!isValidCollectionName(name)) throw invalid('The collection name is empty or too long.');
  return name.trim();
}

/** The Hub's placement rules, over what this device holds: the parent is live, no cycle, and the subtree stays within the depth limit. */
function checkPlacement(db: Db, id: string | null, parentId: string | null): void {
  if (parentId === null) return;
  const parent = collectionRow(db, parentId);
  if (parent === undefined || parent.trashed_at !== null) throw notFound('That parent collection does not exist.');
  const ancestors: string[] = [parentId];
  for (let at = parent.parent_id; at !== null && ancestors.length <= COLLECTION_DEPTH_MAX; at = collectionRow(db, at)?.parent_id ?? null) ancestors.push(at);
  if (id !== null && ancestors.includes(id)) throw invalid('A collection cannot move under itself.');
  const height = id === null ? 1 : getRow<{ h: number }>(
    db.prepare('WITH RECURSIVE sub(id, depth) AS (SELECT ?, 1 UNION ALL SELECT c.collection_id, sub.depth + 1 FROM collections c JOIN sub ON c.parent_id = sub.id WHERE sub.depth < 32) SELECT MAX(depth) AS h FROM sub'),
    id,
  )?.h ?? 1;
  if (ancestors.length + height > COLLECTION_DEPTH_MAX) throw new ReplicaError('limit', `Collections nest at most ${COLLECTION_DEPTH_MAX} levels deep.`);
}

const nextSort = (db: Db, parentId: string | null): number => (getRow<{ m: number | null }>(db.prepare('SELECT MAX(sort) AS m FROM collections WHERE parent_id IS ?'), parentId)?.m ?? -1) + 1;

export function createCollection(ctx: ReplicaContext, input: { name: string; parentId?: string | null }): { opId: string; id: string } {
  const { db } = ctx;
  const name = checkName(input.name);
  const parentId = input.parentId ?? null;
  checkPlacement(db, null, parentId);
  const id = ctx.newId();
  const at = isoNow(ctx);
  const opId = transaction(db, () => {
    db.prepare("INSERT INTO collections(collection_id, kind, name, parent_id, sort, revision, created_at, updated_at, sync_state) VALUES(?, ?, ?, ?, ?, 1, ?, ?, 'pending')")
      .run(id, parentId === null ? 'notebook' : 'collection', name, parentId, nextSort(db, parentId), at, at);
    return enqueue(ctx, { type: 'collection.create', id, name, parentId }, null);
  });
  announce(ctx, []);
  ctx.emit({ kind: 'state' });
  return { opId, id };
}

type CollectionChangeOp = Extract<SaveSphereReplicaOp, { type: 'collection.rename' | 'collection.move' | 'collection.trash' | 'collection.restore' }>;

function changeCollection(ctx: ReplicaContext, row: CollectionDbRow, next: Partial<CollectionBase>, op: CollectionChangeOp): { opId: string } {
  const { db } = ctx;
  const before: CollectionBase = { name: row.name, parentId: row.parent_id, trashedAt: row.trashed_at };
  const after: CollectionBase = { ...before, ...next };
  const opId = transaction(db, () => {
    db.prepare("UPDATE collections SET name = ?, parent_id = ?, kind = ?, sort = ?, trashed_at = ?, updated_at = ?, sync_state = 'pending', base_json = COALESCE(base_json, ?) WHERE collection_id = ?")
      .run(after.name, after.parentId, after.parentId === null ? 'notebook' : 'collection', after.parentId === row.parent_id ? row.sort : nextSort(db, after.parentId), after.trashedAt, isoNow(ctx), JSON.stringify(before), row.collection_id);
    return enqueue(ctx, op, null);
  });
  announce(ctx, []);
  ctx.emit({ kind: 'state' });
  return { opId };
}

export function renameCollection(ctx: ReplicaContext, id: string, name: string): { opId: string | null } {
  const row = requireCollection(ctx.db, id);
  const next = checkName(name);
  return next === row.name ? { opId: null } : changeCollection(ctx, row, { name: next }, { type: 'collection.rename', id, name: next });
}

export function moveCollection(ctx: ReplicaContext, id: string, parentId: string | null): { opId: string | null } {
  const row = requireCollection(ctx.db, id);
  if (row.parent_id === parentId) return { opId: null };
  checkPlacement(ctx.db, id, parentId);
  return changeCollection(ctx, row, { parentId }, { type: 'collection.move', id, parentId });
}

export function setCollectionTrashed(ctx: ReplicaContext, id: string, trashed: boolean): { opId: string | null } {
  const row = requireCollection(ctx.db, id);
  if ((row.trashed_at !== null) === trashed) return { opId: null };
  return changeCollection(ctx, row, { trashedAt: trashed ? isoNow(ctx) : null }, { type: trashed ? 'collection.trash' : 'collection.restore', id });
}

// ---- What the Hub's answer does -------------------------------------------------------------------------------------------------------------------

/** The thread is no longer pending once nothing unsent touches it. */
function settleThread(db: Db, threadId: string, others: ReadonlySet<string>): void {
  if (!others.has(`thread:${threadId}`)) db.prepare('UPDATE comment_threads SET local = 0, prior_json = NULL WHERE id = ?').run(threadId);
}

/** APPLIED (or a `duplicate`, without an outcome). Returns nothing to report: none of these can lose a value. */
export function reconcileOwnerApplied(ctx: ReplicaContext, row: OwnerOpRow, outcome: SaveSphereReplicaOpOutcome | undefined): void {
  const { db } = ctx;
  const envelope = envelopeOf(row);
  const op = envelope.op;
  const others = liveKeys(db, row.op_id);
  switch (op.type) {
    case 'comment.create': case 'comment.edit': {
      if (!others.has(`comment:${op.commentId}`)) db.prepare('UPDATE comments SET local = 0, prior_json = NULL WHERE id = ?').run(op.commentId);
      if (op.type === 'comment.create') settleThread(db, op.threadId, others);
      break;
    }
    case 'comment.delete': {
      const thread = commentRow(db, op.commentId)?.thread_id;
      db.prepare('DELETE FROM comments WHERE id = ?').run(op.commentId);
      if (thread !== undefined) db.prepare('DELETE FROM comment_threads WHERE id = ? AND withdrawn = 1 AND NOT EXISTS (SELECT 1 FROM comments c WHERE c.thread_id = comment_threads.id)').run(thread);
      break;
    }
    case 'comment.thread-resolve': case 'comment.thread-reopen': settleThread(db, op.threadId, others); break;
    case 'resurface.set': case 'pins.unset': case 'item.resolve-review': {
      const itemId = row.item_id!;
      const base = itemRow(db, itemId)?.owner_base_json;
      if (base == null) break;
      // The confirmed state now includes this choice; with nothing left unsent there is nothing to restore.
      writeOwnerBase(db, itemId, liveItemOps(db, itemId, row.op_id).length === 0 ? null : applyItemOp(JSON.parse(base) as OwnerBase, op, envelope.at));
      break;
    }
    case 'link.create': {
      if (op.id === undefined) break;
      // The Hub already had an identical link: its own row comes through the feed.
      if (outcome?.linkId !== undefined && outcome.linkId !== op.id) db.prepare('DELETE FROM links WHERE link_id = ?').run(op.id);
      else if (!others.has(`link:${op.id}`)) db.prepare("UPDATE links SET sync_state = 'synced', base_json = NULL WHERE link_id = ?").run(op.id);
      break;
    }
    case 'link.update': if (!others.has(`link:${op.id}`)) db.prepare("UPDATE links SET sync_state = 'synced', base_json = NULL WHERE link_id = ?").run(op.id); break;
    case 'link.remove': dropRemovedLink(db, op.id); break;
    case 'collection.create': case 'collection.rename': case 'collection.move': case 'collection.trash': case 'collection.restore':
      if (!others.has(`collection:${op.id}`)) db.prepare("UPDATE collections SET sync_state = 'synced', base_json = NULL WHERE collection_id = ?").run(op.id);
      break;
    default: break;
  }
}

/** REJECTED. The operation's row has already left the live states. */
export function reconcileOwnerRejected(ctx: ReplicaContext, row: OwnerOpRow, reason: string): void {
  const { db } = ctx;
  const op = envelopeOf(row).op;
  const others = liveKeys(db, row.op_id);
  switch (op.type) {
    case 'comment.create': {
      db.prepare('DELETE FROM comments WHERE id = ?').run(op.commentId);
      if (op.anchor !== undefined) {
        db.prepare('DELETE FROM comments WHERE thread_id = ?').run(op.threadId);
        db.prepare('DELETE FROM comment_threads WHERE id = ?').run(op.threadId);
      }
      break;
    }
    case 'comment.edit': {
      if (others.has(`comment:${op.commentId}`)) break;
      const prior = commentRow(db, op.commentId)?.prior_json;
      if (prior == null) break;
      const before = JSON.parse(prior) as CommentPrior;
      db.prepare('UPDATE comments SET body = ?, edited_at = ?, local = 0, prior_json = NULL WHERE id = ?').run(before.body, before.editedAt, op.commentId);
      break;
    }
    case 'comment.delete': {
      db.prepare('UPDATE comments SET withdrawn = 0 WHERE id = ?').run(op.commentId);
      db.prepare('UPDATE comment_threads SET withdrawn = 0 WHERE id = (SELECT thread_id FROM comments WHERE id = ?)').run(op.commentId);
      break;
    }
    case 'comment.thread-resolve': case 'comment.thread-reopen': {
      if (others.has(`thread:${op.threadId}`)) break;
      const prior = threadRow(db, op.threadId)?.prior_json;
      if (prior == null) break;
      const before = JSON.parse(prior) as ThreadPrior;
      db.prepare('UPDATE comment_threads SET resolved_at = ?, resolved_by_kind = ?, resolved_by_name = ?, updated_at = ?, local = 0, prior_json = NULL WHERE id = ?')
        .run(before.resolvedAt, before.resolvedByKind, before.resolvedByName, before.updatedAt, op.threadId);
      break;
    }
    case 'resurface.set': case 'pins.unset': case 'item.resolve-review': {
      const itemId = row.item_id!;
      const stored = itemRow(db, itemId)?.owner_base_json;
      if (stored == null) break;
      const base = JSON.parse(stored) as OwnerBase;
      const live = liveItemOps(db, itemId, row.op_id);
      writeState(db, itemId, live.reduce((state, next) => applyItemOp(state, next.op, next.at), base));
      if (live.length === 0) writeOwnerBase(db, itemId, null);
      break;
    }
    case 'link.create': if (op.id !== undefined) db.prepare("DELETE FROM links WHERE link_id = ? AND sync_state = 'pending'").run(op.id); break;
    case 'link.update': {
      if (others.has(`link:${op.id}`)) break;
      const prior = linkRow(db, op.id)?.base_json;
      if (prior != null) db.prepare("UPDATE links SET label = ?, sync_state = 'synced', base_json = NULL WHERE link_id = ?").run((JSON.parse(prior) as { label: string | null }).label, op.id);
      break;
    }
    case 'link.remove': if (reason === 'not-found') dropRemovedLink(db, op.id); else restoreLink(db, op.id); break;
    case 'collection.create': {
      db.prepare("DELETE FROM collections WHERE collection_id = ? AND sync_state = 'pending'").run(op.id);
      db.prepare('DELETE FROM item_collections WHERE collection_id = ?').run(op.id);
      break;
    }
    case 'collection.rename': case 'collection.move': case 'collection.trash': case 'collection.restore': {
      if (others.has(`collection:${op.id}`)) break;
      const prior = collectionRow(db, op.id)?.base_json;
      if (prior == null) break;
      const before = JSON.parse(prior) as CollectionBase;
      db.prepare("UPDATE collections SET name = ?, parent_id = ?, kind = ?, trashed_at = ?, sync_state = 'synced', base_json = NULL WHERE collection_id = ?")
        .run(before.name, before.parentId, before.parentId === null ? 'notebook' : 'collection', before.trashedAt, op.id);
      break;
    }
    default: break;
  }
}

/**
 * Whether an outbox operation waits for its item's document updates: a comment anchored in note text, ink or a canvas, which the Hub checks against its own document. A document the Hub refused for now (`last_error`) holds
 * nothing back, so one broken document cannot stall the outbox.
 */
export function waitsForDocUpdates(db: Db, op: SaveSphereReplicaOp): boolean {
  if (op.type !== 'comment.create' || op.anchor === undefined) return false;
  if (op.anchor.kind !== 'text' && op.anchor.kind !== 'ink' && op.anchor.kind !== 'canvas') return false;
  return getRow(db.prepare(
    `SELECT 1 AS x FROM doc_pending p JOIN docs d ON d.doc_id = p.doc_id WHERE p.item_id = ? AND p.state IN ('pending', 'inflight') AND d.kind IN ('note-body', 'canvas') AND d.last_error IS NULL LIMIT 1`,
  ), op.itemId) !== undefined;
}
