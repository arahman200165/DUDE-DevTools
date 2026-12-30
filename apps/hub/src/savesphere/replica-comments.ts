import type { SaveSphereCommentAnchor, SaveSphereReplicaComment, SaveSphereReplicaCommentThread } from '@dude-devtools/contracts/hub';
import type { Db } from '@dude-devtools/sqlite-store';

/**
 * The comment bodies a replica asks for (32-SS6, Milestone 1080, PD-276): the owner's view, quotes included, names only (never an author ID). A row of an item the replica may not hold is left out, so the route
 * answers it as missing; a vault item has no `items` row and so no comments.
 */
export function loadReplicaCommentThreads(db: Db, ids: readonly string[], replicable: (itemId: string) => boolean): SaveSphereReplicaCommentThread[] {
  const rows = db.prepare('SELECT * FROM comment_threads WHERE id IN (SELECT value FROM json_each(?))').all(JSON.stringify(ids)) as unknown as Array<{
    id: string; item_id: string; anchor: string; quote: string; orphaned: number; resolved_at: string | null; resolved_by_kind: 'owner' | 'guest' | null; resolved_by_name: string | null; revision: number; created_at: string; updated_at: string;
  }>;
  return rows.filter((row) => replicable(row.item_id)).map((row) => ({
    id: row.id,
    itemId: row.item_id,
    anchor: JSON.parse(row.anchor) as SaveSphereCommentAnchor,
    quote: row.quote,
    orphaned: row.orphaned === 1,
    resolved: row.resolved_at === null ? null : { at: row.resolved_at, by: { kind: row.resolved_by_kind!, name: row.resolved_by_name! } },
    revision: row.revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}

export function loadReplicaComments(db: Db, ids: readonly string[], replicable: (itemId: string) => boolean): SaveSphereReplicaComment[] {
  const rows = db.prepare('SELECT c.*, t.item_id FROM comments c JOIN comment_threads t ON t.id = c.thread_id WHERE c.id IN (SELECT value FROM json_each(?))').all(JSON.stringify(ids)) as unknown as Array<{
    id: string; thread_id: string; item_id: string; author_kind: 'owner' | 'guest'; author_name: string; body: string; revision: number; created_at: string; edited_at: string | null;
  }>;
  return rows.filter((row) => replicable(row.item_id)).map((row) => ({
    id: row.id,
    threadId: row.thread_id,
    itemId: row.item_id,
    author: { kind: row.author_kind, name: row.author_name },
    mine: row.author_kind === 'owner',
    body: row.body,
    revision: row.revision,
    createdAt: row.created_at,
    editedAt: row.edited_at,
  }));
}
