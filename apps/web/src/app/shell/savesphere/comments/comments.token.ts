import { InjectionToken, inject } from '@angular/core';
import { loadHubClient } from '../../../core/hub/hub-client-loader';
import { PLATFORM_BRIDGE } from '../../../core/platform/platform-bridge.adapter';
import { PlatformService } from '../../../core/platform/platform.service';
import type { CommentsGateway } from '../../../shared/components/item-comments/item-comments.state';
import { createHubWebComments } from './comments.adapter';
import { createDesktopComments } from './desktop-comments.adapter';

/** The owner's comments on the current host: the Hub on Hub web, this device's copy on a desktop (Milestone 1081), else null and the page shows no comments. */
export const SAVESPHERE_COMMENTS = new InjectionToken<CommentsGateway | null>('DUDE-DevTools SaveSphere comments', {
  providedIn: 'root',
  factory: () => {
    const host = inject(PlatformService).hostKind;
    if (host === 'desktop') {
      const bridge = inject(PLATFORM_BRIDGE);
      return bridge.get()?.savesphere?.listComments === undefined ? null : createDesktopComments(() => bridge.get()?.savesphere);
    }
    return host === 'hub-web' ? createHubWebComments({ loadApiClient: loadHubClient }) : null;
  },
});
