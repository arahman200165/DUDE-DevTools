import { Component, computed, input, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { DEFAULT_SNOOZE_MINUTES, inputsOfInstant, pickedInstant, snoozeChoices, snoozeUntil, type ReminderView, type SnoozeChoice } from '../reminders-model';

let nextId = 0;

/**
 * One reminder (32-SS5, Milestone 1016; PD-248): what it is (at the due time, an hour before, a reminder of your own), when it fires in the owner's zone, its state as a word, and, while it can still fire,
 * Snooze (10 minutes, 1 hour, tomorrow, or Pick a date and time) and Dismiss; a reminder of your own also has Delete (one that follows a task's due date is dismissed instead). The row only emits what the owner
 * asked for (`snoozed` with the absolute instant, `dismissed`, `deleted`); the store does the writing. The item title, when the overview passes one, is data in its own element and a link to the item.
 */
@Component({
  selector: 'app-savesphere-reminder-row',
  imports: [RouterLink],
  templateUrl: './savesphere-reminder-row.html',
})
export class SaveSphereReminderRow {
  readonly reminder = input.required<ReminderView>();
  /** The title of the item, in the overview; null where the item is the open one. */
  readonly itemTitle = input<string | null>(null);
  readonly now = input.required<string>();
  readonly timeZone = input.required<string>();
  readonly busy = input(false);
  readonly editable = input(true);
  /** Whether a reminder of your own shows Delete (the Home panel and the bell offer only Snooze and Dismiss). */
  readonly deletable = input(true);
  /** The owner's snooze default in minutes (notification preferences, Milestone 1039): the first snooze choice. */
  readonly defaultSnoozeMinutes = input(DEFAULT_SNOOZE_MINUTES);

  readonly snoozed = output<string>();
  readonly dismissed = output<void>();
  readonly deleted = output<void>();

  protected readonly id = `savesphere-reminder-${nextId++}`;
  protected readonly choices = computed(() => snoozeChoices(this.defaultSnoozeMinutes()));
  protected readonly menuOpen = signal(false);
  protected readonly picking = signal(false);
  protected readonly dateDraft = signal('');
  protected readonly timeDraft = signal('');
  protected readonly pickError = signal<string | null>(null);
  protected readonly label = computed(() => (this.itemTitle() === null ? this.reminder().kindLabel : `${this.reminder().kindLabel}: ${this.itemTitle() === '' ? 'an item' : this.itemTitle()}`));

  protected toggleMenu(): void {
    this.menuOpen.update((open) => !open);
    this.picking.set(false);
    this.pickError.set(null);
  }

  protected choose(choice: SnoozeChoice): void {
    this.snoozed.emit(snoozeUntil(choice, this.now(), this.timeZone(), this.defaultSnoozeMinutes()));
    this.menuOpen.set(false);
  }

  protected startPick(): void {
    const inputs = inputsOfInstant(snoozeUntil('1-hour', this.now(), this.timeZone()), this.timeZone());
    this.dateDraft.set(inputs.date);
    this.timeDraft.set(inputs.time);
    this.pickError.set(null);
    this.picking.set(true);
  }

  protected applyPick(): void {
    const picked = pickedInstant(this.dateDraft(), this.timeDraft(), this.now(), this.timeZone());
    if (picked.at === null) {
      this.pickError.set(picked.error);
      return;
    }
    this.snoozed.emit(picked.at);
    this.menuOpen.set(false);
    this.picking.set(false);
  }

  protected value(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }
}
