import { Component, computed, effect, input, output, signal, untracked } from '@angular/core';
import { WEEKDAYS, type MonthlyPosition, type RecurrenceFrequency, type RecurrenceMode, type Weekday } from '@dude-devtools/savesphere';
import { StatusGlyph } from '../../../../../shared/components/status-glyph/status-glyph';
import {
  DEFAULT_RECURRENCE_DRAFT, FREQUENCY_OPTIONS, POSITION_OPTIONS, draftFromRule, parseStored, serializeDraft, summarizeRecurrence, toggleWeekday, weekdayLong, weekdayShort,
  type MonthlyKind, type RecurrenceDraft, type RecurrenceEnd,
} from '../recurrence-model';

let nextId = 0;

/**
 * The recurrence editor of a task (32-SS5, Milestone 1016; PD-248): frequency, interval, weekdays, a monthly day or "the last Friday", an end (never, after N times, on a date) and the mode (fixed dates, or "after
 * completion"), bound to the serialized rule string of the `builtin:task:recurrence` property. The form is a draft (`recurrence-model.ts`); the portable engine's own validation gives the sentence shown under it,
 * and Save is off while the draft is not a valid rule. A summary line reads the draft back in words ("Every 2 weeks on Mon, Wed"). The editor only emits what the owner asked for (`saved`: the string to store,
 * or null to remove the repeat); the caller writes the property. Lazy: it is only ever used from the task panel and the Agenda row.
 */
@Component({
  selector: 'app-savesphere-recurrence-editor',
  imports: [StatusGlyph],
  templateUrl: './savesphere-recurrence-editor.html',
})
export class SaveSphereRecurrenceEditor {
  /** The stored rule string, or null when the task does not repeat. */
  readonly value = input<string | null>(null);
  /** The due date the rule is anchored to (`YYYY-MM-DD`), or null. */
  readonly anchorDate = input<string | null>(null);
  readonly editable = input(true);
  readonly busy = input(false);

  readonly saved = output<string | null>();

  protected readonly id = `savesphere-recurrence-${nextId++}`;
  protected readonly repeats = signal(false);
  protected readonly draft = signal<RecurrenceDraft>(DEFAULT_RECURRENCE_DRAFT);
  protected readonly frequencies = FREQUENCY_OPTIONS;
  protected readonly positions = POSITION_OPTIONS;
  protected readonly weekdays = WEEKDAYS;
  protected readonly short = weekdayShort;
  protected readonly long = weekdayLong;

  protected readonly stored = computed(() => parseStored(this.value()));
  protected readonly result = computed(() => serializeDraft(this.draft(), this.anchorDate()));
  protected readonly summary = computed(() => {
    const rule = this.result().rule;
    return this.repeats() && rule !== null ? summarizeRecurrence(rule) : null;
  });
  protected readonly unit = computed(() => FREQUENCY_OPTIONS.find((option) => option.id === this.draft().freq)!.unit);
  protected readonly dirty = computed(() => (this.repeats() ? this.result().value !== this.value() : this.value() !== null && this.value() !== ''));
  protected readonly canSave = computed(() => this.editable() && !this.busy() && this.dirty() && (!this.repeats() || this.result().value !== null));

  constructor() {
    // A changed stored value (after a save, or another screen) resets the form to what is stored.
    effect(() => {
      const stored = this.stored();
      untracked(() => {
        this.repeats.set(stored.rule !== null);
        this.draft.set(stored.rule === null ? DEFAULT_RECURRENCE_DRAFT : draftFromRule(stored.rule));
      });
    });
  }

  protected setRepeats(on: boolean): void {
    this.repeats.set(on);
  }

  protected patch(change: Partial<RecurrenceDraft>): void {
    this.draft.update((draft) => ({ ...draft, ...change }));
  }

  protected setFreq(event: Event): void {
    this.patch({ freq: (event.target as HTMLSelectElement).value as RecurrenceFrequency });
  }

  protected setInterval(event: Event): void {
    this.patch({ interval: this.number(event) });
  }

  protected setMode(mode: RecurrenceMode): void {
    this.patch({ mode });
  }

  protected setEnd(end: RecurrenceEnd): void {
    this.patch({ end });
  }

  protected setMonthlyKind(kind: MonthlyKind): void {
    this.patch({ monthlyKind: kind });
  }

  protected toggle(day: Weekday): void {
    this.draft.update((draft) => toggleWeekday(draft, day));
  }

  protected setPosition(event: Event): void {
    this.patch({ position: Number((event.target as HTMLSelectElement).value) as MonthlyPosition });
  }

  protected setWeekday(event: Event): void {
    this.patch({ weekday: (event.target as HTMLSelectElement).value as Weekday });
  }

  protected number(event: Event): number {
    const raw = (event.target as HTMLInputElement).value.trim();
    return raw === '' ? Number.NaN : Number(raw);
  }

  protected text(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  protected save(): void {
    if (!this.canSave()) return;
    this.saved.emit(this.repeats() ? this.result().value : null);
  }
}
