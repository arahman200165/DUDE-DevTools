import { describe, expect, it } from 'vitest';
import {
  QUERY_ERROR_CODES, canonicalQueryJson, decodeQueryCursor, encodeQueryCursor, expandSavedSearch, groupFromKey, groupToKey, queryHash, queryInputFromStored, validateQuery,
} from './index.js';
import type { QueryPropertyDef, SavesphereQuery } from './index.js';

const id = (n: number): string => `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
const P = { text: id(1), num: id(2), box: id(3), date: id(4), select: id(5), multi: id(6), url: id(7), rel: id(8), formula: id(9), rollup: id(10), broken: id(11) };
const OPTIONS = { options: [{ id: 'a', name: 'A', color: null }, { id: 'b', name: 'B', color: null }] };
const defs: QueryPropertyDef[] = [
  { id: P.text, kind: 'text', config: {} }, { id: P.num, kind: 'number', config: {} }, { id: P.box, kind: 'checkbox', config: {} }, { id: P.date, kind: 'date', config: { includeTime: false, timeZone: 'utc' } },
  { id: P.select, kind: 'select', config: OPTIONS }, { id: P.multi, kind: 'multi-select', config: OPTIONS }, { id: P.url, kind: 'url', config: {} }, { id: P.rel, kind: 'relation', config: { targetTypeId: null } },
  { id: P.formula, kind: 'formula', config: { source: '1' }, resultType: 'number' }, { id: P.rollup, kind: 'rollup', config: {}, resultType: 'list' }, { id: P.broken, kind: 'formula', config: { source: 'x' } },
];
const ok = (raw: unknown): SavesphereQuery => {
  const result = validateQuery(raw, defs);
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.query;
};
const bad = (raw: unknown): Array<[string, string]> => {
  const result = validateQuery(raw, defs);
  if (result.ok) throw new Error('expected the query to be refused');
  return result.issues.map((i) => [i.code, i.path]);
};
const cond = (c: Record<string, unknown>) => ({ filters: [{ conditions: [c] }] });

describe('validateQuery: the canonical query', () => {
  it('fills every default and keeps the keys in a fixed order', () => {
    const q = ok({});
    expect(q).toEqual({ source: { kind: 'all' }, text: '', filters: [], sorts: [], group: null, visibleProperties: [], pageSize: 50, cursor: null });
    expect(Object.keys(q)).toEqual(['source', 'text', 'filters', 'sorts', 'group', 'visibleProperties', 'pageSize', 'cursor']);
  });

  it('normalizes operands: dates to their day, set operands deduplicated and sorted, tags normalized, relevance descending by default', () => {
    const q = ok({
      text: 'alpha',
      filters: [{ conditions: [
        { field: 'property', propertyId: P.date, op: 'before', value: '2026-12-13T23:59:59Z' },
        { field: 'property', propertyId: P.select, op: 'any-of', values: ['b', 'a', 'b'] },
        { field: 'tags', op: 'has-any', values: ['#Work', 'work', ' Home '] },
      ] }],
      sorts: [{ by: 'relevance' }, { by: 'title' }],
    });
    const conditions = q.filters[0]!.conditions;
    expect(conditions[0]).toEqual({ field: 'property', propertyId: P.date, op: 'before', value: '2026-12-13' });
    expect(conditions[1]).toEqual({ field: 'property', propertyId: P.select, op: 'any-of', values: ['a', 'b'] });
    expect(conditions[2]).toEqual({ field: 'tags', op: 'has-any', values: ['home', 'work'] });
    expect(q.sorts).toEqual([{ by: 'relevance', dir: 'desc' }, { by: 'title', dir: 'asc' }]);
  });

  it('has a canonical JSON and a hash that ignore the cursor and the page size and nothing else', () => {
    const a = ok({ filters: [{ conditions: [{ field: 'property', propertyId: P.select, op: 'any-of', values: ['b', 'a'] }] }], pageSize: 10 });
    const b = ok({ pageSize: 99, filters: [{ conditions: [{ values: ['a', 'b'], op: 'any-of', propertyId: P.select, field: 'property' }] }] });
    expect(canonicalQueryJson({ ...a, pageSize: 50 })).toBe(canonicalQueryJson({ ...b, pageSize: 50 }));
    expect(queryHash(a)).toBe(queryHash(b));
    expect(queryHash(a)).toMatch(/^[0-9a-f]{16}$/);
    expect(queryHash(ok({ text: 'x' }))).not.toBe(queryHash(ok({ text: 'y' })));
    expect(queryHash(ok({ sorts: [{ by: 'title', dir: 'asc' }] }))).not.toBe(queryHash(ok({ sorts: [{ by: 'title', dir: 'desc' }] })));
  });
});

describe('validateQuery: operators by property kind', () => {
  const accepted: Array<[string, Record<string, unknown>]> = [
    ['text', { propertyId: P.text, op: 'contains', value: 'x' }], ['text', { propertyId: P.text, op: 'equals', value: 'x' }], ['text', { propertyId: P.text, op: 'empty' }],
    ['number', { propertyId: P.num, op: 'gte', value: 3 }], ['number', { propertyId: P.num, op: 'between', from: 1, to: 2 }], ['checkbox', { propertyId: P.box, op: 'is', value: false }],
    ['date', { propertyId: P.date, op: 'between', from: '2026-01-01', to: '2026-02-01' }], ['date', { propertyId: P.date, op: 'relative', relative: 'next-days', days: 7 }],
    ['date', { propertyId: P.date, op: 'relative', relative: 'this-week' }], ['select', { propertyId: P.select, op: 'is-not', value: 'a' }], ['select', { propertyId: P.select, op: 'any-of', values: ['a'] }],
    ['multi', { propertyId: P.multi, op: 'has-all', values: ['a', 'b'] }], ['multi', { propertyId: P.multi, op: 'has', value: 'a' }], ['url', { propertyId: P.url, op: 'contains', value: 'x' }],
    ['relation', { propertyId: P.rel, op: 'has', value: id(50) }], ['relation', { propertyId: P.rel, op: 'has-any', values: [id(50), id(51)] }], ['relation', { propertyId: P.rel, op: 'not-empty' }],
    ['formula number', { propertyId: P.formula, op: 'lt', value: 1 }], ['rollup list', { propertyId: P.rollup, op: 'empty' }],
  ];
  it.each(accepted)('accepts %s %#', (_label, c) => { expect(() => ok(cond({ field: 'property', ...c }))).not.toThrow(); });

  const refused: Array<[string, Record<string, unknown>, string]> = [
    ['contains on a number', { propertyId: P.num, op: 'contains', value: 'x' }, 'invalid-operator'], ['has on a select', { propertyId: P.select, op: 'has', value: 'a' }, 'invalid-operator'],
    ['equals on a url', { propertyId: P.url, op: 'equals', value: 'x' }, 'invalid-operator'], ['is-not on a checkbox', { propertyId: P.box, op: 'is-not', value: true }, 'invalid-operator'],
    ['gt on a list rollup', { propertyId: P.rollup, op: 'gt', value: 1 }, 'invalid-operator'], ['a formula with no result type', { propertyId: P.broken, op: 'empty' }, 'computed-unresolved'],
    ['an unknown property', { propertyId: id(99), op: 'empty' }, 'unknown-property'], ['a property named like SQL', { propertyId: "x' OR 1=1 --", op: 'empty' }, 'invalid-property-id'],
    ['an empty text operand', { propertyId: P.text, op: 'contains', value: '' }, 'invalid-value'], ['a NaN number', { propertyId: P.num, op: 'eq', value: Number.NaN }, 'invalid-number'],
    ['a backwards range', { propertyId: P.num, op: 'between', from: 5, to: 1 }, 'invalid-number'], ['a bad date', { propertyId: P.date, op: 'before', value: '2026-02-31' }, 'invalid-date'],
    ['relative days out of range', { propertyId: P.date, op: 'relative', relative: 'next-days', days: 9999 }, 'invalid-number'], ['stray operand', { propertyId: P.text, op: 'empty', value: 'x' }, 'unknown-key'],
    ['a stray key', { propertyId: P.text, op: 'empty', extra: 1 }, 'unknown-key'], ['a bad option id', { propertyId: P.select, op: 'is', value: 'not valid!' }, 'invalid-id'],
    ['a bad item id', { propertyId: P.rel, op: 'has', value: 'nope' }, 'invalid-id'], ['too many values', { propertyId: P.select, op: 'any-of', values: Array.from({ length: 51 }, (_, i) => `o${i}`) }, 'too-many-values'],
  ];
  it.each(refused)('refuses %s', (_label, c, code) => { expect(bad(cond({ field: 'property', ...c })).map(([x]) => x)).toContain(code); });
});

describe('validateQuery: the other fields, limits and every closed code', () => {
  it('validates tags, collections, item dates, types, links, inbox and flags', () => {
    expect(() => ok({ filters: [{ mode: 'or', conditions: [
      { field: 'tags', op: 'has', value: 'Work' }, { field: 'tags', op: 'empty' }, { field: 'collections', op: 'in-descendants', values: [id(60)] }, { field: 'collections', op: 'empty' },
      { field: 'date', dateField: 'updated', op: 'relative', relative: 'past-days', days: 3 }, { field: 'date', dateField: 'trashed', op: 'not-empty' }, { field: 'type', op: 'kind-is', values: ['task'] },
      { field: 'type', op: 'type-is', values: ['builtin:task', id(61)] }, { field: 'links', op: 'links-to', value: id(62) }, { field: 'links', op: 'has-backlink' }, { field: 'inbox', state: 'snoozed' },
      { field: 'flag', flag: 'needs-review', value: true },
    ] }] })).not.toThrow();
    expect(bad(cond({ field: 'tags', op: 'has', value: 'a,b' }))).toEqual([['invalid-tag', 'filters[0].conditions[0].value']]);
    expect(bad(cond({ field: 'collections', op: 'in', values: ['nope'] }))[0]![0]).toBe('invalid-id');
    expect(bad(cond({ field: 'type', op: 'kind-is', values: ['secure-note'] }))[0]![0]).toBe('invalid-id');
    expect(bad(cond({ field: 'links', op: 'links-to' }))[0]![0]).toBe('invalid-id');
    expect(bad(cond({ field: 'inbox', state: 'maybe' }))[0]![0]).toBe('invalid-value');
    expect(bad(cond({ field: 'flag', flag: 'pinned', value: 'yes' }))[0]![0]).toBe('invalid-value');
    expect(bad(cond({ field: 'nope' }))).toEqual([['unknown-field', 'filters[0].conditions[0].field']]);
  });

  it('refuses the vault as a source and every malformed source', () => {
    expect(ok({ source: { kind: 'type', id: 'builtin:task' } }).source).toEqual({ kind: 'type', id: 'builtin:task' });
    expect(bad({ source: { kind: 'type', id: 'builtin:secure-note' } })).toEqual([['invalid-source', 'source.id']]);
    expect(bad({ source: { kind: 'vault' } })[0]![0]).toBe('invalid-source');
    expect(bad({ source: { kind: 'all', id: id(1) } })[0]![0]).toBe('invalid-source');
    expect(bad({ source: { kind: 'collection', id: 'x' } })[0]![0]).toBe('invalid-source');
    expect(ok({ source: { kind: 'saved-search', id: id(70) } }).source.kind).toBe('saved-search');
  });

  it('enforces the PD-246 limits: 10 groups, 5 sorts, page 1..200, conditions and text length', () => {
    const group = { conditions: [{ field: 'flag', flag: 'pinned', value: true }] };
    expect(() => ok({ filters: Array.from({ length: 10 }, () => group) })).not.toThrow();
    expect(bad({ filters: Array.from({ length: 11 }, () => group) })).toEqual([['too-many-groups', 'filters']]);
    expect(bad({ filters: [{ conditions: Array.from({ length: 21 }, () => group.conditions[0]) }] })[0]![0]).toBe('too-many-conditions');
    expect(() => ok({ sorts: Array.from({ length: 5 }, () => ({ by: 'title' })) })).not.toThrow();
    expect(bad({ sorts: Array.from({ length: 6 }, () => ({ by: 'title' })) })).toEqual([['too-many-sorts', 'sorts']]);
    expect(ok({ pageSize: 200 }).pageSize).toBe(200);
    expect(bad({ pageSize: 201 })).toEqual([['invalid-page-size', 'pageSize']]);
    expect(bad({ pageSize: 0 })[0]![0]).toBe('invalid-page-size');
    expect(bad({ pageSize: 1.5 })[0]![0]).toBe('invalid-page-size');
    expect(bad({ text: 'x'.repeat(257) })).toEqual([['text-too-long', 'text']]);
    expect(bad({ text: 5 })[0]![0]).toBe('invalid-text');
    expect(ok({ text: '   ' }).text).toBe('');
  });

  it('validates sorts, group and visible properties against the definitions', () => {
    expect(bad({ sorts: [{ by: 'relevance' }] })).toEqual([['relevance-without-text', 'sorts[0].by']]);
    expect(bad({ sorts: [{ by: 'property', propertyId: P.multi }] })[0]![0]).toBe('unsortable-property');
    expect(bad({ sorts: [{ by: 'property', propertyId: P.rollup }] })[0]![0]).toBe('unsortable-property');
    expect(bad({ sorts: [{ by: 'title', propertyId: P.text }] })[0]![0]).toBe('unknown-key');
    expect(bad({ sorts: [{ by: 'created', dir: 'up' }] })[0]![0]).toBe('invalid-sort');
    expect(ok({ sorts: [{ by: 'property', propertyId: P.formula, dir: 'desc' }] }).sorts).toEqual([{ by: 'property', propertyId: P.formula, dir: 'desc' }]);
    expect(ok({ group: { propertyId: P.select } }).group).toEqual({ propertyId: P.select });
    expect(ok({ group: { propertyId: P.date, bucket: 'week' } }).group).toEqual({ propertyId: P.date, bucket: 'week' });
    expect(bad({ group: { propertyId: P.date } })[0]![0]).toBe('invalid-group-by');
    expect(bad({ group: { propertyId: P.select, bucket: 'day' } })[0]![0]).toBe('invalid-group-by');
    expect(bad({ group: { propertyId: P.text } })[0]![0]).toBe('ungroupable-property');
    expect(bad({ group: { propertyId: P.formula } })[0]![0]).toBe('ungroupable-property');
    expect(ok({ visibleProperties: [P.text, P.text, P.formula] }).visibleProperties).toEqual([P.text, P.formula]);
    expect(bad({ visibleProperties: [id(999)] })[0]![0]).toBe('unknown-property');
    expect(bad({ visibleProperties: Array.from({ length: 65 }, () => P.text) })[0]![0]).toBe('invalid-visible-properties');
  });

  it('rejects unknown keys, prototype keys and non-objects without throwing', () => {
    expect(bad({ extra: 1 })).toEqual([['unknown-key', 'extra']]);
    expect(bad(JSON.parse('{"__proto__": {"x": 1}}'))[0]![0]).toBe('unknown-key');
    expect(bad(null)[0]![0]).toBe('invalid-shape');
    expect(bad([])[0]![0]).toBe('invalid-shape');
    expect(bad({ filters: 'x' })[0]![0]).toBe('invalid-group');
    expect(bad({ filters: [{ mode: 'xor', conditions: [] }] })[0]![0]).toBe('invalid-group');
    expect(bad({ filters: [{ conditions: 'x' }] })[0]![0]).toBe('invalid-group');
    expect(bad({ filters: [{ conditions: [5] }] })[0]![0]).toBe('invalid-condition');
  });

  it('reports every problem with its position and uses only closed codes', () => {
    const issues = (() => { const r = validateQuery({ pageSize: 0, sorts: [{ by: 'nope' }], filters: [{ conditions: [{ field: 'flag', flag: 'x', value: true }] }], source: { kind: 'zzz' } }, defs); return r.ok ? [] : r.issues; })();
    expect(issues.map((i) => i.path).sort()).toEqual(['filters[0].conditions[0].flag', 'pageSize', 'sorts[0].by', 'source.kind']);
    for (const issue of issues) expect(QUERY_ERROR_CODES).toContain(issue.code);
  });
});

describe('cursors, stored queries and saved-search expansion', () => {
  it('round-trips a cursor, including non-ASCII keys, and refuses anything else', () => {
    const cursor = { h: '0123456789abcdef', k: ['École \u{1F600}', 3.5, null], id: id(1) };
    expect(decodeQueryCursor(encodeQueryCursor(cursor))).toEqual(cursor);
    expect(encodeQueryCursor(cursor)).toMatch(/^[A-Za-z0-9_-]+$/);
    for (const junk of ['', 'a', '!!!', 'eyJ4IjoxfQ', encodeQueryCursor({ ...cursor, h: 'zz' }), 'x'.repeat(3000)]) expect(decodeQueryCursor(junk)).toBeNull();
    expect(bad({ cursor: 'garbage!' })).toEqual([['invalid-cursor', 'cursor']]);
    expect(ok({ cursor: encodeQueryCursor(cursor) }).cursor).toBe(encodeQueryCursor(cursor));
  });

  it('turns a stored view or saved search into a query, with the group key and the request overrides', () => {
    expect(groupToKey({ propertyId: P.date, bucket: 'month' })).toBe(`${P.date}_month`);
    expect(groupToKey(null)).toBeNull();
    expect(groupFromKey(`${P.date}_month`)).toEqual({ propertyId: P.date, bucket: 'month' });
    expect(groupFromKey('builtin:task:status')).toEqual({ propertyId: 'builtin:task:status' });
    const raw = queryInputFromStored({ source: { kind: 'all' }, query: { text: 'x', filters: [], sorts: [{ by: 'title' }], groupBy: P.select }, visibleProperties: [P.text], pageSize: 20 }, { pageSize: 5 });
    expect(raw).toMatchObject({ text: 'x', pageSize: 5, group: { propertyId: P.select } });
    expect(ok(raw).pageSize).toBe(5);
  });

  it('expands a saved-search source: its groups first, texts ANDed, outer sorts win, at most 10 groups together', () => {
    const saved = ok({ text: 'alpha', filters: [{ conditions: [{ field: 'tags', op: 'has', value: 'red' }] }], sorts: [{ by: 'title' }] });
    const outer = ok({ source: { kind: 'saved-search', id: id(70) }, text: 'beta', filters: [{ conditions: [{ field: 'flag', flag: 'pinned', value: true }] }], pageSize: 9 });
    const result = expandSavedSearch(outer, saved);
    expect(result.ok && result.query).toMatchObject({ source: { kind: 'all' }, text: 'alpha beta', pageSize: 9, sorts: [{ by: 'title', dir: 'asc' }] });
    expect(result.ok && result.query.filters).toHaveLength(2);
    const many = { ...saved, filters: Array.from({ length: 10 }, () => saved.filters[0]!) };
    expect(expandSavedSearch(outer, many)).toMatchObject({ ok: false, issues: [{ code: 'too-many-groups' }] });
    expect(expandSavedSearch(saved, saved)).toEqual({ ok: true, query: saved });
  });
});
