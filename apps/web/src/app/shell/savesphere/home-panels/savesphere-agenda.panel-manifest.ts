import { inject } from '@angular/core';
import { SAVESPHERE } from '../../../core/savesphere/savesphere.token';
import type { PanelDefinition } from "@dude-devtools/domain/shared/models/panel-definition.model";

/** The Agenda: how many tasks are overdue and due today, the first five with a checkbox that completes them. Shown only where the structure screens exist (Hub web and a desktop with SaveSphere enabled); in the picker only (not in the shipped default layout, so no existing Home changes). */
export const panel: PanelDefinition = {
  id: 'savesphere-agenda',
  title: 'Agenda',
  description: 'Your overdue tasks and the tasks due today, with a checkbox to complete them.',
  load: () => import('./savesphere-structure-panels').then((m) => m.SaveSphereAgendaPanel),
  size: { minW: 4, minH: 3 },
  dataDependencies: ['savesphere'],
  showWhen: () => {
    const port = inject(SAVESPHERE);
    return port.available && port.capabilities.structure === true;
  },
  deferUntilVisible: true,
};
