import { VIEW_PAGE_SIZE_DEFAULT, VIEW_PAGE_SIZE_MAX, groupToKey, isItemId, isValidViewName, isViewKind, isViewPageSize, planReorder, queryInputFromStored, validateQuery } from '@dude-devtools/savesphere';
import type { QueryIssue, QueryPropertyDef, SavesphereQuery, ViewKind, ViewQuery, ViewRecord, ViewSource } from '@dude-devtools/savesphere';
import { SAVESPHERE_VIEWS_REORDER_MAX } from '@dude-devtools/contracts/hub';
import { appendFeed } from '../change-feed.js';
import { InvalidQueryError, SaveSphereError, auditEvent, commit, deviceIdOf, iso } from '../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../context.js';
import { structureError } from './issues.js';
import type { ComputedColumnsService } from './computed-columns.js';
import { sanitizeStoredQuery, sanitizeStoredSource, sanitizeStoredVisible } from './stored-shape.js';

/**
 * Saved views (32-SS5, Milestone 1011, PD-246): a view is a stored query (source, filters, sorts, group, visible properties, page size) plus a kind (list, table, board, calendar, gallery). At most 200 live views;
 * a name is 1 to 120 characters, trimmed, and NOT unique (two views may share a name, as the `views` table has no name index). Every change is one transaction that writes the row at its next revision, its `view`
 * feed row (a soft delete is an upsert whose row carries `deletedAt`, like a type) and its audit row (`savesphere.view-*`: the view id and counts only; never a name, a filter value or a text query).
 *
 * The query is validated on every write against the live definitions with the portable `validateQuery`, and stored in its canonical form (defaults filled, `groupBy` as `<propertyId>[_<bucket>]`). References to a
 * DELETED property definition and to a select option the definition no longer has are pruned before validation (a stale view is repaired by saving it, never refused for what the owner already deleted); a property
 * that never existed is `unknown-property`. Reading a stored view for evaluation prunes the same way in memory, so a view keeps working after a property is deleted.
 *
 * Saving or deleting a view reconciles the materialized computed columns (`computed-columns.ts`): a computed property a view now filters or sorts on gets a column, one no view uses any more loses it.
 */
export interface CreateViewInput { id?: string; name: string; kind: string; source?: ViewSource; query?: ViewQuery; visibleProperties?: readonly string[]; pageSize?: number }
export interface UpdateViewInput { name?: string; kind?: string; source?: ViewSource; query?: ViewQuery; visibleProperties?: readonly string[]; pageSize?: number; basedOnRevision?: number }

export interface ViewsService {
  list(options?: { includeDeleted?: boolean }): ViewRecord[];
  get(id: string): ViewRecord | undefined;
  create(input: CreateViewInput, actor: SaveSphereActor): ViewRecord;
  update(id: string, input: UpdateViewInput, actor: SaveSphereActor): ViewRecord;
  /** Soft delete; already deleted: returned as it is. */
  delete(id: string, actor: SaveSphereActor): ViewRecord;
  reorder(orderedIds: readonly string[], actor: SaveSphereActor): ViewRecord[];
  /** The raw query a stored view stands for with its stale references pruned (what evaluation validates). */
  storedQueryInput(view: ViewRecord, request?: { pageSize?: number; cursor?: string | null }): Record<string, unknown>;
}

export const VIEWS_PER_OWNER_MAX = 200;

interface ViewRow {
  id: string; name: string; kind: string; source: string; query: string; visible_properties: string; page_size: number; position: number;
  revision: number; created_at: string; updated_at: string; deleted_at: string | null; needs_review: number; conflict_of: string | null;
}
const VIEW_COLUMNS = 'id, name, kind, source, query, visible_properties, page_size, position, revision, created_at, updated_at, deleted_at, needs_review, conflict_of';

const json = <T>(text: string, fallback: T): T => { try { return JSON.parse(text) as T; } catch { return fallback; } };
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export const toViewRecord = (row: ViewRow): ViewRecord => ({
  id: row.id, name: row.name, kind: row.kind as ViewKind, source: sanitizeStoredSource(json<unknown>(row.source, null)), query: sanitizeStoredQuery(json<unknown>(row.query, null)), visibleProperties: sanitizeStoredVisible(json<unknown>(row.visible_properties, null)),
  pageSize: row.page_size, position: row.position, revision: row.revision, createdAt: row.created_at, updatedAt: row.updated_at, deletedAt: row.deleted_at, needsReview: row.needs_review === 1, conflictOf: row.conflict_of,
});

/**
 * Removes from a raw stored query what no longer exists. `live` are the live definitions; `known` every definition id ever stored (a deleted one included): with `dropUnknown` a reference the definition set does not
 * hold at all is pruned too (evaluation), otherwise only references to deleted definitions are (a save: a typo is still refused as `unknown-property`). Select options the definition dropped are removed from
 * `is`, `is-not`, `any-of`, `has`, `has-any` and `has-all` operands; a condition left with no operand goes.
 */
export function pruneStaleReferences(raw: Record<string, unknown>, live: ReadonlyMap<string, QueryPropertyDef>, known: ReadonlySet<string>, dropUnknown: boolean): Record<string, unknown> {
  const gone = (id: unknown): boolean => typeof id === 'string' && !live.has(id) && (dropUnknown || known.has(id));
  const optionIds = (id: string): Set<string> | null => {
    const def = live.get(id);
    if (def === undefined || (def.kind !== 'select' && def.kind !== 'multi-select')) return null;
    return new Set(((def.config as { options?: Array<{ id: string }> }).options ?? []).map((option) => option.id));
  };
  const out: Record<string, unknown> = { ...raw };
  const prunedFilters = (Array.isArray(raw.filters) ? raw.filters : []).map((group) => {
    if (!isRecord(group) || !Array.isArray(group.conditions)) return group;
    const conditions = group.conditions.flatMap((condition: unknown) => {
      if (!isRecord(condition) || condition.field !== 'property') return [condition];
      if (gone(condition.propertyId)) return [];
      const options = typeof condition.propertyId === 'string' ? optionIds(condition.propertyId) : null;
      if (options === null) return [condition];
      const next: Record<string, unknown> = { ...condition };
      if (typeof next.value === 'string' && (next.op === 'is' || next.op === 'is-not' || next.op === 'has') && !options.has(next.value)) return [];
      if (Array.isArray(next.values)) {
        const kept = next.values.filter((v) => typeof v === 'string' && options.has(v));
        if (kept.length === 0) return [];
        next.values = kept;
      }
      return [next];
    });
    return { ...group, conditions };
  });
  if (raw.filters !== undefined) out.filters = prunedFilters;
  if (Array.isArray(raw.sorts)) out.sorts = raw.sorts.filter((sort) => !(isRecord(sort) && sort.by === 'property' && gone(sort.propertyId)));
  if (isRecord(raw.group) && gone(raw.group.propertyId)) delete out.group;
  if (Array.isArray(raw.visibleProperties)) out.visibleProperties = raw.visibleProperties.filter((id) => !gone(id));
  return out;
}

export function createViewsService(ctx: SaveSphereContext, hooks: { computed: ComputedColumnsService }): ViewsService {
  const { db } = ctx;

  const rows = (includeDeleted: boolean): ViewRecord[] =>
    (db.prepare(`SELECT ${VIEW_COLUMNS} FROM views WHERE conflict_of IS NULL${includeDeleted ? '' : ' AND deleted_at IS NULL'} ORDER BY position, id`).all() as unknown as ViewRow[]).map(toViewRecord);
  const load = (id: string): ViewRecord | undefined => {
    const row = db.prepare(`SELECT ${VIEW_COLUMNS} FROM views WHERE id = ?`).get(id) as ViewRow | undefined;
    return row === undefined ? undefined : toViewRecord(row);
  };
  const requireLive = (id: string): ViewRecord => {
    const view = load(id);
    if (view === undefined || view.deletedAt !== null) throw new SaveSphereError('not-found', 'That view does not exist.');
    return view;
  };
  const allDefIds = (): Set<string> => new Set((db.prepare('SELECT id FROM property_defs').all() as unknown as Array<{ id: string }>).map((row) => row.id));
  const liveDefs = (): QueryPropertyDef[] => hooks.computed.schemaState().queryDefs;

  const storedParts = (view: Pick<ViewRecord, 'source' | 'query' | 'visibleProperties' | 'pageSize'>) => ({ source: view.source, query: view.query, visibleProperties: view.visibleProperties, pageSize: view.pageSize });

  /** Validates the stored parts of a view after pruning stale references; returns the canonical query. */
  function validated(parts: { source: ViewSource; query: ViewQuery; visibleProperties: readonly string[]; pageSize: number }): SavesphereQuery {
    const defs = liveDefs();
    const live = new Map(defs.filter((d) => (d.deletedAt ?? null) === null && (d.conflictOf ?? null) === null).map((d) => [d.id, d]));
    const raw = pruneStaleReferences(queryInputFromStored(parts), live, allDefIds(), false);
    const result = validateQuery(raw, defs);
    if (!result.ok) throw new InvalidQueryError(result.issues);
    if (result.query.source.kind === 'saved-search') {
      const found = db.prepare('SELECT 1 AS x FROM saved_searches WHERE id = ? AND deleted_at IS NULL AND conflict_of IS NULL').get(result.query.source.id as string);
      if (found === undefined) { const issue: QueryIssue = { code: 'invalid-source', path: 'source.id', message: 'That saved search does not exist.' }; throw new InvalidQueryError([issue]); }
    }
    return result.query;
  }

  const canonical = (query: SavesphereQuery): { source: ViewSource; query: ViewQuery; visibleProperties: string[]; pageSize: number } => ({
    source: query.source.id === undefined ? { kind: query.source.kind } : { kind: query.source.kind, id: query.source.id },
    query: { text: query.text, filters: query.filters as unknown as Array<Record<string, unknown>>, sorts: query.sorts as unknown as Array<Record<string, unknown>>, groupBy: groupToKey(query.group) },
    visibleProperties: query.visibleProperties,
    pageSize: query.pageSize,
  });

  function checkName(name: unknown): string {
    if (typeof name !== 'string' || !isValidViewName(name)) throw new SaveSphereError('invalid', 'A view name is 1 to 120 characters.');
    return name.trim();
  }

  function reconcileAfter(): void { try { hooks.computed.reconcile(); } catch { /* the saved view stands; the next reconcile (start, next save) retries */ } }

  return {
    list: (options = {}) => rows(options.includeDeleted === true),
    get: load,

    create(input, actor) {
      if (input.id !== undefined && !isItemId(input.id)) throw new SaveSphereError('invalid', 'The view id must be a UUIDv7.');
      if (!isViewKind(input.kind)) throw new SaveSphereError('invalid', 'The view kind is list, table, board, calendar or gallery.');
      const created = commit(ctx, () => {
        if (input.id !== undefined) {
          const same = load(input.id);
          if (same !== undefined) {
            if (same.name === input.name.trim() && same.kind === input.kind) return same;
            throw new SaveSphereError('exists', 'A view with this id already exists with other content.');
          }
        }
        const name = checkName(input.name);
        const live = rows(false);
        if (live.length >= VIEWS_PER_OWNER_MAX) throw new SaveSphereError('limit-exceeded', `At most ${VIEWS_PER_OWNER_MAX} views.`);
        const parts = { source: input.source ?? { kind: 'all' as const }, query: input.query ?? {}, visibleProperties: input.visibleProperties ?? [], pageSize: input.pageSize ?? VIEW_PAGE_SIZE_DEFAULT };
        if (!isViewPageSize(parts.pageSize)) throw new SaveSphereError('invalid', `The page size is 1 to ${VIEW_PAGE_SIZE_MAX}.`);
        const stored = canonical(validated(parts));
        const at = ctx.now();
        const stamp = iso(at);
        const id = input.id ?? ctx.newId();
        const position = live.reduce((max, view) => Math.max(max, view.position), -1) + 1;
        db.prepare(
          `INSERT INTO views(id, name, kind, source, query, visible_properties, page_size, position, revision, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        ).run(id, name, input.kind, JSON.stringify(stored.source), JSON.stringify(stored.query), JSON.stringify(stored.visibleProperties), stored.pageSize, position, stamp, stamp);
        appendFeed(db, { kind: 'view', id, op: 'upsert', revision: 1, at, deviceId: deviceIdOf(actor) });
        auditEvent(ctx, { event: 'savesphere.view-created', actor, at, dedupeKey: `view.created:${id}`, detail: { viewId: id, kind: input.kind, filterGroups: stored.query.filters?.length ?? 0, sorts: stored.query.sorts?.length ?? 0 } });
        return load(id) as ViewRecord;
      });
      reconcileAfter();
      return created;
    },

    update(id, input, actor) {
      if (input.kind !== undefined && !isViewKind(input.kind)) throw new SaveSphereError('invalid', 'The view kind is list, table, board, calendar or gallery.');
      const updated = commit(ctx, () => {
        const view = requireLive(id);
        if (input.basedOnRevision !== undefined && input.basedOnRevision > view.revision) throw new SaveSphereError('invalid', 'basedOnRevision is newer than the view.');
        const fields = ['name', 'kind', 'source', 'query', 'visibleProperties', 'pageSize'] as const;
        if (!fields.some((field) => input[field] !== undefined)) throw new SaveSphereError('invalid', 'Nothing to change.');
        // Field by field (PD-243, PD-246): a stale edit applies the fields it names and leaves every other field as it is now.
        const next = {
          name: input.name === undefined ? view.name : checkName(input.name),
          kind: (input.kind ?? view.kind) as ViewKind,
          source: input.source ?? view.source,
          query: input.query ?? view.query,
          visibleProperties: input.visibleProperties ?? view.visibleProperties,
          pageSize: input.pageSize ?? view.pageSize,
        };
        if (!isViewPageSize(next.pageSize)) throw new SaveSphereError('invalid', `The page size is 1 to ${VIEW_PAGE_SIZE_MAX}.`);
        const stored = canonical(validated(next));
        const sets: string[] = [];
        const params: Array<string | number> = [];
        const set = (column: string, value: string | number, current: string | number): void => { if (value !== current) { sets.push(`${column} = ?`); params.push(value); } };
        set('name', next.name, view.name);
        set('kind', next.kind, view.kind);
        set('source', JSON.stringify(stored.source), JSON.stringify(view.source));
        set('query', JSON.stringify(stored.query), JSON.stringify(view.query));
        set('visible_properties', JSON.stringify(stored.visibleProperties), JSON.stringify(view.visibleProperties));
        set('page_size', stored.pageSize, view.pageSize);
        if (sets.length === 0) return view;
        const at = ctx.now();
        const revision = view.revision + 1;
        db.prepare(`UPDATE views SET ${sets.join(', ')}, revision = ?, updated_at = ? WHERE id = ?`).run(...params, revision, iso(at), id);
        appendFeed(db, { kind: 'view', id, op: 'upsert', revision, at, deviceId: deviceIdOf(actor) });
        auditEvent(ctx, { event: 'savesphere.view-updated', actor, at, dedupeKey: `view.updated:${id}:${revision}`, detail: { viewId: id, revision, changed: sets.length } });
        return load(id) as ViewRecord;
      });
      reconcileAfter();
      return updated;
    },

    delete(id, actor) {
      const deleted = commit(ctx, () => {
        const view = load(id);
        if (view === undefined) throw new SaveSphereError('not-found', 'That view does not exist.');
        if (view.deletedAt !== null) return view;
        const at = ctx.now();
        const revision = view.revision + 1;
        db.prepare('UPDATE views SET deleted_at = ?, revision = ?, updated_at = ? WHERE id = ?').run(iso(at), revision, iso(at), id);
        appendFeed(db, { kind: 'view', id, op: 'upsert', revision, at, deviceId: deviceIdOf(actor) });
        auditEvent(ctx, { event: 'savesphere.view-deleted', actor, at, dedupeKey: `view.deleted:${id}:${revision}`, detail: { viewId: id, revision } });
        return load(id) as ViewRecord;
      });
      reconcileAfter();
      return deleted;
    },

    reorder(orderedIds, actor) {
      if (orderedIds.length > SAVESPHERE_VIEWS_REORDER_MAX) throw new SaveSphereError('invalid', 'The order names too many views.');
      return commit(ctx, () => {
        const live = rows(false);
        const planned = planReorder(live.map((view) => view.id), orderedIds);
        if (!planned.ok) throw structureError(planned.issues);
        const at = ctx.now();
        let changed = 0;
        planned.value.forEach((viewId, index) => {
          const view = live.find((candidate) => candidate.id === viewId) as ViewRecord;
          if (view.position === index) return;
          const revision = view.revision + 1;
          db.prepare('UPDATE views SET position = ?, revision = ?, updated_at = ? WHERE id = ?').run(index, revision, iso(at), viewId);
          appendFeed(db, { kind: 'view', id: viewId, op: 'upsert', revision, at, deviceId: deviceIdOf(actor) });
          changed += 1;
        });
        if (changed > 0) auditEvent(ctx, { event: 'savesphere.view-updated', actor, at, dedupeKey: `view.reordered:${ctx.newId()}`, detail: { changed } });
        return rows(false);
      });
    },

    storedQueryInput(view, request = {}) {
      const defs = liveDefs();
      const live = new Map(defs.filter((d) => (d.deletedAt ?? null) === null && (d.conflictOf ?? null) === null).map((d) => [d.id, d]));
      return pruneStaleReferences(queryInputFromStored(storedParts(view), request), live, allDefIds(), true);
    },
  };
}
