import { vi } from 'vitest';
import type { SaveSphereItemTypeEntry, SaveSpherePropertyDef, SaveSpherePropertyKindChangePreview, SaveSphereTypeMovePreview } from '@dude-devtools/contracts/hub';
import type { SaveSphereStructurePort } from '../structure.port';

const AT = '2026-12-13T10:00:00.000Z';

export const typeEntry = (id: string, overrides: Partial<SaveSphereItemTypeEntry> = {}): SaveSphereItemTypeEntry => ({
  id, name: id, icon: 'note', baseKind: 'note', bodyTemplate: null, defaultNotebookId: null, builtin: false, position: 0, revision: 1, createdAt: AT, updatedAt: AT, deletedAt: null,
  needsReview: false, conflictOf: null, itemCount: 0, propertyCount: 0, ...overrides,
});

export const propertyDef = (id: string, typeId: string, overrides: Partial<SaveSpherePropertyDef> = {}): SaveSpherePropertyDef => ({
  id, typeId, name: id, kind: 'text', config: {}, builtin: false, position: 0, revision: 1, createdAt: AT, updatedAt: AT, deletedAt: null, needsReview: false, conflictOf: null, ...overrides,
});

export const kindPreview = (overrides: Partial<SaveSpherePropertyKindChangePreview['summary']> = {}, token = 'kind-token'): SaveSpherePropertyKindChangePreview => ({
  confirmToken: token, expiresAt: AT, consequenceClass: ['database-write'],
  summary: {
    action: 'savesphere.property-kind-change', propertyId: 'p1', fromKind: 'text', toKind: 'number', config: {}, total: 4, convertible: 2, lossy: 1, dropped: 1, noop: false,
    samples: [{ itemId: 'i1', from: '12', to: 12, outcome: 'converted' }, { itemId: 'i2', from: 'abc', to: null, outcome: 'dropped' }], ...overrides,
  },
});

export const movePreview = (overrides: Partial<SaveSphereTypeMovePreview['summary']> = {}, token = 'move-token'): SaveSphereTypeMovePreview => ({
  confirmToken: token, expiresAt: AT, consequenceClass: ['database-write'],
  summary: { action: 'savesphere.type-move-items', fromTypeId: 'a', toTypeId: 'b', items: 3, eligibleTotal: 3, truncated: false, valuesKept: 2, valuesDropped: 1, droppedProperties: [{ propertyId: 'p1', name: 'Status', values: 1 }], ...overrides },
});

/** A scriptable `SaveSphereStructurePort`: a built-in note, a task and an owner type by default. */
export function createFakeStructurePort(overrides: Partial<Record<keyof SaveSphereStructurePort, unknown>> = {}) {
  const port = {
    kind: 'hub-web' as const,
    available: true,
    listTypes: vi.fn(async () => ({ types: [typeEntry('builtin:note', { name: 'Note', builtin: true, position: 0, itemCount: 5 }), typeEntry('proj', { name: 'Project', position: 1, itemCount: 2 })] })),
    getType: vi.fn(async (id: string) => ({ type: typeEntry(id), properties: [] })),
    createType: vi.fn(async (body: { name: string }) => typeEntry('new', { name: body.name })),
    updateType: vi.fn(async (id: string, body: { name?: string }) => typeEntry(id, { name: body.name ?? id })),
    deleteType: vi.fn(async (id: string) => typeEntry(id, { deletedAt: AT })),
    reorderTypes: vi.fn(async () => ({ types: [] })),
    typeMovePreview: vi.fn(async () => movePreview()),
    typeMove: vi.fn(async () => ({ moved: 3, valuesKept: 2, valuesDropped: 1, remaining: 0 })),
    listProperties: vi.fn(async () => ({ properties: [] })),
    createProperty: vi.fn(async (body: { typeId: string; name: string; kind: SaveSpherePropertyDef['kind'] }) => propertyDef('new', body.typeId, { name: body.name, kind: body.kind })),
    updateProperty: vi.fn(async (id: string) => propertyDef(id, 'proj')),
    deleteProperty: vi.fn(async (id: string) => ({ property: propertyDef(id, 'proj', { deletedAt: AT }), brokenDependents: [] })),
    reorderProperties: vi.fn(async () => ({ properties: [] })),
    kindChangePreview: vi.fn(async () => kindPreview()),
    kindChange: vi.fn(async () => ({ property: propertyDef('p1', 'proj', { kind: 'number' }), total: 4, converted: 2, lossy: 1, dropped: 1 })),
    ...overrides,
  };
  return port as typeof port & SaveSphereStructurePort;
}
