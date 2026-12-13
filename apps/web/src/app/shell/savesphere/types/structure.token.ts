import { InjectionToken, inject } from '@angular/core';
import { loadHubClient } from '../../../core/hub/hub-client-loader';
import { PlatformService } from '../../../core/platform/platform.service';
import { createHubWebSaveSphereStructure, createUnavailableSaveSphereStructure } from './structure.adapter';
import type { SaveSphereStructurePort } from './structure.port';

/** The structure port of the current host: only Hub web is real (a desktop renderer holds no Hub credential, and the replica carries no definition editor in 32-SS5). */
export const SAVESPHERE_STRUCTURE = new InjectionToken<SaveSphereStructurePort>('DUDE-DevTools SaveSphere structure', {
  providedIn: 'root',
  factory: () => {
    const platform = inject(PlatformService);
    return platform.hostKind === 'hub-web' ? createHubWebSaveSphereStructure({ loadApiClient: loadHubClient }) : createUnavailableSaveSphereStructure();
  },
});
