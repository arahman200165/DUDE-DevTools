import { toFtsQuery } from './fts-query.js';
import { ITEM_BASE_KINDS } from './item.js';
import { QUERY_CANDIDATE_SCAN_MAX } from './limits.js';
import {
  decodeQueryCursor, encodeQueryCursor, isComputedDef, isQueryVolatile, propertyFamily, queryHash, queryMentionsTrash, resolveDayRange, addDays,
} from './query-model.js';
import type {
  DayRange, QueryCondition, QueryCursorKey, QueryFilterGroup, QueryGroupBucket, QueryIssue, QueryPropertyCondition, QueryPropertyDef, QueryScalarFamily, QuerySort, SavesphereQuery,
} from './query-model.js';
import { isBuiltinItemTypeId } from './structure.js';

/**
 * The SQL compiler (32-SS5, Milestone 1011, PD-246). ONE compiler for the three SQLite stores: the Hub's `savesphere.db`, the Device Agent replica and the Android replica. Their per-store differences (the
 * items table names its key `id` on the Hub and `item_id` on the replicas, membership is `collection_members` or `item_collections`, a tag is a row joined by `tag_id` or just a name, passages are
 * `doc_blocks` or `passages`) are DATA in a `SqlDialectContext`, never a fork of the logic.
 *
 * Safety: every value, including every property, type, collection and item ID, is a BOUND parameter (`?`, in text order, the existing style). The only text that enters the SQL is the dialect's identifiers,
 * fixed literals and the host-supplied `materialized` expressions, which come from the host's own code, never from the query. A hostile string in a query ends up in `params` and nowhere else.
 *
 * Plans (PD-245, PD-246): a query whose filters and sorts are all stored properties or item fields (or computed properties the host materialized) is `plan: 'sql'`, one statement that filters, sorts,
 * groups and keyset-pages. A filter or sort over a computed property that is NOT materialized (and every volatile one) cannot be done in SQL: the plan is `candidate-scan`: the SQL selects up to
 * `candidateLimit` candidate item IDs by every other condition (and the relevance score when the query has text), and `residual` is the rest of the query (the unresolved groups, every sort, the group and the
 * paging), to be evaluated in memory with `evaluateQuery(residual, dataset, host, { preFiltered: true, identity: query })` over the candidates and the formula engine.
 */

import { startOfZonedDay, todayOf } from './query-zone.js';

export interface SqlDialectContext {
  readonly name: string;
  readonly items: { readonly table: string; readonly id: string; readonly rowid: string };
  readonly collections: { readonly table: string; readonly id: string; readonly parentId: string };
  readonly membership: { readonly table: string; readonly itemId: string; readonly collectionId: string };
  /** A tag on the Hub is a row of `tags` joined by `tag_id`; on a replica `item_tags` holds the name itself. */
  readonly tags:
    | { readonly via: 'tag-id'; readonly itemTags: string; readonly itemId: string; readonly tagId: string; readonly tagsTable: string; readonly tagsId: string; readonly name: string }
    | { readonly via: 'name'; readonly itemTags: string; readonly itemId: string; readonly name: string };
  readonly links: { readonly table: string; readonly fromItem: string; readonly toItem: string };
  /** The body passages and their FTS5 index; `pk` is the column the FTS rowid equals. */
  readonly passages: { readonly table: string; readonly itemId: string; readonly pk: string; readonly fts: string };
  /** The FTS5 index of titles (its rowid is `items.<rowid>`). */
  readonly titleFts: string;
  /** The relevance multiplier of a title hit (the search's `SEARCH_TITLE_BOOST`). */
  readonly titleBoost: number;
}

/** `apps/hub` `savesphere.db`. */
export const HUB_SQL_DIALECT: SqlDialectContext = {
  name: 'hub',
  items: { table: 'items', id: 'id', rowid: 'rowid' },
  collections: { table: 'collections', id: 'id', parentId: 'parent_id' },
  membership: { table: 'collection_members', itemId: 'item_id', collectionId: 'collection_id' },
  tags: { via: 'tag-id', itemTags: 'item_tags', itemId: 'item_id', tagId: 'tag_id', tagsTable: 'tags', tagsId: 'id', name: 'name' },
  links: { table: 'links', fromItem: 'from_item_id', toItem: 'to_item_id' },
  passages: { table: 'doc_blocks', itemId: 'item_id', pk: 'rowid', fts: 'doc_blocks_fts' },
  titleFts: 'items_fts',
  titleBoost: 2,
};

/** The Device Agent replica and the Android replica (the same column names). */
export const REPLICA_SQL_DIALECT: SqlDialectContext = {
  name: 'replica',
  items: { table: 'items', id: 'item_id', rowid: 'rid' },
  collections: { table: 'collections', id: 'collection_id', parentId: 'parent_id' },
  membership: { table: 'item_collections', itemId: 'item_id', collectionId: 'collection_id' },
  tags: { via: 'name', itemTags: 'item_tags', itemId: 'item_id', name: 'name' },
  links: { table: 'links', fromItem: 'from_item_id', toItem: 'to_item_id' },
  passages: { table: 'passages', itemId: 'item_id', pk: 'id', fts: 'passages_fts' },
  titleFts: 'items_fts',
  titleBoost: 2,
};

export interface QuerySqlContext {
  dialect: SqlDialectContext;
  /** The clock, an ISO-8601 UTC instant: relative dates and inbox states resolve against it. */
  now: string;
  defs: readonly QueryPropertyDef[];
  /**
   * Computed properties the store materializes (PD-245: deterministic ones a saved view filters or sorts on): property ID to a scalar SQL expression over the items alias `i` (for instance a subselect of the
   * materialized column). The expression must yield a number, text, 0/1 or an ISO date by the property's result type (a list: JSON text). A volatile property is never used even when listed.
   */
  materialized?: ReadonlyMap<string, string>;
}

type Param = string | number;
interface Frag { sql: string; params: Param[] }

const f = (sql: string, ...params: Param[]): Frag => ({ sql, params });
const joinFrags = (frags: readonly Frag[], separator: string): Frag => ({ sql: frags.map((x) => x.sql).join(separator), params: frags.flatMap((x) => x.params) });
const paren = (frag: Frag): Frag => ({ sql: `(${frag.sql})`, params: frag.params });
const marks = (n: number): string => Array.from({ length: n }, () => '?').join(', ');
const TRUE_FRAG: Frag = f('1 = 1');
const FALSE_FRAG: Frag = f('1 = 0');

export type SqlRow = Record<string, unknown>;

interface PlanBase {
  /** The statement's volatility: it depends on the clock or on a volatile computed property, so its result must not be cached. */
  volatile: boolean;
  /** The text of the statement (parameters are `?`, bound in `params` order). */
  sql: string;
  params: Param[];
}

export interface SqlPlan extends PlanBase {
  plan: 'sql';
  /** The statement returns `id`, then `gk` when `grouped`, then `k0`..`k<keyCount-1>`, `pageSize + 1` rows at most; `pageFromSqlRows` builds the page. */
  keyCount: number;
  grouped: boolean;
  pageSize: number;
  hash: string;
}

export interface CandidateScanPlan extends PlanBase {
  plan: 'candidate-scan';
  /** The statement returns `id` (and `score` when the query has text: the best BM25, lower is better) of at most `candidateLimit` candidates (it selects `candidateLimit + 1` so truncation is visible), ordered by id. */
  candidateLimit: number;
  hasScore: boolean;
  /** The rest of the query, for `evaluateQuery(residual, dataset, host, { preFiltered: true, identity: query })`. */
  residual: SavesphereQuery;
  /** Why the statement could not be the whole answer: the computed properties that were not materialized. */
  unresolved: string[];
}

export type CompiledQuery = SqlPlan | CandidateScanPlan;
export type QueryCompilation = ({ ok: true } & CompiledQuery) | { ok: false; issues: QueryIssue[] };

const issue = (code: QueryIssue['code'], path: string, message: string): QueryCompilation => ({ ok: false, issues: [{ code, path, message }] });

export function compileQuerySql(query: SavesphereQuery, ctx: QuerySqlContext): QueryCompilation {
  if (query.source.kind === 'saved-search') return issue('unexpanded-source', 'source', 'Expand the saved search with expandSavedSearch first.');
  const hash = queryHash(query);
  const cursor = query.cursor === null ? null : decodeQueryCursor(query.cursor);
  if (query.cursor !== null && (cursor === null || cursor.h !== hash)) return issue(cursor === null ? 'invalid-cursor' : 'cursor-mismatch', 'cursor', 'The cursor does not belong to this query.');

  const d = ctx.dialect;
  const defs = new Map(ctx.defs.map((def) => [def.id, def]));
  const id = `i.${d.items.id}`;
  const materializedExpr = (def: QueryPropertyDef): string | null => {
    const expr = ctx.materialized?.get(def.id);
    if (expr === undefined || def.volatile === true) return null;
    if (expr.includes(';') || expr.includes('--')) throw new Error('A materialized expression must be a single scalar expression.');
    return expr;
  };
  const needsScan = (propertyId: string): boolean => {
    const def = defs.get(propertyId);
    return def !== undefined && isComputedDef(def) && materializedExpr(def) === null;
  };

  /** The scalar SQL value of a property of the row `i`, by family. */
  const scalar = (def: QueryPropertyDef, family: QueryScalarFamily): Frag => {
    const materialized = isComputedDef(def) ? materializedExpr(def) : null;
    if (materialized !== null) return family === 'checkbox' ? f(`COALESCE((${materialized}), 0)`) : f(`(${materialized})`);
    const column = family === 'number' ? 'value_number' : family === 'checkbox' ? 'value_bool' : family === 'date' ? 'value_date' : family === 'select' ? "json_extract(p.value_json, '$')" : family === 'relation' ? "json_extract(p.value_json, '$[0]')" : 'value_text';
    const select = f(`(SELECT ${column.startsWith('json_') ? column : `p.${column}`} FROM item_properties p WHERE p.item_id = ${id} AND p.property_id = ?)`, def.id);
    return family === 'checkbox' ? f(`COALESCE(${select.sql}, 0)`, ...select.params) : select;
  };

  /** EXISTS over the elements of a list value (a multi-select, a relation) matching `test` (a fragment over `j.value`), or the list's emptiness. */
  const listExists = (def: QueryPropertyDef, test: Frag | null): Frag => {
    const materialized = isComputedDef(def) ? materializedExpr(def) : null;
    if (materialized !== null) return test === null ? f(`COALESCE(json_array_length((${materialized})), 0) > 0`) : f('1 = 0');
    if (test === null) return f(`EXISTS (SELECT 1 FROM item_properties p WHERE p.item_id = ${id} AND p.property_id = ? AND json_array_length(p.value_json) > 0)`, def.id);
    return { sql: `EXISTS (SELECT 1 FROM item_properties p, json_each(p.value_json) j WHERE p.item_id = ${id} AND p.property_id = ? AND ${test.sql})`, params: [def.id, ...test.params] };
  };

  const likeOf = (needle: string): string => `%${needle.replace(/[\\%_]/g, '\\$&')}%`;

  const property = (c: QueryPropertyCondition): Frag => {
    const def = defs.get(c.propertyId);
    const family = def === undefined ? null : propertyFamily(def);
    if (def === undefined || family === null) return FALSE_FRAG;
    if (family === 'multi-select' || family === 'relation' || family === 'list') {
      const materialized = isComputedDef(def) ? materializedExpr(def) : null;
      if (family === 'list' || materialized !== null) {
        const nonEmpty = listExists(def, null);
        return c.op === 'empty' ? f(`NOT (${nonEmpty.sql})`, ...nonEmpty.params) : nonEmpty;
      }
      switch (c.op) {
        case 'empty': { const x = listExists(def, null); return f(`NOT ${x.sql}`, ...x.params); }
        case 'not-empty': return listExists(def, null);
        case 'has': return listExists(def, f('j.value = ?', c.value as string));
        case 'has-any': return listExists(def, f(`j.value IN (${marks((c.values as string[]).length)})`, ...(c.values as string[])));
        default: return joinFrags((c.values as string[]).map((value) => listExists(def, f('j.value = ?', value))), ' AND ');
      }
    }
    const x = scalar(def, family);
    const withX = (sql: string, ...more: Param[]): Frag => {
      // `x` may appear more than once in `sql` (`{x}`): its parameters repeat with it.
      const pieces = sql.split('{x}');
      let out = '';
      const params: Param[] = [];
      let moreAt = 0;
      pieces.forEach((piece, index) => {
        out += piece;
        // each placeholder `?` in `piece` consumes one of `more`, in order, before the next `{x}` contributes its own parameters
        const used = (piece.match(/\?/g) ?? []).length;
        params.push(...more.slice(moreAt, moreAt + used));
        moreAt += used;
        if (index < pieces.length - 1) { out += x.sql; params.push(...x.params); }
      });
      return f(out, ...params);
    };
    switch (c.op) {
      case 'empty': return family === 'text' || family === 'url' ? withX("COALESCE({x}, '') = ''") : withX('{x} IS NULL');
      case 'not-empty': return family === 'text' || family === 'url' ? withX("COALESCE({x}, '') <> ''") : withX('{x} IS NOT NULL');
      default:
    }
    switch (family) {
      case 'text': case 'url':
        if (c.op === 'contains') return withX("{x} LIKE ? ESCAPE '\\'", likeOf(String(c.value)));
        if (c.op === 'equals') return withX('{x} = ? COLLATE NOCASE', String(c.value));
        return withX('({x} IS NULL OR {x} <> ? COLLATE NOCASE)', String(c.value));
      case 'number':
        switch (c.op) {
          case 'eq': return withX('{x} = ?', c.value as number);
          case 'neq': return withX('({x} IS NULL OR {x} <> ?)', c.value as number);
          case 'gt': return withX('{x} > ?', c.value as number);
          case 'gte': return withX('{x} >= ?', c.value as number);
          case 'lt': return withX('{x} < ?', c.value as number);
          case 'lte': return withX('{x} <= ?', c.value as number);
          default: return withX('{x} BETWEEN ? AND ?', c.from as number, c.to as number);
        }
      case 'checkbox': return withX('{x} = ?', c.value === true ? 1 : 0);
      case 'date': {
        const range = resolveDayRange(c as never, todayOf(ctx.now, query.timeZone));
        return range === null ? FALSE_FRAG : withDate(x, range);
      }
      case 'select':
        if (c.op === 'is') return withX('{x} = ?', c.value as string);
        if (c.op === 'is-not') return withX('({x} IS NULL OR {x} <> ?)', c.value as string);
        return withX(`{x} IN (${marks((c.values as string[]).length)})`, ...(c.values as string[]));
      default: return FALSE_FRAG;
    }
  };
  /** A day-range test over a scalar fragment (its parameters repeat with each use). */
  const withDate = (x: Frag, range: DayRange): Frag => {
    const days: Frag[] = [];
    if (range.from !== null) days.push({ sql: `substr(${x.sql}, 1, 10) >= ?`, params: [...x.params, range.from] });
    if (range.to !== null) days.push({ sql: `substr(${x.sql}, 1, 10) <= ?`, params: [...x.params, range.to] });
    const byDay = joinFrags(days, ' AND ');
    if (query.timeZone === undefined) return byDay;
    // A calendar date is its own day; an instant is compared with the instants at which the zone's days start.
    const instants: Frag[] = [];
    if (range.from !== null) instants.push({ sql: `${x.sql} >= ?`, params: [...x.params, startOfZonedDay(range.from, query.timeZone)] });
    if (range.to !== null) instants.push({ sql: `${x.sql} < ?`, params: [...x.params, startOfZonedDay(addDays(range.to, 1), query.timeZone)] });
    const byInstant = joinFrags(instants, ' AND ');
    return { sql: `CASE WHEN length(${x.sql}) <= 10 THEN (${byDay.sql}) ELSE (${byInstant.sql}) END`, params: [...x.params, ...byDay.params, ...byInstant.params] };
  };
  const itemDate = (column: string, op: QueryCondition & { field: 'date' }): Frag => {
    if (op.op === 'empty') return f(`${column} IS NULL`);
    if (op.op === 'not-empty') return f(`${column} IS NOT NULL`);
    const range = resolveDayRange(op, todayOf(ctx.now, query.timeZone));
    return range === null ? FALSE_FRAG : withDate(f(column), range);
  };

  const tagMatch = (test: Frag): Frag => {
    const t = d.tags;
    if (t.via === 'tag-id') return { sql: `EXISTS (SELECT 1 FROM ${t.itemTags} it JOIN ${t.tagsTable} t ON t.${t.tagsId} = it.${t.tagId} WHERE it.${t.itemId} = ${id} AND ${test.sql.replace(/\{name\}/g, `t.${t.name}`)})`, params: test.params };
    return { sql: `EXISTS (SELECT 1 FROM ${t.itemTags} it WHERE it.${t.itemId} = ${id} AND ${test.sql.replace(/\{name\}/g, `it.${t.name}`)})`, params: test.params };
  };
  const membership = (values: readonly string[], descendants: boolean): Frag => {
    const m = d.membership;
    if (!descendants) return { sql: `EXISTS (SELECT 1 FROM ${m.table} m WHERE m.${m.itemId} = ${id} AND m.${m.collectionId} IN (${marks(values.length)}))`, params: [...values] };
    const c = d.collections;
    return {
      sql: `EXISTS (SELECT 1 FROM ${m.table} m WHERE m.${m.itemId} = ${id} AND m.${m.collectionId} IN (WITH RECURSIVE tree(id) AS (SELECT j.value FROM json_each(?) j UNION SELECT c.${c.id} FROM ${c.table} c JOIN tree t ON c.${c.parentId} = t.id) SELECT id FROM tree))`,
      params: [JSON.stringify(values)],
    };
  };
  const typeIs = (typeId: string): Frag => (isBuiltinItemTypeId(typeId) ? f(`(i.type = ? AND i.type_id IS NULL)`, typeId.slice('builtin:'.length)) : f('i.type_id = ?', typeId));

  const condition = (c: QueryCondition): Frag => {
    switch (c.field) {
      case 'property': return property(c);
      case 'tags':
        if (c.op === 'empty') return f(`NOT EXISTS (SELECT 1 FROM ${d.tags.itemTags} it WHERE it.${d.tags.itemId} = ${id})`);
        if (c.op === 'has') return tagMatch(f('{name} = ?', c.value as string));
        if (c.op === 'has-any') return tagMatch(f(`{name} IN (${marks((c.values as string[]).length)})`, ...(c.values as string[])));
        return joinFrags((c.values as string[]).map((value) => tagMatch(f('{name} = ?', value))), ' AND ');
      case 'collections': {
        if (c.op === 'empty') return f(`NOT EXISTS (SELECT 1 FROM ${d.membership.table} m WHERE m.${d.membership.itemId} = ${id})`);
        return membership(c.values as string[], c.op === 'in-descendants');
      }
      case 'date': return itemDate(c.dateField === 'created' ? 'i.created_at' : c.dateField === 'updated' ? 'i.updated_at' : 'i.trashed_at', c);
      case 'type':
        if (c.op === 'kind-is') return f(`i.type IN (${marks(c.values.length)})`, ...c.values);
        return paren(joinFrags(c.values.map(typeIs), ' OR '));
      case 'links': {
        const l = d.links;
        if (c.op === 'links-to') return f(`EXISTS (SELECT 1 FROM ${l.table} l WHERE l.${l.fromItem} = ${id} AND l.${l.toItem} = ?)`, c.value as string);
        if (c.op === 'linked-from') return f(`EXISTS (SELECT 1 FROM ${l.table} l WHERE l.${l.toItem} = ${id} AND l.${l.fromItem} = ?)`, c.value as string);
        const exists = `EXISTS (SELECT 1 FROM ${l.table} l JOIN ${d.items.table} s ON s.${d.items.id} = l.${l.fromItem} WHERE l.${l.toItem} = ${id} AND l.${l.fromItem} <> ${id} AND s.trashed_at IS NULL)`;
        return f(c.op === 'has-backlink' ? exists : `NOT ${exists}`);
      }
      case 'inbox':
        if (c.state === 'not-in-inbox') return f('i.inbox_at IS NULL');
        if (c.state === 'snoozed') return f('(i.inbox_at IS NOT NULL AND i.snoozed_until IS NOT NULL AND i.snoozed_until > ?)', ctx.now);
        return f('(i.inbox_at IS NOT NULL AND (i.snoozed_until IS NULL OR i.snoozed_until <= ?))', ctx.now);
      case 'flag': {
        if (c.flag === 'trashed') return f(c.value ? 'i.trashed_at IS NOT NULL' : 'i.trashed_at IS NULL');
        const column = c.flag === 'pinned' ? 'i.pinned' : c.flag === 'archived' ? 'i.archived' : 'i.needs_review';
        return f(`${column} = ?`, c.value ? 1 : 0);
      }
    }
  };

  const conditionNeedsScan = (c: QueryCondition): boolean => c.field === 'property' && needsScan(c.propertyId);
  const groupFrag = (group: QueryFilterGroup, conditions: readonly QueryCondition[]): Frag | null =>
    conditions.length === 0 ? null : paren(joinFrags(conditions.map(condition), group.mode === 'and' ? ' AND ' : ' OR '));

  const sqlGroups: Frag[] = [];
  const residualGroups: QueryFilterGroup[] = [];
  const unresolved = new Set<string>();
  for (const group of query.filters) {
    const scan = group.conditions.filter(conditionNeedsScan);
    for (const c of scan) if (c.field === 'property') unresolved.add(c.propertyId);
    if (scan.length === 0) { const frag = groupFrag(group, group.conditions); if (frag !== null) sqlGroups.push(frag); continue; }
    if (group.mode === 'or') { residualGroups.push(group); continue; }
    const rest = group.conditions.filter((c) => !conditionNeedsScan(c));
    const frag = groupFrag(group, rest);
    if (frag !== null) sqlGroups.push(frag);
    residualGroups.push({ mode: 'and', conditions: scan });
  }
  for (const sort of query.sorts) if (sort.by === 'property' && needsScan(sort.propertyId)) unresolved.add(sort.propertyId);
  const scanPlan = residualGroups.length > 0 || unresolved.size > 0;

  // ---- Shared: scope, source, text, the SQL-able groups ------------------------------------------------------------------------------------
  const preds: Frag[] = [f(`i.type IN (${ITEM_BASE_KINDS.map((kind) => `'${kind}'`).join(', ')})`)];
  if (!queryMentionsTrash(query)) preds.push(f('i.trashed_at IS NULL'));
  const src = query.source;
  if (src.kind === 'type' && src.id !== undefined) preds.push(typeIs(src.id));
  else if ((src.kind === 'notebook' || src.kind === 'collection') && src.id !== undefined) preds.push(membership([src.id], true));

  const match = query.text === '' ? null : toFtsQuery(query.text);
  const hasText = query.text !== '';
  const rankCte = match === null ? null : compileTextRankSql(match, d);
  if (hasText && match === null) preds.push(FALSE_FRAG);
  preds.push(...sqlGroups);

  const volatile = isQueryVolatile(query, defs);
  const from = rankCte === null ? `${d.items.table} i` : `${d.items.table} i JOIN text_rank r ON r.item_id = ${id}`;
  const withRank = rankCte === null ? null : f(`text_rank(item_id, score) AS (${rankCte.sql})`, ...rankCte.params);
  const where = joinFrags(preds, ' AND ');

  if (scanPlan) {
    const hasScore = rankCte !== null;
    const cte = withRank === null ? f('') : f(`WITH ${withRank.sql} `, ...withRank.params);
    const sql = `${cte.sql}SELECT ${id} AS id${hasScore ? ', r.score AS score' : ''} FROM ${from} WHERE ${where.sql} ORDER BY ${id} LIMIT ${QUERY_CANDIDATE_SCAN_MAX + 1}`;
    const keepText = query.sorts.some((sort) => sort.by === 'relevance');
    const residual: SavesphereQuery = { ...query, source: { kind: 'all' }, text: keepText ? query.text : '', filters: residualGroups };
    return { ok: true, plan: 'candidate-scan', sql, params: [...cte.params, ...where.params], candidateLimit: QUERY_CANDIDATE_SCAN_MAX, hasScore, residual, volatile, unresolved: [...unresolved].sort() };
  }

  // ---- The one-statement plan ------------------------------------------------------------------------------------------------------------
  interface Key { sql: Frag; collation: 'NOCASE' | 'BINARY' | null; dir: 'asc' | 'desc' }
  const keys: Key[] = [];
  let groupKey: Frag | null = null;
  const caseRank = (x: Frag, options: readonly string[]): Frag =>
    options.length === 0 ? f('NULL') : { sql: `CASE ${x.sql} ${options.map(() => 'WHEN ? THEN ?').join(' ')} ELSE NULL END`, params: [...x.params, ...options.flatMap((option, index) => [option, index])] };
  const optionsOf = (def: QueryPropertyDef): string[] => ((def.config as { options?: Array<{ id: string }> }).options ?? []).map((option) => option.id);
  if (query.group !== null) {
    const def = defs.get(query.group.propertyId);
    const family = def === undefined ? null : propertyFamily(def);
    if (def !== undefined && family !== null) {
      const x = scalar(def, family);
      switch (family) {
        case 'select':
          groupKey = x;
          keys.push({ sql: caseRank(x, optionsOf(def)), collation: null, dir: 'asc' }, { sql: x, collation: 'BINARY', dir: 'asc' });
          break;
        case 'checkbox':
          groupKey = f(`CASE WHEN ${x.sql} = 1 THEN 'true' ELSE 'false' END`, ...x.params);
          keys.push({ sql: f(`${x.sql}`, ...x.params), collation: null, dir: 'asc' });
          break;
        case 'date': {
          const day = `substr(${x.sql}, 1, 10)`;
          const bucket = query.group.bucket;
          groupKey = bucket === 'day' ? f(day, ...x.params) : bucket === 'week' ? f(`date(${day}, '-6 days', 'weekday 1')`, ...x.params) : bucket === 'month' ? f(`substr(${x.sql}, 1, 7)`, ...x.params) : f(`substr(${x.sql}, 1, 4)`, ...x.params);
          keys.push({ sql: groupKey, collation: 'BINARY', dir: 'asc' });
          break;
        }
        default: // relation: the first related item's ID
          groupKey = x;
          keys.push({ sql: x, collation: 'BINARY', dir: 'asc' });
      }
    }
  }
  for (const sort of query.sorts) keys.push(sortKeySql(sort));
  function sortKeySql(sort: QuerySort): Key {
    switch (sort.by) {
      case 'title': return { sql: f('i.title'), collation: 'NOCASE', dir: sort.dir };
      case 'created': return { sql: f('i.created_at'), collation: 'BINARY', dir: sort.dir };
      case 'updated': return { sql: f('i.updated_at'), collation: 'BINARY', dir: sort.dir };
      case 'relevance': return { sql: rankCte === null ? f('NULL') : f('-r.score'), collation: null, dir: sort.dir };
      default: {
        const def = defs.get(sort.propertyId) as QueryPropertyDef;
        const family = propertyFamily(def) as QueryScalarFamily;
        const x = scalar(def, family);
        if (family === 'number' || family === 'checkbox') return { sql: x, collation: null, dir: sort.dir };
        if (family === 'select') return { sql: caseRank(x, optionsOf(def)), collation: null, dir: sort.dir };
        if (family === 'date') return { sql: x, collation: 'BINARY', dir: sort.dir };
        return { sql: f(`NULLIF(${x.sql}, '')`, ...x.params), collation: 'NOCASE', dir: sort.dir };
      }
    }
  }

  const selectKeys = keys.map((key, index) => ({ sql: `${key.sql.sql} AS k${index}`, params: key.sql.params }));
  const selectList = joinFrags([f(`${id} AS id`), ...(groupKey === null ? [] : [{ sql: `${groupKey.sql} AS gk`, params: groupKey.params }]), ...selectKeys], ', ');
  const base = `base AS (SELECT ${selectList.sql} FROM ${from} WHERE ${where.sql})`;
  const baseParams = [...selectList.params, ...where.params];
  const collate = (key: Key): string => (key.collation === null ? '' : ` COLLATE ${key.collation}`);

  // Keyset: the rows strictly after the cursor in (k0.., id) order, empty keys last.
  let keyset: Frag | null = null;
  if (cursor !== null) {
    if (cursor.k.length !== keys.length) return issue('cursor-mismatch', 'cursor', 'The cursor does not belong to this query.');
    const branches: Frag[] = [];
    const equalities: Frag[] = [];
    keys.forEach((key, index) => {
      const value: QueryCursorKey = cursor.k[index] ?? null;
      if (value !== null) {
        const op = key.dir === 'asc' ? '>' : '<';
        branches.push(paren(joinFrags([...equalities, f(`(k${index} IS NULL OR k${index}${collate(key)} ${op} ?)`, value)], ' AND ')));
      }
      equalities.push(value === null ? f(`k${index} IS NULL`) : f(`k${index}${collate(key)} = ?`, value));
    });
    branches.push(paren(joinFrags([...equalities, f('id > ?', cursor.id)], ' AND ')));
    keyset = paren(joinFrags(branches, ' OR '));
  }
  const order = [...keys.map((key, index) => `(k${index} IS NULL), k${index}${collate(key)} ${key.dir.toUpperCase()}`), 'id'].join(', ');
  const columns = ['id', ...(groupKey === null ? [] : ['gk']), ...keys.map((_, index) => `k${index}`)].join(', ');
  const cte = withRank === null ? { sql: 'WITH ', params: [] as Param[] } : { sql: `WITH ${withRank.sql}, `, params: withRank.params };
  const sql = `${cte.sql}${base} SELECT ${columns} FROM base${keyset === null ? '' : ` WHERE ${keyset.sql}`} ORDER BY ${order} LIMIT ?`;
  const params = [...cte.params, ...baseParams, ...(keyset?.params ?? []), query.pageSize + 1];
  return { ok: true, plan: 'sql', sql, params, volatile, keyCount: keys.length, grouped: groupKey !== null, pageSize: query.pageSize, hash };
}

/**
 * The relevance statement of a sanitized full-text `match` (the output of `toFtsQuery`): one row `(item_id, score)` per item that a title or any passage matches, `score` the BEST (lowest) BM25, a title
 * hit multiplied by the dialect's boost. `compileQuerySql` embeds it as the `text_rank` CTE; a host can run it on its own to feed `QueryDataset.textScores`. Never build `match` from raw input.
 */
export function compileTextRankSql(match: string, d: SqlDialectContext): Frag {
  const p = d.passages;
  return f(
    `SELECT item_id, MIN(score) AS score FROM (
      SELECT b.${p.itemId} AS item_id, bm25(${p.fts}) AS score FROM ${p.fts} JOIN ${p.table} b ON b.${p.pk} = ${p.fts}.rowid WHERE ${p.fts} MATCH ?
      UNION ALL
      SELECT t.${d.items.id} AS item_id, bm25(${d.titleFts}) * ${d.titleBoost} AS score FROM ${d.titleFts} JOIN ${d.items.table} t ON t.${d.items.rowid} = ${d.titleFts}.rowid WHERE ${d.titleFts} MATCH ?
    ) GROUP BY item_id`,
    match, match,
  );
}

/** The page of a `sql` plan from the rows its statement returned (at most `pageSize + 1`). */
export function pageFromSqlRows(plan: SqlPlan, rows: readonly SqlRow[]): { ids: string[]; groups: QueryGroupBucket[]; nextCursor: string | null } {
  const page = rows.slice(0, plan.pageSize);
  const last = page[page.length - 1];
  const ids = page.map((row) => String(row.id));
  const groups: QueryGroupBucket[] = [];
  if (plan.grouped) {
    for (const row of page) {
      const key = row.gk === null || row.gk === undefined ? null : String(row.gk);
      const tail = groups[groups.length - 1];
      if (tail !== undefined && tail.key === key) tail.itemIds.push(String(row.id));
      else groups.push({ key, itemIds: [String(row.id)] });
    }
  }
  let nextCursor: string | null = null;
  if (rows.length > plan.pageSize && last !== undefined) {
    const k: QueryCursorKey[] = [];
    for (let i = 0; i < plan.keyCount; i++) {
      const value = last[`k${i}`];
      k.push(value === null || value === undefined ? null : typeof value === 'number' ? value : typeof value === 'bigint' ? Number(value) : String(value));
    }
    nextCursor = encodeQueryCursor({ h: plan.hash, k, id: String(last.id) });
  }
  return { ids, groups, nextCursor };
}
