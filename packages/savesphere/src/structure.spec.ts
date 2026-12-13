import { describe, expect, it } from 'vitest';
import { ITEM_BASE_KINDS } from './item.js';
import { PROPERTIES_PER_TYPE_MAX, PROPERTY_TEXT_MAX_LENGTH, RELATIONS_PER_PROPERTY_MAX, SELECT_OPTIONS_MAX } from './limits.js';
import {
  BUILTIN_ITEM_TYPES, COMPUTED_PROPERTY_KINDS, PROPERTY_DEF_KINDS, PROPERTY_KINDS, STRUCTURE_FEED_KINDS, VIEW_KINDS, builtinItemTypeId, isBuiltinItemTypeId, isItemTypeId, isPropertyDate, isPropertyDefId,
  itemPropertyKey, itemTypeRowId, parseItemPropertyKey, propertyValueColumns, propertyValueFromColumns, sanitizePropertyConfig, structureNameKey, validatePropertyValueShape,
} from './structure.js';

const ITEM = '01890000-0000-7000-8000-000000000001';
const OTHER = '01890000-0000-7000-8000-000000000002';

describe('structure closed sets and limits (PD-243 to PD-246)', () => {
  it('has eight stored property kinds, two computed kinds, five view kinds and the structure feed kinds', () => {
    expect([...PROPERTY_KINDS]).toEqual(['text', 'number', 'checkbox', 'date', 'select', 'multi-select', 'url', 'relation']);
    expect([...COMPUTED_PROPERTY_KINDS]).toEqual(['formula', 'rollup']);
    expect(PROPERTY_DEF_KINDS).toHaveLength(10);
    expect([...VIEW_KINDS]).toEqual(['list', 'table', 'board', 'calendar', 'gallery']);
    expect([...STRUCTURE_FEED_KINDS]).toEqual(['item-type', 'property-def', 'view', 'saved-search', 'item-property']);
    expect(PROPERTIES_PER_TYPE_MAX).toBe(64);
    expect(SELECT_OPTIONS_MAX).toBe(100);
    expect(PROPERTY_TEXT_MAX_LENGTH).toBe(10_000);
    expect(RELATIONS_PER_PROPERTY_MAX).toBe(100);
  });

  it('seeds one built-in row per base kind with a stable builtin: ID', () => {
    expect(BUILTIN_ITEM_TYPES.map((type) => type.baseKind)).toEqual([...ITEM_BASE_KINDS]);
    expect(BUILTIN_ITEM_TYPES.map((type) => type.id)).toEqual(ITEM_BASE_KINDS.map((kind) => `builtin:${kind}`));
    expect(BUILTIN_ITEM_TYPES.map((type) => type.position)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(new Set(BUILTIN_ITEM_TYPES.map((type) => structureNameKey(type.name))).size).toBe(9);
    expect(builtinItemTypeId('task')).toBe('builtin:task');
    expect(isBuiltinItemTypeId('builtin:event')).toBe(true);
    expect(isBuiltinItemTypeId('builtin:folder')).toBe(false);
    expect(isItemTypeId(ITEM)).toBe(true);
    expect(isItemTypeId('builtin:nope')).toBe(false);
  });

  it('resolves an item to its type row: type_id, else the built-in row of its base kind, else none for the vault', () => {
    expect(itemTypeRowId({ type: 'task' })).toBe('builtin:task');
    expect(itemTypeRowId({ type: 'note', typeId: null })).toBe('builtin:note');
    expect(itemTypeRowId({ type: 'note', typeId: OTHER })).toBe(OTHER);
    expect(itemTypeRowId({ type: 'credential' })).toBeNull();
  });

  it('keys values by stable property ID and splits the key at the first colon', () => {
    expect(isPropertyDefId(OTHER)).toBe(true);
    expect(isPropertyDefId('builtin:task:status')).toBe(true);
    expect(isPropertyDefId('Status')).toBe(false);
    expect(itemPropertyKey(ITEM, 'builtin:task:status')).toBe(`${ITEM}:builtin:task:status`);
    expect(parseItemPropertyKey(`${ITEM}:builtin:task:status`)).toEqual({ itemId: ITEM, propertyId: 'builtin:task:status' });
    expect(parseItemPropertyKey(`${ITEM}:${OTHER}`)).toEqual({ itemId: ITEM, propertyId: OTHER });
    expect(parseItemPropertyKey('nope')).toBeNull();
  });

  it('compares names case-insensitively beyond ASCII', () => {
    expect(structureNameKey('  Éclair ')).toBe(structureNameKey('éclair'));
  });
});

describe('property values', () => {
  it('validates the shape of each stored kind and its limits', () => {
    expect(validatePropertyValueShape('text', 'hello')).toEqual([]);
    expect(validatePropertyValueShape('text', 'x'.repeat(PROPERTY_TEXT_MAX_LENGTH))).toEqual([]);
    expect(validatePropertyValueShape('text', 'x'.repeat(PROPERTY_TEXT_MAX_LENGTH + 1))).toEqual(['value']);
    expect(validatePropertyValueShape('text', '')).toEqual(['value']); // clearing deletes the row
    expect(validatePropertyValueShape('number', 3.5)).toEqual([]);
    expect(validatePropertyValueShape('number', Number.NaN)).toEqual(['value']);
    expect(validatePropertyValueShape('number', Infinity)).toEqual(['value']);
    expect(validatePropertyValueShape('checkbox', false)).toEqual([]);
    expect(validatePropertyValueShape('checkbox', 0)).toEqual(['value']);
    expect(validatePropertyValueShape('date', '2026-12-13')).toEqual([]);
    expect(validatePropertyValueShape('date', '2026-12-13T10:00:00Z')).toEqual([]);
    expect(validatePropertyValueShape('date', '2026-02-31')).toEqual(['value']);
    expect(validatePropertyValueShape('date', '2026-12-13T10:00:00+02:00')).toEqual(['value']);
    expect(validatePropertyValueShape('select', 'opt-1')).toEqual([]);
    expect(validatePropertyValueShape('select', 'has space')).toEqual(['value']);
    expect(validatePropertyValueShape('multi-select', ['a', 'b'])).toEqual([]);
    expect(validatePropertyValueShape('multi-select', ['a', 'a'])).toEqual(['value']);
    expect(validatePropertyValueShape('multi-select', Array.from({ length: SELECT_OPTIONS_MAX + 1 }, (_, i) => `o${i}`))).toEqual(['value']);
    expect(validatePropertyValueShape('relation', [ITEM, OTHER])).toEqual([]);
    expect(validatePropertyValueShape('relation', ['not-an-id'])).toEqual(['value']);
    expect(validatePropertyValueShape('relation', [])).toEqual(['value']);
    const many = Array.from({ length: RELATIONS_PER_PROPERTY_MAX + 1 }, (_, i) => `01890000-0000-7000-8000-${String(i).padStart(12, '0')}`);
    expect(validatePropertyValueShape('relation', many)).toEqual(['value']);
    expect(validatePropertyValueShape('relation', many.slice(0, RELATIONS_PER_PROPERTY_MAX))).toEqual([]);
    expect(isPropertyDate('2026-12-13T25:00:00Z')).toBe(false);
  });

  it('maps every kind to exactly one typed column and back', () => {
    const cases: Array<[Parameters<typeof propertyValueColumns>[0], Parameters<typeof propertyValueColumns>[1]]> = [
      ['text', 'a'], ['url', 'https://example.com'], ['number', 0], ['checkbox', true], ['checkbox', false], ['date', '2026-12-13'], ['select', 'todo'], ['multi-select', ['a', 'b']], ['relation', [ITEM]],
    ];
    for (const [kind, value] of cases) {
      const columns = propertyValueColumns(kind, value);
      expect(Object.values(columns).filter((column) => column !== null)).toHaveLength(1);
      expect(propertyValueFromColumns(kind, columns)).toEqual(value);
    }
    expect(propertyValueFromColumns('multi-select', { valueText: null, valueNumber: null, valueBool: null, valueDate: null, valueJson: '{bad' })).toBeNull();
  });
});

describe('definition config', () => {
  it('keeps a closed per-kind shape and drops unknown keys', () => {
    expect(sanitizePropertyConfig('text', undefined)).toEqual({});
    expect(sanitizePropertyConfig('text', { extra: 1 })).toBeNull();
    expect(sanitizePropertyConfig('select', { options: [{ id: 'todo', name: 'To do', extra: 1 }] })).toEqual({ options: [{ id: 'todo', name: 'To do', color: null }] });
    expect(sanitizePropertyConfig('select', { options: [{ id: 'a', name: 'X' }, { id: 'b', name: 'x' }] })).toBeNull(); // names are unique case-insensitively
    expect(sanitizePropertyConfig('multi-select', { options: [{ id: 'a', name: 'X' }, { id: 'a', name: 'Y' }] })).toBeNull();
    expect(sanitizePropertyConfig('select', { options: Array.from({ length: SELECT_OPTIONS_MAX + 1 }, (_, i) => ({ id: `o${i}`, name: `Option ${i}` })) })).toBeNull();
    expect(sanitizePropertyConfig('date', {})).toEqual({ includeTime: false, timeZone: 'owner' });
    expect(sanitizePropertyConfig('date', { timeZone: 'mars' })).toBeNull();
    expect(sanitizePropertyConfig('relation', { targetTypeId: 'builtin:task' })).toEqual({ targetTypeId: 'builtin:task' });
    expect(sanitizePropertyConfig('relation', { targetTypeId: 'nope' })).toBeNull();
    expect(sanitizePropertyConfig('formula', { source: 'prop("a") + 1' })).toEqual({ source: 'prop("a") + 1' });
    expect(sanitizePropertyConfig('formula', { source: 'x'.repeat(1001) })).toBeNull();
    expect(sanitizePropertyConfig('rollup', { relationPropertyId: OTHER, aggregate: 'sum' })).toEqual({ relationPropertyId: OTHER, targetPropertyId: null, aggregate: 'sum' });
    expect(sanitizePropertyConfig('rollup', { relationPropertyId: 'Name', aggregate: 'sum' })).toBeNull();
    expect(sanitizePropertyConfig('rollup', { relationPropertyId: OTHER, aggregate: 'median' })).toBeNull();
  });
});
