import type { SaveSphereJournalEntry } from '@dude-devtools/contracts/hub';
import { isJournalPeriod, isLocalDate, journalKeyDate, journalTitle, monthGrid, shiftJournalDate, weekStartOf, type JournalPeriod } from '@dude-devtools/savesphere';

/** Pure view-model helpers of the journal (32-SS5, Milestone 1017; PD-249): route reading, the month grid, calendar keyboard movement and the labels. No Angular, no I/O: the page and the calendar are thin over these. */

export interface JournalTarget { readonly period: JournalPeriod; readonly date: string }
export interface YearMonth { readonly year: number; readonly month: number }

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'] as const;
export const WEEKDAY_HEADINGS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
export const JOURNAL_PATH = '/savesphere/journal';

/** The router commands of an entry: `/savesphere/journal/<period>/<date>`. */
export const journalLink = (period: JournalPeriod, date: string): string[] => [JOURNAL_PATH, period, date];

/**
 * The entry a route names. Without params (`/savesphere/journal`) it is today's day entry; with both it must be a real period and a real date, and the date is moved to the entry's key date (the Monday for a
 * week). Anything else is `null`: the page says the link is not an entry and offers today.
 */
export function resolveJournalRoute(periodParam: string | null, dateParam: string | null, today: string): JournalTarget | null {
  if (periodParam === null && dateParam === null) return { period: 'day', date: today };
  if (!isJournalPeriod(periodParam) || !isLocalDate(dateParam)) return null;
  const date = journalKeyDate(periodParam, dateParam);
  return isLocalDate(date) ? { period: periodParam, date } : null;
}

/** The previous (-1) or next (+1) entry of the same period, or null at the edge of the supported years. */
export function neighbour(target: JournalTarget, delta: -1 | 1): JournalTarget | null {
  try {
    return { period: target.period, date: shiftJournalDate(target.date, target.period, delta) };
  } catch {
    return null;
  }
}

/** The same moment in the other period: a day becomes the week holding it, a week becomes its Monday's day entry. */
export function withPeriod(target: JournalTarget, period: JournalPeriod): JournalTarget {
  return { period, date: journalKeyDate(period, target.date) };
}

export const entryTitle = (target: JournalTarget): string => journalTitle(target.period, target.date);

export const yearMonthOf = (date: string): YearMonth => ({ year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)) });
export const monthLabel = ({ year, month }: YearMonth): string => `${MONTH_NAMES[month - 1]} ${year}`;

/** The month a number of months away, or null when it leaves the supported years (1970 to 9999). */
export function shiftYearMonth({ year, month }: YearMonth, delta: number): YearMonth | null {
  const index = year * 12 + (month - 1) + delta;
  const next = { year: Math.floor(index / 12), month: (index % 12) + 1 };
  return next.year < 1970 || next.year > 9999 ? null : next;
}

const daysIn = ({ year, month }: YearMonth): number => new Date(Date.UTC(year, month, 0)).getUTCDate();
const pad = (n: number, width: number): string => String(n).padStart(width, '0');

/** The key a calendar keyboard command moves the focused day to, or null when the key is not a movement (or the move leaves the supported years). Arrows move a day or a week, PageUp and PageDown a month (the day of month is kept, clamped to the month's length), Home and End the Monday and Sunday of the row. */
export function moveFocus(date: string, key: string): string | null {
  try {
    switch (key) {
      case 'ArrowLeft': return shiftJournalDate(date, 'day', -1);
      case 'ArrowRight': return shiftJournalDate(date, 'day', 1);
      case 'ArrowUp': return shiftJournalDate(date, 'day', -7);
      case 'ArrowDown': return shiftJournalDate(date, 'day', 7);
      case 'Home': return weekStartOf(date);
      case 'End': return shiftJournalDate(weekStartOf(date), 'day', 6);
      case 'PageUp':
      case 'PageDown': {
        const target = shiftYearMonth(yearMonthOf(date), key === 'PageUp' ? -1 : 1);
        if (target === null) return null;
        return `${pad(target.year, 4)}-${pad(target.month, 2)}-${pad(Math.min(Number(date.slice(8, 10)), daysIn(target)), 2)}`;
      }
      default: return null;
    }
  } catch {
    return null;
  }
}

/** Splits the Hub's entries into the key dates of the day entries and of the week entries (a week's key date is its Monday). */
export function splitEntries(entries: readonly SaveSphereJournalEntry[]): { readonly days: ReadonlySet<string>; readonly weeks: ReadonlySet<string> } {
  return { days: new Set(entries.filter((e) => e.period === 'day').map((e) => e.date)), weeks: new Set(entries.filter((e) => e.period === 'week').map((e) => e.date)) };
}

export interface CalendarCell {
  readonly date: string;
  readonly day: number;
  readonly inMonth: boolean;
  readonly hasEntry: boolean;
  readonly isToday: boolean;
  /** The open entry is this day. */
  readonly selected: boolean;
  /** The open entry is the week of this row (so every day of it is tinted, with the week header marked). */
  readonly inSelectedWeek: boolean;
  /** The accessible name: the full date, then whether it is today, has an entry or is open. */
  readonly label: string;
}
export interface CalendarWeek {
  readonly weekStart: string;
  readonly weekLabel: string;
  readonly weekAriaLabel: string;
  readonly hasWeekEntry: boolean;
  readonly selected: boolean;
  readonly days: readonly CalendarCell[];
}
export interface CalendarView { readonly title: string; readonly weeks: readonly CalendarWeek[]; readonly from: string; readonly to: string }

/** The month picker's view model over the portable `monthGrid`: dots, today and selected flags and the accessible labels. `from` and `to` are the first and last day shown (the range to read entries for). */
export function calendarView(month: YearMonth, entries: readonly SaveSphereJournalEntry[], today: string, open: JournalTarget): CalendarView {
  const { days, weeks: weekDates } = splitEntries(entries);
  const grid = monthGrid(month.year, month.month, days, weekDates);
  const openWeek = open.period === 'week' ? open.date : null;
  const weeks = grid.map<CalendarWeek>((row) => {
    const selected = openWeek === row.weekStart;
    const weekNumber = Number(row.isoWeek.slice(6));
    return {
      weekStart: row.weekStart,
      weekLabel: `W${weekNumber}`,
      weekAriaLabel: `Week ${weekNumber}${row.hasWeekEntry ? ', has an entry' : ''}${selected ? ', open' : ''}`,
      hasWeekEntry: row.hasWeekEntry,
      selected,
      days: row.days.map<CalendarCell>((cell) => {
        const isToday = cell.date === today;
        const isOpen = open.period === 'day' && open.date === cell.date;
        return {
          date: cell.date,
          day: Number(cell.date.slice(8, 10)),
          inMonth: cell.inMonth,
          hasEntry: cell.hasEntry,
          isToday,
          selected: isOpen,
          inSelectedWeek: selected,
          label: `${journalTitle('day', cell.date)}${isToday ? ', today' : ''}${cell.hasEntry ? ', has an entry' : ''}${isOpen ? ', open' : ''}`,
        };
      }),
    };
  });
  return { title: monthLabel(month), weeks, from: weeks[0]!.weekStart, to: weeks[weeks.length - 1]!.days[6]!.date };
}

/** "3 years ago" or "1 year ago" for an On this day row. */
export const yearsAgoLabel = (years: number): string => (years === 1 ? '1 year ago' : `${years} years ago`);
