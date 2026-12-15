import { Value } from 'typebox/value';
import { describe, expect, it } from 'vitest';
import { SAVESPHERE_FEED_ENTITY_KINDS, SAVESPHERE_LINK_KINDS, SAVESPHERE_MANUAL_LINK_KINDS, SaveSphereFeedEntry } from './savesphere-notes.schema.js';
import {
  SAVESPHERE_PROPERTY_DEF_KINDS, SAVESPHERE_STRUCTURE_LIMITS, SaveSphereItemProperty, SaveSphereItemTypeDef, SaveSpherePropertyDef, SaveSphereSavedSearch, SaveSphereView,
} from './savesphere-structure.schema.js';

const T = '2026-12-13T00:00:00.000Z';
const ID = '01890000-0000-7000-8000-000000000001';
const version = { revision: 1, createdAt: T, updatedAt: T, deletedAt: null, needsReview: false, conflictOf: null };

describe('SaveSphere structure entity contract (Milestone 1006)', () => {
  it('adds the structure kinds to the change feed and the property link kind (system-written only)', () => {
    for (const kind of ['item-type', 'property-def', 'view', 'saved-search', 'item-property', 'task-completion', 'reminder', 'card-review', 'card-state']) {
      expect(Value.Check(SaveSphereFeedEntry, { seq: 1, entityKind: kind, entityId: 'x', op: 'upsert', revision: 1, at: T, deviceId: null })).toBe(true);
    }
    expect(Value.Check(SaveSphereFeedEntry, { seq: 1, entityKind: 'item_type', entityId: 'x', op: 'upsert', revision: 1, at: T, deviceId: null })).toBe(false);
    expect(SAVESPHERE_FEED_ENTITY_KINDS).toHaveLength(19);
    expect(SAVESPHERE_LINK_KINDS).toContain('property');
    expect(SAVESPHERE_MANUAL_LINK_KINDS).not.toContain('property');
  });

  it('validates a type, built-in or owner, and refuses extra fields', () => {
    const type = { id: 'builtin:task', name: 'Task', icon: 'task', baseKind: 'task', bodyTemplate: null, defaultNotebookId: null, builtin: true, position: 4, ...version };
    expect(Value.Check(SaveSphereItemTypeDef, type)).toBe(true);
    expect(Value.Check(SaveSphereItemTypeDef, { ...type, id: ID, builtin: false, baseKind: 'note', bodyTemplate: '# Agenda' })).toBe(true);
    expect(Value.Check(SaveSphereItemTypeDef, { ...type, baseKind: 'credential' })).toBe(false);
    expect(Value.Check(SaveSphereItemTypeDef, { ...type, extra: 1 })).toBe(false);
    expect(Value.Check(SaveSphereItemTypeDef, { ...type, name: '' })).toBe(false);
  });

  it('validates property definitions of every kind with a closed config', () => {
    const base = { id: ID, typeId: 'builtin:task', name: 'P', builtin: false, position: 0, ...version };
    const configs: Record<string, unknown> = {
      text: {}, number: {}, checkbox: {}, url: {}, date: { includeTime: true, timeZone: 'utc' }, select: { options: [{ id: 'a', name: 'A', color: null }] }, 'multi-select': { options: [] },
      relation: { targetTypeId: null }, formula: { source: 'prop("x")' }, rollup: { relationPropertyId: ID, targetPropertyId: null, aggregate: 'count' },
    };
    for (const kind of SAVESPHERE_PROPERTY_DEF_KINDS) expect(Value.Check(SaveSpherePropertyDef, { ...base, kind, config: configs[kind] }), kind).toBe(true);
    expect(Value.Check(SaveSpherePropertyDef, { ...base, kind: 'text', config: { script: 'x' } })).toBe(false);
    expect(Value.Check(SaveSpherePropertyDef, { ...base, kind: 'matrix', config: {} })).toBe(false);
    expect(Value.Check(SaveSpherePropertyDef, { ...base, kind: 'formula', config: { source: 'x'.repeat(SAVESPHERE_STRUCTURE_LIMITS.formulaSourceMaxLength + 1) } })).toBe(false);
  });

  it('validates a stored value of each shape and a view and a saved search with their bounds', () => {
    const value = { itemId: ID, propertyId: 'builtin:task:status', value: 'todo', base: null, revision: 1, updatedAt: T };
    for (const ok of ['x', 4, false, ['a']]) expect(Value.Check(SaveSphereItemProperty, { ...value, value: ok })).toBe(true);
    expect(Value.Check(SaveSphereItemProperty, { ...value, value: null })).toBe(false);
    expect(Value.Check(SaveSphereItemProperty, { ...value, value: 'x'.repeat(10_001) })).toBe(false);
    const view = { id: ID, name: 'Open', kind: 'table', source: { kind: 'type', id: 'builtin:task' }, query: { filters: [{ a: 1 }], sorts: [], groupBy: null }, visibleProperties: [ID], pageSize: 50, position: 0, ...version };
    expect(Value.Check(SaveSphereView, view)).toBe(true);
    expect(Value.Check(SaveSphereView, { ...view, pageSize: 201 })).toBe(false);
    expect(Value.Check(SaveSphereView, { ...view, kind: 'timeline' })).toBe(false);
    expect(Value.Check(SaveSphereView, { ...view, query: { sorts: Array.from({ length: 6 }, () => ({})) } })).toBe(false);
    expect(Value.Check(SaveSphereSavedSearch, { id: ID, name: 'Due', query: { text: 'due' }, smartCollectionOf: ID, position: 0, ...version })).toBe(true);
    expect(Value.Check(SaveSphereSavedSearch, { id: ID, name: 'Due', query: {}, smartCollectionOf: 5, position: 0, ...version })).toBe(false);
  });
});
