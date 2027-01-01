import { EnvironmentInjector, InjectionToken, inject, runInInjectionContext } from '@angular/core';
import { PLATFORM_BRIDGE } from '../platform/platform-bridge.adapter';
import { PlatformService } from '../platform/platform.service';
import { createDesktopHubAdmin } from './desktop-hub-admin.adapter';
import { HubStepUpService } from './hub-step-up.service';
import { HubAdminPort } from './hub-admin.port';
import { createHubWebAdmin } from './hub-web-admin.adapter';
import { loadHubClient } from './hub-client-loader';
import { createUnavailableHubAdmin } from './unavailable-hub-admin.adapter';
import { wipeSaveSphereReplica } from '../savesphere/savesphere-replica-wipe';
import { HubWebPresence } from '../hub-web/hub-web-presence';
import { HubWebNotificationEvents } from '../hub-web/hub-web-notification-events';

/** The password dialog is loaded on the first use, so it stays out of the initial bundle. */
const desktopStepUp = (injector: EnvironmentInjector) => async (message?: string): Promise<string | null> => {
  const { injectDesktopStepUp } = await import('../../shared/components/hub-step-up-dialog/desktop-step-up');
  return runInInjectionContext(injector, () => injectDesktopStepUp())(message);
};

/**
 * Hub administration for the current host: the main-process bridge on desktop, the Hub's own origin in the
 * Hub-served web build, and a port that rejects everything with `unavailable` on the standalone web build.
 */
export const HUB_ADMIN = new InjectionToken<HubAdminPort>('DUDE-DevTools Hub administration', {
  providedIn: 'root',
  factory: () => {
    const platform = inject(PlatformService);
    const bridge = inject(PLATFORM_BRIDGE);
    switch (platform.hostKind) {
      case 'desktop': {
        const transfer = bridge.get()?.owner === undefined || bridge.get()?.saveSpherePackage === undefined ? undefined : {
          owner: () => bridge.get()?.owner,
          files: () => bridge.get()?.saveSpherePackage,
          requestStepUp: desktopStepUp(inject(EnvironmentInjector)),
        };
        const copilot = bridge.get()?.owner === undefined ? undefined : {
          owner: () => bridge.get()?.owner,
          changed: async () => void await bridge.get()?.savesphere?.syncNow().catch(() => undefined),
        };
        return createDesktopHubAdmin(() => bridge.get()?.hub, { wipeReplica: (discard) => wipeSaveSphereReplica(() => bridge.get()?.savesphere, { discardPending: discard }), ...(transfer === undefined ? {} : { transfer }), ...(copilot === undefined ? {} : { copilot }) });
      }
      case 'hub-web':
      {
        const stepUp = inject(HubStepUpService);
        const presence = inject(HubWebPresence);
        const notifications = inject(HubWebNotificationEvents);
        return createHubWebAdmin({
          loadApiClient: loadHubClient, requestStepUp: (message) => stepUp.ask(message),
          onPresenceChanged: (callback) => presence.subscribe(callback), onNotification: (callback) => notifications.subscribe(callback),
        });
      }
      default:
        return createUnavailableHubAdmin();
    }
  },
});
