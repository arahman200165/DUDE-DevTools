import { Component, computed, input, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { StatusGlyph } from '../../../../shared/components/status-glyph/status-glyph';
import { PRIORITY_LABELS, STATUS_LABELS, dueFromInputs, formatDue, inputsFromDue, isDone, isTaskOverdue, type TaskView } from '../tasks-model';
import type { TaskPriority } from '@dude-devtools/savesphere';
import { SaveSphereRecurrenceEditor } from '../recurrence/savesphere-recurrence-editor/savesphere-recurrence-editor';
import { summarizeStored } from '../recurrence/recurrence-model';
import { SaveSphereShareMarks } from '../../sharing/savesphere-share-marks';

/**
 * One task of the Agenda (32-SS5, Milestone 1015; PD-247): an accessible checkbox that completes it, the title (a link to the item), the due date, the priority and the status as text chips, and a small
 * inline editor for the due date and the priority. An overdue task is marked with the warning glyph and the word "Overdue" as well as the error colour: colour is never the only cue. A done task shows its
 * checkbox checked and disabled. The row only emits what the owner asked for; the store does the writing.
 */
@Component({
  selector: 'app-savesphere-task-row',
  imports: [SaveSphereShareMarks, RouterLink, StatusGlyph, SaveSphereRecurrenceEditor],
  templateUrl: './savesphere-task-row.html',
})
export class SaveSphereTaskRow {
  readonly task = input.required<TaskView>();
  readonly now = input.required<string>();
  readonly timeZone = input.required<string>();
  readonly busy = input(false);

  readonly completed = output<void>();
  readonly dueChanged = output<string | null>();
  readonly priorityChanged = output<TaskPriority>();
  /** The serialized rule to store, or null to remove the repeat (Milestone 1016: the editor is a lazy chunk, and a repeating task also has a Skip button). */
  readonly recurrenceChanged = output<string | null>();
  readonly skipped = output<void>();

  protected readonly editing = signal(false);
  protected readonly dateDraft = signal('');
  protected readonly timeDraft = signal('');
  protected readonly priorityDraft = signal<TaskPriority>('none');

  protected readonly done = computed(() => isDone(this.task()));
  protected readonly overdue = computed(() => isTaskOverdue(this.task(), this.now(), this.timeZone()));
  protected readonly dueText = computed(() => formatDue(this.task().due, this.now(), this.timeZone()));
  protected readonly repeatText = computed(() => summarizeStored(this.task().recurrence));
  protected readonly anchorDate = computed(() => inputsFromDue(this.task().due, this.timeZone()).date || null);
  protected readonly priorityText = computed(() => (this.task().priority === 'none' ? null : PRIORITY_LABELS[this.task().priority]));
  protected readonly statusText = computed(() => (this.task().status === 'todo' ? null : STATUS_LABELS[this.task().status]));
  protected readonly priorities: readonly TaskPriority[] = ['none', 'low', 'medium', 'high'];
  protected readonly priorityLabels = PRIORITY_LABELS;

  protected openEditor(): void {
    const inputs = inputsFromDue(this.task().due, this.timeZone());
    this.dateDraft.set(inputs.date);
    this.timeDraft.set(inputs.time);
    this.priorityDraft.set(this.task().priority);
    this.editing.set(true);
  }

  protected closeEditor(): void {
    this.editing.set(false);
  }

  protected save(): void {
    const task = this.task();
    const due = dueFromInputs(this.dateDraft(), this.timeDraft(), this.timeZone());
    if (due !== task.due) this.dueChanged.emit(due);
    if (this.priorityDraft() !== task.priority) this.priorityChanged.emit(this.priorityDraft());
    this.editing.set(false);
  }

  protected clearDue(): void {
    this.dateDraft.set('');
    this.timeDraft.set('');
  }

  protected input(event: Event): string {
    return (event.target as HTMLInputElement | HTMLSelectElement).value;
  }
}
