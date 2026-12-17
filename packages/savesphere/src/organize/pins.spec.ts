import { describe, expect, it } from 'vitest';
import { NO_PINS, PIN_FIELDS, isPinned, parsePins, pinField, pinForField, pinnedFields, pinsAfterOwnerAction, pinsEqual, pinsMerge } from './pins.js';
import type { Pins } from './pins.js';
import { prng } from './organize-testing.js';

const randomPins = (rand: () => number): Pins => {
  const pins: Pins = {};
  for (const field of PIN_FIELDS) if (rand() < 0.5) pins[field] = true;
  return pins;
};

describe('pins', () => {
  it('pins a field without changing the input', () => {
    const before: Pins = { title: true };
    const after = pinField(before, 'tags');
    expect(after).toEqual({ title: true, tags: true });
    expect(before).toEqual({ title: true });
    expect(isPinned(after, 'tags')).toBe(true);
    expect(isPinned(after, 'type')).toBe(false);
    expect(isPinned(undefined, 'title')).toBe(false);
    expect(Object.isFrozen(NO_PINS)).toBe(true);
  });

  it('maps field kinds to pins: the notebook is the destination; links and properties have none', () => {
    expect(pinForField('title')).toBe('title');
    expect(pinForField('type_id')).toBe('type');
    expect(pinForField('tags')).toBe('tags');
    expect(pinForField('notebook')).toBe('destination');
    expect(pinForField('links')).toBeNull();
    expect(pinForField('properties')).toBeNull();
  });

  it('a manual set or a reject pins the field; accepting does not', () => {
    expect(pinsAfterOwnerAction({}, 'title', 'set')).toEqual({ title: true });
    expect(pinsAfterOwnerAction({}, 'destination', 'reject')).toEqual({ destination: true });
    expect(pinsAfterOwnerAction({ tags: true }, 'title', 'accept')).toEqual({ tags: true });
  });

  it('reads untrusted pins: only the four keys, only true, prototype keys dropped', () => {
    const polluted = JSON.parse('{"title":true,"type":"yes","tags":1,"destination":true,"__proto__":{"tags":true},"body":true}');
    expect(parsePins(polluted)).toEqual({ title: true, destination: true });
    expect(parsePins(null)).toEqual({});
    expect(parsePins('title')).toEqual({});
    expect(parsePins([true])).toEqual({});
    expect(isPinned(Object.create({ title: true }), 'title')).toBe(false);
    expect(pinField({} as Pins, 'body' as never)).toEqual({});
  });

  it('merges as a set union: commutative, associative, idempotent, with an identity', () => {
    const rand = prng(7);
    for (let i = 0; i < 500; i++) {
      const a = randomPins(rand);
      const b = randomPins(rand);
      const c = randomPins(rand);
      expect(pinsEqual(pinsMerge(a, b), pinsMerge(b, a))).toBe(true);
      expect(pinsEqual(pinsMerge(pinsMerge(a, b), c), pinsMerge(a, pinsMerge(b, c)))).toBe(true);
      expect(pinsEqual(pinsMerge(a, a), a)).toBe(true);
      expect(pinsEqual(pinsMerge(a, {}), a)).toBe(true);
      // Canonical key order, so the serialised form is identical on every replica.
      expect(JSON.stringify(pinsMerge(a, b))).toBe(JSON.stringify(pinsMerge(b, a)));
      expect(pinnedFields(pinsMerge(a, b)).length).toBeGreaterThanOrEqual(Math.max(pinnedFields(a).length, pinnedFields(b).length));
    }
  });

  it('a merge keeps a pin either side set (pins are never lost to a sync)', () => {
    expect(pinsMerge({ title: true }, { type: true })).toEqual({ title: true, type: true });
    expect(pinsMerge(undefined, undefined)).toEqual({});
  });
});
