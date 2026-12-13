import { describe, expect, it } from 'vitest';
import { merge3 } from './merge3.js';

/**
 * Regression for the `__proto__` finding of the 32-SS5 formula spike (PD-244, Milestone 1007): the merge result used to be built with `out[k] = value`, which for `k === '__proto__'` swapped the result's
 * prototype (an object value) or dropped the key (a primitive one). An own `__proto__` key, as `JSON.parse` creates one, must survive as a plain own key on a result with a normal prototype.
 */
const parse = (text: string): Record<string, unknown> => JSON.parse(text) as Record<string, unknown>;

describe('merge3 with a __proto__ key', () => {
  it('keeps an own __proto__ key from one side, with a normal prototype and no pollution', () => {
    const local = parse('{"a":1,"__proto__":{"polluted":true}}');
    const remote = parse('{"a":1}');
    const result = merge3({ a: 1 }, local, remote);
    expect(result.kind).toBe('merged');
    if (result.kind !== 'merged') return;
    const value = result.value as Record<string, unknown>;
    expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(value, '__proto__')).toBe(true);
    expect(Object.getOwnPropertyDescriptor(value, '__proto__')?.value).toEqual({ polluted: true });
    expect((value as { polluted?: unknown }).polluted).toBeUndefined();
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
  });

  it('keeps a primitive __proto__ value (it used to be dropped)', () => {
    const result = merge3(null, parse('{"__proto__":"x"}'), parse('{"__proto__":"x","b":2}'));
    expect(result.kind).toBe('merged');
    if (result.kind !== 'merged') return;
    const value = result.value as Record<string, unknown>;
    expect(Object.getOwnPropertyDescriptor(value, '__proto__')?.value).toBe('x');
    expect(value['b']).toBe(2);
    expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
  });

  it('merges __proto__ fields three-way like any other key and reports a real conflict by that name', () => {
    const base = parse('{"__proto__":1,"k":1}');
    const merged = merge3(base, parse('{"__proto__":2,"k":1}'), parse('{"__proto__":1,"k":5}'));
    expect(merged.kind).toBe('merged');
    if (merged.kind === 'merged') {
      const value = merged.value as Record<string, unknown>;
      expect(Object.getOwnPropertyDescriptor(value, '__proto__')?.value).toBe(2);
      expect(value['k']).toBe(5);
    }
    expect(merge3(base, parse('{"__proto__":2,"k":1}'), parse('{"__proto__":3,"k":1}'))).toEqual({ kind: 'conflict', fields: ['__proto__'] });
  });

  it('never resolves a field rule through the prototype chain', () => {
    // `rules['__proto__']` and `rules['constructor']` are inherited objects, not rules: both fields stay a plain conflict.
    const base = parse('{"__proto__":"a","constructor":"a"}');
    const result = merge3(base, parse('{"__proto__":"b","constructor":"b"}'), parse('{"__proto__":"c","constructor":"c"}'), { other: 'max-iso' });
    expect(result).toEqual({ kind: 'conflict', fields: ['__proto__', 'constructor'] });
  });

  it('treats a key present on one side only as absent on the other, not as an inherited value', () => {
    const result = merge3({}, { a: 1 }, {});
    expect(result).toEqual({ kind: 'merged', value: { a: 1 } });
    const noKey = merge3({}, {}, {});
    expect(noKey).toEqual({ kind: 'merged', value: {} });
    expect(Object.keys((noKey as { value: object }).value)).toEqual([]);
  });
});
