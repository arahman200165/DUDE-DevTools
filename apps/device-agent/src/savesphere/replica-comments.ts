import type { SaveSphereReplicaComment, SaveSphereReplicaCommentThread, SaveSphereReplicaMark, SaveSphereReplicaMarkKind } from '@dude-devtools/contracts/hub';
import { allRows, getRow } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { itemRow } from './replica-context.js';
import type { ReplicaCommentThread } from './replica-types.js';

/**
 * Comment threads, comments and marks on the replica (32-SS6, Milestone 1080): applying the Hub's `comment-thread`, `comment` and `mark` feed entities, and reading them. Offline writes are in `replica-owner-ops.ts`.
 *
 * A row with `prior_json` holds a local change the Hub has not acknowledged (an edited body, a resolve or reopen): a feed row then updates everything except the locally changed fields, and becomes the state a refusal
 * restores. `withdrawn` (a pending local delete) survives a feed row. A feed `delete` always removes. A comment or thread of an item this replica does not hold is dropped. A mark is stored as it comes, whether or not
 * what it marks is here yet.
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

export const threadRow = (db: Db, id: string): ThreadRow | undefined => getRow<ThreadRow>(db.prepare('SELECT * FROM comment_threads WHERE id = ?'), id);
export const commentRow = (db: Db, id: string): CommentRow | undefined => getRow<CommentRow>(db.prepare('SELECT * FROM comments WHERE id = ?'), id);

export function applyCommentThread(db: Db, t: SaveSphereReplicaCommentThread): boolean {
  if (itemRow(db, t.itemId) === undefined) return false;
  const known = threadRow(db, t.id);
  const hub: ThreadPrior = { resolvedAt: t.resolved?.at ?? null, resolvedByKind: t.resolved?.by.kind ?? null, resolvedByName: t.resolved?.by.name ?? null, updatedAt: t.updatedAt };
  const pending = known !== undefined && known.prior_json !== null;
  const shown: ThreadPrior = pending ? { resolvedAt: known.resolved_at, resolvedByKind: known.resolved_by_kind, resolvedByName: known.resolved_by_name, updatedAt: known.updated_at } : hub;
  db.prepare(
    `INSERT INTO comment_threads(id, item_id, anchor, quote, orphaned, resolved_at, resolved_by_kind, resolved_by_name, revision, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET item_id = excluded.item_id, anchor = excluded.anchor, quote = excluded.quote, orphaned = excluded.orphaned, resolved_at = excluded.resolved_at,
       resolved_by_kind = excluded.resolved_by_kind, resolved_by_name = excluded.resolved_by_name, revision = excluded.revision, created_at = excluded.created_at, updated_at = excluded.updated_at,
       local = ?, prior_json = ?`,
  ).run(t.id, t.itemId, JSON.stringify(t.anchor), t.quote, +t.orphaned, shown.resolvedAt, shown.resolvedByKind, shown.resolvedByName, t.revision, t.createdAt, shown.updatedAt, pending ? 1 : 0, pending ? JSON.stringify(hub) : null);
  return true;
}

export function applyComment(db: Db, c: SaveSphereReplicaComment): boolean {
  if (itemRow(db, c.itemId) === undefined) return false;
  const known = commentRow(db, c.id);
  const hub: CommentPrior = { body: c.body, editedAt: c.editedAt };
  const pending = known !== undefined && known.prior_json !== null;
  const shown: CommentPrior = pending ? { body: known.body, editedAt: known.edited_at } : hub;
  db.prepare(
    `INSERT INTO comments(id, thread_id, item_id, author_kind, author_name, mine, body, revision, created_at, edited_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET thread_id = excluded.thread_id, item_id = excluded.item_id, author_kind = excluded.author_kind, author_name = excluded.author_name, mine = excluded.mine, body = excluded.body,
       revision = excluded.revision, created_at = excluded.created_at, edited_at = excluded.edited_at, local = ?, prior_json = ?`,
  ).run(c.id, c.threadId, c.itemId, c.author.kind, c.author.name, +c.mine, shown.body, c.revision, c.createdAt, shown.editedAt, pending ? 1 : 0, pending ? JSON.stringify(hub) : null);
  return true;
}

/** The item of a thread or comment the feed deletes, for the change event; the rows go with it. */
export function removeCommentThread(db: Db, threadId: string): string | null {
  const row = threadRow(db, threadId);
  db.prepare('DELETE FROM comments WHERE thread_id = ?').run(threadId);
  db.prepare('DELETE FROM comment_threads WHERE id = ?').run(threadId);
  return row?.item_id ?? null;
}

export function removeComment(db: Db, commentId: string): string | null {
  const row = commentRow(db, commentId);
  db.prepare('DELETE FROM comments WHERE id = ?').run(commentId);
  return row?.item_id ?? null;
}

/** An item's comments and the marks of the item and of its attachments (a purge). Call before the attachment rows go. */
export function removeItemComments(db: Db, itemId: string): void {
  db.prepare('DELETE FROM comments WHERE item_id = ?').run(itemId);
  db.prepare('DELETE FROM comment_threads WHERE item_id = ?').run(itemId);
  db.prepare("DELETE FROM marks WHERE (kind = 'item' AND id = ?) OR (kind = 'attachment' AND id IN (SELECT attachment_id FROM attachments WHERE item_id = ?))").run(itemId, itemId);
}

export function applyMark(db: Db, mark: SaveSphereReplicaMark): void {
  db.prepare('INSERT INTO marks(kind, id, body) VALUES(?, ?, ?) ON CONFLICT(kind, id) DO UPDATE SET body = excluded.body').run(mark.kind, mark.id, JSON.stringify(mark));
}

/** `ref` is the feed's `<kind>:<id>`. */
export function removeMark(db: Db, ref: string): void {
  const split = ref.indexOf(':');
  if (split > 0) db.prepare('DELETE FROM marks WHERE kind = ? AND id = ?').run(ref.slice(0, split), ref.slice(split + 1));
}

/** The marks of one kind: of the given ids, or every one. */
export function listMarks(db: Db, kind: SaveSphereReplicaMarkKind, ids?: readonly string[]): SaveSphereReplicaMark[] {
  const rows = ids === undefined
    ? allRows<{ body: string }>(db.prepare('SELECT body FROM marks WHERE kind = ? ORDER BY id'), kind)
    : allRows<{ body: string }>(db.prepare('SELECT body FROM marks WHERE kind = ? AND id IN (SELECT value FROM json_each(?)) ORDER BY id'), kind, JSON.stringify(ids));
  return rows.map((r) => JSON.parse(r.body) as SaveSphereReplicaMark);
}

/** An item's threads as the owner sees them, oldest first (the Hub's shape, plus `pending` for what the Hub has not acknowledged). A thread whose comments have not arrived is left out. */
export function listCommentThreads(db: Db, itemId: string): ReplicaCommentThread[] {
  const threads = allRows<ThreadRow>(db.prepare('SELECT * FROM comment_threads WHERE item_id = ? AND withdrawn = 0 ORDER BY created_at, id'), itemId);
  const comments = allRows<CommentRow>(db.prepare('SELECT * FROM comments WHERE item_id = ? AND withdrawn = 0 ORDER BY created_at, id'), itemId);
  return threads.flatMap((t) => {
    const own = comments.filter((c) => c.thread_id === t.id);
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
      comments: own.map((c) => ({ id: c.id, author: { kind: c.author_kind, name: c.author_name }, mine: c.mine === 1, body: c.body, createdAt: c.created_at, editedAt: c.edited_at, pending: c.local === 1 })),
    }];
  });
}
