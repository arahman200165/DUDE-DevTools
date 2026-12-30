import { InjectionToken, inject } from '@angular/core';
import { loadHubClient } from '../../../core/hub/hub-client-loader';
import { PlatformService } from '../../../core/platform/platform.service';
import type { CommentsGateway } from '../../../shared/components/item-comments/item-comments.state';
import { createHubWebComments } from './comments.adapter';

/** The owner's comments on the current host: Hub web only (a desktop replica holds none until Milestone 1080), else null and the page shows no comments. */
export const SAVESPHERE_COMMENTS = new InjectionToken<CommentsGateway | null>('DUDE-DevTools SaveSphere comments', {
  providedIn: 'root',
  factory: () => (inject(PlatformService).hostKind === 'hub-web' ? createHubWebComments({ loadApiClient: loadHubClient }) : null),
});
