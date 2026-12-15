import type { SaveSphereItemTypeEntry } from '@dude-devtools/contracts/hub';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { needsHub, runOnDesktop, type DesktopStructureHost } from '../desktop-structure';
import { mapStructureError } from './structure-errors';
import type { SaveSphereStructurePort } from './structure.port';

export const STRUCTURE_DESKTOP_READ_ONLY = 'Creating and changing types and properties needs the Hub: open DUDE-DevTools from your Hub in a browser. This device shows them and edits the values.';

/**
 * Desktop structure adapter (32-SS5, Milestone 1021): the item types and property definitions the replica holds, read only. They are what the property panel, the type picker and the view builder need to show and edit
 * VALUES offline. Defining a type or a property, the kind change and the move between types stay on the Hub (`editable` is false, so the screens do not offer them and every such call says so in one sentence).
 * `itemCount` is not known on a device (the replica does not count items per type) and reads 0. Holds nothing: no cache, no storage, no logging.
 */
export function createDesktopStructure(host: DesktopStructureHost): SaveSphereStructurePort {
  const run = async <T>(call: Promise<T>): Promise<T> => {
    try {
      return await call;
    } catch (error) {
      throw mapStructureError(error);
    }
  };
  const readOnly = needsHub(STRUCTURE_DESKTOP_READ_ONLY);
  const defsOf = (typeId: string) => runOnDesktop(host, (b) => b.listPropertyDefs?.({ typeId }));
  return {
    kind: 'desktop',
    get available(): boolean {
      return host.available;
    },
    editable: false,
    listTypes: () =>
      run(
        (async () => {
          const types = await runOnDesktop(host, (b) => b.listItemTypes?.({}));
          const entries: SaveSphereItemTypeEntry[] = [];
          for (const type of types) entries.push({ ...type, itemCount: 0, propertyCount: (await defsOf(type.id)).length });
          return { types: entries };
        })(),
      ),
    getType: (id) =>
      run(
        (async () => {
          const types = await runOnDesktop(host, (b) => b.listItemTypes?.({}));
          const type = types.find((candidate) => candidate.id === id);
          const properties = await defsOf(id);
          if (type === undefined) throw new SaveSphereError('not-found', 'That type is not on this device.', 'not-found');
          return { type: { ...type, itemCount: 0, propertyCount: properties.length }, properties };
        })(),
      ),
    listProperties: (typeId) => run(defsOf(typeId).then((properties) => ({ properties }))),
    createType: readOnly, updateType: readOnly, deleteType: readOnly, reorderTypes: readOnly, typeMovePreview: readOnly, typeMove: readOnly,
    createProperty: readOnly, updateProperty: readOnly, deleteProperty: readOnly, reorderProperties: readOnly, kindChangePreview: readOnly, kindChange: readOnly,
  };
}
