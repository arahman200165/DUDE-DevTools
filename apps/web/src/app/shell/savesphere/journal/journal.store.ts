import { Injectable, computed, inject, signal } from '@angular/core';
import type { SaveSphereItem, SaveSphereJournalEntry, SaveSphereJournalOnThisDayEntry } from '@dude-devtools/contracts/hub';
import { applyJournalTemplate, localDateOf, type JournalPeriod } from '@dude-devtools/savesphere';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { mapTasksError } from '../tasks/tasks-errors';
import { calendarView, neighbour, withPeriod, yearMonthOf, shiftYearMonth, type CalendarView, type JournalTarget, type YearMonth } from './journal-model';
import { JOURNAL_ENVIRONMENT, JOURNAL_TEMPLATE_APPLIER, SAVESPHERE_JOURNAL_PORT } from './journal.token';

export type JournalStatus = 'idle' | 'opening' | 'ready' | 'error';
export interface JournalNotice { readonly kind: 'info' | 'error'; readonly text: string }

export const TEMPLATE_NOT_WRITTEN = 'The journal template could not be written into this entry. The entry is still yours to write in, or paste the template in yourself.';
/** How many years back "On this day" looks. */
export const ON_THIS_DAY_YEARS = 20;

/**
 * The journal (32-SS5, Milestone 1017; PD-249): opens or creates the entry of a day or an ISO week through the journal port (the Hub makes the entry, whose id is deterministic, so opening today twice answers the same
 * item), keeps the month picker's entries and the "On this day" list, and writes the type's body template into a fresh entry. The date is always the owner's local date: the browser's zone is where the owner's clock
 * is. The template is applied ONLY while online, and only once per entry per page load (remembered in memory); the lazy writer re-checks, right before writing, that the synced body is still empty, because two
 * offline replicas that each applied it would duplicate it when Yjs merges. Nothing is ever added to a body any other way. Provided in root but only injected by lazy components: nothing is read at start-up.
 */
@Injectable({ providedIn: 'root' })
export class SaveSphereJournalStore {
  private readonly port = inject(SAVESPHERE_JOURNAL_PORT);
  private readonly env = inject(JOURNAL_ENVIRONMENT);
  private readonly applier = inject(JOURNAL_TEMPLATE_APPLIER);

  readonly available = this.port.available;

  private readonly statusState = signal<JournalStatus>('idle');
  private readonly errorState = signal<SaveSphereError | null>(null);
  private readonly targetState = signal<JournalTarget | null>(null);
  private readonly entryState = signal<SaveSphereItem | null>(null);
  private readonly noticeState = signal<JournalNotice | null>(null);
  private readonly monthState = signal<YearMonth>(yearMonthOf(this.today()));
  private readonly entriesState = signal<ReadonlyMap<string, SaveSphereJournalEntry>>(new Map());
  private readonly onThisDayState = signal<readonly SaveSphereJournalOnThisDayEntry[]>([]);
  private request = 0;
  private readonly templateTried = new Set<string>();
  private readonly monthsLoaded = new Set<string>();

  readonly status = this.statusState.asReadonly();
  readonly error = this.errorState.asReadonly();
  /** The entry being shown: its period and key date (the Monday for a week). */
  readonly target = this.targetState.asReadonly();
  /** The Hub item of the open entry; null until it has been opened (and the template step is over). */
  readonly entry = this.entryState.asReadonly();
  readonly notice = this.noticeState.asReadonly();
  readonly month = this.monthState.asReadonly();
  readonly onThisDay = this.onThisDayState.asReadonly();
  readonly entries = computed<readonly SaveSphereJournalEntry[]>(() => [...this.entriesState().values()]);

  /** The owner's local date now. */
  today(): string {
    return localDateOf(this.env.now().toISOString(), this.env.timeZone);
  }

  /** The month picker for the shown month, with dots, today and the open entry. */
  readonly calendar = computed<CalendarView | null>(() => {
    const target = this.targetState();
    return calendarView(this.monthState(), this.entries(), this.today(), target ?? { period: 'day', date: this.today() });
  });

  /** Opens or creates today's day entry. Idempotent: the same entry every time. */
  openToday(): Promise<void> {
    return this.open('day', this.today());
  }

  async open(period: JournalPeriod, date: string): Promise<void> {
    const request = ++this.request;
    const target: JournalTarget = { period, date };
    this.targetState.set(target);
    this.statusState.set('opening');
    this.errorState.set(null);
    this.noticeState.set(null);
    this.entryState.set(null);
    try {
      const opened = await this.port.open(period, date);
      if (request !== this.request) return;
      const key: JournalTarget = { period: opened.period, date: opened.localDate };
      this.targetState.set(key);
      this.showMonthOf(key.date);
      this.remember({ id: opened.item.id, date: opened.localDate, period: opened.period });
      if (opened.template !== null && !this.templateTried.has(opened.item.id)) {
        this.templateTried.add(opened.item.id);
        if (this.env.online()) {
          const result = await this.applier.apply(opened.item.id, applyJournalTemplate(opened.template, { date: opened.localDate, period: opened.period }));
          if (request !== this.request) return;
          if (result === 'failed') this.noticeState.set({ kind: 'error', text: TEMPLATE_NOT_WRITTEN });
        }
      }
      this.entryState.set(opened.item);
      this.statusState.set('ready');
      void this.loadMonth();
    } catch (error) {
      if (request !== this.request) return;
      this.errorState.set(mapTasksError(error));
      this.statusState.set('error');
    }
  }

  /** Reads the open entry again (after an error). */
  retry(): Promise<void> {
    const target = this.targetState();
    return target === null ? this.openToday() : this.open(target.period, target.date);
  }

  previous(): JournalTarget | null {
    const target = this.targetState();
    return target === null ? null : neighbour(target, -1);
  }

  next(): JournalTarget | null {
    const target = this.targetState();
    return target === null ? null : neighbour(target, 1);
  }

  /** The target the day/week toggle moves to. */
  otherPeriod(period: JournalPeriod): JournalTarget | null {
    const target = this.targetState();
    return target === null || target.period === period ? null : withPeriod(target, period);
  }

  /** Moves the month picker by `delta` months (no entry is opened) and reads that month's dots. */
  async shiftMonth(delta: number): Promise<void> {
    const next = shiftYearMonth(this.monthState(), delta);
    if (next === null) return;
    this.monthState.set(next);
    await this.loadMonth();
  }

  /** Reads the entries the shown month's grid covers, once per month. A failure leaves the dots out and the page usable. */
  async loadMonth(force = false): Promise<void> {
    const month = this.monthState();
    const key = `${month.year}-${month.month}`;
    if (!force && this.monthsLoaded.has(key)) return;
    const view = this.calendar();
    if (view === null) return;
    this.monthsLoaded.add(key);
    try {
      const found = await this.port.entries(view.from, view.to);
      this.entriesState.update((current) => new Map([...current, ...found.map((entry) => [entry.id, entry] as const)]));
    } catch {
      this.monthsLoaded.delete(key);
    }
  }

  /** The day entries of earlier years on today's month and day. A failure leaves the list empty. */
  async loadOnThisDay(): Promise<void> {
    try {
      this.onThisDayState.set(await this.port.onThisDay(this.today(), ON_THIS_DAY_YEARS));
    } catch {
      this.onThisDayState.set([]);
    }
  }

  dismissNotice(): void {
    this.noticeState.set(null);
  }

  private remember(entry: SaveSphereJournalEntry): void {
    this.entriesState.update((current) => new Map(current).set(entry.id, entry));
  }

  private showMonthOf(date: string): void {
    const month = yearMonthOf(date);
    const shown = this.monthState();
    if (month.year !== shown.year || month.month !== shown.month) this.monthState.set(month);
  }
}
