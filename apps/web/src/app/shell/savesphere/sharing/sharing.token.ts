import { InjectionToken, inject } from '@angular/core';
import { loadHubClient } from '../../../core/hub/hub-client-loader';
import { HubStepUpService } from '../../../core/hub/hub-step-up.service';
import { PlatformService } from '../../../core/platform/platform.service';
import { createHubWebSharing } from './sharing.adapter';
import type { SharingGateway } from './sharing.port';

/** The owner's sharing calls on the current host: Hub web only (a desktop gets them with Milestone 1081), else null and no Share action is drawn. */
export const SAVESPHERE_SHARING = new InjectionToken<SharingGateway | null>('DUDE-DevTools SaveSphere sharing', {
  providedIn: 'root',
  factory: () => {
    if (inject(PlatformService).hostKind !== 'hub-web') return null;
    const stepUp = inject(HubStepUpService);
    return createHubWebSharing({ loadApiClient: loadHubClient, requestStepUp: (message) => stepUp.ask(message) });
  },
});
