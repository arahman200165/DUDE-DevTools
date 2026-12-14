import { vi } from 'vitest';
import type { Provider } from '@angular/core';
import { SAVESPHERE } from '../../../../core/savesphere/savesphere.token';
import { SAVESPHERE_DOC_TRANSPORT } from '../../../../core/savesphere/savesphere-doc.token';
import { UNAVAILABLE_SAVESPHERE_DOC_TRANSPORT } from '../../../../core/savesphere/savesphere-doc-transport';
import { createFakeSaveSpherePort } from '../../../../core/savesphere/testing/fake-savesphere-port';
import { SAVESPHERE_ITEM_PROPERTIES } from '../../properties/item-properties.token';
import type { createFakeItemPropertiesPort } from '../../properties/testing/item-properties-fixtures';
import { SAVESPHERE_STRUCTURE } from '../../types/structure.token';
import { createFakeStructurePort, propertyDef, typeEntry } from '../../types/testing/structure-fixtures';
import { SAVESPHERE_VIEWS_PORT } from '../views.token';
import { DUE, STATUS, TASK_TYPE, type createFakeViewsPort } from './views-fixtures';

export const TASK_DEFS = [
  propertyDef(STATUS, TASK_TYPE, { name: 'Status', kind: 'select', position: 0, config: { options: [{ id: 'todo', name: 'To do', color: null }, { id: 'done', name: 'Done', color: null }] } }),
  propertyDef(DUE, TASK_TYPE, { name: 'Due', kind: 'date', position: 1, config: { includeTime: false, timeZone: 'utc' } }),
  propertyDef('builtin:task:points', TASK_TYPE, { name: 'Points', kind: 'number', position: 2 }),
  propertyDef('builtin:task:double', TASK_TYPE, { name: 'Double', kind: 'formula', position: 3, config: { source: 'prop("builtin:task:points") * 2' } }),
];

/** The providers every views component spec needs: the fake views, item property, structure and SaveSphere ports. */
export function viewsProviders(views: ReturnType<typeof createFakeViewsPort>, properties: ReturnType<typeof createFakeItemPropertiesPort>): Provider[] {
  return [
    { provide: SAVESPHERE_VIEWS_PORT, useValue: views },
    { provide: SAVESPHERE_ITEM_PROPERTIES, useValue: properties },
    {
      provide: SAVESPHERE_STRUCTURE,
      useValue: createFakeStructurePort({
        listTypes: vi.fn(async () => ({ types: [typeEntry(TASK_TYPE, { name: 'Task', baseKind: 'task', builtin: true })] })),
        listProperties: vi.fn(async (typeId: string) => ({ properties: TASK_DEFS.filter((def) => def.typeId === typeId) })),
      }),
    },
    { provide: SAVESPHERE, useValue: createFakeSaveSpherePort() },
    { provide: SAVESPHERE_DOC_TRANSPORT, useValue: UNAVAILABLE_SAVESPHERE_DOC_TRANSPORT },
  ];
}
