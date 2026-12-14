import { defaultLocalDateOf, instantToZonedWall, zonedDateTimeToInstant } from './task.js';

/**
 * Recurrence (32-SS5, Milestone 1016, PD-248): an in-house RFC 5545 subset, no `rrule` library, no host global but `Intl`. A rule is stored as a compact string (`FREQ=WEEKLY;BYDAY=MO,WE;INTERVAL=2;COUNT=5`) in the
 * `builtin:task:recurrence` text property; `parseRecurrence` and `formatRecurrence` convert it, never throw, and refuse anything outside the subset with a typed error code.
 *
 * Rules of the engine (they are the contract, the Hub, the Agent replica and Android all run this code):
 * - A recurring task is ONE item. The next occurrence is computed when the task is completed or skipped, never pre-generated. `nextOccurrence` returns the FIRST occurrence STRICTLY AFTER the due that was satisfied
 *   (use this on complete); `nextOccurrenceAfter` skips every slot not strictly after `now` (use it for "skip" and for catching up a long-overdue task). A slot counts toward COUNT whether it was done or skipped.
 * - `count` is the total number of occurrences INCLUDING the first; `occurrencesSoFar` (default 1: the due being satisfied is the first) is how many have happened. `until` is an inclusive date (the local date of a
 *   date-time due). Exhaustion returns `null`: the task is then done for good.
 * - Weeks start on Monday. A weekly rule moves through the days of `byDay` of the current week, then `interval` weeks on. A monthly rule is a day of the month or "the Nth (or last) weekday"; a month with fewer days
 *   CLAMPS a day-of-month to its last day (the 31st is Feb 28 or 29, Apr 30), and an explicit day-of-month does not drift (31 stays 31 in the next 31-day month). A yearly rule on Feb 29 is Feb 28 in a non-leap year
 *   and Feb 29 again in a leap year. A rule with no explicit day (`monthly`, `yearly`) takes it from the due it is computed from, so it can drift after a clamp: call `anchorRecurrence` once when the rule is
 *   written (`parseRecurrencePhrase` does when given an anchor date) to pin the day.
 * - "After completion" mode ignores the old due: the next one is the local date of the completion plus the interval, at the due's wall-clock time. It may therefore fall before an old, not yet reached due.
 * - A date-time due keeps its WALL-CLOCK time in its IANA zone across DST: the next occurrence is the same wall time on the new date. A wall time in a DST gap (it does not exist) moves FORWARD by the gap (02:30 on
 *   the spring-forward day is 03:30 local); a wall time in an overlap (it occurs twice) is the FIRST, earlier instant. That is `zonedDateTimeToInstant` (`zonedWallToInstant`). The returned `time` is the intended wall
 *   time; when the caller stores only the instant, a series started inside a gap re-derives its wall time from the shifted instant (it drifts by the gap once, which only a gap-time series ever meets).
 */

export const RECURRENCE_FREQUENCIES = ['daily', 'weekly', 'monthly', 'yearly'] as const;
export type RecurrenceFrequency = (typeof RECURRENCE_FREQUENCIES)[number];
export const RECURRENCE_MODES = ['fixed', 'after-completion'] as const;
export type RecurrenceMode = (typeof RECURRENCE_MODES)[number];
/** Monday first, the order of a week here and of `BYDAY` in the serialized form. */
export const WEEKDAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const;
export type Weekday = (typeof WEEKDAYS)[number];
export type MonthlyPosition = 1 | 2 | 3 | 4 | -1;

export type MonthlyRule = { dayOfMonth: number } | { position: MonthlyPosition; weekday: Weekday };

export interface RecurrenceRule {
  freq: RecurrenceFrequency;
  /** 1 to 999. */
  interval: number;
  /** Weekly only: the days of the week (unique, in week order once normalized). */
  byDay?: Weekday[];
  /** Monthly only: the day of the month (1 to 31) or a position and a weekday. */
  monthly?: MonthlyRule;
  /** Yearly only: the month (1 to 12) and day; Feb 29 is allowed. */
  yearly?: { month: number; day: number };
  /** Total occurrences including the first, 1 to `RECURRENCE_COUNT_MAX`. */
  count?: number;
  /** Inclusive last date, `YYYY-MM-DD`. Not together with `count`. */
  until?: string;
  mode: RecurrenceMode;
}

export const RECURRENCE_INTERVAL_MAX = 999;
export const RECURRENCE_COUNT_MAX = 10_000;
export const RECURRENCE_TEXT_MAX_LENGTH = 200;

export const RECURRENCE_ERROR_CODES = ['empty', 'too-long', 'syntax', 'duplicate-key', 'unknown-key', 'freq', 'interval', 'byday', 'bymonthday', 'bymonth', 'count', 'until', 'count-and-until', 'mode', 'conflict'] as const;
export type RecurrenceErrorCode = (typeof RECURRENCE_ERROR_CODES)[number];
export type RecurrenceParseResult = { ok: true; rule: RecurrenceRule } | { ok: false; code: RecurrenceErrorCode };

/** The property id of the recurrence rule of a task, and its seed (text, at most 200 characters). The same definition is the last task row of `BUILTIN_PROPERTY_DEFS` (the Hub seeds and announces it with the others) and the Hub calls `validateRecurrenceValue` on every write. */
export const RECURRENCE_PROPERTY_ID = 'builtin:task:recurrence';
export const RECURRENCE_PROPERTY_SEED = { id: RECURRENCE_PROPERTY_ID, typeId: 'builtin:task', name: 'Recurrence', kind: 'text' as const, config: {}, position: 7 };

// ---- Integer calendar arithmetic ---------------------------------------------------------------------------------------------------------------------

interface Civil { y: number; m: number; d: number }

const isLeap = (y: number): boolean => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const daysInMonth = (y: number, m: number): number => (m === 2 ? (isLeap(y) ? 29 : 28) : m === 4 || m === 6 || m === 9 || m === 11 ? 30 : 31);

/** Days since 1970-01-01 of a proleptic Gregorian date (Howard Hinnant's days_from_civil). */
function daysFromCivil(y: number, m: number, d: number): number {
  const yy = m <= 2 ? y - 1 : y;
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function civilFromDays(z0: number): Civil {
  const z = z0 + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp + (mp < 10 ? 3 : -9);
  return { y: yoe + era * 400 + (m <= 2 ? 1 : 0), m, d };
}

/** 0 = Monday ... 6 = Sunday (1970-01-01 was a Thursday). */
const weekdayIndexOfDays = (days: number): number => (((days % 7) + 7) % 7 + 3) % 7;

const pad = (n: number, width: number): string => String(n).padStart(width, '0');
const formatCivil = (c: Civil): string => `${pad(c.y, 4)}-${pad(c.m, 2)}-${pad(c.d, 2)}`;

function parseCivil(text: string): Civil | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (m === null) return null;
  const c = { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
  return c.y >= 1 && c.m >= 1 && c.m <= 12 && c.d >= 1 && c.d <= daysInMonth(c.y, c.m) ? c : null;
}

/** Adds months, clamping the day to the target month's last day. `null` past year 9999 or before year 1. */
function addMonthsClamped(c: Civil, months: number, day: number = c.d): Civil | null {
  const idx = c.y * 12 + (c.m - 1) + months;
  const y = Math.floor(idx / 12);
  const m = idx - y * 12 + 1;
  if (y < 1 || y > 9999) return null;
  return { y, m, d: Math.min(day, daysInMonth(y, m)) };
}

function addDaysCivil(c: Civil, days: number): Civil | null {
  const r = civilFromDays(daysFromCivil(c.y, c.m, c.d) + days);
  return r.y >= 1 && r.y <= 9999 ? r : null;
}

function nthWeekdayDay(y: number, m: number, position: MonthlyPosition, weekdayIdx: number): number {
  if (position > 0) {
    const first = weekdayIndexOfDays(daysFromCivil(y, m, 1));
    return 1 + ((weekdayIdx - first + 7) % 7) + (position - 1) * 7;
  }
  const dim = daysInMonth(y, m);
  const last = weekdayIndexOfDays(daysFromCivil(y, m, dim));
  return dim - ((last - weekdayIdx + 7) % 7);
}

// ---- Validation, parse and format --------------------------------------------------------------------------------------------------------------------

const isWeekday = (v: unknown): v is Weekday => typeof v === 'string' && (WEEKDAYS as readonly string[]).includes(v);
const isInt = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const POSITIONS: readonly number[] = [1, 2, 3, 4, -1];

/** Structural check of a rule value: the error code of the first problem, or `null`. */
function ruleError(rule: unknown): RecurrenceErrorCode | null {
  if (typeof rule !== 'object' || rule === null) return 'syntax';
  const r = rule as Partial<RecurrenceRule>;
  if (!(RECURRENCE_FREQUENCIES as readonly unknown[]).includes(r.freq)) return 'freq';
  if (!isInt(r.interval, 1, RECURRENCE_INTERVAL_MAX)) return 'interval';
  if (!(RECURRENCE_MODES as readonly unknown[]).includes(r.mode)) return 'mode';
  if (r.count !== undefined && !isInt(r.count, 1, RECURRENCE_COUNT_MAX)) return 'count';
  if (r.until !== undefined && (typeof r.until !== 'string' || parseCivil(r.until) === null)) return 'until';
  if (r.count !== undefined && r.until !== undefined) return 'count-and-until';
  if (r.byDay !== undefined) {
    if (r.freq !== 'weekly' || r.mode === 'after-completion') return 'conflict';
    if (!Array.isArray(r.byDay) || r.byDay.length === 0 || r.byDay.length > 7 || !r.byDay.every(isWeekday) || new Set(r.byDay).size !== r.byDay.length) return 'byday';
  }
  if (r.monthly !== undefined) {
    if (r.freq !== 'monthly' || r.mode === 'after-completion') return 'conflict';
    const m = r.monthly as Partial<{ dayOfMonth: number; position: number; weekday: unknown }>;
    if (typeof m !== 'object' || m === null) return 'bymonthday';
    if (m.dayOfMonth !== undefined) {
      if (m.position !== undefined || m.weekday !== undefined) return 'conflict';
      if (!isInt(m.dayOfMonth, 1, 31)) return 'bymonthday';
    } else if (!(POSITIONS.includes(m.position as number) && isWeekday(m.weekday))) return 'byday';
  }
  if (r.yearly !== undefined) {
    if (r.freq !== 'yearly' || r.mode === 'after-completion') return 'conflict';
    const y = r.yearly as Partial<{ month: number; day: number }>;
    if (typeof y !== 'object' || y === null || !isInt(y.month, 1, 12)) return 'bymonth';
    if (!isInt(y.day, 1, 31) || y.day > daysInMonth(2024, y.month)) return 'bymonthday';
  }
  return null;
}

/** The strict check of a rule value (a parsed or hand-built `RecurrenceRule`): `null` when it is valid, else the error code. */
export const validateRecurrenceRule = (rule: unknown): RecurrenceErrorCode | null => ruleError(rule);

/** The canonical serialized form of a valid rule: `FREQ`, the day parts, `INTERVAL` (omitted at 1), `COUNT`, `UNTIL` (`YYYYMMDD`), `MODE=AFTER` (omitted for fixed). Returns `''` for an invalid rule. */
export function formatRecurrence(rule: RecurrenceRule): string {
  if (ruleError(rule) !== null) return '';
  const parts = [`FREQ=${rule.freq.toUpperCase()}`];
  if (rule.byDay !== undefined) parts.push(`BYDAY=${[...rule.byDay].sort((a, b) => WEEKDAYS.indexOf(a) - WEEKDAYS.indexOf(b)).join(',')}`);
  if (rule.monthly !== undefined) {
    parts.push('dayOfMonth' in rule.monthly ? `BYMONTHDAY=${rule.monthly.dayOfMonth}` : `BYDAY=${rule.monthly.position}${rule.monthly.weekday}`);
  }
  if (rule.yearly !== undefined) parts.push(`BYMONTH=${rule.yearly.month}`, `BYMONTHDAY=${rule.yearly.day}`);
  if (rule.interval !== 1) parts.push(`INTERVAL=${rule.interval}`);
  if (rule.count !== undefined) parts.push(`COUNT=${rule.count}`);
  if (rule.until !== undefined) parts.push(`UNTIL=${rule.until.replace(/-/g, '')}`);
  if (rule.mode === 'after-completion') parts.push('MODE=AFTER');
  return parts.join(';');
}

const digitsOnly = (s: string): boolean => s.length > 0 && s.length <= 8 && /^\d+$/.test(s);
const fail = (code: RecurrenceErrorCode): RecurrenceParseResult => ({ ok: false, code });

/** Parses the serialized form. Strict: uppercase keys, no duplicates, no unknown keys, no combination outside the subset. Never throws. */
export function parseRecurrence(text: unknown): RecurrenceParseResult {
  if (typeof text !== 'string') return fail('syntax');
  const s = text.trim();
  if (s === '') return fail('empty');
  if (s.length > RECURRENCE_TEXT_MAX_LENGTH) return fail('too-long');
  const seen = new Set<string>();
  const kv = new Map<string, string>();
  for (const part of s.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0 || eq === part.length - 1) return fail('syntax');
    const key = part.slice(0, eq);
    if (!['FREQ', 'INTERVAL', 'BYDAY', 'BYMONTH', 'BYMONTHDAY', 'COUNT', 'UNTIL', 'MODE'].includes(key)) return fail('unknown-key');
    if (seen.has(key)) return fail('duplicate-key');
    seen.add(key);
    kv.set(key, part.slice(eq + 1));
  }
  const freqText = kv.get('FREQ');
  if (freqText === undefined) return fail('freq');
  const freq = RECURRENCE_FREQUENCIES.find((f) => f.toUpperCase() === freqText);
  if (freq === undefined) return fail('freq');
  const rule: RecurrenceRule = { freq, interval: 1, mode: 'fixed' };
  const intervalText = kv.get('INTERVAL');
  if (intervalText !== undefined) {
    if (!digitsOnly(intervalText) || intervalText.length > 3) return fail('interval');
    rule.interval = Number(intervalText);
  }
  const countText = kv.get('COUNT');
  if (countText !== undefined) {
    if (!digitsOnly(countText)) return fail('count');
    rule.count = Number(countText);
  }
  const untilText = kv.get('UNTIL');
  if (untilText !== undefined) {
    if (untilText.length !== 8 || !digitsOnly(untilText)) return fail('until');
    rule.until = `${untilText.slice(0, 4)}-${untilText.slice(4, 6)}-${untilText.slice(6, 8)}`;
  }
  const modeText = kv.get('MODE');
  if (modeText !== undefined) {
    if (modeText === 'AFTER') rule.mode = 'after-completion';
    else if (modeText !== 'FIXED') return fail('mode');
  }
  const byDay = kv.get('BYDAY');
  const byMonthDay = kv.get('BYMONTHDAY');
  const byMonth = kv.get('BYMONTH');
  if (byMonth !== undefined && (!digitsOnly(byMonth) || byMonth.length > 2)) return fail('bymonth');
  if (byMonthDay !== undefined && (!digitsOnly(byMonthDay) || byMonthDay.length > 2)) return fail('bymonthday');
  if (freq === 'weekly') {
    if (byMonth !== undefined || byMonthDay !== undefined) return fail('conflict');
    if (byDay !== undefined) {
      const days = byDay.split(',');
      if (!days.every(isWeekday)) return fail('byday');
      rule.byDay = days as Weekday[];
    }
  } else if (freq === 'monthly') {
    if (byMonth !== undefined) return fail('conflict');
    if (byDay !== undefined && byMonthDay !== undefined) return fail('conflict');
    if (byMonthDay !== undefined) rule.monthly = { dayOfMonth: Number(byMonthDay) };
    else if (byDay !== undefined) {
      const m = /^(-1|[1-4])([A-Z]{2})$/.exec(byDay);
      if (m === null || !isWeekday(m[2])) return fail('byday');
      rule.monthly = { position: Number(m[1]) as MonthlyPosition, weekday: m[2] };
    }
  } else if (freq === 'yearly') {
    if (byDay !== undefined) return fail('conflict');
    if ((byMonth === undefined) !== (byMonthDay === undefined)) return fail('conflict');
    if (byMonth !== undefined && byMonthDay !== undefined) rule.yearly = { month: Number(byMonth), day: Number(byMonthDay) };
  } else if (byDay !== undefined || byMonth !== undefined || byMonthDay !== undefined) return fail('conflict');
  const code = ruleError(rule);
  if (code !== null) return fail(code);
  if (rule.byDay !== undefined) rule.byDay = [...rule.byDay].sort((a, b) => WEEKDAYS.indexOf(a) - WEEKDAYS.indexOf(b));
  return { ok: true, rule };
}

/** The Hub's write check for `builtin:task:recurrence`: the value must be a non-empty string that parses. */
export function validateRecurrenceValue(value: unknown): RecurrenceParseResult {
  return parseRecurrence(value);
}

/** Pins the day a rule would otherwise read from the due it is computed from (weekly: the weekday, monthly: the day of the month, yearly: month and day), so a clamp never drifts it. After-completion rules are unchanged. */
export function anchorRecurrence(rule: RecurrenceRule, anchorDate: string): RecurrenceRule {
  const c = parseCivil(anchorDate);
  if (c === null || rule.mode === 'after-completion') return rule;
  const out: RecurrenceRule = { ...rule };
  if (rule.freq === 'weekly' && rule.byDay === undefined) out.byDay = [WEEKDAYS[weekdayIndexOfDays(daysFromCivil(c.y, c.m, c.d))]!];
  if (rule.freq === 'monthly' && rule.monthly === undefined) out.monthly = { dayOfMonth: c.d };
  if (rule.freq === 'yearly' && rule.yearly === undefined) out.yearly = { month: c.m, day: c.d };
  return out;
}

// ---- Phrases ----------------------------------------------------------------------------------------------------------------------------------------------

const DAY_NAMES: Record<string, Weekday> = {
  monday: 'MO', mon: 'MO', tuesday: 'TU', tue: 'TU', tues: 'TU', wednesday: 'WE', wed: 'WE', thursday: 'TH', thu: 'TH', thur: 'TH', thurs: 'TH', friday: 'FR', fri: 'FR', saturday: 'SA', sat: 'SA', sunday: 'SU', sun: 'SU',
};
const UNIT_FREQ: Record<string, RecurrenceFrequency> = { day: 'daily', days: 'daily', week: 'weekly', weeks: 'weekly', month: 'monthly', months: 'monthly', year: 'yearly', years: 'yearly' };
const POSITION_WORDS: Record<string, MonthlyPosition> = { first: 1, '1st': 1, second: 2, '2nd': 2, third: 3, '3rd': 3, fourth: 4, '4th': 4, last: -1 };
const AFTER_SUFFIXES = ['after completion', 'after completing it', 'after finishing it', 'after i finish it', 'after i complete it', 'after i finish', 'after i complete', 'after it is done', 'after done'];

const toInt = (w: string | undefined, min: number, max: number): number | null => (w !== undefined && /^\d{1,3}$/.test(w) && Number(w) >= min && Number(w) <= max ? Number(w) : null);

function ordinalDay(w: string | undefined): number | null {
  if (w === undefined) return null;
  const digits = /^(\d{1,2})(?:st|nd|rd|th)?$/.exec(w);
  return digits === null ? null : toInt(digits[1], 1, 31);
}

/** `[every] [N|other] unit` forms: the frequency and interval, or `null`. */
function intervalForm(tokens: string[]): { freq: RecurrenceFrequency; interval: number } | null {
  const t = tokens[0] === 'every' ? tokens.slice(1) : tokens;
  if (t.length === 1) return tokens[0] === 'every' && t[0] !== undefined && UNIT_FREQ[t[0]] !== undefined ? { freq: UNIT_FREQ[t[0]]!, interval: 1 } : null;
  if (t.length !== 2 || t[1] === undefined || UNIT_FREQ[t[1]] === undefined) return null;
  if (t[0] === 'other' && tokens[0] === 'every') return { freq: UNIT_FREQ[t[1]]!, interval: 2 };
  const n = toInt(t[0], 1, RECURRENCE_INTERVAL_MAX);
  return n === null ? null : { freq: UNIT_FREQ[t[1]]!, interval: n };
}

/**
 * Maps the phrases quick add captures to a rule, or `null`: `daily`, `weekly`, `monthly`, `yearly`, `annually`, `every day|week|month|year`, `every <weekday>`, `every weekday`, `every other <unit>`, `every N <units>`,
 * `every month on the 15th`, `monthly on the 15th`, `every last friday` (`first`..`fourth`, `last`, optionally `of the month`), and the after-completion forms `every 3 days after completion`, `3 days after I
 * finish it`. English, case-insensitive. With `anchorDate` the rule is pinned by `anchorRecurrence`.
 */
export function parseRecurrencePhrase(phrase: unknown, anchorDate?: string): RecurrenceRule | null {
  if (typeof phrase !== 'string' || phrase.length > RECURRENCE_TEXT_MAX_LENGTH) return null;
  let p = phrase.trim().toLowerCase().replace(/[.,;!]+$/, '').replace(/\s+/g, ' ');
  if (p === '') return null;
  let mode: RecurrenceMode = 'fixed';
  for (const suffix of AFTER_SUFFIXES) {
    if (p.endsWith(` ${suffix}`)) {
      p = p.slice(0, p.length - suffix.length - 1);
      mode = 'after-completion';
      break;
    }
  }
  const tokens = p.split(' ');
  let rule: RecurrenceRule | null = null;
  if (mode === 'after-completion') {
    const f = intervalForm(tokens);
    rule = f === null ? null : { freq: f.freq, interval: f.interval, mode };
  } else {
    rule = fixedPhrase(tokens);
  }
  if (rule === null || ruleError(rule) !== null) return null;
  return anchorDate === undefined ? rule : anchorRecurrence(rule, anchorDate);
}

function fixedPhrase(tokens: string[]): RecurrenceRule | null {
  const head = tokens[0];
  const simple = (freq: RecurrenceFrequency, interval = 1): RecurrenceRule => ({ freq, interval, mode: 'fixed' });
  // "monthly on the 15th"
  if (head === 'monthly' || (head === 'every' && tokens[1] === 'month')) {
    const rest = tokens.slice(head === 'monthly' ? 1 : 2);
    if (rest.length === 0) return simple('monthly');
    if (rest[0] !== 'on') return null;
    const day = ordinalDay(rest.length === 3 && rest[1] === 'the' ? rest[2] : rest.length === 2 ? rest[1] : undefined);
    return day === null ? null : { ...simple('monthly'), monthly: { dayOfMonth: day } };
  }
  if (tokens.length === 1) {
    if (head === 'daily') return simple('daily');
    if (head === 'weekly') return simple('weekly');
    if (head === 'yearly' || head === 'annually') return simple('yearly');
    return null;
  }
  if (head !== 'every') return null;
  const a = tokens[1];
  if (a === undefined) return null;
  if (tokens.length === 2) {
    if (a === 'weekday') return { ...simple('weekly'), byDay: ['MO', 'TU', 'WE', 'TH', 'FR'] };
    if (DAY_NAMES[a] !== undefined) return { ...simple('weekly'), byDay: [DAY_NAMES[a]!] };
  }
  // "every last friday [of the month]"
  const position = POSITION_WORDS[a];
  const dayWord = tokens[2];
  if (position !== undefined && dayWord !== undefined && DAY_NAMES[dayWord] !== undefined) {
    const tail = tokens.slice(3).join(' ');
    if (tail === '' || tail === 'of the month' || tail === 'of every month') return { ...simple('monthly'), monthly: { position, weekday: DAY_NAMES[dayWord]! } };
    return null;
  }
  const f = intervalForm(tokens);
  return f === null ? null : simple(f.freq, f.interval);
}

// ---- Occurrences --------------------------------------------------------------------------------------------------------------------------------------

/** A due to advance: a floating date (`YYYY-MM-DD`), an instant (`...Z`, read in `tz`), or a wall time in a zone. */
export type RecurrenceDue = string | { date: string; time: string; tz?: string };

export interface NextOccurrenceInput {
  due: RecurrenceDue;
  /** The completion instant, for after-completion mode (default `now`). */
  completedAt?: string;
  /** The current instant (ISO). */
  now: string;
  /** The owner's IANA zone: reads an instant `due`, decides the local date of `completedAt` and `now`, and is the zone of a wall time with none. */
  tz: string;
  /** Occurrences already happened including the satisfied one; default 1. */
  occurrencesSoFar?: number;
}

/** The next due. `time`, `tz` and `instant` are null for a date-only occurrence. `instant` is the UTC instant `YYYY-MM-DDTHH:MM:00.000Z`; `time` is the intended wall time (it differs from the instant's local time only inside a DST gap). */
export interface RecurrenceNext {
  date: string;
  time: string | null;
  tz: string | null;
  instant: string | null;
}

interface NormalizedDue { date: Civil; time: string | null; tz: string | null }

function normalizeDue(due: RecurrenceDue, tz: string): NormalizedDue | null {
  if (typeof due === 'string') {
    const date = parseCivil(due);
    if (date !== null) return { date, time: null, tz: null };
    const wall = /^\d{4}-\d{2}-\d{2}T/.test(due) ? instantToZonedWall(due, tz) : null;
    const c = wall === null ? null : parseCivil(wall.date);
    return wall === null || c === null ? null : { date: c, time: wall.time, tz };
  }
  if (typeof due !== 'object' || due === null) return null;
  const date = parseCivil(due.date);
  if (date === null || typeof due.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(due.time)) return null;
  return { date, time: due.time, tz: due.tz ?? tz };
}

/** The first date of the series strictly after `d` (before count and until). */
function nextDate(rule: RecurrenceRule, d: Civil): Civil | null {
  switch (rule.freq) {
    case 'daily':
      return addDaysCivil(d, rule.interval);
    case 'weekly': {
      const days = daysFromCivil(d.y, d.m, d.d);
      const wd = weekdayIndexOfDays(days);
      const set = (rule.byDay ?? [WEEKDAYS[wd]!]).map((w) => WEEKDAYS.indexOf(w)).sort((a, b) => a - b);
      const later = set.find((i) => i > wd);
      if (later !== undefined) return addDaysCivil(d, later - wd);
      return addDaysCivil(d, 7 * rule.interval - wd + set[0]!);
    }
    case 'monthly': {
      const dayIn = (y: number, m: number): number => {
        const mr = rule.monthly;
        if (mr === undefined) return Math.min(d.d, daysInMonth(y, m));
        if ('dayOfMonth' in mr) return Math.min(mr.dayOfMonth, daysInMonth(y, m));
        return nthWeekdayDay(y, m, mr.position, WEEKDAYS.indexOf(mr.weekday));
      };
      const sameMonth = dayIn(d.y, d.m);
      if (sameMonth > d.d) return { y: d.y, m: d.m, d: sameMonth };
      const target = addMonthsClamped(d, rule.interval);
      return target === null ? null : { y: target.y, m: target.m, d: dayIn(target.y, target.m) };
    }
    case 'yearly': {
      const month = rule.yearly?.month ?? d.m;
      const day = rule.yearly?.day ?? d.d;
      const sameYear = { y: d.y, m: month, d: Math.min(day, daysInMonth(d.y, month)) };
      if (formatCivil(sameYear) > formatCivil(d)) return sameYear;
      const y = d.y + rule.interval;
      return y > 9999 ? null : { y, m: month, d: Math.min(day, daysInMonth(y, month)) };
    }
  }
}

/** After-completion: the completion's local date plus the interval, clamped. */
function afterCompletionDate(rule: RecurrenceRule, base: Civil): Civil | null {
  switch (rule.freq) {
    case 'daily': return addDaysCivil(base, rule.interval);
    case 'weekly': return addDaysCivil(base, 7 * rule.interval);
    case 'monthly': return addMonthsClamped(base, rule.interval);
    case 'yearly': return addMonthsClamped(base, 12 * rule.interval);
  }
}

function build(date: Civil, due: NormalizedDue): RecurrenceNext | null {
  const text = formatCivil(date);
  if (due.time === null || due.tz === null) return { date: text, time: null, tz: null, instant: null };
  const instant = zonedDateTimeToInstant(text, due.time, due.tz);
  return instant === null ? null : { date: text, time: due.time, tz: due.tz, instant };
}

const exhausted = (rule: RecurrenceRule, date: Civil | null, occurrencesAfter: number): boolean =>
  date === null || (rule.count !== undefined && occurrencesAfter > rule.count) || (rule.until !== undefined && formatCivil(date) > rule.until);

/**
 * The first occurrence STRICTLY AFTER the satisfied `due` (what the Hub uses when a recurring task is completed), or `null` when the series is exhausted, the rule or the due is invalid. In after-completion mode
 * it is the completion's local date plus the interval at the due's wall time. Never throws.
 */
export function nextOccurrence(rule: RecurrenceRule, input: NextOccurrenceInput): RecurrenceNext | null {
  if (ruleError(rule) !== null) return null;
  const due = normalizeDue(input.due, input.tz);
  if (due === null) return null;
  const so = input.occurrencesSoFar ?? 1;
  if (!Number.isInteger(so) || so < 1) return null;
  let next: Civil | null;
  if (rule.mode === 'after-completion') {
    const base = parseCivil(defaultLocalDateOf(input.completedAt ?? input.now, input.tz));
    if (base === null) return null;
    next = afterCompletionDate(rule, base);
  } else {
    next = nextDate(rule, due.date);
  }
  if (exhausted(rule, next, so + 1)) return null;
  return build(next!, due);
}

const SKIP_ITERATION_MAX = 200_000;

/**
 * The first occurrence strictly after `now` (the local date for a date-only due, the instant for a date-time one): used for "skip" and to catch a long-overdue task up. Every skipped slot counts toward COUNT.
 * In after-completion mode there is no schedule to skip along, so it is `nextOccurrence` from `now`. `null` when exhausted, invalid, or more than 200,000 slots away.
 */
export function nextOccurrenceAfter(rule: RecurrenceRule, input: NextOccurrenceInput): RecurrenceNext | null {
  if (ruleError(rule) !== null) return null;
  if (rule.mode === 'after-completion') return nextOccurrence(rule, { ...input, completedAt: input.now });
  const due = normalizeDue(input.due, input.tz);
  const nowMs = Date.parse(input.now);
  const today = parseCivil(defaultLocalDateOf(input.now, input.tz));
  if (due === null || today === null || Number.isNaN(nowMs)) return null;
  const todayText = formatCivil(today);
  let so = input.occurrencesSoFar ?? 1;
  if (!Number.isInteger(so) || so < 1) return null;
  let date = due.date;
  for (let i = 0; i < SKIP_ITERATION_MAX; i++) {
    const nd = nextDate(rule, date);
    so += 1;
    if (exhausted(rule, nd, so)) return null;
    date = nd!;
    const text = formatCivil(date);
    if (text < todayText) continue;
    const built = build(date, due);
    if (built === null) return null;
    if (built.instant === null ? text > todayText : Date.parse(built.instant) > nowMs) return built;
  }
  return null;
}

/** `zonedDateTimeToInstant` under the name this module's contract uses: a DST gap moves forward by the gap, an overlap takes the earlier instant, an unknown zone is read as UTC, malformed input is `null`. */
export const zonedWallToInstant = zonedDateTimeToInstant;

export interface AdvanceDueOptions {
  tz: string;
  now: string;
  completedAt?: string;
  occurrencesSoFar?: number;
  /** Skip along the schedule to the first occurrence after `now` (catch-up) instead of the first after the satisfied due. */
  catchUp?: boolean;
}

/**
 * Adapter for `completeTask(..., { advanceDue })`: `(due) => nextDue | null`. A date-only due advances to a date, an instant due to an instant (same wall time in `tz`). An invalid rule string or rule, or an
 * exhausted series, returns `null` (the task completes for good). A missing due advances only in after-completion mode (to a date).
 */
export function makeAdvanceDue(rule: string | RecurrenceRule, options: AdvanceDueOptions): (due: string | null) => string | null {
  let parsed: RecurrenceRule | null = null;
  if (typeof rule === 'string') {
    const r = parseRecurrence(rule);
    parsed = r.ok ? r.rule : null;
  } else if (ruleError(rule) === null) parsed = rule;
  return (due) => {
    if (parsed === null) return null;
    let base = due;
    if (base === null) {
      if (parsed.mode !== 'after-completion') return null;
      base = defaultLocalDateOf(options.completedAt ?? options.now, options.tz);
    }
    const input: NextOccurrenceInput = { due: base, now: options.now, tz: options.tz };
    if (options.completedAt !== undefined) input.completedAt = options.completedAt;
    if (options.occurrencesSoFar !== undefined) input.occurrencesSoFar = options.occurrencesSoFar;
    const next = options.catchUp === true ? nextOccurrenceAfter(parsed, input) : nextOccurrence(parsed, input);
    return next === null ? null : (next.instant ?? next.date);
  };
}
