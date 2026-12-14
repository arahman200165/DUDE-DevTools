import { afterEach, describe, expect, it } from 'vitest';
import { REPLICA_SQL_DIALECT, compileTextRankSql, evaluateQuery, toFtsQuery, validateQuery } from '@dude-devtools/savesphere';
import type { SavesphereQuery } from '@dude-devtools/savesphere';
import { mulberry32 } from '@dude-devtools/savesphere/query-testing';
import { VIEWS_NOW, createViewsPlan } from '@dude-devtools/savesphere/views-testing';
import type { ViewsPlan } from '@dude-devtools/savesphere/views-testing';
import type { SaveSphereLocalQueryResult } from '@dude-devtools/contracts';
import { SAVESPHERE_LOCAL_QUERY_CANDIDATE_MAX, SAVESPHERE_METHODS } from '@dude-devtools/contracts';
import { makeReplica } from './replica-fixtures.js';
import { cleanupReplicaDirs, makeRuntimeRig } from './replica-runtime-fixtures.js';
import { SaveSphereRuntimeError } from './replica-runtime.js';
import { seedViewsPlan, viewsOracle } from './replica-views-fixtures.js';
import { ReplicaHubOnlyError, ReplicaQueryError } from './replica-types.js';
import type { SaveSphereReplica } from './replica.js';

/**
 * Views, saved searches and smart collections on the Agent replica (32-SS5, Milestone 1013, PD-245, PD-246) over a seeded plan with REAL formulas and rollups: plain property filters and sorts, group by,
 * a computed filter through the candidate scan, a volatile `today()` property, cursor paging through both plans, full-text queries, the hub-only refusal, smart collections (and the 5,000 cap), the vault, and
 * an in-memory oracle that touches no SQLite.
 */

afterEach(cleanupReplicaDirs);

let clock = Date.parse(VIEWS_NOW);
const open: Array<() => void> = [];
afterEach(() => { for (const close of open.splice(0)) close(); clock = Date.parse(VIEWS_NOW); });

function rig(plan: ViewsPlan): SaveSphereReplica {
  const made = makeReplica({ now: () => new Date(clock) });
  open.push(made.close);
  seedViewsPlan(made.replica.db, plan);
  return made.replica;
}

const prop = (plan: ViewsPlan) => plan.prop;
const cond = (propertyId: string, op: string, extra: Record<string, unknown> = {}) => ({ field: 'property', propertyId, op, ...extra });
const and = (...conditions: unknown[]) => ({ mode: 'and', conditions });
const ids = (result: SaveSphereLocalQueryResult): string[] => result.rows.map((row) => row.item.id);

const plan = createViewsPlan({ seed: 1013, items: 600 });
const P = prop(plan);
const estimateOf = new Map(plan.values.filter((v) => v.propertyId === P.estimate).map((v) => [v.itemId, v.value as number]));
const statusOf = new Map(plan.values.filter((v) => v.propertyId === P.status).map((v) => [v.itemId, v.value as string]));
const dueOf = new Map(plan.values.filter((v) => v.propertyId === P.due).map((v) => [v.itemId, v.value as string]));
const live = plan.items.filter((item) => item.trashedAt === null);
/** The id order SQLite gives UUIDv7 text (BINARY). */
const byId = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function expectedSorted(items: Array<{ id: string }>, key: (id: string) => number | undefined, dir: 'asc' | 'desc'): string[] {
  return [...items].sort((a, b) => {
    const x = key(a.id);
    const y = key(b.id);
    if (x === undefined && y === undefined) return byId(a.id, b.id);
    if (x === undefined) return 1;
    if (y === undefined) return -1;
    return x === y ? byId(a.id, b.id) : dir === 'asc' ? x - y : y - x;
  }).map((item) => item.id);
}

describe('plain property filters, sorts and groups (the one-statement plan)', () => {
  it('filters a select, sorts a number descending with empties last, and reports the sql plan', () => {
    const replica = rig(plan);
    const result = replica.evaluateQuery({ filters: [and(cond(P.status, 'is', { value: 'todo' }))], sorts: [{ by: 'property', propertyId: P.estimate, dir: 'desc' }], pageSize: 25 });
    expect(result.plan).toBe('sql');
    expect(result.volatile).toBe(false);
    expect(result.truncated).toBe(false);
    expect(result.evaluatedAt).toBe(VIEWS_NOW);
    const todo = live.filter((item) => statusOf.get(item.id) === 'todo');
    expect(ids(result)).toEqual(expectedSorted(todo, (id) => estimateOf.get(id), 'desc').slice(0, 25));
    expect(result.rows[0]?.item.type).toMatch(/^(note|task)$/);
    expect(result.nextCursor).not.toBeNull();
  });

  it('returns the stored values of the visible stored properties and nothing for what an item lacks', () => {
    const replica = rig(plan);
    const result = replica.evaluateQuery({ filters: [and(cond(P.status, 'is', { value: 'done' }))], visibleProperties: [P.status, P.estimate], pageSize: 10 });
    for (const row of result.rows) {
      expect(row.values[P.status]).toBe('done');
      if (estimateOf.has(row.item.id)) expect(row.values[P.estimate]).toBe(estimateOf.get(row.item.id)); else expect(P.estimate in row.values).toBe(false);
      expect(row.computed).toEqual({});
    }
  });

  it('groups a select into contiguous buckets in option order, the items with no value last', () => {
    const replica = rig(plan);
    const result = replica.evaluateQuery({ group: { propertyId: P.status }, sorts: [{ by: 'title', dir: 'asc' }], pageSize: 200 });
    const order = ['todo', 'doing', 'done', 'cancelled', null];
    const keys = result.groups.map((g) => g.key);
    expect(keys).toEqual([...new Set(keys)]);
    expect(keys.map((k) => order.indexOf(k))).toEqual([...keys.map((k) => order.indexOf(k))].sort((a, b) => a - b));
    expect(result.groups.flatMap((g) => g.itemIds)).toEqual(ids(result));
    for (const g of result.groups) for (const id of g.itemIds) expect(statusOf.get(id) ?? null).toBe(g.key);
  });

  it('pages by keyset: the cursor continues exactly where the page stopped and is bound to its query', () => {
    const replica = rig(plan);
    const query = { sorts: [{ by: 'property', propertyId: P.estimate, dir: 'asc' }, { by: 'title', dir: 'desc' }], pageSize: 37 };
    const all: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 40; page++) {
      const result: SaveSphereLocalQueryResult = replica.evaluateQuery(cursor === null ? query : { ...query, cursor });
      all.push(...ids(result));
      cursor = result.nextCursor;
      if (cursor === null) break;
    }
    expect(all).toHaveLength(live.length);
    expect(new Set(all).size).toBe(live.length);
    const first = replica.evaluateQuery(query);
    expect(() => replica.evaluateQuery({ ...query, sorts: [{ by: 'title', dir: 'asc' }], cursor: first.nextCursor })).toThrow(ReplicaQueryError);
    try { replica.evaluateQuery({ ...query, sorts: [{ by: 'title', dir: 'asc' }], cursor: first.nextCursor }); } catch (error) { expect((error as ReplicaQueryError).issues[0]?.code).toBe('cursor-mismatch'); }
    expect(() => replica.evaluateQuery({ ...query, cursor: 'not-a-cursor' })).toThrow(ReplicaQueryError);
  });
});

describe('computed properties (the candidate scan)', () => {
  it('filters and sorts a formula through a scan, with the cells of the visible computed properties', () => {
    const replica = rig(plan);
    const result = replica.evaluateQuery({
      filters: [and(cond(P.dbl, 'gt', { value: 100 }))], sorts: [{ by: 'property', propertyId: P.dbl, dir: 'desc' }], visibleProperties: [P.dbl, P.total, P.estimate], pageSize: 30,
    });
    expect(result.plan).toBe('candidate-scan');
    expect(result.volatile).toBe(false);
    expect(result.truncated).toBe(false);
    const big = live.filter((item) => (estimateOf.get(item.id) ?? -Infinity) > 50 && item.typeId !== null);
    expect(ids(result)).toEqual(expectedSorted(big, (id) => (estimateOf.get(id) as number) * 2, 'desc').slice(0, 30));
    for (const row of result.rows) {
      expect(row.computed[P.dbl]).toEqual({ ok: true, value: (estimateOf.get(row.item.id) as number) * 2 });
      expect(row.computed[P.total]?.ok).toBe(true);
      expect(row.values[P.estimate]).toBe(estimateOf.get(row.item.id));
    }
  });

  it('shows a computed property only on items of its type (a built-in task has none)', () => {
    const replica = rig(plan);
    const result = replica.evaluateQuery({ filters: [and({ field: 'type', op: 'kind-is', values: ['task'] })], visibleProperties: [P.dbl], pageSize: 20 });
    expect(result.rows.length).toBeGreaterThan(0);
    for (const row of result.rows) expect(row.computed).toEqual({});
  });

  it('answers a volatile today() property against the injected clock and says so', () => {
    const replica = rig(plan);
    const query = { filters: [and(cond(P.soon, 'between', { from: 0, to: 3 }))], sorts: [{ by: 'title', dir: 'asc' }], visibleProperties: [P.soon], pageSize: 200 };
    const dayStart = (ms: number): number => Math.floor(ms / 86_400_000) * 86_400_000;
    const expectedAt = (nowMs: number): string[] => live.filter((item) => {
      const due = dueOf.get(item.id);
      if (due === undefined || item.typeId === null) return false;
      const days = Math.trunc((Date.parse(due) - dayStart(nowMs)) / 86_400_000);
      return days >= 0 && days <= 3;
    }).map((item) => item.id).sort(byId);
    const today = replica.evaluateQuery(query);
    expect(today.volatile).toBe(true);
    expect(today.plan).toBe('candidate-scan');
    expect([...ids(today)].sort(byId)).toEqual(expectedAt(clock));
    for (const row of today.rows) expect(row.computed[P.soon]).toMatchObject({ ok: true });
    clock += 10 * 86_400_000;
    const later = replica.evaluateQuery(query);
    expect(later.evaluatedAt).not.toBe(today.evaluatedAt);
    expect([...ids(later)].sort(byId)).toEqual(expectedAt(clock));
    expect(ids(later)).not.toEqual(ids(today));
  });

  it('pages a scan with a cursor that matches the one-shot answer', () => {
    const replica = rig(plan);
    const query = { filters: [and(cond(P.big, 'is', { value: true }))], sorts: [{ by: 'property', propertyId: P.dbl, dir: 'asc' }], pageSize: 20 };
    const whole = ids(replica.evaluateQuery({ ...query, pageSize: 200 }));
    const all: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const result: SaveSphereLocalQueryResult = replica.evaluateQuery(cursor === null ? query : { ...query, cursor });
      expect(result.plan).toBe('candidate-scan');
      all.push(...ids(result));
      cursor = result.nextCursor;
      pages += 1;
    } while (cursor !== null && pages < 50);
    expect(pages).toBeGreaterThan(1);
    expect(all).toEqual(whole.length >= all.length ? whole.slice(0, all.length) : all);
    expect(all.length).toBeGreaterThan(20);
  });

  it('keeps a stored condition inside a mixed OR group correct (the whole group runs in memory)', () => {
    const replica = rig(plan);
    const result = replica.evaluateQuery({ filters: [{ mode: 'or', conditions: [cond(P.dbl, 'gt', { value: 200 }), cond(P.status, 'is', { value: 'cancelled' })] }], pageSize: 200 });
    expect(result.plan).toBe('candidate-scan');
    const expected = live.filter((item) => item.typeId !== null && (((estimateOf.get(item.id) ?? -Infinity) * 2 > 200) || statusOf.get(item.id) === 'cancelled')).map((item) => item.id).sort(byId);
    expect([...ids(result)].sort(byId)).toEqual(expected);
  });
});

describe('full-text queries', () => {
  const word = (text: string | null): string[] => (text === null ? [] : text.split(' '));
  it('matches titles and passages, ranks by relevance and combines with a computed filter', () => {
    const replica = rig(plan);
    const expected = live.filter((item) => word(item.title).includes('alpha') || word(item.block).includes('alpha')).map((item) => item.id).sort(byId);
    const plain = replica.evaluateQuery({ text: 'alpha', sorts: [{ by: 'relevance', dir: 'desc' }], pageSize: 200 });
    expect(plain.plan).toBe('sql');
    expect([...ids(plain)].sort(byId)).toEqual(expected);
    const scanned = replica.evaluateQuery({ text: 'alpha', filters: [and(cond(P.dbl, 'gt', { value: 0 }))], sorts: [{ by: 'relevance', dir: 'desc' }], pageSize: 200 });
    expect(scanned.plan).toBe('candidate-scan');
    const expectedScan = live.filter((item) => item.typeId !== null && (estimateOf.get(item.id) ?? -Infinity) > 0 && (word(item.title).includes('alpha') || word(item.block).includes('alpha'))).map((item) => item.id).sort(byId);
    expect([...ids(scanned)].sort(byId)).toEqual(expectedScan);
    expect(replica.evaluateQuery({ text: '!!!', pageSize: 10 }).rows).toEqual([]);
  });
});

describe('hub-only (vector search)', () => {
  it('refuses hybrid and semantic search on every entry, with the closed reason, and serves full text', () => {
    const replica = rig(plan);
    const viewId = plan.nextId();
    const searchId = plan.nextId();
    replica.db.prepare("INSERT INTO views(id, name, kind, source, query, visible_properties, page_size, position, revision, created_at, updated_at) VALUES (?, 'V', 'table', '{\"kind\":\"all\"}', '{}', '[]', 20, 0, 1, ?, ?)").run(viewId, VIEWS_NOW, VIEWS_NOW);
    replica.db.prepare("INSERT INTO saved_searches(id, name, query, position, revision, created_at, updated_at) VALUES (?, 'S', '{\"text\":\"alpha\"}', 0, 1, ?, ?)").run(searchId, VIEWS_NOW, VIEWS_NOW);
    const calls: Array<() => unknown> = [
      () => replica.evaluateQuery({ text: 'alpha' }, { searchMode: 'hybrid' }),
      () => replica.evaluateQuery({ text: 'alpha' }, { searchMode: 'semantic' }),
      () => replica.evaluateView(viewId, { searchMode: 'semantic' }),
      () => replica.evaluateSavedSearch(searchId, { searchMode: 'hybrid' }),
    ];
    for (const call of calls) {
      try { call(); throw new Error('expected a refusal'); } catch (error) {
        expect(error).toBeInstanceOf(ReplicaHubOnlyError);
        expect((error as ReplicaHubOnlyError).code).toBe('hub-only');
        expect((error as ReplicaHubOnlyError).reason).toBe('vector-search');
      }
    }
    expect(replica.evaluateQuery({ text: 'alpha' }, { searchMode: 'fts' }).rows.length).toBeGreaterThan(0);
    expect(replica.evaluateView(viewId, { searchMode: 'fts' }).rows).toHaveLength(20);
    expect(replica.evaluateSavedSearch(searchId, { searchMode: 'fts' }).rows.length).toBeGreaterThan(0);
  });
});

describe('stored views and saved searches', () => {
  it('evaluates a stored view with its source, query, visible columns and page size, and a saved search source expands', () => {
    const replica = rig(plan);
    const searchId = plan.nextId();
    const viewId = plan.nextId();
    const q = { text: '', filters: [and(cond(P.status, 'is', { value: 'doing' }))], sorts: [{ by: 'property', propertyId: P.estimate, dir: 'asc' }], groupBy: null };
    replica.db.prepare("INSERT INTO saved_searches(id, name, query, position, revision, created_at, updated_at) VALUES (?, 'Doing', ?, 0, 1, ?, ?)").run(searchId, JSON.stringify(q), VIEWS_NOW, VIEWS_NOW);
    replica.db.prepare("INSERT INTO views(id, name, kind, source, query, visible_properties, page_size, position, revision, created_at, updated_at) VALUES (?, 'V', 'table', ?, '{\"sorts\":[{\"by\":\"title\",\"dir\":\"asc\"}]}', ?, 15, 0, 1, ?, ?)")
      .run(viewId, JSON.stringify({ kind: 'saved-search', id: searchId }), JSON.stringify([P.status, P.dbl]), VIEWS_NOW, VIEWS_NOW);
    const direct = replica.evaluateSavedSearch(searchId, { pageSize: 200 });
    const doing = live.filter((item) => statusOf.get(item.id) === 'doing');
    expect(ids(direct)).toEqual(expectedSorted(doing, (id) => estimateOf.get(id), 'asc'));
    const view = replica.evaluateView(viewId);
    expect(view.rows).toHaveLength(Math.min(15, doing.length));
    expect(ids(view)).toEqual([...doing].sort((a, b) => a.title.toLowerCase().localeCompare(b.title.toLowerCase()) || byId(a.id, b.id)).map((item) => item.id).slice(0, 15));
    for (const row of view.rows) { expect(row.values[P.status]).toBe('doing'); if (row.item.typeId !== null) expect(row.computed[P.dbl]).toBeDefined(); }
    expect(replica.evaluateView(viewId, { pageSize: 5 }).rows).toHaveLength(5);
  });

  it('refuses what is unknown or invalid with a closed code, and prunes a deleted property out of a stored query', () => {
    const replica = rig(plan);
    expect(() => replica.evaluateView('nope')).toThrow(/does not exist/);
    try { replica.evaluateView('nope'); } catch (error) { expect((error as { code: string }).code).toBe('not-found'); }
    try { replica.evaluateSavedSearch('nope'); } catch (error) { expect((error as { code: string }).code).toBe('not-found'); }
    try { replica.evaluateQuery({ filters: [and(cond(P.estimate, 'contains', { value: 'x' }))] }); throw new Error('expected a refusal'); } catch (error) {
      expect(error).toBeInstanceOf(ReplicaQueryError);
      expect((error as ReplicaQueryError).code).toBe('invalid-query');
      expect((error as ReplicaQueryError).issues.map((i) => i.code)).toContain('invalid-operator');
    }
    expect(() => replica.evaluateQuery({ nonsense: true })).toThrow(ReplicaQueryError);
    const goneId = plan.nextId();
    const viewId = plan.nextId();
    replica.db.prepare("INSERT INTO property_defs(id, type_id, name, kind, config, builtin, position, revision, created_at, updated_at, deleted_at) VALUES (?, ?, 'Gone', 'number', '{}', 0, 99, 1, ?, ?, ?)").run(goneId, plan.ownerTypeId, VIEWS_NOW, VIEWS_NOW, VIEWS_NOW);
    replica.db.prepare("INSERT INTO views(id, name, kind, source, query, visible_properties, page_size, position, revision, created_at, updated_at) VALUES (?, 'V', 'table', '{\"kind\":\"all\"}', ?, ?, 10, 0, 1, ?, ?)")
      .run(viewId, JSON.stringify({ filters: [and(cond(goneId, 'gt', { value: 1 }), cond(P.status, 'is', { value: 'todo' }))], sorts: [{ by: 'property', propertyId: goneId, dir: 'asc' }] }), JSON.stringify([goneId, P.status]), VIEWS_NOW, VIEWS_NOW);
    const result = replica.evaluateView(viewId);
    expect(result.rows.length).toBeGreaterThan(0);
    for (const row of result.rows) expect(statusOf.get(row.item.id)).toBe('todo');
  });

  it('does not evaluate a soft-deleted view', () => {
    const replica = rig(plan);
    const viewId = plan.nextId();
    replica.db.prepare("INSERT INTO views(id, name, kind, source, query, visible_properties, page_size, position, revision, created_at, updated_at, deleted_at) VALUES (?, 'V', 'list', '{\"kind\":\"all\"}', '{}', '[]', 10, 0, 1, ?, ?, ?)").run(viewId, VIEWS_NOW, VIEWS_NOW, VIEWS_NOW);
    expect(() => replica.evaluateView(viewId)).toThrow(/does not exist/);
  });
});

describe('smart collections', () => {
  function withSmart(target: SaveSphereReplica, collectionId: string, query: unknown, name = 'Smart'): string {
    const id = plan.nextId();
    target.db.prepare("INSERT INTO collections(collection_id, kind, name, parent_id, sort, revision, created_at, updated_at) VALUES (?, 'collection', ?, NULL, 50, 1, ?, ?)").run(collectionId, name, VIEWS_NOW, VIEWS_NOW);
    target.db.prepare('INSERT INTO saved_searches(id, name, query, smart_collection_of, position, revision, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 1, ?, ?)').run(id, name, JSON.stringify(query), collectionId, VIEWS_NOW, VIEWS_NOW);
    return id;
  }

  it('lists the members of a collection named by a saved search, read-only, and flags it in the collection list', () => {
    const replica = rig(plan);
    const collectionId = plan.nextId();
    const searchId = withSmart(replica, collectionId, { filters: [and(cond(P.status, 'is', { value: 'todo' }))], sorts: [{ by: 'title', dir: 'asc' }] });
    const flagged = replica.listCollections().find((c) => c.id === collectionId);
    expect(flagged).toMatchObject({ smart: true, smartSearchId: searchId });
    expect(replica.listCollections().filter((c) => c.smart)).toHaveLength(1);
    expect(replica.smartSearchOf(collectionId)).toBe(searchId);

    const todo = live.filter((item) => statusOf.get(item.id) === 'todo');
    const page = replica.collectionMembers(collectionId, { pageSize: 25 });
    expect(page).toMatchObject({ smart: true, savedSearchId: searchId, truncated: false });
    expect(page.rows).toHaveLength(Math.min(25, todo.length));
    const all: string[] = [];
    let cursor: string | null = null;
    do {
      const next: SaveSphereLocalQueryResult & { smart: boolean } = replica.collectionMembers(collectionId, cursor === null ? { pageSize: 25 } : { pageSize: 25, cursor });
      all.push(...ids(next));
      cursor = next.nextCursor;
    } while (cursor !== null);
    expect([...all].sort(byId)).toEqual(todo.map((item) => item.id).sort(byId));
    expect(replica.listItems({ collectionId }).map((item) => item.id)).toEqual(all.slice(0, 50));
    expect(replica.listItems({ collectionId, limit: 10, offset: 5 }).map((item) => item.id)).toEqual(all.slice(5, 15));
    expect(ids(replica.evaluateQuery({ source: { kind: 'collection', id: collectionId }, pageSize: 200 }))).toEqual(all.slice(0, 200));
    expect(replica.collectionCounts().find((c) => c.collectionId === collectionId)).toEqual({ collectionId, count: todo.length, smart: true, truncated: false });
    expect(() => replica.collectionMembers('missing')).toThrow(/does not exist/);
    expect(() => replica.collectionMembers(collectionId, { cursor: 'junk' })).toThrow(ReplicaQueryError);
  });

  it('a smart collection over a computed property lists through the scan, and an ordinary collection lists its subtree', () => {
    const replica = rig(plan);
    const collectionId = plan.nextId();
    withSmart(replica, collectionId, { filters: [and(cond(P.dbl, 'gte', { value: 200 }))], sorts: [{ by: 'property', propertyId: P.dbl, dir: 'desc' }] });
    const members = replica.collectionMembers(collectionId, { pageSize: 200 });
    expect(members.plan).toBe('candidate-scan');
    const expected = live.filter((item) => item.typeId !== null && (estimateOf.get(item.id) ?? -Infinity) * 2 >= 200);
    expect(ids(members)).toEqual(expectedSorted(expected, (id) => (estimateOf.get(id) as number) * 2, 'desc'));

    const root = plan.collections[0] as { id: string };
    const subtree = new Set([root.id]);
    for (let changed = true; changed;) { changed = false; for (const c of plan.collections) if (c.parentId !== null && subtree.has(c.parentId) && !subtree.has(c.id)) { subtree.add(c.id); changed = true; } }
    const ordinary = replica.collectionMembers(root.id, { pageSize: 200 });
    expect(ordinary).toMatchObject({ smart: false, savedSearchId: null });
    const expectedMembers = live.filter((item) => item.collectionIds.some((c) => subtree.has(c))).map((item) => item.id).sort(byId);
    expect([...ids(ordinary)].sort(byId)).toEqual(expectedMembers.slice(0, 200));
    expect(replica.collectionCounts().find((c) => c.collectionId === root.id)).toEqual({ collectionId: root.id, count: expectedMembers.length, smart: false, truncated: false });
  });

  it('a deleted or conflicting saved search no longer makes a collection smart', () => {
    const replica = rig(plan);
    const collectionId = plan.nextId();
    const searchId = withSmart(replica, collectionId, { filters: [and(cond(P.status, 'is', { value: 'todo' }))] });
    replica.db.prepare('UPDATE saved_searches SET deleted_at = ? WHERE id = ?').run(VIEWS_NOW, searchId);
    expect(replica.smartSearchOf(collectionId)).toBeNull();
    expect(replica.listCollections().find((c) => c.id === collectionId)?.smart).toBe(false);
    expect(replica.collectionMembers(collectionId)).toMatchObject({ smart: false, rows: [] });
  });

  it('stops at 5,000 members with the truncated flag, in the list, the pages and the count', () => {
    const big = createViewsPlan({ seed: 55, items: 5600, projectShare: 1 });
    const replica = rig(big);
    const collectionId = big.nextId();
    withSmart(replica, collectionId, { filters: [and({ field: 'type', op: 'kind-is', values: ['note'] })] });
    const notes = big.items.filter((item) => item.trashedAt === null).length;
    expect(notes).toBeGreaterThan(SAVESPHERE_LOCAL_QUERY_CANDIDATE_MAX);
    let served = 0;
    let cursor: string | null = null;
    let last: SaveSphereLocalQueryResult & { smart: boolean } | null = null;
    let pages = 0;
    do {
      last = replica.collectionMembers(collectionId, cursor === null ? { pageSize: 200 } : { pageSize: 200, cursor });
      served += last.rows.length;
      cursor = last.nextCursor;
      pages += 1;
    } while (cursor !== null && pages < 60);
    expect(served).toBe(SAVESPHERE_LOCAL_QUERY_CANDIDATE_MAX);
    expect(last.truncated).toBe(true);
    expect(last.nextCursor).toBeNull();
    expect(replica.collectionCounts().find((c) => c.collectionId === collectionId)).toEqual({ collectionId, count: SAVESPHERE_LOCAL_QUERY_CANDIDATE_MAX, smart: true, truncated: true });
    expect(replica.listItems({ collectionId, limit: 500, offset: 4800 })).toHaveLength(200);
  }, 60_000);
});

describe('the vault is never a source and never returned', () => {
  it('has no vault rows to find: the table refuses one, and no query reaches for a vault kind', () => {
    const replica = rig(plan);
    expect(() => replica.db.prepare("INSERT INTO items(item_id, type, title, revision, created_at, updated_at) VALUES ('v1', 'credential', 'secret', 1, ?, ?)").run(VIEWS_NOW, VIEWS_NOW)).toThrow();
    for (const q of [
      { filters: [and({ field: 'type', op: 'kind-is', values: ['credential'] })] },
      { source: { kind: 'type', id: 'builtin:credential' } },
      { filters: [and({ field: 'type', op: 'kind-is', values: ['secure-note'] })] },
    ]) expect(() => replica.evaluateQuery(q)).toThrow(ReplicaQueryError);
    const everything = replica.evaluateQuery({ pageSize: 200 });
    for (const row of everything.rows) expect(['note', 'file', 'bookmark', 'canvas', 'task', 'journal', 'flashcard', 'person', 'event']).toContain(row.item.type);
  });
});

describe('the replica answer equals the in-memory evaluator on the same data', () => {
  it('agrees page by page on 60 seeded queries through both plans', () => {
    const replica = rig(plan);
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
        scores = new Map((replica.db.prepare(rank.sql).all(...rank.params) as Array<{ item_id: string; score: number }>).map((r) => [r.item_id, r.score]));
      }
      const oracle = viewsOracle(plan, VIEWS_NOW, scores);
      for (let page = 0; page < 6; page++) {
        const expected = evaluateQuery(query, oracle.dataset, oracle.host);
        if (!expected.ok) throw new Error(`oracle refused: ${JSON.stringify(expected.issues)}`);
        const actual = replica.evaluateQuery(query);
        if (actual.plan === 'candidate-scan') scans += 1;
        rows += actual.rows.length;
        expect({ ids: ids(actual), groups: actual.groups, next: actual.nextCursor, volatile: actual.volatile }, `query #${n} page ${page} ${JSON.stringify(query)}`)
          .toEqual({ ids: expected.rows.map((r) => r.id), groups: expected.groups, next: expected.nextCursor, volatile: expected.volatile });
        if (expected.nextCursor === null) break;
        query = { ...query, cursor: expected.nextCursor };
      }
    }
    expect(scans).toBeGreaterThan(20);
    expect(rows).toBeGreaterThan(300);
  }, 60_000);

  it('computes the same cells as the oracle for every visible computed property', () => {
    const replica = rig(plan);
    const oracle = viewsOracle(plan, VIEWS_NOW);
    const result = replica.evaluateQuery({ visibleProperties: [P.dbl, P.big, P.soon, P.total], pageSize: 200 });
    for (const row of result.rows) {
      for (const id of [P.dbl, P.big, P.soon, P.total]) {
        if (row.item.typeId === null) { expect(row.computed[id]).toBeUndefined(); continue; }
        expect(row.computed[id], `${row.item.id} ${id}`).toEqual(oracle.host.computedValue(row.item.id, id));
      }
    }
  });
});

describe('the RPC table serves the same evaluation (the runtime)', () => {
  it('refuses vector search with the hub-only code, an unknown view with not-found and a bad request at the parser', async () => {
    const rig2 = makeRuntimeRig();
    rig2.runtime.start();
    await rig2.runtime.call('savesphere.enable', {});
    await rig2.runtime.call('savesphere.confirm', {});
    const code = async (promise: Promise<unknown>): Promise<string> => { try { await promise; } catch (error) { if (error instanceof SaveSphereRuntimeError) return error.code; throw error; } return 'no-error'; };
    expect(await code(rig2.runtime.call('savesphere.query.evaluate', { query: { text: 'a' }, searchMode: 'hybrid' }))).toBe('hub-only');
    expect(await code(rig2.runtime.call('savesphere.views.evaluate', { viewId: 'nope', searchMode: 'semantic' }))).toBe('hub-only');
    expect(await code(rig2.runtime.call('savesphere.views.evaluate', { viewId: 'nope' }))).toBe('not-found');
    expect(await code(rig2.runtime.call('savesphere.savedSearches.evaluate', { savedSearchId: 'nope' }))).toBe('not-found');
    expect(await code(rig2.runtime.call('savesphere.collections.members', { collectionId: 'nope' }))).toBe('not-found');
    expect(await code(rig2.runtime.call('savesphere.query.evaluate', { query: { filters: [{ mode: 'and', conditions: [{ field: 'nope' }] }] } }))).toBe('invalid-query');
    expect(await code(rig2.runtime.call('savesphere.query.evaluate', { query: { bogus: 1 } }))).toBe('invalid-params');
    expect(await rig2.runtime.call('savesphere.views.list', {})).toEqual([]);
    expect(await rig2.runtime.call('savesphere.savedSearches.list', {})).toEqual([]);
    expect(await rig2.runtime.call('savesphere.collections.counts', {})).toEqual([]);
    const page = await rig2.runtime.call('savesphere.query.evaluate', { query: { pageSize: 5 } });
    expect(page).toMatchObject({ rows: [], groups: [], nextCursor: null, plan: 'sql', volatile: false, truncated: false });
    expect(SAVESPHERE_METHODS['savesphere.views.evaluate'].channel).toBe('dude:savesphere:views:evaluate');
  });
});
