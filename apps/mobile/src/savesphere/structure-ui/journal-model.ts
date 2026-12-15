import { isJournalPeriod, isLocalDate, journalKeyDate, journalTitle, monthGrid, shiftJournalDate } from '@dude-devtools/savesphere/journal';
import type { JournalPeriod } from '@dude-devtools/savesphere/journal';

/** Pure view-models of the Android journal screen (32-SS5, Milestone 1021; PD-249): the open entry, previous and next, the month picker with entry dots, and the On this day labels. No React, no replica. */

export interface JournalTarget { readonly period: JournalPeriod; readonly date: string }
export interface YearMonth { readonly year: number; readonly month: number }
export interface JournalEntryRef { readonly id: string; readonly date: string; readonly period: 'day' | 'week' }

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'] as const;
export const WEEKDAY_HEADINGS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

/** The entry a route names: no parameters is today's day entry; with both they must be a real period and a real date (a week moves to its Monday). Anything else is null. */
export function resolveTarget(periodParam: unknown, dateParam: unknown, today: string): JournalTarget | null {
  const first = (value: unknown): unknown => (Array.isArray(value) ? value[0] : value);
  const period = first(periodParam);
  const date = first(dateParam);
  if (period === undefined && date === undefined) return { period: 'day', date: today };
  if (!isJournalPeriod(period) || !isLocalDate(date)) return null;
  const keyDate = journalKeyDate(period, date);
  return isLocalDate(keyDate) ? { period, date: keyDate } : null;
}

/** The previous (-1) or next (+1) entry of the same period, or null at the edge of the supported years. */
export function neighbour(target: JournalTarget, delta: -1 | 1): JournalTarget | null {
  try { return { period: target.period, date: shiftJournalDate(target.date, target.period, delta) }; } catch { return null; }
}

/** The same moment in the other period: a day becomes the week holding it, a week becomes its Monday's day. */
export const withPeriod = (target: JournalTarget, period: JournalPeriod): JournalTarget => ({ period, date: journalKeyDate(period, target.date) });

export const entryTitle = (target: JournalTarget): string => journalTitle(target.period, target.date);

export const yearMonthOf = (date: string): YearMonth => ({ year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)) });
export const monthLabel = ({ year, month }: YearMonth): string => `${MONTH_NAMES[month - 1]} ${year}`;

/** The month a number of months away, or null when it leaves the supported years (1970 to 9999). */
export function shiftYearMonth({ year, month }: YearMonth, delta: number): YearMonth | null {
  const index = year * 12 + (month - 1) + delta;
  const next = { year: Math.floor(index / 12), month: (index % 12) + 1 };
  return next.year < 1970 || next.year > 9999 ? null : next;
}

/** The entry of the open target, if the device holds one. */
export function entryFor(entries: readonly JournalEntryRef[], target: JournalTarget): JournalEntryRef | null {
  return entries.find(entry => entry.period === target.period && entry.date === target.date) ?? null;
}

export interface CalendarCell {
  readonly date: string;
  readonly day: number;
  readonly inMonth: boolean;
  readonly hasEntry: boolean;
  readonly isToday: boolean;
  readonly selected: boolean;
  /** The accessible name: the full date, then today, has an entry, open (never colour alone). */
  readonly label: string;
}
export interface CalendarWeek { readonly weekStart: string; readonly weekLabel: string; readonly hasWeekEntry: boolean; readonly selected: boolean; readonly days: readonly CalendarCell[] }
export interface CalendarView { readonly title: string; readonly weeks: readonly CalendarWeek[]; readonly from: string; readonly to: string }

/** The month picker over the portable `monthGrid`: entry dots, today and selected flags and the labels. `from` and `to` are the first and last day shown (the range to read entries for). */
export function calendarView(month: YearMonth, entries: readonly JournalEntryRef[], today: string, open: JournalTarget): CalendarView {
  const days = new Set(entries.filter(entry => entry.period === 'day').map(entry => entry.date));
  const weekDates = new Set(entries.filter(entry => entry.period === 'week').map(entry => entry.date));
  const grid = monthGrid(month.year, month.month, days, weekDates);
  const weeks = grid.map<CalendarWeek>(row => ({
    weekStart: row.weekStart,
    weekLabel: `Week ${Number(row.isoWeek.slice(6))}${row.hasWeekEntry ? ', has an entry' : ''}${open.period === 'week' && open.date === row.weekStart ? ', open' : ''}`,
    hasWeekEntry: row.hasWeekEntry,
    selected: open.period === 'week' && open.date === row.weekStart,
    days: row.days.map<CalendarCell>(cell => {
      const isToday = cell.date === today;
      const isOpen = open.period === 'day' && open.date === cell.date;
      return { date: cell.date, day: Number(cell.date.slice(8, 10)), inMonth: cell.inMonth, hasEntry: cell.hasEntry, isToday, selected: isOpen, label: `${journalTitle('day', cell.date)}${isToday ? ', today' : ''}${cell.hasEntry ? ', has an entry' : ''}${isOpen ? ', open' : ''}` };
    }),
  }));
  return { title: monthLabel(month), weeks, from: weeks[0]!.weekStart, to: weeks[weeks.length - 1]!.days[6]!.date };
}

export const yearsAgoLabel = (years: number): string => (years === 1 ? '1 year ago' : `${years} years ago`);

/** What the primary button says for the open target: opening an entry the device holds, or creating it (it is created on this device and synced later). */
export const openLabel = (target: JournalTarget, exists: boolean): string => `${exists ? 'Open' : 'Create'} ${target.period === 'week' ? 'this week' : 'this day'}'s entry`;
