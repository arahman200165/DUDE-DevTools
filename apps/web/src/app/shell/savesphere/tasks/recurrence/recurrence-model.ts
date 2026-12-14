import {
  RECURRENCE_COUNT_MAX, RECURRENCE_INTERVAL_MAX, WEEKDAYS, anchorRecurrence, formatRecurrence, parseRecurrence, validateRecurrenceRule,
  type MonthlyPosition, type RecurrenceErrorCode, type RecurrenceFrequency, type RecurrenceMode, type RecurrenceRule, type Weekday,
} from '@dude-devtools/savesphere';

/**
 * The pure rules of the recurrence editor (32-SS5, Milestone 1016; PD-248): a form-shaped draft that round-trips with the serialized rule string of the `builtin:task:recurrence` property, the fixed validation
 * sentences for the portable parser's error codes, and the human-readable summary line ("Every 2 weeks on Mon, Wed"). No signal, no clock, no Hub: the component only binds inputs to a draft and asks these.
 * The portable engine (`@dude-devtools/savesphere`) owns what a rule means; nothing here computes an occurrence.
 */

export type MonthlyKind = 'day' | 'weekday';
export type RecurrenceEnd = 'never' | 'count' | 'until';

export interface RecurrenceDraft {
  readonly freq: RecurrenceFrequency;
  readonly interval: number;
  /** Weekly only. Empty means "the weekday of the due date". */
  readonly weekdays: readonly Weekday[];
  /** Monthly only: a day of the month, or "the Nth (or last) weekday". */
  readonly monthlyKind: MonthlyKind;
  readonly dayOfMonth: number;
  readonly position: MonthlyPosition;
  readonly weekday: Weekday;
  /** Yearly only: a pinned month and day, kept from a stored rule. Null reads the day from the due date. */
  readonly yearly: { readonly month: number; readonly day: number } | null;
  readonly end: RecurrenceEnd;
  readonly count: number;
  /** `YYYY-MM-DD` or empty. */
  readonly until: string;
  readonly mode: RecurrenceMode;
}

export const DEFAULT_RECURRENCE_DRAFT: RecurrenceDraft = {
  freq: 'weekly', interval: 1, weekdays: [], monthlyKind: 'day', dayOfMonth: 1, position: 1, weekday: 'MO', yearly: null, end: 'never', count: 10, until: '', mode: 'fixed',
};

export const FREQUENCY_OPTIONS: ReadonlyArray<{ readonly id: RecurrenceFrequency; readonly label: string; readonly unit: string }> = [
  { id: 'daily', label: 'Daily', unit: 'day' },
  { id: 'weekly', label: 'Weekly', unit: 'week' },
  { id: 'monthly', label: 'Monthly', unit: 'month' },
  { id: 'yearly', label: 'Yearly', unit: 'year' },
];

export const POSITION_OPTIONS: ReadonlyArray<{ readonly id: MonthlyPosition; readonly label: string }> = [
  { id: 1, label: 'first' }, { id: 2, label: 'second' }, { id: 3, label: 'third' }, { id: 4, label: 'fourth' }, { id: -1, label: 'last' },
];

const SHORT_DAYS: Readonly<Record<Weekday, string>> = { MO: 'Mon', TU: 'Tue', WE: 'Wed', TH: 'Thu', FR: 'Fri', SA: 'Sat', SU: 'Sun' };
const LONG_DAYS: Readonly<Record<Weekday, string>> = { MO: 'Monday', TU: 'Tuesday', WE: 'Wednesday', TH: 'Thursday', FR: 'Friday', SA: 'Saturday', SU: 'Sunday' };
export const weekdayShort = (day: Weekday): string => SHORT_DAYS[day];
export const weekdayLong = (day: Weekday): string => LONG_DAYS[day];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const MONTH_NAMES: readonly string[] = MONTHS;

/** Fixed sentences for the portable parser's error codes. They never contain the stored text. */
export const RECURRENCE_ERROR_MESSAGES: Readonly<Record<RecurrenceErrorCode, string>> = {
  empty: 'No repeat is set.',
  'too-long': 'This repeat rule is too long to read. Remove it and set it again.',
  syntax: 'This repeat rule could not be read. Remove it and set it again.',
  'duplicate-key': 'This repeat rule could not be read. Remove it and set it again.',
  'unknown-key': 'This repeat rule could not be read. Remove it and set it again.',
  freq: 'Pick how often it repeats: daily, weekly, monthly or yearly.',
  interval: `Repeat every a whole number from 1 to ${RECURRENCE_INTERVAL_MAX}.`,
  byday: 'Pick at least one weekday, or a valid weekday of the month.',
  bymonthday: 'The day of the month must be a real day, 1 to 31.',
  bymonth: 'The month must be a real month.',
  count: `The number of times must be a whole number from 1 to ${RECURRENCE_COUNT_MAX}.`,
  until: 'The end date must be a real date.',
  'count-and-until': 'Choose a number of times or an end date, not both.',
  mode: 'Pick fixed dates or after completion.',
  conflict: 'Those options cannot be combined. Weekdays, a day of the month and a fixed date do not apply after completion.',
};

export const describeRecurrenceError = (code: RecurrenceErrorCode): string => RECURRENCE_ERROR_MESSAGES[code];

// ---- Rule <-> draft -------------------------------------------------------------------------------------------------------------------------------

/** The form state of a rule. Fields the rule does not use keep their defaults, so switching the frequency in the form starts from sensible values. */
export function draftFromRule(rule: RecurrenceRule): RecurrenceDraft {
  const monthly = rule.monthly;
  return {
    freq: rule.freq,
    interval: rule.interval,
    weekdays: rule.byDay === undefined ? [] : [...rule.byDay].sort((a, b) => WEEKDAYS.indexOf(a) - WEEKDAYS.indexOf(b)),
    monthlyKind: monthly !== undefined && 'position' in monthly ? 'weekday' : 'day',
    dayOfMonth: monthly !== undefined && 'dayOfMonth' in monthly ? monthly.dayOfMonth : DEFAULT_RECURRENCE_DRAFT.dayOfMonth,
    position: monthly !== undefined && 'position' in monthly ? monthly.position : DEFAULT_RECURRENCE_DRAFT.position,
    weekday: monthly !== undefined && 'position' in monthly ? monthly.weekday : DEFAULT_RECURRENCE_DRAFT.weekday,
    yearly: rule.yearly === undefined ? null : { month: rule.yearly.month, day: rule.yearly.day },
    end: rule.count !== undefined ? 'count' : rule.until !== undefined ? 'until' : 'never',
    count: rule.count ?? DEFAULT_RECURRENCE_DRAFT.count,
    until: rule.until ?? '',
    mode: rule.mode,
  };
}

/**
 * The rule a draft describes. After completion ignores weekdays, days of the month and the anchor (the next due is a number of days, weeks, months or years after the finish). `anchorDate` (the task's due date,
 * `YYYY-MM-DD`) pins a weekly, monthly or yearly rule that names no day of its own, so a month-end clamp never drifts it.
 */
export function ruleFromDraft(draft: RecurrenceDraft, anchorDate: string | null): RecurrenceRule {
  const rule: RecurrenceRule = { freq: draft.freq, interval: draft.interval, mode: draft.mode };
  if (draft.mode === 'fixed') {
    if (draft.freq === 'weekly' && draft.weekdays.length > 0) rule.byDay = [...draft.weekdays];
    if (draft.freq === 'monthly') rule.monthly = draft.monthlyKind === 'day' ? { dayOfMonth: draft.dayOfMonth } : { position: draft.position, weekday: draft.weekday };
  }
  if (draft.mode === 'fixed' && draft.freq === 'yearly' && draft.yearly !== null) rule.yearly = { month: draft.yearly.month, day: draft.yearly.day };
  if (draft.end === 'count') rule.count = draft.count;
  if (draft.end === 'until') rule.until = draft.until;
  return draft.mode === 'fixed' && anchorDate !== null ? anchorRecurrence(rule, anchorDate) : rule;
}

export interface SerializedDraft {
  /** The string to store, or null when the draft is not valid. */
  readonly value: string | null;
  /** A fixed sentence, or null when valid. */
  readonly error: string | null;
  readonly rule: RecurrenceRule | null;
}

/** Validates a draft with the portable engine and serializes it. The error is the sentence of the first problem the engine finds. */
export function serializeDraft(draft: RecurrenceDraft, anchorDate: string | null): SerializedDraft {
  const rule = ruleFromDraft(draft, anchorDate);
  const code = validateRecurrenceRule(rule);
  if (code !== null) return { value: null, error: describeRecurrenceError(code), rule: null };
  return { value: formatRecurrence(rule), error: null, rule };
}

export interface ParsedStored {
  readonly rule: RecurrenceRule | null;
  readonly error: string | null;
}

/** The stored property text as a rule: null with no error when nothing is stored, null with a fixed sentence when what is stored cannot be read. */
export function parseStored(text: string | null): ParsedStored {
  if (text === null || text.trim() === '') return { rule: null, error: null };
  const parsed = parseRecurrence(text);
  return parsed.ok ? { rule: parsed.rule, error: null } : { rule: null, error: describeRecurrenceError(parsed.code) };
}

// ---- The summary line -----------------------------------------------------------------------------------------------------------------------------

const ordinal = (n: number): string => {
  const rest = n % 100;
  if (rest >= 11 && rest <= 13) return `${n}th`;
  return `${n}${n % 10 === 1 ? 'st' : n % 10 === 2 ? 'nd' : n % 10 === 3 ? 'rd' : 'th'}`;
};

function formatEndDate(date: string): string {
  const year = Number(date.slice(0, 4));
  return `${MONTHS[Number(date.slice(5, 7)) - 1] ?? ''} ${Number(date.slice(8, 10))}, ${year}`;
}

const isWeekdays = (days: readonly Weekday[]): boolean => days.length === 5 && ['MO', 'TU', 'WE', 'TH', 'FR'].every((d) => days.includes(d as Weekday));

/** "Every 2 weeks on Mon, Wed", "Every month on the last Friday, 5 times", "Every 3 days after completion", "Every year on Mar 5, until Dec 31, 2027". */
export function summarizeRecurrence(rule: RecurrenceRule): string {
  const unit = FREQUENCY_OPTIONS.find((option) => option.id === rule.freq)!.unit;
  let text = rule.interval === 1 ? `Every ${unit}` : `Every ${rule.interval} ${unit}s`;
  if (rule.mode === 'after-completion') {
    text += ' after completion';
  } else if (rule.freq === 'weekly' && rule.byDay !== undefined) {
    const days = [...rule.byDay].sort((a, b) => WEEKDAYS.indexOf(a) - WEEKDAYS.indexOf(b));
    if (rule.interval === 1 && isWeekdays(days)) text = 'Every weekday';
    else if (rule.interval === 1 && days.length === 1) text = `Every ${weekdayLong(days[0]!)}`;
    else text += ` on ${days.map(weekdayShort).join(', ')}`;
  } else if (rule.freq === 'monthly' && rule.monthly !== undefined) {
    text += 'dayOfMonth' in rule.monthly ? ` on the ${ordinal(rule.monthly.dayOfMonth)}` : ` on the ${POSITION_OPTIONS.find((p) => p.id === (rule.monthly as { position: MonthlyPosition }).position)!.label} ${weekdayLong(rule.monthly.weekday)}`;
  } else if (rule.freq === 'yearly' && rule.yearly !== undefined) {
    text += ` on ${MONTHS[rule.yearly.month - 1]} ${rule.yearly.day}`;
  }
  if (rule.count !== undefined) text += rule.count === 1 ? ', once' : `, ${rule.count} times`;
  if (rule.until !== undefined) text += `, until ${formatEndDate(rule.until)}`;
  return text;
}

/** The summary of a stored string, or null when it holds nothing readable. */
export function summarizeStored(text: string | null): string | null {
  const parsed = parseStored(text);
  return parsed.rule === null ? null : summarizeRecurrence(parsed.rule);
}

/** What changing the frequency does to the draft's day fields: nothing else is touched. */
export const withFrequency = (draft: RecurrenceDraft, freq: RecurrenceFrequency): RecurrenceDraft => ({ ...draft, freq });

/** Toggles one weekday of a weekly draft (kept in week order). */
export function toggleWeekday(draft: RecurrenceDraft, day: Weekday): RecurrenceDraft {
  const has = draft.weekdays.includes(day);
  const next = has ? draft.weekdays.filter((d) => d !== day) : [...draft.weekdays, day];
  return { ...draft, weekdays: [...next].sort((a, b) => WEEKDAYS.indexOf(a) - WEEKDAYS.indexOf(b)) };
}
