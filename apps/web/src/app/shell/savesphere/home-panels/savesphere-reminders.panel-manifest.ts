import { inject } from '@angular/core';
import { SAVESPHERE } from '../../../core/savesphere/savesphere.token';
import type { PanelDefinition } from "@dude-devtools/domain/shared/models/panel-definition.model";

/** The reminders that are due now (quiet hours applied) with Snooze and Dismiss, and how many come up in the next seven days. Shown only where the structure screens exist (Hub web and a desktop with SaveSphere enabled); in the picker only (not in the shipped default layout, so no existing Home changes). */
export const panel: PanelDefinition = {
  id: 'savesphere-reminders',
  title: 'Reminders',
  description: 'Your reminders that are due now, with Snooze and Dismiss, and what comes up in the next seven days.',
  load: () => import('./savesphere-structure-panels').then((m) => m.SaveSphereHomeRemindersPanel),
  size: { minW: 4, minH: 3 },
  dataDependencies: ['savesphere'],
  showWhen: () => {
    const port = inject(SAVESPHERE);
    return port.available && port.capabilities.structure === true;
  },
  deferUntilVisible: true,
};
