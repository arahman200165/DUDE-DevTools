import { QUICK_ADD_MAX_LENGTH } from './limits.js';
import { defaultLocalDateOf } from './task.js';
import type { LocalDateOf, TaskPriority } from './task.js';

/**
 * Quick add (32-SS5, Milestone 1015, PD-247): the small deterministic natural-language parser behind the capture box and Ctrl+K ("buy milk tomorrow 5pm !high", "water plants every monday"). English only, no
 * model, no regular expression built from the input, never throws, and the parsed result is shown before anything is saved (`tokens` says which words were understood, so the UI can highlight them).
 *
 * - Dates: `today`, `tonight` (today), `tomorrow`/`tmrw`, `in N days|weeks|months`, `next week` (7 days), a weekday name, `next <weekday>`, `this <weekday>`, `on <month> <day>` (and `on <weekday>`), `YYYY-MM-DD`.
 *   A bare weekday is the next occurrence STRICTLY AFTER today (on a Friday, "friday" is next Friday). `this <weekday>` allows today. `next <weekday>` is that weekday in the following calendar week (Monday
 *   starts the week). `on <month> <day>` is the next date, today included, that exists (so Feb 29 waits for a leap year); a month name only counts after `on`, so "may" and "march" stay ordinary words.
 *   A month step clamps to the month's last day (Jan 31 + 1 month = Feb 28 or 29).
 * - Times: `5pm`, `5:30pm`, `5 pm`, `17:00`, `noon`, `midnight`, optionally after `at`. A time with no date means today.
 * - Priority: `!high` `!h` `!!!`, `!medium` `!med` `!m` `!!`, `!low` `!l`.
 * - Recurrence: `daily`, `weekly`, `monthly`, `yearly`, `every <weekday|day|weekday|week|month|year>`, `every other <unit>`, `every N <units>`. The raw phrase is captured as `recurrencePhrase` for Milestone 1016
 *   to compile; it is removed from the title and sets no due date.
 * - The first phrase of each kind wins; a later one stays in the title. Text that is not understood stays in the title.
 */

export type QuickAddTokenKind = 'date' | 'time' | 'priority' | 'recurrence';

export interface QuickAddToken {
  kind: QuickAddTokenKind;
  /** Offsets into the (possibly truncated) input, `end` exclusive. */
  start: number;
  end: number;
  text: string;
}

export interface QuickAddResult {
  title: string;
  due?: { date: string; time?: string };
  priority?: TaskPriority;
  recurrencePhrase?: string;
  tokens: QuickAddToken[];
}

export interface QuickAddOptions {
  /** The current instant (ISO string or epoch milliseconds). */
  now: string | number;
  /** The owner's IANA time zone, which decides what "today" is. */
  tz: string;
  localDateOf?: LocalDateOf;
}

interface Word {
  text: string;
  start: number;
  end: number;
  /** Lowercase, without trailing `,.;:`. */
  key: string;
}

interface Match<T> {
  /** Words consumed. */
  n: number;
  value: T;
}

const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH_ABBREVIATIONS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const UNITS = ['day', 'week', 'month', 'year'];
const DAY_MS = 86_400_000;

const isDigits = (s: string): boolean => s.length > 0 && s.length <= 9 && [...s].every((c) => c >= '0' && c <= '9');
const pad = (n: number): string => String(n).padStart(2, '0');
const ymd = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const utcOf = (date: string): number => Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)));
const addDays = (date: string, days: number): string => ymd(utcOf(date) + days * DAY_MS);
/** Monday = 0 ... Sunday = 6. */
const weekdayIndex = (date: string): number => (new Date(utcOf(date)).getUTCDay() + 6) % 7;

function addMonths(date: string, months: number): string {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7)) - 1 + months;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const target = new Date(Date.UTC(y, m, Math.min(Number(date.slice(8, 10)), last)));
  return target.toISOString().slice(0, 10);
}

const isRealDate = (y: number, m: number, d: number): boolean => {
  if (y < 1970 || y > 9999 || m < 1 || m > 12 || d < 1) return false;
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};

function splitWords(text: string): Word[] {
  const words: Word[] = [];
  let start = -1;
  for (let i = 0; i <= text.length; i++) {
    const space = i === text.length || /\s/.test(text.charAt(i));
    if (!space && start < 0) start = i;
    if (space && start >= 0) {
      const raw = text.slice(start, i);
      let k = raw.length;
      while (k > 1 && (raw.charAt(k - 1) === ',' || raw.charAt(k - 1) === '.' || raw.charAt(k - 1) === ';' || raw.charAt(k - 1) === ':')) k--;
      words.push({ text: raw, start, end: i, key: raw.slice(0, k).toLowerCase() });
      start = -1;
    }
  }
  return words;
}

function weekdayOf(key: string): number {
  return WEEKDAYS.indexOf(key);
}

function monthOf(key: string): number {
  const full = MONTHS.indexOf(key);
  return full >= 0 ? full + 1 : (Object.hasOwn(MONTH_ABBREVIATIONS, key) ? MONTH_ABBREVIATIONS[key]! : 0);
}

/** `5pm`, `5:30pm`, `17:00`, `noon`, `midnight`, `5 pm`: the time as `HH:mm`, or null. */
function matchTime(words: Word[], i: number): Match<string> | null {
  const key = words[i]?.key;
  if (key === undefined) return null;
  if (key === 'noon') return { n: 1, value: '12:00' };
  if (key === 'midnight') return { n: 1, value: '00:00' };
  let digits = key;
  let meridiem = '';
  let n = 1;
  if (key.endsWith('am') || key.endsWith('pm')) {
    meridiem = key.slice(-2);
    digits = key.slice(0, -2);
  } else if (isDigits(key) && (words[i + 1]?.key === 'am' || words[i + 1]?.key === 'pm')) {
    meridiem = words[i + 1]!.key;
    n = 2;
  }
  const colon = digits.indexOf(':');
  const hourText = colon < 0 ? digits : digits.slice(0, colon);
  const minuteText = colon < 0 ? '00' : digits.slice(colon + 1);
  if (!isDigits(hourText) || hourText.length > 2 || !isDigits(minuteText) || minuteText.length !== 2) return null;
  if (colon < 0 && meridiem === '') return null;
  let hour = Number(hourText);
  const minute = Number(minuteText);
  if (minute > 59) return null;
  if (meridiem === '') {
    if (hour > 23) return null;
  } else {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (meridiem === 'pm' ? 12 : 0);
  }
  return { n, value: `${pad(hour)}:${pad(minute)}` };
}

function matchPriority(key: string): TaskPriority | null {
  switch (key) {
    case '!high': case '!h': case '!!!': return 'high';
    case '!medium': case '!med': case '!m': case '!!': return 'medium';
    case '!low': case '!l': return 'low';
    default: return null;
  }
}

function matchRecurrence(words: Word[], i: number): Match<null> | null {
  const key = words[i]!.key;
  if (key === 'daily' || key === 'weekly' || key === 'monthly' || key === 'yearly' || key === 'annually') return { n: 1, value: null };
  if (key !== 'every') return null;
  const a = words[i + 1]?.key;
  if (a === undefined) return null;
  const isUnit = (k: string | undefined): boolean => k !== undefined && (UNITS.includes(k) || (k.endsWith('s') && UNITS.includes(k.slice(0, -1))));
  if (weekdayOf(a) >= 0 || a === 'weekday' || UNITS.includes(a)) return { n: 2, value: null };
  if (a === 'other' && isUnit(words[i + 2]?.key)) return { n: 3, value: null };
  if (isDigits(a) && Number(a) >= 1 && Number(a) <= 999 && isUnit(words[i + 2]?.key)) return { n: 3, value: null };
  return null;
}

interface DateContext { today: string }

/** A date phrase without a leading `on`. */
function matchDateCore(words: Word[], i: number, ctx: DateContext, afterOn: boolean): Match<string> | null {
  const key = words[i]?.key;
  if (key === undefined) return null;
  const today = ctx.today;
  if (key === 'today' || key === 'tonight') return { n: 1, value: today };
  if (key === 'tomorrow' || key === 'tmrw') return { n: 1, value: addDays(today, 1) };
  const wd = weekdayOf(key);
  if (wd >= 0) return { n: 1, value: addDays(today, ((wd - weekdayIndex(today) + 6) % 7) + 1) };
  if (key.length === 10 && key.charAt(4) === '-' && key.charAt(7) === '-') {
    const [ys, ms, ds] = [key.slice(0, 4), key.slice(5, 7), key.slice(8, 10)];
    if (isDigits(ys) && isDigits(ms) && isDigits(ds) && isRealDate(Number(ys), Number(ms), Number(ds))) return { n: 1, value: key };
    return null;
  }
  if (key === 'in' && !afterOn) {
    const amount = words[i + 1]?.key;
    const unit = words[i + 2]?.key;
    if (amount !== undefined && unit !== undefined && isDigits(amount) && Number(amount) >= 1 && Number(amount) <= 3650) {
      const count = Number(amount);
      const singular = unit.endsWith('s') ? unit.slice(0, -1) : unit;
      if (singular === 'day') return { n: 3, value: addDays(today, count) };
      if (singular === 'week') return { n: 3, value: addDays(today, count * 7) };
      if (singular === 'month') return { n: 3, value: addMonths(today, count) };
    }
    return null;
  }
  if ((key === 'next' || key === 'this') && !afterOn) {
    const target = words[i + 1]?.key;
    if (target === undefined) return null;
    if (key === 'next' && target === 'week') return { n: 2, value: addDays(today, 7) };
    const tw = weekdayOf(target);
    if (tw < 0) return null;
    const todayIndex = weekdayIndex(today);
    if (key === 'this') return { n: 2, value: addDays(today, (tw - todayIndex + 7) % 7) };
    return { n: 2, value: addDays(today, 7 - todayIndex + tw) };
  }
  if (afterOn) {
    const month = monthOf(key);
    const dayWord = words[i + 1]?.key;
    if (month > 0 && dayWord !== undefined) {
      let digits = dayWord;
      for (const suffix of ['st', 'nd', 'rd', 'th']) {
        if (digits.endsWith(suffix)) digits = digits.slice(0, -2);
      }
      if (isDigits(digits) && digits.length <= 2) {
        const day = Number(digits);
        const year = Number(today.slice(0, 4));
        for (let y = year; y <= year + 8; y++) {
          if (!isRealDate(y, month, day)) continue;
          const candidate = `${String(y).padStart(4, '0')}-${pad(month)}-${pad(day)}`;
          if (candidate >= today) return { n: 2, value: candidate };
        }
      }
    }
  }
  return null;
}

function matchDate(words: Word[], i: number, ctx: DateContext): Match<string> | null {
  if (words[i]!.key === 'on') {
    const inner = matchDateCore(words, i + 1, ctx, true);
    return inner === null ? null : { n: inner.n + 1, value: inner.value };
  }
  return matchDateCore(words, i, ctx, false);
}

/** Truncates to the ceiling without splitting a surrogate pair. */
function truncate(text: string): string {
  if (text.length <= QUICK_ADD_MAX_LENGTH) return text;
  const code = text.charCodeAt(QUICK_ADD_MAX_LENGTH - 1);
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? QUICK_ADD_MAX_LENGTH - 1 : QUICK_ADD_MAX_LENGTH);
}

export function parseQuickAdd(input: string, options: QuickAddOptions): QuickAddResult {
  const text = truncate(typeof input === 'string' ? input : '');
  const words = splitWords(text);
  const localDateOf = options.localDateOf ?? defaultLocalDateOf;
  let today: string;
  try {
    const instant = new Date(options.now).toISOString();
    today = localDateOf(instant, options.tz);
  } catch {
    today = '';
  }
  const datesEnabled = isRealDate(Number(today.slice(0, 4)), Number(today.slice(5, 7)), Number(today.slice(8, 10)));
  const ctx: DateContext = { today };

  const consumed = new Array<boolean>(words.length).fill(false);
  const tokens: QuickAddToken[] = [];
  let date: string | undefined;
  let time: string | undefined;
  let priority: TaskPriority | undefined;
  let recurrence: string | undefined;

  const take = (kind: QuickAddTokenKind, from: number, n: number): void => {
    for (let k = from; k < from + n; k++) consumed[k] = true;
    const start = words[from]!.start;
    const end = words[from + n - 1]!.end;
    tokens.push({ kind, start, end, text: text.slice(start, end) });
  };

  let i = 0;
  while (i < words.length) {
    const word = words[i]!;
    let step = 1;
    const p = priority === undefined ? matchPriority(word.key) : null;
    if (p !== null) {
      priority = p;
      take('priority', i, 1);
    } else if (recurrence === undefined && matchRecurrence(words, i) !== null) {
      const r = matchRecurrence(words, i)!;
      take('recurrence', i, r.n);
      recurrence = text.slice(word.start, words[i + r.n - 1]!.end);
      step = r.n;
    } else if (time === undefined && (word.key === 'at' ? matchTime(words, i + 1) : matchTime(words, i)) !== null) {
      const t = word.key === 'at' ? matchTime(words, i + 1)! : matchTime(words, i)!;
      const n = word.key === 'at' ? t.n + 1 : t.n;
      time = t.value;
      take('time', i, n);
      step = n;
    } else if (date === undefined && datesEnabled) {
      const d = matchDate(words, i, ctx);
      if (d !== null) {
        date = d.value;
        take('date', i, d.n);
        step = d.n;
      }
    }
    i += step;
  }

  const title = words.filter((_, k) => !consumed[k]).map((w) => w.text).join(' ');
  const result: QuickAddResult = { title, tokens: tokens.sort((a, b) => a.start - b.start) };
  if (date !== undefined) result.due = time === undefined ? { date } : { date, time };
  else if (time !== undefined && datesEnabled) result.due = { date: today, time };
  if (priority !== undefined) result.priority = priority;
  if (recurrence !== undefined) result.recurrencePhrase = recurrence;
  return result;
}
