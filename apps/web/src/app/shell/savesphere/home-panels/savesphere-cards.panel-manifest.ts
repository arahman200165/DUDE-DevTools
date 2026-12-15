import { inject } from '@angular/core';
import { SAVESPHERE } from '../../../core/savesphere/savesphere.token';
import type { PanelDefinition } from "@dude-devtools/domain/shared/models/panel-definition.model";

/** The flashcard decks with cards to study today (the three biggest queues) and a Review button. Shown only where the structure screens exist (Hub web and a desktop with SaveSphere enabled); in the picker only (not in the shipped default layout, so no existing Home changes). */
export const panel: PanelDefinition = {
  id: 'savesphere-cards',
  title: 'Cards',
  description: 'The flashcard decks with cards to study today, with a Review button.',
  load: () => import('./savesphere-structure-panels').then((m) => m.SaveSphereCardsPanel),
  size: { minW: 4, minH: 3 },
  dataDependencies: ['savesphere'],
  showWhen: () => {
    const port = inject(SAVESPHERE);
    return port.available && port.capabilities.structure === true;
  },
  deferUntilVisible: true,
};
