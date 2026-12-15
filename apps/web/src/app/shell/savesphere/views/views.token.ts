import { InjectionToken, inject } from '@angular/core';
import { loadHubClient } from '../../../core/hub/hub-client-loader';
import { PlatformService } from '../../../core/platform/platform.service';
import { DESKTOP_STRUCTURE_HOST } from '../desktop-structure';
import { createDesktopViews } from './desktop-views.adapter';
import { createHubWebViews, createUnavailableViews } from './views.adapter';
import type { SaveSphereViewsPort } from './views.port';

/** The views port of the current host: Hub web (live, editable) and a desktop (its replica, read only, Milestone 1021); anywhere else it is unavailable. */
export const SAVESPHERE_VIEWS_PORT = new InjectionToken<SaveSphereViewsPort>('DUDE-DevTools SaveSphere views', {
  providedIn: 'root',
  factory: () => {
    const platform = inject(PlatformService);
    if (platform.hostKind === 'hub-web') return createHubWebViews({ loadApiClient: loadHubClient });
    return platform.hostKind === 'desktop' ? createDesktopViews(inject(DESKTOP_STRUCTURE_HOST)) : createUnavailableViews();
  },
});
