import { InjectionToken, inject } from '@angular/core';
import { loadHubClient } from '../../../core/hub/hub-client-loader';
import { PlatformService } from '../../../core/platform/platform.service';
import { browserTimeZone } from './tasks-model';
import { createHubWebTasks, createUnavailableTasks } from './tasks.adapter';
import type { SaveSphereTasksPort } from './tasks.port';

/** The tasks port of the current host: only Hub web is real (a desktop renderer holds no Hub credential, and the replica carries no Agenda in 32-SS5). */
export const SAVESPHERE_TASKS_PORT = new InjectionToken<SaveSphereTasksPort>('DUDE-DevTools SaveSphere tasks', {
  providedIn: 'root',
  factory: () => {
    const platform = inject(PlatformService);
    return platform.hostKind === 'hub-web' ? createHubWebTasks({ loadApiClient: loadHubClient }) : createUnavailableTasks();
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
