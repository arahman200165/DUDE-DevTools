import { describe, expect, it } from 'vitest';
import type { QueryPropertyDef } from './query-model.js';
import { pruneStaleQueryReferences } from './query-prune.js';

const select: QueryPropertyDef = { id: 'sel', kind: 'select', config: { options: [{ id: 'a' }, { id: 'b' }] } };
const num: QueryPropertyDef = { id: 'num', kind: 'number', config: {} };
const live = new Map([[select.id, select], [num.id, num]]);
const known = new Set(['sel', 'num', 'old']);

describe('pruneStaleQueryReferences', () => {
  it('drops conditions, sorts, groups and visible columns of a deleted property', () => {
    const out = pruneStaleQueryReferences({
      filters: [{ mode: 'and', conditions: [{ field: 'property', propertyId: 'old', op: 'eq', value: 1 }, { field: 'property', propertyId: 'num', op: 'eq', value: 1 }] }],
      sorts: [{ by: 'property', propertyId: 'old', dir: 'asc' }, { by: 'title', dir: 'asc' }],
      group: { propertyId: 'old' },
      visibleProperties: ['old', 'num'],
    }, live, known, false);
    expect(out).toEqual({
      filters: [{ mode: 'and', conditions: [{ field: 'property', propertyId: 'num', op: 'eq', value: 1 }] }],
      sorts: [{ by: 'title', dir: 'asc' }],
      visibleProperties: ['num'],
    });
  });

  it('keeps a reference the definition set never held on save and prunes it on evaluation', () => {
    const raw = { filters: [{ mode: 'and', conditions: [{ field: 'property', propertyId: 'typo', op: 'eq', value: 1 }] }] };
    expect((pruneStaleQueryReferences(raw, live, known, false).filters as Array<{ conditions: unknown[] }>)[0]?.conditions).toHaveLength(1);
    expect((pruneStaleQueryReferences(raw, live, known, true).filters as Array<{ conditions: unknown[] }>)[0]?.conditions).toHaveLength(0);
  });

  it('removes select options the definition dropped and the condition left with none', () => {
    const out = pruneStaleQueryReferences({
      filters: [{ mode: 'or', conditions: [
        { field: 'property', propertyId: 'sel', op: 'is', value: 'gone' },
        { field: 'property', propertyId: 'sel', op: 'any-of', values: ['a', 'gone'] },
        { field: 'property', propertyId: 'sel', op: 'any-of', values: ['gone'] },
      ] }],
    }, live, known, true);
    expect(out.filters).toEqual([{ mode: 'or', conditions: [{ field: 'property', propertyId: 'sel', op: 'any-of', values: ['a'] }] }]);
  });

  it('does not mutate its input', () => {
    const raw = { sorts: [{ by: 'property', propertyId: 'old', dir: 'asc' }] };
    const copy = JSON.stringify(raw);
    pruneStaleQueryReferences(raw, live, known, true);
    expect(JSON.stringify(raw)).toBe(copy);
  });
});
