import { InjectionToken, inject } from '@angular/core';
import { loadHubClient } from '../../../core/hub/hub-client-loader';
import { PlatformService } from '../../../core/platform/platform.service';
import { createHubWebReminders, createUnavailableReminders } from './reminders.adapter';
import type { SaveSphereRemindersPort } from './reminders.port';

/** The reminders port of the current host: only Hub web is real (a desktop renderer holds no Hub credential, and the replica derives its own reminders). */
export const SAVESPHERE_REMINDERS_PORT = new InjectionToken<SaveSphereRemindersPort>('DUDE-DevTools SaveSphere reminders', {
  providedIn: 'root',
  factory: () => {
    const platform = inject(PlatformService);
    return platform.hostKind === 'hub-web' ? createHubWebReminders({ loadApiClient: loadHubClient }) : createUnavailableReminders();
  },
});
