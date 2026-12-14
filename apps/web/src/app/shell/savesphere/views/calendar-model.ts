import type { SaveSpherePropertyDef } from '@dude-devtools/contracts/hub';

/**
 * The pure rules of the calendar view (32-SS5, Milestone 1012; PD-246): civil-day arithmetic that never touches the clock's time zone (a day is `YYYY-MM-DD` and is added to in UTC, so a daylight saving change can
 * neither skip nor repeat a day), the month and week grids with the locale's first weekday, which local day a stored date or instant falls on under the property's time-zone rule (`owner`, `utc` or `floating`,
 * PD-244), the date-range filter a visible grid needs (widened by a day when an instant's UTC day may differ from its local day), the placement of items on days, and the write that moves an item to another day
 * while keeping its time of day. The owner zone is an `Intl` zone name (the runtime's own when absent), so DST edge cases are tested against a fixed zone. No signal, no Hub, no clock: every function that needs "now"
 * is given it.
 */

export type Day = string;
export type CalendarMode = 'month' | 'week';
export type DateZoneRule = 'owner' | 'utc' | 'floating';

const DAY_MS = 86_400_000;
const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export const isDay = (value: unknown): value is Day => {
  if (typeof value !== 'string') return false;
  const match = DAY_PATTERN.exec(value);
  if (match === null) return false;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);
};

const parseDay = (day: Day): number => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
const formatDay = (ms: number): Day => new Date(ms).toISOString().slice(0, 10);
const pad = (n: number, width = 2): string => String(n).padStart(width, '0');

export const daysInMonth = (year: number, month: number): number => new Date(Date.UTC(year, month, 0)).getUTCDate();

/** `day` plus `n` civil days (n may be negative). */
export const addDays = (day: Day, n: number): Day => formatDay(parseDay(day) + n * DAY_MS);

/** The whole days from `a` to `b` (negative when `b` is earlier). */
export const daysBetween = (a: Day, b: Day): number => Math.round((parseDay(b) - parseDay(a)) / DAY_MS);

/** 0 is Sunday. */
export const weekdayOf = (day: Day): number => new Date(parseDay(day)).getUTCDay();

/** `day` plus `n` months; a day that does not exist in the target month (31 January plus one month) becomes that month's last day. */
export function addMonths(day: Day, n: number): Day {
  const index = Number(day.slice(0, 4)) * 12 + (Number(day.slice(5, 7)) - 1) + n;
  const year = Math.floor(index / 12);
  const month = (index % 12 + 12) % 12 + 1;
  return `${pad(year, 4)}-${pad(month)}-${pad(Math.min(Number(day.slice(8, 10)), daysInMonth(year, month)))}`;
}

export const startOfMonth = (day: Day): Day => `${day.slice(0, 7)}-01`;
export const endOfMonth = (day: Day): Day => `${day.slice(0, 7)}-${pad(daysInMonth(Number(day.slice(0, 4)), Number(day.slice(5, 7))))}`;

/** The first day of the week that holds `day`; `firstWeekday` is 0 for Sunday to 6 for Saturday. */
export const startOfWeek = (day: Day, firstWeekday: number): Day => addDays(day, -((weekdayOf(day) - firstWeekday + 7) % 7));

/** The first weekday of the locale as 0 (Sunday) to 6, from `Intl.Locale`'s week info; Monday when the runtime cannot say. */
export function firstWeekdayOf(locale?: string): number {
  try {
    const loc = new Intl.Locale(locale ?? (typeof navigator === 'undefined' ? 'en' : navigator.language)) as Intl.Locale & { getWeekInfo?: () => { firstDay?: number }; weekInfo?: { firstDay?: number } };
    const info = typeof loc.getWeekInfo === 'function' ? loc.getWeekInfo() : loc.weekInfo;
    const first = info?.firstDay;
    return typeof first === 'number' && Number.isInteger(first) && first >= 1 && first <= 7 ? first % 7 : 1;
  } catch {
    return 1;
  }
}

// ---- Grids -----------------------------------------------------------------------------------------------------------------------------------------

export interface CalendarGrid {
  readonly mode: CalendarMode;
  readonly anchor: Day;
  readonly weeks: readonly (readonly Day[])[];
  readonly days: readonly Day[];
  readonly from: Day;
  readonly to: Day;
  /** The month the anchor is in (`YYYY-MM`), so a month grid can dim the days of its neighbours. */
  readonly month: string;
}

/** The visible days: a month grid is whole weeks (four to six) that cover the month; a week grid is one week. */
export function gridFor(mode: CalendarMode, anchor: Day, firstWeekday: number): CalendarGrid {
  let start: Day;
  let count: number;
  if (mode === 'week') {
    start = startOfWeek(anchor, firstWeekday);
    count = 7;
  } else {
    const first = startOfMonth(anchor);
    start = startOfWeek(first, firstWeekday);
    count = Math.ceil((daysBetween(start, first) + daysBetween(first, endOfMonth(anchor)) + 1) / 7) * 7;
  }
  const days = Array.from({ length: count }, (_, i) => addDays(start, i));
  const weeks = Array.from({ length: count / 7 }, (_, w) => days.slice(w * 7, w * 7 + 7));
  return { mode, anchor, weeks, days, from: days[0] as Day, to: days[count - 1] as Day, month: anchor.slice(0, 7) };
}

/** Previous (-1) or next (+1) page of the grid: a week, or a month (clamped to the month's end). */
export const shiftAnchor = (mode: CalendarMode, anchor: Day, delta: number): Day => (mode === 'week' ? addDays(anchor, 7 * delta) : addMonths(anchor, delta));

/** Weekday names for the header row, starting at `firstWeekday`. */
export function weekdayNames(firstWeekday: number, locale?: string, style: 'short' | 'long' = 'short'): string[] {
  const format = new Intl.DateTimeFormat(locale, { weekday: style, timeZone: 'UTC' });
  // 2023-01-01 was a Sunday.
  return Array.from({ length: 7 }, (_, i) => format.format(new Date(Date.UTC(2023, 0, 1 + ((firstWeekday + i) % 7), 12))));
}

export function dayLabel(day: Day, locale?: string, style: 'full' | 'short' = 'full'): string {
  const options: Intl.DateTimeFormatOptions = style === 'full' ? { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' } : { month: 'short', day: 'numeric', timeZone: 'UTC' };
  return new Intl.DateTimeFormat(locale, options).format(new Date(parseDay(day) + DAY_MS / 2));
}

export function gridTitle(grid: CalendarGrid, locale?: string): string {
  if (grid.mode === 'month') return new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(parseDay(grid.anchor) + DAY_MS / 2));
  return `${dayLabel(grid.from, locale, 'short')} to ${new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(parseDay(grid.to) + DAY_MS / 2))}`;
}

// ---- Zones: which local day an instant falls on ----------------------------------------------------------------------------------------------------

export interface DateRule { readonly includeTime: boolean; readonly timeZone: DateZoneRule }

/** The date rule of a date property's definition (what the property editor reads: `includeTime`, and `owner` unless the property says `utc` or `floating`). */
export function ruleOfDef(def: Pick<SaveSpherePropertyDef, 'config'>): DateRule {
  const config = def.config as { includeTime?: unknown; timeZone?: unknown };
  return { includeTime: config.includeTime === true, timeZone: config.timeZone === 'utc' || config.timeZone === 'floating' ? config.timeZone : 'owner' };
}

export interface WallClock { readonly day: Day; /** `HH:mm:ss.SSS`, or null for a calendar date with no time. */ readonly time: string | null }

const formatters = new Map<string, Intl.DateTimeFormat>();
function zoneFormatter(timeZone: string | undefined): Intl.DateTimeFormat {
  const key = timeZone ?? '';
  let format = formatters.get(key);
  if (format === undefined) {
    format = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    formatters.set(key, format);
  }
  return format;
}

/** The wall-clock fields of an instant in the zone, as the UTC milliseconds of the same fields (so the difference from the instant is the zone's offset). */
function wallMs(ms: number, timeZone: string | undefined): number {
  const parts: Record<string, number> = {};
  for (const part of zoneFormatter(timeZone).formatToParts(new Date(ms))) if (part.type !== 'literal') parts[part.type] = Number(part.value);
  return Date.UTC(parts['year'] as number, (parts['month'] as number) - 1, parts['day'] as number, parts['hour'] as number, parts['minute'] as number, parts['second'] as number) + (((ms % 1000) + 1000) % 1000);
}

const offsetAt = (ms: number, timeZone: string | undefined): number => wallMs(ms, timeZone) - ms;

const timeOf = (ms: number): string => `${pad(new Date(ms).getUTCHours())}:${pad(new Date(ms).getUTCMinutes())}:${pad(new Date(ms).getUTCSeconds())}.${pad(new Date(ms).getUTCMilliseconds(), 3)}`;

const INSTANT = /^\d{4}-\d{2}-\d{2}T/;

/**
 * The day and time a stored date value is on: a calendar date is its own day with no time; an instant is read in the owner's zone for the `owner` rule and as its stored UTC fields for `utc` and `floating`.
 * Null for a value that is not a date.
 */
export function wallClockOf(value: unknown, rule: DateRule, timeZone?: string): WallClock | null {
  if (typeof value !== 'string') return null;
  if (isDay(value)) return { day: value, time: null };
  if (!INSTANT.test(value)) return null;
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return null;
  if (rule.timeZone === 'owner') {
    const wall = wallMs(ms, timeZone);
    return { day: formatDay(wall), time: timeOf(wall) };
  }
  return { day: formatDay(ms), time: timeOf(ms) };
}

/**
 * The instant at which a zone's wall clock reads `day` and `time`. A time that happens twice (the clock went back) is its first occurrence; a time that never happens (the clock jumped forward) is read with the
 * offset from before the jump, so it lands the same distance after the jump (02:30 becomes 03:30).
 */
export function instantAt(day: Day, time: string, rule: DateRule, timeZone?: string): string {
  if (rule.timeZone !== 'owner') return `${day}T${time}Z`;
  const [hh, mm, rest] = time.split(':');
  const [ss, sss] = (rest ?? '0').split('.');
  const wall = Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)), Number(hh), Number(mm), Number(ss ?? 0), Number((sss ?? '0').padEnd(3, '0')));
  const before = offsetAt(wall - DAY_MS, timeZone);
  const after = offsetAt(wall + DAY_MS, timeZone);
  const valid = [...new Set([before, after])].map((offset) => wall - offset).filter((candidate) => offsetAt(candidate, timeZone) === wall - candidate);
  return new Date(valid.length > 0 ? Math.min(...valid) : wall - before).toISOString();
}

/** Today's day in the owner's zone. */
export const todayIn = (now: Date, timeZone?: string): Day => formatDay(wallMs(now.getTime(), timeZone));

// ---- The range a grid needs, and where items go -----------------------------------------------------------------------------------------------------

/**
 * The inclusive day range the query asks for. The Hub compares the UTC day of an instant, so an instant read in the owner's zone may sit a day outside the grid in UTC while on the grid locally: the range
 * widens by one day each side then (`placeOnDays` drops what is not actually on a visible local day).
 */
export function queryRange(grid: Pick<CalendarGrid, 'from' | 'to'>, rule: DateRule): { readonly from: Day; readonly to: Day } {
  const widen = rule.includeTime && rule.timeZone === 'owner';
  return widen ? { from: addDays(grid.from, -1), to: addDays(grid.to, 1) } : { from: grid.from, to: grid.to };
}

export interface DayEntry<T> { readonly item: T; readonly id: string; readonly title: string; readonly time: string | null }

/** The entries of each visible day, all-day first and then by time, then title, then id; an entry on a day outside the grid is dropped. */
export function placeOnDays<T>(entries: readonly (DayEntry<T> & { readonly day: Day })[], visible: readonly Day[]): Map<Day, DayEntry<T>[]> {
  const out = new Map<Day, DayEntry<T>[]>(visible.map((day) => [day, []]));
  for (const entry of entries) out.get(entry.day)?.push(entry);
  const key = (e: DayEntry<unknown>): string => e.time ?? '';
  for (const list of out.values()) list.sort((a, b) => (a.time === null ? 0 : 1) - (b.time === null ? 0 : 1) || key(a).localeCompare(key(b)) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
  return out;
}

/** How many entries a month cell draws before "+N more". */
export const CELL_ENTRIES_MAX = 3;

export const overflowOf = (count: number, max = CELL_ENTRIES_MAX): number => Math.max(0, count - max);

// ---- Writing a date --------------------------------------------------------------------------------------------------------------------------------

export type DateWritePlan = { readonly kind: 'noop' } | { readonly kind: 'write'; readonly value: string } | { readonly kind: 'refused'; readonly reason: 'invalid-day' };

/**
 * The value to write to move an item to `targetDay`: a calendar-date property takes the day; a property with a time keeps the time of day it had (in the owner's zone for `owner`, as stored for `utc` and
 * `floating`) and takes the day, and an item with no date yet, or a calendar date in a property that now has a time, goes to the start of the day (midnight in that zone). Dropping on the day it is already on is a no-op.
 */
export function planDateWrite(input: { readonly current: unknown; readonly targetDay: string; readonly rule: DateRule; readonly timeZone?: string }): DateWritePlan {
  const { current, targetDay, rule, timeZone } = input;
  if (!isDay(targetDay)) return { kind: 'refused', reason: 'invalid-day' };
  const wall = wallClockOf(current, rule, timeZone);
  if (wall !== null && wall.day === targetDay) return { kind: 'noop' };
  if (!rule.includeTime) return { kind: 'write', value: targetDay };
  return { kind: 'write', value: instantAt(targetDay, wall?.time ?? '00:00:00.000', rule, timeZone) };
}

/** The time to show beside an entry (`HH:mm`), or null for a calendar date. */
export const shortTime = (time: string | null): string | null => (time === null ? null : time.slice(0, 5));
