import { COLLECTION_DEPTH_MAX, isCollectionId, isItemId, isValidCollectionName } from '@dude-devtools/savesphere';
import type { CollectionKind, CollectionRecord } from '@dude-devtools/savesphere';
import { appendFeed } from './change-feed.js';
import { SaveSphereError, auditEvent, commit, deviceIdOf, iso } from './context.js';
import type { SaveSphereActor, SaveSphereContext } from './context.js';
import { createItemsService } from './items-service.js';
import type { ItemPage, ListItemsQuery } from './items-service.js';
import { noteManualChange } from './item-pins.js';
import { changeItemSets, loadCollectionIds, memberDiff, writeMemberChanges } from './memberships.js';

/**
 * Notebooks and collections (32-SS2, Milestone 865, PD-128). One table holds the tree: a root collection is a notebook and a nested one a
 * collection, so `kind` is derived from the parent and never stored. Items belong by reference, to any number of collections, as an
 * add-wins set (`collection_members`). A move refuses a cycle and a subtree that would go deeper than `COLLECTION_DEPTH_MAX`.
 * Trashing a collection trashes its subtree under one timestamp and leaves the items in it untouched; restoring brings back exactly the
 * descendants that went with it, and a collection whose parent is still in the trash returns to the root, so nothing is lost. Renames and moves are
 * last-writer-wins (no `basedOnRevision`); membership changes write feed rows but, like tag changes, no audit row.
 */
export interface CollectionView extends CollectionRecord {
  sort: number;
  /** Present only when a list or tree was asked for `counts`. */
  itemCount?: number;
}

export interface CollectionNode extends CollectionView {
  children: CollectionNode[];
}

export interface CreateCollectionInput {
  /** A replica's own id for a collection it created offline (a UUIDv7); minted here when absent. */
  id?: string;
  name: string;
  parentId?: string | null;
}

interface CollectionRow {
  id: string;
  parent_id: string | null;
  name: string;
  sort: number;
  trashed_at: string | null;
  revision: number;
  created_at: string;
  updated_at: string;
  is_deck: number;
}

const COLUMNS = 'id, parent_id, name, sort, trashed_at, revision, created_at, updated_at, is_deck';

const toView = (row: CollectionRow): CollectionView => ({
  id: row.id,
  kind: (row.parent_id === null ? 'notebook' : 'collection') satisfies CollectionKind,
  name: row.name,
  parentId: row.parent_id,
  sort: row.sort,
  revision: row.revision,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  trashedAt: row.trashed_at,
  // The flashcard deck flag (PD-250, Milestone 1018): present only when set, so a plain collection keeps its shape.
  ...(row.is_deck === 1 ? { deck: true } : {}),
});

export interface CollectionsService {
  create(input: CreateCollectionInput, actor: SaveSphereActor): CollectionView;
  get(id: string): CollectionView | undefined;
  /** Every collection in tree order (parent, sort, name). Trashed ones only with `includeTrashed`. */
  /** With `counts`, each carries the distinct live (not trashed, not archived) items in it and its subtree: what its list shows by default. */
  list(options?: { includeTrashed?: boolean; counts?: boolean }): CollectionView[];
  /** The same as a nested tree. A collection whose parent is hidden (trashed) is a root of its own. */
  tree(options?: { includeTrashed?: boolean; counts?: boolean }): CollectionNode[];
  rename(id: string, name: string, actor: SaveSphereActor): CollectionView;
  /** Moves under `parentId` (null for the root) as the last child. `cycle` and `depth-exceeded` are refused. */
  move(id: string, parentId: string | null, actor: SaveSphereActor): CollectionView;
  /** Orders the listed children of `parentId` first, in that order; unlisted siblings follow in their current order. */
  reorder(parentId: string | null, orderedIds: readonly string[], actor: SaveSphereActor): CollectionView[];
  /** Trashes the collection and its subtree. Already trashed is a no-op. */
  trash(id: string, actor: SaveSphereActor): CollectionView;
  /** Restores the collection and the descendants trashed with it. Not trashed is a no-op. */
  restore(id: string, actor: SaveSphereActor): CollectionView;
  /** Adds an item to a collection. Add-wins and idempotent: returns whether the membership is new. */
  addItem(collectionId: string, itemId: string, actor: SaveSphereActor): { added: boolean };
  removeItem(collectionId: string, itemId: string, actor: SaveSphereActor): { removed: boolean };
  /** The items in a collection (and, with `includeDescendants`, in its subtree), paged like `ItemsService.list`. */
  listItems(collectionId: string, query?: Omit<ListItemsQuery, 'collectionId'>): ItemPage;
}

export function createCollectionsService(ctx: SaveSphereContext): CollectionsService {
  const { db } = ctx;
  const items = createItemsService(ctx);

  const rowOf = (id: string): CollectionRow | undefined => db.prepare(`SELECT ${COLUMNS} FROM collections WHERE id = ?`).get(id) as CollectionRow | undefined;
  const requireRow = (id: string): CollectionRow => {
    const row = rowOf(id);
    if (row === undefined) throw new SaveSphereError('not-found', 'That collection does not exist.');
    return row;
  };
  const viewOf = (id: string): CollectionView => toView(requireRow(id));

  /** Ancestors of a collection, nearest first (not including it). */
  const ancestorsOf = (id: string): string[] => (db.prepare(
    `WITH RECURSIVE up(id, parent_id, depth) AS (
       SELECT id, parent_id, 0 FROM collections WHERE id = ?
       UNION ALL SELECT c.id, c.parent_id, up.depth + 1 FROM collections c JOIN up ON c.id = up.parent_id)
     SELECT id FROM up WHERE depth > 0 ORDER BY depth`,
  ).all(id) as unknown as { id: string }[]).map((row) => row.id);

  /** Levels in the subtree under (and including) a collection: 1 for a leaf. */
  const subtreeHeight = (id: string): number => (db.prepare(
    `WITH RECURSIVE sub(id, depth) AS (
       SELECT id, 1 FROM collections WHERE id = ?
       UNION ALL SELECT c.id, sub.depth + 1 FROM collections c JOIN sub ON c.parent_id = sub.id)
     SELECT MAX(depth) AS h FROM sub`,
  ).get(id) as { h: number }).h;

  const descendantsOf = (id: string): CollectionRow[] => db.prepare(
    `WITH RECURSIVE sub(id) AS (SELECT id FROM collections WHERE parent_id = ? UNION ALL SELECT c.id FROM collections c JOIN sub ON c.parent_id = sub.id)
     SELECT ${COLUMNS} FROM collections WHERE id IN (SELECT id FROM sub)`,
  ).all(id) as unknown as CollectionRow[];

  const nextSort = (parentId: string | null): number => {
    const row = db.prepare('SELECT MAX(sort) AS m FROM collections WHERE parent_id IS ?').get(parentId) as { m: number | null };
    return row.m === null ? 0 : row.m + 1;
  };

  function checkPlacement(id: string | null, parentId: string | null): void {
    if (parentId === null) return;
    const parent = rowOf(parentId);
    if (parent === undefined) throw new SaveSphereError('not-found', 'The parent collection does not exist.');
    if (parent.trashed_at !== null) throw new SaveSphereError('invalid', 'A collection cannot go under a trashed one.');
    if (id !== null && (parentId === id || ancestorsOf(parentId).includes(id))) throw new SaveSphereError('cycle', 'A collection cannot move under itself or one of its own descendants.');
    const depth = ancestorsOf(parentId).length + 2;
    const height = id === null ? 1 : subtreeHeight(id);
    if (depth + height - 1 > COLLECTION_DEPTH_MAX) throw new SaveSphereError('depth-exceeded', `Collections nest at most ${COLLECTION_DEPTH_MAX} levels deep.`);
  }

  /** One revision step with its feed row; the caller audits. */
  function touch(id: string, patch: { sql: string; params: (string | number | null)[] }, at: number, deviceId: string | null): number {
    const revision = requireRow(id).revision + 1;
    db.prepare(`UPDATE collections SET ${patch.sql}, revision = ?, updated_at = ? WHERE id = ?`).run(...patch.params, revision, iso(at), id);
    appendFeed(db, { kind: 'collection', id, op: 'upsert', revision, at, deviceId });
    return revision;
  }

  function updated(id: string, actor: SaveSphereActor, at: number, revision: number): void {
    auditEvent(ctx, { event: 'savesphere.collection-updated', actor, at, dedupeKey: `collection.updated:${id}:${revision}`, detail: { collectionId: id, revision } });
  }

  function setTrashed(id: string, trashed: boolean, actor: SaveSphereActor): CollectionView {
    return commit(ctx, () => {
      const row = requireRow(id);
      if ((row.trashed_at !== null) === trashed) return toView(row);
      const at = ctx.now();
      const deviceId = deviceIdOf(actor);
      const stamp = iso(at);
      let affected: CollectionRow[];
      if (trashed) {
        affected = [row, ...descendantsOf(id).filter((child) => child.trashed_at === null)];
        for (const target of affected) touch(target.id, { sql: 'trashed_at = ?', params: [stamp] }, at, deviceId);
      } else {
        const parentTrashed = row.parent_id !== null && requireRow(row.parent_id).trashed_at !== null;
        affected = [row, ...descendantsOf(id).filter((child) => child.trashed_at === row.trashed_at)];
        for (const target of affected) {
          if (target.id === id && parentTrashed) touch(target.id, { sql: 'trashed_at = NULL, parent_id = NULL, sort = ?', params: [nextSort(null)] }, at, deviceId);
          else touch(target.id, { sql: 'trashed_at = NULL', params: [] }, at, deviceId);
        }
      }
      const revision = requireRow(id).revision;
      auditEvent(ctx, {
        event: trashed ? 'savesphere.collection-trashed' : 'savesphere.collection-restored', actor, at, dedupeKey: `${trashed ? 'savesphere.collection-trashed' : 'savesphere.collection-restored'}:${id}:${revision}`,
        detail: { collectionId: id, revision, descendants: affected.length - 1 },
      });
      return viewOf(id);
    });
  }

  function itemCounts(): Map<string, number> {
    const rows = db.prepare(
      `WITH RECURSIVE sub(root, id) AS (SELECT id, id FROM collections UNION ALL SELECT sub.root, c.id FROM collections c JOIN sub ON c.parent_id = sub.id)
       SELECT sub.root AS root, COUNT(DISTINCT i.id) AS n FROM sub JOIN collection_members m ON m.collection_id = sub.id JOIN items i ON i.id = m.item_id
       WHERE i.trashed_at IS NULL AND i.archived = 0 GROUP BY sub.root`,
    ).all() as Array<{ root: string; n: number }>;
    return new Map(rows.map((row) => [row.root, Number(row.n)]));
  }

  function list(options: { includeTrashed?: boolean; counts?: boolean }): CollectionView[] {
    const rows = db.prepare(
      `SELECT ${COLUMNS} FROM collections ${options.includeTrashed === true ? '' : 'WHERE trashed_at IS NULL'} ORDER BY parent_id IS NOT NULL, parent_id, sort, name COLLATE NOCASE, id`,
    ).all() as unknown as CollectionRow[];
    if (options.counts !== true) return rows.map(toView);
    const counts = itemCounts();
    return rows.map((row) => ({ ...toView(row), itemCount: counts.get(row.id) ?? 0 }));
  }

  return {
    create(input, actor) {
      if (!isValidCollectionName(input.name)) throw new SaveSphereError('invalid', 'The collection name is empty or too long.');
      if (input.id !== undefined && !isCollectionId(input.id)) throw new SaveSphereError('invalid', 'The collection id must be a UUIDv7.');
      return commit(ctx, () => {
        const id = input.id ?? ctx.newId();
        if (rowOf(id) !== undefined) throw new SaveSphereError('exists', 'A collection with that id already exists.');
        const parentId = input.parentId ?? null;
        checkPlacement(null, parentId);
        const at = ctx.now();
        const stamp = iso(at);
        db.prepare('INSERT INTO collections(id, parent_id, name, sort, revision, created_at, updated_at) VALUES(?, ?, ?, ?, 1, ?, ?)')
          .run(id, parentId, input.name.trim(), nextSort(parentId), stamp, stamp);
        appendFeed(db, { kind: 'collection', id, op: 'upsert', revision: 1, at, deviceId: deviceIdOf(actor) });
        auditEvent(ctx, { event: 'savesphere.collection-created', actor, at, dedupeKey: `collection.created:${id}`, detail: { collectionId: id, root: parentId === null } });
        return viewOf(id);
      });
    },

    get: (id) => {
      const row = rowOf(id);
      return row === undefined ? undefined : toView(row);
    },

    list: (options = {}) => list(options),

    tree(options = {}) {
      const nodes = new Map<string, CollectionNode>();
      for (const view of list(options)) nodes.set(view.id, { ...view, children: [] });
      const roots: CollectionNode[] = [];
      for (const node of nodes.values()) {
        const parent = node.parentId === null ? undefined : nodes.get(node.parentId);
        if (parent === undefined) roots.push(node);
        else parent.children.push(node);
      }
      return roots;
    },

    rename(id, name, actor) {
      if (!isValidCollectionName(name)) throw new SaveSphereError('invalid', 'The collection name is empty or too long.');
      return commit(ctx, () => {
        const row = requireRow(id);
        if (row.name === name.trim()) return toView(row);
        const at = ctx.now();
        const revision = touch(id, { sql: 'name = ?', params: [name.trim()] }, at, deviceIdOf(actor));
        updated(id, actor, at, revision);
        return viewOf(id);
      });
    },

    move(id, parentId, actor) {
      return commit(ctx, () => {
        const row = requireRow(id);
        if (row.parent_id === parentId) return toView(row);
        checkPlacement(id, parentId);
        const at = ctx.now();
        const revision = touch(id, { sql: 'parent_id = ?, sort = ?', params: [parentId, nextSort(parentId)] }, at, deviceIdOf(actor));
        updated(id, actor, at, revision);
        return viewOf(id);
      });
    },

    reorder(parentId, orderedIds, actor) {
      return commit(ctx, () => {
        const siblings = db.prepare('SELECT id, sort FROM collections WHERE parent_id IS ? ORDER BY sort, name COLLATE NOCASE, id').all(parentId) as unknown as { id: string; sort: number }[];
        const known = new Set(siblings.map((sibling) => sibling.id));
        if (new Set(orderedIds).size !== orderedIds.length || orderedIds.some((id) => !known.has(id))) throw new SaveSphereError('invalid', 'The order names a collection that is not a child of that parent, or names one twice.');
        const order = [...orderedIds, ...siblings.map((sibling) => sibling.id).filter((id) => !orderedIds.includes(id))];
        const at = ctx.now();
        order.forEach((id, index) => {
          if (siblings.find((sibling) => sibling.id === id)!.sort === index) return;
          const revision = touch(id, { sql: 'sort = ?', params: [index] }, at, deviceIdOf(actor));
          updated(id, actor, at, revision);
        });
        return order.map(viewOf);
      });
    },

    trash: (id, actor) => setTrashed(id, true, actor),
    restore: (id, actor) => setTrashed(id, false, actor),

    addItem(collectionId, itemId, actor) {
      if (!isItemId(itemId)) throw new SaveSphereError('invalid', 'The item id is not valid.');
      return commit(ctx, () => {
        const collection = requireRow(collectionId);
        if (collection.trashed_at !== null) throw new SaveSphereError('invalid', 'A trashed collection takes no new items.');
        if (items.get(itemId) === undefined) throw new SaveSphereError('not-found', 'That item does not exist.');
        const current = loadCollectionIds(ctx, itemId);
        if (current.includes(collectionId)) return { added: false };
        const diff = memberDiff(ctx, itemId, [...current, collectionId]);
        const at = ctx.now();
        changeItemSets(ctx, itemId, at, deviceIdOf(actor), (revision) => writeMemberChanges(ctx, itemId, { add: diff.add, remove: [] }, revision, at, deviceIdOf(actor)), { leavesInbox: actor.kind !== 'guest' });
        noteManualChange(ctx, itemId, actor, ['destination'], at);
        return { added: true };
      });
    },

    removeItem(collectionId, itemId, actor) {
      return commit(ctx, () => {
        if (!loadCollectionIds(ctx, itemId).includes(collectionId)) return { removed: false };
        const at = ctx.now();
        changeItemSets(ctx, itemId, at, deviceIdOf(actor), (revision) => writeMemberChanges(ctx, itemId, { add: [], remove: [collectionId] }, revision, at, deviceIdOf(actor)));
        noteManualChange(ctx, itemId, actor, ['destination'], at);
        return { removed: true };
      });
    },

    listItems: (collectionId, query = {}) => {
      requireRow(collectionId);
      return items.list({ ...query, collectionId });
    },
  };
}
