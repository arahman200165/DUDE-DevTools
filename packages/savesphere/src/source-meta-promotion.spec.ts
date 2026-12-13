import { describe, expect, it } from 'vitest';
import { coerceSourceValue, planSourceMetaPromotion } from './source-meta-promotion.js';
import type { PromotionPropertyDef } from './source-meta-promotion.js';

const defs: PromotionPropertyDef[] = [
  { id: 'p-status', name: 'Status', kind: 'select', config: { options: [{ id: 'todo', name: 'To do', color: null }, { id: 'done', name: 'Done', color: null }] } },
  { id: 'p-due', name: 'Due', kind: 'date', config: { includeTime: false, timeZone: 'owner' } },
  { id: 'p-pts', name: 'Points', kind: 'number', config: {} },
  { id: 'p-tags', name: 'Tags', kind: 'multi-select', config: { options: [{ id: 'a', name: 'alpha', color: null }, { id: 'b', name: 'beta', color: null }] } },
  { id: 'p-link', name: 'Link', kind: 'url', config: {} },
  { id: 'p-note', name: 'Summary', kind: 'text', config: {} },
  { id: 'p-flag', name: 'Flag', kind: 'checkbox', config: {} },
  { id: 'p-calc', name: 'Calc', kind: 'formula', config: { source: '1' } },
  { id: 'p-gone', name: 'Archived', kind: 'text', config: {}, deletedAt: '2026-12-13T00:00:00.000Z' },
];

describe('planSourceMetaPromotion (PD-244)', () => {
  it('copies keys matching a property name case-insensitively, through the value validator, and leaves the rest', () => {
    const meta = { STATUS: 'done', due: '2026-12-20', points: '8', tags: 'Alpha, beta', link: 'https://example.com', summary: 'Hi', flag: 'yes', author: 'Ada', year: 2026, Calc: 5, archived: 'x' };
    const plan = planSourceMetaPromotion(defs, meta);
    expect(plan.properties).toEqual([
      { key: 'STATUS', propertyId: 'p-status', value: 'done' },
      { key: 'due', propertyId: 'p-due', value: '2026-12-20' },
      { key: 'points', propertyId: 'p-pts', value: 8 },
      { key: 'tags', propertyId: 'p-tags', value: ['a', 'b'] },
      { key: 'link', propertyId: 'p-link', value: 'https://example.com' },
      { key: 'summary', propertyId: 'p-note', value: 'Hi' },
      { key: 'flag', propertyId: 'p-flag', value: true },
    ]);
    expect({ ...plan.remaining }).toEqual({ author: 'Ada', year: 2026, Calc: 5, archived: 'x' });
    expect(plan.promotedKeys.sort()).toEqual(['STATUS', 'due', 'flag', 'link', 'points', 'summary', 'tags']);
    expect(plan.skipped).toEqual([{ key: 'Calc', propertyId: 'p-calc', code: 'computed-kind' }]);
  });

  it('skips a value that does not fit and keeps its key', () => {
    const plan = planSourceMetaPromotion(defs, { status: 'blocked', due: 'next week', points: 'lots', link: 'javascript:alert(1)', tags: 'alpha, gamma', flag: 'maybe' });
    expect(plan.properties).toEqual([]);
    expect(plan.skipped.map((s) => s.code)).toEqual(Array(6).fill('invalid-value'));
    expect(Object.keys(plan.remaining).sort()).toEqual(['due', 'flag', 'link', 'points', 'status', 'tags']);
    expect(plan.promotedKeys).toEqual([]);
  });

  it('is idempotent: a second run with the promoted values present writes nothing and answers the same read-only block', () => {
    const meta = { status: 'To do', points: 3, extra: 'kept' };
    const first = planSourceMetaPromotion(defs, meta);
    const existing = Object.fromEntries(first.properties.map((p) => [p.propertyId, p.value]));
    const second = planSourceMetaPromotion(defs, meta, existing);
    expect(second.properties).toEqual([]);
    expect(second.promotedKeys).toEqual(first.promotedKeys);
    expect({ ...second.remaining }).toEqual({ ...first.remaining });
    expect(second.skipped).toEqual([]);
  });

  it('never overwrites a value the owner has since changed, and keeps that key visible', () => {
    const plan = planSourceMetaPromotion(defs, { status: 'done' }, { 'p-status': 'todo' });
    expect(plan.properties).toEqual([]);
    expect(plan.skipped).toEqual([{ key: 'status', propertyId: 'p-status', code: 'already-set' }]);
    expect({ ...plan.remaining }).toEqual({ status: 'done' });
  });

  it('two keys for one property: the first in code-unit order promotes, the other stays', () => {
    const plan = planSourceMetaPromotion(defs, { status: 'done', Status: 'todo' });
    expect(plan.properties).toEqual([{ key: 'Status', propertyId: 'p-status', value: 'todo' }]);
    expect(plan.skipped).toEqual([{ key: 'status', propertyId: 'p-status', code: 'duplicate-key' }]);
    expect({ ...plan.remaining }).toEqual({ status: 'done' });
  });

  it('is pure and tolerant: it never mutates its input and a non-object source_meta promotes nothing', () => {
    const meta = { status: 'done', nested: { a: 1 } };
    const copy = JSON.stringify(meta);
    planSourceMetaPromotion(defs, meta);
    expect(JSON.stringify(meta)).toBe(copy);
    for (const bad of [null, undefined, 'x', 5, ['status'], true]) expect(planSourceMetaPromotion(defs, bad).properties).toEqual([]);
    expect(planSourceMetaPromotion([], { status: 'x' }).properties).toEqual([]);
  });

  it('keeps an own __proto__ key as an ordinary remaining key and never pollutes', () => {
    const meta = JSON.parse('{"__proto__":{"polluted":true},"status":"done","constructor":"c"}') as Record<string, unknown>;
    const plan = planSourceMetaPromotion([...defs, { id: 'p-ctor', name: 'constructor', kind: 'text', config: {} }], meta);
    expect(Object.getPrototypeOf(plan.remaining)).toBeNull();
    expect(Object.getOwnPropertyDescriptor(plan.remaining, '__proto__')?.value).toEqual({ polluted: true });
    expect(plan.properties.map((p) => p.propertyId)).toEqual(['p-status', 'p-ctor']);
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
    // a property NAMED __proto__ is just a name
    const named = planSourceMetaPromotion([{ id: 'p-x', name: '__proto__', kind: 'text', config: {} }], meta);
    expect(named.properties).toEqual([]);
    expect(named.skipped).toEqual([{ key: '__proto__', propertyId: 'p-x', code: 'invalid-value' }]);
  });

  it('coerces loosely typed front matter', () => {
    const find = (id: string) => defs.find((d) => d.id === id)!;
    expect(coerceSourceValue(find('p-note'), 5)).toBe('5');
    expect(coerceSourceValue(find('p-pts'), '1.5')).toBe(1.5);
    expect(coerceSourceValue(find('p-pts'), 'x')).toBe('x');
    expect(coerceSourceValue(find('p-flag'), 'No')).toBe(false);
    expect(coerceSourceValue(find('p-status'), 'DONE')).toBe('done');
    expect(coerceSourceValue(find('p-status'), 'done')).toBe('done');
    expect(coerceSourceValue(find('p-tags'), ['alpha', 'BETA'])).toEqual(['a', 'b']);
    expect(coerceSourceValue(find('p-tags'), ['alpha', 'unknown'])).toEqual(['alpha', 'unknown']);
    expect(coerceSourceValue(find('p-due'), ' 2026-12-13 ')).toBe('2026-12-13');
  });
});
