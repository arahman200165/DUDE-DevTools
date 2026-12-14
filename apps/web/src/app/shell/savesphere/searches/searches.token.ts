import { InjectionToken, inject } from '@angular/core';
import { loadHubClient } from '../../../core/hub/hub-client-loader';
import { PlatformService } from '../../../core/platform/platform.service';
import { createHubWebSearches, createUnavailableSearches } from './searches.adapter';
import type { SaveSphereSearchesPort } from './searches.port';

/** The saved-search port of the current host: only Hub web is real (a desktop renderer holds no Hub credential, and the replica carries no saved-search editor in 32-SS5). */
export const SAVESPHERE_SEARCHES_PORT = new InjectionToken<SaveSphereSearchesPort>('DUDE-DevTools SaveSphere saved searches', {
  providedIn: 'root',
  factory: () => {
    const platform = inject(PlatformService);
    return platform.hostKind === 'hub-web' ? createHubWebSearches({ loadApiClient: loadHubClient }) : createUnavailableSearches();
  },
});
