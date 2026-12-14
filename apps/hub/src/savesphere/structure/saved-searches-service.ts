import { SAVED_SEARCHES_MAX, groupToKey, isItemId, isValidSavedSearchName, planReorder, queryInputFromStored, validateQuery } from '@dude-devtools/savesphere';
import type { QueryPropertyDef, SavedSearchRecord, SavesphereQuery, ViewQuery } from '@dude-devtools/savesphere';
import { SAVESPHERE_SAVED_SEARCHES_REORDER_MAX } from '@dude-devtools/contracts/hub';
import { appendFeed } from '../change-feed.js';
import { InvalidQueryError, SaveSphereError, auditEvent, commit, deviceIdOf, iso } from '../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../context.js';
import { structureError } from './issues.js';
import type { ComputedColumnsService } from './computed-columns.js';
import { sanitizeStoredQuery } from './stored-shape.js';
import { pruneStaleReferences } from './views-service.js';

/**
 * Saved searches (32-SS5, Milestone 1013, PD-246): a name plus a query (text, filters, sorts, group), re-run on open. At most 100 live ones (`SAVED_SEARCHES_MAX`); a name is 1 to 120 characters, trimmed, and NOT
 * unique. A saved search carries NO source: it always searches everything (its stored query is evaluated with the source `all`), so a view or query whose source is a saved search expands exactly one level
 * (`expandSavedSearch`) and a source chain, hence a cycle or an unbounded depth, cannot exist. Every change is one transaction that writes the row at its next revision, its `saved-search` feed row (a soft delete
 * is an upsert whose row carries `deletedAt`, like a view) and its audit row (`savesphere.saved-search-*`: the id and counts only; never a name, a filter value or a text query).
 *
 * The query is validated on every write against the live definitions with the portable `validateQuery` and stored in its canonical form (`groupBy` as `<propertyId>[_<bucket>]`). References to a DELETED property
 * definition and to a select option the definition no longer has are pruned before validation (the same rule as a view: a stale search is repaired by saving it); a property that never existed is
 * `unknown-property`. Reading a stored search for evaluation prunes the same way in memory.
 *
 * `smartCollectionOf` is the link to a smart collection (PD-246): it is set and cleared only by the smart-collection service (`link`, `unlink`), never by a client's patch, and a search that is linked cannot be
 * deleted (`saved-search-in-use`: the collection's membership would vanish). Saving or linking one reconciles the materialized computed columns (a computed property a smart collection's search filters or sorts on
 * gets a column, `computed-columns.ts`).
 */
export interface CreateSavedSearchInput { id?: string; name: string; query?: ViewQuery }
export interface UpdateSavedSearchInput { name?: string; query?: ViewQuery; basedOnRevision?: number }

export interface SavedSearchesService {
  list(options?: { includeDeleted?: boolean }): SavedSearchRecord[];
  get(id: string): SavedSearchRecord | undefined;
  /** The live search that is the membership of a smart collection, or undefined (a plain or unknown collection). */
  ofCollection(collectionId: string): SavedSearchRecord | undefined;
  create(input: CreateSavedSearchInput, actor: SaveSphereActor): SavedSearchRecord;
  update(id: string, input: UpdateSavedSearchInput, actor: SaveSphereActor): SavedSearchRecord;
  /** Soft delete; already deleted: returned as it is. A search that backs a smart collection is refused (`saved-search-in-use`). */
  delete(id: string, actor: SaveSphereActor): SavedSearchRecord;
  reorder(orderedIds: readonly string[], actor: SaveSphereActor): SavedSearchRecord[];
  /** The raw query a stored search stands for (source `all`), its stale references pruned in memory: what evaluation validates. */
  storedQueryInput(search: SavedSearchRecord, request?: { pageSize?: number; cursor?: string | null; visibleProperties?: readonly string[] }): Record<string, unknown>;
  /** Makes the search the membership of a smart collection (inside the caller's transaction). `saved-search-in-use` when it already is one. */
  link(id: string, collectionId: string, actor: SaveSphereActor): SavedSearchRecord;
  /** Soft-deletes the search a freeze consumed (inside the caller's transaction); the row keeps `smartCollectionOf` so the undo can restore it. */
  retire(id: string, actor: SaveSphereActor): SavedSearchRecord;
  /** Undoes `retire` (inside the caller's transaction). */
  restoreRetired(id: string, actor: SaveSphereActor): SavedSearchRecord;
}

export const SAVED_SEARCHES_PER_OWNER_MAX = SAVED_SEARCHES_MAX;

interface SearchRow {
  id: string; name: string; query: string; smart_collection_of: string | null; position: number;
  revision: number; created_at: string; updated_at: string; deleted_at: string | null; needs_review: number; conflict_of: string | null;
}
const COLUMNS = 'id, name, query, smart_collection_of, position, revision, created_at, updated_at, deleted_at, needs_review, conflict_of';

const json = <T>(text: string, fallback: T): T => { try { return JSON.parse(text) as T; } catch { return fallback; } };

export const toSavedSearchRecord = (row: SearchRow): SavedSearchRecord => ({
  id: row.id, name: row.name, query: sanitizeStoredQuery(json<unknown>(row.query, null)), smartCollectionOf: row.smart_collection_of, position: row.position,
  revision: row.revision, createdAt: row.created_at, updatedAt: row.updated_at, deletedAt: row.deleted_at, needsReview: row.needs_review === 1, conflictOf: row.conflict_of,
});

export function createSavedSearchesService(ctx: SaveSphereContext, hooks: { computed: ComputedColumnsService }): SavedSearchesService {
  const { db } = ctx;

  const rows = (includeDeleted: boolean): SavedSearchRecord[] =>
    (db.prepare(`SELECT ${COLUMNS} FROM saved_searches WHERE conflict_of IS NULL${includeDeleted ? '' : ' AND deleted_at IS NULL'} ORDER BY position, id`).all() as unknown as SearchRow[]).map(toSavedSearchRecord);
  const load = (id: string): SavedSearchRecord | undefined => {
    const row = db.prepare(`SELECT ${COLUMNS} FROM saved_searches WHERE id = ?`).get(id) as SearchRow | undefined;
    return row === undefined ? undefined : toSavedSearchRecord(row);
  };
  const requireLive = (id: string): SavedSearchRecord => {
    const search = load(id);
    if (search === undefined || search.deletedAt !== null) throw new SaveSphereError('not-found', 'That saved search does not exist.');
    return search;
  };
  const allDefIds = (): Set<string> => new Set((db.prepare('SELECT id FROM property_defs').all() as unknown as Array<{ id: string }>).map((row) => row.id));
  const liveDefs = (): QueryPropertyDef[] => hooks.computed.schemaState().queryDefs;
  const liveMap = (defs: readonly QueryPropertyDef[]): Map<string, QueryPropertyDef> => new Map(defs.filter((d) => (d.deletedAt ?? null) === null && (d.conflictOf ?? null) === null).map((d) => [d.id, d]));

  /** Validates a stored query (source `all`) after pruning stale references; returns the canonical query. */
  function validated(query: ViewQuery): SavesphereQuery {
    const defs = liveDefs();
    const raw = pruneStaleReferences(queryInputFromStored({ source: { kind: 'all' }, query }), liveMap(defs), allDefIds(), false);
    const result = validateQuery(raw, defs);
    if (!result.ok) throw new InvalidQueryError(result.issues);
    return result.query;
  }

  const canonical = (query: SavesphereQuery): ViewQuery => ({
    text: query.text, filters: query.filters as unknown as Array<Record<string, unknown>>, sorts: query.sorts as unknown as Array<Record<string, unknown>>, groupBy: groupToKey(query.group),
  });

  function checkName(name: unknown): string {
    if (typeof name !== 'string' || !isValidSavedSearchName(name)) throw new SaveSphereError('invalid', 'A saved search name is 1 to 120 characters.');
    return name.trim();
  }

  function reconcileAfter(): void { try { hooks.computed.reconcile(); } catch { /* the saved search stands; the next reconcile (start, next save) retries */ } }

  /** One revision step of a row with its feed row; the caller audits. */
  function touch(search: SavedSearchRecord, sets: string, params: Array<string | number | null>, at: number, actor: SaveSphereActor): number {
    const revision = search.revision + 1;
    db.prepare(`UPDATE saved_searches SET ${sets}, revision = ?, updated_at = ? WHERE id = ?`).run(...params, revision, iso(at), search.id);
    appendFeed(db, { kind: 'saved-search', id: search.id, op: 'upsert', revision, at, deviceId: deviceIdOf(actor) });
    return revision;
  }

  return {
    list: (options = {}) => rows(options.includeDeleted === true),
    get: load,
    ofCollection(collectionId) {
      const row = db.prepare(`SELECT ${COLUMNS} FROM saved_searches WHERE smart_collection_of = ? AND deleted_at IS NULL AND conflict_of IS NULL`).get(collectionId) as SearchRow | undefined;
      return row === undefined ? undefined : toSavedSearchRecord(row);
    },

    create(input, actor) {
      if (input.id !== undefined && !isItemId(input.id)) throw new SaveSphereError('invalid', 'The saved search id must be a UUIDv7.');
      const created = commit(ctx, () => {
        if (input.id !== undefined) {
          const same = load(input.id);
          if (same !== undefined) {
            if (same.name === input.name.trim()) return same;
            throw new SaveSphereError('exists', 'A saved search with this id already exists with other content.');
          }
        }
        const name = checkName(input.name);
        const live = rows(false);
        if (live.length >= SAVED_SEARCHES_PER_OWNER_MAX) throw new SaveSphereError('limit-exceeded', `At most ${SAVED_SEARCHES_PER_OWNER_MAX} saved searches.`);
        const stored = canonical(validated(input.query ?? {}));
        const at = ctx.now();
        const stamp = iso(at);
        const id = input.id ?? ctx.newId();
        const position = live.reduce((max, search) => Math.max(max, search.position), -1) + 1;
        db.prepare('INSERT INTO saved_searches(id, name, query, position, revision, created_at, updated_at) VALUES(?, ?, ?, ?, 1, ?, ?)').run(id, name, JSON.stringify(stored), position, stamp, stamp);
        appendFeed(db, { kind: 'saved-search', id, op: 'upsert', revision: 1, at, deviceId: deviceIdOf(actor) });
        auditEvent(ctx, { event: 'savesphere.saved-search-created', actor, at, dedupeKey: `saved-search.created:${id}`, detail: { savedSearchId: id, filterGroups: stored.filters?.length ?? 0, sorts: stored.sorts?.length ?? 0 } });
        return load(id) as SavedSearchRecord;
      });
      reconcileAfter();
      return created;
    },

    update(id, input, actor) {
      const updated = commit(ctx, () => {
        const search = requireLive(id);
        if (input.basedOnRevision !== undefined && input.basedOnRevision > search.revision) throw new SaveSphereError('invalid', 'basedOnRevision is newer than the saved search.');
        if (input.name === undefined && input.query === undefined) throw new SaveSphereError('invalid', 'Nothing to change.');
        // Field by field (PD-243, PD-246): a stale edit applies the fields it names and leaves every other field as it is now.
        const name = input.name === undefined ? search.name : checkName(input.name);
        const stored = canonical(validated(input.query ?? search.query));
        const sets: string[] = [];
        const params: Array<string | number> = [];
        if (name !== search.name) { sets.push('name = ?'); params.push(name); }
        if (JSON.stringify(stored) !== JSON.stringify(search.query)) { sets.push('query = ?'); params.push(JSON.stringify(stored)); }
        if (sets.length === 0) return search;
        const at = ctx.now();
        const revision = touch(search, sets.join(', '), params, at, actor);
        auditEvent(ctx, { event: 'savesphere.saved-search-updated', actor, at, dedupeKey: `saved-search.updated:${id}:${revision}`, detail: { savedSearchId: id, revision, changed: sets.length } });
        return load(id) as SavedSearchRecord;
      });
      reconcileAfter();
      return updated;
    },

    delete(id, actor) {
      const deleted = commit(ctx, () => {
        const search = load(id);
        if (search === undefined) throw new SaveSphereError('not-found', 'That saved search does not exist.');
        if (search.deletedAt !== null) return search;
        if (search.smartCollectionOf !== null) throw new SaveSphereError('saved-search-in-use', 'This saved search is the membership of a smart collection. Freeze the collection first.');
        const at = ctx.now();
        const revision = touch(search, 'deleted_at = ?', [iso(at)], at, actor);
        auditEvent(ctx, { event: 'savesphere.saved-search-deleted', actor, at, dedupeKey: `saved-search.deleted:${id}:${revision}`, detail: { savedSearchId: id, revision } });
        return load(id) as SavedSearchRecord;
      });
      reconcileAfter();
      return deleted;
    },

    reorder(orderedIds, actor) {
      if (orderedIds.length > SAVESPHERE_SAVED_SEARCHES_REORDER_MAX) throw new SaveSphereError('invalid', 'The order names too many saved searches.');
      return commit(ctx, () => {
        const live = rows(false);
        const planned = planReorder(live.map((search) => search.id), orderedIds);
        if (!planned.ok) throw structureError(planned.issues);
        const at = ctx.now();
        let changed = 0;
        planned.value.forEach((searchId, index) => {
          const search = live.find((candidate) => candidate.id === searchId) as SavedSearchRecord;
          if (search.position === index) return;
          touch(search, 'position = ?', [index], at, actor);
          changed += 1;
        });
        if (changed > 0) auditEvent(ctx, { event: 'savesphere.saved-search-updated', actor, at, dedupeKey: `saved-search.reordered:${ctx.newId()}`, detail: { changed } });
        return rows(false);
      });
    },

    storedQueryInput(search, request = {}) {
      const defs = liveDefs();
      const parts = { source: { kind: 'all' as const }, query: search.query, ...(request.visibleProperties === undefined ? {} : { visibleProperties: request.visibleProperties }) };
      const asked: { pageSize?: number; cursor?: string | null } = {};
      if (request.pageSize !== undefined) asked.pageSize = request.pageSize;
      if (request.cursor !== undefined) asked.cursor = request.cursor;
      return pruneStaleReferences(queryInputFromStored(parts, asked), liveMap(defs), allDefIds(), true);
    },

    link(id, collectionId, actor) {
      const search = requireLive(id);
      if (search.smartCollectionOf !== null) throw new SaveSphereError('saved-search-in-use', 'This saved search is already the membership of a smart collection.');
      const at = ctx.now();
      const revision = touch(search, 'smart_collection_of = ?', [collectionId], at, actor);
      auditEvent(ctx, { event: 'savesphere.saved-search-updated', actor, at, dedupeKey: `saved-search.linked:${id}:${revision}`, detail: { savedSearchId: id, revision, smartCollectionId: collectionId } });
      return load(id) as SavedSearchRecord;
    },

    retire(id, actor) {
      const search = requireLive(id);
      const at = ctx.now();
      touch(search, 'deleted_at = ?', [iso(at)], at, actor);
      return load(id) as SavedSearchRecord;
    },

    restoreRetired(id, actor) {
      const search = load(id);
      if (search === undefined) throw new SaveSphereError('not-found', 'That saved search does not exist.');
      const at = ctx.now();
      touch(search, 'deleted_at = NULL', [], at, actor);
      return load(id) as SavedSearchRecord;
    },
  };
}
