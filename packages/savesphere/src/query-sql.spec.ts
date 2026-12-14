import { describe, expect, it } from 'vitest';
import { HUB_SQL_DIALECT, QUERY_CANDIDATE_SCAN_MAX, REPLICA_SQL_DIALECT, compileQuerySql, compileTextRankSql, encodeQueryCursor, pageFromSqlRows, queryHash, validateQuery } from './index.js';
import type { QueryPropertyDef, QuerySqlContext, SavesphereQuery } from './index.js';
import { createParityKit } from './query-testing.js';

const id = (n: number): string => `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
const P = { text: id(1), est: id(2), status: id(3), due: id(4), double: id(5), vol: id(6), list: id(7), labels: id(8) };
const defs: QueryPropertyDef[] = [
  { id: P.text, kind: 'text', config: {} }, { id: P.est, kind: 'number', config: {} }, { id: P.status, kind: 'select', config: { options: [{ id: 'a', name: 'A', color: null }, { id: 'b', name: 'B', color: null }] } },
  { id: P.due, kind: 'date', config: { includeTime: false, timeZone: 'utc' } }, { id: P.double, kind: 'formula', config: { source: 'x' }, resultType: 'number' },
  { id: P.vol, kind: 'formula', config: { source: 'x' }, resultType: 'number', volatile: true }, { id: P.list, kind: 'rollup', config: {}, resultType: 'list' },
  { id: P.labels, kind: 'multi-select', config: { options: [{ id: 'a', name: 'A', color: null }] } },
];
const NOW = '2026-12-16T10:00:00.000Z';
const ctx = (over: Partial<QuerySqlContext> = {}): QuerySqlContext => ({ dialect: HUB_SQL_DIALECT, now: NOW, defs, ...over });
const q = (raw: Record<string, unknown>): SavesphereQuery => {
  const r = validateQuery(raw, defs);
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.query;
};
const compile = (raw: Record<string, unknown>, over: Partial<QuerySqlContext> = {}) => {
  const r = compileQuerySql(q(raw), ctx(over));
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r;
};
const placeholders = (sql: string): number => (sql.match(/\?/g) ?? []).length;

describe('compileQuerySql: safety', () => {
  it('binds every value, including hostile ones, and never concatenates user text into the SQL', () => {
    const hostile = "x' OR 1=1); DROP TABLE items; --";
    // Hand-built queries bypass the validator on purpose: the compiler must stay safe even for a caller that skipped it.
    const base = q({});
    const query: SavesphereQuery = {
      ...base, text: hostile,
      filters: [{ mode: 'and', conditions: [
        { field: 'property', propertyId: hostile, op: 'contains', value: hostile } as never, { field: 'tags', op: 'has', value: hostile }, { field: 'collections', op: 'in-descendants', values: [hostile] },
        { field: 'type', op: 'type-is', values: [hostile] }, { field: 'links', op: 'links-to', value: hostile }, { field: 'date', dateField: 'created', op: 'on', value: hostile },
      ] }],
      source: { kind: 'collection', id: hostile },
    };
    for (const dialect of [HUB_SQL_DIALECT, REPLICA_SQL_DIALECT]) {
      const r = compileQuerySql(query, ctx({ dialect }));
      if (!r.ok) throw new Error('refused');
      expect(r.sql).not.toContain('DROP');
      expect(r.sql).not.toContain('OR 1=1');
      expect(r.sql).not.toContain(hostile);
      expect(placeholders(r.sql)).toBe(r.params.length);
    }
    const hub = compileQuerySql(query, ctx());
    if (!hub.ok) throw new Error('refused');
    expect(hub.params.filter((p) => typeof p === 'string' && p.includes('DROP')).length).toBeGreaterThanOrEqual(5);
    // a hostile property ID in a sort or group resolves to no definition (nothing is interpolated)
    expect(compile({ sorts: [{ by: 'property', propertyId: P.text }] }).sql).not.toContain(P.text);
  });

  it('escapes LIKE wildcards in a contains operand and keeps the escape character literal', () => {
    const r = compile({ filters: [{ conditions: [{ field: 'property', propertyId: P.text, op: 'contains', value: '100%_\\x' }] }] });
    expect(r.sql).toContain("LIKE ? ESCAPE '\\'");
    expect(r.params).toContain('%100\\%\\_\\\\x%');
  });

  it('matches the full-text index through the sanitised expression only', () => {
    const r = compile({ text: 'alpha OR title:beta*' });
    expect(r.sql).toContain('MATCH ?');
    expect(r.params.filter((p) => typeof p === 'string' && p.includes('"alpha"'))).toEqual(['"alpha" "OR" "title" "beta"*', '"alpha" "OR" "title" "beta"*']);
    expect(compileTextRankSql('"a"', HUB_SQL_DIALECT).params).toEqual(['"a"', '"a"']);
    // text with no searchable term matches nothing
    expect(compile({ text: '!!!' }).sql).toContain('1 = 0');
    expect(compile({ text: '!!!' }).sql).not.toContain('MATCH');
  });

  it('keeps the placeholder count equal to the parameter count for 300 random queries on both dialects', () => {
    const kit = createParityKit(5150, 60);
    const materialized = kit.materialized('id');
    for (let n = 0; n < 300; n++) {
      const v = validateQuery(kit.query(), kit.plan.defs);
      if (!v.ok) throw new Error(JSON.stringify(v.issues));
      for (const dialect of [HUB_SQL_DIALECT, REPLICA_SQL_DIALECT]) {
        const r = compileQuerySql(v.query, { dialect, now: NOW, defs: kit.plan.defs, ...(n % 2 === 0 ? { materialized } : {}) });
        if (!r.ok) throw new Error(JSON.stringify(r.issues));
        expect(placeholders(r.sql)).toBe(r.params.length);
      }
    }
  });
});

describe('compileQuerySql: dialects', () => {
  it('uses the Hub names on the Hub and the replica names on a replica, from one code path', () => {
    const raw = { filters: [{ conditions: [{ field: 'tags', op: 'has', value: 'red' }, { field: 'collections', op: 'in', values: [id(40)] }, { field: 'links', op: 'has-backlink' }] }], text: 'alpha' };
    const hub = compile(raw).sql;
    expect(hub).toContain('FROM items i');
    expect(hub).toContain('JOIN tags t ON t.id = it.tag_id');
    expect(hub).toContain('collection_members');
    expect(hub).toContain('doc_blocks_fts');
    expect(hub).toContain('i.id');
    const replica = compile(raw, { dialect: REPLICA_SQL_DIALECT }).sql;
    expect(replica).toContain('i.item_id');
    expect(replica).toContain('it.name = ?');
    expect(replica).toContain('item_collections');
    expect(replica).toContain('passages_fts');
    expect(replica).toContain('t.rid');
    expect(replica).not.toContain('collection_members');
    expect(replica).not.toContain('doc_blocks');
  });

  it('adds the vault guard and the implicit trash scope, and drops the scope when the query mentions the trash', () => {
    expect(compile({}).sql).toContain("i.type IN ('note', 'file', 'bookmark', 'canvas', 'task', 'journal', 'flashcard', 'person', 'event')");
    expect(compile({}).sql).toContain('i.trashed_at IS NULL');
    expect(compile({ filters: [{ conditions: [{ field: 'flag', flag: 'trashed', value: true }] }] }).sql).not.toContain('i.trashed_at IS NULL AND');
  });
});

describe('compileQuerySql: plans', () => {
  const computedFilter = { filters: [{ conditions: [{ field: 'property', propertyId: P.double, op: 'gt', value: 5 }, { field: 'property', propertyId: P.est, op: 'gt', value: 1 }] }], sorts: [{ by: 'title' }] };

  it('is a single statement for stored properties and item fields', () => {
    const r = compile({ filters: [{ conditions: [{ field: 'property', propertyId: P.est, op: 'gt', value: 1 }] }], sorts: [{ by: 'property', propertyId: P.status }, { by: 'updated', dir: 'desc' }], group: { propertyId: P.status }, pageSize: 7 });
    expect(r.plan).toBe('sql');
    if (r.plan !== 'sql') throw new Error('plan');
    expect(r.keyCount).toBe(4); // the group's rank and key, then the two sorts
    expect(r.grouped).toBe(true);
    expect(r.params[r.params.length - 1]).toBe(8); // pageSize + 1
    expect(r.sql).toContain('ORDER BY');
    expect(r.volatile).toBe(false);
  });

  it('falls back to a candidate scan for a computed filter that is not materialized, with the residual for the rest', () => {
    const r = compile(computedFilter);
    expect(r.plan).toBe('candidate-scan');
    if (r.plan !== 'candidate-scan') throw new Error('plan');
    expect(r.candidateLimit).toBe(QUERY_CANDIDATE_SCAN_MAX);
    expect(r.sql).toContain(`LIMIT ${QUERY_CANDIDATE_SCAN_MAX + 1}`);
    expect(r.sql).toContain('value_number'); // the stored-property condition stays in SQL
    expect(r.sql).not.toContain('ORDER BY (k0');
    expect(r.unresolved).toEqual([P.double]);
    expect(r.residual.filters).toEqual([{ mode: 'and', conditions: [{ field: 'property', propertyId: P.double, op: 'gt', value: 5 }] }]);
    expect(r.residual.source).toEqual({ kind: 'all' });
    expect(r.residual.sorts).toEqual([{ by: 'title', dir: 'asc' }]);
    expect(r.hasScore).toBe(false);
    expect(r.residual.text).toBe('');
  });

  it('puts a whole OR group with a computed condition in the residual, and selects the score for a relevance sort', () => {
    const r = compile({ text: 'alpha', filters: [{ mode: 'or', conditions: [{ field: 'property', propertyId: P.double, op: 'empty' }, { field: 'flag', flag: 'pinned', value: true }] }], sorts: [{ by: 'relevance' }] });
    if (r.plan !== 'candidate-scan') throw new Error('plan');
    expect(r.residual.filters).toHaveLength(1);
    expect(r.residual.filters[0]!.conditions).toHaveLength(2);
    expect(r.hasScore).toBe(true);
    expect(r.sql).toContain('r.score AS score');
    expect(r.residual.text).toBe('alpha'); // kept for the relevance sort
  });

  it('plans a computed SORT as a scan too, and a materialized computed property as one statement', () => {
    expect(compile({ sorts: [{ by: 'property', propertyId: P.double }] }).plan).toBe('candidate-scan');
    const materialized = new Map([[P.double, 'SELECT p.value_number * 2 FROM item_properties p WHERE p.item_id = i.id AND p.property_id = \'x\'']]);
    const r = compile(computedFilter, { materialized });
    expect(r.plan).toBe('sql');
    expect(r.sql).toContain('p.value_number * 2');
    expect(compile({ filters: [{ conditions: [{ field: 'property', propertyId: P.list, op: 'not-empty' }] }] }, { materialized: new Map([[P.list, "SELECT '[1]'"]]) }).plan).toBe('sql');
    expect(compile({ filters: [{ conditions: [{ field: 'property', propertyId: P.list, op: 'not-empty' }] }] }).plan).toBe('candidate-scan');
  });

  it('never uses a materialized column for a volatile property, and reports volatility', () => {
    const materialized = new Map([[P.vol, 'SELECT 1']]);
    const r = compile({ sorts: [{ by: 'property', propertyId: P.vol }] }, { materialized });
    expect(r.plan).toBe('candidate-scan');
    expect(r.volatile).toBe(true);
    expect(compile({ filters: [{ conditions: [{ field: 'property', propertyId: P.due, op: 'relative', relative: 'today' }] }] }).volatile).toBe(true);
    expect(compile({ filters: [{ conditions: [{ field: 'property', propertyId: P.due, op: 'on', value: '2026-12-16' }] }] }).volatile).toBe(false);
    expect(() => compile({ sorts: [{ by: 'property', propertyId: P.double }] }, { materialized: new Map([[P.double, 'SELECT 1; DROP TABLE items']]) })).toThrow('single scalar expression');
  });
});

describe('compileQuerySql: cursors and pages', () => {
  it('refuses an unexpanded saved search, a foreign cursor and a cursor of another shape', () => {
    expect(compileQuerySql(q({ source: { kind: 'saved-search', id: id(70) } }), ctx())).toMatchObject({ ok: false, issues: [{ code: 'unexpanded-source' }] });
    const base = q({ sorts: [{ by: 'title' }] });
    const foreign = { ...base, cursor: encodeQueryCursor({ h: '0000000000000000', k: ['a'], id: id(1) }) };
    expect(compileQuerySql(foreign, ctx())).toMatchObject({ ok: false, issues: [{ code: 'cursor-mismatch' }] });
    const wrongShape = { ...base, cursor: encodeQueryCursor({ h: queryHash(base), k: [], id: id(1) }) };
    expect(compileQuerySql(wrongShape, ctx())).toMatchObject({ ok: false, issues: [{ code: 'cursor-mismatch' }] });
    const valid = { ...base, cursor: encodeQueryCursor({ h: queryHash(base), k: ['b'], id: id(1) }) };
    const r = compileQuerySql(valid, ctx());
    expect(r).toMatchObject({ ok: true, plan: 'sql' });
    expect(r.ok && r.params).toEqual(expect.arrayContaining(['b', id(1)]));
  });

  it('builds the page from the rows: contiguous group buckets and the next cursor from the last row', () => {
    const r = compile({ group: { propertyId: P.status }, sorts: [{ by: 'title' }], pageSize: 2 });
    if (r.plan !== 'sql') throw new Error('plan');
    const rows = [{ id: 'a', gk: 'x', k0: 0, k1: 'x', k2: 'A' }, { id: 'b', gk: 'x', k0: 0, k1: 'x', k2: 'B' }, { id: 'c', gk: null, k0: null, k1: null, k2: 'C' }];
    const page = pageFromSqlRows(r, rows);
    expect(page.ids).toEqual(['a', 'b']);
    expect(page.groups).toEqual([{ key: 'x', itemIds: ['a', 'b'] }]);
    expect(page.nextCursor).not.toBeNull();
    expect(pageFromSqlRows(r, rows.slice(0, 2)).nextCursor).toBeNull();
  });
});
