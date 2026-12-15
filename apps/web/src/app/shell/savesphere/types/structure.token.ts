import { InjectionToken, inject } from '@angular/core';
import { loadHubClient } from '../../../core/hub/hub-client-loader';
import { PlatformService } from '../../../core/platform/platform.service';
import { DESKTOP_STRUCTURE_HOST } from '../desktop-structure';
import { createDesktopStructure } from './desktop-structure.adapter';
import { createHubWebSaveSphereStructure, createUnavailableSaveSphereStructure } from './structure.adapter';
import type { SaveSphereStructurePort } from './structure.port';

/** The structure port of the current host: Hub web (live, editable) and a desktop (its replica, read only, Milestone 1021); anywhere else it is unavailable. */
export const SAVESPHERE_STRUCTURE = new InjectionToken<SaveSphereStructurePort>('DUDE-DevTools SaveSphere structure', {
  providedIn: 'root',
  factory: () => {
    const platform = inject(PlatformService);
    if (platform.hostKind === 'hub-web') return createHubWebSaveSphereStructure({ loadApiClient: loadHubClient });
    return platform.hostKind === 'desktop' ? createDesktopStructure(inject(DESKTOP_STRUCTURE_HOST)) : createUnavailableSaveSphereStructure();
  },
});
