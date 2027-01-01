import type { SaveSphereItemTypeEntry } from '@dude-devtools/contracts/hub';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { needsHub, runOnDesktop, type DesktopStructureHost } from '../desktop-structure';
import { OWNER_CREATE_ITEM_TYPES } from '@dude-devtools/contracts';
import { createDesktopOwnerStructure } from '../desktop-owner-structure';
import { mapStructureError } from './structure-errors';
import type { SaveSphereStructurePort } from './structure.port';

export const STRUCTURE_DESKTOP_READ_ONLY = 'Creating and changing types and properties needs the Hub: open DUDE-DevTools from your Hub in a browser. This device shows them and edits the values.';
export const STRUCTURE_DEVICE_COPY = 'This is this device\'s copy: item counts are not known here. Sign in as the Hub owner, with the Hub reachable, to change types and properties.';

/**
 * Desktop structure adapter (32-SS5, Milestone 1021; authoring 32-SS6, Milestone 1101, PD-289). With the owner bridge, defining types and properties, the kind change and the move between types are Hub calls
 * (the same two-step preview and confirm), and the lists are read from the Hub so they are current and carry counts. Signed out or offline, and on a build without the bridge, the lists come from this device's
 * replica, which is what the property panel, the type picker and the view builder need to show and edit VALUES offline; there `itemCount` is not known and reads 0. Holds no data and logs nothing.
 */
export function createDesktopStructure(host: DesktopStructureHost): SaveSphereStructurePort {
  const run = async <T>(call: Promise<T>): Promise<T> => {
    try {
      return await call;
    } catch (error) {
      throw mapStructureError(error);
    }
  };
  const hub = createDesktopOwnerStructure(host, mapStructureError);
  const authoring = host.owner?.() !== undefined;
  const readOnly = needsHub(STRUCTURE_DESKTOP_READ_ONLY);
  let deviceCopy = false;
  const defsOf = (typeId: string) => runOnDesktop(host, (b) => b.listPropertyDefs?.({ typeId }));
  const localTypes = async () => {
    const types = await runOnDesktop(host, (b) => b.listItemTypes?.({}));
    const entries: SaveSphereItemTypeEntry[] = [];
    for (const type of types) entries.push({ ...type, itemCount: 0, propertyCount: (await defsOf(type.id)).length });
    return { types: entries };
  };
  const listTypes = () =>
    run(
      hub.read(
        async () => {
          const answer = await hub.call('types.list', {});
          deviceCopy = false;
          return answer;
        },
        async () => {
          const answer = await localTypes();
          deviceCopy = authoring;
          return answer;
        },
      ),
    );
  const listProperties = (typeId: string) => run(hub.read(() => hub.call('properties.list', { typeId }), async () => ({ properties: await defsOf(typeId) })));
  const reads = {
    listTypes,
    listProperties,
    getType: async (id: string) => {
      const type = (await listTypes()).types.find((candidate) => candidate.id === id);
      const { properties } = await listProperties(id);
      if (type === undefined) throw new SaveSphereError('not-found', 'That type is not on this device.', 'not-found');
      return { type, properties };
    },
  };
  const base = {
    kind: 'desktop' as const,
    get available(): boolean {
      return host.available;
    },
    editable: authoring,
    // A replica creates notes and tasks; the Hub creates the other built-in kinds for the signed-in owner (Milestone 1102).
    creatableBaseKinds: authoring ? ['note', 'task', ...OWNER_CREATE_ITEM_TYPES] : ['note', 'task'],
    deviceCopyNote: () => (deviceCopy ? STRUCTURE_DEVICE_COPY : null),
    ...reads,
  };
  // `available` is a getter, so the object is extended rather than spread.
  return Object.assign(base, authoring ? writes(hub) : {
    createType: readOnly, updateType: readOnly, deleteType: readOnly, reorderTypes: readOnly, typeMovePreview: readOnly, typeMove: readOnly,
    createProperty: readOnly, updateProperty: readOnly, deleteProperty: readOnly, reorderProperties: readOnly, kindChangePreview: readOnly, kindChange: readOnly,
  });
}

type Writes = Pick<SaveSphereStructurePort, 'createType' | 'updateType' | 'deleteType' | 'reorderTypes' | 'typeMovePreview' | 'typeMove' | 'createProperty' | 'updateProperty' | 'deleteProperty' | 'reorderProperties' | 'kindChangePreview' | 'kindChange'>;

function writes(hub: ReturnType<typeof createDesktopOwnerStructure>): Writes {
  return {
    createType: (body) => hub.write('types.create', { body }),
    updateType: (id, body) => hub.write('types.update', { id, body }),
    deleteType: (id) => hub.write('types.delete', { id }),
    reorderTypes: (body) => hub.write('types.reorder', { body }),
    typeMovePreview: (id, body) => hub.preview('types.movePreview', { id, body }),
    typeMove: (id, body) => hub.write('types.move', { id, body }),
    createProperty: (body) => hub.write('properties.create', { body }),
    updateProperty: (id, body) => hub.write('properties.update', { id, body }),
    deleteProperty: (id) => hub.write('properties.delete', { id }),
    reorderProperties: (body) => hub.write('properties.reorder', { body }),
    kindChangePreview: (id, body) => hub.preview('properties.kindChangePreview', { id, body }),
    kindChange: (id, body) => hub.write('properties.kindChange', { id, body }),
  };
}
