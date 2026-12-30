import type { SaveSphereReplicaComment, SaveSphereReplicaCommentThread, SaveSphereReplicaMark, SaveSphereReplicaMarkKind } from '@dude-devtools/contracts/hub';
import type { SqlConnection } from '../storage/sql';
import { itemRow } from './context';
import type { ReplicaCommentThread } from './types';

/**
 * Comment threads, comments and marks on the Android replica (32-SS6, Milestone 1080), the twin of the Agent's `replica-comments.ts`: applying the Hub's `comment-thread`, `comment` and `mark` feed entities, and reading
 * them. Offline writes are in `owner-edits.ts`, the Hub's answers in `owner-reconcile.ts`.
 *
 * A row with `prior_json` holds a local change the Hub has not acknowledged (an edited body, a resolve or reopen): a feed row then updates everything except the locally changed fields, and becomes the state a refusal
 * restores. `withdrawn` (a pending local delete) survives a feed row. A feed `delete` always removes. A comment or thread of an item this replica does not hold (a vault item never is one) is dropped. A mark is stored as
 * it comes, whether or not what it marks is here yet.
 */

export interface ThreadRow {
  id: string; item_id: string; anchor: string; quote: string; orphaned: number; resolved_at: string | null; resolved_by_kind: 'owner' | 'guest' | null; resolved_by_name: string | null;
  revision: number; created_at: string; updated_at: string; local: number; withdrawn: number; prior_json: string | null;
}
export interface CommentRow {
  id: string; thread_id: string; item_id: string; author_kind: 'owner' | 'guest'; author_name: string; mine: number; body: string; revision: number; created_at: string; edited_at: string | null;
  local: number; withdrawn: number; prior_json: string | null;
}
/** The locally changeable fields of a thread and of a comment, as `prior_json` holds them. */
export interface ThreadPrior { resolvedAt: string | null; resolvedByKind: 'owner' | 'guest' | null; resolvedByName: string | null; updatedAt: string }
export interface CommentPrior { body: string; editedAt: string | null }

export const threadRow = (c: SqlConnection, id: string): Promise<ThreadRow | null> => c.first<ThreadRow>('SELECT * FROM comment_threads WHERE id = ?', id);
export const commentRow = (c: SqlConnection, id: string): Promise<CommentRow | null> => c.first<CommentRow>('SELECT * FROM comments WHERE id = ?', id);

export async function applyCommentThread(c: SqlConnection, t: SaveSphereReplicaCommentThread): Promise<boolean> {
  if (await itemRow(c, t.itemId) === null) return false;
  const known = await threadRow(c, t.id);
  const hub: ThreadPrior = { resolvedAt: t.resolved?.at ?? null, resolvedByKind: t.resolved?.by.kind ?? null, resolvedByName: t.resolved?.by.name ?? null, updatedAt: t.updatedAt };
  const pending = known !== null && known.prior_json !== null;
  const shown: ThreadPrior = pending ? { resolvedAt: known.resolved_at, resolvedByKind: known.resolved_by_kind, resolvedByName: known.resolved_by_name, updatedAt: known.updated_at } : hub;
  await c.run(
    `INSERT INTO comment_threads(id, item_id, anchor, quote, orphaned, resolved_at, resolved_by_kind, resolved_by_name, revision, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET item_id = excluded.item_id, anchor = excluded.anchor, quote = excluded.quote, orphaned = excluded.orphaned, resolved_at = excluded.resolved_at,
       resolved_by_kind = excluded.resolved_by_kind, resolved_by_name = excluded.resolved_by_name, revision = excluded.revision, created_at = excluded.created_at, updated_at = excluded.updated_at,
       local = ?, prior_json = ?`,
    t.id, t.itemId, JSON.stringify(t.anchor), t.quote, +t.orphaned, shown.resolvedAt, shown.resolvedByKind, shown.resolvedByName, t.revision, t.createdAt, shown.updatedAt, pending ? 1 : 0, pending ? JSON.stringify(hub) : null,
  );
  return true;
}

export async function applyComment(c: SqlConnection, comment: SaveSphereReplicaComment): Promise<boolean> {
  if (await itemRow(c, comment.itemId) === null) return false;
  const known = await commentRow(c, comment.id);
  const hub: CommentPrior = { body: comment.body, editedAt: comment.editedAt };
  const pending = known !== null && known.prior_json !== null;
  const shown: CommentPrior = pending ? { body: known.body, editedAt: known.edited_at } : hub;
  await c.run(
    `INSERT INTO comments(id, thread_id, item_id, author_kind, author_name, mine, body, revision, created_at, edited_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET thread_id = excluded.thread_id, item_id = excluded.item_id, author_kind = excluded.author_kind, author_name = excluded.author_name, mine = excluded.mine, body = excluded.body,
       revision = excluded.revision, created_at = excluded.created_at, edited_at = excluded.edited_at, local = ?, prior_json = ?`,
    comment.id, comment.threadId, comment.itemId, comment.author.kind, comment.author.name, +comment.mine, shown.body, comment.revision, comment.createdAt, shown.editedAt, pending ? 1 : 0, pending ? JSON.stringify(hub) : null,
  );
  return true;
}

/** The item of a thread or comment the feed deletes, for the change event; the rows go with it. */
export async function removeCommentThread(c: SqlConnection, threadId: string): Promise<string | null> {
  const row = await threadRow(c, threadId);
  await c.run('DELETE FROM comments WHERE thread_id = ?', threadId);
  await c.run('DELETE FROM comment_threads WHERE id = ?', threadId);
  return row?.item_id ?? null;
}

export async function removeComment(c: SqlConnection, commentId: string): Promise<string | null> {
  const row = await commentRow(c, commentId);
  await c.run('DELETE FROM comments WHERE id = ?', commentId);
  return row?.item_id ?? null;
}

/** An item's comments and the marks of the item and of its attachments (a purge). Call before the attachment rows go. */
export async function removeItemComments(c: SqlConnection, itemId: string): Promise<void> {
  await c.run('DELETE FROM comments WHERE item_id = ?', itemId);
  await c.run('DELETE FROM comment_threads WHERE item_id = ?', itemId);
  await c.run("DELETE FROM marks WHERE (kind = 'item' AND id = ?) OR (kind = 'attachment' AND id IN (SELECT attachment_id FROM attachments WHERE item_id = ?))", itemId, itemId);
}

export async function applyMark(c: SqlConnection, mark: SaveSphereReplicaMark): Promise<void> {
  await c.run('INSERT INTO marks(kind, id, body) VALUES(?, ?, ?) ON CONFLICT(kind, id) DO UPDATE SET body = excluded.body', mark.kind, mark.id, JSON.stringify(mark));
}

/** `ref` is the feed's `<kind>:<id>`. */
export async function removeMark(c: SqlConnection, ref: string): Promise<void> {
  const split = ref.indexOf(':');
  if (split > 0) await c.run('DELETE FROM marks WHERE kind = ? AND id = ?', ref.slice(0, split), ref.slice(split + 1));
}

/** The marks of one kind: of the given ids, or every one. */
export async function listMarks(c: SqlConnection, kind: SaveSphereReplicaMarkKind, ids?: readonly string[]): Promise<SaveSphereReplicaMark[]> {
  const rows = ids === undefined
    ? await c.all<{ body: string }>('SELECT body FROM marks WHERE kind = ? ORDER BY id', kind)
    : await c.all<{ body: string }>('SELECT body FROM marks WHERE kind = ? AND id IN (SELECT value FROM json_each(?)) ORDER BY id', kind, JSON.stringify(ids));
  return rows.map((r) => JSON.parse(r.body) as SaveSphereReplicaMark);
}

/** An item's threads as the owner sees them, oldest first (the Hub's shape, plus `pending` for what the Hub has not acknowledged). A thread whose comments have not arrived is left out. */
export async function listCommentThreads(c: SqlConnection, itemId: string): Promise<ReplicaCommentThread[]> {
  const threads = await c.all<ThreadRow>('SELECT * FROM comment_threads WHERE item_id = ? AND withdrawn = 0 ORDER BY created_at, id', itemId);
  const comments = await c.all<CommentRow>('SELECT * FROM comments WHERE item_id = ? AND withdrawn = 0 ORDER BY created_at, id', itemId);
  return threads.flatMap((t) => {
    const own = comments.filter((row) => row.thread_id === t.id);
    return own.length === 0 ? [] : [{
      id: t.id,
      itemId: t.item_id,
      anchor: JSON.parse(t.anchor) as ReplicaCommentThread['anchor'],
      quote: t.quote,
      orphaned: t.orphaned === 1,
      resolved: t.resolved_at === null ? null : { at: t.resolved_at, by: { kind: t.resolved_by_kind!, name: t.resolved_by_name! } },
      createdAt: t.created_at,
      updatedAt: t.updated_at,
      pending: t.local === 1,
      comments: own.map((row) => ({ id: row.id, author: { kind: row.author_kind, name: row.author_name }, mine: row.mine === 1, body: row.body, createdAt: row.created_at, editedAt: row.edited_at, pending: row.local === 1 })),
    }];
  });
}
