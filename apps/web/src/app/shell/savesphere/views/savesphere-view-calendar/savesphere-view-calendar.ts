import { Component, DestroyRef, Injector, afterNextRender, computed, effect, inject, signal, untracked } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { RouterLink } from '@angular/router';
import { validatePropertyValue } from '@dude-devtools/savesphere';
import { StatusGlyph } from '../../../../shared/components/status-glyph/status-glyph';
import { VALUE_ERROR_TEXT, type StoredValue } from '../../properties/property-values';
import { SaveSphereNotice } from '../../savesphere-notice/savesphere-notice';
import { SaveSphereKindSettings } from '../savesphere-kind-settings/savesphere-kind-settings';
import {
  CELL_ENTRIES_MAX, addDays, dayLabel, firstWeekdayOf, gridFor, gridTitle, isDay, overflowOf, placeOnDays, planDateWrite, queryRange, ruleOfDef, shiftAnchor, shortTime, todayIn, wallClockOf, weekdayNames,
  type CalendarMode, type Day, type DayEntry,
} from '../calendar-model';
import { cardCells, titleOfRow, type CardCell } from '../card-cells';
import { calendarSettingsOf, cardProperties, withCalendarSettings } from '../kind-settings';
import { pageSummary, type Row } from '../paging-model';
import { PointerDragController, type DragState } from '../pointer-drag';
import { dateRangeGroup, unscheduledGroups } from '../view-overlay';
import { SaveSphereViewsStore } from '../views.store';

interface DragPayload { readonly row: Row; readonly fromDay: Day | null }

interface Cell {
  readonly day: Day;
  readonly outside: boolean;
  readonly today: boolean;
  readonly entries: readonly DayEntry<Row>[];
  readonly shown: readonly DayEntry<Row>[];
  readonly more: number;
}

/**
 * The calendar view (32-SS5, Milestone 1012; PD-246): a month or a week grid of the items placed on the day of a date property. Navigation (previous, next, today) changes the date-range filter that is ANDed onto the
 * view's own filters for the read; the range is part of the evaluated query and is never saved into the view. An instant is placed by its LOCAL day under the property's time-zone rule (`owner`, `utc` or
 * `floating`), a calendar date by its own day, and the week starts on the locale's first weekday (Monday when the runtime cannot say). Items with no date are listed in "Unscheduled".
 *
 * An item moves to another day by dragging (pointer-based) or from the keyboard (Alt and the arrow keys move it a day or a week, "Change date" picks a day). Either is an ORDINARY PROPERTY WRITE of the date
 * property through `SaveSphereViewsStore.writeCell`, keeping the time of day of a date-time property, shown at once and put back with a sentence when it fails. A computed property is never a date source.
 * The grid is a `grid` with labelled day cells and arrow-key navigation; a day with more than three items says "+N more" and opens the whole day.
 */
@Component({
  selector: 'app-savesphere-view-calendar',
  imports: [NgTemplateOutlet, RouterLink, SaveSphereNotice, StatusGlyph, SaveSphereKindSettings],
  templateUrl: './savesphere-view-calendar.html',
  host: { class: 'flex min-h-0 flex-1 flex-col' },
})
export class SaveSphereViewCalendar {
  protected readonly store = inject(SaveSphereViewsStore);
  private readonly injector = inject(Injector);

  /** The owner's zone: the runtime's own (a spec can name another). */
  protected readonly timeZone: string | undefined = undefined;
  protected readonly firstWeekday = firstWeekdayOf();
  protected readonly anchor = signal<Day>(todayIn(new Date(), this.timeZone));
  protected readonly focusDay = signal<Day | null>(null);
  protected readonly openDay = signal<Day | null>(null);
  protected readonly changing = signal<Row | null>(null);
  protected readonly message = signal<{ readonly kind: 'info' | 'error'; readonly text: string } | null>(null);
  protected readonly drag = signal<DragState<DragPayload> | null>(null);

  private readonly settings = computed(() => calendarSettingsOf(this.store.draft().group, this.store.choices()));
  protected readonly property = computed(() => this.settings().property);
  protected readonly mode = computed<CalendarMode>(() => this.settings().mode);
  private readonly rule = computed(() => {
    const property = this.property();
    return property === null ? null : ruleOfDef(property.def);
  });
  protected readonly grid = computed(() => gridFor(this.mode(), this.anchor(), this.firstWeekday));
  protected readonly title = computed(() => gridTitle(this.grid()));
  protected readonly weekdays = weekdayNames(this.firstWeekday);
  protected readonly weekdaysLong = weekdayNames(this.firstWeekday, undefined, 'long');
  protected readonly today = computed(() => todayIn(new Date(), this.timeZone));
  private readonly cardChoices = computed(() => cardProperties(this.store.draft().visibleProperties, this.store.choices(), [this.property()?.id]));

  private readonly entries = computed(() => {
    const property = this.property();
    const rule = this.rule();
    if (property === null || rule === null) return [];
    const out: (DayEntry<Row> & { readonly day: Day })[] = [];
    // An undated item that was just given a day (still unconfirmed or confirmed this session) is placed too, so a drop from the Unscheduled list shows at once.
    const seen = new Set(this.store.page().rows.map((row) => row.item.id));
    const rows = [...this.store.page().rows, ...this.store.aux().page.rows.filter((row) => !seen.has(row.item.id))];
    for (const row of rows) {
      const wall = wallClockOf(this.store.valueOf(row, property.id), rule, this.timeZone);
      if (wall !== null) out.push({ item: row, id: row.item.id, title: titleOfRow(row), time: wall.time, day: wall.day });
    }
    return out;
  });
  protected readonly weeks = computed<Cell[][]>(() => {
    const grid = this.grid();
    const byDay = placeOnDays(this.entries(), grid.days);
    const today = this.today();
    return grid.weeks.map((week) =>
      week.map((day) => {
        const entries = byDay.get(day) ?? [];
        const showAll = grid.mode === 'week';
        return { day, outside: grid.mode === 'month' && day.slice(0, 7) !== grid.month, today: day === today, entries, shown: showAll ? entries : entries.slice(0, CELL_ENTRIES_MAX), more: showAll ? 0 : overflowOf(entries.length) };
      }),
    );
  });
  /** Items of the date property's type that have no date yet (rows that got one in this session drop out of the list). */
  protected readonly unscheduled = computed(() => {
    const property = this.property();
    if (property === null) return [];
    return this.store.aux().page.rows.filter((row) => this.store.valueOf(row, property.id) === null);
  });
  protected readonly summary = computed(() => pageSummary(this.store.page()));
  protected readonly tabDay = computed(() => {
    const grid = this.grid();
    const wanted = this.focusDay();
    if (wanted !== null && grid.days.includes(wanted)) return wanted;
    return grid.days.includes(this.today()) ? this.today() : grid.days.find((day) => day.slice(0, 7) === grid.month) ?? grid.from;
  });

  private readonly pointer = new PointerDragController<DragPayload>({
    targetAt: (x, y) => document.elementFromPoint(x, y)?.closest('[data-day]')?.getAttribute('data-day') ?? null,
    onChange: (state) => this.drag.set(state),
    onDrop: (payload, target) => {
      if (target !== null && target !== payload.fromDay) void this.moveToDay(payload.row, target);
    },
  });

  constructor() {
    // The visible range is part of the query for this read only: ANDed onto the view's own filters, never saved.
    effect(() => {
      const property = this.property();
      const rule = this.rule();
      const grid = this.grid();
      untracked(() => {
        if (property === null || rule === null) return this.store.setOverlay('calendar', null);
        const range = queryRange(grid, rule);
        this.store.setOverlay('calendar', { filters: [dateRangeGroup(property.id, range.from, range.to)], alsoVisible: [property.id], ungrouped: true });
      });
    });
    effect(() => {
      const property = this.property();
      untracked(() => this.store.setAuxOverlay('calendar', property === null ? null : { filters: unscheduledGroups(property.id, property.typeId), alsoVisible: [property.id], ungrouped: true }));
    });
    inject(DestroyRef).onDestroy(() => {
      this.pointer.abort();
      this.store.setOverlay('calendar', null);
      this.store.setAuxOverlay('calendar', null);
    });
  }

  // ---- Navigation ------------------------------------------------------------------------------------------------------------------------------

  protected step(delta: number): void {
    this.openDay.set(null);
    this.anchor.set(shiftAnchor(this.mode(), this.anchor(), delta));
  }

  protected goToday(): void {
    this.openDay.set(null);
    this.anchor.set(this.today());
    this.focusDay.set(this.today());
  }

  protected setMode(mode: CalendarMode): void {
    const property = this.property();
    if (property !== null && mode !== this.mode()) this.store.setDraft(withCalendarSettings(this.store.draft(), property.id, mode));
  }

  // ---- Reading ---------------------------------------------------------------------------------------------------------------------------------

  protected cells(row: Row): CardCell[] {
    return cardCells(this.cardChoices(), row, (r, id) => this.store.valueOf(r, id), this.store.titleOf);
  }

  protected timeOf = shortTime;
  protected rowTitle = titleOfRow;

  protected cellLabel(cell: Cell): string {
    const n = cell.entries.length;
    return `${dayLabel(cell.day)}${cell.today ? ', today' : ''}, ${n === 0 ? 'no items' : n === 1 ? '1 item' : `${n} items`}`;
  }

  protected dayText(day: Day): string {
    return String(Number(day.slice(8, 10)));
  }

  protected refusal(row: Row): string | null {
    const property = this.property();
    return property === null ? null : this.store.editRefusal(row.item, property.id);
  }

  // ---- Moving an item to a day -----------------------------------------------------------------------------------------------------------------

  /** Moves an item to a day: the date property is written (the time of day kept), optimistically, and put back with a sentence when the write fails. */
  async moveToDay(row: Row, day: Day): Promise<void> {
    const property = this.property();
    const rule = this.rule();
    if (property === null || rule === null) return;
    this.message.set(null);
    this.changing.set(null);
    const refusal = this.store.editRefusal(row.item, property.id);
    if (refusal !== null) return this.say('error', refusal);
    if (this.store.cellState(row.item.id, property.id).status === 'saving') return;
    const plan = planDateWrite({ current: this.store.valueOf(row, property.id), targetDay: day, rule, timeZone: this.timeZone });
    if (plan.kind === 'noop') return this.say('info', 'That item is already on that day.');
    if (plan.kind === 'refused') return this.say('error', VALUE_ERROR_TEXT['invalid-date']);
    const checked = validatePropertyValue({ kind: property.kind, config: property.def.config as Record<string, unknown> }, plan.value);
    if (!checked.ok) return this.say('error', VALUE_ERROR_TEXT[checked.code]);
    const failed = await this.store.beginEdit(row, property.id);
    this.store.endEdit();
    if (failed !== null) return this.say('error', failed);
    await this.store.writeCell(row.item.id, property.id, plan.value as StoredValue);
    const state = this.store.cellState(row.item.id, property.id);
    if (state.status === 'failed') {
      this.store.discardCell(row.item.id, property.id);
      return this.say('error', `The item was not moved. ${state.error ?? ''}`.trim());
    }
    this.say('info', state.outcome?.message ?? `Moved to ${dayLabel(day)}.`);
  }

  private say(kind: 'info' | 'error', text: string): void {
    this.message.set({ kind, text });
  }

  protected startChange(row: Row): void {
    this.changing.set(row);
    afterNextRender(() => document.getElementById('savesphere-calendar-change-date')?.focus(), { injector: this.injector });
  }

  protected async submitChange(input: HTMLInputElement): Promise<void> {
    const row = this.changing();
    if (row === null) return;
    if (!isDay(input.value)) return this.say('error', VALUE_ERROR_TEXT['invalid-date']);
    await this.moveToDay(row, input.value);
  }

  protected changeDefault(row: Row): string {
    const property = this.property();
    const rule = this.rule();
    const wall = property === null || rule === null ? null : wallClockOf(this.store.valueOf(row, property.id), rule, this.timeZone);
    return wall?.day ?? this.today();
  }

  // ---- Pointer and keyboard --------------------------------------------------------------------------------------------------------------------

  protected onPointerDown(event: PointerEvent, row: Row, fromDay: Day | null): void {
    if (this.refusal(row) !== null) return;
    const target = event.target as HTMLElement;
    const onHandle = target.closest('[data-drag-handle]') !== null;
    if (!onHandle && (target.closest('a, button, input') !== null || event.pointerType === 'touch')) return;
    this.pointer.begin(event, { row, fromDay });
  }

  protected isDragging(row: Row): boolean {
    return this.drag()?.payload.row.item.id === row.item.id;
  }

  protected dragStyle(row: Row): string | null {
    const state = this.drag();
    return state !== null && state.payload.row.item.id === row.item.id ? `translate(${state.dx}px, ${state.dy}px)` : null;
  }

  /** Alt and Left or Right moves the item a day, Alt and Up or Down a week. */
  protected onItemKeydown(event: KeyboardEvent, row: Row, day: Day | null): void {
    if (!event.altKey || event.ctrlKey || event.metaKey) return;
    const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : event.key === 'ArrowUp' ? -7 : event.key === 'ArrowDown' ? 7 : 0;
    if (step === 0) return;
    event.preventDefault();
    void this.moveToDay(row, addDays(day ?? this.today(), step));
  }

  protected onCellKeydown(event: KeyboardEvent, cell: Cell): void {
    if (event.target !== event.currentTarget) {
      if (event.key === 'Escape' && this.openDay() !== null) {
        this.openDay.set(null);
        this.focusCell(cell.day);
      }
      return;
    }
    const delta = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : event.key === 'ArrowUp' ? -7 : event.key === 'ArrowDown' ? 7 : 0;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (delta !== 0) {
      event.preventDefault();
      this.goToDay(addDays(cell.day, delta));
    } else if (event.key === 'PageUp' || event.key === 'PageDown') {
      event.preventDefault();
      this.goToDay(shiftAnchor(this.mode(), cell.day, event.key === 'PageUp' ? -1 : 1));
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      const week = this.grid().weeks.find((candidate) => candidate.includes(cell.day));
      if (week !== undefined) this.goToDay(event.key === 'Home' ? (week[0] as Day) : (week[6] as Day));
    } else if (event.key === 'Escape') {
      this.openDay.set(null);
    }
  }

  private goToDay(day: Day): void {
    if (!this.grid().days.includes(day)) this.anchor.set(day);
    this.focusDay.set(day);
    this.focusCell(day);
  }

  private focusCell(day: Day): void {
    afterNextRender(() => Array.from(document.querySelectorAll<HTMLElement>('[data-day]')).find((cell) => cell.dataset['day'] === day && cell.getAttribute('role') === 'gridcell')?.focus(), { injector: this.injector });
  }

  protected toggleDay(day: Day): void {
    this.openDay.set(this.openDay() === day ? null : day);
  }
}
