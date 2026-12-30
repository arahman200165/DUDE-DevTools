import { SAVESPHERE_SMART_COLLECTION_MEMBERS_MAX } from '@dude-devtools/contracts/hub';
import { isShareableItemType, queryInputFromStored, validateQuery } from '@dude-devtools/savesphere';
import type { QueryPropertyDef, ShareTargetKind, ViewQuery, ViewSource } from '@dude-devtools/savesphere';
import type { Db } from '@dude-devtools/sqlite-store';
import { InvalidQueryError } from '../context.js';
import type { StructureServices } from '../structure/index.js';
import { pruneStaleReferences } from '../structure/views-service.js';

/**
 * What a share target reaches (32-SS6, Milestones 1056 and 1057, PD-271): shared by the grant resolver (live shares) and the share dialog's "one step away" list (a proposed target), so both mean the same.
 *
 * An item target reaches that item. A notebook target reaches the items filed in it or in a notebook nested in it. A SMART COLLECTION nested in a shared notebook is NOT part of it, nor is anything under it:
 * PD-271 makes a notebook share "with nested notebooks" and a smart collection a query target of its own, and a query reaches items filed anywhere, so sharing a notebook must never share a query's results.
 * The owner shares it through its saved search.
 *
 * QUERY TARGETS (a saved search, so a smart collection; a view; a task list over a view) are evaluated with the owner's own query engine, live, at most `SHARE_QUERY_MEMBERS_MAX` items in the query's order.
 * The definition itself is never told to a guest: only the name of the shared thing. They FAIL CLOSED (the share reaches nothing, included items too) when the query cannot be run exactly as written: the
 * owner's own evaluation quietly drops a condition on a deleted property or select option, which WIDENS the result, and for a guest that is refused instead. The same holds for a damaged stored query, a
 * missing or trashed source notebook, a missing source search, and a saved search whose smart collection is in the trash. (A query that passes these checks and is still refused when run, because its source search adds too many filter groups, matches nothing; included items stay.)
 *
 * Trash and the never-shareable types are NOT applied here: every reader of a reach applies them (`SHAREABLE_TYPES_JSON`, `trashed_at IS NULL`). The one exception is an item target in the trash, reached only when
 * the caller asks for it (Milestone 1069: to restore it).
 */
export const SHARE_QUERY_MEMBERS_MAX = SAVESPHERE_SMART_COLLECTION_MEMBERS_MAX;

/** A notebook a guest may be told about. `parentId` never points above the shared root. */
export interface GuestNotebook {
  readonly id: string;
  readonly name: string;
  readonly parentId: string | null;
}

export type Reach =
  | { readonly kind: 'item'; readonly itemId: string }
  | { readonly kind: 'notebook'; readonly tree: ReadonlyMap<string, GuestNotebook>; readonly rootId: string; readonly tasksOnly: boolean }
  /** `members` runs the query on first use and keeps the answer: a reach lives for one request. */
  | { readonly kind: 'query'; readonly tasksOnly: boolean; members(): ReadonlySet<string> };

export interface ReachedTarget {
  readonly reach: Reach;
  /** The name of the shared thing. */
  readonly title: string;
  /** The notebooks whose names the target discloses, parents before children. */
  readonly notebooks: GuestNotebook[];
}

export interface TargetColumns {
  readonly target_kind: ShareTargetKind;
  readonly item_id: string | null;
  readonly collection_id: string | null;
  readonly saved_search_id: string | null;
  readonly view_id: string | null;
}

/** The part of the structure services a query target needs. Absent, every query target reaches nothing. */
export type ReachEngine = Pick<StructureServices, 'queries' | 'computed'>;

const STORED_QUERY_KEYS = new Set(['text', 'filters', 'sorts', 'groupBy']);
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const parseJson = (text: string): unknown => { try { return JSON.parse(text) as unknown; } catch { return null; } };

/** The SQL predicate, over `items i`, of what a reach names. */
export function reachPredicate(reach: Reach): { sql: string; params: string[] } {
  if (reach.kind === 'item') return { sql: 'i.id = ?', params: [reach.itemId] };
  const [set, value] = reach.kind === 'notebook'
    ? ['i.id IN (SELECT item_id FROM collection_members WHERE collection_id IN (SELECT value FROM json_each(?)))', [...reach.tree.keys()]]
    : ['i.id IN (SELECT value FROM json_each(?))', [...reach.members()]];
  return { sql: reach.tasksOnly ? `(i.type = 'task' AND ${set})` : set, params: [JSON.stringify(value)] };
}

export function createTargetReach(options: { db: Db; engine?: () => ReachEngine | undefined }): (target: TargetColumns, includeTrashedItem?: boolean) => ReachedTarget | null {
  const { db } = options;

  /** The live, non-smart notebooks at and under `rootId`, parents first. A trashed or smart notebook cuts its whole subtree. */
  const notebookTree = (rootId: string): Map<string, GuestNotebook> => {
    const rows = db.prepare(
      `WITH RECURSIVE smart(id) AS (SELECT smart_collection_of FROM saved_searches WHERE smart_collection_of IS NOT NULL AND deleted_at IS NULL AND conflict_of IS NULL),
       tree(id, parent_id, name, sort, depth) AS (
         SELECT id, NULL, name, sort, 0 FROM collections WHERE id = ? AND trashed_at IS NULL AND id NOT IN smart
         UNION ALL SELECT c.id, c.parent_id, c.name, c.sort, tree.depth + 1 FROM collections c JOIN tree ON c.parent_id = tree.id WHERE c.trashed_at IS NULL AND c.id NOT IN smart AND tree.depth < 32)
       SELECT id, parent_id, name FROM tree ORDER BY depth, sort, name COLLATE NOCASE, id`,
    ).all(rootId) as unknown as Array<{ id: string; parent_id: string | null; name: string }>;
    return new Map(rows.map((r) => [r.id, { id: r.id, name: r.name, parentId: r.parent_id }]));
  };

  const liveNotebook = (id: string): { name: string } | undefined => db.prepare('SELECT name FROM collections WHERE id = ? AND trashed_at IS NULL').get(id) as { name: string } | undefined;
  const liveSearch = (id: string): { name: string; query: string; smart_collection_of: string | null } | undefined =>
    db.prepare('SELECT name, query, smart_collection_of FROM saved_searches WHERE id = ? AND deleted_at IS NULL AND conflict_of IS NULL').get(id) as
      { name: string; query: string; smart_collection_of: string | null } | undefined;

  /** A stored query as evaluation input, or null when it cannot be run exactly as written. */
  function inputOf(engine: ReachEngine, source: ViewSource, stored: string): Record<string, unknown> | null {
    const query = parseJson(stored);
    if (!isRecord(query) || Object.keys(query).some((key) => !STORED_QUERY_KEYS.has(key))) return null;
    const defs: readonly QueryPropertyDef[] = engine.computed.schemaState().queryDefs;
    const live = new Map(defs.filter((d) => (d.deletedAt ?? null) === null && (d.conflictOf ?? null) === null).map((d) => [d.id, d]));
    const known = new Set((db.prepare('SELECT id FROM property_defs').all() as unknown as Array<{ id: string }>).map((r) => r.id));
    const input = queryInputFromStored({ source, query: query as ViewQuery });
    const pruned = pruneStaleReferences(input, live, known, true);
    // A dropped condition or operand widens what the query matches.
    if (JSON.stringify(pruned.filters) !== JSON.stringify(input.filters)) return null;
    return validateQuery(pruned, defs).ok ? pruned : null;
  }

  function queryReach(engine: ReachEngine, input: Record<string, unknown>, tasksOnly: boolean): Reach {
    let members: ReadonlySet<string> | undefined;
    return {
      kind: 'query', tasksOnly,
      members() {
        if (members === undefined) {
          try {
            members = new Set(engine.queries.evaluateMembers(input, SHARE_QUERY_MEMBERS_MAX).ids);
          } catch (error) {
            if (!(error instanceof InvalidQueryError)) throw error;
            members = new Set();
          }
        }
        return members;
      },
    };
  }

  function searchTarget(engine: ReachEngine, id: string): ReachedTarget | null {
    const search = liveSearch(id);
    if (search === undefined) return null;
    const collection = search.smart_collection_of === null ? undefined : liveNotebook(search.smart_collection_of);
    if (search.smart_collection_of !== null && collection === undefined) return null;
    const input = inputOf(engine, { kind: 'all' }, search.query);
    return input === null ? null : { reach: queryReach(engine, input, false), title: collection?.name ?? search.name, notebooks: [] };
  }

  function viewTarget(engine: ReachEngine, id: string, tasksOnly: boolean): ReachedTarget | null {
    const view = db.prepare('SELECT name, source, query FROM views WHERE id = ? AND deleted_at IS NULL AND conflict_of IS NULL').get(id) as { name: string; source: string; query: string } | undefined;
    if (view === undefined) return null;
    const source = parseJson(view.source);
    if (!isRecord(source)) return null;
    if ((source.kind === 'notebook' || source.kind === 'collection') && (typeof source.id !== 'string' || liveNotebook(source.id) === undefined)) return null;
    if (source.kind === 'saved-search') {
      const search = typeof source.id === 'string' ? liveSearch(source.id) : undefined;
      if (search === undefined || inputOf(engine, { kind: 'all' }, search.query) === null) return null;
    }
    const input = inputOf(engine, source as unknown as ViewSource, view.query);
    return input === null ? null : { reach: queryReach(engine, input, tasksOnly), title: view.name, notebooks: [] };
  }

  return (target, includeTrashedItem = false) => {
    switch (target.target_kind) {
      case 'item': {
        const item = db.prepare('SELECT type, title, trashed_at FROM items WHERE id = ?').get(target.item_id!) as { type: string; title: string; trashed_at: string | null } | undefined;
        if (item === undefined || (item.trashed_at !== null && !includeTrashedItem) || !isShareableItemType(item.type)) return null;
        return { reach: { kind: 'item', itemId: target.item_id! }, title: item.title, notebooks: [] };
      }
      case 'notebook':
      case 'task-list': {
        if (target.collection_id === null) {
          const engine = options.engine?.();
          return engine === undefined || target.view_id === null ? null : viewTarget(engine, target.view_id, true);
        }
        const tree = notebookTree(target.collection_id);
        const root = tree.get(target.collection_id);
        if (root === undefined) return null;
        const tasksOnly = target.target_kind === 'task-list';
        return { reach: { kind: 'notebook', tree, rootId: root.id, tasksOnly }, title: root.name, notebooks: tasksOnly ? [root] : [...tree.values()] };
      }
      case 'saved-search': {
        const engine = options.engine?.();
        return engine === undefined ? null : searchTarget(engine, target.saved_search_id!);
      }
      case 'view': {
        const engine = options.engine?.();
        return engine === undefined ? null : viewTarget(engine, target.view_id!, false);
      }
      default:
        return null;
    }
  };
}
