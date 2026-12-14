import { InjectionToken, inject } from '@angular/core';
import { loadHubClient } from '../../../core/hub/hub-client-loader';
import { PlatformService } from '../../../core/platform/platform.service';
import { createHubWebViews, createUnavailableViews } from './views.adapter';
import type { SaveSphereViewsPort } from './views.port';

/** The views port of the current host: only Hub web is real (a desktop renderer holds no Hub credential, and the replica carries no view editor in 32-SS5). */
export const SAVESPHERE_VIEWS_PORT = new InjectionToken<SaveSphereViewsPort>('DUDE-DevTools SaveSphere views', {
  providedIn: 'root',
  factory: () => {
    const platform = inject(PlatformService);
    return platform.hostKind === 'hub-web' ? createHubWebViews({ loadApiClient: loadHubClient }) : createUnavailableViews();
  },
});
