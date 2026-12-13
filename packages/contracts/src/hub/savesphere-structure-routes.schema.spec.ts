import { describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { HUB_AUDIT_EVENTS } from './audit.js';
import { SAVESPHERE_ERROR_REASONS } from './savesphere-notes.schema.js';
import {
  HUB_SAVESPHERE_PROPERTIES_PATH, HUB_SAVESPHERE_PROPERTIES_REORDER_PATH, HUB_SAVESPHERE_TYPES_PATH, HUB_SAVESPHERE_TYPES_REORDER_PATH, SAVESPHERE_KIND_CHANGE_SAMPLES_MAX,
  SAVESPHERE_PROPERTIES_PER_TYPE_MAX, SAVESPHERE_PROPERTY_KIND_CHANGE_ACTION, SAVESPHERE_PROPERTY_KIND_CHANGE_CONSEQUENCE_CLASS, SAVESPHERE_STRUCTURE_ERROR_REASONS, SAVESPHERE_TYPE_MOVE_ACTION,
  SAVESPHERE_TYPE_MOVE_CONSEQUENCE_CLASS, SAVESPHERE_TYPE_MOVE_MAX_ITEMS, SaveSphereItemPropertiesPatchRequest, SaveSphereItemPropertiesResponse, SaveSphereItemPropertiesWriteResponse,
  SaveSphereItemPropertyPutRequest, SaveSphereItemTypeEntry, SaveSpherePropertiesResponse, SaveSpherePropertyChange, SaveSpherePropertyCreateRequest, SaveSpherePropertyDeleteResponse,
  SaveSpherePropertyKindChangePreview, SaveSpherePropertyKindChangePreviewRequest, SaveSpherePropertyKindChangeRequest, SaveSpherePropertyKindChangeResponse, SaveSpherePropertyListQuery,
  SaveSpherePropertyReorderRequest, SaveSpherePropertyUpdateRequest, SaveSphereTypeCreateRequest, SaveSphereTypeDetailResponse, SaveSphereTypeMovePreview, SaveSphereTypeMovePreviewRequest,
  SaveSphereTypeMoveRequest, SaveSphereTypeMoveResponse, SaveSphereTypeReorderRequest, SaveSphereTypeUpdateRequest, SaveSphereTypesResponse, saveSphereItemPropertiesPath, saveSphereItemPropertyPath,
  saveSpherePropertyKindChangePath, saveSpherePropertyKindChangePreviewPath, saveSpherePropertyPath, saveSphereTypeMoveItemsPath, saveSphereTypeMoveItemsPreviewPath, saveSphereTypePath,
} from './savesphere-structure-routes.schema.js';

const T = '2026-12-13T00:00:00.000Z';
const ID = '0192f0f4-7b7a-7a3e-8e1a-4c1f9a6f2b11';
const ID2 = '0192f0f4-7b7a-7a3e-8e1a-4c1f9a6f2b12';
const version = { revision: 1, createdAt: T, updatedAt: T, deletedAt: null, needsReview: false, conflictOf: null };
const typeRow = { id: ID, name: 'Project', icon: '', baseKind: 'note', bodyTemplate: null, defaultNotebookId: null, builtin: false, position: 9, ...version };
const propertyDef = { id: ID2, typeId: ID, name: 'Status', kind: 'select', config: { options: [{ id: 'todo', name: 'To do', color: null }] }, builtin: false, position: 0, ...version };
const ok = (schema: Parameters<typeof Value.Check>[0], value: unknown) => Value.Check(schema, value);

describe('structure route paths', () => {
  it('builds the encoded paths', () => {
    expect([HUB_SAVESPHERE_TYPES_PATH, HUB_SAVESPHERE_TYPES_REORDER_PATH, HUB_SAVESPHERE_PROPERTIES_PATH, HUB_SAVESPHERE_PROPERTIES_REORDER_PATH]).toEqual([
      '/api/v1/savesphere/types', '/api/v1/savesphere/types/reorder', '/api/v1/savesphere/properties', '/api/v1/savesphere/properties/reorder',
    ]);
    expect(saveSphereTypePath('builtin:task')).toBe('/api/v1/savesphere/types/builtin%3Atask');
    expect(saveSphereTypeMoveItemsPreviewPath('a')).toBe('/api/v1/savesphere/types/a/move-items/preview');
    expect(saveSphereTypeMoveItemsPath('a')).toBe('/api/v1/savesphere/types/a/move-items');
    expect(saveSpherePropertyPath('builtin:task:status')).toBe('/api/v1/savesphere/properties/builtin%3Atask%3Astatus');
    expect(saveSpherePropertyKindChangePreviewPath('p')).toBe('/api/v1/savesphere/properties/p/kind-change/preview');
    expect(saveSpherePropertyKindChangePath('p')).toBe('/api/v1/savesphere/properties/p/kind-change');
    expect(saveSphereItemPropertiesPath('i 1')).toBe('/api/v1/savesphere/items/i%201/properties');
    expect(saveSphereItemPropertyPath('i', 'builtin:task:due')).toBe('/api/v1/savesphere/items/i/properties/builtin%3Atask%3Adue');
  });

  it('names the confirmation actions and consequence classes', () => {
    expect(SAVESPHERE_TYPE_MOVE_ACTION).toBe('savesphere.type-move-items');
    expect(SAVESPHERE_PROPERTY_KIND_CHANGE_ACTION).toBe('savesphere.property-kind-change');
    expect([...SAVESPHERE_TYPE_MOVE_CONSEQUENCE_CLASS, ...SAVESPHERE_PROPERTY_KIND_CHANGE_CONSEQUENCE_CLASS]).toEqual(['database-write', 'database-write']);
  });
});

describe('types', () => {
  it('lists type rows with their counts and details with the definitions', () => {
    const entry = { ...typeRow, itemCount: 3, propertyCount: 1 };
    expect(ok(SaveSphereItemTypeEntry, entry)).toBe(true);
    expect(ok(SaveSphereItemTypeEntry, typeRow)).toBe(false);
    expect(ok(SaveSphereItemTypeEntry, { ...entry, itemCount: -1 })).toBe(false);
    expect(ok(SaveSphereTypesResponse, { types: [entry, { ...entry, id: 'builtin:task', builtin: true, baseKind: 'task' }] })).toBe(true);
    expect(ok(SaveSphereTypeDetailResponse, { type: entry, properties: [propertyDef] })).toBe(true);
    expect(ok(SaveSphereTypeDetailResponse, { type: entry, properties: [{ ...propertyDef, kind: 'bogus' }] })).toBe(false);
  });

  it('create and update requests are closed and bounded', () => {
    expect(ok(SaveSphereTypeCreateRequest, { name: 'Project' })).toBe(true);
    expect(ok(SaveSphereTypeCreateRequest, { id: ID, name: 'Project', icon: 'folder', bodyTemplate: '# Goal', defaultNotebookId: null })).toBe(true);
    expect(ok(SaveSphereTypeCreateRequest, { name: '' })).toBe(false);
    expect(ok(SaveSphereTypeCreateRequest, { name: 'x'.repeat(81) })).toBe(false);
    expect(ok(SaveSphereTypeCreateRequest, { name: 'ok', baseKind: 'task' })).toBe(false);
    expect(ok(SaveSphereTypeCreateRequest, { name: 'ok', id: '../x' })).toBe(false);
    expect(ok(SaveSphereTypeUpdateRequest, { name: 'New', basedOnRevision: 2 })).toBe(true);
    expect(ok(SaveSphereTypeUpdateRequest, { baseKind: 'task' })).toBe(true);
    expect(ok(SaveSphereTypeUpdateRequest, { bodyTemplate: 'y'.repeat(20_001) })).toBe(false);
    expect(ok(SaveSphereTypeUpdateRequest, { basedOnRevision: 0 })).toBe(false);
    expect(ok(SaveSphereTypeReorderRequest, { orderedIds: ['builtin:note', ID] })).toBe(true);
    expect(ok(SaveSphereTypeReorderRequest, { orderedIds: ['a b'] })).toBe(false);
  });
});

describe('moving items between types (two-step)', () => {
  const summary = { action: SAVESPHERE_TYPE_MOVE_ACTION, fromTypeId: ID, toTypeId: 'builtin:note', items: 2, eligibleTotal: 2, truncated: false, valuesKept: 1, valuesDropped: 2, droppedProperties: [{ propertyId: ID2, name: 'Status', values: 2 }] };

  it('takes a target and an optional bounded selection; the apply needs the token', () => {
    expect(ok(SaveSphereTypeMovePreviewRequest, { toTypeId: 'builtin:note' })).toBe(true);
    expect(ok(SaveSphereTypeMovePreviewRequest, { toTypeId: ID, itemIds: [ID2] })).toBe(true);
    expect(ok(SaveSphereTypeMovePreviewRequest, { toTypeId: ID, itemIds: [] })).toBe(false);
    expect(ok(SaveSphereTypeMovePreviewRequest, { toTypeId: ID, itemIds: Array.from({ length: SAVESPHERE_TYPE_MOVE_MAX_ITEMS + 1 }, () => ID2) })).toBe(false);
    expect(ok(SaveSphereTypeMovePreviewRequest, { itemIds: [ID2] })).toBe(false);
    expect(ok(SaveSphereTypeMoveRequest, { toTypeId: ID, confirmToken: 'x'.repeat(43) })).toBe(true);
    expect(ok(SaveSphereTypeMoveRequest, { toTypeId: ID })).toBe(false);
  });

  it('describes the preview and the result', () => {
    expect(ok(SaveSphereTypeMovePreview, { confirmToken: 't', expiresAt: T, consequenceClass: ['database-write'], summary })).toBe(true);
    expect(ok(SaveSphereTypeMovePreview, { confirmToken: 't', expiresAt: T, consequenceClass: [], summary: { ...summary, items: -1 } })).toBe(false);
    expect(ok(SaveSphereTypeMoveResponse, { moved: 2, valuesKept: 1, valuesDropped: 2, remaining: 0 })).toBe(true);
  });
});

describe('property definitions', () => {
  it('lists one type, defines with a closed config per kind, updates and reorders', () => {
    expect(ok(SaveSpherePropertyListQuery, { typeId: ID })).toBe(true);
    expect(ok(SaveSpherePropertyListQuery, {})).toBe(false);
    expect(ok(SaveSpherePropertiesResponse, { properties: [propertyDef] })).toBe(true);
    expect(ok(SaveSpherePropertyCreateRequest, { typeId: ID, name: 'Status', kind: 'select', config: { options: [{ id: 'a', name: 'A', color: null }] } })).toBe(true);
    expect(ok(SaveSpherePropertyCreateRequest, { typeId: 'builtin:task', name: 'Due', kind: 'date' })).toBe(true);
    expect(ok(SaveSpherePropertyCreateRequest, { typeId: ID, name: 'Total', kind: 'formula', config: { source: 'prop("x")' } })).toBe(true);
    expect(ok(SaveSpherePropertyCreateRequest, { typeId: ID, name: 'X', kind: 'enum' })).toBe(false);
    expect(ok(SaveSpherePropertyCreateRequest, { typeId: ID, name: 'X', kind: 'text', config: { evil: true } })).toBe(false);
    expect(ok(SaveSpherePropertyCreateRequest, { typeId: ID, name: 'x'.repeat(81), kind: 'text' })).toBe(false);
    expect(ok(SaveSpherePropertyUpdateRequest, { name: 'Stage' })).toBe(true);
    expect(ok(SaveSpherePropertyUpdateRequest, { kind: 'text' })).toBe(true);
    expect(ok(SaveSpherePropertyUpdateRequest, { config: { options: Array.from({ length: 101 }, (_, i) => ({ id: `o${i}`, name: `O${i}`, color: null })) } })).toBe(false);
    expect(ok(SaveSpherePropertyReorderRequest, { typeId: ID, orderedIds: [ID2] })).toBe(true);
    expect(ok(SaveSpherePropertyReorderRequest, { typeId: ID, orderedIds: Array.from({ length: SAVESPHERE_PROPERTIES_PER_TYPE_MAX + 1 }, () => ID2) })).toBe(false);
    expect(ok(SaveSpherePropertyDeleteResponse, { property: { ...propertyDef, deletedAt: T }, brokenDependents: [{ typeId: ID, propertyId: ID2 }] })).toBe(true);
  });
});

describe('the kind-change migration (two-step)', () => {
  const summary = {
    action: SAVESPHERE_PROPERTY_KIND_CHANGE_ACTION, propertyId: ID2, fromKind: 'text', toKind: 'number', config: {}, total: 3, convertible: 2, lossy: 0, dropped: 1, noop: false,
    samples: [{ itemId: ID, from: 'abc', to: null, outcome: 'dropped' }, { itemId: ID, from: '4', to: 4, outcome: 'converted' }],
  };

  it('previews with counts and samples, then confirms with the same body plus the token', () => {
    expect(ok(SaveSpherePropertyKindChangePreviewRequest, { kind: 'number' })).toBe(true);
    expect(ok(SaveSpherePropertyKindChangePreviewRequest, { kind: 'select', config: { options: [] } })).toBe(true);
    expect(ok(SaveSpherePropertyKindChangePreviewRequest, { kind: 'number', confirmToken: 'x' })).toBe(false);
    expect(ok(SaveSpherePropertyKindChangeRequest, { kind: 'number', confirmToken: 'x'.repeat(43) })).toBe(true);
    expect(ok(SaveSpherePropertyKindChangeRequest, { kind: 'number' })).toBe(false);
    expect(ok(SaveSpherePropertyKindChangePreview, { confirmToken: 't', expiresAt: T, consequenceClass: ['database-write'], summary })).toBe(true);
    expect(ok(SaveSpherePropertyKindChangePreview, { confirmToken: 't', expiresAt: T, consequenceClass: [], summary: { ...summary, samples: Array.from({ length: SAVESPHERE_KIND_CHANGE_SAMPLES_MAX + 1 }, () => summary.samples[0]) } })).toBe(false);
    expect(ok(SaveSpherePropertyKindChangePreview, { confirmToken: 't', expiresAt: T, consequenceClass: [], summary: { ...summary, samples: [{ ...summary.samples[0], outcome: 'gone' }] } })).toBe(false);
    expect(ok(SaveSpherePropertyKindChangeResponse, { property: { ...propertyDef, kind: 'number', config: {} }, total: 3, converted: 2, lossy: 0, dropped: 1 })).toBe(true);
  });
});

describe('item property reads and writes', () => {
  it('reads the stored values and the read-only source_meta block', () => {
    const read = { itemId: ID, typeId: 'builtin:task', values: [{ propertyId: 'builtin:task:status', value: 'done', revision: 2, updatedAt: T }], sourceMeta: { entries: { author: 'Ada', n: 1, nested: { a: [1] } }, promotedKeys: ['status'] } };
    expect(ok(SaveSphereItemPropertiesResponse, read)).toBe(true);
    expect(ok(SaveSphereItemPropertiesResponse, { ...read, sourceMeta: null })).toBe(true);
    expect(ok(SaveSphereItemPropertiesResponse, { ...read, values: [{ propertyId: ID2, value: null, revision: 1, updatedAt: T }] })).toBe(false);
  });

  it('writes one change or a batch: a value or null (clear), the revision the editor saw and an optional base', () => {
    for (const value of ['text', 4.5, true, ['a', 'b'], null]) expect(ok(SaveSpherePropertyChange, { propertyId: ID2, value, basedOnRevision: 0 })).toBe(true);
    expect(ok(SaveSpherePropertyChange, { propertyId: ID2, value: 'x', basedOnRevision: 3, base: ['a'], at: T })).toBe(true);
    expect(ok(SaveSpherePropertyChange, { propertyId: ID2, value: 'x', basedOnRevision: -1 })).toBe(false);
    expect(ok(SaveSpherePropertyChange, { propertyId: ID2, value: { a: 1 }, basedOnRevision: 0 })).toBe(false);
    expect(ok(SaveSpherePropertyChange, { propertyId: ID2, value: [], basedOnRevision: 0 })).toBe(false);
    expect(ok(SaveSpherePropertyChange, { propertyId: ID2, value: 'x'.repeat(10_001), basedOnRevision: 0 })).toBe(false);
    expect(ok(SaveSpherePropertyChange, { propertyId: ID2, value: Array.from({ length: 101 }, () => ID), basedOnRevision: 0 })).toBe(false);
    expect(ok(SaveSpherePropertyChange, { propertyId: ID2, basedOnRevision: 0 })).toBe(false);
    expect(ok(SaveSphereItemPropertiesPatchRequest, { changes: [{ propertyId: ID2, value: null, basedOnRevision: 1 }] })).toBe(true);
    expect(ok(SaveSphereItemPropertiesPatchRequest, { changes: [] })).toBe(false);
    expect(ok(SaveSphereItemPropertiesPatchRequest, { changes: Array.from({ length: SAVESPHERE_PROPERTIES_PER_TYPE_MAX + 1 }, () => ({ propertyId: ID2, value: 'x', basedOnRevision: 0 })) })).toBe(false);
    expect(ok(SaveSphereItemPropertyPutRequest, { value: 'x', basedOnRevision: 0 })).toBe(true);
    expect(ok(SaveSphereItemPropertyPutRequest, { value: null, basedOnRevision: 2 })).toBe(true);
    expect(ok(SaveSphereItemPropertyPutRequest, { value: 'x' })).toBe(false);
    expect(ok(SaveSphereItemPropertyPutRequest, { value: 'x', basedOnRevision: 0, propertyId: ID2 })).toBe(false);
  });

  it('answers the merged result with any conflict marker', () => {
    const applied = { propertyId: ID2, status: 'applied', value: 'done', revision: 3, updatedAt: T, conflict: null };
    const lossy = { propertyId: ID2, status: 'merged', value: 7, revision: 4, updatedAt: T, conflict: { reason: 'concurrent-edit', lost: 5 } };
    const cleared = { propertyId: ID2, status: 'cleared', value: null, revision: 0, updatedAt: null, conflict: null };
    expect(ok(SaveSphereItemPropertiesWriteResponse, { itemId: ID, results: [applied, lossy, cleared], linksChanged: 1 })).toBe(true);
    expect(ok(SaveSphereItemPropertiesWriteResponse, { itemId: ID, results: [{ ...applied, status: 'conflict-copied' }], linksChanged: 0 })).toBe(false);
    expect(ok(SaveSphereItemPropertiesWriteResponse, { itemId: ID, results: [{ ...lossy, conflict: { reason: 'who-knows', lost: null } }], linksChanged: 0 })).toBe(false);
    expect(ok(SaveSphereItemPropertiesWriteResponse, { itemId: ID, results: [applied] })).toBe(false);
  });
});

describe('closed catalogues', () => {
  it('adds the five closed audit events', () => {
    for (const event of ['type-created', 'type-updated', 'type-deleted', 'property-defined', 'property-changed']) expect(HUB_AUDIT_EVENTS).toContain(`savesphere.${event}`);
  });

  it('adds the structure refusal reasons to the closed SaveSphere reasons', () => {
    for (const reason of SAVESPHERE_STRUCTURE_ERROR_REASONS) expect(SAVESPHERE_ERROR_REASONS).toContain(reason);
    expect(new Set(SAVESPHERE_ERROR_REASONS).size).toBe(SAVESPHERE_ERROR_REASONS.length);
  });
});
