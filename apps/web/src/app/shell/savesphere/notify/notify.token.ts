import { InjectionToken, inject } from '@angular/core';
import { loadHubClient } from '../../../core/hub/hub-client-loader';
import { PlatformService } from '../../../core/platform/platform.service';
import { createHubWebNotify, createUnavailableNotify } from './notify.adapter';
import type { SaveSphereNotifyPort } from './notify.port';

/** The notification port of the current host: Hub web (live); anywhere else it is unavailable and the store uses the local setting. */
export const SAVESPHERE_NOTIFY_PORT = new InjectionToken<SaveSphereNotifyPort>('DUDE-DevTools SaveSphere notifications', {
  providedIn: 'root',
  factory: () => (inject(PlatformService).hostKind === 'hub-web' ? createHubWebNotify({ loadApiClient: loadHubClient }) : createUnavailableNotify()),
});
