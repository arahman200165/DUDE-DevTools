import { InjectionToken, inject } from '@angular/core';
import { loadHubClient } from '../../../core/hub/hub-client-loader';
import { PlatformService } from '../../../core/platform/platform.service';
import { createHubWebItemProperties, createUnavailableItemProperties } from './item-properties.adapter';
import type { SaveSphereItemPropertiesPort } from './item-properties.port';

/** The item property port of the current host: only Hub web is real (a desktop renderer holds no Hub credential, and the replica carries no property editor in this milestone). */
export const SAVESPHERE_ITEM_PROPERTIES = new InjectionToken<SaveSphereItemPropertiesPort>('DUDE-DevTools SaveSphere item properties', {
  providedIn: 'root',
  factory: () => {
    const platform = inject(PlatformService);
    return platform.hostKind === 'hub-web' ? createHubWebItemProperties({ loadApiClient: loadHubClient }) : createUnavailableItemProperties();
  },
});
