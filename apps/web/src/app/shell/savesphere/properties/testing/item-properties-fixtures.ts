import { vi } from 'vitest';
import type { SaveSphereItemPropertiesResponse, SaveSphereItemPropertiesWriteResponse, SaveSpherePropertyWriteResult } from '@dude-devtools/contracts/hub';
import type { SaveSphereItemPropertiesPort } from '../item-properties.port';

const AT = '2026-12-13T10:00:00.000Z';

export const valueEntry = (propertyId: string, value: unknown, revision = 1) => ({ propertyId, value: value as never, revision, updatedAt: AT });

export const propertiesResponse = (itemId: string, typeId: string, values: ReturnType<typeof valueEntry>[] = [], sourceMeta: SaveSphereItemPropertiesResponse['sourceMeta'] = null): SaveSphereItemPropertiesResponse => ({
  itemId, typeId, values, sourceMeta,
});

export const writeResult = (propertyId: string, overrides: Partial<SaveSpherePropertyWriteResult> = {}): SaveSpherePropertyWriteResult => ({
  propertyId, status: 'applied', value: null, revision: 2, updatedAt: AT, conflict: null, ...overrides,
});

export const writeResponse = (itemId: string, ...results: SaveSpherePropertyWriteResult[]): SaveSphereItemPropertiesWriteResponse => ({ itemId, results, linksChanged: 0 });

/** A scriptable `SaveSphereItemPropertiesPort`: every item has the `typeId` and values given per item; writes apply as written unless overridden. */
export function createFakeItemPropertiesPort(overrides: Partial<Record<keyof SaveSphereItemPropertiesPort, unknown>> = {}) {
  const port = {
    kind: 'hub-web' as const,
    available: true,
    getItemProperties: vi.fn(async (itemId: string) => propertiesResponse(itemId, 'proj')),
    updateItemProperties: vi.fn(async (itemId: string, body: { changes: readonly { propertyId: string; value: unknown }[] }) =>
      writeResponse(itemId, ...body.changes.map((change) => writeResult(change.propertyId, { value: change.value as never, status: change.value === null ? 'cleared' : 'applied' })))),
    ...overrides,
  };
  return port as typeof port & SaveSphereItemPropertiesPort;
}
