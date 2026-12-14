// 32-SS5, Milestone 1014 (Track A suites): view evaluation PARITY across the four evaluators of one query: the Hub (real `savesphere.db`, real services, materialized computed columns), the desktop Agent replica
// (real replica migrations, formulas evaluated at read time), the Android replica (real Android migrations through the async SQL port) and the in-memory portable evaluator (the "web cache": `evaluateQuery`
// over a plain-JavaScript dataset and the formula engine, no SQLite). ONE seeded plan with REAL formulas and rollups (`views-testing.ts`) is seeded into all four and the same 320 seeded queries run on each,
// every query paged by its keyset cursor to exhaustion. Identical ORDERED ids, identical group buckets, identical computed cells and identical cursors must come back for every page. A second dataset of 5,300
// items checks the smart-collection cap: all three stores list the same first 5,000 and say `truncated`. A vault item is in none of them (the Hub keeps the vault out of `items`; the replicas refuse it).
// Run by `npm run test:electron` (this file is in the `tests/savesphere-*.spec.ts` group; it imports the Hub, Agent and Android code directly).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { evaluateQuery, validateQuery } from '@dude-devtools/savesphere';
import { VIEWS_NOW, createViewsPlan, viewsSeedStatements } from '@dude-devtools/savesphere/views-testing';
import type { ViewsPlan } from '@dude-devtools/savesphere/views-testing';
import { mulberry32 } from '@dude-devtools/savesphere/query-testing';
import { REPLICA_SQL_DIALECT, compileTextRankSql, toFtsQuery } from '@dude-devtools/savesphere';
import { openStructureFixture } from '../apps/hub/src/savesphere/structure/structure-fixture.js';
import { viewsOracle } from '../apps/device-agent/src/savesphere/replica-views-fixtures.js';
import { openRigs, runStatements } from './savesphere-structure-rigs.js';
import type { Rigs } from './savesphere-structure-rigs.js';

const NOW = Date.parse(VIEWS_NOW);
const STAMP = '2026-12-13T00:00:00.000Z';
const QUERIES = 320;
const MAX_PAGES = 80; // 700 seeded items at the smallest page size (10) is up to 70 pages

let fx: ReturnType<typeof openStructureFixture>;
let rigs: Rigs;
const plan: ViewsPlan = createViewsPlan({ seed: 20261214, items: 700 });
const P = plan.prop;

function seedHub(): void {
  const db = fx.db;
  db.exec('BEGIN');
  db.prepare("INSERT INTO item_types(id, name, icon, base_kind, builtin, position, revision, created_at, updated_at) VALUES (?, 'Project', '', 'note', 0, 9, 1, ?, ?)").run(plan.ownerTypeId, STAMP, STAMP);
  for (const def of plan.rawDefs) db.prepare('INSERT INTO property_defs(id, type_id, name, kind, config, builtin, position, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, 1, ?, ?)').run(def.id, def.typeId, def.name, def.kind, def.config, def.position, STAMP, STAMP);
  for (const c of plan.collections) db.prepare('INSERT INTO collections(id, parent_id, name, sort, trashed_at, revision, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, 1, ?, ?)').run(c.id, c.parentId, c.name, c.sort, STAMP, STAMP);
  const tagIds = new Map<string, string>();
  for (const item of plan.items) for (const tag of item.tags) if (!tagIds.has(tag)) { tagIds.set(tag, `tag-${tag}`); db.prepare('INSERT INTO tags(id, name, created_at) VALUES (?, ?, ?)').run(`tag-${tag}`, tag, STAMP); }
  for (const item of plan.items) {
    db.prepare('INSERT INTO items(id, type, type_id, title, pinned, archived, needs_review, trashed_at, revision, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0, 0, ?, 1, ?, ?)').run(item.id, item.type, item.typeId, item.title, item.trashedAt, item.createdAt, item.updatedAt);
    for (const tag of item.tags) db.prepare('INSERT INTO item_tags(item_id, tag_id, added_at) VALUES (?, ?, ?)').run(item.id, tagIds.get(tag)!, STAMP);
    for (const coll of item.collectionIds) db.prepare('INSERT INTO collection_members(item_id, collection_id, added_at) VALUES (?, ?, ?)').run(item.id, coll, STAMP);
    if (item.block !== null) db.prepare("INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES (?, 0, 'b0', 'paragraph', ?, 'h')").run(item.id, item.block);
  }
  for (const v of plan.values) {
    const k = v.kind;
    db.prepare('INSERT INTO item_properties(item_id, property_id, value_text, value_number, value_bool, value_date, value_json, revision, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)').run(
      v.itemId, v.propertyId, k === 'text' ? (v.value as string) : null, k === 'number' ? (v.value as number) : null, k === 'checkbox' ? ((v.value as boolean) ? 1 : 0) : null, k === 'date' ? (v.value as string) : null,
      k === 'select' || k === 'relation' ? JSON.stringify(v.value) : null, STAMP);
  }
  db.exec('COMMIT');
}

beforeAll(async () => {
  fx = openStructureFixture();
  fx.advance(NOW - fx.now());
  seedHub();
  // A saved view that filters and sorts on computed properties makes the Hub MATERIALIZE them: its ad hoc queries then take the one-statement plan where the replicas evaluate at read time.
  fx.structure.views.create({
    name: 'Materialize', kind: 'table',
    query: { filters: [{ conditions: [{ field: 'property', propertyId: P.big, op: 'is', value: true }, { field: 'property', propertyId: P.total, op: 'gt', value: 10 }] }], sorts: [{ by: 'property', propertyId: P.dbl, dir: 'desc' }, { by: 'property', propertyId: P.total, dir: 'asc' }] },
  }, fx.owner);
  while (!fx.structure.computed.recomputeStep().done) { /* backfill */ }
  rigs = await openRigs(null, () => new Date(NOW));
  runStatements(rigs.agentDb as never, viewsSeedStatements(plan));
  runStatements(rigs.androidSql.db as never, viewsSeedStatements(plan));
}, 120_000);
afterAll(async () => { await rigs?.close(); fx?.close(); });

// ---- The query plan --------------------------------------------------------------------------------------------------------------------------------

const rand = mulberry32(20261215);
const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)] as T;
const int = (lo: number, hi: number): number => lo + Math.floor(rand() * (hi - lo + 1));
const day = (offset: number): string => new Date(NOW + offset * 86_400_000).toISOString().slice(0, 10);
const liveIds = plan.items.filter((i) => i.trashedAt === null).map((i) => i.id);
const STATUS = ['todo', 'doing', 'done', 'cancelled'];

function condition(): Record<string, unknown> {
  const f = pick(['est', 'est', 'status', 'due', 'done', 'related', 'dbl', 'dbl', 'big', 'soon', 'total', 'total', 'notes', 'tags', 'collections', 'kind', 'created']);
  const base = (name: keyof typeof P) => ({ field: 'property', propertyId: P[name] });
  switch (f) {
    case 'est': { const op = pick(['gt', 'lt', 'between', 'eq', 'empty', 'not-empty', 'gte']); return op === 'between' ? { ...base('estimate'), op, from: int(-5, 40), to: int(41, 120) } : op === 'empty' || op === 'not-empty' ? { ...base('estimate'), op } : { ...base('estimate'), op, value: pick([0, 10, 50, 100]) }; }
    case 'status': { const op = pick(['is', 'is-not', 'any-of', 'empty', 'not-empty']); return op === 'any-of' ? { ...base('status'), op, values: [pick(STATUS), pick(STATUS)] } : op === 'empty' || op === 'not-empty' ? { ...base('status'), op } : { ...base('status'), op, value: pick(STATUS) }; }
    case 'due': { const op = pick(['before', 'after', 'between', 'relative', 'empty']); return op === 'between' ? { ...base('due'), op, from: day(-30), to: day(int(0, 40)) } : op === 'relative' ? { ...base('due'), op, relative: pick(['next-days', 'past-days']), days: int(1, 60) } : op === 'empty' ? { ...base('due'), op } : { ...base('due'), op, value: day(int(-30, 30)) }; }
    case 'done': return { ...base('done'), op: 'is', value: rand() < 0.5 };
    case 'related': { const op = pick(['has', 'empty', 'not-empty', 'has-any']); return op === 'has' ? { ...base('related'), op, value: pick(liveIds) } : op === 'has-any' ? { ...base('related'), op, values: [pick(liveIds), pick(liveIds), pick(liveIds)] } : { ...base('related'), op }; }
    case 'dbl': { const op = pick(['gt', 'lte', 'empty', 'between']); return op === 'between' ? { ...base('dbl'), op, from: 0, to: int(20, 200) } : op === 'empty' ? { ...base('dbl'), op } : { ...base('dbl'), op, value: pick([0, 20, 100]) }; }
    case 'big': return { ...base('big'), op: 'is', value: rand() < 0.6 };
    case 'soon': return { ...base('soon'), op: pick(['gt', 'lte']), value: pick([-10, 0, 10]) };
    case 'total': { const op = pick(['gt', 'lte', 'empty', 'not-empty']); return op === 'empty' || op === 'not-empty' ? { ...base('total'), op } : { ...base('total'), op, value: pick([5, 20, 60]) }; }
    case 'notes': { const op = pick(['contains', 'empty', 'not-empty']); return op === 'contains' ? { ...base('notes'), op, value: pick(['a', 'eta', 'ta', 'zz', 'gamma']) } : { ...base('notes'), op }; }
    case 'tags': return rand() < 0.5 ? { field: 'tags', op: 'has', value: pick(['red', 'green', 'blue']) } : { field: 'tags', op: pick(['has-any', 'has-all']), values: [pick(['red', 'work']), pick(['home', 'blue'])] };
    case 'collections': return { field: 'collections', op: pick(['in', 'in-descendants']), values: [pick(plan.collections).id] };
    case 'kind': return { field: 'type', op: 'kind-is', values: [pick(['note', 'task'])] };
    default: return { field: 'date', dateField: pick(['created', 'updated']), op: pick(['before', 'after']), value: day(int(-200, -5)) };
  }
}

function genQuery(): Record<string, unknown> {
  const q: Record<string, unknown> = { pageSize: pick([10, 25, 50, 100, 200]) };
  const source = rand();
  if (source < 0.15) q.source = { kind: 'type', id: pick([plan.ownerTypeId, 'builtin:task']) };
  else if (source < 0.25) q.source = { kind: 'collection', id: pick(plan.collections).id };
  if (rand() < 0.25) q.text = pick(['alpha', 'beta gamma', '"delta epsilon"', 'zeta OR eta', 'kappa', 'theta iota']);
  if (rand() < 0.8) q.filters = Array.from({ length: int(1, 2) }, () => ({ mode: pick(['and', 'or', 'or']), conditions: Array.from({ length: int(1, 3) }, condition) }));
  if (rand() < 0.8) {
    const sorts: Array<Record<string, unknown>> = [];
    for (let i = 0; i < int(1, 3); i++) {
      const by = pick(['title', 'created', 'updated', 'property', 'property', 'property']);
      if (by === 'property') sorts.push({ by, propertyId: P[pick(['estimate', 'notes', 'status', 'due', 'dbl', 'big', 'total', 'done'] as const)], dir: pick(['asc', 'desc']) }); else sorts.push({ by, dir: pick(['asc', 'desc']) });
    }
    q.sorts = sorts;
  }
  if (rand() < 0.3) { const name = pick(['status', 'done', 'due'] as const); q.group = name === 'due' ? { propertyId: P.due, bucket: pick(['day', 'week', 'month']) } : { propertyId: P[name] }; }
  if (rand() < 0.4) q.visibleProperties = [P.dbl, P.total, P.big, P.estimate];
  return q;
}

// ---- The four evaluators ---------------------------------------------------------------------------------------------------------------------------

interface Page { ids: string[]; groups: unknown; nextCursor: string | null; cells: unknown[]; volatile: boolean }
const shape = (result: { rows: Array<{ item: { id: string }; computed?: Record<string, unknown> }>; groups: unknown; nextCursor: string | null; volatile: boolean }): Page => ({
  ids: result.rows.map((r) => r.item.id), groups: result.groups, nextCursor: result.nextCursor, volatile: result.volatile, cells: result.rows.map((r) => r.computed === undefined ? {} : Object.fromEntries(Object.entries(r.computed).sort(([a], [b]) => (a < b ? -1 : 1)))),
});

const evaluators: Record<string, (raw: Record<string, unknown>) => Promise<Page>> = {
  hub: async (raw) => shape(fx.structure.queries.evaluate(raw) as never),
  agent: async (raw) => shape(rigs.agent.evaluateQuery(raw) as never),
  android: async (raw) => shape((await rigs.android.evaluateQuery(raw)) as never),
};

const itemsById = new Map(plan.items.map((i) => [i.id, i]));
const defTypeId = new Map(plan.rawDefs.map((d) => [d.id, d.typeId]));
const appliesToItem = (itemId: string, propertyId: string): boolean => { const item = itemsById.get(itemId)!; return (item.typeId ?? `builtin:${item.type}`) === defTypeId.get(propertyId); };

/** The in-memory evaluator: the portable engine over a plain dataset (full text scores come from the Agent's FTS so a text query has a relevance to sort by). */
function memory(raw: Record<string, unknown>): Page {
  const validated = validateQuery(raw, plan.defs);
  if (!validated.ok) throw new Error(`the in-memory evaluator refused ${JSON.stringify(validated.issues)}`);
  const match = validated.query.text === '' ? null : toFtsQuery(validated.query.text);
  let scores: Map<string, number> | null = null;
  if (match !== null) {
    const rank = compileTextRankSql(match, REPLICA_SQL_DIALECT);
    scores = new Map((rigs.agentDb.prepare(rank.sql).all(...(rank.params as never[])) as unknown as Array<{ item_id: string; score: number }>).map((r) => [r.item_id, r.score]));
  }
  const { dataset, host } = viewsOracle(plan, VIEWS_NOW, scores);
  const result = evaluateQuery(validated.query, dataset, host);
  if (!result.ok) throw new Error(`the in-memory evaluator failed ${JSON.stringify(result.issues)}`);
  const visible = validated.query.visibleProperties.filter((id) => plan.defs.find((d) => d.id === id)?.resultType !== undefined);
  return {
    ids: result.rows.map((r) => r.id), groups: result.groups, nextCursor: result.nextCursor, volatile: result.volatile,
    // A computed property of another type has no cell to show (the Hub, Agent and Android evaluators all omit it), so the oracle omits it too.
    cells: result.rows.map((r) => Object.fromEntries(visible.filter((id) => appliesToItem(r.id, id)).map((id) => [id, host.computedValue(r.id, id)]).sort(([a], [b]) => ((a as string) < (b as string) ? -1 : 1)))),
  };
}
evaluators.memory = async (raw) => memory(raw);

async function exhaust(name: string, raw: Record<string, unknown>): Promise<Page[]> {
  const pages: Page[] = [];
  let cursor: string | null = null;
  for (let n = 0; n < MAX_PAGES; n++) {
    const page = await evaluators[name]!(cursor === null ? raw : { ...raw, cursor });
    pages.push(page);
    if (page.nextCursor === null) break;
    cursor = page.nextCursor;
  }
  return pages;
}

describe(`${QUERIES} seeded queries on four evaluators`, () => {
  it('return identical ordered ids, group buckets, computed cells and cursors page by page, to exhaustion', async () => {
    const stats = { queries: 0, pages: 0, rows: 0, nonEmpty: 0, exhausted: 0, computedFilters: 0, groups: 0, text: 0, volatile: 0, multiPage: 0, withCells: 0 };
    const computedIds = new Set([P.dbl, P.big, P.soon, P.total]);
    const started = performance.now();
    for (let n = 0; n < QUERIES; n++) {
      const raw = genQuery();
      const validated = validateQuery(raw, plan.defs);
      expect(validated.ok, `the generated query #${n} must be valid: ${JSON.stringify(validated.ok ? [] : validated.issues)} ${JSON.stringify(raw)}`).toBe(true);
      const expected = await exhaust('memory', raw);
      for (const name of ['hub', 'agent', 'android']) {
        const actual = await exhaust(name, raw);
        // Page-by-page (ids, groups, cursors, cells), so a mismatch names the first page that differs.
        expect(actual.length, `${name} page count of query #${n} ${JSON.stringify(raw)}`).toBe(expected.length);
        actual.forEach((page, i) => {
          expect(page.ids, `${name} ids, page ${i}, query #${n} ${JSON.stringify(raw)}`).toEqual(expected[i]!.ids);
          expect(page.groups, `${name} groups, page ${i}, query #${n}`).toEqual(expected[i]!.groups);
          expect(page.nextCursor, `${name} cursor, page ${i}, query #${n}`).toEqual(expected[i]!.nextCursor);
          expect(page.cells, `${name} computed cells, page ${i}, query #${n}`).toEqual(expected[i]!.cells);
          expect(page.volatile, `${name} volatile flag, query #${n}`).toBe(expected[i]!.volatile);
        });
        // The union of the pages is the whole answer: no id twice, no id from outside the seeded plan (a vault id could not be here).
        const union = actual.flatMap((p) => p.ids);
        expect(new Set(union).size, `${name} repeated an id across pages, query #${n}`).toBe(union.length);
        for (const id of union) expect(liveIdsAndTrashed.has(id), `${name} returned an unknown id`).toBe(true);
      }
      stats.queries += 1;
      stats.pages += expected.length;
      const total = expected.reduce((sum, p) => sum + p.ids.length, 0);
      stats.rows += total;
      if (total > 0) stats.nonEmpty += 1;
      if (expected[expected.length - 1]!.nextCursor === null) stats.exhausted += 1;
      if (expected.length > 1) stats.multiPage += 1;
      if (JSON.stringify(raw.filters ?? []).split('"').some((s) => computedIds.has(s)) || JSON.stringify(raw.sorts ?? []).split('"').some((s) => computedIds.has(s))) stats.computedFilters += 1;
      if (raw.group !== undefined) stats.groups += 1;
      if (raw.text !== undefined) stats.text += 1;
      if (expected.some((p) => p.volatile)) stats.volatile += 1;
      if (raw.visibleProperties !== undefined && total > 0) stats.withCells += 1;
    }
    // The run is only meaningful if the queries reached rows, computed properties, groups, text, the volatile clock and more than one page.
    expect(stats.queries).toBe(QUERIES);
    expect(stats.exhausted).toBeGreaterThanOrEqual(QUERIES - 5);
    expect(stats.nonEmpty).toBeGreaterThan(200);
    expect(stats.computedFilters).toBeGreaterThan(80);
    expect(stats.groups).toBeGreaterThan(50);
    expect(stats.text).toBeGreaterThan(50);
    expect(stats.volatile).toBeGreaterThan(15);
    expect(stats.multiPage).toBeGreaterThan(40);
    expect(stats.withCells).toBeGreaterThan(40);
    expect(performance.now() - started).toBeLessThan(120_000);
  }, 180_000);
});

const liveIdsAndTrashed = new Set(plan.items.map((i) => i.id));

// ---- The smart-collection cap ----------------------------------------------------------------------------------------------------------------------

describe('a smart collection stops at 5,000 members on every store', () => {
  it('lists the same first 5,000 ids in the same order on the Hub, the Agent replica and the Android replica, and says it was truncated', async () => {
    const hub = openStructureFixture();
    const agent = await openRigs(null, () => new Date(NOW));
    try {
      const TOTAL = 5300;
      const stamp = STAMP;
      const ids = Array.from({ length: TOTAL }, (_, i) => `0198f8a0-1000-7000-8000-${i.toString(16).padStart(12, '0')}`);
      hub.db.exec('BEGIN');
      for (const [i, id] of ids.entries()) hub.db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES(?, 'task', ?, ?, ?)").run(id, `Task ${String(i).padStart(5, '0')}`, stamp, stamp);
      hub.db.exec('COMMIT');
      const search = hub.structure.savedSearches.create({ name: 'Everything', query: { sorts: [{ by: 'title', dir: 'asc' }] } }, hub.owner);
      const smart = hub.structure.smartCollections.create(search.id, {}, hub.owner);
      const stmts: Array<{ sql: string; params: Array<string | number | null> }> = [];
      for (const [i, id] of ids.entries()) stmts.push({ sql: "INSERT INTO items(item_id, type, title, pinned, archived, needs_review, revision, created_at, updated_at) VALUES (?, 'task', ?, 0, 0, 0, 1, ?, ?)", params: [id, `Task ${String(i).padStart(5, '0')}`, stamp, stamp] });
      stmts.push({ sql: "INSERT INTO collections(collection_id, kind, name, parent_id, sort, revision, created_at, updated_at, trashed_at) VALUES (?, 'collection', 'Everything', NULL, 0, 1, ?, ?, NULL)", params: [smart.collection.id, stamp, stamp] });
      stmts.push({ sql: "INSERT INTO saved_searches(id, name, query, smart_collection_of, position, revision, created_at, updated_at) VALUES (?, 'Everything', ?, ?, 0, 2, ?, ?)", params: [search.id, JSON.stringify({ sorts: [{ by: 'title', dir: 'asc' }] }), smart.collection.id, stamp, stamp] });
      runStatements(agent.agentDb as never, stmts);
      runStatements(agent.androidSql.db as never, stmts);

      const walk = async (page: (cursor: string | null) => Promise<{ ids: string[]; nextCursor: string | null; truncated: boolean }>): Promise<{ ids: string[]; truncated: boolean }> => {
        const out: string[] = [];
        let cursor: string | null = null;
        let truncated = false;
        for (let n = 0; n < 40; n++) {
          const p = await page(cursor);
          out.push(...p.ids);
          truncated ||= p.truncated;
          if (p.nextCursor === null) break;
          cursor = p.nextCursor;
        }
        return { ids: out, truncated };
      };
      const asPage = (r: { rows: Array<{ item: { id: string } }>; nextCursor: string | null; truncated: boolean }) => ({ ids: r.rows.map((x) => x.item.id), nextCursor: r.nextCursor, truncated: r.truncated });
      const onHub = await walk(async (c) => asPage(hub.structure.smartCollections.members(smart.collection.id, { cursor: c, pageSize: 200 }) as never));
      const onAgent = await walk(async (c) => asPage(agent.agent.collectionMembers(smart.collection.id, { cursor: c, pageSize: 200 }) as never));
      const onAndroid = await walk(async (c) => asPage((await agent.android.collectionMembers(smart.collection.id, { cursor: c, pageSize: 200 })) as never));
      expect(onHub.ids).toHaveLength(5000);
      expect(onHub.truncated).toBe(true);
      expect(onAgent.ids).toEqual(onHub.ids);
      expect(onAndroid.ids).toEqual(onHub.ids);
      expect(onAgent.truncated).toBe(true);
      expect(onAndroid.truncated).toBe(true);
      // The first 5,000 by title are the first 5,000 seeded (the title order is the seed order).
      expect(onHub.ids).toEqual(ids.slice(0, 5000));
      // The counts agree too.
      const counts = agent.agent.collectionCounts().find((c) => c.collectionId === smart.collection.id)!;
      expect(counts).toMatchObject({ count: 5000, smart: true, truncated: true });
      expect((await agent.android.collectionCounts()).find((c) => c.collectionId === smart.collection.id)).toMatchObject({ count: 5000, smart: true, truncated: true });
    } finally {
      await agent.close();
      hub.close();
    }
  }, 120_000);
});
