import { InjectionToken, inject } from '@angular/core';
import { loadHubClient } from '../hub/hub-client-loader';
import { HubStepUpService } from '../hub/hub-step-up.service';
import type { HostKind } from '../platform/host-kind';
import { PLATFORM_BRIDGE } from '../platform/platform-bridge.adapter';
import { PlatformService } from '../platform/platform.service';
import { createDesktopSaveSphere } from './desktop-savesphere.adapter';
import { createHubWebSaveSphere } from './hub-web-savesphere.adapter';
import { SaveSphereCacheService } from './savesphere-cache.service';
import { WorkDeviceService } from './savesphere-work-device.service';
import { withSaveSphereReadCache } from './savesphere-cached-port';
import type { SaveSpherePort } from './savesphere.port';
import { createUnavailableSaveSphere } from './unavailable-savesphere.adapter';

/**
 * The adapter a host gets (pure, so the choice is testable without DI): Hub web is real, a desktop answers from its replica when its build has the bridge
 * (`desktop` returns null when it has not), everything else is unavailable.
 */
export function selectSaveSpherePort(hostKind: HostKind, hubWeb: () => SaveSpherePort, desktop: () => SaveSpherePort | null = () => null): SaveSpherePort {
  switch (hostKind) {
    case 'hub-web':
      return hubWeb();
    case 'desktop':
      return desktop() ?? createUnavailableSaveSphere('desktop', 'SaveSphere is not available in this desktop build.');
    default:
      return createUnavailableSaveSphere();
  }
}

/**
 * SaveSphere data and availability for the current host (32-SS2, shell exception #15; `core/savesphere/AGENTS.md`). Like `HUB_COLLAB` and `SYNC_PORT` this is
 * environment infrastructure: `SAVESPHERE.available` decides whether the destination exists at all (route `canMatch`, sidebar link, palette entry).
 */
export const SAVESPHERE = new InjectionToken<SaveSpherePort>('DUDE-DevTools SaveSphere', {
  providedIn: 'root',
  factory: () => {
    const platform = inject(PlatformService);
    const bridge = inject(PLATFORM_BRIDGE);
    return selectSaveSpherePort(platform.hostKind, () => {
      const stepUp = inject(HubStepUpService);
      const work = inject(WorkDeviceService);
      const hub = createHubWebSaveSphere({ loadApiClient: loadHubClient, requestStepUp: (message) => stepUp.ask(message), workDevice: () => work.enabled() });
      // The opt-in IndexedDB read cache of PD-172 (off until the owner turns it on) lies around the Hub adapter; it is never in the service-worker cache.
      return withSaveSphereReadCache(hub, inject(SaveSphereCacheService));
    }, () => (bridge.get()?.savesphere === undefined ? null : createDesktopSaveSphere({ bridge: () => bridge.get()?.savesphere, hubBridge: () => bridge.get()?.hub, owner: () => bridge.get()?.owner })));
  },
});
