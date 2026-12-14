import { Component, computed, inject } from '@angular/core';
import { boardGroupChoices, boardGroupOf, calendarSettingsOf, coverPropertyOf, dateChoices, urlChoices, withBoardGroup, withCalendarSettings, withCoverProperty } from '../kind-settings';
import type { CalendarMode } from '../calendar-model';
import { SaveSphereViewsStore } from '../views.store';

/**
 * The settings of the open view's kind (32-SS5, Milestone 1012; PD-246): a board's grouping property, a calendar's date property and its month or week layout, a gallery's cover property. They are stored in
 * fields the view already has (see `kind-settings.ts`), so saving the view saves them. A table and a list have none here (their grouping is the "Group by" of the builder). Shown in the builder and, when a
 * kind has nothing chosen yet, in place of its drawing.
 */
@Component({
  selector: 'app-savesphere-kind-settings',
  templateUrl: './savesphere-kind-settings.html',
})
export class SaveSphereKindSettings {
  protected readonly store = inject(SaveSphereViewsStore);
  private readonly draft = this.store.draft;

  protected readonly boardChoices = computed(() => boardGroupChoices(this.store.choices()));
  protected readonly boardGroup = computed(() => boardGroupOf(this.draft().group, this.store.choices()));
  protected readonly dateProperties = computed(() => dateChoices(this.store.choices()));
  protected readonly calendar = computed(() => calendarSettingsOf(this.draft().group, this.store.choices()));
  protected readonly coverChoices = computed(() => urlChoices(this.store.choices()));
  protected readonly cover = computed(() => coverPropertyOf(this.draft().visibleProperties, this.store.choices()));

  protected onBoardGroup(event: Event): void {
    this.store.setDraft(withBoardGroup(this.draft(), (event.target as HTMLSelectElement).value));
  }

  protected onDateProperty(event: Event): void {
    this.store.setDraft(withCalendarSettings(this.draft(), (event.target as HTMLSelectElement).value, this.calendar().mode));
  }

  protected onMode(event: Event): void {
    const property = this.calendar().property;
    this.store.setDraft(withCalendarSettings(this.draft(), property?.id ?? null, (event.target as HTMLSelectElement).value === 'week' ? 'week' : 'month'));
  }

  protected onCover(event: Event): void {
    const id = (event.target as HTMLSelectElement).value;
    this.store.patchDraft({ visibleProperties: withCoverProperty(this.draft().visibleProperties, this.store.choices(), id === '' ? null : id) });
  }

  protected readonly modes: readonly { value: CalendarMode; label: string }[] = [{ value: 'month', label: 'Month' }, { value: 'week', label: 'Week' }];
}
