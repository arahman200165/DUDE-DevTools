import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { REPLICA_SQL_DIALECT, compileTextRankSql, evaluateQuery, itemTypeRowId, toFtsQuery, toFormulaTypeDefs, validateQuery } from '@dude-devtools/savesphere';
import type { ComputedResult, QueryDataset, QueryHost, SavesphereQuery } from '@dude-devtools/savesphere';
import { mulberry32 } from '@dude-devtools/savesphere/query-testing';
import { VIEWS_NOW, createViewsPlan, viewsSeedStatements } from '@dude-devtools/savesphere/views-testing';
import type { ViewsPlan } from '@dude-devtools/savesphere/views-testing';
import { compileSchema, createMemo, evaluateProperty } from '@dude-devtools/savesphere-formula';
import type { CompiledProperty, FormulaHost } from '@dude-devtools/savesphere-formula';
import { migrateMobileDatabase } from '../storage/migrations';
import type { SqlConnection, SqlDatabase, SqlValue } from '../storage/sql';
import { toComputedResult } from './computed';
import { createMobileReplica } from './replica';
import type { MobileReplica } from './replica';
import { ReplicaHubOnlyError, ReplicaQueryError } from './types';
import type { ReplicaQueryResult } from './types';

/**
 * Views, saved searches and smart collections on the Android replica (32-SS5, Milestone 1013, PD-245, PD-246) over the async SQLite port and a seeded plan with REAL formulas and rollups: plain property
 * filters and sorts, group by, a computed filter through the candidate scan (the formula engine runs in the app's JavaScript runtime over PRELOADED values), a volatile `today()` property, cursor paging through
 * both plans, full text, the hub-only refusal, smart collections and their 5,000 cap, the vault, an in-memory oracle that touches no SQLite, and the 50,000-item budget.
 */

class NodeSql implements SqlDatabase {
  readonly db = new DatabaseSync(':memory:');
  private queue = Promise.resolve();
  async exec(sql: string): Promise<void> { this.db.exec(sql); }
  async run(sql: string, ...values: SqlValue[]): Promise<void> { this.db.prepare(sql).run(...values); }
  async all<T>(sql: string, ...values: SqlValue[]): Promise<T[]> { return this.db.prepare(sql).all(...values) as T[]; }
  async first<T>(sql: string, ...values: SqlValue[]): Promise<T | null> { return (this.db.prepare(sql).get(...values) as T | undefined) ?? null; }
  async exclusive<T>(work: (tx: SqlConnection) => Promise<T>): Promise<T> {
    const previous = this.queue; let release!: () => void; this.queue = new Promise(resolve => { release = resolve; }); await previous;
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = await work(this); this.db.exec('COMMIT'); return result; } catch (error) { this.db.exec('ROLLBACK'); throw error; } finally { release(); }
  }
  async close(): Promise<void> { this.db.close(); }
}

let clock = Date.parse(VIEWS_NOW);
const opened: NodeSql[] = [];
afterEach(async () => { for (const db of opened.splice(0)) { try { await db.close(); } catch { /* closed */ } } clock = Date.parse(VIEWS_NOW); });

function seed(db: NodeSql, plan: ViewsPlan): void {
  const cache = new Map<string, ReturnType<DatabaseSync['prepare']>>();
  db.db.exec('BEGIN');
  for (const statement of viewsSeedStatements(plan)) {
    let stmt = cache.get(statement.sql);
    if (stmt === undefined) { stmt = db.db.prepare(statement.sql); cache.set(statement.sql, stmt); }
    stmt.run(...statement.params);
  }
  db.db.exec('COMMIT');
}

async function rig(plan: ViewsPlan): Promise<{ replica: MobileReplica; sql: NodeSql }> {
  const sql = new NodeSql();
  opened.push(sql);
  await migrateMobileDatabase(sql);
  seed(sql, plan);
  return { replica: createMobileReplica({ db: sql, now: () => new Date(clock) }), sql };
}

/** The in-memory oracle over the plan: the portable engine over a plain-JavaScript host, no SQLite. */
function oracleOf(plan: ViewsPlan, nowIso: string, scores: ReadonlyMap<string, number> | null = null): { dataset: QueryDataset; host: QueryHost } {
  const values = new Map<string, Map<string, unknown>>();
  for (const v of plan.values) {
    const byProp = values.get(v.itemId) ?? new Map<string, unknown>();
    byProp.set(v.propertyId, v.kind === 'checkbox' ? ((v.value as boolean) ? 1 : 0) : v.value);
    values.set(v.itemId, byProp);
  }
  const itemById = new Map(plan.items.map(item => [item.id, item]));
  const kindOf = new Map(plan.rawDefs.map(def => [def.id, def.kind]));
  const compiled = compileSchema(toFormulaTypeDefs(plan.rawDefs.map(def => ({ id: def.id, typeId: def.typeId, name: def.name, kind: def.kind as never, config: JSON.parse(def.config) as Record<string, unknown>, position: def.position }))));
  const cps = new Map<string, CompiledProperty>();
  for (const byId of compiled.schema.types.values()) for (const [id, cp] of byId) cps.set(id, cp);
  const nowMs = Date.parse(nowIso);
  const formulaHost: FormulaHost = {
    getValue: (itemId, property) => (itemById.has(itemId) ? (values.get(itemId)?.get(property.id) ?? null) : undefined),
    getRelated: (itemId, property) => (itemById.has(itemId) ? ((values.get(itemId)?.get(property.id) as string[] | undefined) ?? []) : undefined),
    now: () => nowMs,
  };
  const memo = createMemo();
  const host: QueryHost = {
    now: nowIso,
    computedValue(itemId, propertyId): ComputedResult {
      const cp = cps.get(propertyId);
      const item = itemById.get(itemId);
      if (cp === undefined || item === undefined) return { ok: false, code: 'broken' };
      if ((itemTypeRowId(item) ?? `builtin:${item.type}`) !== cp.typeId) return { ok: true, value: null };
      return toComputedResult(cp.ty, evaluateProperty(formulaHost, cp, itemId, { memo }));
    },
  };
  const dataset: QueryDataset = {
    items: plan.items.map(item => ({
      id: item.id, type: item.type, typeId: item.typeId, title: item.title, pinned: false, archived: false, needsReview: false, trashedAt: item.trashedAt, createdAt: item.createdAt, updatedAt: item.updatedAt,
      inboxAt: null, snoozedUntil: null, tags: item.tags, collectionIds: item.collectionIds,
    })),
    collections: plan.collections.map(c => ({ id: c.id, parentId: c.parentId })),
    links: [],
    defs: plan.defs,
    valueOf: (itemId, propertyId) => { const raw = values.get(itemId)?.get(propertyId); return kindOf.get(propertyId) === 'checkbox' ? raw === 1 : (raw as never); },
    textScores: () => scores,
  };
  return { dataset, host };
}

const cond = (propertyId: string, op: string, extra: Record<string, unknown> = {}) => ({ field: 'property', propertyId, op, ...extra });
const and = (...conditions: unknown[]) => ({ mode: 'and', conditions });
const ids = (result: ReplicaQueryResult): string[] => result.rows.map(row => row.item.id);
const byId = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const plan = createViewsPlan({ seed: 1013, items: 600 });
const P = plan.prop;
const estimateOf = new Map(plan.values.filter(v => v.propertyId === P.estimate).map(v => [v.itemId, v.value as number]));
const statusOf = new Map(plan.values.filter(v => v.propertyId === P.status).map(v => [v.itemId, v.value as string]));
const dueOf = new Map(plan.values.filter(v => v.propertyId === P.due).map(v => [v.itemId, v.value as string]));
const live = plan.items.filter(item => item.trashedAt === null);

function expectedSorted(items: Array<{ id: string }>, key: (id: string) => number | undefined, dir: 'asc' | 'desc'): string[] {
  return [...items].sort((a, b) => {
    const x = key(a.id);
    const y = key(b.id);
    if (x === undefined && y === undefined) return byId(a.id, b.id);
    if (x === undefined) return 1;
    if (y === undefined) return -1;
    return x === y ? byId(a.id, b.id) : dir === 'asc' ? x - y : y - x;
  }).map(item => item.id);
}

describe('plain property filters, sorts and groups (the one-statement plan)', () => {
  it('filters a select, sorts a number descending with empties last, and reports the sql plan', async () => {
    const { replica } = await rig(plan);
    const result = await replica.evaluateQuery({ filters: [and(cond(P.status, 'is', { value: 'todo' }))], sorts: [{ by: 'property', propertyId: P.estimate, dir: 'desc' }], pageSize: 25 });
    expect(result.plan).toBe('sql');
    expect(result.volatile).toBe(false);
    expect(result.truncated).toBe(false);
    expect(result.evaluatedAt).toBe(VIEWS_NOW);
    expect(ids(result)).toEqual(expectedSorted(live.filter(item => statusOf.get(item.id) === 'todo'), id => estimateOf.get(id), 'desc').slice(0, 25));
    expect(result.nextCursor).not.toBeNull();
  });

  it('returns the stored values of the visible stored properties and nothing for what an item lacks', async () => {
    const { replica } = await rig(plan);
    const result = await replica.evaluateQuery({ filters: [and(cond(P.status, 'is', { value: 'done' }))], visibleProperties: [P.status, P.estimate], pageSize: 10 });
    for (const row of result.rows) {
      expect(row.values[P.status]).toBe('done');
      if (estimateOf.has(row.item.id)) expect(row.values[P.estimate]).toBe(estimateOf.get(row.item.id)); else expect(P.estimate in row.values).toBe(false);
      expect(row.computed).toEqual({});
    }
  });

  it('groups a select into contiguous buckets in option order, the items with no value last', async () => {
    const { replica } = await rig(plan);
    const result = await replica.evaluateQuery({ group: { propertyId: P.status }, sorts: [{ by: 'title', dir: 'asc' }], pageSize: 200 });
    const order = ['todo', 'doing', 'done', 'cancelled', null];
    const keys = result.groups.map(g => g.key);
    expect(keys).toEqual([...new Set(keys)]);
    expect(keys.map(k => order.indexOf(k))).toEqual([...keys.map(k => order.indexOf(k))].sort((a, b) => a - b));
    expect(result.groups.flatMap(g => g.itemIds)).toEqual(ids(result));
    for (const g of result.groups) for (const id of g.itemIds) expect(statusOf.get(id) ?? null).toBe(g.key);
  });

  it('pages by keyset: the cursor continues exactly where the page stopped and is bound to its query', async () => {
    const { replica } = await rig(plan);
    const query = { sorts: [{ by: 'property', propertyId: P.estimate, dir: 'asc' }, { by: 'title', dir: 'desc' }], pageSize: 37 };
    const all: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 40; page++) {
      const result: ReplicaQueryResult = await replica.evaluateQuery(cursor === null ? query : { ...query, cursor });
      all.push(...ids(result));
      cursor = result.nextCursor;
      if (cursor === null) break;
    }
    expect(all).toHaveLength(live.length);
    expect(new Set(all).size).toBe(live.length);
    const first = await replica.evaluateQuery(query);
    await expect(replica.evaluateQuery({ ...query, sorts: [{ by: 'title', dir: 'asc' }], cursor: first.nextCursor })).rejects.toMatchObject({ code: 'invalid-query', issues: [{ code: 'cursor-mismatch' }] });
    await expect(replica.evaluateQuery({ ...query, cursor: 'not-a-cursor' })).rejects.toBeInstanceOf(ReplicaQueryError);
  });
});

describe('computed properties (the candidate scan over preloaded values)', () => {
  it('filters and sorts a formula through a scan, with the cells of the visible computed properties', async () => {
    const { replica } = await rig(plan);
    const result = await replica.evaluateQuery({
      filters: [and(cond(P.dbl, 'gt', { value: 100 }))], sorts: [{ by: 'property', propertyId: P.dbl, dir: 'desc' }], visibleProperties: [P.dbl, P.total, P.estimate], pageSize: 30,
    });
    expect(result.plan).toBe('candidate-scan');
    expect(result.volatile).toBe(false);
    expect(result.truncated).toBe(false);
    const big = live.filter(item => (estimateOf.get(item.id) ?? -Infinity) > 50 && item.typeId !== null);
    expect(ids(result)).toEqual(expectedSorted(big, id => (estimateOf.get(id) as number) * 2, 'desc').slice(0, 30));
    for (const row of result.rows) {
      expect(row.computed[P.dbl]).toEqual({ ok: true, value: (estimateOf.get(row.item.id) as number) * 2 });
      expect(row.computed[P.total]?.ok).toBe(true);
      expect(row.values[P.estimate]).toBe(estimateOf.get(row.item.id));
    }
  });

  it('shows a computed property only on items of its type (a built-in task has none)', async () => {
    const { replica } = await rig(plan);
    const result = await replica.evaluateQuery({ filters: [and({ field: 'type', op: 'kind-is', values: ['task'] })], visibleProperties: [P.dbl], pageSize: 20 });
    expect(result.rows.length).toBeGreaterThan(0);
    for (const row of result.rows) expect(row.computed).toEqual({});
  });

  it('answers a volatile today() property against the injected clock and says so', async () => {
    const { replica } = await rig(plan);
    const query = { filters: [and(cond(P.soon, 'between', { from: 0, to: 3 }))], sorts: [{ by: 'title', dir: 'asc' }], visibleProperties: [P.soon], pageSize: 200 };
    const dayStart = (ms: number): number => Math.floor(ms / 86_400_000) * 86_400_000;
    const expectedAt = (nowMs: number): string[] => live.filter(item => {
      const due = dueOf.get(item.id);
      if (due === undefined || item.typeId === null) return false;
      const days = Math.trunc((Date.parse(due) - dayStart(nowMs)) / 86_400_000);
      return days >= 0 && days <= 3;
    }).map(item => item.id).sort(byId);
    const today = await replica.evaluateQuery(query);
    expect(today.volatile).toBe(true);
    expect(today.plan).toBe('candidate-scan');
    expect([...ids(today)].sort(byId)).toEqual(expectedAt(clock));
    for (const row of today.rows) expect(row.computed[P.soon]).toMatchObject({ ok: true });
    clock += 10 * 86_400_000;
    const later = await replica.evaluateQuery(query);
    expect(later.evaluatedAt).not.toBe(today.evaluatedAt);
    expect([...ids(later)].sort(byId)).toEqual(expectedAt(clock));
    expect(ids(later)).not.toEqual(ids(today));
  });

  it('pages a scan with a cursor that matches the one-shot answer', async () => {
    const { replica } = await rig(plan);
    const query = { filters: [and(cond(P.big, 'is', { value: true }))], sorts: [{ by: 'property', propertyId: P.dbl, dir: 'asc' }], pageSize: 20 };
    const whole = ids(await replica.evaluateQuery({ ...query, pageSize: 200 }));
    const all: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const result: ReplicaQueryResult = await replica.evaluateQuery(cursor === null ? query : { ...query, cursor });
      expect(result.plan).toBe('candidate-scan');
      all.push(...ids(result));
      cursor = result.nextCursor;
      pages += 1;
    } while (cursor !== null && pages < 50);
    expect(pages).toBeGreaterThan(1);
    expect(all).toEqual(whole.length >= all.length ? whole.slice(0, all.length) : all);
    expect(all.length).toBeGreaterThan(20);
  });

  it('keeps a stored condition inside a mixed OR group correct (the whole group runs in memory)', async () => {
    const { replica } = await rig(plan);
    const result = await replica.evaluateQuery({ filters: [{ mode: 'or', conditions: [cond(P.dbl, 'gt', { value: 200 }), cond(P.status, 'is', { value: 'cancelled' })] }], pageSize: 200 });
    expect(result.plan).toBe('candidate-scan');
    const expected = live.filter(item => item.typeId !== null && (((estimateOf.get(item.id) ?? -Infinity) * 2 > 200) || statusOf.get(item.id) === 'cancelled')).map(item => item.id).sort(byId);
    expect([...ids(result)].sort(byId)).toEqual(expected);
  });

  it('reads a rollup over related items that the page itself does not hold (the preload follows the relation)', async () => {
    const { replica } = await rig(plan);
    const holder = plan.values.find(v => v.propertyId === P.related)!;
    const targets = holder.value as string[];
    const sum = targets.reduce((acc, id) => acc + (estimateOf.get(id) ?? 0), 0);
    // The rollup of an item whose related items are NOT on the page: the preload follows the relation to read their estimates.
    const single = await replica.evaluateQuery({ filters: [and(cond(P.related, 'has', { value: targets[0] }))], visibleProperties: [P.total], pageSize: 200 });
    const mine = single.rows.find(r => r.item.id === holder.itemId);
    expect(mine?.computed[P.total]).toEqual({ ok: true, value: sum });
  });
});

describe('full-text queries', () => {
  const word = (text: string | null): string[] => (text === null ? [] : text.split(' '));
  it('matches titles and passages, ranks by relevance and combines with a computed filter', async () => {
    const { replica } = await rig(plan);
    const expected = live.filter(item => word(item.title).includes('alpha') || word(item.block).includes('alpha')).map(item => item.id).sort(byId);
    const plain = await replica.evaluateQuery({ text: 'alpha', sorts: [{ by: 'relevance', dir: 'desc' }], pageSize: 200 });
    expect(plain.plan).toBe('sql');
    expect([...ids(plain)].sort(byId)).toEqual(expected);
    const scanned = await replica.evaluateQuery({ text: 'alpha', filters: [and(cond(P.dbl, 'gt', { value: 0 }))], sorts: [{ by: 'relevance', dir: 'desc' }], pageSize: 200 });
    expect(scanned.plan).toBe('candidate-scan');
    const expectedScan = live.filter(item => item.typeId !== null && (estimateOf.get(item.id) ?? -Infinity) > 0 && (word(item.title).includes('alpha') || word(item.block).includes('alpha'))).map(item => item.id).sort(byId);
    expect([...ids(scanned)].sort(byId)).toEqual(expectedScan);
    expect((await replica.evaluateQuery({ text: '!!!', pageSize: 10 })).rows).toEqual([]);
  });
});

describe('hub-only (vector search)', () => {
  it('refuses hybrid and semantic search on every entry, with the closed reason, and serves full text', async () => {
    const { replica, sql } = await rig(plan);
    const viewId = plan.nextId();
    const searchId = plan.nextId();
    await sql.run("INSERT INTO views(id, name, kind, source, query, visible_properties, page_size, position, revision, created_at, updated_at) VALUES (?, 'V', 'table', '{\"kind\":\"all\"}', '{}', '[]', 20, 0, 1, ?, ?)", viewId, VIEWS_NOW, VIEWS_NOW);
    await sql.run("INSERT INTO saved_searches(id, name, query, position, revision, created_at, updated_at) VALUES (?, 'S', '{\"text\":\"alpha\"}', 0, 1, ?, ?)", searchId, VIEWS_NOW, VIEWS_NOW);
    const calls: Array<() => Promise<unknown>> = [
      () => replica.evaluateQuery({ text: 'alpha' }, { searchMode: 'hybrid' }),
      () => replica.evaluateQuery({ text: 'alpha' }, { searchMode: 'semantic' }),
      () => replica.evaluateView(viewId, { searchMode: 'semantic' }),
      () => replica.evaluateSavedSearch(searchId, { searchMode: 'hybrid' }),
    ];
    for (const call of calls) {
      const error = await call().then(() => null, (e: unknown) => e);
      expect(error).toBeInstanceOf(ReplicaHubOnlyError);
      expect((error as ReplicaHubOnlyError).code).toBe('hub-only');
      expect((error as ReplicaHubOnlyError).reason).toBe('vector-search');
    }
    expect((await replica.evaluateQuery({ text: 'alpha' }, { searchMode: 'fts' })).rows.length).toBeGreaterThan(0);
    expect((await replica.evaluateView(viewId, { searchMode: 'fts' })).rows).toHaveLength(20);
    expect((await replica.evaluateSavedSearch(searchId, { searchMode: 'fts' })).rows.length).toBeGreaterThan(0);
  });
});

describe('stored views and saved searches', () => {
  it('evaluates a stored view with its source, query, visible columns and page size, and a saved search source expands', async () => {
    const { replica, sql } = await rig(plan);
    const searchId = plan.nextId();
    const viewId = plan.nextId();
    const q = { text: '', filters: [and(cond(P.status, 'is', { value: 'doing' }))], sorts: [{ by: 'property', propertyId: P.estimate, dir: 'asc' }], groupBy: null };
    await sql.run("INSERT INTO saved_searches(id, name, query, position, revision, created_at, updated_at) VALUES (?, 'Doing', ?, 0, 1, ?, ?)", searchId, JSON.stringify(q), VIEWS_NOW, VIEWS_NOW);
    await sql.run("INSERT INTO views(id, name, kind, source, query, visible_properties, page_size, position, revision, created_at, updated_at) VALUES (?, 'V', 'table', ?, '{\"sorts\":[{\"by\":\"title\",\"dir\":\"asc\"}]}', ?, 15, 0, 1, ?, ?)",
      viewId, JSON.stringify({ kind: 'saved-search', id: searchId }), JSON.stringify([P.status, P.dbl]), VIEWS_NOW, VIEWS_NOW);
    const direct = await replica.evaluateSavedSearch(searchId, { pageSize: 200 });
    const doing = live.filter(item => statusOf.get(item.id) === 'doing');
    expect(ids(direct)).toEqual(expectedSorted(doing, id => estimateOf.get(id), 'asc'));
    const view = await replica.evaluateView(viewId);
    expect(view.rows).toHaveLength(Math.min(15, doing.length));
    expect(ids(view)).toEqual([...doing].sort((a, b) => a.title.toLowerCase().localeCompare(b.title.toLowerCase()) || byId(a.id, b.id)).map(item => item.id).slice(0, 15));
    for (const row of view.rows) { expect(row.values[P.status]).toBe('doing'); if (row.item.typeId !== null) expect(row.computed[P.dbl]).toBeDefined(); }
    expect((await replica.evaluateView(viewId, { pageSize: 5 })).rows).toHaveLength(5);
  });

  it('refuses what is unknown or invalid with a closed code, and prunes a deleted property out of a stored query', async () => {
    const { replica, sql } = await rig(plan);
    await expect(replica.evaluateView('nope')).rejects.toMatchObject({ code: 'not-found' });
    await expect(replica.evaluateSavedSearch('nope')).rejects.toMatchObject({ code: 'not-found' });
    const error = await replica.evaluateQuery({ filters: [and(cond(P.estimate, 'contains', { value: 'x' }))] }).then(() => null, (e: unknown) => e);
    expect(error).toBeInstanceOf(ReplicaQueryError);
    expect((error as ReplicaQueryError).code).toBe('invalid-query');
    expect((error as ReplicaQueryError).issues.map(i => i.code)).toContain('invalid-operator');
    await expect(replica.evaluateQuery({ nonsense: true })).rejects.toBeInstanceOf(ReplicaQueryError);
    const goneId = plan.nextId();
    const viewId = plan.nextId();
    await sql.run("INSERT INTO property_defs(id, type_id, name, kind, config, builtin, position, revision, created_at, updated_at, deleted_at) VALUES (?, ?, 'Gone', 'number', '{}', 0, 99, 1, ?, ?, ?)", goneId, plan.ownerTypeId, VIEWS_NOW, VIEWS_NOW, VIEWS_NOW);
    await sql.run("INSERT INTO views(id, name, kind, source, query, visible_properties, page_size, position, revision, created_at, updated_at) VALUES (?, 'V', 'table', '{\"kind\":\"all\"}', ?, ?, 10, 0, 1, ?, ?)",
      viewId, JSON.stringify({ filters: [and(cond(goneId, 'gt', { value: 1 }), cond(P.status, 'is', { value: 'todo' }))], sorts: [{ by: 'property', propertyId: goneId, dir: 'asc' }] }), JSON.stringify([goneId, P.status]), VIEWS_NOW, VIEWS_NOW);
    const result = await replica.evaluateView(viewId);
    expect(result.rows.length).toBeGreaterThan(0);
    for (const row of result.rows) expect(statusOf.get(row.item.id)).toBe('todo');
  });

  it('does not evaluate a soft-deleted view', async () => {
    const { replica, sql } = await rig(plan);
    const viewId = plan.nextId();
    await sql.run("INSERT INTO views(id, name, kind, source, query, visible_properties, page_size, position, revision, created_at, updated_at, deleted_at) VALUES (?, 'V', 'list', '{\"kind\":\"all\"}', '{}', '[]', 10, 0, 1, ?, ?, ?)", viewId, VIEWS_NOW, VIEWS_NOW, VIEWS_NOW);
    await expect(replica.evaluateView(viewId)).rejects.toMatchObject({ code: 'not-found' });
  });
});

describe('smart collections', () => {
  async function withSmart(sql: NodeSql, collectionId: string, query: unknown, name = 'Smart'): Promise<string> {
    const id = plan.nextId();
    await sql.run("INSERT INTO collections(collection_id, kind, name, parent_id, sort, revision, created_at, updated_at) VALUES (?, 'collection', ?, NULL, 50, 1, ?, ?)", collectionId, name, VIEWS_NOW, VIEWS_NOW);
    await sql.run('INSERT INTO saved_searches(id, name, query, smart_collection_of, position, revision, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 1, ?, ?)', id, name, JSON.stringify(query), collectionId, VIEWS_NOW, VIEWS_NOW);
    return id;
  }

  it('lists the members of a collection named by a saved search, read-only, and flags it in the collection list', async () => {
    const { replica, sql } = await rig(plan);
    const collectionId = plan.nextId();
    const searchId = await withSmart(sql, collectionId, { filters: [and(cond(P.status, 'is', { value: 'todo' }))], sorts: [{ by: 'title', dir: 'asc' }] });
    expect((await replica.listCollections()).find(c => c.id === collectionId)).toMatchObject({ smart: true, smartSearchId: searchId });
    expect((await replica.listCollections()).filter(c => c.smart)).toHaveLength(1);
    expect(await replica.smartSearchOf(collectionId)).toBe(searchId);

    const todo = live.filter(item => statusOf.get(item.id) === 'todo');
    const page = await replica.collectionMembers(collectionId, { pageSize: 25 });
    expect(page).toMatchObject({ smart: true, savedSearchId: searchId, truncated: false });
    expect(page.rows).toHaveLength(Math.min(25, todo.length));
    const all: string[] = [];
    let cursor: string | null = null;
    do {
      const next: ReplicaQueryResult = await replica.collectionMembers(collectionId, cursor === null ? { pageSize: 25 } : { pageSize: 25, cursor });
      all.push(...ids(next));
      cursor = next.nextCursor;
    } while (cursor !== null);
    expect([...all].sort(byId)).toEqual(todo.map(item => item.id).sort(byId));
    expect((await replica.listItems({ collectionId })).map(item => item.id)).toEqual(all.slice(0, 50));
    expect((await replica.listItems({ collectionId, limit: 10, offset: 5 })).map(item => item.id)).toEqual(all.slice(5, 15));
    expect(ids(await replica.evaluateQuery({ source: { kind: 'collection', id: collectionId }, pageSize: 200 }))).toEqual(all.slice(0, 200));
    expect((await replica.collectionCounts()).find(c => c.collectionId === collectionId)).toEqual({ collectionId, count: todo.length, smart: true, truncated: false });
    await expect(replica.collectionMembers('missing')).rejects.toMatchObject({ code: 'not-found' });
    await expect(replica.collectionMembers(collectionId, { cursor: 'junk' })).rejects.toBeInstanceOf(ReplicaQueryError);
  });

  it('a smart collection over a computed property lists through the scan, and an ordinary collection lists its subtree', async () => {
    const { replica, sql } = await rig(plan);
    const collectionId = plan.nextId();
    await withSmart(sql, collectionId, { filters: [and(cond(P.dbl, 'gte', { value: 200 }))], sorts: [{ by: 'property', propertyId: P.dbl, dir: 'desc' }] });
    const members = await replica.collectionMembers(collectionId, { pageSize: 200 });
    expect(members.plan).toBe('candidate-scan');
    const expected = live.filter(item => item.typeId !== null && (estimateOf.get(item.id) ?? -Infinity) * 2 >= 200);
    expect(ids(members)).toEqual(expectedSorted(expected, id => (estimateOf.get(id) as number) * 2, 'desc'));

    const root = plan.collections[0] as { id: string };
    const subtree = new Set([root.id]);
    for (let changed = true; changed;) { changed = false; for (const c of plan.collections) if (c.parentId !== null && subtree.has(c.parentId) && !subtree.has(c.id)) { subtree.add(c.id); changed = true; } }
    const ordinary = await replica.collectionMembers(root.id, { pageSize: 200 });
    expect(ordinary).toMatchObject({ smart: false, savedSearchId: null });
    const expectedMembers = live.filter(item => item.collectionIds.some(c => subtree.has(c))).map(item => item.id).sort(byId);
    expect([...ids(ordinary)].sort(byId)).toEqual(expectedMembers.slice(0, 200));
    expect((await replica.collectionCounts()).find(c => c.collectionId === root.id)).toEqual({ collectionId: root.id, count: expectedMembers.length, smart: false, truncated: false });
  });

  it('a deleted or conflicting saved search no longer makes a collection smart', async () => {
    const { replica, sql } = await rig(plan);
    const collectionId = plan.nextId();
    const searchId = await withSmart(sql, collectionId, { filters: [and(cond(P.status, 'is', { value: 'todo' }))] });
    await sql.run('UPDATE saved_searches SET deleted_at = ? WHERE id = ?', VIEWS_NOW, searchId);
    expect(await replica.smartSearchOf(collectionId)).toBeNull();
    expect((await replica.listCollections()).find(c => c.id === collectionId)?.smart).toBe(false);
    expect(await replica.collectionMembers(collectionId)).toMatchObject({ smart: false, rows: [] });
  });

  it('stops at 5,000 members with the truncated flag, in the list, the pages and the count', async () => {
    const big = createViewsPlan({ seed: 55, items: 5600, projectShare: 1 });
    const { replica, sql } = await rig(big);
    const collectionId = big.nextId();
    await withSmart(sql, collectionId, { filters: [and({ field: 'type', op: 'kind-is', values: ['note'] })] });
    expect(big.items.filter(item => item.trashedAt === null).length).toBeGreaterThan(5000);
    let served = 0;
    let cursor: string | null = null;
    let last: (ReplicaQueryResult & { smart: boolean }) | null = null;
    let pages = 0;
    do {
      last = await replica.collectionMembers(collectionId, cursor === null ? { pageSize: 200 } : { pageSize: 200, cursor });
      served += last.rows.length;
      cursor = last.nextCursor;
      pages += 1;
    } while (cursor !== null && pages < 60);
    expect(served).toBe(5000);
    expect(last.truncated).toBe(true);
    expect(last.nextCursor).toBeNull();
    expect((await replica.collectionCounts()).find(c => c.collectionId === collectionId)).toEqual({ collectionId, count: 5000, smart: true, truncated: true });
    expect(await replica.listItems({ collectionId, limit: 500, offset: 4800 })).toHaveLength(200);
  }, 120_000);
});

describe('the vault is never a source and never returned', () => {
  it('has no vault rows to find: the table refuses one, and no query reaches for a vault kind', async () => {
    const { replica, sql } = await rig(plan);
    await expect(sql.run("INSERT INTO items(item_id, type, title, revision, created_at, updated_at) VALUES ('v1', 'credential', 'secret', 1, ?, ?)", VIEWS_NOW, VIEWS_NOW)).rejects.toBeTruthy();
    for (const q of [
      { filters: [and({ field: 'type', op: 'kind-is', values: ['credential'] })] },
      { source: { kind: 'type', id: 'builtin:credential' } },
      { filters: [and({ field: 'type', op: 'kind-is', values: ['secure-note'] })] },
    ]) await expect(replica.evaluateQuery(q)).rejects.toBeInstanceOf(ReplicaQueryError);
    const everything = await replica.evaluateQuery({ pageSize: 200 });
    for (const row of everything.rows) expect(['note', 'file', 'bookmark', 'canvas', 'task', 'journal', 'flashcard', 'person', 'event']).toContain(row.item.type);
  });
});

describe('the replica answer equals the in-memory evaluator on the same data', () => {
  it('agrees page by page on 60 seeded queries through both plans', async () => {
    const { replica, sql } = await rig(plan);
    const rand = mulberry32(20261213);
    const pick = <T,>(list: readonly T[]): T => list[Math.floor(rand() * list.length)] as T;
    const int = (lo: number, hi: number): number => lo + Math.floor(rand() * (hi - lo + 1));
    const day = (offset: number): string => new Date(Date.parse(VIEWS_NOW) + offset * 86_400_000).toISOString().slice(0, 10);
    const condition = (): Record<string, unknown> => pick([
      () => cond(P.status, pick(['is', 'is-not']), { value: pick(['todo', 'doing', 'done', 'cancelled']) }),
      () => cond(P.estimate, pick(['gt', 'lte', 'eq', 'neq']), { value: pick([0, 10, 50, 100]) }),
      () => cond(P.estimate, 'between', { from: int(-5, 40), to: int(41, 120) }),
      () => (rand() < 0.5 ? cond(P.notes, pick(['not-empty', 'empty'])) : cond(P.notes, 'contains', { value: pick(['alpha', 'beta', 'e']) })),
      () => cond(P.due, 'between', { from: day(int(-40, 0)), to: day(int(1, 40)) }),
      () => cond(P.done, 'is', { value: rand() < 0.5 }),
      () => cond(P.dbl, pick(['gt', 'lt', 'gte']), { value: pick([0, 40, 100, 150]) }),
      () => cond(P.big, 'is', { value: rand() < 0.5 }),
      () => cond(P.soon, 'between', { from: int(-20, 0), to: int(1, 20) }),
      () => (rand() < 0.5 ? cond(P.total, pick(['empty', 'not-empty'])) : cond(P.total, 'gt', { value: pick([0, 50, 100]) })),
      () => ({ field: 'tags', op: 'has', value: pick(['red', 'green', 'work']) }),
      () => ({ field: 'collections', op: 'in-descendants', values: [(pick(plan.collections) as { id: string }).id] }),
      () => ({ field: 'type', op: 'kind-is', values: [pick(['note', 'task'])] }),
      () => ({ field: 'date', dateField: 'created', op: 'relative', relative: pick(['this-month', 'this-week']) }),
    ])();
    let scans = 0;
    let rows = 0;
    for (let n = 0; n < 60; n++) {
      const raw: Record<string, unknown> = { pageSize: int(5, 40) };
      raw.filters = Array.from({ length: int(1, 2) }, () => ({ mode: pick(['and', 'or']), conditions: Array.from({ length: int(1, 3) }, condition) }));
      const sorts: unknown[] = [];
      for (let i = 0; i < int(0, 2); i++) sorts.push(pick([{ by: 'title', dir: pick(['asc', 'desc']) }, { by: 'property', propertyId: P.estimate, dir: pick(['asc', 'desc']) }, { by: 'property', propertyId: P.dbl, dir: pick(['asc', 'desc']) }, { by: 'property', propertyId: P.status, dir: 'asc' }, { by: 'created', dir: 'desc' }]));
      raw.sorts = sorts;
      if (rand() < 0.3) raw.group = pick([{ propertyId: P.status }, { propertyId: P.done }, { propertyId: P.due, bucket: 'month' }]);
      if (rand() < 0.3) raw.text = pick(['alpha', 'beta gamma', 'delta']);
      if (raw.text !== undefined && rand() < 0.5) (raw.sorts as unknown[]).push({ by: 'relevance', dir: 'desc' });
      const checked = validateQuery(raw, plan.defs);
      if (!checked.ok) throw new Error(`generated query refused: ${JSON.stringify(checked.issues)} ${JSON.stringify(raw)}`);
      let query: SavesphereQuery = checked.query;
      const match = query.text === '' ? null : toFtsQuery(query.text);
      let scores: Map<string, number> | null = null;
      if (match !== null) {
        const rank = compileTextRankSql(match, REPLICA_SQL_DIALECT);
        scores = new Map((await sql.all<{ item_id: string; score: number }>(rank.sql, ...(rank.params as SqlValue[]))).map(r => [r.item_id, r.score] as [string, number]));
      }
      const oracle = oracleOf(plan, VIEWS_NOW, scores);
      for (let page = 0; page < 6; page++) {
        const expected = evaluateQuery(query, oracle.dataset, oracle.host);
        if (!expected.ok) throw new Error(`oracle refused: ${JSON.stringify(expected.issues)}`);
        const actual = await replica.evaluateQuery(query);
        if (actual.plan === 'candidate-scan') scans += 1;
        rows += actual.rows.length;
        expect({ ids: ids(actual), groups: actual.groups, next: actual.nextCursor, volatile: actual.volatile }, `query #${n} page ${page} ${JSON.stringify(query)}`)
          .toEqual({ ids: expected.rows.map(r => r.id), groups: expected.groups, next: expected.nextCursor, volatile: expected.volatile });
        if (expected.nextCursor === null) break;
        query = { ...query, cursor: expected.nextCursor };
      }
    }
    expect(scans).toBeGreaterThan(20);
    expect(rows).toBeGreaterThan(300);
  }, 120_000);

  it('computes the same cells as the oracle for every visible computed property', async () => {
    const { replica } = await rig(plan);
    const oracle = oracleOf(plan, VIEWS_NOW);
    const result = await replica.evaluateQuery({ visibleProperties: [P.dbl, P.big, P.soon, P.total], pageSize: 200 });
    for (const row of result.rows) {
      for (const id of [P.dbl, P.big, P.soon, P.total]) {
        if (row.item.typeId === null) { expect(row.computed[id]).toBeUndefined(); continue; }
        expect(row.computed[id], `${row.item.id} ${id}`).toEqual(oracle.host.computedValue(row.item.id, id));
      }
    }
  });
});

describe('the budget: a 200-row page over 50,000 items', () => {
  const ITEMS = 50_000;
  const RUNS = 8;
  const BOUND_MS = 4_000;

  it('computed filter and sort, rollup, volatile and narrowed queries stay inside a generous bound', async () => {
    const started = performance.now();
    const bigPlan = createViewsPlan({ seed: 2026, items: ITEMS });
    const { replica } = await rig(bigPlan);
    console.log(`[budget:android] seeded ${ITEMS} items, ${bigPlan.values.length} property values in ${Math.round(performance.now() - started)} ms`);
    const Q = bigPlan.prop;
    const measure = async (name: string, query: Record<string, unknown>): Promise<{ p95: number; result: ReplicaQueryResult }> => {
      let result = await replica.evaluateQuery(query);
      const times: number[] = [];
      for (let i = 0; i < RUNS; i++) {
        const t0 = performance.now();
        result = await replica.evaluateQuery(query);
        times.push(performance.now() - t0);
      }
      times.sort((a, b) => a - b);
      const p50 = times[Math.floor(times.length / 2)] as number;
      const p95 = times[Math.min(times.length - 1, Math.ceil(times.length * 0.95) - 1)] as number;
      console.log(`[budget:android] ${name}: plan=${result.plan} rows=${result.rows.length} truncated=${result.truncated} p50=${p50.toFixed(1)} ms p95=${p95.toFixed(1)} ms`);
      return { p95, result };
    };
    const formula = await measure('formula filter + sort', { filters: [and(cond(Q.dbl, 'gt', { value: 20 }))], sorts: [{ by: 'property', propertyId: Q.dbl, dir: 'desc' }], visibleProperties: [Q.dbl, Q.total], pageSize: 200 });
    expect(formula.result.plan).toBe('candidate-scan');
    expect(formula.result.rows).toHaveLength(200);
    expect(formula.result.truncated).toBe(true);
    expect(formula.p95).toBeLessThan(BOUND_MS);
    const rollup = await measure('rollup filter + sort', { filters: [and(cond(Q.total, 'gt', { value: 10 }))], sorts: [{ by: 'property', propertyId: Q.total, dir: 'desc' }, { by: 'title', dir: 'asc' }], pageSize: 200 });
    expect(rollup.result.rows).toHaveLength(200);
    expect(rollup.p95).toBeLessThan(BOUND_MS);
    const volatile = await measure('volatile today() filter + sort', { filters: [and(cond(Q.soon, 'between', { from: -30, to: 30 }))], sorts: [{ by: 'property', propertyId: Q.soon, dir: 'asc' }], visibleProperties: [Q.soon], pageSize: 200 });
    expect(volatile.result.volatile).toBe(true);
    expect(volatile.result.rows).toHaveLength(200);
    expect(volatile.p95).toBeLessThan(BOUND_MS);
    const narrowed = await measure('narrowed formula filter + sort', { filters: [and(cond(Q.status, 'is', { value: 'cancelled' }), cond(Q.done, 'is', { value: true }), cond(Q.big, 'is', { value: true }))], sorts: [{ by: 'property', propertyId: Q.dbl, dir: 'asc' }], pageSize: 200 });
    expect(narrowed.result.truncated).toBe(false);
    expect(narrowed.p95).toBeLessThan(BOUND_MS);
    const stored = await measure('stored filter + sort (sql plan)', { filters: [and(cond(Q.status, 'is', { value: 'todo' }))], sorts: [{ by: 'property', propertyId: Q.estimate, dir: 'desc' }], pageSize: 200 });
    expect(stored.result.plan).toBe('sql');
    expect(stored.p95).toBeLessThan(BOUND_MS);
  }, 300_000);
});
