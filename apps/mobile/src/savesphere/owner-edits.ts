import { SAVESPHERE_COMMENT_LIMITS } from '@dude-devtools/contracts/hub';
import type { SaveSphereCommentAnchorInput, SaveSphereReplicaOp } from '@dude-devtools/contracts/hub';
import { isValidCollectionName } from '@dude-devtools/savesphere/item';
import { COLLECTION_DEPTH_MAX, LINKS_PER_ITEM_MAX, LINK_LABEL_MAX_LENGTH } from '@dude-devtools/savesphere/limits';
import { applyResurfaceAction, parseResurface, resurfaceEqual } from '@dude-devtools/savesphere/resurface/model';
import type { ResurfaceAction } from '@dude-devtools/savesphere/resurface/model';
import { parseCommentAnchor } from '@dude-devtools/savesphere/sharing/anchors';
import type { SqlConnection } from '../storage/sql';
import { commentRow, threadRow } from './comments';
import type { CommentPrior, CommentRow, ThreadPrior, ThreadRow } from './comments';
import type { ReplicaContext } from './context';
import { inTransaction, isoNow, itemRow, readItem } from './context';
import { enqueue } from './outbox';
import { applyItemOp, collectionRow, linkRow, readOwnerState, writeOwnerBase, writeOwnerState } from './owner-reconcile';
import type { CollectionBase, CollectionDbRow, ItemOwnerOp, LinkDbRow } from './owner-reconcile';
import { ReplicaError } from './types';
import type { ReplicaItem } from './types';

/**
 * The offline owner operations (32-SS6, Milestone 1080, spike 1053), the twin of the Agent's `replica-owner-ops.ts`: comments, resurfacing choices, pin removal, "mark reviewed", manual links and notebook changes. Each
 * writes its optimistic rows and appends ONE outbox operation in one transaction; the Hub applies it through the services of its owner routes, and `owner-reconcile.ts` takes its answer. No screen calls these before
 * Milestone 1083. `opId` is null when nothing changed.
 */

const invalid = (message: string): ReplicaError => new ReplicaError('invalid', message);
const notFound = (message: string): ReplicaError => new ReplicaError('not-found', message);

async function requireItem(c: SqlConnection, itemId: string): Promise<ReplicaItem> {
  const item = await readItem(c, itemId);
  if (item === null) throw new ReplicaError('unknown-item', 'This item is not on this device.');
  return item;
}

function announce(ctx: ReplicaContext, itemIds: readonly string[]): void {
  if (itemIds.length > 0) ctx.emit({ kind: 'items', itemIds: [...itemIds] });
  ctx.emit({ kind: 'outbox' });
}

/** Runs one operation's write and announces the items it touched when it changed something. */
async function write<T extends { opId: string | null }>(ctx: ReplicaContext, work: (c: SqlConnection) => Promise<{ result: T; itemIds: string[] }>): Promise<T> {
  const done = await inTransaction(ctx, work);
  if (done.result.opId !== null) announce(ctx, done.itemIds);
  return done.result;
}

// ---- Comments -------------------------------------------------------------------------------------------------------------------------------------

function checkBody(body: string): void {
  if (typeof body !== 'string' || body.trim() === '' || body.length > SAVESPHERE_COMMENT_LIMITS.bodyMax || body.includes('\u0000')) throw invalid('A comment is 1 to 10,000 characters of text.');
}

async function checkRoom(c: SqlConnection, itemId: string): Promise<void> {
  const n = (await c.first<{ n: number }>('SELECT COUNT(*) AS n FROM comments WHERE item_id = ? AND withdrawn = 0', itemId))?.n ?? 0;
  if (n >= SAVESPHERE_COMMENT_LIMITS.commentsPerItem) throw new ReplicaError('limit', 'This item has as many comments as it can hold.');
}

/** The owner's name as the Hub last wrote it here; the replica is told no other way. */
const ownerName = async (c: SqlConnection): Promise<string> => (await c.first<{ author_name: string }>('SELECT author_name FROM comments WHERE mine = 1 AND local = 0 ORDER BY created_at DESC LIMIT 1'))?.author_name ?? 'You';

async function insertComment(c: SqlConnection, at: string, itemId: string, threadId: string, commentId: string, body: string): Promise<void> {
  await c.run("INSERT INTO comments(id, thread_id, item_id, author_kind, author_name, mine, body, created_at, local) VALUES(?, ?, ?, 'owner', ?, 1, ?, ?, 1)",
    commentId, threadId, itemId, await ownerName(c), body, at);
}

async function liveThread(c: SqlConnection, itemId: string, threadId: string): Promise<ThreadRow> {
  const row = await threadRow(c, threadId);
  if (row === null || row.item_id !== itemId || row.withdrawn === 1) throw notFound('That thread is not on this device.');
  return row;
}

async function liveComment(c: SqlConnection, itemId: string, commentId: string): Promise<CommentRow> {
  const row = await commentRow(c, commentId);
  if (row === null || row.item_id !== itemId || row.withdrawn === 1) throw notFound('That comment is not on this device.');
  return row;
}

export interface NewCommentResult { opId: string; threadId: string; commentId: string }

/** A new thread. `quote` is what the screen selected, shown until the Hub derives its own; it is never sent for a text or canvas anchor. */
function createCommentThread(ctx: ReplicaContext, input: { itemId: string; anchor: SaveSphereCommentAnchorInput; body: string; quote?: string }): Promise<NewCommentResult> {
  return write(ctx, async (c) => {
    await requireItem(c, input.itemId);
    checkBody(input.body);
    const parsed = parseCommentAnchor(input.anchor);
    if (parsed === null) throw invalid('That anchor is not valid.');
    await checkRoom(c, input.itemId);
    const threadId = ctx.newId();
    const commentId = ctx.newId();
    const at = isoNow(ctx);
    const quote = (parsed.anchor.kind === 'pdf' ? parsed.quote : input.quote ?? '').slice(0, SAVESPHERE_COMMENT_LIMITS.quoteMax);
    await c.run('INSERT INTO comment_threads(id, item_id, anchor, quote, created_at, updated_at, local) VALUES(?, ?, ?, ?, ?, ?, 1)', threadId, input.itemId, JSON.stringify(parsed.anchor), quote, at, at);
    await insertComment(c, at, input.itemId, threadId, commentId, input.body);
    const opId = await enqueue(c, ctx, { type: 'comment.create', itemId: input.itemId, threadId, commentId, body: input.body, anchor: input.anchor }, input.itemId);
    return { result: { opId, threadId, commentId }, itemIds: [input.itemId] };
  });
}

function replyToThread(ctx: ReplicaContext, input: { itemId: string; threadId: string; body: string }): Promise<NewCommentResult> {
  return write(ctx, async (c) => {
    await requireItem(c, input.itemId);
    await liveThread(c, input.itemId, input.threadId);
    checkBody(input.body);
    await checkRoom(c, input.itemId);
    const commentId = ctx.newId();
    await insertComment(c, isoNow(ctx), input.itemId, input.threadId, commentId, input.body);
    const opId = await enqueue(c, ctx, { type: 'comment.create', itemId: input.itemId, threadId: input.threadId, commentId, body: input.body }, input.itemId);
    return { result: { opId, threadId: input.threadId, commentId }, itemIds: [input.itemId] };
  });
}

function editComment(ctx: ReplicaContext, input: { itemId: string; commentId: string; body: string }): Promise<{ opId: string | null }> {
  return write<{ opId: string | null }>(ctx, async (c) => {
    const row = await liveComment(c, input.itemId, input.commentId);
    if (row.mine !== 1) throw invalid('Only your own comment can be changed.');
    checkBody(input.body);
    if (row.body === input.body) return { result: { opId: null }, itemIds: [] };
    const prior: CommentPrior = { body: row.body, editedAt: row.edited_at };
    await c.run('UPDATE comments SET body = ?, edited_at = ?, local = 1, prior_json = COALESCE(prior_json, ?) WHERE id = ?', input.body, isoNow(ctx), JSON.stringify(prior), input.commentId);
    const opId = await enqueue(c, ctx, { type: 'comment.edit', itemId: input.itemId, commentId: input.commentId, body: input.body }, input.itemId);
    return { result: { opId }, itemIds: [input.itemId] };
  });
}

/** The owner removes any comment; a thread goes with its last one. */
function deleteComment(ctx: ReplicaContext, input: { itemId: string; commentId: string }): Promise<{ opId: string }> {
  return write(ctx, async (c) => {
    const row = await liveComment(c, input.itemId, input.commentId);
    await c.run('UPDATE comments SET withdrawn = 1 WHERE id = ?', input.commentId);
    await c.run('UPDATE comment_threads SET withdrawn = 1 WHERE id = ? AND NOT EXISTS (SELECT 1 FROM comments c WHERE c.thread_id = comment_threads.id AND c.withdrawn = 0)', row.thread_id);
    const opId = await enqueue(c, ctx, { type: 'comment.delete', itemId: input.itemId, commentId: input.commentId }, input.itemId);
    return { result: { opId }, itemIds: [input.itemId] };
  });
}

function setThreadResolved(ctx: ReplicaContext, input: { itemId: string; threadId: string; resolved: boolean }): Promise<{ opId: string | null }> {
  return write<{ opId: string | null }>(ctx, async (c) => {
    const row = await liveThread(c, input.itemId, input.threadId);
    if ((row.resolved_at !== null) === input.resolved) return { result: { opId: null }, itemIds: [] };
    const at = isoNow(ctx);
    const prior: ThreadPrior = { resolvedAt: row.resolved_at, resolvedByKind: row.resolved_by_kind, resolvedByName: row.resolved_by_name, updatedAt: row.updated_at };
    await c.run('UPDATE comment_threads SET resolved_at = ?, resolved_by_kind = ?, resolved_by_name = ?, updated_at = ?, local = 1, prior_json = COALESCE(prior_json, ?) WHERE id = ?',
      input.resolved ? at : null, input.resolved ? 'owner' : null, input.resolved ? await ownerName(c) : null, at, JSON.stringify(prior), input.threadId);
    const opId = await enqueue(c, ctx, { type: input.resolved ? 'comment.thread-resolve' : 'comment.thread-reopen', itemId: input.itemId, threadId: input.threadId }, input.itemId);
    return { result: { opId }, itemIds: [input.itemId] };
  });
}

// ---- Resurfacing, pins and "mark reviewed" --------------------------------------------------------------------------------------------------------

async function itemOp(ctx: ReplicaContext, c: SqlConnection, itemId: string, op: ItemOwnerOp): Promise<{ result: { opId: string; item: ReplicaItem }; itemIds: string[] }> {
  const before = await readOwnerState(c, itemId);
  if ((await itemRow(c, itemId))!.owner_base_json === null) await writeOwnerBase(c, itemId, before);
  await writeOwnerState(c, itemId, applyItemOp(before, op, isoNow(ctx)));
  const opId = await enqueue(c, ctx, op, itemId);
  return { result: { opId, item: await requireItem(c, itemId) }, itemIds: [itemId] };
}

const unchanged = (item: ReplicaItem): { result: { opId: null; item: ReplicaItem }; itemIds: string[] } => ({ result: { opId: null, item }, itemIds: [] });

function setResurface(ctx: ReplicaContext, itemId: string, action: ResurfaceAction | 'undo', until?: string): Promise<{ opId: string | null; item: ReplicaItem }> {
  return write<{ opId: string | null; item: ReplicaItem }>(ctx, async (c) => {
    const item = await requireItem(c, itemId);
    if (action === 'undo') {
      if (resurfaceEqual(item.resurface, null)) return unchanged(item);
    } else {
      const next = applyResurfaceAction(item.resurface, { action, until }, isoNow(ctx));
      if (!next.ok) throw invalid('A snooze needs a date in the future, at most a year away.');
      if (resurfaceEqual(parseResurface(item.resurface), next.attr)) return unchanged(item);
    }
    return itemOp(ctx, c, itemId, { type: 'resurface.set', itemId, action, ...(action === 'snooze' ? { until: until! } : {}) });
  });
}

function unsetPins(ctx: ReplicaContext, itemId: string, fields: ReadonlyArray<'title' | 'type' | 'tags' | 'destination'>): Promise<{ opId: string | null; item: ReplicaItem }> {
  return write<{ opId: string | null; item: ReplicaItem }>(ctx, async (c) => {
    const item = await requireItem(c, itemId);
    const present = fields.filter((field) => item.pins?.[field] === true);
    return present.length === 0 ? unchanged(item) : itemOp(ctx, c, itemId, { type: 'pins.unset', itemId, fields: present });
  });
}

/** "Mark reviewed": clears needs-review and edited-after-delete. */
function resolveReview(ctx: ReplicaContext, itemId: string): Promise<{ opId: string | null; item: ReplicaItem }> {
  return write<{ opId: string | null; item: ReplicaItem }>(ctx, async (c) => {
    const item = await requireItem(c, itemId);
    return !item.needsReview && !item.deletedEdit ? unchanged(item) : itemOp(ctx, c, itemId, { type: 'item.resolve-review', id: itemId });
  });
}

// ---- Manual links ---------------------------------------------------------------------------------------------------------------------------------

function checkLabel(label: string | null | undefined): void {
  if (label != null && (label.length === 0 || label.length > LINK_LABEL_MAX_LENGTH)) throw invalid(`A link label is 1 to ${LINK_LABEL_MAX_LENGTH} characters.`);
}

/** Only an owner-authored `related` or `source` link is changed here; a derived one is edited in its document. */
async function manualLink(c: SqlConnection, linkId: string): Promise<LinkDbRow> {
  const row = await linkRow(c, linkId);
  if (row === null) throw notFound('That link is not on this device.');
  if (row.source !== 'manual' || (row.kind !== 'related' && row.kind !== 'source')) throw invalid('Only a link you made can be changed.');
  return row;
}

function createLink(ctx: ReplicaContext, input: { fromItemId: string; toItemId: string; kind: 'related' | 'source'; fromBlockId?: string | null; toBlockId?: string | null; label?: string | null }): Promise<{ opId: string | null; linkId: string }> {
  return write<{ opId: string | null; linkId: string }>(ctx, async (c) => {
    await requireItem(c, input.fromItemId);
    await requireItem(c, input.toItemId);
    if (input.kind !== 'related' && input.kind !== 'source') throw invalid('A link you make is related or a source.');
    if (input.fromItemId === input.toItemId) throw invalid('An item cannot link to itself.');
    checkLabel(input.label);
    const from = input.fromBlockId ?? null;
    const to = input.toBlockId ?? null;
    const existing = await c.first<{ link_id: string }>('SELECT link_id FROM links WHERE from_item_id = ? AND to_item_id = ? AND kind = ? AND from_block_id IS ? AND to_block_id IS ?', input.fromItemId, input.toItemId, input.kind, from, to);
    if (existing !== null) return { result: { opId: null, linkId: existing.link_id }, itemIds: [] };
    if (((await c.first<{ n: number }>('SELECT COUNT(*) AS n FROM links WHERE from_item_id = ?', input.fromItemId))?.n ?? 0) >= LINKS_PER_ITEM_MAX) throw new ReplicaError('limit', `An item owns at most ${LINKS_PER_ITEM_MAX} links.`);
    const id = ctx.newId();
    await c.run("INSERT INTO links(link_id, kind, source, from_item_id, from_block_id, to_item_id, to_block_id, label, created_at, sync_state) VALUES(?, ?, 'manual', ?, ?, ?, ?, ?, ?, 'pending')",
      id, input.kind, input.fromItemId, from, input.toItemId, to, input.label ?? null, isoNow(ctx));
    const opId = await enqueue(c, ctx, { type: 'link.create', id, fromItemId: input.fromItemId, toItemId: input.toItemId, kind: input.kind, fromBlockId: from, toBlockId: to, label: input.label ?? null }, input.fromItemId);
    return { result: { opId, linkId: id }, itemIds: [input.fromItemId, input.toItemId] };
  });
}

function updateLink(ctx: ReplicaContext, linkId: string, label: string | null): Promise<{ opId: string | null }> {
  return write<{ opId: string | null }>(ctx, async (c) => {
    const row = await manualLink(c, linkId);
    checkLabel(label);
    if (row.label === label) return { result: { opId: null }, itemIds: [] };
    await c.run("UPDATE links SET label = ?, sync_state = 'pending', base_json = COALESCE(base_json, ?) WHERE link_id = ?", label, JSON.stringify({ label: row.label }), linkId);
    const opId = await enqueue(c, ctx, { type: 'link.update', id: linkId, label }, row.from_item_id);
    return { result: { opId }, itemIds: [row.from_item_id] };
  });
}

function removeLink(ctx: ReplicaContext, linkId: string): Promise<{ opId: string }> {
  return write(ctx, async (c) => {
    const row = await manualLink(c, linkId);
    await c.run('INSERT OR REPLACE INTO removed_links(link_id, from_item_id, body) VALUES(?, ?, ?)', linkId, row.from_item_id, JSON.stringify(row));
    await c.run('DELETE FROM links WHERE link_id = ?', linkId);
    const opId = await enqueue(c, ctx, { type: 'link.remove', id: linkId }, row.from_item_id);
    return { result: { opId }, itemIds: [row.from_item_id] };
  });
}

// ---- Notebooks and collections --------------------------------------------------------------------------------------------------------------------

async function requireCollection(c: SqlConnection, id: string): Promise<CollectionDbRow> {
  const row = await collectionRow(c, id);
  if (row === null) throw notFound('That collection is not on this device.');
  return row;
}

function checkName(name: string): string {
  if (!isValidCollectionName(name)) throw invalid('The collection name is empty or too long.');
  return name.trim();
}

/** The Hub's placement rules, over what this device holds: the parent is live, no cycle, and the subtree stays within the depth limit. */
async function checkPlacement(c: SqlConnection, id: string | null, parentId: string | null): Promise<void> {
  if (parentId === null) return;
  const parent = await collectionRow(c, parentId);
  if (parent === null || parent.trashed_at !== null) throw notFound('That parent collection does not exist.');
  const ancestors: string[] = [parentId];
  for (let at = parent.parent_id; at !== null && ancestors.length <= COLLECTION_DEPTH_MAX; at = (await collectionRow(c, at))?.parent_id ?? null) ancestors.push(at);
  if (id !== null && ancestors.includes(id)) throw invalid('A collection cannot move under itself.');
  const height = id === null ? 1 : (await c.first<{ h: number }>(
    'WITH RECURSIVE sub(id, depth) AS (SELECT ?, 1 UNION ALL SELECT c.collection_id, sub.depth + 1 FROM collections c JOIN sub ON c.parent_id = sub.id WHERE sub.depth < 32) SELECT MAX(depth) AS h FROM sub', id,
  ))?.h ?? 1;
  if (ancestors.length + height > COLLECTION_DEPTH_MAX) throw new ReplicaError('limit', `Collections nest at most ${COLLECTION_DEPTH_MAX} levels deep.`);
}

const nextSort = async (c: SqlConnection, parentId: string | null): Promise<number> => ((await c.first<{ m: number | null }>('SELECT MAX(sort) AS m FROM collections WHERE parent_id IS ?', parentId))?.m ?? -1) + 1;

/** A collection change touches no item row: the screens reload on `state`. */
function announceCollections<T extends { opId: string | null }>(ctx: ReplicaContext, result: T): T {
  if (result.opId !== null) ctx.emit({ kind: 'state' });
  return result;
}

async function createCollection(ctx: ReplicaContext, input: { name: string; parentId?: string | null }): Promise<{ opId: string; id: string }> {
  return announceCollections(ctx, await write(ctx, async (c) => {
    const name = checkName(input.name);
    const parentId = input.parentId ?? null;
    await checkPlacement(c, null, parentId);
    const id = ctx.newId();
    const at = isoNow(ctx);
    await c.run("INSERT INTO collections(collection_id, kind, name, parent_id, sort, revision, created_at, updated_at, sync_state) VALUES(?, ?, ?, ?, ?, 1, ?, ?, 'pending')",
      id, parentId === null ? 'notebook' : 'collection', name, parentId, await nextSort(c, parentId), at, at);
    const opId = await enqueue(c, ctx, { type: 'collection.create', id, name, parentId }, null);
    return { result: { opId, id }, itemIds: [] };
  }));
}

type CollectionChangeOp = Extract<SaveSphereReplicaOp, { type: 'collection.rename' | 'collection.move' | 'collection.trash' | 'collection.restore' }>;

/** `plan` reads the row in the transaction and returns null when nothing changes. */
async function changeCollection(ctx: ReplicaContext, id: string, plan: (c: SqlConnection, row: CollectionDbRow) => Promise<{ next: Partial<CollectionBase>; op: CollectionChangeOp } | null>): Promise<{ opId: string | null }> {
  return announceCollections(ctx, await write<{ opId: string | null }>(ctx, async (c) => {
    const row = await requireCollection(c, id);
    const change = await plan(c, row);
    if (change === null) return { result: { opId: null }, itemIds: [] };
    const before: CollectionBase = { name: row.name, parentId: row.parent_id, trashedAt: row.trashed_at };
    const after: CollectionBase = { ...before, ...change.next };
    await c.run("UPDATE collections SET name = ?, parent_id = ?, kind = ?, sort = ?, trashed_at = ?, updated_at = ?, sync_state = 'pending', base_json = COALESCE(base_json, ?) WHERE collection_id = ?",
      after.name, after.parentId, after.parentId === null ? 'notebook' : 'collection', after.parentId === row.parent_id ? row.sort : await nextSort(c, after.parentId), after.trashedAt, isoNow(ctx), JSON.stringify(before), row.collection_id);
    return { result: { opId: await enqueue(c, ctx, change.op, null) }, itemIds: [] };
  }));
}

const renameCollection = (ctx: ReplicaContext, id: string, name: string): Promise<{ opId: string | null }> => changeCollection(ctx, id, async (_, row) => {
  const next = checkName(name);
  return next === row.name ? null : { next: { name: next }, op: { type: 'collection.rename', id, name: next } };
});

const moveCollection = (ctx: ReplicaContext, id: string, parentId: string | null): Promise<{ opId: string | null }> => changeCollection(ctx, id, async (c, row) => {
  if (row.parent_id === parentId) return null;
  await checkPlacement(c, id, parentId);
  return { next: { parentId }, op: { type: 'collection.move', id, parentId } };
});

const setCollectionTrashed = (ctx: ReplicaContext, id: string, trashed: boolean): Promise<{ opId: string | null }> => changeCollection(ctx, id, async (_, row) => (
  (row.trashed_at !== null) === trashed ? null : { next: { trashedAt: trashed ? isoNow(ctx) : null }, op: { type: trashed ? 'collection.trash' : 'collection.restore', id } }
));

/** The owner operations bound to one replica (the twin of the Agent's `ownerEdits`). */
export function createOwnerEdits(ctx: ReplicaContext) {
  return {
    createCommentThread: (input: Parameters<typeof createCommentThread>[1]) => createCommentThread(ctx, input),
    replyToThread: (input: Parameters<typeof replyToThread>[1]) => replyToThread(ctx, input),
    editComment: (input: Parameters<typeof editComment>[1]) => editComment(ctx, input),
    deleteComment: (input: Parameters<typeof deleteComment>[1]) => deleteComment(ctx, input),
    setThreadResolved: (input: Parameters<typeof setThreadResolved>[1]) => setThreadResolved(ctx, input),
    setResurface: (itemId: string, action: ResurfaceAction | 'undo', until?: string) => setResurface(ctx, itemId, action, until),
    unsetPins: (itemId: string, fields: Parameters<typeof unsetPins>[2]) => unsetPins(ctx, itemId, fields),
    resolveReview: (itemId: string) => resolveReview(ctx, itemId),
    createLink: (input: Parameters<typeof createLink>[1]) => createLink(ctx, input),
    updateLink: (linkId: string, label: string | null) => updateLink(ctx, linkId, label),
    removeLink: (linkId: string) => removeLink(ctx, linkId),
    createCollection: (input: Parameters<typeof createCollection>[1]) => createCollection(ctx, input),
    renameCollection: (id: string, name: string) => renameCollection(ctx, id, name),
    moveCollection: (id: string, parentId: string | null) => moveCollection(ctx, id, parentId),
    trashCollection: (id: string) => setCollectionTrashed(ctx, id, true),
    restoreCollection: (id: string) => setCollectionTrashed(ctx, id, false),
  };
}
export type OwnerEdits = ReturnType<typeof createOwnerEdits>;
