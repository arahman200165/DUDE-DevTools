import { describe, expect, it } from 'vitest';
import { mergeItemMeta } from './merge.js';
import type { MetaMergeOutcome, MetaSide } from './merge.js';
import type { ItemMeta } from './item.js';
import { PIN_FIELDS, pinsMerge } from './organize/pins.js';
import type { Pins } from './organize/pins.js';

/** The offline merge matrix of pins (32-SS5, Milestone 1032, PD-257): a pin is a set element and the merge is the union, in either order, with any base, and never depends on who edited last. */
const T1 = '2026-12-01T10:00:00.000Z';
const T2 = '2026-12-01T11:00:00.000Z';
const base: ItemMeta = { type: 'note', title: 'T', pinned: false, archived: false, needsReview: false, trashedAt: null, collectionIds: [], tags: [] };
const side = (pins: Pins | undefined, updatedAt: string, deviceId: string, extra: Partial<ItemMeta> = {}): MetaSide => ({ meta: { ...base, ...extra, ...(pins === undefined ? {} : { pins }) }, updatedAt, deviceId });
const merged = (out: MetaMergeOutcome): ItemMeta => {
  if (out.kind !== 'merged') throw new Error(`expected merged, got ${out.kind}`);
  return out.meta;
};

const SUBSETS: Pins[] = [{}, { title: true }, { type: true }, { tags: true }, { destination: true }, { title: true, tags: true }, { type: true, destination: true }, { title: true, type: true, tags: true, destination: true }];

describe('pins in mergeItemMeta', () => {
  it('is the union in both orders for every pair of pin sets', () => {
    for (const a of SUBSETS) {
      for (const b of SUBSETS) {
        const left = mergeItemMeta(base, side(a, T1, 'dev-a'), side(b, T2, 'dev-b'));
        const right = mergeItemMeta(base, side(b, T2, 'dev-b'), side(a, T1, 'dev-a'));
        expect(merged(left).pins).toEqual(merged(right).pins);
        expect(merged(left).pins ?? {}).toEqual(pinsMerge(a, b));
      }
    }
  });

  it('keeps a pin when the other side never heard of pins (the field is absent)', () => {
    const out = merged(mergeItemMeta(base, side({ title: true }, T1, 'dev-a'), side(undefined, T2, 'dev-b', { title: 'Renamed' })));
    expect(out.pins).toEqual({ title: true });
    expect(out.title).toBe('Renamed');
  });

  it('does not depend on which side wrote last', () => {
    for (const [first, second] of [[T1, T2], [T2, T1]] as const) {
      const out = merged(mergeItemMeta(base, side({ tags: true }, first, 'dev-a'), side({ destination: true }, second, 'dev-b')));
      expect(out.pins).toEqual({ tags: true, destination: true });
    }
  });

  it('omits the field when neither side pinned anything, so an item with no pins is unchanged', () => {
    const out = merged(mergeItemMeta(base, side({}, T1, 'dev-a'), side(undefined, T2, 'dev-b')));
    expect('pins' in out).toBe(false);
  });

  it('drops anything that is not one of the four known pins', () => {
    const hostile = JSON.parse('{"__proto__":{"title":true},"admin":true,"title":"yes","type":true}') as Pins;
    const out = merged(mergeItemMeta(base, side(hostile, T1, 'dev-a'), side(undefined, T2, 'dev-b')));
    expect(out.pins).toEqual({ type: true });
    expect(Object.keys(out.pins ?? {}).every((key) => (PIN_FIELDS as readonly string[]).includes(key))).toBe(true);
  });

  it('carries the union into a limit conflict too', () => {
    const many = (prefix: string): string[] => Array.from({ length: 64 }, (_, i) => prefix + i);
    const out = mergeItemMeta(base, side({ title: true }, T1, 'dev-a', { tags: many('p') }), side({ type: true }, T2, 'dev-b', { tags: many('q') }));
    if (out.kind !== 'conflict') throw new Error('expected conflict');
    expect(out.meta.pins).toEqual({ title: true, type: true });
  });
});
