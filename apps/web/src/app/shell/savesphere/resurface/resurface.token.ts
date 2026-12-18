import { InjectionToken, inject } from '@angular/core';
import { loadHubClient } from '../../../core/hub/hub-client-loader';
import { PlatformService } from '../../../core/platform/platform.service';
import { DESKTOP_STRUCTURE_HOST } from '../desktop-structure';
import { browserTimeZone } from '../tasks/tasks-model';
import { createDesktopResurface } from './desktop-resurface.adapter';
import { createHubWebResurface, createUnavailableResurface } from './resurface.adapter';
import type { SaveSphereResurfacePort } from './resurface.port';

/** The resurfacing port of the current host: Hub web (the Hub's engine and re-rank) and a desktop (the portable engine over its replica, in part); anywhere else it is unavailable. */
export const SAVESPHERE_RESURFACE_PORT = new InjectionToken<SaveSphereResurfacePort>('DUDE-DevTools SaveSphere resurfacing', {
  providedIn: 'root',
  factory: () => {
    const platform = inject(PlatformService);
    if (platform.hostKind === 'hub-web') return createHubWebResurface({ loadApiClient: loadHubClient });
    return platform.hostKind === 'desktop' ? createDesktopResurface(inject(DESKTOP_STRUCTURE_HOST), browserTimeZone) : createUnavailableResurface();
  },
});
