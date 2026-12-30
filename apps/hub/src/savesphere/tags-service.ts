import { isItemId } from '@dude-devtools/savesphere';
import { appendFeed, pairKey } from './change-feed.js';
import { SaveSphereError, commit, deviceIdOf, iso } from './context.js';
import type { SaveSphereActor, SaveSphereContext } from './context.js';
import { noteManualChange } from './item-pins.js';
import { changeItemSets, ensureTagRow, loadTagNames, normalizeTagNames, tagDiff, writeTagChanges } from './memberships.js';

/**
 * Tags (32-SS2, Milestone 865, PD-128). A tag is a name that is unique case-insensitively; it is created the first time something uses
 * it and stored in its normalized form (`normalizeTagName`: NFC, lowercase, collapsed whitespace, no leading `#`), because SQLite's
 * `NOCASE` folds ASCII only. Tagging an item is an add-wins set element: it moves the item's revision and writes an `item-tag` feed row
 * (a removal a tombstone). Renames and merges are last-writer-wins on the tag. A tag with no items stays until it is merged away. Tag
 * changes write feed rows but no audit row.
 */
export interface TagView {
  id: string;
  name: string;
  createdAt: string;
  /** Items that carry it, not counting trashed ones. */
  itemCount: number;
}

export interface TagsService {
  /** Create-on-use: the tag with this name in any case, created when missing. */
  ensure(name: string, actor: SaveSphereActor): TagView;
  get(id: string): TagView | undefined;
  /** Every tag by name with its item count (trashed items not counted). */
  list(): TagView[];
  /** Renames a tag. `tag-exists` when another tag already has that name (merge instead); a change of case only is allowed. */
  rename(id: string, name: string, actor: SaveSphereActor): TagView;
  /** Moves every item of `sourceId` to `targetId` and removes the source tag. Items that carry both end with one. */
  merge(sourceId: string, targetId: string, actor: SaveSphereActor): { moved: number; tag: TagView };
  /** Tags an item (create-on-use). Idempotent: returns whether the item gained the tag. */
  addToItem(itemId: string, name: string, actor: SaveSphereActor): { added: boolean };
  removeFromItem(itemId: string, name: string, actor: SaveSphereActor): { removed: boolean };
  /** An item's tag names, sorted. */
  forItem(itemId: string): string[];
}

const COUNTS = `(SELECT COUNT(*) FROM item_tags it JOIN items i ON i.id = it.item_id WHERE it.tag_id = t.id AND i.trashed_at IS NULL)`;

interface TagRowWithCount {
  id: string;
  name: string;
  created_at: string;
  n: number;
}

const toView = (row: TagRowWithCount): TagView => ({ id: row.id, name: row.name, createdAt: row.created_at, itemCount: row.n });

export function createTagsService(ctx: SaveSphereContext): TagsService {
  const { db } = ctx;
  const select = (where: string) => `SELECT t.id, t.name, t.created_at, ${COUNTS} AS n FROM tags t ${where}`;
  const rowOf = (id: string): TagRowWithCount | undefined => db.prepare(select('WHERE t.id = ?')).get(id) as TagRowWithCount | undefined;
  const requireTag = (id: string): TagRowWithCount => {
    const row = rowOf(id);
    if (row === undefined) throw new SaveSphereError('not-found', 'That tag does not exist.');
    return row;
  };
  const itemExists = (id: string): boolean => db.prepare('SELECT 1 AS x FROM items WHERE id = ?').get(id) !== undefined;

  function singleName(name: string): string {
    const names = normalizeTagNames([name]);
    return names[0]!;
  }

  return {
    ensure(name, actor) {
      const normalized = singleName(name);
      return commit(ctx, () => toView(requireTag(ensureTagRow(ctx, normalized, ctx.now(), deviceIdOf(actor)).tag.id)));
    },

    get: (id) => {
      const row = rowOf(id);
      return row === undefined ? undefined : toView(row);
    },

    list: () => (db.prepare(`${select('')} ORDER BY t.name`).all() as unknown as TagRowWithCount[]).map(toView),

    rename(id, name, actor) {
      const normalized = singleName(name);
      return commit(ctx, () => {
        const row = requireTag(id);
        if (row.name === normalized) return toView(row);
        const clash = db.prepare('SELECT id FROM tags WHERE name = ?').get(normalized) as { id: string } | undefined;
        if (clash !== undefined && clash.id !== id) throw new SaveSphereError('tag-exists', 'Another tag already has that name; merge the tags instead.');
        db.prepare('UPDATE tags SET name = ? WHERE id = ?').run(normalized, id);
        appendFeed(db, { kind: 'tag', id, op: 'upsert', revision: 0, at: ctx.now(), deviceId: deviceIdOf(actor) });
        return toView(requireTag(id));
      });
    },

    merge(sourceId, targetId, actor) {
      if (sourceId === targetId) throw new SaveSphereError('invalid', 'A tag cannot be merged into itself.');
      return commit(ctx, () => {
        requireTag(sourceId);
        requireTag(targetId);
        const at = ctx.now();
        const deviceId = deviceIdOf(actor);
        const stamp = iso(at);
        const itemIds = (db.prepare('SELECT item_id FROM item_tags WHERE tag_id = ? ORDER BY item_id').all(sourceId) as unknown as { item_id: string }[]).map((row) => row.item_id);
        const bump = db.prepare('UPDATE items SET revision = revision + 1 WHERE id = ? RETURNING revision');
        for (const itemId of itemIds) {
          // Housekeeping, not an edit: the revision moves so replicas notice, but the trash clock and `updated_at` stay.
          const { revision } = bump.get(itemId) as { revision: number };
          const added = db.prepare('INSERT OR IGNORE INTO item_tags(item_id, tag_id, added_at) VALUES(?, ?, ?)').run(itemId, targetId, stamp);
          if (Number(added.changes) > 0) appendFeed(db, { kind: 'item-tag', id: pairKey(itemId, targetId), op: 'upsert', revision, at, deviceId });
          db.prepare('DELETE FROM item_tags WHERE item_id = ? AND tag_id = ?').run(itemId, sourceId);
          appendFeed(db, { kind: 'item-tag', id: pairKey(itemId, sourceId), op: 'delete', revision, at, deviceId });
        }
        db.prepare('DELETE FROM tags WHERE id = ?').run(sourceId);
        appendFeed(db, { kind: 'tag', id: sourceId, op: 'delete', revision: 0, at, deviceId });
        return { moved: itemIds.length, tag: toView(requireTag(targetId)) };
      });
    },

    addToItem(itemId, name, actor) {
      const normalized = singleName(name);
      if (!isItemId(itemId)) throw new SaveSphereError('invalid', 'The item id is not valid.');
      return commit(ctx, () => {
        if (!itemExists(itemId)) throw new SaveSphereError('not-found', 'That item does not exist.');
        const have = loadTagNames(ctx, itemId);
        if (have.includes(normalized)) return { added: false };
        const diff = tagDiff(ctx, itemId, [...have, normalized]);
        const at = ctx.now();
        changeItemSets(ctx, itemId, at, deviceIdOf(actor), (revision) => writeTagChanges(ctx, itemId, diff, revision, at, deviceIdOf(actor)), { leavesInbox: actor.kind !== 'guest' });
        noteManualChange(ctx, itemId, actor, ['tags'], at);
        return { added: true };
      });
    },

    removeFromItem(itemId, name, actor) {
      const normalized = singleName(name);
      return commit(ctx, () => {
        if (!itemExists(itemId)) throw new SaveSphereError('not-found', 'That item does not exist.');
        if (!loadTagNames(ctx, itemId).includes(normalized)) return { removed: false };
        const at = ctx.now();
        changeItemSets(ctx, itemId, at, deviceIdOf(actor), (revision) => writeTagChanges(ctx, itemId, { add: [], remove: [normalized] }, revision, at, deviceIdOf(actor)));
        noteManualChange(ctx, itemId, actor, ['tags'], at);
        return { removed: true };
      });
    },

    forItem: (itemId) => loadTagNames(ctx, itemId),
  };
}
