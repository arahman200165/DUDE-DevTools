import { Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { StatusGlyph } from '../../../../shared/components/status-glyph/status-glyph';
import { SaveSphereNotice } from '../../savesphere-notice/savesphere-notice';
import { FIRED_TWICE_NOTE, REMINDER_LIMIT_PER_ITEM, inputsOfInstant, pickedInstant, reminderPresets, type ReminderPreset } from '../reminders-model';
import { SaveSphereRemindersStore } from '../reminders.store';
import { SaveSphereReminderRow } from '../savesphere-reminder-row/savesphere-reminder-row';
import { SaveSphereReminderZonePrompt } from '../savesphere-reminder-zone-prompt/savesphere-reminder-zone-prompt';

let nextId = 0;

/**
 * The reminders section of an item's detail screen (32-SS5, Milestone 1016; PD-248): the item's reminders (the ones derived from a task's due date and the ones of your own), "Remind me..." with the three
 * presets (later today, tomorrow morning, next week) or a date and time, and per reminder Snooze (10 minutes, 1 hour, tomorrow, pick) and Dismiss, with Delete for your own. The plain note says a reminder that
 * fired on one device may fire again on another until the next sync. Any item can have a reminder (ten at most). Rendered inside an `@defer` of the detail screen: none of it is in the initial bundle. Hub web
 * only. While it is open the store watches the browser's time zone (window focus), and the zone prompt shows when it differs from the zone the Hub uses.
 */
@Component({
  selector: 'app-savesphere-reminders-panel',
  imports: [StatusGlyph, SaveSphereNotice, SaveSphereReminderRow, SaveSphereReminderZonePrompt],
  templateUrl: './savesphere-reminders-panel.html',
})
export class SaveSphereRemindersPanel {
  protected readonly store = inject(SaveSphereRemindersStore);

  readonly itemId = input.required<string>();
  /** False for a trashed item or while the Hub is unreachable (a reminder is not added to a trashed item). */
  readonly editable = input(true);
  /** A token that opens "Remind me..." when it is set or changes (Ctrl+K "Remind me about this..." puts one in the address). */
  readonly openToken = input<string | null>(null);

  protected readonly id = `savesphere-reminders-${nextId++}`;
  protected readonly formOpen = signal(false);
  protected readonly dateDraft = signal('');
  protected readonly timeDraft = signal('');
  protected readonly formError = signal<string | null>(null);
  protected readonly note = FIRED_TWICE_NOTE;
  protected readonly limit = REMINDER_LIMIT_PER_ITEM;
  protected readonly presets = computed<readonly ReminderPreset[]>(() => reminderPresets(this.store.now(), this.store.browserZone));
  protected readonly full = computed(() => this.store.forItem().length >= REMINDER_LIMIT_PER_ITEM);
  protected readonly newKey = computed(() => `new:${this.itemId()}`);

  constructor() {
    effect(() => {
      const id = this.itemId();
      if (!this.store.available) return;
      untracked(() => {
        this.formOpen.set(false);
        void this.store.open(id);
      });
    });
    effect(() => {
      if (this.openToken() !== null) untracked(() => this.startForm());
    });
    // The owner's stored zone, for the zone prompt (best effort: without it the prompt simply does not show).
    if (this.store.available && this.store.settingsStatus() !== 'loaded') this.store.loadSettings().catch(() => undefined);
    inject(DestroyRef).onDestroy(this.store.watchZone());
  }

  protected startForm(): void {
    const inputs = inputsOfInstant(this.presets()[1]?.at ?? this.store.now(), this.store.browserZone);
    this.dateDraft.set(inputs.date);
    this.timeDraft.set(inputs.time);
    this.formError.set(null);
    this.formOpen.set(true);
  }

  protected async addPreset(preset: ReminderPreset): Promise<void> {
    if (preset.at === null) return;
    if (await this.store.createCustom(this.itemId(), preset.at)) this.formOpen.set(false);
  }

  protected async addPicked(): Promise<void> {
    const picked = pickedInstant(this.dateDraft(), this.timeDraft(), this.store.now(), this.store.browserZone);
    if (picked.at === null) {
      this.formError.set(picked.error);
      return;
    }
    this.formError.set(null);
    if (await this.store.createCustom(this.itemId(), picked.at)) this.formOpen.set(false);
  }

  protected value(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }
}
