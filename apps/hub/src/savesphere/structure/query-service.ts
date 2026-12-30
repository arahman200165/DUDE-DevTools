import {
  HUB_SQL_DIALECT, compileQuerySql, evaluateQuery, expandSavedSearch, pageFromSqlRows, propertyValueFromColumns, queryHash, queryInputFromStored, validateQuery,
} from '@dude-devtools/savesphere';
import type {
  ItemPropertyValue, QueryDataset, QueryGroupBucket, QueryItem, QueryIssue, QueryPropertyDef, SavesphereQuery, SqlPlan,
} from '@dude-devtools/savesphere';
import { InvalidQueryError, SaveSphereError, iso } from '../context.js';
import type { SaveSphereContext } from '../context.js';
import type { ItemsService, ItemView } from '../items-service.js';
import type { ComputedColumnsService } from './computed-columns.js';
import type { SavedSearchesService } from './saved-searches-service.js';
import type { ViewsService } from './views-service.js';
import { pruneStaleReferences } from './views-service.js';

/**
 * Query evaluation on the Hub (32-SS5, Milestone 1011, PD-245, PD-246): `POST /views/:id/evaluate` and `POST /query/evaluate`. The query is validated against the live definitions (a failure is an
 * `InvalidQueryError` with the closed issues), a `saved-search` source is expanded, then compiled for the Hub dialect with the materialized computed columns that are READY and current:
 *
 * - `sql`: one statement filters, sorts, groups and keyset-pages; the page is `pageSize + 1` rows at most.
 * - `candidate-scan`: a statement selects at most 5,000 candidate ids by every condition that is not an unmaterialized computed property (the vault, trash and source are applied in SQL, never after), then the
 *   residual runs in memory with the portable evaluator and the formula engine over ONLY those candidates; the cursor is bound to the original query, so it round-trips through either plan.
 *
 * The cells of the page (the visible computed properties) are evaluated at read time with one memo per request; an error is a typed cell, never a failed page. Nothing here logs or audits a query: an evaluation is
 * a read, so no audit row is written, and no value of the query appears in an error message other than the closed issue text.
 */
/** A computed cell as the wire carries it (a mutable list). */
export type ComputedCell = { ok: true; value: string | number | boolean | null | Array<string | number | boolean | null> } | { ok: false; code: string; message?: string };

export interface QueryRowResult {
  item: ItemView;
  values: Record<string, ItemPropertyValue>;
  computed: Record<string, ComputedCell>;
}

export interface QueryEvaluation {
  rows: QueryRowResult[];
  groups: QueryGroupBucket[];
  nextCursor: string | null;
  plan: 'sql' | 'candidate-scan';
  volatile: boolean;
  truncated: boolean;
  queryHash: string;
  evaluatedAt: string;
}

/** One page of ids only (no item or cell loading): what a smart collection's membership and its freeze read. */
export interface QueryIdsPage {
  ids: string[];
  nextCursor: string | null;
  plan: 'sql' | 'candidate-scan';
  volatile: boolean;
  truncated: boolean;
  queryHash: string;
  evaluatedAt: string;
}

export interface QueryService {
  evaluate(raw: unknown): QueryEvaluation;
  evaluateView(viewId: string, request: { cursor?: string | null; pageSize?: number }): QueryEvaluation;
  /** A stored saved search (its own query, source `all`), one page (Milestone 1013). `visibleProperties` names the properties whose values the rows carry. */
  evaluateSavedSearch(searchId: string, request: { cursor?: string | null; pageSize?: number; visibleProperties?: readonly string[] }): QueryEvaluation;
  /** The ids of one page of a raw query, in order (no item rows): the saved search's members for a smart collection. */
  evaluateIds(raw: unknown): QueryIdsPage;
  /**
   * Every member of a raw query in its order, at most `limit`, in ONE run (no item rows, no cells, no paging): what a share of a query reaches (32-SS6). `truncated` when the limit, or the candidate scan
   * cap, left members out.
   */
  evaluateMembers(raw: unknown, limit: number): { ids: string[]; truncated: boolean };
}

const parseJson = (text: string): unknown => { try { return JSON.parse(text) as unknown; } catch { return null; } };

export function createQueryService(ctx: SaveSphereContext, deps: { items: ItemsService; computed: ComputedColumnsService; views: ViewsService; savedSearches: SavedSearchesService }): QueryService {
  const { db } = ctx;

  function validate(raw: unknown, defs: readonly QueryPropertyDef[]): SavesphereQuery {
    const checked = validateQuery(raw, defs);
    if (!checked.ok) throw new InvalidQueryError(checked.issues);
    return checked.query;
  }

  /** A saved search source: its own query (a source of `all`) expanded into the outer one. */
  function expand(query: SavesphereQuery, defs: readonly QueryPropertyDef[]): SavesphereQuery {
    if (query.source.kind !== 'saved-search') return query;
    const row = db.prepare('SELECT query FROM saved_searches WHERE id = ? AND deleted_at IS NULL AND conflict_of IS NULL').get(query.source.id as string) as { query: string } | undefined;
    if (row === undefined) { const issue: QueryIssue = { code: 'invalid-source', path: 'source.id', message: 'That saved search does not exist.' }; throw new InvalidQueryError([issue]); }
    const live = new Map(defs.filter((d) => (d.deletedAt ?? null) === null && (d.conflictOf ?? null) === null).map((d) => [d.id, d]));
    const known = new Set((db.prepare('SELECT id FROM property_defs').all() as unknown as Array<{ id: string }>).map((r) => r.id));
    const stored = parseJson(row.query) as { text?: string; filters?: unknown[]; sorts?: unknown[]; groupBy?: string | null } | null;
    const saved = validate(pruneStaleReferences(queryInputFromStored({ query: stored ?? {}, source: { kind: 'all' } }), live, known, true), defs);
    const expanded = expandSavedSearch(query, saved);
    if (!expanded.ok) throw new InvalidQueryError(expanded.issues);
    return expanded.query;
  }

  const jsonIds = (ids: readonly string[]): string => JSON.stringify(ids);

  /** The stored values of some properties of some items, keyed `item\0property`. */
  function storedValues(itemIds: readonly string[], propertyIds: readonly string[], defs: ReadonlyMap<string, QueryPropertyDef>): Map<string, ItemPropertyValue> {
    const out = new Map<string, ItemPropertyValue>();
    if (itemIds.length === 0 || propertyIds.length === 0) return out;
    const rows = db.prepare(
      `SELECT item_id, property_id, value_text, value_number, value_bool, value_date, value_json FROM item_properties
       WHERE item_id IN (SELECT value FROM json_each(?)) AND property_id IN (SELECT value FROM json_each(?))`,
    ).all(jsonIds(itemIds), jsonIds(propertyIds)) as unknown as Array<Record<string, unknown>>;
    for (const row of rows) {
      const def = defs.get(row.property_id as string);
      if (def === undefined || (def.kind === 'formula' || def.kind === 'rollup')) continue;
      const value = propertyValueFromColumns(def.kind as 'text', {
        valueText: row.value_text as string | null, valueNumber: row.value_number as number | null, valueBool: row.value_bool as 0 | 1 | null, valueDate: row.value_date as string | null, valueJson: row.value_json as string | null,
      });
      if (value !== null) out.set(`${row.item_id as string}\u0000${row.property_id as string}`, value);
    }
    return out;
  }

  /** The dataset of a candidate scan: only the candidates, their tags and memberships, every collection and the links around them. */
  function candidateDataset(candidateIds: readonly string[], scores: Map<string, number> | null, residual: SavesphereQuery, defs: readonly QueryPropertyDef[]): QueryDataset {
    const ids = jsonIds(candidateIds);
    const tags = new Map<string, string[]>();
    for (const row of db.prepare('SELECT it.item_id AS item_id, t.name AS name FROM item_tags it JOIN tags t ON t.id = it.tag_id WHERE it.item_id IN (SELECT value FROM json_each(?))').all(ids) as unknown as Array<{ item_id: string; name: string }>) {
      tags.set(row.item_id, [...(tags.get(row.item_id) ?? []), row.name]);
    }
    const members = new Map<string, string[]>();
    for (const row of db.prepare('SELECT item_id, collection_id FROM collection_members WHERE item_id IN (SELECT value FROM json_each(?))').all(ids) as unknown as Array<{ item_id: string; collection_id: string }>) {
      members.set(row.item_id, [...(members.get(row.item_id) ?? []), row.collection_id]);
    }
    const itemRows = db.prepare(
      'SELECT id, type, type_id, title, pinned, archived, needs_review, trashed_at, created_at, updated_at, inbox_at, snoozed_until FROM items WHERE id IN (SELECT value FROM json_each(?))',
    ).all(ids) as unknown as Array<Record<string, unknown>>;
    const items: QueryItem[] = itemRows.map((row) => ({
      id: row.id as string, type: row.type as string, typeId: row.type_id as string | null, title: row.title as string, pinned: row.pinned === 1, archived: row.archived === 1, needsReview: row.needs_review === 1,
      trashedAt: row.trashed_at as string | null, createdAt: row.created_at as string, updatedAt: row.updated_at as string, inboxAt: row.inbox_at as string | null, snoozedUntil: row.snoozed_until as string | null,
      tags: tags.get(row.id as string) ?? [], collectionIds: members.get(row.id as string) ?? [],
    }));
    const properties = new Set<string>();
    for (const group of residual.filters) for (const c of group.conditions) if (c.field === 'property') properties.add(c.propertyId);
    for (const sort of residual.sorts) if (sort.by === 'property') properties.add(sort.propertyId);
    if (residual.group !== null) properties.add(residual.group.propertyId);
    const defMap = new Map(defs.map((d) => [d.id, d]));
    const values = storedValues(candidateIds, [...properties], defMap);
    return {
      items,
      collections: (db.prepare('SELECT id, parent_id FROM collections').all() as unknown as Array<{ id: string; parent_id: string | null }>).map((c) => ({ id: c.id, parentId: c.parent_id })),
      links: (db.prepare(
        `SELECT l.from_item_id AS f, l.to_item_id AS t, (s.trashed_at IS NULL) AS live FROM links l JOIN items s ON s.id = l.from_item_id
         WHERE l.from_item_id IN (SELECT value FROM json_each(?)) OR l.to_item_id IN (SELECT value FROM json_each(?))`,
      ).all(ids, ids) as unknown as Array<{ f: string; t: string | null; live: number }>).map((l) => ({ fromItemId: l.f, toItemId: l.t, fromLive: l.live === 1 })),
      defs,
      valueOf: (itemId, propertyId) => values.get(`${itemId}\u0000${propertyId}`),
      textScores: () => scores,
    };
  }

  /** Validates, expands, compiles and runs a raw query down to the ids of one page (the cells are loaded by `run`). */
  function planAndPage(rawQuery: unknown, wholeLimit?: number) {
    const flushed = deps.computed.flush();
    const state = deps.computed.schemaState();
    const defs = state.queryDefs;
    const outer = validate(rawQuery, defs);
    const expanded = expand(outer, defs);
    // `evaluateMembers` takes one page as large as its limit; a page size is not part of a query's identity.
    const query = wholeLimit === undefined ? expanded : { ...expanded, pageSize: wholeLimit, cursor: null };
    const nowMs = ctx.now();
    const now = iso(nowMs);
    const materialized = flushed.clean ? deps.computed.materialized() : new Map<string, string>();
    const compiled = compileQuerySql(query, { dialect: HUB_SQL_DIALECT, now, defs, materialized });
    if (!compiled.ok) throw new InvalidQueryError(compiled.issues);

    let ids: string[];
    let groups: QueryGroupBucket[];
    let nextCursor: string | null;
    let truncated = false;
    let plan: QueryEvaluation['plan'];
    let volatile = compiled.volatile;
    const evaluator = deps.computed.evaluator(nowMs);
    if (compiled.plan === 'sql') {
      plan = 'sql';
      const page = pageFromSqlRows(compiled as SqlPlan, db.prepare(compiled.sql).all(...compiled.params) as unknown as Array<Record<string, unknown>>);
      ({ ids, groups, nextCursor } = page);
    } else {
      plan = 'candidate-scan';
      const rows = db.prepare(compiled.sql).all(...compiled.params) as unknown as Array<{ id: string; score?: number }>;
      truncated = rows.length > compiled.candidateLimit;
      const candidates = truncated ? rows.slice(0, compiled.candidateLimit) : rows;
      const candidateIds = candidates.map((row) => row.id);
      const scores = compiled.hasScore ? new Map(candidates.map((row) => [row.id, row.score as number])) : null;
      const dataset = candidateDataset(candidateIds, scores, compiled.residual, defs);
      const result = evaluateQuery(compiled.residual, dataset, { now, computedValue: (itemId, propertyId) => evaluator.computedValue(itemId, propertyId) }, { preFiltered: true, identity: query });
      if (!result.ok) throw new InvalidQueryError(result.issues);
      ids = result.rows.map((row) => row.id);
      groups = result.groups;
      nextCursor = result.nextCursor;
      volatile = volatile || result.volatile;
    }

    return { ids, groups, nextCursor, plan, volatile, truncated, query, now, defs, evaluator };
  }

  function run(rawQuery: unknown): QueryEvaluation {
    const { ids, groups, nextCursor, plan, volatile, truncated, query, now, defs, evaluator } = planAndPage(rawQuery);
    // The cells of the page: the stored values and the computed values of the visible properties only.
    const defMap = new Map(defs.map((d) => [d.id, d]));
    const visible = query.visibleProperties;
    const storedIds = visible.filter((id) => { const d = defMap.get(id); return d !== undefined && d.kind !== 'formula' && d.kind !== 'rollup'; });
    const computedIds = visible.filter((id) => { const d = defMap.get(id); return d !== undefined && (d.kind === 'formula' || d.kind === 'rollup'); });
    const items = deps.items.getMany(ids);
    const values = storedValues(ids, storedIds, defMap);
    const rows: QueryRowResult[] = items.map((item) => {
      const stored: Record<string, ItemPropertyValue> = Object.create(null) as Record<string, ItemPropertyValue>;
      for (const id of storedIds) { const v = values.get(`${item.id}\u0000${id}`); if (v !== undefined) stored[id] = v; }
      const cells: Record<string, ComputedCell> = Object.create(null) as Record<string, ComputedCell>;
      for (const id of computedIds) if (evaluator.appliesTo(item.id, id)) cells[id] = evaluator.computedValue(item.id, id) as ComputedCell;
      return { item, values: { ...stored }, computed: { ...cells } };
    });
    return { rows, groups, nextCursor, plan, volatile, truncated, queryHash: queryHash(query), evaluatedAt: now };
  }

  return {
    evaluate: (raw) => run(raw),
    evaluateMembers(raw, limit) {
      const page = planAndPage(raw, limit);
      return { ids: page.ids, truncated: page.truncated || page.nextCursor !== null };
    },
    evaluateIds(raw) {
      const page = planAndPage(raw);
      return { ids: page.ids, nextCursor: page.nextCursor, plan: page.plan, volatile: page.volatile, truncated: page.truncated, queryHash: queryHash(page.query), evaluatedAt: page.now };
    },
    evaluateSavedSearch(searchId, request) {
      const search = deps.savedSearches.get(searchId);
      if (search === undefined || search.deletedAt !== null) throw new SaveSphereError('not-found', 'That saved search does not exist.');
      return run(deps.savedSearches.storedQueryInput(search, request));
    },
    evaluateView(viewId, request) {
      const view = deps.views.get(viewId);
      if (view === undefined || view.deletedAt !== null) throw new SaveSphereError('not-found', 'That view does not exist.');
      return run(deps.views.storedQueryInput(view, { ...(request.pageSize === undefined ? {} : { pageSize: request.pageSize }), ...(request.cursor === undefined ? {} : { cursor: request.cursor }) }));
    },
  };
}
