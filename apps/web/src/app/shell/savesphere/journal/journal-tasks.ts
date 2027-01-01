import type { Injector } from '@angular/core';
import { agendaQuery, browserTimeZone } from '../tasks/tasks-model';
import { SAVESPHERE_TASKS_PORT } from '../tasks/tasks.token';

/** The open tasks due on `today` (the Agenda's Today bucket, its first page), for the journal's "Insert today's tasks". Loaded when the button is pressed. */
export async function todaysTaskIds(injector: Injector, today: string): Promise<string[]> {
  const result = await injector.get(SAVESPHERE_TASKS_PORT).evaluate(agendaQuery('today', today, browserTimeZone()));
  return result.rows.map((row) => row.item.id);
}
