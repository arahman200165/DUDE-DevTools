import type { SaveSphereItemPropertiesWriteResponse, SaveSpherePropertyWriteResult } from '@dude-devtools/contracts/hub';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { runOnDesktop, type DesktopStructureHost } from '../desktop-structure';
import { mapStructureError } from '../types/structure-errors';
import type { SaveSphereItemPropertiesPort } from './item-properties.port';

/**
 * Desktop item property adapter (32-SS5, Milestone 1021): one item's stored values and their writes over the Agent-owned replica, so the property panel and the table, list and board cell edits work offline. A
 * write is applied locally at once and queued as one `property.set` or `property.clear` operation; the Hub merges it when the device syncs (the Hub's three-way merge and `conflict` marker apply there). So the
 * `conflict` of a write result is always null here: a merge that kept the other device's value shows later in Settings > Sync > SaveSphere, the way every conflicting operation does. The stored `revision` is read
 * back after the write. The changes of one request are sent one after the other; the first refusal stops the rest, and the ones before it are kept (the Hub's "all or nothing" is not available offline). Holds nothing.
 */
export function createDesktopItemProperties(host: DesktopStructureHost): SaveSphereItemPropertiesPort {
  const run = async <T>(call: Promise<T>): Promise<T> => {
    try {
      return await call;
    } catch (error) {
      throw mapStructureError(error);
    }
  };
  const read = async (itemId: string) => {
    const values = await runOnDesktop(host, (b) => b.listItemProperties?.({ itemIds: [itemId] }));
    return values.filter((entry) => entry.itemId === itemId);
  };
  return {
    kind: 'desktop',
    get available(): boolean {
      return host.available;
    },
    getItemProperties: (itemId) =>
      run(
        (async () => {
          const item = await runOnDesktop(host, (b) => b.getItem({ itemId }));
          if (item === null) throw new SaveSphereError('not-found', 'That item is not on this device any more.', 'not-found');
          const values = await read(itemId);
          return { itemId, typeId: item.typeId ?? `builtin:${item.type}`, values: values.map((entry) => ({ propertyId: entry.propertyId, value: entry.value, revision: entry.revision, updatedAt: entry.updatedAt })), sourceMeta: null };
        })(),
      ),
    listReferrers: (itemId, propertyId) =>
      run((async () => (await runOnDesktop(host, (b) => b.listItemProperties?.({ itemIds: [], referrersOf: { itemId, propertyId } }))).map((entry) => entry.itemId))()),
    updateItemProperties: (itemId, body) =>
      run(
        (async (): Promise<SaveSphereItemPropertiesWriteResponse> => {
          const before = new Map((await read(itemId)).map((entry) => [entry.propertyId, entry]));
          const results: SaveSpherePropertyWriteResult[] = [];
          for (const change of body.changes) {
            const outcome =
              change.value === null
                ? await runOnDesktop(host, (b) => b.clearProperty?.({ itemId, propertyId: change.propertyId }))
                : await runOnDesktop(host, (b) => b.setProperty?.({ itemId, propertyId: change.propertyId, value: change.value as string | number | boolean | string[] }));
            const after = (await read(itemId)).find((entry) => entry.propertyId === change.propertyId);
            const unchanged = outcome.opId === null;
            results.push({
              propertyId: change.propertyId,
              status: unchanged ? 'unchanged' : change.value === null ? 'cleared' : 'applied',
              value: after?.value ?? null,
              revision: after?.revision ?? before.get(change.propertyId)?.revision ?? 0,
              updatedAt: after?.updatedAt ?? new Date().toISOString(),
              conflict: null,
            });
          }
          return { itemId, results, linksChanged: 0 };
        })(),
      ),
  };
}
