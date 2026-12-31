/**
 * Resynchronizing a replica whose feed cursor expired (32-SS6, Milestone 1089, PD-286). The Hub compacted deletions it had not read, so the replica asks the Hub about everything it holds (`POST /replica/entities`),
 * removes what is `missing` exactly as the feed's `delete` rows would have, and reads the feed again from 0. Shared by the desktop and Android replicas, whose tables are the same.
 */

/** Everything a replica holds that the Hub should know. What this device made and the Hub has not acknowledged is left out: the Hub not knowing it yet says nothing. */
export const REPLICA_HELD_REFS_SQL = `
SELECT 'item' AS kind, item_id AS id FROM items WHERE item_id NOT IN (SELECT item_id FROM outbox_ops WHERE item_id IS NOT NULL AND op_type IN ('item.create', 'journal.open') AND state NOT IN ('acked', 'conflict'))
UNION ALL SELECT 'collection', collection_id FROM collections WHERE collection_id NOT IN (SELECT json_extract(envelope, '$.op.id') FROM outbox_ops WHERE op_type = 'collection.create' AND state NOT IN ('acked', 'conflict'))
UNION ALL SELECT 'tag', tag_id FROM tags
UNION ALL SELECT 'link', link_id FROM links WHERE local_derived = 0 AND sync_state = 'synced'
UNION ALL SELECT 'attachment', attachment_id FROM attachments
UNION ALL SELECT 'passages', item_id FROM passages WHERE origin = 'feed' GROUP BY item_id
UNION ALL SELECT 'item-type', id FROM item_types
UNION ALL SELECT 'property-def', id FROM property_defs
UNION ALL SELECT 'item-property', item_id || ':' || property_id FROM item_properties
UNION ALL SELECT 'view', id FROM views
UNION ALL SELECT 'saved-search', id FROM saved_searches
UNION ALL SELECT 'task-completion', id FROM task_completions WHERE local = 0
UNION ALL SELECT 'reminder', id FROM reminders WHERE local = 0
UNION ALL SELECT 'comment-thread', id FROM comment_threads WHERE local = 0
UNION ALL SELECT 'comment', id FROM comments WHERE local = 0
UNION ALL SELECT 'mark', kind || ':' || id FROM marks
`;

/** The `delete` feed rows that stand in for the ones compaction removed, numbered above `cursor` so the replica applies them. */
export function resyncDeletes<K extends string>(gone: ReadonlyArray<{ kind: K; id: string }>, cursor: number): Array<{ seq: number; entityKind: K; entityId: string; op: 'delete'; revision: number }> {
  return gone.map((ref, index) => ({ seq: cursor + index + 1, entityKind: ref.kind, entityId: ref.id, op: 'delete', revision: 0 }));
}
