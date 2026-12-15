import { InjectionToken, inject } from '@angular/core';
import { loadHubClient } from '../../../core/hub/hub-client-loader';
import { PlatformService } from '../../../core/platform/platform.service';
import { DESKTOP_STRUCTURE_HOST } from '../desktop-structure';
import { browserTimeZone } from '../tasks/tasks-model';
import { createDesktopReminders } from './desktop-reminders.adapter';
import { createHubWebReminders, createUnavailableReminders } from './reminders.adapter';
import type { SaveSphereRemindersPort } from './reminders.port';

/** The reminders port of the current host: Hub web (live) and a desktop (its replica, Milestone 1021); anywhere else it is unavailable. */
export const SAVESPHERE_REMINDERS_PORT = new InjectionToken<SaveSphereRemindersPort>('DUDE-DevTools SaveSphere reminders', {
  providedIn: 'root',
  factory: () => {
    const platform = inject(PlatformService);
    if (platform.hostKind === 'hub-web') return createHubWebReminders({ loadApiClient: loadHubClient });
    return platform.hostKind === 'desktop' ? createDesktopReminders(inject(DESKTOP_STRUCTURE_HOST), browserTimeZone) : createUnavailableReminders();
  },
});
