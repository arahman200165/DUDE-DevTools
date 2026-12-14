import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { isTaskStatus } from '@dude-devtools/savesphere';
import { SaveSphereError } from '../../../../core/savesphere/savesphere.port';
import { StatusGlyph } from '../../../../shared/components/status-glyph/status-glyph';
import { SaveSphereNotice } from '../../savesphere-notice/savesphere-notice';
import { summarizeStored } from '../recurrence/recurrence-model';
import { SaveSphereRecurrenceEditor } from '../recurrence/savesphere-recurrence-editor/savesphere-recurrence-editor';
import { STATUS_LABELS, formatDue, inputsFromDue } from '../tasks-model';
import { SaveSphereTasksStore } from '../tasks.store';
import { SAVESPHERE_TASKS_PORT } from '../tasks.token';
import type { TaskState } from '../tasks.port';

type Status = 'idle' | 'loading' | 'loaded' | 'error';

/**
 * The task section of an item's detail screen (32-SS5, Milestone 1016; PD-247, PD-248). For a task item: its status and due date in words, Complete (on a repeating task the Hub moves the due on and the section
 * says "Next: ..." with Undo for 10 seconds), Skip this occurrence (with Undo) and the recurrence editor, bound to the `builtin:task:recurrence` text property. It reads one task through the tasks port and
 * acts through `SaveSphereTasksStore` (no Agenda re-read: `refresh: false`), so every refusal is a fixed sentence. Rendered inside an `@defer` of the detail screen: none of it is in the initial bundle. Hub web only.
 */
@Component({
  selector: 'app-savesphere-task-panel',
  imports: [StatusGlyph, SaveSphereNotice, SaveSphereRecurrenceEditor],
  templateUrl: './savesphere-task-panel.html',
})
export class SaveSphereTaskPanel {
  private readonly port = inject(SAVESPHERE_TASKS_PORT);
  protected readonly store = inject(SaveSphereTasksStore);

  readonly itemId = input.required<string>();
  readonly title = input('');
  /** False for a trashed item or while the Hub is unreachable. */
  readonly editable = input(true);

  protected readonly available = this.port.available;
  protected readonly status = signal<Status>('idle');
  protected readonly error = signal<SaveSphereError | null>(null);
  protected readonly state = signal<TaskState | null>(null);
  private request = 0;

  protected readonly open = computed(() => {
    const status = this.state()?.status ?? 'todo';
    return !(isTaskStatus(status) && (status === 'done' || status === 'cancelled'));
  });
  protected readonly statusText = computed(() => {
    const status = this.state()?.status ?? 'todo';
    return isTaskStatus(status) ? STATUS_LABELS[status] : STATUS_LABELS.todo;
  });
  protected readonly dueText = computed(() => formatDue(this.state()?.due ?? null, this.store.now(), this.store.timeZone));
  protected readonly repeatText = computed(() => summarizeStored(this.state()?.recurrence ?? null));
  protected readonly anchorDate = computed(() => inputsFromDue(this.state()?.due ?? null, this.store.timeZone).date || null);
  protected readonly offer = computed(() => {
    const offer = this.store.undoOffer();
    return offer !== null && offer.taskId === this.itemId() ? offer : null;
  });
  protected readonly busy = computed(() => this.store.isBusy(this.itemId()));
  protected readonly displayTitle = computed(() => (this.title().trim() === '' ? 'this task' : this.title()));

  constructor() {
    effect(() => {
      const id = this.itemId();
      if (!this.available) return;
      untracked(() => void this.load(id));
    });
  }

  protected async load(id: string = this.itemId()): Promise<void> {
    const request = ++this.request;
    if (this.state() === null) this.status.set('loading');
    try {
      const state = await this.port.readTask(id);
      if (request !== this.request) return;
      this.state.set(state);
      this.error.set(null);
      this.status.set('loaded');
    } catch (error) {
      if (request !== this.request) return;
      this.error.set(error instanceof SaveSphereError ? error : new SaveSphereError('unreachable', 'This task could not be read.'));
      this.status.set('error');
    }
  }

  protected async complete(): Promise<void> {
    if (await this.store.complete({ id: this.itemId(), title: this.displayTitle() }, { refresh: false })) await this.load();
  }

  protected async skip(): Promise<void> {
    if (await this.store.skip({ id: this.itemId(), title: this.displayTitle() }, { refresh: false })) await this.load();
  }

  protected async undo(): Promise<void> {
    if (await this.store.undo({ refresh: false })) await this.load();
  }

  protected async saveRecurrence(rule: string | null): Promise<void> {
    if (await this.store.setRecurrence({ id: this.itemId() }, rule, { refresh: false })) await this.load();
  }
}
