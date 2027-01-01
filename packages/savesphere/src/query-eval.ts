import { toFtsQuery } from './fts-query.js';
import { builtinItemTypeId } from './structure.js';
import type { ItemPropertyValue } from './structure.js';
import {
  compareBinary, compareNoCase, dateBucketOf, dayOf, decodeQueryCursor, encodeQueryCursor, foldAscii, isComputedDef, isQueryCandidateType, isQueryVolatile, propertyFamily, queryHash, queryMentionsTrash,
  resolveDayRange,
} from './query-model.js';
import { dayInZone, todayOf } from './query-zone.js';
import type {
  ComputedResult, ComputedScalar, DayRange, QueryCondition, QueryCursorKey, QueryGroupBucket, QueryIssue, QueryPropertyCondition, QueryPropertyDef, QueryRow, QueryScalarFamily, QuerySort, SavesphereQuery,
} from './query-model.js';

/**
 * The in-memory evaluator (32-SS5, Milestone 1011, PD-246): the web read cache, the residual of a candidate scan, and the oracle the SQL compiler is held to. It reads a PLAIN dataset interface, applies the
 * same semantics as `compileQuerySql` (see query-model.ts) and evaluates computed properties through `host.computedValue`, so the caller supplies the formula engine and its memo. It touches no host global.
 */

export interface QueryItem {
  id: string;
  /** The base kind. Anything that is not one of the nine (a vault type) is never a candidate. */
  type: string;
  /** The owner type row; null is the built-in type of `type`. */
  typeId: string | null;
  title: string;
  pinned: boolean;
  archived: boolean;
  needsReview: boolean;
  trashedAt: string | null;
  createdAt: string;
  updatedAt: string;
  inboxAt: string | null;
  snoozedUntil: string | null;
  /** Normalized tag names. */
  tags: readonly string[];
  /** The collections and notebooks the item is a member of. */
  collectionIds: readonly string[];
}

export interface QueryCollection { id: string; parentId: string | null }

/** A link row. `fromLive` is whether the item it starts from is not trashed (a backlink from the trash does not count). */
export interface QueryLink { fromItemId: string; toItemId: string | null; fromLive: boolean }

export interface QueryDataset {
  items: Iterable<QueryItem>;
  collections: Iterable<QueryCollection>;
  links: Iterable<QueryLink>;
  defs: readonly QueryPropertyDef[];
  /** The stored value of one property of one item, or undefined when it has none. */
  valueOf(itemId: string, propertyId: string): ItemPropertyValue | undefined;
  /**
   * The relevance of each item the sanitized full-text `match` (the output of `toFtsQuery`) hits in its title or any passage: the BEST (lowest) BM25 score, the title one multiplied by the title boost, exactly as
   * `compileTextRankSql` computes it. Null when the dataset has no full-text index (a query with text then matches nothing).
   */
  textScores(match: string): ReadonlyMap<string, number> | null;
}

export interface QueryHost {
  /** The clock, an ISO-8601 UTC instant. */
  now: string;
  computedValue(itemId: string, propertyId: string): ComputedResult;
}

export interface EvaluateOptions {
  /**
   * The dataset holds only the candidates a SQL candidate scan already selected (source, scope, text and the SQL-able conditions applied): the source, the implicit trash scope and the text filter are skipped
   * (the text is still used for the relevance sort). The query is the `residual` of `compileQuerySql`.
   */
  preFiltered?: boolean;
  /** The query a cursor is bound to and whose volatility is reported: the ORIGINAL query when `query` is the residual of a candidate scan. Defaults to `query`. */
  identity?: SavesphereQuery;
}

export type QueryEvaluation =
  | { ok: true; plan: 'memory'; rows: QueryRow[]; groups: QueryGroupBucket[]; nextCursor: string | null; volatile: boolean }
  | { ok: false; issues: QueryIssue[] };

type Scalar = string | number | boolean | null;
type KeyKind = 'nocase' | 'binary' | 'number';
interface KeyDef { kind: KeyKind; dir: 'asc' | 'desc' }

const SCOPE_TYPES_OK = (type: string): boolean => isQueryCandidateType(type);

export function evaluateQuery(query: SavesphereQuery, dataset: QueryDataset, host: QueryHost, options: EvaluateOptions = {}): QueryEvaluation {
  if (query.source.kind === 'saved-search') return { ok: false, issues: [{ code: 'unexpanded-source', path: 'source', message: 'Expand the saved search with expandSavedSearch first.' }] };
  const preFiltered = options.preFiltered === true;
  const defs = new Map(dataset.defs.map((def) => [def.id, def]));
  const identity = options.identity ?? query;
  const hash = queryHash(identity);
  const cursor = query.cursor === null ? null : decodeQueryCursor(query.cursor);
  if (query.cursor !== null && (cursor === null || cursor.h !== hash)) {
    return { ok: false, issues: [{ code: cursor === null ? 'invalid-cursor' : 'cursor-mismatch', path: 'cursor', message: 'The cursor does not belong to this query.' }] };
  }

  const items = [...dataset.items].filter((item) => SCOPE_TYPES_OK(item.type));
  const childrenOf = new Map<string, string[]>();
  for (const collection of dataset.collections) {
    if (collection.parentId === null) continue;
    const list = childrenOf.get(collection.parentId) ?? [];
    list.push(collection.id);
    childrenOf.set(collection.parentId, list);
  }
  const closure = (roots: readonly string[]): Set<string> => {
    const seen = new Set<string>(roots);
    const stack = [...roots];
    while (stack.length > 0) {
      for (const child of childrenOf.get(stack.pop() as string) ?? []) if (!seen.has(child)) { seen.add(child); stack.push(child); }
    }
    return seen;
  };
  const outgoing = new Map<string, Set<string>>();
  const liveBacklink = new Set<string>();
  for (const link of dataset.links) {
    if (link.toItemId === null) continue;
    const set = outgoing.get(link.fromItemId) ?? new Set<string>();
    set.add(link.toItemId);
    outgoing.set(link.fromItemId, set);
    if (link.fromLive && link.fromItemId !== link.toItemId) liveBacklink.add(link.toItemId);
  }

  const computedMemo = new Map<string, ComputedResult>();
  const computed = (itemId: string, propertyId: string): ComputedResult => {
    const key = `${itemId}\u0000${propertyId}`;
    let result = computedMemo.get(key);
    if (result === undefined) { result = host.computedValue(itemId, propertyId); computedMemo.set(key, result); }
    return result;
  };

  /** The typed value of a property of an item: the stored value or the computed one, coerced by family. */
  const valueOfProperty = (item: QueryItem, def: QueryPropertyDef, family: QueryScalarFamily): Scalar | readonly string[] | readonly ComputedScalar[] => {
    let raw: unknown;
    if (isComputedDef(def)) {
      const result = computed(item.id, def.id);
      raw = result.ok ? result.value : null;
    } else raw = dataset.valueOf(item.id, def.id);
    switch (family) {
      case 'text': case 'url': case 'date': case 'select': return typeof raw === 'string' ? raw : null;
      case 'number': return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
      case 'checkbox': return raw === true;
      case 'multi-select': case 'relation': return Array.isArray(raw) ? (raw as string[]) : [];
      case 'list': return Array.isArray(raw) ? (raw as ComputedScalar[]) : [];
    }
  };

  const dayMatches = (value: Scalar | readonly unknown[], range: DayRange): boolean => {
    if (typeof value !== 'string') return false;
    const day = query.timeZone === undefined ? dayOf(value) : dayInZone(value, query.timeZone);
    return (range.from === null || day >= range.from) && (range.to === null || day <= range.to);
  };

  const matchProperty = (c: QueryPropertyCondition, item: QueryItem): boolean => {
    const def = defs.get(c.propertyId);
    const family = def === undefined ? null : propertyFamily(def);
    if (def === undefined || family === null) return false;
    const v = valueOfProperty(item, def, family);
    switch (c.op) {
      case 'empty': return Array.isArray(v) ? v.length === 0 : v === null || v === '';
      case 'not-empty': return Array.isArray(v) ? v.length > 0 : !(v === null || v === '');
      default:
    }
    switch (family) {
      case 'text': case 'url': {
        const needle = foldAscii(String(c.value));
        if (c.op === 'contains') return typeof v === 'string' && foldAscii(v).includes(needle);
        if (c.op === 'equals') return typeof v === 'string' && foldAscii(v) === needle;
        return !(typeof v === 'string' && foldAscii(v) === needle);
      }
      case 'number': {
        const n = v as number | null;
        switch (c.op) {
          case 'eq': return n !== null && n === c.value;
          case 'neq': return n === null || n !== c.value;
          case 'gt': return n !== null && n > (c.value as number);
          case 'gte': return n !== null && n >= (c.value as number);
          case 'lt': return n !== null && n < (c.value as number);
          case 'lte': return n !== null && n <= (c.value as number);
          default: return n !== null && n >= (c.from as number) && n <= (c.to as number);
        }
      }
      case 'checkbox': return (v === true) === c.value;
      case 'date': {
        const range = resolveDayRange(c as never, todayOf(host.now, query.timeZone));
        return range !== null && dayMatches(v, range);
      }
      case 'select': {
        if (c.op === 'is') return v === c.value;
        if (c.op === 'is-not') return v !== c.value;
        return typeof v === 'string' && (c.values as string[]).includes(v);
      }
      case 'multi-select': case 'relation': {
        const list = v as readonly string[];
        if (c.op === 'has') return list.includes(c.value as string);
        if (c.op === 'has-any') return (c.values as string[]).some((x) => list.includes(x));
        return (c.values as string[]).every((x) => list.includes(x));
      }
      default: return false;
    }
  };

  const matchCondition = (c: QueryCondition, item: QueryItem): boolean => {
    switch (c.field) {
      case 'property': return matchProperty(c, item);
      case 'tags':
        if (c.op === 'empty') return item.tags.length === 0;
        if (c.op === 'has') return item.tags.includes(c.value as string);
        if (c.op === 'has-any') return (c.values as string[]).some((t) => item.tags.includes(t));
        return (c.values as string[]).every((t) => item.tags.includes(t));
      case 'collections': {
        if (c.op === 'empty') return item.collectionIds.length === 0;
        const wanted = c.op === 'in-descendants' ? closure(c.values as string[]) : new Set(c.values);
        return item.collectionIds.some((id) => wanted.has(id));
      }
      case 'date': {
        const value = c.dateField === 'created' ? item.createdAt : c.dateField === 'updated' ? item.updatedAt : item.trashedAt;
        if (c.op === 'empty') return value === null;
        if (c.op === 'not-empty') return value !== null;
        const range = resolveDayRange(c, todayOf(host.now, query.timeZone));
        return range !== null && dayMatches(value, range);
      }
      case 'type':
        return c.op === 'kind-is' ? c.values.includes(item.type) : c.values.includes(item.typeId ?? builtinItemTypeId(item.type as never));
      case 'links':
        if (c.op === 'has-backlink') return liveBacklink.has(item.id);
        if (c.op === 'no-backlink') return !liveBacklink.has(item.id);
        if (c.op === 'links-to') return outgoing.get(item.id)?.has(c.value as string) === true;
        return outgoing.get(c.value as string)?.has(item.id) === true;
      case 'inbox': {
        if (c.state === 'not-in-inbox') return item.inboxAt === null;
        if (item.inboxAt === null) return false;
        const snoozed = item.snoozedUntil !== null && item.snoozedUntil > host.now;
        return c.state === 'snoozed' ? snoozed : !snoozed;
      }
      case 'flag': {
        const state = c.flag === 'pinned' ? item.pinned : c.flag === 'archived' ? item.archived : c.flag === 'trashed' ? item.trashedAt !== null : item.needsReview;
        return state === c.value;
      }
    }
  };

  // ---- Candidates ---------------------------------------------------------------------------------------------------------------------------
  let scores: ReadonlyMap<string, number> | null = null;
  let textMatches = true;
  const needsText = query.text !== '';
  if (needsText && (!preFiltered || query.sorts.some((sort) => sort.by === 'relevance'))) {
    const match = toFtsQuery(query.text);
    if (match === null) textMatches = false;
    else {
      scores = dataset.textScores(match);
      if (scores === null) textMatches = false;
    }
  }

  const live = !queryMentionsTrash(query);
  let candidates = items;
  if (!preFiltered) {
    if (!textMatches) candidates = [];
    else {
      let sourceTest: ((item: QueryItem) => boolean) | null = null;
      const src = query.source;
      if (src.kind === 'type' && src.id !== undefined) {
        const id = src.id;
        sourceTest = (item) => (item.typeId ?? builtinItemTypeId(item.type as never)) === id;
      } else if ((src.kind === 'notebook' || src.kind === 'collection') && src.id !== undefined) {
        const wanted = closure([src.id]);
        sourceTest = (item) => item.collectionIds.some((id) => wanted.has(id));
      }
      candidates = items.filter((item) => (!live || item.trashedAt === null) && (sourceTest === null || sourceTest(item)) && (!needsText || scores?.has(item.id) === true));
    }
  }
  candidates = candidates.filter((item) => query.filters.every((group) => (group.conditions.length === 0 ? true : group.mode === 'and' ? group.conditions.every((c) => matchCondition(c, item)) : group.conditions.some((c) => matchCondition(c, item)))));

  // ---- Keys ---------------------------------------------------------------------------------------------------------------------------------
  const keyDefs: KeyDef[] = [];
  const groupDef = query.group === null ? null : defs.get(query.group.propertyId);
  const groupFamily = groupDef === undefined || groupDef === null ? null : propertyFamily(groupDef);
  const keyFns: Array<(item: QueryItem) => QueryCursorKey> = [];
  const groupKeyOf = (item: QueryItem): string | null => {
    if (query.group === null || groupDef === undefined || groupDef === null || groupFamily === null) return null;
    const v = valueOfProperty(item, groupDef, groupFamily);
    switch (groupFamily) {
      case 'select': return typeof v === 'string' ? v : null;
      case 'checkbox': return v === true ? 'true' : 'false';
      case 'date': return typeof v === 'string' && query.group.bucket !== undefined ? dateBucketOf(v, query.group.bucket) : null;
      case 'relation': return Array.isArray(v) && v.length > 0 ? (v[0] as string) : null;
      default: return null;
    }
  };
  if (query.group !== null && groupDef !== undefined && groupDef !== null && groupFamily !== null) {
    const groupKey = groupKeyOf;
    switch (groupFamily) {
      case 'select': {
        const options = ((groupDef.config as { options?: Array<{ id: string }> }).options ?? []).map((o) => o.id);
        keyDefs.push({ kind: 'number', dir: 'asc' }, { kind: 'binary', dir: 'asc' });
        keyFns.push((item) => { const k = groupKey(item); const at = k === null ? -1 : options.indexOf(k); return at < 0 ? null : at; }, (item) => groupKey(item));
        break;
      }
      case 'checkbox':
        keyDefs.push({ kind: 'number', dir: 'asc' });
        keyFns.push((item) => (groupKey(item) === 'true' ? 1 : 0));
        break;
      case 'date':
        keyDefs.push({ kind: 'binary', dir: 'asc' });
        keyFns.push((item) => groupKey(item));
        break;
      default: // relation: the first related item's ID
        keyDefs.push({ kind: 'binary', dir: 'asc' });
        keyFns.push((item) => groupKey(item));
    }
  }
  for (const sort of query.sorts) {
    const { def, fn } = sortKey(sort, defs, valueOfProperty, scores);
    keyDefs.push(def);
    keyFns.push(fn);
  }

  const rowsWithKeys = candidates.map((item) => ({ item, keys: keyFns.map((fn) => fn(item)) }));
  const compareKeys = (a: QueryCursorKey[], aId: string, b: QueryCursorKey[], bId: string): number => {
    for (let i = 0; i < keyDefs.length; i++) {
      const x = a[i] ?? null;
      const y = b[i] ?? null;
      if (x === null && y === null) continue;
      if (x === null) return 1;
      if (y === null) return -1;
      const kind = keyDefs[i]!;
      const cmp = compareValues(x, y, kind.kind);
      if (cmp !== 0) return kind.dir === 'asc' ? cmp : -cmp;
    }
    return compareBinary(aId, bId);
  };
  rowsWithKeys.sort((a, b) => compareKeys(a.keys, a.item.id, b.keys, b.item.id));
  let ordered = rowsWithKeys;
  if (cursor !== null) {
    if (cursor.k.length !== keyDefs.length) return { ok: false, issues: [{ code: 'cursor-mismatch', path: 'cursor', message: 'The cursor does not belong to this query.' }] };
    ordered = rowsWithKeys.filter((row) => compareKeys(row.keys, row.item.id, cursor.k, cursor.id) > 0);
  }
  const page = ordered.slice(0, query.pageSize);
  const more = ordered.length > query.pageSize;
  const last = page[page.length - 1];
  const nextCursor = more && last !== undefined ? encodeQueryCursor({ h: hash, k: last.keys, id: last.item.id }) : null;

  const visibleComputed = query.visibleProperties.filter((id) => { const def = defs.get(id); return def !== undefined && isComputedDef(def); });
  const rows: QueryRow[] = page.map((row) => {
    if (visibleComputed.length === 0) return { id: row.item.id };
    const values: Record<string, ComputedResult> = {};
    for (const id of visibleComputed) values[id] = computed(row.item.id, id);
    return { id: row.item.id, computed: values };
  });

  const groups: QueryGroupBucket[] = [];
  if (query.group !== null) {
    for (const row of page) {
      const key = groupKeyOf(row.item);
      const tail = groups[groups.length - 1];
      if (tail !== undefined && tail.key === key) tail.itemIds.push(row.item.id);
      else groups.push({ key, itemIds: [row.item.id] });
    }
  }
  return { ok: true, plan: 'memory', rows, groups, nextCursor, volatile: isQueryVolatile(identity, defs) };
}

function compareValues(x: QueryCursorKey, y: QueryCursorKey, kind: KeyKind): number {
  if (typeof x === 'number' && typeof y === 'number') return x < y ? -1 : x > y ? 1 : 0;
  if (typeof x === 'number') return -1; // SQLite orders a number before text
  if (typeof y === 'number') return 1;
  return kind === 'nocase' ? compareNoCase(x as string, y as string) : compareBinary(x as string, y as string);
}

/** The order key of one sort: the same definitions as `compileQuerySql` (see its `sortKeySql`). */
function sortKey(
  sort: QuerySort,
  defs: ReadonlyMap<string, QueryPropertyDef>,
  valueOfProperty: (item: QueryItem, def: QueryPropertyDef, family: QueryScalarFamily) => Scalar | readonly unknown[],
  scores: ReadonlyMap<string, number> | null,
): { def: KeyDef; fn: (item: QueryItem) => QueryCursorKey } {
  const dir = sort.dir;
  switch (sort.by) {
    case 'title': return { def: { kind: 'nocase', dir }, fn: (item) => item.title };
    case 'created': return { def: { kind: 'binary', dir }, fn: (item) => item.createdAt };
    case 'updated': return { def: { kind: 'binary', dir }, fn: (item) => item.updatedAt };
    case 'relevance': return { def: { kind: 'number', dir }, fn: (item) => { const s = scores?.get(item.id); return s === undefined ? null : -s; } };
    default: {
      const def = defs.get(sort.propertyId);
      const family = def === undefined ? null : propertyFamily(def);
      if (def === undefined || family === null) return { def: { kind: 'binary', dir }, fn: () => null };
      switch (family) {
        case 'number': return { def: { kind: 'number', dir }, fn: (item) => valueOfProperty(item, def, family) as number | null };
        case 'checkbox': return { def: { kind: 'number', dir }, fn: (item) => (valueOfProperty(item, def, family) === true ? 1 : 0) };
        case 'select': {
          const options = ((def.config as { options?: Array<{ id: string }> }).options ?? []).map((o) => o.id);
          return { def: { kind: 'number', dir }, fn: (item) => { const v = valueOfProperty(item, def, family); const at = typeof v === 'string' ? options.indexOf(v) : -1; return at < 0 ? null : at; } };
        }
        case 'date': return { def: { kind: 'binary', dir }, fn: (item) => { const v = valueOfProperty(item, def, family); return typeof v === 'string' ? v : null; } };
        default: return { def: { kind: 'nocase', dir }, fn: (item) => { const v = valueOfProperty(item, def, family); return typeof v === 'string' && v !== '' ? v : null; } };
      }
    }
  }
}
