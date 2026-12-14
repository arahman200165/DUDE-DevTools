import { describe, expect, it } from 'vitest';
import { compareNoCase, dateBucketOf, encodeQueryCursor, evaluateQuery, isQueryVolatile, queryHash, resolveDayRange, validateQuery, weekStart } from './index.js';
import type { ComputedResult, QueryDataset, QueryHost, QueryItem, QueryPropertyDef, SavesphereQuery } from './index.js';

const id = (n: number): string => `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
const NOW = '2026-12-16T10:00:00.000Z'; // a Wednesday
const P = { status: id(900), due: id(901), est: id(902), done: id(903), labels: id(904), double: id(905), vol: id(906), notes: id(907), rel: id(908) };
const defs: QueryPropertyDef[] = [
  { id: P.status, kind: 'select', config: { options: [{ id: 'todo', name: 'To do', color: null }, { id: 'doing', name: 'Doing', color: null }, { id: 'done', name: 'Done', color: null }] } },
  { id: P.due, kind: 'date', config: { includeTime: false, timeZone: 'utc' } }, { id: P.est, kind: 'number', config: {} }, { id: P.done, kind: 'checkbox', config: {} },
  { id: P.labels, kind: 'multi-select', config: { options: [{ id: 'a', name: 'A', color: null }] } }, { id: P.double, kind: 'formula', config: { source: 'x' }, resultType: 'number' },
  { id: P.vol, kind: 'formula', config: { source: 'x' }, resultType: 'number', volatile: true }, { id: P.notes, kind: 'text', config: {} }, { id: P.rel, kind: 'relation', config: { targetTypeId: null } },
];
const item = (n: number, over: Partial<QueryItem> = {}): QueryItem => ({
  id: id(n), type: 'note', typeId: null, title: `Item ${n}`, pinned: false, archived: false, needsReview: false, trashedAt: null, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-02T00:00:00.000Z',
  inboxAt: null, snoozedUntil: null, tags: [], collectionIds: [], ...over,
});

interface Fixture { items: QueryItem[]; values?: Record<string, Record<string, unknown>>; links?: Array<[number, number | null, boolean?]>; collections?: Array<[string, string | null]>; scores?: Record<string, number> }
function run(f: Fixture, raw: Record<string, unknown>, host?: Partial<QueryHost>) {
  const validated = validateQuery(raw, defs);
  if (!validated.ok) throw new Error(JSON.stringify(validated.issues));
  const dataset: QueryDataset = {
    items: f.items, collections: (f.collections ?? []).map(([cid, parentId]) => ({ id: cid, parentId })), links: (f.links ?? []).map(([from, to, live]) => ({ fromItemId: id(from), toItemId: to === null ? null : id(to), fromLive: live ?? true })),
    defs, valueOf: (itemId, propertyId) => f.values?.[itemId]?.[propertyId] as never, textScores: () => (f.scores === undefined ? null : new Map(Object.entries(f.scores))),
  };
  const result = evaluateQuery(validated.query, dataset, { now: NOW, computedValue: () => ({ ok: true, value: null }), ...host });
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return { ...result, ids: result.rows.map((r) => r.id), query: validated.query, dataset };
}
const ids = (...n: number[]): string[] => n.map(id);

describe('scope', () => {
  it('never returns a vault item or an unknown type, and hides the trash unless the query mentions it', () => {
    const items = [item(1), item(2, { type: 'secure-note' }), item(3, { trashedAt: NOW }), item(4, { type: 'credential' })];
    expect(run({ items }, {}).ids).toEqual(ids(1));
    expect(run({ items }, { filters: [{ conditions: [{ field: 'flag', flag: 'trashed', value: true }] }] }).ids).toEqual(ids(3));
    expect(run({ items }, { filters: [{ conditions: [{ field: 'date', dateField: 'trashed', op: 'empty' }] }] }).ids).toEqual(ids(1));
    expect(run({ items }, { filters: [{ mode: 'or', conditions: [{ field: 'flag', flag: 'trashed', value: true }, { field: 'flag', flag: 'pinned', value: false }] }] }).ids).toEqual(ids(1, 3));
  });

  it('applies a type, notebook or collection source (a collection includes its descendants)', () => {
    const items = [item(1, { type: 'task' }), item(2, { type: 'task', typeId: id(77) }), item(3, { collectionIds: ['c2'] }), item(4, { collectionIds: ['c1'] })];
    expect(run({ items }, { source: { kind: 'type', id: 'builtin:task' } }).ids).toEqual(ids(1));
    expect(run({ items }, { source: { kind: 'type', id: id(77) } }).ids).toEqual(ids(2));
    const collections: Array<[string, string | null]> = [[id(500), null], [id(501), id(500)]];
    const withC = [item(1, { collectionIds: [id(501)] }), item(2, { collectionIds: [id(500)] }), item(3)];
    expect(run({ items: withC, collections }, { source: { kind: 'collection', id: id(500) } }).ids).toEqual(ids(1, 2));
    expect(run({ items: withC, collections }, { source: { kind: 'notebook', id: id(501) } }).ids).toEqual(ids(1));
    expect(run({ items: withC, collections }, { filters: [{ conditions: [{ field: 'collections', op: 'in', values: [id(500)] }] }] }).ids).toEqual(ids(2));
    expect(run({ items: withC, collections }, { filters: [{ conditions: [{ field: 'collections', op: 'empty' }] }] }).ids).toEqual(ids(3));
  });

  it('refuses an unexpanded saved-search source and a foreign cursor', () => {
    const validated = validateQuery({ source: { kind: 'saved-search', id: id(70) } }, defs);
    if (!validated.ok) throw new Error('refused');
    const dataset = run({ items: [] }, {}).dataset;
    expect(evaluateQuery(validated.query, dataset, { now: NOW, computedValue: () => ({ ok: true, value: null }) })).toMatchObject({ ok: false, issues: [{ code: 'unexpanded-source' }] });
    const query = run({ items: [] }, {}).query;
    const foreign = { ...query, cursor: encodeQueryCursor({ h: '0000000000000000', k: [], id: id(1) }) };
    expect(evaluateQuery(foreign, dataset, { now: NOW, computedValue: () => ({ ok: true, value: null }) })).toMatchObject({ ok: false, issues: [{ code: 'cursor-mismatch' }] });
  });
});

describe('conditions', () => {
  const items = [item(1), item(2), item(3), item(4), item(5)];
  const values = {
    [id(1)]: { [P.status]: 'todo', [P.est]: 5, [P.done]: false, [P.due]: '2026-12-16', [P.labels]: ['a'], [P.notes]: 'Hello World' },
    [id(2)]: { [P.status]: 'done', [P.est]: 10, [P.done]: true, [P.due]: '2026-12-20', [P.notes]: '' },
    [id(3)]: { [P.status]: 'doing', [P.est]: 0, [P.due]: '2026-12-14', [P.rel]: [id(1)] },
    [id(4)]: { [P.due]: '2026-12-31T23:30:00.000Z', [P.notes]: 'hello' },
  };
  const q = (c: Record<string, unknown>) => run({ items, values }, { filters: [{ conditions: [{ field: 'property', ...c }] }], sorts: [{ by: 'created' }] }).ids;
  it('matches by kind: text folds ASCII only, empty counts an empty string, a missing checkbox is false', () => {
    expect(q({ propertyId: P.notes, op: 'contains', value: 'HELLO' })).toEqual(ids(1, 4));
    expect(q({ propertyId: P.notes, op: 'equals', value: 'HELLO' })).toEqual(ids(4));
    expect(q({ propertyId: P.notes, op: 'not-equals', value: 'hello' })).toEqual(ids(1, 2, 3, 5));
    expect(q({ propertyId: P.notes, op: 'empty' })).toEqual(ids(2, 3, 5));
    expect(q({ propertyId: P.done, op: 'is', value: false })).toEqual(ids(1, 3, 4, 5));
    expect(q({ propertyId: P.est, op: 'between', from: 0, to: 5 })).toEqual(ids(1, 3));
    expect(q({ propertyId: P.est, op: 'neq', value: 5 })).toEqual(ids(2, 3, 4, 5));
    expect(q({ propertyId: P.status, op: 'is-not', value: 'todo' })).toEqual(ids(2, 3, 4, 5));
    expect(q({ propertyId: P.status, op: 'any-of', values: ['todo', 'done'] })).toEqual(ids(1, 2));
    expect(q({ propertyId: P.labels, op: 'has-all', values: ['a'] })).toEqual(ids(1));
    expect(q({ propertyId: P.rel, op: 'has', value: id(1) })).toEqual(ids(3));
  });
  it('resolves relative dates on the UTC day against now (week from Monday)', () => {
    expect(q({ propertyId: P.due, op: 'relative', relative: 'today' })).toEqual(ids(1));
    expect(q({ propertyId: P.due, op: 'relative', relative: 'this-week' })).toEqual(ids(1, 2, 3));
    expect(q({ propertyId: P.due, op: 'relative', relative: 'next-days', days: 5 })).toEqual(ids(1, 2));
    expect(q({ propertyId: P.due, op: 'relative', relative: 'past-days', days: 2 })).toEqual(ids(1, 3));
    expect(q({ propertyId: P.due, op: 'before', value: '2026-12-16' })).toEqual(ids(3));
    expect(q({ propertyId: P.due, op: 'on', value: '2026-12-31' })).toEqual(ids(4));
    expect(resolveDayRange({ op: 'relative', relative: 'this-month' }, NOW)).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(weekStart('2026-12-20')).toBe('2026-12-14');
    expect(dateBucketOf('2026-12-20T10:00:00Z', 'week')).toBe('2026-12-14');
  });
  it('matches tags, flags, types, links and the inbox', () => {
    const rich = [
      item(1, { tags: ['red', 'blue'], pinned: true, inboxAt: '2026-12-01T00:00:00.000Z' }), item(2, { tags: ['red'], type: 'task', inboxAt: '2026-12-01T00:00:00.000Z', snoozedUntil: '2026-12-17T00:00:00.000Z' }),
      item(3, { inboxAt: '2026-12-01T00:00:00.000Z', snoozedUntil: '2026-12-15T00:00:00.000Z' }), item(4),
    ];
    const f = { items: rich, links: [[1, 4], [2, 4, false], [3, 3], [4, 1]] as Array<[number, number | null, boolean?]> };
    const r = (c: Record<string, unknown>) => run(f, { filters: [{ conditions: [c] }], sorts: [{ by: 'created' }] }).ids;
    expect(r({ field: 'tags', op: 'has-all', values: ['red', 'blue'] })).toEqual(ids(1));
    expect(r({ field: 'tags', op: 'empty' })).toEqual(ids(3, 4));
    expect(r({ field: 'flag', flag: 'pinned', value: true })).toEqual(ids(1));
    expect(r({ field: 'type', op: 'kind-is', values: ['task'] })).toEqual(ids(2));
    expect(r({ field: 'type', op: 'type-is', values: ['builtin:note'] })).toEqual(ids(1, 3, 4));
    expect(r({ field: 'inbox', state: 'in-inbox' })).toEqual(ids(1, 3));
    expect(r({ field: 'inbox', state: 'snoozed' })).toEqual(ids(2));
    expect(r({ field: 'inbox', state: 'not-in-inbox' })).toEqual(ids(4));
    expect(r({ field: 'links', op: 'links-to', value: id(4) })).toEqual(ids(1, 2));
    expect(r({ field: 'links', op: 'linked-from', value: id(4) })).toEqual(ids(1));
    expect(r({ field: 'links', op: 'has-backlink' })).toEqual(ids(1, 4)); // a trashed or self source does not count
  });
  it('combines groups with AND and conditions by the group mode', () => {
    const r = run({ items, values }, { filters: [{ mode: 'or', conditions: [{ field: 'property', propertyId: P.status, op: 'is', value: 'todo' }, { field: 'property', propertyId: P.status, op: 'is', value: 'done' }] }, { conditions: [{ field: 'property', propertyId: P.est, op: 'gt', value: 6 }] }] });
    expect(r.ids).toEqual(ids(2));
  });
});

describe('sorting, grouping and paging', () => {
  it('sorts with empty keys last in both directions, NOCASE titles and the item ID as the tie-break', () => {
    const items = [item(1, { title: 'banana' }), item(2, { title: 'Apple' }), item(3, { title: 'apple' }), item(4, { title: 'Cherry' }), item(5, { title: 'Éa' })];
    expect(run({ items }, { sorts: [{ by: 'title' }] }).ids).toEqual(ids(2, 3, 1, 4, 5));
    expect(run({ items }, { sorts: [{ by: 'title', dir: 'desc' }] }).ids).toEqual(ids(5, 4, 1, 2, 3));
    expect(compareNoCase('Z', 'a')).toBeGreaterThan(0);
    expect(compareNoCase('[', 'a')).toBeLessThan(0);
    const values = { [id(1)]: { [P.est]: 3 }, [id(2)]: { [P.est]: 1 }, [id(4)]: { [P.est]: 2 } };
    expect(run({ items, values }, { sorts: [{ by: 'property', propertyId: P.est }] }).ids).toEqual(ids(2, 4, 1, 3, 5));
    expect(run({ items, values }, { sorts: [{ by: 'property', propertyId: P.est, dir: 'desc' }] }).ids).toEqual(ids(1, 4, 2, 3, 5));
  });

  it('sorts a select by its option order and a checkbox false before true', () => {
    const items = [item(1), item(2), item(3), item(4)];
    const values = { [id(1)]: { [P.status]: 'done', [P.done]: true }, [id(2)]: { [P.status]: 'todo' }, [id(3)]: { [P.status]: 'ghost' } };
    expect(run({ items, values }, { sorts: [{ by: 'property', propertyId: P.status }] }).ids).toEqual(ids(2, 1, 3, 4));
    expect(run({ items, values }, { sorts: [{ by: 'property', propertyId: P.done }] }).ids).toEqual(ids(2, 3, 4, 1));
  });

  it('sorts by relevance, best first, from the full-text scores', () => {
    const items = [item(1), item(2), item(3)];
    const scores = { [id(1)]: -1, [id(2)]: -5, [id(3)]: -3 };
    expect(run({ items, scores }, { text: 'x', sorts: [{ by: 'relevance' }] }).ids).toEqual(ids(2, 3, 1));
    expect(run({ items, scores: { [id(3)]: -1 } }, { text: 'x' }).ids).toEqual(ids(3));
    expect(run({ items }, { text: 'x' }).ids).toEqual([]); // no index: nothing matches
    expect(run({ items, scores }, { text: '!!!' }).ids).toEqual([]); // no searchable term
  });

  it('groups by a select into contiguous buckets, empty last, and by a date bucket', () => {
    const items = [item(1), item(2), item(3), item(4), item(5)];
    const values = { [id(1)]: { [P.status]: 'done', [P.due]: '2026-12-16' }, [id(2)]: { [P.status]: 'todo', [P.due]: '2026-12-15' }, [id(3)]: { [P.status]: 'done', [P.due]: '2026-12-10' }, [id(5)]: { [P.status]: 'ghost' } };
    const r = run({ items, values }, { group: { propertyId: P.status }, sorts: [{ by: 'created' }] });
    expect(r.groups).toEqual([{ key: 'todo', itemIds: ids(2) }, { key: 'done', itemIds: ids(1, 3) }, { key: 'ghost', itemIds: ids(5) }, { key: null, itemIds: ids(4) }]);
    const d = run({ items, values }, { group: { propertyId: P.due, bucket: 'week' } });
    expect(d.groups.map((g) => g.key)).toEqual(['2026-12-07', '2026-12-14', null]);
  });

  it('pages with a keyset cursor, bound to the query, and the pages concatenate to the full order', () => {
    const items = Array.from({ length: 23 }, (_, n) => item(n + 1, { title: `T${n % 4}` }));
    const all = run({ items }, { sorts: [{ by: 'title' }], pageSize: 200 }).ids;
    const pages: string[] = [];
    let cursor: string | null = null;
    let count = 0;
    for (;;) {
      const r = run({ items }, { sorts: [{ by: 'title' }], pageSize: 5, ...(cursor === null ? {} : { cursor }) });
      pages.push(...r.ids);
      count += 1;
      if (r.nextCursor === null) break;
      cursor = r.nextCursor;
    }
    expect(count).toBe(5);
    expect(pages).toEqual(all);
    expect(new Set(pages).size).toBe(23);
    // the cursor belongs to its query
    const first = run({ items }, { sorts: [{ by: 'title' }], pageSize: 5 });
    const other = { ...first.query, sorts: [{ by: 'updated' as const, dir: 'asc' as const }], cursor: first.nextCursor };
    expect(evaluateQuery(other, first.dataset, { now: NOW, computedValue: () => ({ ok: true, value: null }) })).toMatchObject({ ok: false, issues: [{ code: 'cursor-mismatch' }] });
    expect(queryHash(other)).not.toBe(queryHash(first.query));
  });
});

describe('computed properties', () => {
  const items = [item(1), item(2), item(3)];
  const values = { [id(1)]: { [P.est]: 4 }, [id(2)]: { [P.est]: 1 } };
  const host: Partial<QueryHost> = {
    computedValue: (itemId, propertyId): ComputedResult => {
      if (propertyId !== P.double) return { ok: true, value: null };
      if (itemId === id(3)) return { ok: false, code: 'type-mismatch' };
      const est = values[itemId as keyof typeof values]?.[P.est];
      return { ok: true, value: est === undefined ? null : est * 2 };
    },
  };
  it('filters and sorts through computedValue, an error is an empty value, and visible computed values come back per row', () => {
    const r = run({ items, values }, { filters: [{ conditions: [{ field: 'property', propertyId: P.double, op: 'gte', value: 2 }] }], sorts: [{ by: 'property', propertyId: P.double }], visibleProperties: [P.double] }, host);
    expect(r.ids).toEqual(ids(2, 1));
    expect(r.rows[0]!.computed).toEqual({ [P.double]: { ok: true, value: 2 } });
    const all = run({ items, values }, { sorts: [{ by: 'property', propertyId: P.double }], visibleProperties: [P.double] }, host);
    expect(all.ids).toEqual(ids(2, 1, 3));
    expect(all.rows[2]!.computed).toEqual({ [P.double]: { ok: false, code: 'type-mismatch' } });
    expect(run({ items, values }, { filters: [{ conditions: [{ field: 'property', propertyId: P.double, op: 'empty' }] }] }, host).ids).toEqual(ids(3));
  });
  it('reports a volatile result for a relative date, a clock-dependent inbox state or a volatile property', () => {
    const volatile = (raw: Record<string, unknown>): boolean => run({ items }, raw, host).volatile;
    expect(volatile({})).toBe(false);
    expect(volatile({ filters: [{ conditions: [{ field: 'property', propertyId: P.due, op: 'relative', relative: 'today' }] }] })).toBe(true);
    expect(volatile({ filters: [{ conditions: [{ field: 'inbox', state: 'snoozed' }] }] })).toBe(true);
    expect(volatile({ filters: [{ conditions: [{ field: 'inbox', state: 'not-in-inbox' }] }] })).toBe(false);
    expect(volatile({ sorts: [{ by: 'property', propertyId: P.vol }] })).toBe(true);
    expect(volatile({ sorts: [{ by: 'property', propertyId: P.double }] })).toBe(false);
    const q = run({ items }, {}).query as SavesphereQuery;
    expect(isQueryVolatile(q, defs)).toBe(false);
  });
});
