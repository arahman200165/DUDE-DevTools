import { InjectionToken, inject } from '@angular/core';
import { loadHubClient } from '../../../core/hub/hub-client-loader';
import { PlatformService } from '../../../core/platform/platform.service';
import { DESKTOP_STRUCTURE_HOST } from '../desktop-structure';
import { createDesktopItemProperties } from './desktop-item-properties.adapter';
import { createHubWebItemProperties, createUnavailableItemProperties } from './item-properties.adapter';
import type { SaveSphereItemPropertiesPort } from './item-properties.port';

/** The item property port of the current host: Hub web (live) and a desktop (its replica, offline-first, Milestone 1021); anywhere else it is unavailable. */
export const SAVESPHERE_ITEM_PROPERTIES = new InjectionToken<SaveSphereItemPropertiesPort>('DUDE-DevTools SaveSphere item properties', {
  providedIn: 'root',
  factory: () => {
    const platform = inject(PlatformService);
    if (platform.hostKind === 'hub-web') return createHubWebItemProperties({ loadApiClient: loadHubClient });
    return platform.hostKind === 'desktop' ? createDesktopItemProperties(inject(DESKTOP_STRUCTURE_HOST)) : createUnavailableItemProperties();
  },
});
