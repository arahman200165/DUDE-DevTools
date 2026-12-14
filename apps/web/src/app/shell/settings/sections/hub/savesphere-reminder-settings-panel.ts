import { Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { SaveSphereError } from '../../../../core/savesphere/savesphere.port';
import {
  FIRED_TWICE_NOTE, OFFSET_CHOICES, formFromSettings, sameForm, settingsProblem, toggleOffset, updateFromForm, type SettingsForm,
} from '../../../savesphere/reminders/reminders-model';
import { SaveSphereRemindersStore } from '../../../savesphere/reminders/reminders.store';
import { browserTimeZone } from '../../../savesphere/tasks/tasks-model';

const EMPTY: SettingsForm = { offsets: [0], quietEnabled: false, quietStart: '22:00', quietEnd: '07:00', timeZone: '' };

/**
 * Settings > SaveSphere > Reminders (32-SS5, Milestone 1016; PD-248). Hub-served web only, owner session. The default reminder times of a task (at the due time, and any number of minutes, hours or days before,
 * ten at most), quiet hours (a window in which nothing is delivered, which may pass midnight: a reminder due inside it is delivered when it ends, never dropped) and the owner's time zone (where an all-day
 * task's 09:00 is read; "Use this device's zone" fills in the browser's). Saving re-derives every task's reminders on the Hub. The plain note says a reminder that fired on one device may fire again on another
 * until the next sync. Rendered inside an `@defer`, so it is a lazy chunk; it reads the Hub only when it is shown.
 */
@Component({
  selector: 'app-savesphere-reminder-settings-panel',
  template: `
    @if (store.available) {
      <section data-setting class="flex flex-col gap-2" data-testid="reminder-settings" aria-labelledby="reminder-settings-h">
        <h3 id="reminder-settings-h" class="text-ui-sm font-semibold text-text">Reminders</h3>
        <p class="text-ui text-text-muted">
          A task reminds you at the times below, counted from its due time. A reminder that falls in quiet hours is delivered when they end. Reminders carry no task text: a device reads the title itself.
        </p>
        @if (notice(); as text) { <p class="text-ui text-success" role="status" data-testid="reminder-settings-notice">{{ text }}</p> }
        @if (loadError(); as text) { <p class="text-ui text-error" role="alert" data-testid="reminder-settings-error">{{ text }}</p> }
        @if (store.settingsStatus() === 'loaded') {
          <form class="flex flex-col gap-2" data-testid="reminder-settings-form" (submit)="$event.preventDefault(); save()">
            <fieldset class="flex flex-col gap-1">
              <legend class="text-ui text-text">Default reminder times (up to 10)</legend>
              <div class="flex flex-wrap gap-x-4 gap-y-1">
                @for (choice of choices; track choice.minutes) {
                  <label class="flex items-center gap-1 text-ui text-text">
                    <input type="checkbox" class="accent-accent" [checked]="form().offsets.includes(choice.minutes)" [attr.data-offset]="choice.minutes" (change)="toggle(choice.minutes)" />
                    {{ choice.label }}
                  </label>
                }
              </div>
            </fieldset>

            <label class="flex items-center gap-2 text-ui text-text">
              <input type="checkbox" class="accent-accent" data-testid="reminder-quiet-toggle" [checked]="form().quietEnabled" (change)="patch({ quietEnabled: $any($event.target).checked })" />
              Quiet hours
            </label>
            @if (form().quietEnabled) {
              <div class="flex flex-wrap items-end gap-3 pl-6">
                <label class="flex flex-col gap-1 text-ui text-text">From
                  <input type="time" class="dude-input w-32" data-testid="reminder-quiet-start" [value]="form().quietStart" (input)="patch({ quietStart: $any($event.target).value })" />
                </label>
                <label class="flex flex-col gap-1 text-ui text-text">Until
                  <input type="time" class="dude-input w-32" data-testid="reminder-quiet-end" [value]="form().quietEnd" (input)="patch({ quietEnd: $any($event.target).value })" />
                </label>
              </div>
            }

            <div class="flex flex-wrap items-end gap-2">
              <label class="flex flex-col gap-1 text-ui text-text" for="reminder-time-zone">Your time zone
                <input id="reminder-time-zone" type="text" class="dude-input w-64 font-mono" autocomplete="off" spellcheck="false" data-testid="reminder-time-zone"
                  [value]="form().timeZone" [attr.aria-invalid]="problem() ? 'true' : null" (input)="patch({ timeZone: $any($event.target).value })" />
              </label>
              <button type="button" class="dude-chip dude-chip-off" data-testid="reminder-use-device-zone" (click)="patch({ timeZone: deviceZone })">Use this device's zone</button>
            </div>

            @if (problem(); as text) { <p class="text-ui-sm text-error" role="alert" data-testid="reminder-settings-problem">{{ text }}</p> }
            <div>
              <button type="submit" class="dude-chip dude-chip-on" data-testid="reminder-settings-save" [disabled]="!dirty() || problem() !== null || saving()">{{ saving() ? 'Saving…' : 'Save settings' }}</button>
            </div>
          </form>
        } @else if (store.settingsStatus() === 'loading') {
          <p class="text-ui text-text-muted" role="status">Loading from your Hub…</p>
        }
        <p class="text-ui text-text-muted" data-testid="reminder-settings-twice">{{ twiceNote }}</p>
      </section>
    }
  `,
})
export class SaveSphereReminderSettingsPanel {
  protected readonly store = inject(SaveSphereRemindersStore);
  protected readonly choices = OFFSET_CHOICES;
  protected readonly twiceNote = FIRED_TWICE_NOTE;
  protected readonly deviceZone = browserTimeZone();
  protected readonly form = signal<SettingsForm>(EMPTY);
  protected readonly saving = signal(false);
  protected readonly notice = signal('');
  protected readonly loadError = signal('');
  private readonly saved = computed(() => {
    const settings = this.store.settings();
    return settings === null ? null : formFromSettings(settings);
  });

  protected readonly problem = computed(() => settingsProblem(this.form()));
  protected readonly dirty = computed(() => {
    const saved = this.saved();
    return saved !== null && !sameForm(this.form(), saved);
  });

  constructor() {
    // The form follows what the Hub holds: on load, and after a save or a reschedule changed the stored zone.
    effect(() => {
      const saved = this.saved();
      if (saved !== null) untracked(() => this.form.set(saved));
    });
    if (this.store.available) {
      this.store.loadSettings().catch((error: unknown) => this.loadError.set(error instanceof SaveSphereError ? error.message : 'The reminder settings could not be read.'));
    }
    inject(DestroyRef).onDestroy(() => this.store.dismissNotice());
  }

  protected patch(change: Partial<SettingsForm>): void {
    this.form.update((form) => ({ ...form, ...change }));
    this.notice.set('');
  }

  protected toggle(minutes: number): void {
    this.patch({ offsets: toggleOffset(this.form().offsets, minutes) });
  }

  protected async save(): Promise<void> {
    if (this.problem() !== null || this.saving()) return;
    this.saving.set(true);
    this.notice.set('');
    try {
      if (await this.store.saveSettings(updateFromForm(this.form()))) this.notice.set('Saved. Reminders of your tasks were recalculated.');
    } finally {
      this.saving.set(false);
    }
  }
}
