import { inject } from '@angular/core';
import { SAVESPHERE } from '../../../core/savesphere/savesphere.token';
import type { PanelDefinition } from "@dude-devtools/domain/shared/models/panel-definition.model";

/** What SaveSphere brings back today: due reminders and flashcards, items linked from today, on this day and notes not opened for a while, with the reason, Dismiss, Snooze and Never (32-SS5, Milestone 1038). Shown only where the structure screens exist (Hub web and a desktop with SaveSphere enabled); in the picker only (not in the shipped default layout, so no existing Home changes). */
export const panel: PanelDefinition = {
  id: 'savesphere-resurfaced',
  title: 'Resurfaced',
  description: 'What SaveSphere brings back today, with the reason and Dismiss, Snooze and Never.',
  load: () => import('../resurface/savesphere-resurfaced-panel').then((m) => m.SaveSphereResurfacedPanel),
  size: { minW: 4, minH: 2 },
  dataDependencies: ['savesphere'],
  showWhen: () => {
    const port = inject(SAVESPHERE);
    return port.available && port.capabilities.structure === true;
  },
  deferUntilVisible: true,
};
