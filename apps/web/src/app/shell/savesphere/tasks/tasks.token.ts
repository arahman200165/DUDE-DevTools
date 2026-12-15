import { InjectionToken, inject } from '@angular/core';
import { loadHubClient } from '../../../core/hub/hub-client-loader';
import { PlatformService } from '../../../core/platform/platform.service';
import { browserTimeZone } from './tasks-model';
import { DESKTOP_STRUCTURE_HOST } from '../desktop-structure';
import { createDesktopTasks } from './desktop-tasks.adapter';
import { createHubWebTasks, createUnavailableTasks } from './tasks.adapter';
import type { SaveSphereTasksPort } from './tasks.port';

/** The tasks port of the current host: Hub web (live) and a desktop (its replica, Milestone 1021); anywhere else it is unavailable. */
export const SAVESPHERE_TASKS_PORT = new InjectionToken<SaveSphereTasksPort>('DUDE-DevTools SaveSphere tasks', {
  providedIn: 'root',
  factory: () => {
    const platform = inject(PlatformService);
    if (platform.hostKind === 'hub-web') return createHubWebTasks({ loadApiClient: loadHubClient });
    return platform.hostKind === 'desktop' ? createDesktopTasks(inject(DESKTOP_STRUCTURE_HOST)) : createUnavailableTasks();
  },
});

/** The clock and the time zone the task screens read (replaced in specs): "today" is the owner's local date, so it needs both. */
export interface TasksEnvironment {
  now(): Date;
  readonly timeZone: string;
}

export const TASKS_ENVIRONMENT = new InjectionToken<TasksEnvironment>('DUDE-DevTools SaveSphere tasks clock', {
  providedIn: 'root',
  factory: () => ({ now: () => new Date(), timeZone: browserTimeZone() }),
});
