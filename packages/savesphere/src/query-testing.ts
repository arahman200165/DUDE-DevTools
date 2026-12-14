import { createUuidv7Generator } from './ids.js';
import { toFtsQuery } from './fts-query.js';
import { evaluateQuery } from './query-eval.js';
import type { QueryDataset, QueryHost } from './query-eval.js';
import type { ComputedResult, QueryPropertyDef, SavesphereQuery } from './query-model.js';
import { compileQuerySql, compileTextRankSql, pageFromSqlRows } from './query-sql.js';
import type { SqlDialectContext, SqlPlan } from './query-sql.js';
import { validateQuery } from './query-validate.js';
import type { ItemPropertyValue } from './structure.js';

/**
 * Shared fixture of the SQL-versus-evaluator parity specs (32-SS5, Milestone 1011): a seeded, store-independent PLAN of rows (items of every kind, property values of every kind, tags, nested collections,
 * links, passages, inbox and trash), a deterministic random query generator over it and the computed-property host with its SQL twins. Each store's spec inserts the plan into its own migrated schema (the Hub,
 * the Device Agent replica, the Android replica) and runs the same queries through `compileQuerySql` and `evaluateQuery`. Test support only: nothing in the product imports it.
 */

export const PARITY_NOW = '2026-12-13T12:00:00.000Z';
const NOW_MS = Date.parse(PARITY_NOW);
const DAY = 86_400_000;
export const PARITY_KINDS = ['note', 'file', 'bookmark', 'canvas', 'task', 'journal', 'flashcard', 'person', 'event'] as const;
const WORDS = ['alpha', 'Beta', 'GAMMA', 'delta', '\u00c9psilon', '\u00c9COLE', 'zeta', 'eta', 'theta', 'iota', 'kappa', 'Lambda', 'mu', 'nu', 'xi', 'omicron', 'pi', 'rho', 'sigma', 'tau', 'under_score', '100%', 'back\\slash', 'a'];
export const PARITY_TAGS = ['red', 'green', 'blue', 'work', 'home', 'later', 'idea', 'urgent', 'ref', 'team', 'x', 'y'];
const STATUS = ['todo', 'doing', 'done', 'cancelled', 'later'];
const LABELS = ['l1', 'l2', 'l3', 'l4', 'l5', 'l6'];
export const PARITY_STAMP = '2026-12-13T00:00:00.000Z';

export function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface ParityItem {
  id: string; type: string; typeId: string | null; title: string; pinned: boolean; archived: boolean; needsReview: boolean; trashedAt: string | null; createdAt: string; updatedAt: string;
  inboxAt: string | null; snoozedUntil: string | null; tags: string[]; collectionIds: string[]; block: string | null;
}
export interface ParityValue { itemId: string; propertyId: string; name: string; kind: string; value: ItemPropertyValue }
export interface ParityPlan {
  itemIds: string[];
  collectionIds: string[];
  typeIds: string[];
  ownerTypes: Array<{ id: string; name: string }>;
  defs: QueryPropertyDef[];
  /** The defs as stored: `property_defs` columns. */
  rawDefs: Array<{ id: string; name: string; kind: string; config: string; position: number; typeId: string }>;
  prop: Record<string, string>;
  collections: Array<{ id: string; parentId: string | null; name: string; sort: number }>;
  tags: Array<{ id: string; name: string }>;
  items: ParityItem[];
  values: ParityValue[];
  links: Array<{ id: string; from: string; to: string | null; kind: string }>;
}

export interface ParityKit {
  plan: ParityPlan;
  /** The next random RAW query (pass it to `validateQuery` with `plan.defs`). */
  query(): Record<string, unknown>;
  reseed(seed: number): void;
  /** The computed-property host over a stored-value reader. */
  host(valueOf: (itemId: string, propertyId: string) => ItemPropertyValue | undefined): QueryHost;
  /** The SQL twin of each computed function; `itemId` is the dialect's items key column (`id` or `item_id`). The volatile property is listed on purpose: the compiler must ignore it. */
  materialized(itemId: string): Map<string, string>;
}

export function createParityKit(seedNumber: number, itemCount: number): ParityKit {
  let rand = mulberry32(seedNumber);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)] as T;
  const chance = (p: number): boolean => rand() < p;
  const int = (lo: number, hi: number): number => lo + Math.floor(rand() * (hi - lo + 1));
  const iso = (ms: number): string => new Date(ms).toISOString();
  const day = (offset: number): string => iso(NOW_MS + offset * DAY).slice(0, 10);
  let clock = Date.parse('2026-01-01T00:00:00.000Z');
  const nextId = createUuidv7Generator(() => (clock += 1), (n) => Uint8Array.from({ length: n }, () => Math.floor(rand() * 256)));

  const plan: ParityPlan = { itemIds: [], collectionIds: [], typeIds: [], ownerTypes: [], defs: [], rawDefs: [], prop: {}, collections: [], tags: [], items: [], values: [], links: [] };
  for (const name of ['Project', 'Area']) { const id = nextId(); plan.ownerTypes.push({ id, name }); plan.typeIds.push(id); }
  plan.typeIds.push(...PARITY_KINDS.map((kind) => `builtin:${kind}`));

  const options = (ids: string[]): string => JSON.stringify({ options: ids.map((id) => ({ id, name: id.toUpperCase(), color: null })) });
  const defsToMake: Array<[string, string, string]> = [
    ['notes', 'text', '{}'], ['estimate', 'number', '{}'], ['done', 'checkbox', '{}'], ['due', 'date', JSON.stringify({ includeTime: false, timeZone: 'utc' })],
    ['at', 'date', JSON.stringify({ includeTime: true, timeZone: 'utc' })], ['status', 'select', options(STATUS)], ['labels', 'multi-select', options(LABELS)], ['site', 'url', '{}'],
    ['related', 'relation', JSON.stringify({ targetTypeId: null })], ['dbl', 'formula', JSON.stringify({ source: 'x' })], ['loud', 'formula', JSON.stringify({ source: 'x' })],
    ['big', 'formula', JSON.stringify({ source: 'x' })], ['soon', 'formula', JSON.stringify({ source: 'x' })], ['rel2', 'rollup', JSON.stringify({ relationPropertyId: 'x', targetPropertyId: null, aggregate: 'count' })],
    ['vol', 'formula', JSON.stringify({ source: 'x' })],
  ];
  const resultTypes: Record<string, QueryPropertyDef['resultType']> = { dbl: 'number', loud: 'text', big: 'checkbox', soon: 'date', rel2: 'list', vol: 'number' };
  defsToMake.forEach(([name, kind, config], index) => {
    const id = nextId();
    plan.prop[name] = id;
    const def: QueryPropertyDef = { id, kind: kind as QueryPropertyDef['kind'], config: JSON.parse(config) as Record<string, unknown> };
    if (resultTypes[name] !== undefined) def.resultType = resultTypes[name];
    if (name === 'vol') def.volatile = true;
    plan.defs.push(def);
    plan.rawDefs.push({ id, name, kind, config, position: index, typeId: plan.ownerTypes[0]!.id });
  });

  for (let i = 0; i < 14; i++) {
    const parentId = i < 3 || chance(0.25) ? null : pick(plan.collections).id;
    const id = nextId();
    plan.collections.push({ id, parentId, name: `C${i}`, sort: i });
    plan.collectionIds.push(id);
  }
  for (const name of PARITY_TAGS) plan.tags.push({ id: nextId(), name });

  for (let i = 0; i < itemCount; i++) {
    const id = nextId();
    plan.itemIds.push(id);
    const owner = chance(0.25);
    const created = NOW_MS - int(0, 330) * DAY - int(0, DAY - 1);
    const updated = created + int(0, 40) * DAY + int(0, 999);
    const trashed = chance(0.1) ? iso(updated + 1000) : null;
    const inbox = trashed === null && chance(0.25) ? iso(created + 5) : null;
    plan.items.push({
      id, type: owner ? 'note' : pick(PARITY_KINDS), typeId: owner ? pick(plan.ownerTypes).id : null,
      title: chance(0.1) ? 'Same title' : `${pick(WORDS)} ${pick(WORDS)}${chance(0.3) ? ` ${int(1, 9)}` : ''}`,
      pinned: chance(0.15), archived: chance(0.15), needsReview: chance(0.1), trashedAt: trashed, createdAt: iso(created), updatedAt: iso(updated), inboxAt: inbox,
      snoozedUntil: inbox !== null && chance(0.5) ? iso(NOW_MS + int(-5, 5) * DAY + int(0, 999)) : null,
      tags: [...new Set(Array.from({ length: int(0, 3) }, () => pick(PARITY_TAGS)))],
      collectionIds: [...new Set(Array.from({ length: int(0, 2) }, () => pick(plan.collectionIds)))],
      block: chance(0.45) ? `${pick(WORDS)} ${pick(WORDS)} ${pick(WORDS)} ${chance(0.3) ? 'alpha alpha' : ''}` : null,
    });
  }
  const setValue = (itemId: string, name: string, kind: string, value: ItemPropertyValue): void => { plan.values.push({ itemId, propertyId: plan.prop[name]!, name, kind, value }); };
  for (const id of plan.itemIds) {
    if (chance(0.6)) setValue(id, 'notes', 'text', chance(0.1) ? '' : `${pick(WORDS)} ${pick(WORDS)}`);
    if (chance(0.6)) setValue(id, 'estimate', 'number', chance(0.5) ? int(-5, 120) : Math.round(rand() * 1000) / 10);
    if (chance(0.5)) setValue(id, 'done', 'checkbox', chance(0.5));
    if (chance(0.6)) setValue(id, 'due', 'date', day(int(-40, 40)));
    if (chance(0.5)) setValue(id, 'at', 'date', `${day(int(-40, 40))}T${String(int(0, 23)).padStart(2, '0')}:${String(int(0, 59)).padStart(2, '0')}:00.000Z`);
    if (chance(0.6)) setValue(id, 'status', 'select', pick(['todo', 'doing', 'done', 'cancelled', 'later', 'ghost']));
    if (chance(0.5)) setValue(id, 'labels', 'multi-select', [...new Set(Array.from({ length: int(1, 3) }, () => pick(LABELS)))]);
    if (chance(0.4)) setValue(id, 'site', 'url', `https://example.com/${pick(WORDS).toLowerCase()}`);
    if (chance(0.4)) setValue(id, 'related', 'relation', [...new Set(Array.from({ length: int(1, 3) }, () => pick(plan.itemIds)))]);
  }
  for (let i = 0; i < itemCount + Math.floor(itemCount / 6); i++) {
    const from = pick(plan.itemIds);
    plan.links.push({ id: nextId(), from, to: chance(0.1) ? null : chance(0.05) ? from : pick(plan.itemIds), kind: pick(['wikilink', 'related', 'property']) });
  }

  // ---- The random query generator ---------------------------------------------------------------------------------------------------------------------

  const textOps = ['contains', 'equals', 'not-equals', 'empty', 'not-empty'];
  const SUBSTRINGS = ['a', 'A', 'e', 'É', 'é', '%', '_', '\\', 'alpha', 'ALPHA', 'beta', 'lambda', '100', 'under', 'zzz', ' '];

  function genCondition(): Record<string, unknown> {
    const p = plan.prop;
    const field = pick(['property', 'property', 'property', 'property', 'tags', 'collections', 'date', 'type', 'links', 'inbox', 'flag']);
    switch (field) {
      case 'tags': {
        const op = pick(['has', 'has-any', 'has-all', 'empty']);
        return op === 'has' ? { field, op, value: pick(PARITY_TAGS) } : op === 'empty' ? { field, op } : { field, op, values: [pick(PARITY_TAGS), pick(PARITY_TAGS), pick(PARITY_TAGS)].slice(0, int(1, 3)) };
      }
      case 'collections': {
        const op = pick(['in', 'in-descendants', 'empty']);
        return op === 'empty' ? { field, op } : { field, op, values: [pick(plan.collectionIds), pick(plan.collectionIds)].slice(0, int(1, 2)) };
      }
      case 'date': return { field, dateField: pick(['created', 'updated', 'trashed']), ...genDateOperand() };
      case 'type': return pick([{ field, op: 'kind-is', values: [pick(PARITY_KINDS), pick(PARITY_KINDS)].slice(0, int(1, 2)) }, { field, op: 'type-is', values: [pick(plan.typeIds), pick(plan.typeIds)].slice(0, int(1, 2)) }]);
      case 'links': {
        const op = pick(['links-to', 'linked-from', 'has-backlink', 'no-backlink']);
        return op === 'links-to' || op === 'linked-from' ? { field, op, value: pick(plan.itemIds) } : { field, op };
      }
      case 'inbox': return { field, state: pick(['in-inbox', 'snoozed', 'not-in-inbox']) };
      case 'flag': return { field, flag: pick(['pinned', 'archived', 'trashed', 'needs-review']), value: chance(0.7) };
      default: break;
    }
    const name = pick(['notes', 'estimate', 'done', 'due', 'at', 'status', 'labels', 'site', 'related', 'dbl', 'loud', 'big', 'soon', 'rel2', 'vol', 'dbl', 'loud']);
    const propertyId = p[name]!;
    const base = { field: 'property', propertyId };
    switch (name) {
      case 'notes': case 'loud': case 'site': {
        const op = pick(name === 'site' ? ['contains', 'empty', 'not-empty'] : textOps);
        return op === 'empty' || op === 'not-empty' ? { ...base, op } : { ...base, op, value: op === 'contains' ? pick(SUBSTRINGS) : pick(['alpha', 'ALPHA!', 'alpha alpha', 'Beta delta', 'alpha!', 'x']) };
      }
      case 'estimate': case 'dbl': case 'vol': {
        const op = pick(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between', 'empty', 'not-empty']);
        if (op === 'empty' || op === 'not-empty') return { ...base, op };
        if (op === 'between') { const a = int(-5, 120); return { ...base, op, from: a, to: a + int(0, 60) }; }
        return { ...base, op, value: pick([0, 10, 50, 100, 2, 25.5, -3]) };
      }
      case 'done': case 'big': return { ...base, op: 'is', value: chance(0.5) };
      case 'due': case 'at': case 'soon': return { ...base, ...genDateOperand() };
      case 'status': {
        const op = pick(['is', 'is-not', 'any-of', 'empty', 'not-empty']);
        return op === 'empty' || op === 'not-empty' ? { ...base, op } : op === 'any-of' ? { ...base, op, values: [pick([...STATUS, 'ghost']), pick(STATUS)].slice(0, int(1, 2)) } : { ...base, op, value: pick([...STATUS, 'ghost']) };
      }
      case 'labels': {
        const op = pick(['has', 'has-any', 'has-all', 'empty', 'not-empty']);
        return op === 'empty' || op === 'not-empty' ? { ...base, op } : op === 'has' ? { ...base, op, value: pick(LABELS) } : { ...base, op, values: [pick(LABELS), pick(LABELS)].slice(0, int(1, 2)) };
      }
      case 'related': {
        const op = pick(['has', 'has-any', 'empty', 'not-empty']);
        return op === 'empty' || op === 'not-empty' ? { ...base, op } : op === 'has' ? { ...base, op, value: pick(plan.itemIds) } : { ...base, op, values: [pick(plan.itemIds), pick(plan.itemIds), pick(plan.itemIds)] };
      }
      default: return { ...base, op: pick(['empty', 'not-empty']) }; // rel2
    }
  }

  function genDateOperand(): Record<string, unknown> {
    const op = pick(['before', 'after', 'on', 'between', 'relative', 'relative', 'empty', 'not-empty']);
    switch (op) {
      case 'before': case 'after': case 'on': return { op, value: chance(0.5) ? day(int(-30, 30)) : `${day(int(-30, 30))}T10:00:00Z` };
      case 'between': { const a = int(-40, 20); return { op, from: day(a), to: day(a + int(0, 30)) }; }
      case 'relative': {
        const relative = pick(['today', 'this-week', 'this-month', 'next-days', 'past-days']);
        return relative === 'next-days' || relative === 'past-days' ? { op, relative, days: int(1, 60) } : { op, relative };
      }
      default: return { op };
    }
  }

  function genQuery(): Record<string, unknown> {
    const p = plan.prop;
    const q: Record<string, unknown> = { pageSize: int(4, 30) };
    const source = pick(['all', 'all', 'all', 'type', 'collection', 'notebook']);
    if (source === 'type') q.source = { kind: 'type', id: pick(plan.typeIds) };
    else if (source !== 'all') q.source = { kind: source, id: pick(plan.collectionIds) };
    if (chance(0.3)) q.text = pick(['alpha', 'alp', 'beta delta', '"alpha alpha"', 'ÉCOLE', 'école', '!!!', 'Lambda mu', 'same title', 'zeta OR eta', 'a']);
    if (chance(0.8)) {
      q.filters = Array.from({ length: int(1, 3) }, () => ({ mode: pick(['and', 'or']), conditions: Array.from({ length: int(1, 3) }, genCondition) }));
    }
    if (chance(0.8)) {
      const sorts: Array<Record<string, unknown>> = [];
      for (let i = 0; i < int(1, 3); i++) {
        const by = pick(['title', 'created', 'updated', 'property', 'property', 'property', 'relevance']);
        const dir = pick(['asc', 'desc']);
        if (by === 'relevance') { if (q.text !== undefined) sorts.push({ by, dir }); } else if (by === 'property') sorts.push({ by, propertyId: p[pick(['notes', 'estimate', 'done', 'due', 'at', 'status', 'site', 'dbl', 'loud', 'big', 'soon', 'vol'])]!, dir });
        else sorts.push({ by, dir });
      }
      q.sorts = sorts;
    }
    if (chance(0.3)) {
      const name = pick(['status', 'done', 'due', 'at', 'related']);
      q.group = name === 'due' || name === 'at' ? { propertyId: p[name], bucket: pick(['day', 'week', 'month', 'year']) } : { propertyId: p[name] };
    }
    if (chance(0.3)) q.visibleProperties = [p.dbl, p.loud];
    return q;
  }


  const NUMERIC = (v: unknown): number | null => (typeof v === 'number' ? v : null);
  return {
    plan,
    query: genQuery,
    reseed: (next) => { rand = mulberry32(next); },
    host: (valueOf): QueryHost => {
      const p = plan.prop;
      const get = (itemId: string, name: string): ItemPropertyValue | undefined => valueOf(itemId, p[name]!);
      return {
        now: PARITY_NOW,
        computedValue(itemId, propertyId): ComputedResult {
          const ok = (value: null | number | string | boolean | readonly string[]): ComputedResult => ({ ok: true, value });
          switch (propertyId) {
            case p.dbl: { const e = NUMERIC(get(itemId, 'estimate')); return ok(e === null ? null : e * 2); }
            case p.loud: { const t = get(itemId, 'notes'); return ok(typeof t === 'string' ? `${t}!` : null); }
            case p.big: { const e = NUMERIC(get(itemId, 'estimate')); return ok(e === null ? null : e > 50); }
            case p.soon: { const d = get(itemId, 'due'); return ok(typeof d === 'string' ? d : null); }
            case p.rel2: { const r = get(itemId, 'related'); return ok(Array.isArray(r) ? r : null); }
            case p.vol: return ok(NUMERIC(get(itemId, 'estimate')));
            default: return { ok: false, code: 'unknown' };
          }
        },
      };
    },
    materialized: (itemId): Map<string, string> => {
      const p = plan.prop;
      const sel = (name: string, expr: string): string => `SELECT ${expr} FROM item_properties p WHERE p.item_id = i.${itemId} AND p.property_id = '${p[name]!}'`;
      return new Map([
        [p.dbl!, sel('estimate', 'p.value_number * 2')], [p.loud!, sel('notes', "p.value_text || '!'")], [p.big!, sel('estimate', 'p.value_number > 50')], [p.soon!, sel('due', 'p.value_date')],
        [p.rel2!, sel('related', 'p.value_json')], [p.vol!, sel('estimate', 'p.value_number')],
      ]);
    },
  };
}

// ---- A runner for the stores that read their dataset from the plan ------------------------------------------------------------------------------------

/** The oracle dataset straight from the plan: what the store was seeded with. `restrictTo` keeps only the candidates of a scan; `scores` feeds the relevance of the query's text. */
export function planDataset(plan: ParityPlan, restrictTo: ReadonlySet<string> | null, scores: ReadonlyMap<string, number> | null): QueryDataset {
  const values = new Map(plan.values.map((v) => [`${v.itemId}\u0000${v.propertyId}`, v.value]));
  const live = new Map(plan.items.map((item) => [item.id, item.trashedAt === null]));
  return {
    items: plan.items.filter((item) => restrictTo === null || restrictTo.has(item.id)),
    collections: plan.collections.map((c) => ({ id: c.id, parentId: c.parentId })),
    links: plan.links.map((l) => ({ fromItemId: l.from, toItemId: l.to, fromLive: live.get(l.from) === true })),
    defs: plan.defs,
    valueOf: (itemId, propertyId) => values.get(`${itemId}\u0000${propertyId}`),
    textScores: () => scores,
  };
}

export interface ParityStore {
  dialect: SqlDialectContext;
  /** The dialect's items key column (`id` or `item_id`), for the materialized expressions. */
  itemKey: string;
  all(sql: string, params: ReadonlyArray<string | number>): Promise<Array<Record<string, unknown>>> | Array<Record<string, unknown>>;
}
export interface ParityStats { queries: number; pages: number; rows: number; nonEmpty: number; scan: number; sql: number }

/**
 * Runs `count` random queries through the compiled SQL of `store` and the in-memory evaluator over the plan, page by page (at most 12 pages each), and returns the first disagreement (the query, the page and
 * both answers) or null. `materialize: false` leaves computed properties unmaterialized, so those queries take the candidate-scan plan (SQL candidates, then the residual in memory).
 */
export async function runParityQueries(kit: ParityKit, store: ParityStore, options: { count: number; materialize: boolean }): Promise<{ mismatch: string | null; stats: ParityStats }> {
  const stats: ParityStats = { queries: 0, pages: 0, rows: 0, nonEmpty: 0, scan: 0, sql: 0 };
  const plan = kit.plan;
  const host = kit.host(planDataset(plan, null, null).valueOf);
  const materialized = options.materialize ? kit.materialized(store.itemKey) : undefined;
  const scoresFor = async (text: string): Promise<Map<string, number> | null> => {
    const match = text === '' ? null : toFtsQuery(text);
    if (match === null) return null;
    const rank = compileTextRankSql(match, store.dialect);
    const out = new Map<string, number>();
    for (const row of await store.all(rank.sql, rank.params)) out.set(String(row.item_id), Number(row.score));
    return out;
  };
  for (let n = 0; n < options.count; n++) {
    const raw = kit.query();
    const validated = validateQuery(raw, plan.defs);
    if (!validated.ok) return { mismatch: `the generated query was refused ${JSON.stringify(validated.issues)} ${JSON.stringify(raw)}`, stats };
    let query: SavesphereQuery = validated.query;
    stats.queries += 1;
    const scores = await scoresFor(query.text);
    const dataset = planDataset(plan, null, scores);
    for (let pageNo = 0; pageNo < 12; pageNo++) {
      const expected = evaluateQuery(query, dataset, host);
      if (!expected.ok) return { mismatch: `the evaluator refused ${JSON.stringify(expected.issues)}`, stats };
      const compiled = compileQuerySql(query, { dialect: store.dialect, now: PARITY_NOW, defs: plan.defs, ...(materialized === undefined ? {} : { materialized }) });
      if (!compiled.ok) return { mismatch: `the compiler refused ${JSON.stringify(compiled.issues)}`, stats };
      let actual: { ids: string[]; groups: unknown; nextCursor: string | null };
      if (compiled.plan === 'sql') {
        actual = pageFromSqlRows(compiled as SqlPlan, await store.all(compiled.sql, compiled.params));
        stats.sql += 1;
      } else {
        const rows = await store.all(compiled.sql, compiled.params);
        const ids = new Set(rows.map((row) => String(row.id)));
        const candidateScores = compiled.hasScore ? new Map(rows.map((row) => [String(row.id), Number(row.score)])) : null;
        const result = evaluateQuery(compiled.residual, planDataset(plan, ids, candidateScores), host, { preFiltered: true, identity: query });
        if (!result.ok) return { mismatch: `the residual was refused ${JSON.stringify(result.issues)}`, stats };
        actual = { ids: result.rows.map((row) => row.id), groups: result.groups, nextCursor: result.nextCursor };
        stats.scan += 1;
      }
      const same = JSON.stringify(actual.ids) === JSON.stringify(expected.rows.map((row) => row.id)) && JSON.stringify(actual.groups) === JSON.stringify(expected.groups) && actual.nextCursor === expected.nextCursor;
      stats.pages += 1;
      stats.rows += expected.rows.length;
      if (expected.rows.length > 0) stats.nonEmpty += 1;
      if (!same) {
        return { mismatch: `query #${n} page ${pageNo} ${JSON.stringify(query)}\n SQL:       ${JSON.stringify(actual)}\n evaluator: ${JSON.stringify({ ids: expected.rows.map((row) => row.id), groups: expected.groups, nextCursor: expected.nextCursor })}`, stats };
      }
      if (expected.nextCursor === null) break;
      query = { ...query, cursor: expected.nextCursor };
    }
  }
  return { mismatch: null, stats };
}

/** The statements that seed the plan into a REPLICA schema (the Device Agent's and Android's share the column names): `items.item_id`, `item_collections`, `item_tags(item_id, name)`, `passages`. */
export function replicaSeedStatements(plan: ParityPlan): Array<{ sql: string; params: Array<string | number | null> }> {
  const out: Array<{ sql: string; params: Array<string | number | null> }> = [];
  const stamp = PARITY_STAMP;
  const add = (sql: string, ...params: Array<string | number | null>): void => { out.push({ sql, params }); };
  for (const type of plan.ownerTypes) add("INSERT INTO item_types(id, name, icon, base_kind, builtin, position, revision, created_at, updated_at) VALUES (?, ?, '', 'note', 0, 9, 1, ?, ?)", type.id, type.name, stamp, stamp);
  for (const def of plan.rawDefs) add('INSERT INTO property_defs(id, type_id, name, kind, config, builtin, position, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, 1, ?, ?)', def.id, def.typeId, def.name, def.kind, def.config, def.position, stamp, stamp);
  for (const c of plan.collections) add("INSERT INTO collections(collection_id, kind, name, parent_id, sort, revision, created_at, updated_at, trashed_at) VALUES (?, 'collection', ?, ?, ?, 1, ?, ?, NULL)", c.id, c.name, c.parentId, c.sort, stamp, stamp);
  for (const t of plan.tags) add('INSERT INTO tags(tag_id, name, created_at) VALUES (?, ?, ?)', t.id, t.name, stamp);
  for (const item of plan.items) {
    add(
      `INSERT INTO items(item_id, type, type_id, title, pinned, archived, needs_review, trashed_at, revision, created_at, updated_at, inbox_at, inbox_reason, snoozed_until)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
      item.id, item.type, item.typeId, item.title, item.pinned ? 1 : 0, item.archived ? 1 : 0, item.needsReview ? 1 : 0, item.trashedAt, item.createdAt, item.updatedAt, item.inboxAt, item.inboxAt === null ? null : 'capture', item.snoozedUntil,
    );
    for (const tag of item.tags) add('INSERT INTO item_tags(item_id, name) VALUES (?, ?)', item.id, tag);
    for (const coll of item.collectionIds) add('INSERT INTO item_collections(item_id, collection_id) VALUES (?, ?)', item.id, coll);
    if (item.block !== null) add("INSERT INTO passages(item_id, block_id, kind, text) VALUES (?, 'b0', 'paragraph', ?)", item.id, item.block);
  }
  for (const v of plan.values) {
    const k = v.kind;
    add('INSERT INTO item_properties(item_id, property_id, value_text, value_number, value_bool, value_date, value_json, revision, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)',
      v.itemId, v.propertyId, k === 'text' || k === 'url' ? (v.value as string) : null, k === 'number' ? (v.value as number) : null, k === 'checkbox' ? ((v.value as boolean) ? 1 : 0) : null,
      k === 'date' ? (v.value as string) : null, k === 'select' || k === 'multi-select' || k === 'relation' ? JSON.stringify(v.value) : null, stamp);
  }
  for (const l of plan.links) add("INSERT INTO links(link_id, kind, source, from_item_id, to_item_id, target_text, created_at) VALUES (?, ?, 'manual', ?, ?, ?, ?)", l.id, l.kind, l.from, l.to, l.to === null ? 'ghost' : null, stamp);
  return out;
}
