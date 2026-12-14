import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  HUB_SQL_DIALECT, compileQuerySql, compileTextRankSql, evaluateQuery, expandSavedSearch, pageFromSqlRows, propertyValueFromColumns, toFtsQuery, validateQuery,
} from '@dude-devtools/savesphere';
import type { ItemPropertyValue, QueryDataset, QueryHost, QueryItem, SavesphereQuery, SqlPlan } from '@dude-devtools/savesphere';
import {
  QUERY_CANDIDATE_SCAN_MAX, QUERY_CONDITIONS_PER_GROUP_MAX, QUERY_ERROR_CODES, QUERY_OPERAND_TEXT_MAX_LENGTH, QUERY_RELATIVE_DAYS_MAX, QUERY_TEXT_MAX_LENGTH, QUERY_VALUES_PER_CONDITION_MAX, DATE_BUCKETS,
  DATE_OPERATORS, INBOX_STATES, ITEM_FLAGS, PROPERTY_OPERATORS, RELATIVE_DATES, VIEW_PAGE_SIZE_MAX,
} from '@dude-devtools/savesphere';
import {
  SAVESPHERE_QUERY_CANDIDATE_SCAN_MAX, SAVESPHERE_QUERY_DATE_BUCKETS, SAVESPHERE_QUERY_DATE_OPERATORS, SAVESPHERE_QUERY_INBOX_STATES, SAVESPHERE_QUERY_ISSUE_CODES, SAVESPHERE_QUERY_ITEM_FLAGS, SAVESPHERE_QUERY_LIMITS,
  SAVESPHERE_QUERY_PROPERTY_OPERATORS, SAVESPHERE_QUERY_RELATIVE_DATES, SAVESPHERE_STRUCTURE_LIMITS,
} from '@dude-devtools/contracts/hub';
import { PARITY_NOW, PARITY_STAMP, createParityKit } from '@dude-devtools/savesphere/query-testing';
import { openNotesFixture } from '../notes-fixture.js';

/**
 * The SQL-versus-evaluator parity spec (32-SS5, Milestone 1011, PD-246): the compiled SQL on the REAL Hub migrations and the in-memory evaluator must return the same ordered pages, group buckets and cursors
 * for every query. A seeded, deterministic random query generator (the seed is fixed, so a failure reproduces) runs 600+ queries over a seeded dataset of several hundred items (every item kind, every
 * property kind, tags, nested collections, links, inbox, trash, FTS text), each paged to its end (or 12 pages) with a small random page size so the keyset cursor is exercised on every page. The same queries
 * also run through the `candidate-scan` plan (computed properties NOT materialized: SQL candidates, then the residual in memory) and must agree with the full in-memory evaluation.
 */

const ITEM_COUNT = 420;
const NOW = PARITY_NOW;

let fx: ReturnType<typeof openNotesFixture>;
const kit = createParityKit(20261213, ITEM_COUNT);
const plan = kit.plan;
const seed = { defs: plan.defs, prop: plan.prop, itemIds: plan.itemIds };

beforeAll(() => {
  fx = openNotesFixture();
  const db = fx.db;
  db.exec('BEGIN');
  const stamp = PARITY_STAMP;
  for (const type of plan.ownerTypes) db.prepare("INSERT INTO item_types(id, name, icon, base_kind, builtin, position, revision, created_at, updated_at) VALUES (?, ?, '', 'note', 0, 9, 1, ?, ?)").run(type.id, type.name, stamp, stamp);
  for (const def of plan.rawDefs) db.prepare('INSERT INTO property_defs(id, type_id, name, kind, config, builtin, position, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, 1, ?, ?)').run(def.id, def.typeId, def.name, def.kind, def.config, def.position, stamp, stamp);
  for (const c of plan.collections) db.prepare('INSERT INTO collections(id, parent_id, name, sort, trashed_at, revision, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, 1, ?, ?)').run(c.id, c.parentId, c.name, c.sort, stamp, stamp);
  const tagIds = new Map(plan.tags.map((t) => [t.name, t.id]));
  for (const t of plan.tags) db.prepare('INSERT INTO tags(id, name, created_at) VALUES (?, ?, ?)').run(t.id, t.name, stamp);
  const insertItem = db.prepare(
    `INSERT INTO items(id, type, type_id, title, pinned, archived, needs_review, trashed_at, revision, created_at, updated_at, inbox_at, inbox_reason, snoozed_until)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
  );
  for (const item of plan.items) {
    insertItem.run(item.id, item.type, item.typeId, item.title, item.pinned ? 1 : 0, item.archived ? 1 : 0, item.needsReview ? 1 : 0, item.trashedAt, item.createdAt, item.updatedAt, item.inboxAt, item.inboxAt === null ? null : 'capture', item.snoozedUntil);
    for (const tag of item.tags) db.prepare('INSERT INTO item_tags(item_id, tag_id, added_at) VALUES (?, ?, ?)').run(item.id, tagIds.get(tag)!, stamp);
    for (const coll of item.collectionIds) db.prepare('INSERT INTO collection_members(item_id, collection_id, added_at) VALUES (?, ?, ?)').run(item.id, coll, stamp);
    if (item.block !== null) db.prepare("INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES (?, 0, 'b0', 'paragraph', ?, 'h')").run(item.id, item.block);
  }
  const insertProp = db.prepare('INSERT INTO item_properties(item_id, property_id, value_text, value_number, value_bool, value_date, value_json, revision, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)');
  for (const v of plan.values) {
    const k = v.kind;
    insertProp.run(v.itemId, v.propertyId, k === 'text' || k === 'url' ? (v.value as string) : null, k === 'number' ? (v.value as number) : null, k === 'checkbox' ? ((v.value as boolean) ? 1 : 0) : null,
      k === 'date' ? (v.value as string) : null, k === 'select' || k === 'multi-select' || k === 'relation' ? JSON.stringify(v.value) : null, stamp);
  }
  for (const l of plan.links) db.prepare("INSERT INTO links(id, from_item_id, to_item_id, target_text, kind, source, created_at) VALUES (?, ?, ?, ?, ?, 'manual', ?)").run(l.id, l.from, l.to, l.to === null ? 'ghost' : null, l.kind, stamp);
  db.exec('COMMIT');
}, 120_000);

afterAll(() => fx?.close());

// ---- The host: a stored-value dataset read back from the database ------------------------------------------------------------------------------------

const valueMap = (): Map<string, ItemPropertyValue> => {
  const map = new Map<string, ItemPropertyValue>();
  const defKinds = new Map(plan.rawDefs.map((d) => [d.id, d.kind]));
  const rows = fx.db.prepare('SELECT item_id, property_id, value_text, value_number, value_bool, value_date, value_json FROM item_properties').all() as unknown as Array<Record<string, unknown>>;
  for (const row of rows) {
    const kind = defKinds.get(row.property_id as string) as 'text';
    const value = propertyValueFromColumns(kind, {
      valueText: row.value_text as string | null, valueNumber: row.value_number as number | null, valueBool: row.value_bool as 0 | 1 | null, valueDate: row.value_date as string | null, valueJson: row.value_json as string | null,
    });
    if (value !== null) map.set(`${row.item_id as string}\u0000${row.property_id as string}`, value);
  }
  return map;
};

function buildDataset(restrictTo: ReadonlySet<string> | null, scores: Map<string, number> | null): QueryDataset {
  const db = fx.db;
  const values = valueMap();
  const tags = new Map<string, string[]>();
  for (const row of db.prepare('SELECT it.item_id AS item_id, t.name AS name FROM item_tags it JOIN tags t ON t.id = it.tag_id').all() as unknown as Array<{ item_id: string; name: string }>) tags.set(row.item_id, [...(tags.get(row.item_id) ?? []), row.name]);
  const members = new Map<string, string[]>();
  for (const row of db.prepare('SELECT item_id, collection_id FROM collection_members').all() as unknown as Array<{ item_id: string; collection_id: string }>) members.set(row.item_id, [...(members.get(row.item_id) ?? []), row.collection_id]);
  const rows = db.prepare('SELECT id, type, type_id, title, pinned, archived, needs_review, trashed_at, created_at, updated_at, inbox_at, snoozed_until FROM items').all() as unknown as Array<Record<string, unknown>>;
  const items: QueryItem[] = rows.filter((row) => restrictTo === null || restrictTo.has(row.id as string)).map((row) => ({
    id: row.id as string, type: row.type as string, typeId: row.type_id as string | null, title: row.title as string, pinned: row.pinned === 1, archived: row.archived === 1, needsReview: row.needs_review === 1,
    trashedAt: row.trashed_at as string | null, createdAt: row.created_at as string, updatedAt: row.updated_at as string, inboxAt: row.inbox_at as string | null, snoozedUntil: row.snoozed_until as string | null,
    tags: tags.get(row.id as string) ?? [], collectionIds: members.get(row.id as string) ?? [],
  }));
  return {
    items,
    collections: (db.prepare('SELECT id, parent_id FROM collections').all() as unknown as Array<{ id: string; parent_id: string | null }>).map((c) => ({ id: c.id, parentId: c.parent_id })),
    links: (db.prepare('SELECT l.from_item_id AS f, l.to_item_id AS t, (s.trashed_at IS NULL) AS live FROM links l JOIN items s ON s.id = l.from_item_id').all() as unknown as Array<{ f: string; t: string | null; live: number }>).map((l) => ({ fromItemId: l.f, toItemId: l.t, fromLive: l.live === 1 })),
    defs: plan.defs,
    valueOf: (itemId, propertyId) => values.get(`${itemId}\u0000${propertyId}`),
    textScores: (match) => {
      if (scores !== null) return scores;
      const rank = compileTextRankSql(match, HUB_SQL_DIALECT);
      const out = new Map<string, number>();
      for (const row of db.prepare(rank.sql).all(...rank.params) as unknown as Array<{ item_id: string; score: number }>) out.set(row.item_id, row.score);
      return out;
    },
  };
}

const makeHost = (dataset: QueryDataset): QueryHost => kit.host(dataset.valueOf);
const materializedMap = (): Map<string, string> => kit.materialized('id');
const genQuery = (): Record<string, unknown> => kit.query();

// ---- Paging both ways ---------------------------------------------------------------------------------------------------------------------------

interface Page { ids: string[]; groups: Array<{ key: string | null; itemIds: string[] }>; nextCursor: string | null }
const MAX_PAGES = 12;

function sqlPage(query: SavesphereQuery, materialized: ReadonlyMap<string, string> | undefined, dataset: QueryDataset, host: QueryHost): { page: Page; plan: string; volatile: boolean } {
  const compiled = compileQuerySql(query, { dialect: HUB_SQL_DIALECT, now: NOW, defs: seed.defs, ...(materialized === undefined ? {} : { materialized }) });
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.issues));
  if (compiled.plan === 'sql') {
    const rows = fx.db.prepare(compiled.sql).all(...compiled.params) as unknown as Array<Record<string, unknown>>;
    return { page: pageFromSqlRows(compiled as SqlPlan, rows), plan: 'sql', volatile: compiled.volatile };
  }
  const rows = fx.db.prepare(compiled.sql).all(...compiled.params) as unknown as Array<{ id: string; score?: number }>;
  const ids = new Set(rows.map((row) => row.id));
  const scores = compiled.hasScore ? new Map(rows.map((row) => [row.id, row.score as number])) : null;
  const restricted = buildDataset(ids, scores);
  const result = evaluateQuery(compiled.residual, restricted, makeHost(restricted), { preFiltered: true, identity: query });
  void dataset;
  void host;
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return { page: { ids: result.rows.map((row) => row.id), groups: result.groups, nextCursor: result.nextCursor }, plan: 'candidate-scan', volatile: result.volatile };
}

function memoryPage(query: SavesphereQuery, dataset: QueryDataset, host: QueryHost): Page & { volatile: boolean } {
  const result = evaluateQuery(query, dataset, host);
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return { ids: result.rows.map((row) => row.id), groups: result.groups, nextCursor: result.nextCursor, volatile: result.volatile };
}

const stats = { queries: 0, pages: 0, rows: 0, nonEmpty: 0, scan: 0, sql: 0, text: 0, grouped: 0, multiPage: 0 };

function runQuery(raw: Record<string, unknown>, materialized: ReadonlyMap<string, string> | undefined, dataset: QueryDataset, host: QueryHost, label: string): void {
  const validated = validateQuery(raw, seed.defs);
  if (!validated.ok) throw new Error(`${label}: the generated query was refused ${JSON.stringify(validated.issues)} ${JSON.stringify(raw)}`);
  let query: SavesphereQuery = validated.query;
  stats.queries += 1;
  if (query.text !== '') stats.text += 1;
  if (query.group !== null) stats.grouped += 1;
  for (let pageNo = 0; pageNo < MAX_PAGES; pageNo++) {
    const expected = memoryPage(query, dataset, host);
    const actual = sqlPage(query, materialized, dataset, host);
    const context = `${label} page ${pageNo} ${JSON.stringify(query)}`;
    expect(actual.page.ids, context).toEqual(expected.ids);
    expect(actual.page.groups, context).toEqual(expected.groups);
    expect(actual.page.nextCursor, context).toEqual(expected.nextCursor);
    expect(actual.volatile, context).toBe(expected.volatile);
    stats.pages += 1;
    stats.rows += expected.ids.length;
    if (actual.plan === 'sql') stats.sql += 1; else stats.scan += 1;
    if (expected.ids.length > 0) stats.nonEmpty += 1;
    if (expected.nextCursor === null) return;
    if (pageNo === 0) stats.multiPage += 1;
    query = { ...query, cursor: expected.nextCursor };
  }
}

describe('SQL versus in-memory evaluator parity on the real Hub migrations', { timeout: 300_000 }, () => {
  it('returns the same ordered pages, groups and cursors for 600 seeded random queries (computed properties materialized)', () => {
    const dataset = buildDataset(null, null);
    const host = makeHost(dataset);
    const materialized = materializedMap();
    for (let i = 0; i < 600; i++) runQuery(genQuery(), materialized, dataset, host, `materialized #${i}`);
    if (process.env.PARITY_STATS === '1') console.log(JSON.stringify(stats));
    // The generator must exercise the interesting paths, not vacuously agree on empty results.
    expect(stats.queries).toBeGreaterThanOrEqual(600);
    expect(stats.nonEmpty).toBeGreaterThan(400);
    expect(stats.multiPage).toBeGreaterThan(60);
    expect(stats.text).toBeGreaterThan(100);
    expect(stats.grouped).toBeGreaterThan(100);
  });

  it('returns the same pages through the candidate-scan plan (computed properties not materialized: SQL candidates, then the residual in memory)', () => {
    const dataset = buildDataset(null, null);
    const host = makeHost(dataset);
    const before = { ...stats };
    kit.reseed(777);
    for (let i = 0; i < 300; i++) runQuery(genQuery(), undefined, dataset, host, `scan #${i}`);
    expect(stats.scan - before.scan).toBeGreaterThan(150);
    expect(stats.sql - before.sql).toBeGreaterThan(50);
  });

  it('keeps the dataset honest: every item kind, property kind and the vault exclusion are present', () => {
    const count = (sql: string): number => (fx.db.prepare(sql).get() as { n: number }).n;
    expect(count('SELECT COUNT(*) AS n FROM items')).toBe(ITEM_COUNT);
    expect(count('SELECT COUNT(DISTINCT type) AS n FROM items')).toBe(9);
    expect(count('SELECT COUNT(*) AS n FROM items WHERE trashed_at IS NOT NULL')).toBeGreaterThan(20);
    expect(count('SELECT COUNT(*) AS n FROM items WHERE inbox_at IS NOT NULL')).toBeGreaterThan(40);
    expect(count('SELECT COUNT(*) AS n FROM links')).toBe(plan.links.length);
    expect(count('SELECT COUNT(DISTINCT property_id) AS n FROM item_properties')).toBe(9);
    expect(count('SELECT COUNT(*) AS n FROM doc_blocks')).toBeGreaterThan(100);
  });

  it('expands a saved-search source into the same ordered result as the equivalent single query', () => {
    const dataset = buildDataset(null, null);
    const host = makeHost(dataset);
    const saved = validateQuery({ text: 'alpha', filters: [{ conditions: [{ field: 'tags', op: 'has-any', values: ['red', 'blue'] }] }], sorts: [{ by: 'relevance' }] }, seed.defs);
    const outer = validateQuery({ source: { kind: 'saved-search', id: '01990000-0000-7000-8000-000000000001' }, filters: [{ conditions: [{ field: 'flag', flag: 'pinned', value: false }] }], pageSize: 7 }, seed.defs);
    const flat = validateQuery({ text: 'alpha', filters: [{ conditions: [{ field: 'tags', op: 'has-any', values: ['red', 'blue'] }] }, { conditions: [{ field: 'flag', flag: 'pinned', value: false }] }], sorts: [{ by: 'relevance' }], pageSize: 7 }, seed.defs);
    if (!saved.ok || !outer.ok || !flat.ok) throw new Error('queries refused');
    const expanded = expandSavedSearch(outer.query, saved.query);
    if (!expanded.ok) throw new Error('expansion refused');
    expect(expanded.query).toEqual(flat.query);
    const a = memoryPage(expanded.query, dataset, host);
    expect(a.ids.length).toBeGreaterThan(0);
    expect(sqlPage(flat.query, undefined, dataset, host).page.ids).toEqual(a.ids);
  });

  it('FTS text goes through the sanitiser: operators, quotes and column filters in the text are plain words', () => {
    const dataset = buildDataset(null, null);
    const host = makeHost(dataset);
    for (const text of ['alpha OR beta', 'title:alpha', 'alpha*', '"unbalanced', 'NEAR(alpha beta)', '-alpha', "alpha'); DROP TABLE items; --"]) {
      const validated = validateQuery({ text, pageSize: 50 }, seed.defs);
      if (!validated.ok) throw new Error(JSON.stringify(validated.issues));
      expect(toFtsQuery(text) === null || typeof toFtsQuery(text) === 'string').toBe(true);
      expect(sqlPage(validated.query, undefined, dataset, host).page.ids).toEqual(memoryPage(validated.query, dataset, host).ids);
    }
    expect((fx.db.prepare('SELECT COUNT(*) AS n FROM items').get() as { n: number }).n).toBe(ITEM_COUNT);
  });

  it('keeps the views contract in step with the portable query model (closed sets and limits)', () => {
    expect([...SAVESPHERE_QUERY_ISSUE_CODES]).toEqual([...QUERY_ERROR_CODES]);
    expect([...SAVESPHERE_QUERY_PROPERTY_OPERATORS]).toEqual([...PROPERTY_OPERATORS]);
    expect([...SAVESPHERE_QUERY_DATE_OPERATORS]).toEqual([...DATE_OPERATORS]);
    expect([...SAVESPHERE_QUERY_RELATIVE_DATES]).toEqual([...RELATIVE_DATES]);
    expect([...SAVESPHERE_QUERY_DATE_BUCKETS]).toEqual([...DATE_BUCKETS]);
    expect([...SAVESPHERE_QUERY_ITEM_FLAGS]).toEqual([...ITEM_FLAGS]);
    expect([...SAVESPHERE_QUERY_INBOX_STATES]).toEqual([...INBOX_STATES]);
    expect(SAVESPHERE_QUERY_CANDIDATE_SCAN_MAX).toBe(QUERY_CANDIDATE_SCAN_MAX);
    expect(SAVESPHERE_QUERY_LIMITS).toEqual({
      conditionsPerGroupMax: QUERY_CONDITIONS_PER_GROUP_MAX, valuesPerConditionMax: QUERY_VALUES_PER_CONDITION_MAX, textMaxLength: QUERY_TEXT_MAX_LENGTH, operandTextMaxLength: QUERY_OPERAND_TEXT_MAX_LENGTH,
      relativeDaysMax: QUERY_RELATIVE_DAYS_MAX,
    });
    expect(SAVESPHERE_STRUCTURE_LIMITS.viewPageSizeMax).toBe(VIEW_PAGE_SIZE_MAX);
  });
});
