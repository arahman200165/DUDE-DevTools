import { describe, expect, it } from 'vitest';
import { generateKeyBetween, generateNKeysBetween, isOrderKey } from './fractional.js';
import { compareZ, keyAfter, keyBefore, keyBetween, reorderKey, sortByZ } from './order.js';
import { rng } from './__fixtures__/scene.js';

describe('fractional keys', () => {
  it('matches the established key format on known values', () => {
    expect(generateKeyBetween(null, null)).toBe('a0');
    expect(generateKeyBetween('a0', null)).toBe('a1');
    expect(generateKeyBetween(null, 'a0')).toBe('Zz');
    expect(generateKeyBetween('a0', 'a1')).toBe('a0V');
    expect(generateKeyBetween('a0V', 'a1')).toBe('a0l');
    expect(generateKeyBetween('Zz', 'a0')).toBe('ZzV');
    expect(generateKeyBetween('a0', 'a0V')).toBe('a0G');
    expect(generateKeyBetween('az', null)).toBe('b00');
    expect(generateNKeysBetween(null, null, 5)).toEqual(['a0', 'a1', 'a2', 'a3', 'a4']);
    expect(generateNKeysBetween('a0', 'a2', 3)).toEqual(['a0V', 'a1', 'a1V']);
  });

  it('always lands strictly between its neighbours, over thousands of random insertions', () => {
    const r = rng(7);
    let keys: string[] = [];
    for (let i = 0; i < 3000; i++) {
      const at = Math.floor(r() * (keys.length + 1));
      const k = generateKeyBetween(keys[at - 1] ?? null, keys[at] ?? null);
      expect(isOrderKey(k)).toBe(true);
      keys = [...keys.slice(0, at), k, ...keys.slice(at)];
    }
    for (let i = 1; i < keys.length; i++) expect(keys[i - 1]! < keys[i]!).toBe(true);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('keeps keys short when appending or prepending in a row', () => {
    let top: string | null = null;
    let bottom: string | null = null;
    for (let i = 0; i < 10_000; i++) {
      top = generateKeyBetween(top, null);
      bottom = generateKeyBetween(null, bottom);
    }
    expect(top!.length).toBeLessThanOrEqual(6);
    expect(bottom!.length).toBeLessThanOrEqual(6);
  });

  it('refuses reversed or invalid keys', () => {
    expect(() => generateKeyBetween('a1', 'a0')).toThrow();
    expect(() => generateKeyBetween('a1', 'a1')).toThrow();
    expect(() => generateKeyBetween('a10', null)).toThrow(); // trailing zero digit
    expect(() => generateKeyBetween('?', null)).toThrow();
    expect(isOrderKey('')).toBe(false);
    expect(isOrderKey('a')).toBe(false);
    expect(isOrderKey('a1!')).toBe(false);
    expect(isOrderKey(5)).toBe(false);
  });
});

describe('the total order (z, ID)', () => {
  it('breaks equal keys on the ID, identically in any input order', () => {
    const items = [
      { id: 'b', z: 'a1' },
      { id: 'a', z: 'a1' },
      { id: 'c', z: 'a0' },
    ];
    const want = ['c', 'a', 'b'];
    expect(sortByZ(items).map((i) => i.id)).toEqual(want);
    expect(sortByZ(items.slice().reverse()).map((i) => i.id)).toEqual(want);
    expect(compareZ('a1', 'a', 'a1', 'b')).toBe(-1);
    expect(compareZ('a1', 'b', 'a1', 'b')).toBe(0);
  });

  it('keyBetween never throws: equal or reversed neighbours give a key above both, damaged neighbours count as open ends', () => {
    expect(keyBetween('a1', 'a1') > 'a1').toBe(true);
    expect(keyBetween('a2', 'a1') > 'a2').toBe(true);
    expect(isOrderKey(keyBetween('!!', 'a1'))).toBe(true);
    expect(keyBetween('!!', 'a1') < 'a1').toBe(true);
    expect(keyAfter(null)).toBe('a0');
    expect(keyAfter('a0') > 'a0').toBe(true);
    expect(keyBefore('a0') < 'a0').toBe(true);
  });

  it('reorderKey gives the key for front, back, forward and backward, or nothing when already there', () => {
    const order = [
      { id: 'a', z: 'a0' },
      { id: 'b', z: 'a1' },
      { id: 'c', z: 'a2' },
    ];
    const place = (id: string, z: string) => sortByZ(order.map((o) => (o.id === id ? { id, z } : o))).map((o) => o.id);
    expect(place('a', reorderKey(order, 'a', 'front')!)).toEqual(['b', 'c', 'a']);
    expect(place('c', reorderKey(order, 'c', 'back')!)).toEqual(['c', 'a', 'b']);
    expect(place('a', reorderKey(order, 'a', 'forward')!)).toEqual(['b', 'a', 'c']);
    expect(place('c', reorderKey(order, 'c', 'backward')!)).toEqual(['a', 'c', 'b']);
    expect(reorderKey(order, 'c', 'front')).toBeUndefined();
    expect(reorderKey(order, 'a', 'back')).toBeUndefined();
    expect(reorderKey(order, 'c', 'forward')).toBeUndefined();
    expect(reorderKey(order, 'a', 'backward')).toBeUndefined();
    expect(reorderKey(order, 'zz', 'front')).toBeUndefined();
  });
});
