import { describe, expect, it } from 'vitest';
import { RELATIONS_PER_PROPERTY_MAX, SELECT_OPTIONS_MAX } from './limits.js';
import { comparePropertySides, createPropertyRecord, mergePropertyRecords, mergePropertyValue, setPropertyKey } from './property-merge.js';
import type { PropertyMergeOutcome, PropertyRecord, PropertySide } from './property-merge.js';
import type { ItemPropertyValue, PropertyKind } from './structure.js';

const side = (value: ItemPropertyValue | null, updatedAt = '2026-12-13T10:00:00.000Z', revision = 1, deviceId?: string): PropertySide => ({ value, updatedAt, revision, ...(deviceId === undefined ? {} : { deviceId }) });
const merged = (outcome: PropertyMergeOutcome) => {
  if (outcome.kind !== 'merged') throw new Error('needs-hub-merge');
  return outcome;
};

/** A small seeded PRNG (mulberry32) so the randomized tests are reproducible. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('mergePropertyValue: scalars are last-writer-wins with a conflict marker', () => {
  it('takes the side that changed, with no conflict', () => {
    expect(mergePropertyValue('number', 1, side(2), side(1))).toEqual({ kind: 'merged', value: 2, conflict: null });
    expect(mergePropertyValue('number', 1, side(1), side(3))).toEqual({ kind: 'merged', value: 3, conflict: null });
    expect(mergePropertyValue('checkbox', null, side(true), side(true))).toEqual({ kind: 'merged', value: true, conflict: null });
    expect(mergePropertyValue('date', '2026-01-01', side(null), side('2026-01-01'))).toEqual({ kind: 'merged', value: null, conflict: null });
  });

  it('settles a concurrent edit by updatedAt, then revision, then device, and reports the loser', () => {
    const early = side(10, '2026-12-13T10:00:00.000Z', 5, 'a');
    const late = side(20, '2026-12-13T10:00:01.000Z', 2, 'a');
    expect(mergePropertyValue('number', 1, early, late)).toEqual({ kind: 'merged', value: 20, conflict: { reason: 'concurrent-edit', lost: 10 } });
    expect(mergePropertyValue('number', 1, late, early)).toEqual({ kind: 'merged', value: 20, conflict: { reason: 'concurrent-edit', lost: 10 } });
    const sameTime = (revision: number, deviceId: string, value: number) => side(value, '2026-12-13T10:00:00.000Z', revision, deviceId);
    expect(merged(mergePropertyValue('number', 1, sameTime(3, 'a', 10), sameTime(4, 'a', 20))).value).toBe(20);
    expect(merged(mergePropertyValue('number', 1, sameTime(3, 'a', 10), sameTime(3, 'b', 20))).value).toBe(20);
    expect(merged(mergePropertyValue('number', 1, sameTime(3, 'b', 20), sameTime(3, 'a', 10))).value).toBe(20);
    expect(comparePropertySides(sameTime(3, 'a', 10), sameTime(3, 'a', 20))).toBeLessThan(0);
  });

  it('an edit against a clear is also last-writer-wins and says what was lost', () => {
    const edit = side('2026-12-20', '2026-12-13T10:00:00.000Z', 3);
    const clear = side(null, '2026-12-13T10:00:05.000Z', 3);
    expect(mergePropertyValue('date', '2026-12-01', edit, clear)).toEqual({ kind: 'merged', value: null, conflict: { reason: 'concurrent-edit', lost: '2026-12-20' } });
    expect(mergePropertyValue('date', '2026-12-01', clear, edit)).toEqual({ kind: 'merged', value: null, conflict: { reason: 'concurrent-edit', lost: '2026-12-20' } });
  });

  it('url and select are scalars, not text', () => {
    const a = side('https://a.example', '2026-12-13T10:00:00.000Z');
    const b = side('https://b.example', '2026-12-13T10:00:09.000Z');
    expect(merged(mergePropertyValue('url', 'https://base.example', a, b)).value).toBe('https://b.example');
    expect(merged(mergePropertyValue('select', 'x', side('a'), side('b', '2026-12-13T10:00:09.000Z'))).value).toBe('b');
  });
});

describe('mergePropertyValue: text is merged on the Hub', () => {
  it('answers needs-hub-merge only when both sides changed it to different strings', () => {
    expect(mergePropertyValue('text', 'a', side('b'), side('c'))).toEqual({ kind: 'needs-hub-merge' });
    expect(mergePropertyValue('text', null, side('b'), side('c'))).toEqual({ kind: 'needs-hub-merge' });
    expect(mergePropertyValue('text', 'a', side('b'), side('a'))).toEqual({ kind: 'merged', value: 'b', conflict: null });
    expect(mergePropertyValue('text', 'a', side('a'), side('c'))).toEqual({ kind: 'merged', value: 'c', conflict: null });
    expect(mergePropertyValue('text', 'a', side('b'), side('b'))).toEqual({ kind: 'merged', value: 'b', conflict: null });
  });

  it('a clear against an edit is last-writer-wins, not a text merge', () => {
    const outcome = mergePropertyValue('text', 'a', side('b', '2026-12-13T10:00:00.000Z'), side(null, '2026-12-13T10:00:05.000Z'));
    expect(outcome).toEqual({ kind: 'merged', value: null, conflict: { reason: 'concurrent-edit', lost: 'b' } });
  });
});

describe('mergePropertyValue: multi-select and relation are an add-wins set', () => {
  it('keeps both sides additions', () => {
    const outcome = merged(mergePropertyValue('multi-select', ['a'], side(['a', 'x']), side(['a', 'y'])));
    expect(outcome).toEqual({ kind: 'merged', value: ['a', 'x', 'y'], conflict: null });
    expect(mergePropertyValue('multi-select', ['a'], side(['a', 'y']), side(['a', 'x']))).toEqual(outcome);
  });

  it('drops an element only when a side removed it and the other did not add it', () => {
    expect(merged(mergePropertyValue('relation', ['a', 'b'], side(['a']), side(['a', 'b', 'c']))).value).toEqual(['a', 'c']);
    expect(merged(mergePropertyValue('relation', ['a', 'b'], side(['b']), side(['a']))).value).toBeNull();
    expect(merged(mergePropertyValue('relation', ['a', 'b'], side(['a', 'b', 'z']), side(['a']))).value).toEqual(['a', 'z']);
  });

  it('a side that did not change the set takes the other side verbatim, order included', () => {
    expect(merged(mergePropertyValue('multi-select', ['a', 'b'], side(['b', 'a']), side(['a', 'b', 'c']))).value).toEqual(['a', 'b', 'c']);
    expect(merged(mergePropertyValue('multi-select', ['a', 'b'], side(['b', 'a', 'z']), side(['a', 'b']))).value).toEqual(['b', 'a', 'z']);
  });

  it('treats a missing value as the empty set, and an empty result as a clear', () => {
    expect(merged(mergePropertyValue('multi-select', null, side(['a']), side(['b']))).value).toEqual(['a', 'b']);
    expect(merged(mergePropertyValue('multi-select', ['a'], side(null), side(null))).value).toBeNull();
    expect(merged(mergePropertyValue('multi-select', ['a'], side(null), side(['a', 'b']))).value).toEqual(['b']);
  });

  it('a union past the cap keeps the later writer and reports the other side as lost', () => {
    const ids = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => `o${from + i}`);
    const base = ids(0, 60);
    const ours = side([...base, ...ids(100, 130)], '2026-12-13T10:00:00.000Z');
    const theirs = side([...base, ...ids(200, 230)], '2026-12-13T10:00:09.000Z');
    const forward = mergePropertyValue('multi-select', base, ours, theirs);
    expect(forward).toEqual({ kind: 'merged', value: theirs.value, conflict: { reason: 'limit-exceeded', lost: ours.value } });
    expect(mergePropertyValue('multi-select', base, theirs, ours)).toEqual(forward);
    expect(SELECT_OPTIONS_MAX).toBe(100);
    expect(RELATIONS_PER_PROPERTY_MAX).toBe(100);
  });
});

describe('seeded randomized convergence', () => {
  const universe = Array.from({ length: 12 }, (_, i) => `e${String.fromCharCode(97 + i)}`);
  const pick = (r: () => number, count: number): string[] => {
    const pool = [...universe];
    const out: string[] = [];
    for (let i = 0; i < count && pool.length > 0; i += 1) out.push(pool.splice(Math.floor(r() * pool.length), 1)[0]!);
    return out;
  };
  const mutate = (r: () => number, from: string[]): string[] => {
    const out = from.filter(() => r() > 0.3);
    for (const entry of pick(r, Math.floor(r() * 4))) if (!out.includes(entry)) out.push(entry);
    if (r() < 0.3) out.reverse();
    return out;
  };

  it('A merge B equals B merge A for the set kinds (4,000 cases), with every addition kept', () => {
    const r = rng(20261213);
    for (let n = 0; n < 4000; n += 1) {
      const kind: PropertyKind = n % 2 === 0 ? 'multi-select' : 'relation';
      const base = r() < 0.2 ? null : pick(r, Math.floor(r() * 7));
      const a = mutate(r, base ?? []);
      const b = mutate(r, base ?? []);
      const sa = side(a.length === 0 ? null : a, '2026-12-13T10:00:00.000Z', 1 + Math.floor(r() * 3), 'a');
      const sb = side(b.length === 0 ? null : b, '2026-12-13T10:00:00.000Z', 1 + Math.floor(r() * 3), 'b');
      const ab = mergePropertyValue(kind, base, sa, sb);
      const ba = mergePropertyValue(kind, base, sb, sa);
      expect(ab).toEqual(ba);
      const result = merged(ab).value;
      const members = new Set(Array.isArray(result) ? result : []);
      expect(new Set(Array.isArray(result) ? result : []).size).toBe(Array.isArray(result) ? result.length : 0);
      const baseSet = new Set(base ?? []);
      for (const entry of new Set([...a, ...b])) if (!baseSet.has(entry)) expect(members.has(entry), `${entry} added by a side is kept`).toBe(true);
      for (const entry of baseSet) expect(members.has(entry), `${entry} survives only if both sides kept it`).toBe(a.includes(entry) && b.includes(entry));
    }
  });

  it('is symmetric for scalars too (3,000 cases): the same value and the same conflict whichever side is ours', () => {
    const r = rng(7);
    const kinds: PropertyKind[] = ['number', 'checkbox', 'date', 'select', 'url'];
    const value = (kind: PropertyKind): ItemPropertyValue | null => {
      if (r() < 0.15) return null;
      switch (kind) {
        case 'number': return Math.floor(r() * 4);
        case 'checkbox': return r() < 0.5;
        case 'date': return `2026-12-0${1 + Math.floor(r() * 4)}`;
        case 'select': return `o${Math.floor(r() * 3)}`;
        default: return `https://e${Math.floor(r() * 3)}.example`;
      }
    };
    for (let n = 0; n < 3000; n += 1) {
      const kind = kinds[n % kinds.length]!;
      const base = value(kind);
      const sa = side(value(kind), `2026-12-13T10:00:0${Math.floor(r() * 3)}.000Z`, 1 + Math.floor(r() * 3), r() < 0.5 ? 'a' : 'b');
      const sb = side(value(kind), `2026-12-13T10:00:0${Math.floor(r() * 3)}.000Z`, 1 + Math.floor(r() * 3), r() < 0.5 ? 'a' : 'b');
      expect(mergePropertyValue(kind, base, sa, sb)).toEqual(mergePropertyValue(kind, base, sb, sa));
    }
  });

  it('is idempotent: merging a result with itself or with either side again changes nothing for a set', () => {
    const r = rng(99);
    for (let n = 0; n < 500; n += 1) {
      const base = pick(r, 4);
      const a = side(mutate(r, base));
      const b = side(mutate(r, base));
      const first = merged(mergePropertyValue('multi-select', base, a, b)).value;
      const again = merged(mergePropertyValue('multi-select', first, side(first), side(first))).value;
      expect(again).toEqual(first);
    }
  });
});

describe('mergePropertyRecords: a whole item, safe against hostile property IDs', () => {
  const entry = (value: ItemPropertyValue, updatedAt = '2026-12-13T10:00:00.000Z', revision = 1) => ({ value, updatedAt, revision });
  const kinds: Record<string, PropertyKind> = { n: 'number', tags: 'multi-select', note: 'text' };
  const kindOf = (id: string): PropertyKind | undefined => (Object.prototype.hasOwnProperty.call(kinds, id) ? kinds[id] : undefined);

  it('merges each property by its own rule and reports text, conflicts and unknown IDs', () => {
    const base = { n: 1, tags: ['a'], note: 'x' };
    const ours: PropertyRecord = { n: entry(2, '2026-12-13T10:00:00.000Z'), tags: entry(['a', 'b']), note: entry('mine'), gone: entry(1) };
    const theirs: PropertyRecord = { n: entry(3, '2026-12-13T10:00:09.000Z'), tags: entry(['a', 'c']), note: entry('theirs') };
    const result = mergePropertyRecords(kindOf, base, ours, theirs);
    expect({ ...result.values }).toEqual({ n: 3, tags: ['a', 'b', 'c'] });
    expect({ ...result.conflicts }).toEqual({ n: { reason: 'concurrent-edit', lost: 2 } });
    expect(result.needsHubMerge).toEqual(['note']);
    expect(result.unknown).toEqual(['gone']);
    const swapped = mergePropertyRecords(kindOf, base, theirs, ours);
    expect({ ...swapped.values }).toEqual({ ...result.values });
    expect(swapped.needsHubMerge).toEqual(result.needsHubMerge);
  });

  it('omits a cleared property and never reads through the prototype chain', () => {
    const result = mergePropertyRecords(kindOf, { n: 1 }, {}, {});
    expect(Object.keys(result.values)).toEqual([]);
    expect(mergePropertyRecords(kindOf, null, null, null).values).toEqual({});
    // `constructor` and `toString` are not own keys of an empty record, so they are no property here.
    expect(mergePropertyRecords(() => 'text', null, {}, {}).unknown).toEqual([]);
  });

  it('keeps an own __proto__ property ID as an ordinary key: no prototype swap, no pollution', () => {
    const hostile = JSON.parse('{"__proto__":{"value":"evil","updatedAt":"2026-12-13T10:00:00.000Z","revision":1},"constructor":{"value":["x"],"updatedAt":"2026-12-13T10:00:00.000Z","revision":1}}') as PropertyRecord;
    const result = mergePropertyRecords(() => 'text', null, hostile, {});
    expect(Object.getPrototypeOf(result.values)).toBeNull();
    expect(Object.getOwnPropertyDescriptor(result.values, '__proto__')?.value).toBe('evil');
    expect(Object.keys(result.values).sort()).toEqual(['__proto__', 'constructor']);
    expect(result.unknown).toEqual([]);
    expect(({} as { evil?: unknown }).evil).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'value')).toBe(false);

    const sets = mergePropertyRecords((id) => (id === '__proto__' ? 'multi-select' : 'text'), JSON.parse('{"__proto__":["a"]}') as Record<string, ItemPropertyValue>, JSON.parse(`{"__proto__":${JSON.stringify(entry(['a', 'b']))}}`) as PropertyRecord, JSON.parse(`{"__proto__":${JSON.stringify(entry(['a', 'c']))}}`) as PropertyRecord);
    expect(Object.getOwnPropertyDescriptor(sets.values, '__proto__')?.value).toEqual(['a', 'b', 'c']);
    expect(Object.getPrototypeOf(sets.values)).toBeNull();
    expect(Object.prototype).toEqual({});
  });

  it('a record without __proto__ in a base that has one does not inherit it', () => {
    const base = JSON.parse('{"__proto__":["a"]}') as Record<string, ItemPropertyValue>;
    const result = mergePropertyRecords(() => 'multi-select', base, {}, {});
    expect(Object.keys(result.values)).toEqual([]);
  });

  it('createPropertyRecord and setPropertyKey build null-prototype records', () => {
    const record = createPropertyRecord<number>();
    setPropertyKey(record, '__proto__', 1);
    setPropertyKey(record, 'toString', 2);
    expect(Object.getPrototypeOf(record)).toBeNull();
    expect(Object.keys(record).sort()).toEqual(['__proto__', 'toString']);
    expect(record['__proto__']).toBe(1);
  });
});
