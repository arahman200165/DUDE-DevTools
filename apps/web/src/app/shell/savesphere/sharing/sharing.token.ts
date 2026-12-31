import { InjectionToken, inject } from '@angular/core';
import { loadHubClient } from '../../../core/hub/hub-client-loader';
import { HubStepUpService } from '../../../core/hub/hub-step-up.service';
import { PLATFORM_BRIDGE } from '../../../core/platform/platform-bridge.adapter';
import { PlatformService } from '../../../core/platform/platform.service';
import { createDesktopSharing } from './desktop-sharing.adapter';
import { injectDesktopStepUp } from '../../../shared/components/hub-step-up-dialog/desktop-step-up';
import { createHubWebSharing } from './sharing.adapter';
import type { SharingGateway } from './sharing.port';

/** The owner's sharing calls on the current host: Hub web over the cookie session, a desktop over the owner bridge (Milestone 1081), else null and no Share action is drawn. */
export const SAVESPHERE_SHARING = new InjectionToken<SharingGateway | null>('DUDE-DevTools SaveSphere sharing', {
  providedIn: 'root',
  factory: () => {
    const host = inject(PlatformService).hostKind;
    if (host === 'desktop') {
      const bridge = inject(PLATFORM_BRIDGE);
      if (bridge.get()?.owner === undefined) return null;
      return createDesktopSharing({
        owner: () => bridge.get()?.owner,
        localItem: async (itemId) => {
          const result = await bridge.get()?.savesphere?.getItem({ itemId });
          return result?.ok ? result.result : null;
        },
        hubUrl: async () => {
          const result = await bridge.get()?.hub?.status();
          return result?.ok ? result.result.hubUrl : null;
        },
        requestStepUp: injectDesktopStepUp(),
        changed: () => void bridge.get()?.savesphere?.syncNow().catch(() => undefined),
      });
    }
    if (host !== 'hub-web') return null;
    const stepUp = inject(HubStepUpService);
    return createHubWebSharing({ loadApiClient: loadHubClient, requestStepUp: (message) => stepUp.ask(message) });
  },
});
