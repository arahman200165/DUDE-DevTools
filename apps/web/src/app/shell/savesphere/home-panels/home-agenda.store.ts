import { Injectable, computed, inject, signal } from '@angular/core';
import type { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { mapTasksError } from '../tasks/tasks-errors';
import { agendaQuery, formatDue, localToday, taskOfRow, type TaskView } from '../tasks/tasks-model';
import { SAVESPHERE_TASKS_PORT, TASKS_ENVIRONMENT } from '../tasks/tasks.token';
import { agendaPanelView } from './home-structure-model';

export type HomeAgendaStatus = 'idle' | 'loading' | 'loaded' | 'error';

/**
 * The Home Agenda panel's data (32-SS5, Milestone 1023; PD-246, PD-247): the Today and Overdue buckets of the Agenda (the same PD-246 queries the Agenda page runs), read through the tasks port only, and completing a
 * task from the panel. It holds no cursor and no undo (the Agenda page owns those): the panel shows the first rows and links to the Agenda. Provided in root but only ever injected by the lazy panel, so nothing is read
 * before the panel mounts and it is not in the initial bundle.
 */
@Injectable({ providedIn: 'root' })
export class SaveSphereHomeAgendaStore {
  private readonly port = inject(SAVESPHERE_TASKS_PORT);
  private readonly env = inject(TASKS_ENVIRONMENT);

  readonly available = this.port.available;
  readonly timeZone = this.env.timeZone;

  private readonly statusState = signal<HomeAgendaStatus>('idle');
  private readonly errorState = signal<SaveSphereError | null>(null);
  private readonly overdueState = signal<readonly TaskView[]>([]);
  private readonly todayState = signal<readonly TaskView[]>([]);
  private readonly moreState = signal({ overdue: false, today: false });
  private readonly nowState = signal(this.env.now().toISOString());
  private readonly busyState = signal<ReadonlySet<string>>(new Set());
  private readonly noticeState = signal<string | null>(null);
  private request = 0;

  readonly now = this.nowState.asReadonly();
  readonly notice = this.noticeState.asReadonly();
  readonly view = computed(() =>
    agendaPanelView(
      { status: this.statusState(), overdue: this.overdueState(), today: this.todayState(), overdueMore: this.moreState().overdue, todayMore: this.moreState().today, errorMessage: this.errorState()?.message ?? null },
      this.nowState(),
      this.timeZone,
    ),
  );

  isBusy(id: string): boolean {
    return this.busyState().has(id);
  }

  /** Reads Today and Overdue. A reload keeps the rows on screen; only the very first read shows "loading". */
  async load(): Promise<void> {
    if (!this.port.available) return;
    const request = ++this.request;
    const now = this.env.now().toISOString();
    this.nowState.set(now);
    if (this.statusState() !== 'loaded') this.statusState.set('loading');
    const today = localToday(now, this.timeZone);
    try {
      const [overdue, due] = await Promise.all([this.port.evaluate(agendaQuery('overdue', today, this.timeZone)), this.port.evaluate(agendaQuery('today', today, this.timeZone))]);
      if (request !== this.request) return;
      this.overdueState.set(overdue.rows.map(taskOfRow));
      this.todayState.set(due.rows.map(taskOfRow));
      this.moreState.set({ overdue: overdue.nextCursor !== null, today: due.nextCursor !== null });
      this.errorState.set(null);
      this.statusState.set('loaded');
    } catch (error) {
      if (request !== this.request) return;
      this.errorState.set(mapTasksError(error));
      if (this.statusState() !== 'loaded') this.statusState.set('error');
    }
  }

  /** Completes a task (a repeating one advances to its next due on the Hub): the row leaves at once, then both buckets are read again. The Agenda page offers Undo; the panel only says what it did. */
  async complete(task: Pick<TaskView, 'id' | 'title'>): Promise<boolean> {
    if (this.isBusy(task.id)) return false;
    this.busyState.update((set) => new Set(set).add(task.id));
    this.noticeState.set(null);
    try {
      const response = await this.port.complete(task.id, this.timeZone);
      this.noticeState.set(
        response.advanced ? `Completed “${task.title}”. Next: ${formatDue(response.task.due, this.nowState(), this.timeZone) ?? 'no date'}.` : `Completed “${task.title}”.`,
      );
      if (!response.advanced) {
        this.overdueState.update((rows) => rows.filter((row) => row.id !== task.id));
        this.todayState.update((rows) => rows.filter((row) => row.id !== task.id));
      }
      void this.load();
      return true;
    } catch (error) {
      this.noticeState.set(mapTasksError(error).message);
      return false;
    } finally {
      this.busyState.update((set) => {
        const next = new Set(set);
        next.delete(task.id);
        return next;
      });
    }
  }
}
