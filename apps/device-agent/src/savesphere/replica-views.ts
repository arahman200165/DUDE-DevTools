import type { SaveSphereLocalCollectionCount, SaveSphereLocalCollectionMembers, SaveSphereLocalComputedCell, SaveSphereLocalEvaluateRequest, SaveSphereLocalQueryResult, SaveSphereLocalQueryRow, SaveSphereLocalSearchMode } from '@dude-devtools/contracts';
import {
  ITEM_BASE_KINDS, QUERY_CANDIDATE_SCAN_MAX, REPLICA_SQL_DIALECT, compileQuerySql, evaluateQuery, expandSavedSearch, isComputedDef, pageFromSqlRows, propertyValueFromColumns, queryHash,
  queryInputFromStored, validateQuery,
} from '@dude-devtools/savesphere';
import type { ItemPropertyValue, QueryCollection, QueryDataset, QueryGroupBucket, QueryItem, QueryLink, QueryPropertyDef, SavesphereQuery, SqlPlan, ViewSource } from '@dude-devtools/savesphere';
import { pruneStaleQueryReferences } from '@dude-devtools/savesphere/query-prune';
import { allRows, getRow } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { createComputedSchemaCache, createReplicaEvaluator } from './replica-computed.js';
import type { ReplicaComputedEvaluator, ReplicaComputedSchema } from './replica-computed.js';
import type { ItemRow } from './replica-context.js';
import { ITEM_COLUMNS, hydrateItems } from './replica-context.js';
import { ReplicaError, ReplicaHubOnlyError, ReplicaQueryError } from './replica-types.js';
import type { ReplicaItem } from './replica-types.js';

/**
 * Views, saved searches and smart collections evaluated on the Agent replica (32-SS5, Milestone 1013, PD-245, PD-246). The SAME portable query model as the Hub: `validateQuery` is the gate, `compileQuerySql` with
 * `REPLICA_SQL_DIALECT` compiles over `savesphere-replica.db`, and the page has the Hub's shape (rows, group buckets, cursor, `plan`, `volatile`, `truncated`, per-row computed values or typed errors).
 *
 * - **Plans.** A query over stored properties and item fields is `sql`: one statement filters, sorts, groups and keyset-pages. A filter or sort over a formula or rollup, and every volatile one (`today()`,
 *   `now()`), is a `candidate-scan`: the SQL selects at most 5,000 candidate ids by every other condition (the vault, the trash and the source are applied in SQL, never after), then the residual runs in memory
 *   with the portable evaluator over the formula engine; `truncated` says the 5,000 cap was hit (PD-246). A replica never materializes a computed column.
 * - **Computed values** are evaluated at read time over the property values this device holds (`replica-computed.ts`), one memo per request; an error is a typed cell, never a failed page.
 * - **The vault** is never held, never a candidate and never returned (the compiler scopes every query to the nine base kinds).
 * - **Hub-only.** Hybrid and semantic search (PD-255) need the Hub's vector index: a request for one is refused `hub-only`, never answered with the full-text result.
 * - **Smart collections.** A collection a live saved search names in `smartCollectionOf` lists that saved search evaluated here: read-only, at most 5,000 members, `truncated` beyond them. A query whose source is a
 *   smart collection expands to its saved search, so every read of "the collection" agrees.
 * - **Time** is the injected clock, read once per request; a cursor is bound to the query (a different query is `cursor-mismatch`), and the same cursor round-trips through either plan.
 *
 * Nothing here writes, logs or audits a query: an evaluation is a read, and no value of a query appears in an error message but the closed issue codes.
 */

/** The most members a smart collection lists or counts (PD-246). */
export const SMART_COLLECTION_MEMBERS_MAX = QUERY_CANDIDATE_SCAN_MAX;
const PAGE_SIZE_DEFAULT = 50;
const VIEW_PAGE_SIZE_MAX = 200;

export interface ReplicaViewsOptions { db: Db; now: () => Date }

export interface ReplicaViews {
  /** An ad hoc query (`raw` goes through `validateQuery`; a `saved-search` or smart-collection source expands here). */
  evaluateQuery(raw: unknown, options?: { searchMode?: SaveSphereLocalSearchMode }): SaveSphereLocalQueryResult;
  evaluateView(viewId: string, request?: SaveSphereLocalEvaluateRequest): SaveSphereLocalQueryResult;
  evaluateSavedSearch(savedSearchId: string, request?: SaveSphereLocalEvaluateRequest): SaveSphereLocalQueryResult;
  /** The saved search that is the membership of a collection, or null when the collection is an ordinary one. */
  smartSearchOf(collectionId: string): string | null;
  /** The saved-search ids by smart collection, for every live smart collection. */
  smartSearches(): Map<string, string>;
  collectionMembers(collectionId: string, request?: { cursor?: string | null; pageSize?: number }): SaveSphereLocalCollectionMembers;
  collectionCounts(): SaveSphereLocalCollectionCount[];
  /** The first `limit` members of a smart collection from `offset` (the item list's shape), in the saved search's order. */
  smartCollectionItems(collectionId: string, options: { limit: number; offset: number }): { items: ReplicaItem[]; truncated: boolean };
}

const parseJson = (text: string): unknown => { try { return JSON.parse(text) as unknown; } catch { return null; } };
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const jsonIds = (ids: readonly string[]): string => JSON.stringify(ids);

interface Core { ids: string[]; groups: QueryGroupBucket[]; nextCursor: string | null; plan: 'sql' | 'candidate-scan'; volatile: boolean; truncated: boolean; query: SavesphereQuery; nowIso: string }

export function createReplicaViews(options: ReplicaViewsOptions): ReplicaViews {
  const { db } = options;
  const schemaOf = createComputedSchemaCache(db);

  const knownDefIds = (): Set<string> => new Set(allRows<{ id: string }>(db.prepare('SELECT id FROM property_defs')).map((row) => row.id));
  const liveDefMap = (defs: readonly QueryPropertyDef[]): Map<string, QueryPropertyDef> => new Map(defs.map((def) => [def.id, def]));

  function validate(raw: unknown, defs: readonly QueryPropertyDef[]): SavesphereQuery {
    const checked = validateQuery(raw, defs);
    if (!checked.ok) throw new ReplicaQueryError(checked.issues);
    return checked.query;
  }

  // ---- Smart collections ------------------------------------------------------------------------------------------------------------------------

  function smartSearches(): Map<string, string> {
    const out = new Map<string, string>();
    for (const row of allRows<{ id: string; smart_collection_of: string }>(
      db.prepare('SELECT id, smart_collection_of FROM saved_searches WHERE smart_collection_of IS NOT NULL AND deleted_at IS NULL AND conflict_of IS NULL ORDER BY position, id'),
    )) if (!out.has(row.smart_collection_of)) out.set(row.smart_collection_of, row.id);
    return out;
  }
  function smartSearchOf(collectionId: string): string | null {
    const row = getRow<{ id: string }>(
      db.prepare('SELECT id FROM saved_searches WHERE smart_collection_of = ? AND deleted_at IS NULL AND conflict_of IS NULL ORDER BY position, id LIMIT 1'), collectionId,
    );
    return row?.id ?? null;
  }

  // ---- Stored queries ---------------------------------------------------------------------------------------------------------------------------

  interface SavedSearchRow { id: string; query: string }
  const savedSearchRow = (id: string): SavedSearchRow | undefined =>
    getRow<SavedSearchRow>(db.prepare('SELECT id, query FROM saved_searches WHERE id = ? AND deleted_at IS NULL AND conflict_of IS NULL'), id);

  /** The raw query a stored saved search stands for (source `all`), its stale references pruned. */
  function savedSearchInput(row: SavedSearchRow, defs: readonly QueryPropertyDef[], request: { pageSize?: number; cursor?: string | null }): Record<string, unknown> {
    const stored = parseJson(row.query);
    const live = liveDefMap(defs);
    return pruneStaleQueryReferences(queryInputFromStored({ query: isRecord(stored) ? stored : {}, source: { kind: 'all' } }, request), live, knownDefIds(), true);
  }

  /** A `saved-search` source (or a smart collection named as a source) expanded: the saved search's own query ANDed with the outer one. */
  function expand(query: SavesphereQuery, defs: readonly QueryPropertyDef[]): SavesphereQuery {
    let outer = query;
    const src = outer.source;
    if ((src.kind === 'collection' || src.kind === 'notebook') && src.id !== undefined) {
      const searchId = smartSearchOf(src.id);
      if (searchId !== null) outer = { ...outer, source: { kind: 'saved-search', id: searchId } };
    }
    if (outer.source.kind !== 'saved-search') return outer;
    const row = savedSearchRow(outer.source.id as string);
    if (row === undefined) throw new ReplicaQueryError([{ code: 'invalid-source', path: 'source.id', message: 'That saved search does not exist.' }]);
    const saved = validate(savedSearchInput(row, defs, {}), defs);
    const expanded = expandSavedSearch(outer, saved);
    if (!expanded.ok) throw new ReplicaQueryError(expanded.issues);
    return expanded.query;
  }

  // ---- Evaluation -------------------------------------------------------------------------------------------------------------------------------

  function storedValues(itemIds: readonly string[], propertyIds: readonly string[], defs: ReadonlyMap<string, QueryPropertyDef>): Map<string, ItemPropertyValue> {
    const out = new Map<string, ItemPropertyValue>();
    if (itemIds.length === 0 || propertyIds.length === 0) return out;
    const rows = allRows<Record<string, unknown>>(
      db.prepare(
        `SELECT item_id, property_id, value_text, value_number, value_bool, value_date, value_json FROM item_properties
         WHERE item_id IN (SELECT value FROM json_each(?)) AND property_id IN (SELECT value FROM json_each(?))`,
      ),
      jsonIds(itemIds), jsonIds(propertyIds),
    );
    for (const row of rows) {
      const def = defs.get(row.property_id as string);
      if (def === undefined || isComputedDef(def)) continue;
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
    for (const row of allRows<{ item_id: string; name: string }>(db.prepare('SELECT item_id, name FROM item_tags WHERE item_id IN (SELECT value FROM json_each(?))'), ids)) {
      const list = tags.get(row.item_id);
      if (list === undefined) tags.set(row.item_id, [row.name]); else list.push(row.name);
    }
    const members = new Map<string, string[]>();
    for (const row of allRows<{ item_id: string; collection_id: string }>(db.prepare('SELECT item_id, collection_id FROM item_collections WHERE item_id IN (SELECT value FROM json_each(?))'), ids)) {
      const list = members.get(row.item_id);
      if (list === undefined) members.set(row.item_id, [row.collection_id]); else list.push(row.collection_id);
    }
    const itemRows = allRows<Record<string, unknown>>(
      db.prepare('SELECT item_id, type, type_id, title, pinned, archived, needs_review, trashed_at, created_at, updated_at, inbox_at, snoozed_until FROM items WHERE item_id IN (SELECT value FROM json_each(?))'), ids,
    );
    const items: QueryItem[] = itemRows.map((row) => ({
      id: row.item_id as string, type: row.type as string, typeId: row.type_id as string | null, title: row.title as string, pinned: row.pinned === 1, archived: row.archived === 1, needsReview: row.needs_review === 1,
      trashedAt: row.trashed_at as string | null, createdAt: row.created_at as string, updatedAt: row.updated_at as string, inboxAt: row.inbox_at as string | null, snoozedUntil: row.snoozed_until as string | null,
      tags: tags.get(row.item_id as string) ?? [], collectionIds: members.get(row.item_id as string) ?? [],
    }));
    const properties = new Set<string>();
    for (const group of residual.filters) for (const c of group.conditions) if (c.field === 'property') properties.add(c.propertyId);
    for (const sort of residual.sorts) if (sort.by === 'property') properties.add(sort.propertyId);
    if (residual.group !== null) properties.add(residual.group.propertyId);
    const values = storedValues(candidateIds, [...properties], liveDefMap(defs));
    const collections: QueryCollection[] = allRows<{ collection_id: string; parent_id: string | null }>(db.prepare('SELECT collection_id, parent_id FROM collections')).map((c) => ({ id: c.collection_id, parentId: c.parent_id }));
    const links: QueryLink[] = allRows<{ f: string; t: string | null; live: number }>(
      db.prepare(
        `SELECT l.from_item_id AS f, l.to_item_id AS t, (s.trashed_at IS NULL) AS live FROM links l JOIN items s ON s.item_id = l.from_item_id
         WHERE l.from_item_id IN (SELECT value FROM json_each(?)) OR l.to_item_id IN (SELECT value FROM json_each(?))`,
      ),
      ids, ids,
    ).map((l) => ({ fromItemId: l.f, toItemId: l.t, fromLive: l.live === 1 }));
    return { items, collections, links, defs, valueOf: (itemId, propertyId) => values.get(`${itemId}\u0000${propertyId}`), textScores: () => scores };
  }

  /** Runs a validated, expanded query: the ids of one page (`pageSize + 1` rows at most are read), the groups, the cursor and the plan. */
  function execute(query: SavesphereQuery, schema: ReplicaComputedSchema, evaluator: ReplicaComputedEvaluator, nowMs: number): Core {
    const defs = schema.queryDefs;
    const nowIso = new Date(nowMs).toISOString();
    const compiled = compileQuerySql(query, { dialect: REPLICA_SQL_DIALECT, now: nowIso, defs });
    if (!compiled.ok) throw new ReplicaQueryError(compiled.issues);
    if (compiled.plan === 'sql') {
      const page = pageFromSqlRows(compiled as SqlPlan, db.prepare(compiled.sql).all(...compiled.params) as Array<Record<string, unknown>>);
      return { ...page, plan: 'sql', volatile: compiled.volatile, truncated: false, query, nowIso };
    }
    const rows = db.prepare(compiled.sql).all(...compiled.params) as unknown as Array<{ id: string; score?: number }>;
    const truncated = rows.length > compiled.candidateLimit;
    const candidates = truncated ? rows.slice(0, compiled.candidateLimit) : rows;
    const scores = compiled.hasScore ? new Map(candidates.map((row) => [row.id, row.score as number])) : null;
    const dataset = candidateDataset(candidates.map((row) => row.id), scores, compiled.residual, defs);
    const result = evaluateQuery(compiled.residual, dataset, { now: nowIso, computedValue: (itemId, propertyId) => evaluator.computedValue(itemId, propertyId) }, { preFiltered: true, identity: query });
    if (!result.ok) throw new ReplicaQueryError(result.issues);
    return { ids: result.rows.map((row) => row.id), groups: result.groups, nextCursor: result.nextCursor, plan: 'candidate-scan', volatile: compiled.volatile || result.volatile, truncated, query, nowIso };
  }

  /** The rows of a page: the items, the stored values of the visible stored properties and the computed values of the visible computed ones. */
  function shape(core: Core, schema: ReplicaComputedSchema, evaluator: ReplicaComputedEvaluator): SaveSphereLocalQueryResult {
    const defMap = liveDefMap(schema.queryDefs);
    const { ids, query } = core;
    const itemRows = ids.length === 0 ? [] : allRows<ItemRow>(db.prepare(`SELECT ${ITEM_COLUMNS} FROM items i WHERE i.item_id IN (SELECT value FROM json_each(?))`), jsonIds(ids));
    const byId = new Map(hydrateItems(db, itemRows).map((item) => [item.id, item]));
    const storedIds = query.visibleProperties.filter((id) => { const d = defMap.get(id); return d !== undefined && !isComputedDef(d); });
    const computedIds = query.visibleProperties.filter((id) => { const d = defMap.get(id); return d !== undefined && isComputedDef(d); });
    const values = storedValues(ids, storedIds, defMap);
    const rows: SaveSphereLocalQueryRow[] = [];
    for (const id of ids) {
      const item = byId.get(id);
      if (item === undefined) continue;
      const stored: SaveSphereLocalQueryRow['values'] = {};
      for (const propertyId of storedIds) { const v = values.get(`${id}\u0000${propertyId}`); if (v !== undefined) stored[propertyId] = Array.isArray(v) ? [...v] : (v as string | number | boolean); }
      const computed: Record<string, SaveSphereLocalComputedCell> = {};
      for (const propertyId of computedIds) if (evaluator.appliesTo(id, propertyId)) computed[propertyId] = evaluator.computedValue(id, propertyId) as SaveSphereLocalComputedCell;
      rows.push({ item, values: stored, computed });
    }
    return {
      rows, groups: core.groups.map((g) => ({ key: g.key, itemIds: [...g.itemIds] })), nextCursor: core.nextCursor, plan: core.plan, volatile: core.volatile, truncated: core.truncated,
      queryHash: queryHash(query), evaluatedAt: core.nowIso,
    };
  }

  function refuseHubOnly(mode: SaveSphereLocalSearchMode | undefined): void {
    if (mode !== undefined && mode !== 'fts') throw new ReplicaHubOnlyError('vector-search', 'Hybrid and semantic search need the Hub. This device searches full text only.');
  }

  /** Validate, expand and run `raw`; `pageSizeOverride` is internal (a count or a smart list reads past the 200-row page) and never comes from a caller. */
  function runCore(raw: unknown, pageSizeOverride?: number): { core: Core; schema: ReplicaComputedSchema; evaluator: ReplicaComputedEvaluator } {
    const schema = schemaOf();
    const defs = schema.queryDefs;
    const query = expand(validate(raw, defs), defs);
    const nowMs = options.now().getTime();
    const evaluator = createReplicaEvaluator(db, schema, nowMs);
    const run = pageSizeOverride === undefined ? query : { ...query, pageSize: pageSizeOverride };
    return { core: execute(run, schema, evaluator, nowMs), schema, evaluator };
  }

  function evaluateRaw(raw: unknown): SaveSphereLocalQueryResult {
    const { core, schema, evaluator } = runCore(raw);
    return shape(core, schema, evaluator);
  }

  // ---- Public ------------------------------------------------------------------------------------------------------------------------------------

  function evaluateSavedSearch(savedSearchId: string, request: SaveSphereLocalEvaluateRequest = {}): SaveSphereLocalQueryResult {
    refuseHubOnly(request.searchMode);
    const row = savedSearchRow(savedSearchId);
    if (row === undefined) throw new ReplicaError('not-found', 'That saved search does not exist.');
    const defs = schemaOf().queryDefs;
    return evaluateRaw(savedSearchInput(row, defs, { pageSize: request.pageSize ?? PAGE_SIZE_DEFAULT, ...(request.cursor === undefined ? {} : { cursor: request.cursor }) }));
  }

  function evaluateView(viewId: string, request: SaveSphereLocalEvaluateRequest = {}): SaveSphereLocalQueryResult {
    refuseHubOnly(request.searchMode);
    const row = getRow<{ source: string; query: string; visible_properties: string; page_size: number }>(
      db.prepare('SELECT source, query, visible_properties, page_size FROM views WHERE id = ? AND deleted_at IS NULL'), viewId,
    );
    if (row === undefined) throw new ReplicaError('not-found', 'That view does not exist.');
    const source = parseJson(row.source);
    const stored = parseJson(row.query);
    const visible = parseJson(row.visible_properties);
    const defs = schemaOf().queryDefs;
    const input = queryInputFromStored(
      {
        source: (isRecord(source) ? source : { kind: 'all' }) as unknown as ViewSource,
        query: isRecord(stored) ? stored : {},
        visibleProperties: Array.isArray(visible) ? visible.filter((v): v is string => typeof v === 'string') : [],
        pageSize: row.page_size,
      },
      { ...(request.pageSize === undefined ? {} : { pageSize: request.pageSize }), ...(request.cursor === undefined ? {} : { cursor: request.cursor }) },
    );
    return evaluateRaw(pruneStaleQueryReferences(input, liveDefMap(defs), knownDefIds(), true));
  }

  const SMART_CURSOR = /^s\.(\d{1,4})\.([A-Za-z0-9_-]{1,2000})$/;

  function collectionMembers(collectionId: string, request: { cursor?: string | null; pageSize?: number } = {}): SaveSphereLocalCollectionMembers {
    const exists = getRow<{ x: number }>(db.prepare('SELECT 1 AS x FROM collections WHERE collection_id = ? AND trashed_at IS NULL'), collectionId);
    if (exists === undefined) throw new ReplicaError('not-found', 'That collection does not exist.');
    const searchId = smartSearchOf(collectionId);
    const pageSize = Math.min(request.pageSize ?? PAGE_SIZE_DEFAULT, VIEW_PAGE_SIZE_MAX);
    if (searchId === null) {
      const result = evaluateRaw({ source: { kind: 'collection', id: collectionId }, pageSize, ...(request.cursor === undefined || request.cursor === null ? {} : { cursor: request.cursor }) });
      return { ...result, smart: false, savedSearchId: null };
    }
    // A smart collection: its saved search, paged like any other, but never past 5,000 members. The cursor carries how many were served.
    let served = 0;
    let inner: string | null = null;
    if (request.cursor !== undefined && request.cursor !== null) {
      const match = SMART_CURSOR.exec(request.cursor);
      if (match === null) throw new ReplicaQueryError([{ code: 'invalid-cursor', path: 'cursor', message: 'The cursor is not one this server issued.' }]);
      served = Number(match[1]);
      inner = match[2] as string;
    }
    const remaining = SMART_COLLECTION_MEMBERS_MAX - served;
    const result = remaining <= 0
      ? ({ rows: [], groups: [], nextCursor: null, plan: 'sql', volatile: false, truncated: true, queryHash: '0'.repeat(16), evaluatedAt: options.now().toISOString() } satisfies SaveSphereLocalQueryResult)
      : evaluateSavedSearch(searchId, { pageSize: Math.min(pageSize, remaining), ...(inner === null ? {} : { cursor: inner }) });
    const total = served + result.rows.length;
    let nextCursor = result.nextCursor;
    let truncated = result.truncated;
    if (nextCursor !== null) {
      if (total >= SMART_COLLECTION_MEMBERS_MAX) { nextCursor = null; truncated = true; } else nextCursor = `s.${total}.${nextCursor}`;
    }
    return { ...result, nextCursor, truncated, smart: true, savedSearchId: searchId };
  }

  /** The ids of every member of a smart collection, up to the cap (one statement or one scan, never a page loop). */
  function smartMemberIds(searchId: string, limit: number): { ids: string[]; truncated: boolean } {
    const row = savedSearchRow(searchId);
    if (row === undefined) return { ids: [], truncated: false };
    const defs = schemaOf().queryDefs;
    const { core } = runCore(savedSearchInput(row, defs, { pageSize: PAGE_SIZE_DEFAULT }), Math.min(limit, SMART_COLLECTION_MEMBERS_MAX) + 1);
    const over = core.ids.length > Math.min(limit, SMART_COLLECTION_MEMBERS_MAX);
    return { ids: core.ids.slice(0, Math.min(limit, SMART_COLLECTION_MEMBERS_MAX)), truncated: core.truncated || (over && limit >= SMART_COLLECTION_MEMBERS_MAX) };
  }

  function smartCollectionItems(collectionId: string, o: { limit: number; offset: number }): { items: ReplicaItem[]; truncated: boolean } {
    const searchId = smartSearchOf(collectionId);
    if (searchId === null) return { items: [], truncated: false };
    const { ids, truncated } = smartMemberIds(searchId, o.offset + o.limit);
    const wanted = ids.slice(o.offset, o.offset + o.limit);
    const rows = wanted.length === 0 ? [] : allRows<ItemRow>(db.prepare(`SELECT ${ITEM_COLUMNS} FROM items i WHERE i.item_id IN (SELECT value FROM json_each(?))`), jsonIds(wanted));
    const byId = new Map(hydrateItems(db, rows).map((item) => [item.id, item]));
    return { items: wanted.flatMap((id) => { const item = byId.get(id); return item === undefined ? [] : [item]; }), truncated };
  }

  function collectionCounts(): SaveSphereLocalCollectionCount[] {
    const collections = allRows<{ collection_id: string; parent_id: string | null }>(db.prepare('SELECT collection_id, parent_id FROM collections WHERE trashed_at IS NULL ORDER BY collection_id'));
    const smart = smartSearches();
    const kinds = ITEM_BASE_KINDS.map((kind) => `'${kind}'`).join(', ');
    // Ordinary collections count the live items in the collection and every collection below it (the same membership a `collection` source reads).
    const direct = new Map<string, string[]>();
    for (const row of allRows<{ collection_id: string; item_id: string }>(
      db.prepare(`SELECT m.collection_id, m.item_id FROM item_collections m JOIN items i ON i.item_id = m.item_id WHERE i.trashed_at IS NULL AND i.type IN (${kinds})`),
    )) {
      const list = direct.get(row.collection_id);
      if (list === undefined) direct.set(row.collection_id, [row.item_id]); else list.push(row.item_id);
    }
    const children = new Map<string, string[]>();
    for (const c of collections) if (c.parent_id !== null) { const list = children.get(c.parent_id); if (list === undefined) children.set(c.parent_id, [c.collection_id]); else list.push(c.collection_id); }
    const out: SaveSphereLocalCollectionCount[] = [];
    for (const c of collections) {
      const searchId = smart.get(c.collection_id);
      if (searchId !== undefined) {
        const { ids, truncated } = smartMemberIds(searchId, SMART_COLLECTION_MEMBERS_MAX);
        out.push({ collectionId: c.collection_id, count: ids.length, smart: true, truncated });
        continue;
      }
      const seenCollections = new Set<string>([c.collection_id]);
      const stack = [c.collection_id];
      const items = new Set<string>();
      while (stack.length > 0) {
        const next = stack.pop() as string;
        for (const id of direct.get(next) ?? []) items.add(id);
        for (const child of children.get(next) ?? []) if (!seenCollections.has(child)) { seenCollections.add(child); stack.push(child); }
      }
      out.push({ collectionId: c.collection_id, count: items.size, smart: false, truncated: false });
    }
    return out;
  }

  return {
    evaluateQuery(raw, o = {}) { refuseHubOnly(o.searchMode); return evaluateRaw(raw); },
    evaluateView,
    evaluateSavedSearch,
    smartSearchOf,
    smartSearches,
    collectionMembers,
    collectionCounts,
    smartCollectionItems,
  };
}

