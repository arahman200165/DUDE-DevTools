import { SHARING_LIMITS, parseCommentAnchor } from '@dude-devtools/savesphere';
import type { CommentAnchor } from '@dude-devtools/savesphere';
import type { SaveSphereComment, SaveSphereCommentAnchorInput, SaveSphereCommentThread } from '@dude-devtools/contracts/hub';
import type { Db } from '@dude-devtools/sqlite-store';
import { appendFeed } from '../change-feed.js';
import { SaveSphereError, auditEvent, commit, iso } from '../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../context.js';
import type { DocStore } from '../docs/doc-store.js';
import { createAnchorTargets } from './comment-anchors.js';
import type { AnchorMemo } from './comment-anchors.js';
import { recordGuestActivity } from './guest-records.js';

/**
 * Comments (32-SS6, Milestone 1073, PD-276): threads and replies as rows. The CALLER has decided access (the owner routes, or the grant resolver for a guest); this service only holds that a thread or comment
 * belongs to the item named, that a guest changes their own comments only, the size limits and the orphaned state. Every change writes its change-feed row and audit row in one transaction, then says which
 * item changed. A vault item has no `items` row, so it has no comments.
 */
export interface CommentAuthor {
  kind: 'owner' | 'guest';
  /** The owner's or the guest's id: stored, never told. */
  id: string;
  /** The name the Hub holds for them: stored with what they write. */
  name: string;
  /** A guest with `history` on the item: they are answered quotes of text that is no longer there. */
  history?: boolean;
  /** Who the audit row names when it is not the author (the owner writing through a replica: the device). */
  auditActor?: SaveSphereActor;
}

type CommentViewer = Pick<CommentAuthor, 'kind' | 'id' | 'history'>;

/** A burst of edits re-checks an item's anchors once. */
export const COMMENT_ANCHOR_QUIET_MS = 500;

interface ThreadRow {
  id: string;
  item_id: string;
  anchor: string;
  quote: string;
  orphaned: number;
  resolved_at: string | null;
  resolved_by_kind: 'owner' | 'guest' | null;
  resolved_by_name: string | null;
  revision: number;
  created_at: string;
  updated_at: string;
}

interface CommentRow {
  id: string;
  thread_id: string;
  author_kind: 'owner' | 'guest';
  author_id: string;
  author_name: string;
  body: string;
  revision: number;
  created_at: string;
  edited_at: string | null;
}

/**
 * A trashed attachment orphans the threads anchored in it, and restoring it brings them back (the quote stays either way). Call inside the transaction that trashes or restores.
 */
export function markAttachmentThreads(db: Db, attachmentId: string, orphaned: boolean, at: number): void {
  const flag = orphaned ? 1 : 0;
  const rows = db.prepare('SELECT id, revision FROM comment_threads WHERE attachment_id = ? AND orphaned <> ?').all(attachmentId, flag) as unknown as Array<{ id: string; revision: number }>;
  for (const row of rows) {
    db.prepare('UPDATE comment_threads SET orphaned = ?, revision = ? WHERE id = ?').run(flag, row.revision + 1, row.id);
    appendFeed(db, { kind: 'comment-thread', id: row.id, op: 'upsert', revision: row.revision + 1, at, deviceId: null });
  }
}

export function createCommentService(options: { ctx: SaveSphereContext; docs: () => DocStore | undefined; changed?: (itemId: string) => void }) {
  const { ctx } = options;
  const { db } = ctx;
  const changed = options.changed ?? (() => undefined);
  const targets = createAnchorTargets({ db, docs: options.docs });

  const fail = (code: 'invalid' | 'not-found' | 'limit-exceeded', message: string): never => { throw new SaveSphereError(code, message); };
  const itemExists = (itemId: string): boolean => db.prepare('SELECT 1 AS x FROM items WHERE id = ?').get(itemId) !== undefined;
  const requireItem = (itemId: string): void => { if (!itemExists(itemId)) fail('not-found', 'That item does not exist.'); };

  function requireBody(body: string): void {
    if (body.trim() === '' || body.length > SHARING_LIMITS.commentMaxLength || body.includes('\u0000')) fail('invalid', 'A comment is 1 to 10,000 characters of text.');
  }

  function requireRoom(itemId: string): void {
    const row = db.prepare('SELECT COUNT(*) AS n FROM comments c JOIN comment_threads t ON t.id = c.thread_id WHERE t.item_id = ?').get(itemId) as { n: number | bigint };
    if (Number(row.n) >= SHARING_LIMITS.commentsPerItem) fail('limit-exceeded', 'This item has as many comments as it can hold.');
  }

  const threadRow = (itemId: string, threadId: string): ThreadRow =>
    (db.prepare('SELECT * FROM comment_threads WHERE id = ? AND item_id = ?').get(threadId, itemId) as ThreadRow | undefined) ?? fail('not-found', 'That thread does not exist.');

  /** The comment, if it is of this item and the author may change it. Someone else's comment reads as absent. */
  function ownComment(itemId: string, commentId: string, author: CommentAuthor, ownerMayActOnAny: boolean): CommentRow {
    const row = db.prepare('SELECT c.* FROM comments c JOIN comment_threads t ON t.id = c.thread_id WHERE c.id = ? AND t.item_id = ?').get(commentId, itemId) as CommentRow | undefined;
    const mine = row !== undefined && row.author_kind === author.kind && (author.kind === 'owner' || row.author_id === author.id);
    return row !== undefined && (mine || (ownerMayActOnAny && author.kind === 'owner')) ? row : fail('not-found', 'That comment does not exist.');
  }

  /** A guest without `history` is answered a quote only while its words are still in the item: it would otherwise hand them deleted content. */
  function quoteFor(row: ThreadRow, viewer: CommentViewer, memo: AnchorMemo): string {
    if (row.quote === '' || viewer.kind === 'owner' || viewer.history === true) return row.quote;
    return row.orphaned === 0 && targets.holds(row.item_id, JSON.parse(row.anchor) as CommentAnchor, row.quote, memo) ? row.quote : '';
  }

  function view(row: ThreadRow, viewer: CommentViewer, memo: AnchorMemo = new WeakMap()): SaveSphereCommentThread {
    const comments = db.prepare('SELECT * FROM comments WHERE thread_id = ? ORDER BY created_at, id').all(row.id) as unknown as CommentRow[];
    return {
      id: row.id,
      itemId: row.item_id,
      anchor: JSON.parse(row.anchor) as CommentAnchor,
      quote: quoteFor(row, viewer, memo),
      orphaned: row.orphaned === 1,
      resolved: row.resolved_at === null ? null : { at: row.resolved_at, by: { kind: row.resolved_by_kind!, name: row.resolved_by_name! } },
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      comments: comments.map((c): SaveSphereComment => ({
        id: c.id,
        author: { kind: c.author_kind, name: c.author_name },
        mine: c.author_kind === viewer.kind && (viewer.kind === 'owner' || c.author_id === viewer.id),
        body: c.body,
        createdAt: c.created_at,
        editedAt: c.edited_at,
      })),
    };
  }

  /** The audit row and, for a guest, the activity row. Call inside the change's transaction. */
  function record(
    author: CommentAuthor, event: 'savesphere.comment-created' | 'savesphere.comment-updated' | 'savesphere.comment-deleted' | 'savesphere.comment-thread-resolved' | 'savesphere.comment-thread-reopened',
    detail: { itemId: string; threadId: string; commentId?: string },
  ): void {
    const at = ctx.now();
    if (author.kind === 'guest' && event === 'savesphere.comment-created') {
      recordGuestActivity(db, author.id, { itemId: detail.itemId }, 'comment', iso(at));
    }
    auditEvent(ctx, { event, actor: author.auditActor ?? { kind: author.kind, id: author.id }, at, dedupeKey: `${event}:${ctx.newId()}`, detail: { ...detail } });
  }

  function addComment(threadId: string, body: string, author: CommentAuthor, at: number, id: string = ctx.newId()): string {
    db.prepare('INSERT INTO comments(id, thread_id, author_kind, author_id, author_name, body, created_at) VALUES(?, ?, ?, ?, ?, ?, ?)').run(id, threadId, author.kind, author.id, author.name, body, iso(at));
    appendFeed(db, { kind: 'comment', id, op: 'upsert', revision: 1, at, deviceId: null });
    return id;
  }

  /** Bumps the thread and writes its feed row. */
  function touchThread(row: ThreadRow, at: number, set = '', ...values: Array<string | null>): void {
    db.prepare(`UPDATE comment_threads SET ${set}revision = ?, updated_at = ? WHERE id = ?`).run(...values, row.revision + 1, iso(at), row.id);
    appendFeed(db, { kind: 'comment-thread', id: row.id, op: 'upsert', revision: row.revision + 1, at, deviceId: null });
  }

  /** Runs a change, then says the item changed. */
  function write<T>(itemId: string, change: () => T): T {
    const result = commit(ctx, change);
    changed(itemId);
    return result;
  }

  /** Re-checks every anchored thread of an item against its documents and stores what changed. Without a document store a stored flag stands. */
  function refresh(itemId: string): void {
    const rows = db.prepare("SELECT * FROM comment_threads WHERE item_id = ? AND anchor_kind <> 'item'").all(itemId) as unknown as ThreadRow[];
    if (rows.length === 0) return;
    const memo: AnchorMemo = new WeakMap();
    const stale = rows.filter((row) => {
      const target = targets.find(itemId, JSON.parse(row.anchor) as CommentAnchor, memo);
      return target !== null && target.present === (row.orphaned === 1);
    });
    if (stale.length === 0) return;
    write(itemId, () => {
      const at = ctx.now();
      for (const row of stale) {
        // Not activity: `updated_at` stays.
        db.prepare('UPDATE comment_threads SET orphaned = ?, revision = ? WHERE id = ?').run(1 - row.orphaned, row.revision + 1, row.id);
        appendFeed(db, { kind: 'comment-thread', id: row.id, op: 'upsert', revision: row.revision + 1, at, deviceId: null });
      }
    });
  }

  return {
    refresh,

    /** The item's threads, oldest first. */
    list(itemId: string, viewer: CommentViewer): SaveSphereCommentThread[] {
      requireItem(itemId);
      refresh(itemId);
      const rows = db.prepare('SELECT * FROM comment_threads WHERE item_id = ? ORDER BY created_at, id').all(itemId) as unknown as ThreadRow[];
      const memo: AnchorMemo = new WeakMap();
      return rows.map((row) => view(row, viewer, memo));
    },

    /** `ids` are a replica's own, for a comment it made offline. */
    create(itemId: string, input: SaveSphereCommentAnchorInput, body: string, author: CommentAuthor, ids: { threadId?: string; commentId?: string } = {}): SaveSphereCommentThread {
      requireItem(itemId);
      requireBody(body);
      const parsed = parseCommentAnchor(input) ?? fail('invalid', 'That anchor is not valid.');
      const { anchor } = parsed;
      const target = targets.find(itemId, anchor);
      if (target === null || !target.present) return fail('invalid', 'That part of the item is not there.');
      const threadId = ids.threadId ?? ctx.newId();
      write(itemId, () => {
        requireRoom(itemId);
        const at = ctx.now();
        db.prepare('INSERT INTO comment_threads(id, item_id, anchor_kind, anchor, attachment_id, quote, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
          .run(threadId, itemId, anchor.kind, JSON.stringify(anchor), anchor.kind === 'pdf' ? anchor.attachmentId : null, anchor.kind === 'pdf' ? parsed.quote : target.quote, iso(at), iso(at));
        appendFeed(db, { kind: 'comment-thread', id: threadId, op: 'upsert', revision: 1, at, deviceId: null });
        record(author, 'savesphere.comment-created', { itemId, threadId, commentId: addComment(threadId, body, author, at, ids.commentId) });
      });
      return view(threadRow(itemId, threadId), author);
    },

    reply(itemId: string, threadId: string, body: string, author: CommentAuthor, id?: string): SaveSphereCommentThread {
      requireBody(body);
      write(itemId, () => {
        const row = threadRow(itemId, threadId);
        requireRoom(itemId);
        const at = ctx.now();
        const commentId = addComment(threadId, body, author, at, id);
        touchThread(row, at);
        record(author, 'savesphere.comment-created', { itemId, threadId, commentId });
      });
      return view(threadRow(itemId, threadId), author);
    },

    /** An author changes their own comment; nobody rewrites another's. */
    edit(itemId: string, commentId: string, body: string, author: CommentAuthor): SaveSphereCommentThread {
      requireBody(body);
      const threadId = write(itemId, () => {
        const row = ownComment(itemId, commentId, author, false);
        const at = ctx.now();
        db.prepare('UPDATE comments SET body = ?, edited_at = ?, revision = ? WHERE id = ?').run(body, iso(at), row.revision + 1, commentId);
        appendFeed(db, { kind: 'comment', id: commentId, op: 'upsert', revision: row.revision + 1, at, deviceId: null });
        record(author, 'savesphere.comment-updated', { itemId, threadId: row.thread_id, commentId });
        return row.thread_id;
      });
      return view(threadRow(itemId, threadId), author);
    },

    /** Deletes a comment (an author their own, the owner any); null when it was the thread's last and the thread went with it. */
    remove(itemId: string, commentId: string, author: CommentAuthor): SaveSphereCommentThread | null {
      const threadId = write(itemId, () => {
        const row = ownComment(itemId, commentId, author, true);
        const thread = threadRow(itemId, row.thread_id);
        const at = ctx.now();
        db.prepare('DELETE FROM comments WHERE id = ?').run(commentId);
        appendFeed(db, { kind: 'comment', id: commentId, op: 'delete', revision: row.revision + 1, at, deviceId: null });
        record(author, 'savesphere.comment-deleted', { itemId, threadId: thread.id, commentId });
        if (db.prepare('SELECT 1 AS x FROM comments WHERE thread_id = ? LIMIT 1').get(thread.id) !== undefined) {
          touchThread(thread, at);
          return thread.id;
        }
        db.prepare('DELETE FROM comment_threads WHERE id = ?').run(thread.id);
        appendFeed(db, { kind: 'comment-thread', id: thread.id, op: 'delete', revision: thread.revision + 1, at, deviceId: null });
        return null;
      });
      return threadId === null ? null : view(threadRow(itemId, threadId), author);
    },

    setResolved(itemId: string, threadId: string, resolved: boolean, author: CommentAuthor): SaveSphereCommentThread {
      const row = threadRow(itemId, threadId);
      if ((row.resolved_at !== null) !== resolved) {
        write(itemId, () => {
          const at = ctx.now();
          touchThread(row, at, 'resolved_at = ?, resolved_by_kind = ?, resolved_by_name = ?, ', resolved ? iso(at) : null, resolved ? author.kind : null, resolved ? author.name : null);
          record(author, resolved ? 'savesphere.comment-thread-resolved' : 'savesphere.comment-thread-reopened', { itemId, threadId });
        });
      }
      return view(threadRow(itemId, threadId), author);
    },

    /** Re-checks anchors shortly after a document of an item with anchored threads changes, so replicas learn of an orphaned thread without anyone opening it. Returns the stop. */
    watchDocuments(quietMs: number = COMMENT_ANCHOR_QUIET_MS): () => void {
      const docs = options.docs();
      if (docs === undefined) return () => undefined;
      const waiting = new Map<string, NodeJS.Timeout>();
      const stop = docs.onApplied(({ itemId }) => {
        if (waiting.has(itemId)) return;
        if (db.prepare("SELECT 1 AS x FROM comment_threads WHERE item_id = ? AND anchor_kind IN ('text', 'ink', 'canvas') LIMIT 1").get(itemId) === undefined) return;
        const timer = setTimeout(() => {
          waiting.delete(itemId);
          // A read re-checks too, so a pass that fails (the database closing) loses nothing.
          try { refresh(itemId); } catch { /* the next read does it */ }
        }, quietMs);
        timer.unref();
        waiting.set(itemId, timer);
      });
      return () => {
        stop();
        for (const timer of waiting.values()) clearTimeout(timer);
        waiting.clear();
      };
    },
  };
}
export type CommentService = ReturnType<typeof createCommentService>;
