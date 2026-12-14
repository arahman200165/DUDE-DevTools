import { Component, ElementRef, Injector, afterNextRender, computed, inject, input, output, signal } from '@angular/core';
import { weekStartOf } from '@dude-devtools/savesphere';
import { WEEKDAY_HEADINGS, moveFocus, yearMonthOf, type CalendarView, type JournalTarget, type YearMonth } from '../journal-model';

let nextId = 0;

/**
 * The journal's month picker (32-SS5, Milestone 1017; PD-249): a keyboard-navigable grid of the shown month, Monday first, with a dot on a day that has an entry, today and the open entry marked by outline and fill (and
 * named in each day's label, never by colour alone), and a week button in each row that opens the week's entry. One day is in the tab order (roving tabindex); arrows move a day or a week, PageUp and PageDown a month,
 * Home and End the ends of the week row, Enter or Space opens the day, and `W` opens the week entry of the focused day. The component only shows and reports: the page opens entries and reads the month's dots.
 */
@Component({
  selector: 'app-savesphere-journal-calendar',
  template: `
    <section class="flex flex-col gap-1" [attr.aria-labelledby]="titleId" data-testid="savesphere-journal-calendar">
      <div class="flex items-center justify-between gap-1">
        <button type="button" class="dude-chip dude-chip-off" aria-label="Previous month" data-testid="savesphere-journal-month-prev" (click)="monthStep.emit(-1)">&lsaquo;</button>
        <h2 [id]="titleId" class="text-ui-sm font-semibold uppercase tracking-wider text-text" aria-live="polite" data-testid="savesphere-journal-month-title">{{ view().title }}</h2>
        <button type="button" class="dude-chip dude-chip-off" aria-label="Next month" data-testid="savesphere-journal-month-next" (click)="monthStep.emit(1)">&rsaquo;</button>
      </div>
      <div role="grid" [attr.aria-labelledby]="titleId" [attr.aria-describedby]="hintId" class="flex flex-col gap-0.5" (keydown)="onKeydown($event)">
        <div role="row" class="grid grid-cols-[2.25rem_repeat(7,minmax(0,1fr))] gap-0.5 text-center text-ui-xs text-text-muted">
          <span role="columnheader" aria-label="Week">Wk</span>
          @for (heading of headings; track heading) {
            <span role="columnheader">{{ heading }}</span>
          }
        </div>
        @for (week of view().weeks; track week.weekStart) {
          <div role="row" class="grid grid-cols-[2.25rem_repeat(7,minmax(0,1fr))] gap-0.5" [attr.data-week]="week.weekStart">
            <span role="rowheader" class="flex">
              <button
                type="button"
                tabindex="-1"
                class="w-full rounded-sm border px-0.5 py-0.5 text-ui-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                [class]="week.selected ? 'border-accent bg-accent text-on-accent' : 'border-border bg-panel text-text-muted hover:bg-panel-elevated'"
                [attr.aria-label]="week.weekAriaLabel"
                [attr.aria-pressed]="week.selected"
                [attr.data-week-button]="week.weekStart"
                (click)="openWeek.emit(week.weekStart)"
              >
                {{ week.weekLabel }}
                @if (week.hasWeekEntry) {
                  <span aria-hidden="true">&bull;</span>
                }
              </button>
            </span>
            @for (day of week.days; track day.date) {
              <span role="gridcell" class="flex" [attr.aria-selected]="day.selected">
                <button
                  type="button"
                  class="relative w-full rounded-sm border px-0.5 py-1 text-ui focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                  [class]="cellClass(day)"
                  [tabindex]="day.date === roving() ? 0 : -1"
                  [attr.aria-label]="day.label"
                  [attr.aria-current]="day.isToday ? 'date' : null"
                  [attr.data-date]="day.date"
                  (focus)="focused.set(day.date)"
                  (click)="openDay.emit(day.date)"
                >
                  {{ day.day }}
                  @if (day.hasEntry) {
                    <span class="absolute bottom-0.5 left-1/2 h-1 w-1 -translate-x-1/2 rounded-full bg-current" aria-hidden="true" data-testid="savesphere-journal-dot"></span>
                  }
                </button>
              </span>
            }
          </div>
        }
      </div>
      <p [id]="hintId" class="text-ui-xs text-text-muted">Arrow keys move by day or week, Page Up and Page Down by month, Enter opens the day, W opens its week. A dot marks a day with an entry.</p>
    </section>
  `,
})
export class SaveSphereJournalCalendar {
  readonly view = input.required<CalendarView>();
  readonly month = input.required<YearMonth>();
  /** The open entry, for the day the grid's tab stop starts on. */
  readonly selected = input.required<JournalTarget>();

  readonly openDay = output<string>();
  readonly openWeek = output<string>();
  /** The owner or a keyboard move asks for the month `n` months away (-1 or +1 from the buttons, any from a key). */
  readonly monthStep = output<number>();

  protected readonly titleId = `savesphere-journal-calendar-title-${nextId++}`;
  protected readonly hintId = `${this.titleId}-hint`;
  protected readonly headings = WEEKDAY_HEADINGS;
  protected readonly focused = signal<string | null>(null);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  /** The one day in the tab order: the focused day while it is on the grid, else the open entry's day, else the first day of the month. */
  protected readonly roving = computed(() => {
    const dates = this.view().weeks.flatMap((week) => week.days.map((day) => day.date));
    const focused = this.focused();
    if (focused !== null && dates.includes(focused)) return focused;
    const open = this.selected().date;
    if (dates.includes(open)) return open;
    return this.view().weeks.flatMap((week) => week.days).find((day) => day.inMonth)?.date ?? dates[0]!;
  });

  protected cellClass(day: CalendarView['weeks'][number]['days'][number]): string {
    const tone = day.selected
      ? 'border-accent bg-accent text-on-accent'
      : day.isToday
        ? 'border-accent bg-panel text-text hover:bg-panel-elevated'
        : day.inSelectedWeek
          ? 'border-border bg-panel-elevated text-text'
          : `border-border bg-panel hover:bg-panel-elevated ${day.inMonth ? 'text-text' : 'text-text-muted'}`;
    return `${tone}${day.isToday ? ' font-semibold' : ''}`;
  }

  protected onKeydown(event: KeyboardEvent): void {
    const target = event.target as HTMLElement | null;
    const date = target?.getAttribute('data-date') ?? null;
    if (date === null || event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.key === 'w' || event.key === 'W') {
      event.preventDefault();
      this.openWeek.emit(weekStartOf(date));
      return;
    }
    const next = moveFocus(date, event.key);
    if (next === null) return;
    event.preventDefault();
    this.focused.set(next);
    // A day outside the drawn grid asks the page to show its month; a greyed day of a neighbouring month is already drawn and just takes the focus.
    if (!this.view().weeks.some((week) => week.days.some((day) => day.date === next))) {
      const to = yearMonthOf(next);
      const shown = this.month();
      this.monthStep.emit((to.year - shown.year) * 12 + (to.month - shown.month));
    }
    afterNextRender(() => this.host.nativeElement.querySelector<HTMLElement>(`[data-date="${next}"]`)?.focus(), { injector: this.injector });
  }
}
