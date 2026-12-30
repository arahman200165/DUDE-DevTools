import { applyResurfaceAction } from '@dude-devtools/savesphere';
import type { SaveSphereOwnerOp } from '@dude-devtools/contracts/hub';
import { SaveSphereError, auditEvent, iso } from './context.js';
import type { SaveSphereActor, SaveSphereContext } from './context.js';
import type { ItemsService } from './items-service.js';
import type { LinksService } from './links-service.js';
import type { MetadataOpOutcome } from './metadata-ops.js';
import { parseResurfaceText } from './resurface/resurface-attr.js';
import type { CommentAuthor, CommentService } from './sharing/comment-service.js';
import type { StructureOpContext } from './structure-ops.js';

/**
 * The owner-decision operations a replica pushes (32-SS6, Milestone 1080; the wire schema `savesphere-replica-owner-ops.schema.ts` documents each). Each goes through the service of the owner routes, so the validators,
 * limits, feed rows and audit are theirs; the writer is the owner, and the audit names the device. A comment made offline is stamped with the Hub's clock.
 */
export type OwnerOp = SaveSphereOwnerOp;

const OWNER_TYPES: ReadonlySet<string> = new Set([
  'comment.create', 'comment.edit', 'comment.delete', 'comment.thread-resolve', 'comment.thread-reopen', 'resurface.set', 'pins.unset', 'link.update', 'item.resolve-review',
]);
export const isOwnerOp = (op: { type: string }): op is OwnerOp => OWNER_TYPES.has(op.type);

/** What the appliers of structure and owner operations need beyond the notes services. */
export interface ReplicaOpContext extends StructureOpContext {
  comments?: CommentService;
  /** The owner's display name, stored with a comment. */
  ownerName?: string;
}

export function applyOwnerOp(ctx: SaveSphereContext, services: { items: ItemsService; links: LinksService }, deviceId: string, op: OwnerOp, editedAt: string, context: ReplicaOpContext): MetadataOpOutcome {
  const actor: SaveSphereActor = { kind: 'device', id: deviceId };
  const { db } = ctx;
  const done = (changed: boolean): MetadataOpOutcome => ({ type: op.type, status: changed ? 'applied' : 'unchanged' });
  const comments = (): CommentService => {
    if (context.comments === undefined) throw new SaveSphereError('invalid', 'Comment operations are not available.');
    return context.comments;
  };
  const author: CommentAuthor = { kind: 'owner', id: context.ownerKey ?? 'owner', name: context.ownerName ?? 'Owner', auditActor: actor };
  const threadItem = (threadId: string): string | undefined => (db.prepare('SELECT item_id FROM comment_threads WHERE id = ?').get(threadId) as { item_id: string } | undefined)?.item_id;
  const commentThread = (commentId: string): string | undefined => (db.prepare('SELECT thread_id FROM comments WHERE id = ?').get(commentId) as { thread_id: string } | undefined)?.thread_id;

  switch (op.type) {
    case 'comment.create': {
      const service = comments();
      const existing = commentThread(op.commentId);
      if (existing !== undefined) {
        if (existing !== op.threadId || threadItem(existing) !== op.itemId) throw new SaveSphereError('exists', 'A comment with that id already exists.');
        return done(false);
      }
      if (op.anchor === undefined) service.reply(op.itemId, op.threadId, op.body, author, op.commentId);
      else {
        if (threadItem(op.threadId) !== undefined) throw new SaveSphereError('exists', 'A thread with that id already exists.');
        service.create(op.itemId, op.anchor, op.body, author, { threadId: op.threadId, commentId: op.commentId });
      }
      return done(true);
    }
    case 'comment.edit': {
      const row = db.prepare('SELECT body FROM comments WHERE id = ?').get(op.commentId) as { body: string } | undefined;
      if (row?.body === op.body) return done(false);
      comments().edit(op.itemId, op.commentId, op.body, author);
      return done(true);
    }
    case 'comment.delete': {
      if (commentThread(op.commentId) === undefined) return done(false);
      comments().remove(op.itemId, op.commentId, author);
      return done(true);
    }
    case 'comment.thread-resolve':
    case 'comment.thread-reopen': {
      const resolved = op.type === 'comment.thread-resolve';
      const before = db.prepare('SELECT resolved_at FROM comment_threads WHERE id = ?').get(op.threadId) as { resolved_at: string | null } | undefined;
      comments().setResolved(op.itemId, op.threadId, resolved, author);
      return done((before?.resolved_at != null) !== resolved);
    }
    case 'resurface.set': {
      const row = db.prepare('SELECT resurface FROM items WHERE id = ?').get(op.itemId) as { resurface: string } | undefined;
      if (row === undefined) throw new SaveSphereError('not-found', 'That item does not exist.');
      const edited = Date.parse(editedAt);
      if (Number.isNaN(edited)) throw new SaveSphereError('invalid', 'The edit time is not a valid date.');
      let attr = null;
      if (op.action !== 'undo') {
        const next = applyResurfaceAction(parseResurfaceText(row.resurface), { action: op.action, until: op.until }, iso(Math.min(edited, ctx.now())));
        if (!next.ok) throw new SaveSphereError('invalid', 'A snooze needs a date in the future, at most a year away.');
        attr = next.attr;
      }
      const result = services.items.setResurface(op.itemId, attr, actor);
      if (result.changed) auditEvent(ctx, { event: 'savesphere.resurface-updated', actor, at: ctx.now(), dedupeKey: `resurface.updated:${op.itemId}:${result.item.revision}`, detail: { itemId: op.itemId, action: op.action } });
      return done(result.changed);
    }
    case 'pins.unset': return done(services.items.unsetPins(op.itemId, op.fields, actor).changed);
    case 'link.update': {
      const before = services.links.get(op.id);
      services.links.updateLabel(op.id, op.label, { deviceId });
      return done(before?.label !== op.label);
    }
    case 'item.resolve-review': {
      const before = services.items.get(op.id);
      services.items.resolveReview(op.id, actor);
      return done(before?.needsReview === true || before?.deletedEdit === true);
    }
  }
}
