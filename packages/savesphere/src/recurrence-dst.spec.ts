import { describe, expect, it } from 'vitest';
import { anchorRecurrence, formatRecurrence, makeAdvanceDue, nextOccurrence, nextOccurrenceAfter, parseRecurrence, WEEKDAYS } from './recurrence.js';
import type { MonthlyPosition, RecurrenceNext, RecurrenceRule, Weekday } from './recurrence.js';
import { computeTaskReminders, reschedulePlan } from './reminder.js';
import type { Reminder, ReminderSettings, ReminderTask } from './reminder.js';

/**
 * The recurrence and reminder matrix of the Structure gate (32-SS5, Milestone 1024, PD-248): a SEEDED (mulberry32, no `Math.random`) matrix of rules x zones x starts across DST in America/New_York,
 * Europe/London, Australia/Lord_Howe (a 30 minute shift), Pacific/Chatham (+12:45/+13:45), Asia/Kolkata (none) and America/Sao_Paulo (DST abolished after the 2019-02 fall back). The engine is checked against an
 * INDEPENDENT oracle written here: calendar arithmetic on `Date.UTC` for the dates, and `Intl.DateTimeFormat` (a different locale and option set from the engine's) scanned for the offsets in force around a
 * date for the wall-time to instant rule (a wall time that does not exist moves forward by the gap, one that occurs twice is the earlier instant). The DST transitions themselves are found by scanning the zone,
 * never hard-coded, so the gap and overlap probes follow the real tz data. Invariants for every generated rule x zone x start: dates and instants strictly increase; the wall time is kept except inside a gap;
 * `parse(format(rule))` equals the rule; the call is pure (twice equal, frozen input untouched); COUNT n gives exactly n occurrences then `null`; UNTIL is inclusive. The reminder half checks that an all-day due
 * reschedules with the owner zone while an absolute-instant due does not.
 */

// ---- Seeded generator ------------------------------------------------------------------------------------------------------------------------------

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pickFrom = <T>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
const int = (r: () => number, lo: number, hi: number): number => lo + Math.floor(r() * (hi - lo + 1));

// ---- Independent oracle: calendar ------------------------------------------------------------------------------------------------------------------

interface Ymd { y: number; m: number; d: number }
const DAY = 86_400_000;
const MIN = 60_000;
const pad2 = (n: number): string => String(n).padStart(2, '0');
const iso = (c: Ymd): string => `${String(c.y).padStart(4, '0')}-${pad2(c.m)}-${pad2(c.d)}`;
const parseIso = (text: string): Ymd => ({ y: Number(text.slice(0, 4)), m: Number(text.slice(5, 7)), d: Number(text.slice(8, 10)) });
const dayNum = (c: Ymd): number => Date.UTC(c.y, c.m - 1, c.d) / DAY;
const fromDayNum = (n: number): Ymd => {
  const dt = new Date(n * DAY);
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
};
const addDaysIso = (text: string, days: number): string => iso(fromDayNum(dayNum(parseIso(text)) + days));
const dim = (y: number, m: number): number => new Date(Date.UTC(y, m, 0)).getUTCDate();
const isLeapYear = (y: number): boolean => dim(y, 2) === 29;
/** 0 = Monday ... 6 = Sunday. */
const weekdayOf = (c: Ymd): number => (new Date(Date.UTC(c.y, c.m - 1, c.d)).getUTCDay() + 6) % 7;
const weekdayName = (c: Ymd): Weekday => WEEKDAYS[weekdayOf(c)]!;
const hhmm = (minutes: number): string => `${pad2(Math.floor(minutes / 60))}:${pad2(minutes % 60)}`;
const minutesOf = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/** The day of the month of the nth (1 to 4) or last (-1) weekday, found by scanning the month. */
function nthWeekdayDay(y: number, m: number, position: number, weekday: number): number {
  const days = dim(y, m);
  const matches: number[] = [];
  for (let d = 1; d <= days; d++) if (weekdayOf({ y, m, d }) === weekday) matches.push(d);
  return position > 0 ? matches[position - 1]! : matches[matches.length - 1]!;
}

/** The dates of a FIXED rule strictly after `start` (the first occurrence), at most `wanted`, honouring COUNT (which includes the first) and UNTIL (inclusive). The rule must be anchored. */
function oracleDates(rule: RecurrenceRule, start: string, wanted: number): string[] {
  const s = parseIso(start);
  const limit = rule.count === undefined ? wanted : Math.min(wanted, rule.count - 1);
  const out: string[] = [];
  if (limit <= 0) return out;
  /** Returns false when the series is over (limit or UNTIL). */
  const push = (c: Ymd): boolean => {
    const text = iso(c);
    if (text <= start) return true;
    if (rule.until !== undefined && text > rule.until) return false;
    out.push(text);
    return out.length < limit;
  };
  switch (rule.freq) {
    case 'daily':
      for (let k = 1; k < 100_000; k++) if (!push(fromDayNum(dayNum(s) + k * rule.interval))) break;
      break;
    case 'weekly': {
      const set = new Set((rule.byDay ?? [weekdayName(s)]).map((w) => WEEKDAYS.indexOf(w)));
      const monday = dayNum(s) - weekdayOf(s);
      for (let n = dayNum(s) + 1; n < dayNum(s) + 100_000; n++) {
        const c = fromDayNum(n);
        if (Math.floor((n - monday) / 7) % rule.interval === 0 && set.has(weekdayOf(c)) && !push(c)) break;
      }
      break;
    }
    case 'monthly': {
      const idx0 = s.y * 12 + s.m - 1;
      for (let k = 0; k < 100_000; k++) {
        const idx = idx0 + k * rule.interval;
        const y = Math.floor(idx / 12);
        const m = (idx % 12) + 1;
        const rule_ = rule.monthly!;
        const d = 'dayOfMonth' in rule_ ? Math.min(rule_.dayOfMonth, dim(y, m)) : nthWeekdayDay(y, m, rule_.position, WEEKDAYS.indexOf(rule_.weekday));
        if (!push({ y, m, d })) break;
      }
      break;
    }
    case 'yearly':
      for (let k = 0; k < 10_000; k++) {
        const y = s.y + k * rule.interval;
        if (!push({ y, m: rule.yearly!.month, d: Math.min(rule.yearly!.day, dim(y, rule.yearly!.month)) })) break;
      }
      break;
  }
  return out;
}

/** After-completion: the local date of the completion plus the interval, clamped, worked out with month indexes. */
function oracleAfterCompletion(rule: RecurrenceRule, base: Ymd): string {
  if (rule.freq === 'daily') return iso(fromDayNum(dayNum(base) + rule.interval));
  if (rule.freq === 'weekly') return iso(fromDayNum(dayNum(base) + 7 * rule.interval));
  const months = rule.freq === 'monthly' ? rule.interval : 12 * rule.interval;
  const idx = base.y * 12 + base.m - 1 + months;
  const y = Math.floor(idx / 12);
  const m = (idx % 12) + 1;
  return iso({ y, m, d: Math.min(base.d, dim(y, m)) });
}

// ---- Independent oracle: zones ------------------------------------------------------------------------------------------------------------------------

const formatters = new Map<string, Intl.DateTimeFormat>();
function wallParts(ms: number, tz: string): { y: number; m: number; d: number; h: number; mi: number; s: number } {
  let f = formatters.get(tz);
  if (f === undefined) {
    f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    formatters.set(tz, f);
  }
  const out = { y: 0, m: 0, d: 0, h: 0, mi: 0, s: 0 };
  for (const p of f.formatToParts(new Date(ms))) {
    if (p.type === 'year') out.y = Number(p.value);
    else if (p.type === 'month') out.m = Number(p.value);
    else if (p.type === 'day') out.d = Number(p.value);
    else if (p.type === 'hour') out.h = Number(p.value) % 24;
    else if (p.type === 'minute') out.mi = Number(p.value);
    else if (p.type === 'second') out.s = Number(p.value);
  }
  return out;
}
const wallUtcMs = (ms: number, tz: string): number => {
  const p = wallParts(ms, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s);
};
const offsetMinutes = (ms: number, tz: string): number => Math.round((wallUtcMs(ms, tz) - ms) / MIN);
const wallOf = (ms: number, tz: string): { date: string; time: string } => {
  const p = wallParts(ms, tz);
  return { date: iso({ y: p.y, m: p.m, d: p.d }), time: `${pad2(p.h)}:${pad2(p.mi)}` };
};

const offsetSets = new Map<string, number[]>();
/** The distinct UTC offsets (minutes) in force within 36 hours of a local date: the candidates for resolving a wall time on it. */
function offsetsAround(date: string, tz: string): number[] {
  const key = `${tz}|${date}`;
  let set = offsetSets.get(key);
  if (set === undefined) {
    const noon = Date.parse(`${date}T12:00:00Z`);
    set = [...new Set(Array.from({ length: 13 }, (_, k) => offsetMinutes(noon + (k - 6) * 6 * 3_600_000, tz)))].sort((a, b) => a - b);
    offsetSets.set(key, set);
  }
  return set;
}

interface Resolved {
  /** False when the wall time is in a DST gap. */
  exists: boolean;
  /** The instant the engine contract names: the earliest of an overlap, the instant after the gap for a gap. */
  instantMs: number;
  /** How many distinct instants read as this wall time (2 in an overlap, 0 in a gap). */
  occurrences: number;
  /** The size of the gap in minutes (0 when the wall time exists). */
  gapMinutes: number;
  /** The overlap's later instant, or `null`. */
  laterMs: number | null;
}

function resolveWall(date: string, time: string, tz: string): Resolved {
  const wall = Date.parse(`${date}T${time}:00Z`);
  const offsets = offsetsAround(date, tz);
  const candidates = [...new Set(offsets.map((o) => wall - o * MIN))].filter((ms) => wallUtcMs(ms, tz) === wall).sort((a, b) => a - b);
  if (candidates.length > 0) return { exists: true, instantMs: candidates[0]!, occurrences: candidates.length, gapMinutes: 0, laterMs: candidates.length > 1 ? candidates[candidates.length - 1]! : null };
  // A gap: the offset before the jump is the smaller one, and the wall time moves forward by the jump.
  return { exists: false, instantMs: wall - offsets[0]! * MIN, occurrences: 0, gapMinutes: offsets[offsets.length - 1]! - offsets[0]!, laterMs: null };
}
const instantIso = (r: Resolved): string => new Date(r.instantMs).toISOString();

interface Transition { afterMs: number; date: string; minuteOfDay: number; deltaMinutes: number }
const transitionCache = new Map<string, Transition[]>();
/** The DST transitions of a zone between two dates, found by scanning the offset at each UTC midnight and bisecting to the minute. */
function transitionsOf(tz: string, from: string, days: number): Transition[] {
  const key = `${tz}|${from}|${days}`;
  const cached = transitionCache.get(key);
  if (cached !== undefined) return cached;
  const startMs = Date.parse(`${from}T00:00:00Z`);
  const out: Transition[] = [];
  let prevMs = startMs;
  let prevOffset = offsetMinutes(prevMs, tz);
  for (let i = 1; i <= days; i++) {
    const ms = startMs + i * DAY;
    const offset = offsetMinutes(ms, tz);
    if (offset !== prevOffset) {
      let lo = prevMs;
      let hi = ms;
      while (hi - lo > MIN) {
        const mid = lo + Math.floor((hi - lo) / 2 / MIN) * MIN;
        if (offsetMinutes(mid, tz) === prevOffset) lo = mid;
        else hi = mid;
      }
      const wall = wallOf(hi, tz);
      out.push({ afterMs: hi, date: wall.date, minuteOfDay: minutesOf(wall.time), deltaMinutes: offset - prevOffset });
    }
    prevMs = ms;
    prevOffset = offset;
  }
  transitionCache.set(key, out);
  return out;
}

// ---- Zones and generators -----------------------------------------------------------------------------------------------------------------------------

interface Zone { tz: string; from: string; days: number; gapMinutes: number }
const ZONES: Zone[] = [
  { tz: 'America/New_York', from: '2025-01-01', days: 1095, gapMinutes: 60 },
  { tz: 'Europe/London', from: '2025-01-01', days: 1095, gapMinutes: 60 },
  { tz: 'Australia/Lord_Howe', from: '2025-01-01', days: 1095, gapMinutes: 30 },
  { tz: 'Pacific/Chatham', from: '2025-01-01', days: 1095, gapMinutes: 60 },
  { tz: 'Asia/Kolkata', from: '2025-01-01', days: 1095, gapMinutes: 0 },
  { tz: 'America/Sao_Paulo', from: '2017-06-01', days: 1095, gapMinutes: 60 },
];
const NOW = '2026-12-14T12:00:00.000Z';
const WALL_TIMES = ['00:00', '00:30', '01:00', '01:30', '02:00', '02:15', '02:30', '02:45', '03:00', '03:30', '09:00', '12:00', '23:59'];

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

/** A random valid FIXED rule, anchored to `start` (a weekly, monthly or yearly rule with no explicit day takes it from the start, as `parseRecurrencePhrase` does). */
function randomRule(r: () => number, start: string, options: { count?: boolean; until?: boolean } = {}): RecurrenceRule {
  const freq = pickFrom(r, ['daily', 'weekly', 'monthly', 'yearly'] as const);
  const wide = r() < 0.5;
  const interval = !wide ? 1 : freq === 'daily' ? int(r, 2, 40) : freq === 'weekly' ? int(r, 2, 5) : freq === 'monthly' ? int(r, 2, 13) : int(r, 2, 5);
  const rule: RecurrenceRule = { freq, interval, mode: 'fixed' };
  if (freq === 'weekly' && r() < 0.6) rule.byDay = WEEKDAYS.filter(() => r() < 0.35) as Weekday[];
  if (rule.byDay !== undefined && rule.byDay.length === 0) rule.byDay = [pickFrom(r, WEEKDAYS)];
  if (freq === 'monthly' && r() < 0.65) {
    rule.monthly = r() < 0.5 ? { dayOfMonth: pickFrom(r, [1, 15, 28, 29, 30, 31]) } : { position: pickFrom(r, [1, 2, 3, 4, -1] as MonthlyPosition[]), weekday: pickFrom(r, WEEKDAYS) };
  }
  if (freq === 'yearly' && r() < 0.5) {
    const month = int(r, 1, 12);
    rule.yearly = { month, day: int(r, 1, dim(2024, month)) };
  }
  if (options.count !== false && r() < 0.25) rule.count = int(r, 1, 12);
  else if (options.until !== false && r() < 0.3) rule.until = addDaysIso(start, int(r, 0, 500));
  return anchorRecurrence(rule, start);
}

/** A start date inside a zone's window; half the time within three weeks before one of its DST transitions. */
function randomStart(r: () => number, zone: Zone): string {
  const transitions = transitionsOf(zone.tz, zone.from, zone.days);
  if (transitions.length > 0 && r() < 0.5) return addDaysIso(pickFrom(r, transitions).date, -int(r, 0, 21));
  return addDaysIso(zone.from, int(r, 0, zone.days - 1));
}

// ---- The series check ------------------------------------------------------------------------------------------------------------------------------------

interface Start { date: string; time: string; tz: string }

/** Walks the engine from `start`, one `nextOccurrence` per step, asserting purity on every call. */
function walk(rule: RecurrenceRule, start: Start, steps: number): { items: RecurrenceNext[]; ended: boolean } {
  const frozen = deepFreeze(structuredClone(rule));
  const items: RecurrenceNext[] = [];
  let prev = start.date;
  for (let i = 0; i < steps; i++) {
    const input = deepFreeze({ due: { date: prev, time: start.time, tz: start.tz }, now: NOW, tz: start.tz, occurrencesSoFar: i + 1 });
    const first = nextOccurrence(frozen, input);
    expect(nextOccurrence(frozen, input), 'pure: the same input gives the same answer').toEqual(first);
    if (first === null) return { items, ended: true };
    items.push(first);
    prev = first.date;
  }
  return { items, ended: false };
}

/** Every invariant of one rule x zone x start, against the oracle. Returns the occurrences. */
function checkSeries(rule: RecurrenceRule, start: Start, steps = 15): RecurrenceNext[] {
  const label = `${formatRecurrence(rule)} from ${start.date} ${start.time} in ${start.tz}`;
  const text = formatRecurrence(rule);
  expect(text, label).not.toBe('');
  const back = parseRecurrence(text);
  expect(back.ok, label).toBe(true);
  if (back.ok) expect(back.rule, `round trip ${label}`).toEqual({ ...rule, ...(rule.byDay === undefined ? {} : { byDay: [...rule.byDay].sort((a, b) => WEEKDAYS.indexOf(a) - WEEKDAYS.indexOf(b)) }) });

  const { items, ended } = walk(rule, start, steps);
  const dates = oracleDates(rule, start.date, steps);
  expect(items.map((i) => i.date), label).toEqual(dates);
  expect(ended, `ended ${label}`).toBe(dates.length < steps);
  if (rule.count !== undefined && rule.count - 1 < steps) {
    expect(items.length + 1, `COUNT ${rule.count}: exactly count occurrences including the first ${label}`).toBe(rule.count);
    expect(ended).toBe(true);
  }
  if (rule.until !== undefined) for (const item of items) expect(item.date <= rule.until, `UNTIL inclusive ${label}`).toBe(true);

  let prevDate = start.date;
  let prevMs = resolveWall(start.date, start.time, start.tz).instantMs;
  for (const item of items) {
    const where = `${item.date} ${label}`;
    expect(item.date > prevDate, `dates increase ${where}`).toBe(true);
    expect(item.time, where).toBe(start.time); // the intended wall time is always kept
    expect(item.tz, where).toBe(start.tz);
    const expected = resolveWall(item.date, start.time, start.tz);
    expect(item.instant, `instant ${where}`).toBe(instantIso(expected));
    const ms = Date.parse(item.instant as string);
    expect(ms > prevMs, `instants increase ${where}`).toBe(true);
    const wall = wallOf(ms, start.tz);
    expect(wall.date, where).toBe(item.date);
    if (expected.exists) expect(wall.time, `the same wall time is kept ${where}`).toBe(start.time);
    else expect(minutesOf(wall.time), `a gap moves forward by the gap ${where}`).toBe(minutesOf(start.time) + expected.gapMinutes);
    if (expected.occurrences === 2) expect(ms, `an overlap takes the earlier instant ${where}`).toBeLessThan(expected.laterMs as number);
    prevDate = item.date;
    prevMs = ms;
  }
  return items;
}

// ---- The matrix ---------------------------------------------------------------------------------------------------------------------------------------------

describe.each(ZONES.map((zone, index) => ({ ...zone, index })))('recurrence across DST in $tz', (zone) => {
  const start = (r: () => number): Start => ({ date: randomStart(r, zone), time: pickFrom(r, WALL_TIMES), tz: zone.tz });

  it('the seeded matrix of fixed rules matches the oracle (dates, wall times, instants, round trip, purity, COUNT, UNTIL)', () => {
    const r = mulberry32(1024_000 + zone.index);
    for (let i = 0; i < 90; i++) {
      const s = start(r);
      checkSeries(randomRule(r, s.date), s, 15);
    }
  }, 120_000);

  it('after-completion counts from the completion local date at the due wall time, in the zone', () => {
    const r = mulberry32(1024_100 + zone.index);
    for (let i = 0; i < 80; i++) {
      const s = start(r);
      const freq = pickFrom(r, ['daily', 'weekly', 'monthly', 'yearly'] as const);
      const rule: RecurrenceRule = { freq, interval: freq === 'daily' ? int(r, 1, 40) : int(r, 1, 6), mode: 'after-completion' };
      if (r() < 0.3) rule.count = int(r, 1, 5);
      const so = rule.count === undefined ? int(r, 1, 3) : int(r, 1, rule.count);
      const completedMs = Date.parse(`${s.date}T00:00:00Z`) + int(r, 0, 400 * 24 * 60) * MIN;
      const completedAt = new Date(completedMs).toISOString();
      const base = parseIso(wallOf(completedMs, zone.tz).date);
      const date = oracleAfterCompletion(rule, base);
      const expectNull = rule.count !== undefined && so + 1 > rule.count;
      const label = `${formatRecurrence(rule)} completed ${completedAt} (so ${so}) in ${zone.tz}`;
      const input = { due: { date: s.date, time: s.time, tz: zone.tz }, completedAt, now: NOW, tz: zone.tz, occurrencesSoFar: so };
      const got = nextOccurrence(rule, input);
      expect(nextOccurrence(rule, input), `pure ${label}`).toEqual(got);
      if (expectNull) {
        expect(got, label).toBeNull();
        continue;
      }
      const expected = resolveWall(date, s.time, zone.tz);
      expect(got, label).toEqual({ date, time: s.time, tz: zone.tz, instant: instantIso(expected) });
      // It ignores the old due entirely: a different old due gives the same next one.
      expect(nextOccurrence(rule, { ...input, due: { date: '2020-01-01', time: s.time, tz: zone.tz } }), label).toEqual(got);
      // nextOccurrenceAfter has no schedule to skip along: it is one step from `now`.
      const viaAfter = nextOccurrenceAfter(rule, { ...input, now: completedAt });
      expect(viaAfter, label).toEqual(got);
    }
  }, 120_000);

  it('nextOccurrenceAfter returns the first oracle occurrence strictly after now, counting every skipped slot', () => {
    const r = mulberry32(1024_200 + zone.index);
    for (let i = 0; i < 80; i++) {
      const s = start(r);
      const rule = randomRule(r, s.date);
      const nowMs = Date.parse(`${s.date}T00:00:00Z`) + int(r, -3 * 24 * 60, 150 * 24 * 60) * MIN;
      const now = new Date(nowMs).toISOString();
      const label = `${formatRecurrence(rule)} from ${s.date} ${s.time} in ${zone.tz}, now ${now}`;
      const input = { due: { date: s.date, time: s.time, tz: zone.tz }, now, tz: zone.tz, occurrencesSoFar: 1 };
      const got = nextOccurrenceAfter(rule, input);
      expect(nextOccurrenceAfter(rule, input), `pure ${label}`).toEqual(got);
      const dates = oracleDates(rule, s.date, 500);
      const expected = dates.find((d) => resolveWall(d, s.time, zone.tz).instantMs > nowMs);
      if (expected === undefined) {
        expect(got, `exhausted ${label}`).toBeNull();
        continue;
      }
      expect(got?.date, label).toBe(expected);
      expect(got?.instant, label).toBe(instantIso(resolveWall(expected, s.time, zone.tz)));
      expect(Date.parse(got?.instant as string), `strictly after now ${label}`).toBeGreaterThan(nowMs);
    }
  }, 120_000);

  it('an instant due is read in the owner zone and gives the same next occurrence as its wall time, through makeAdvanceDue too', () => {
    const r = mulberry32(1024_300 + zone.index);
    for (let i = 0; i < 70; i++) {
      const base = Date.parse(`${randomStart(r, zone)}T00:00:00Z`) + int(r, 0, 24 * 60 - 1) * MIN;
      const dueInstant = new Date(base).toISOString();
      const wall = wallOf(base, zone.tz);
      const rule = randomRule(r, wall.date);
      const label = `${formatRecurrence(rule)} due ${dueInstant} in ${zone.tz}`;
      const viaInstant = nextOccurrence(rule, { due: dueInstant, now: NOW, tz: zone.tz });
      const viaWall = nextOccurrence(rule, { due: { date: wall.date, time: wall.time, tz: zone.tz }, now: NOW, tz: zone.tz });
      expect(viaInstant, label).toEqual(viaWall);
      const oracle = oracleDates(rule, wall.date, 1)[0];
      expect(viaInstant?.date, label).toBe(oracle);
      expect(makeAdvanceDue(rule, { tz: zone.tz, now: NOW })(dueInstant), label).toBe(viaInstant?.instant ?? null);
      expect(makeAdvanceDue(formatRecurrence(rule), { tz: zone.tz, now: NOW })(wall.date), label).toBe(oracleDates(rule, wall.date, 1)[0] ?? null);
    }
  }, 120_000);

  if (zone.gapMinutes === 0) {
    it('has no transitions and never shifts a wall time', () => {
      expect(transitionsOf(zone.tz, zone.from, zone.days)).toEqual([]);
      for (const time of ['00:00', '02:30', '23:59']) for (const day of ['2026-03-08', '2026-10-25', '2026-11-01']) expect(resolveWall(day, time, zone.tz).exists).toBe(true);
    });
  } else {
    it('finds the zone DST transitions by scanning, with the expected jump size', () => {
      const transitions = transitionsOf(zone.tz, zone.from, zone.days);
      expect(transitions.length).toBeGreaterThanOrEqual(zone.tz === 'America/Sao_Paulo' ? 3 : 5);
      for (const t of transitions) expect(Math.abs(t.deltaMinutes)).toBe(zone.gapMinutes);
      expect(transitions.some((t) => t.deltaMinutes > 0)).toBe(true);
      expect(transitions.some((t) => t.deltaMinutes < 0)).toBe(true);
      if (zone.tz === 'America/Sao_Paulo') expect(transitions.every((t) => t.date <= '2019-03-01')).toBe(true); // DST ended after the 2019-02 fall back
    });

    it('moves a gap wall time forward and takes the earlier instant of an overlap, for every transition and every frequency', () => {
      const transitions = transitionsOf(zone.tz, zone.from, zone.days);
      for (const t of transitions) {
        const probes: number[] = [];
        if (t.deltaMinutes > 0) {
          const gap = t.deltaMinutes;
          const first = t.minuteOfDay - gap;
          for (const m of [first, first + Math.floor(gap / 2), t.minuteOfDay - 1, t.minuteOfDay, first - 1]) if (m >= 0 && m < 1440) probes.push(m);
        } else {
          const overlap = -t.deltaMinutes;
          for (const m of [t.minuteOfDay, t.minuteOfDay + Math.floor(overlap / 2), t.minuteOfDay + overlap - 1, t.minuteOfDay - 1, t.minuteOfDay + overlap]) if (m >= 0 && m < 1440) probes.push(m);
        }
        const T = parseIso(t.date);
        for (const minute of probes) {
          const time = hhmm(minute);
          const resolved = resolveWall(t.date, time, zone.tz);
          const inGap = t.deltaMinutes > 0 && minute >= t.minuteOfDay - t.deltaMinutes && minute < t.minuteOfDay;
          const inOverlap = t.deltaMinutes < 0 && minute >= t.minuteOfDay && minute < t.minuteOfDay - t.deltaMinutes;
          expect(resolved.exists, `${t.date} ${time} ${zone.tz}: exists`).toBe(!inGap);
          expect(resolved.occurrences, `${t.date} ${time} ${zone.tz}: occurrences`).toBe(inGap ? 0 : inOverlap ? 2 : 1);
          const rules: Array<[RecurrenceRule, string, number]> = [
            [{ freq: 'daily', interval: 1, mode: 'fixed' }, addDaysIso(t.date, -1), 3],
            [{ freq: 'weekly', interval: 1, mode: 'fixed', byDay: [weekdayName(T)] }, addDaysIso(t.date, -10), 3],
            [{ freq: 'monthly', interval: 1, mode: 'fixed', monthly: { dayOfMonth: T.d } }, addDaysIso(t.date, -45), 3],
            [{ freq: 'yearly', interval: 1, mode: 'fixed', yearly: { month: T.m, day: T.d } }, addDaysIso(t.date, -800), 4],
          ];
          for (const [rule, from, steps] of rules) {
            const items = checkSeries(rule, { date: from, time, tz: zone.tz }, steps);
            const onTransition = items.find((item) => item.date === t.date);
            expect(onTransition, `${formatRecurrence(rule)} reaches ${t.date}`).toBeDefined();
            expect(onTransition?.time).toBe(time);
            expect(onTransition?.instant).toBe(instantIso(resolved));
            if (inGap) expect(minutesOf(wallOf(Date.parse(onTransition?.instant as string), zone.tz).time)).toBe(minute + t.deltaMinutes);
            if (inOverlap) expect(Date.parse(onTransition?.instant as string)).toBeLessThan(resolved.laterMs as number);
          }
        }
      }
    }, 120_000);
  }
});

// ---- Targeted shapes across all zones --------------------------------------------------------------------------------------------------------------------

describe('leap days, month ends, last weekdays and year boundaries in every zone', () => {
  const rule = (text: string): RecurrenceRule => {
    const r = parseRecurrence(text);
    if (!r.ok) throw new Error(`bad rule ${text}: ${r.code}`);
    return r.rule;
  };

  it('yearly on Feb 29 is Feb 28 in a common year and Feb 29 again in a leap year (century rule included)', () => {
    for (const zone of ZONES) {
      for (const time of ['00:30', '02:30', '09:00']) {
        const start = { date: '2024-02-29', time, tz: zone.tz };
        const every = checkSeries(rule('FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29'), start, 20);
        expect(every.map((i) => i.date)).toEqual(Array.from({ length: 20 }, (_, k) => `${2025 + k}-02-${isLeapYear(2025 + k) ? 29 : 28}`));
        const leapOnly = checkSeries(rule('FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29;INTERVAL=4'), start, 8);
        expect(leapOnly.map((i) => i.date)).toEqual(['2028-02-29', '2032-02-29', '2036-02-29', '2040-02-29', '2044-02-29', '2048-02-29', '2052-02-29', '2056-02-29']);
      }
      const century = checkSeries(rule('FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29;INTERVAL=4'), { date: '2096-02-29', time: '09:00', tz: zone.tz }, 3);
      expect(century.map((i) => i.date)).toEqual(['2100-02-28', '2104-02-29', '2108-02-29']); // 2100 is not a leap year
    }
  });

  it('monthly on the 29th, 30th and 31st clamps to the month end and returns to the day without drifting', () => {
    for (const zone of ZONES) {
      for (const day of [29, 30, 31]) {
        const items = checkSeries(rule(`FREQ=MONTHLY;BYMONTHDAY=${day}`), { date: '2027-01-01', time: '02:30', tz: zone.tz }, 40);
        // Closed form, independent of the oracle's loop: month k after Jan 2027.
        const expected = Array.from({ length: 40 }, (_, k) => {
          const idx = 2027 * 12 + k;
          const y = Math.floor(idx / 12);
          const m = (idx % 12) + 1;
          return `${y}-${pad2(m)}-${pad2(Math.min(day, dim(y, m)))}`;
        });
        expect(items.map((i) => i.date)).toEqual(expected);
      }
    }
    const feb = checkSeries(rule('FREQ=MONTHLY;BYMONTHDAY=31'), { date: '2028-01-31', time: '09:00', tz: 'UTC' }, 3);
    expect(feb.map((i) => i.date)).toEqual(['2028-02-29', '2028-03-31', '2028-04-30']);
  });

  it('the last and nth weekday of the month lands on the right weekday, including on DST Sundays', () => {
    for (const zone of ZONES) {
      for (const weekday of WEEKDAYS) {
        for (const position of [-1, 1, 2, 3, 4] as const) {
          const text = `FREQ=MONTHLY;BYDAY=${position}${weekday}`;
          const items = checkSeries(rule(text), { date: '2026-01-01', time: '01:30', tz: zone.tz }, 28);
          for (const item of items) {
            const c = parseIso(item.date);
            expect(weekdayName(c), `${text} ${item.date}`).toBe(weekday);
            if (position === -1) expect(c.d + 7 > dim(c.y, c.m), `${text} ${item.date} is the last one`).toBe(true);
            else expect(Math.floor((c.d - 1) / 7) + 1, `${text} ${item.date}`).toBe(position);
          }
        }
      }
    }
    // The last Sunday of March in London is the spring-forward day: 01:30 does not exist, and 02:30 BST is its instant.
    const gap = checkSeries(rule('FREQ=MONTHLY;BYDAY=-1SU'), { date: '2026-02-01', time: '01:30', tz: 'Europe/London' }, 2);
    expect(gap[0]).toEqual({ date: '2026-02-22', time: '01:30', tz: 'Europe/London', instant: '2026-02-22T01:30:00.000Z' });
    expect(gap[1]).toEqual({ date: '2026-03-29', time: '01:30', tz: 'Europe/London', instant: '2026-03-29T01:30:00.000Z' }); // 02:30 BST
    // The last Sunday of October is the fall-back day: 01:30 occurs twice and the BST one (00:30Z) is first.
    const overlap = checkSeries(rule('FREQ=MONTHLY;BYDAY=-1SU'), { date: '2026-09-01', time: '01:30', tz: 'Europe/London' }, 2);
    expect(overlap[1]).toEqual({ date: '2026-10-25', time: '01:30', tz: 'Europe/London', instant: '2026-10-25T00:30:00.000Z' });
  });

  it('daily, weekly and monthly series cross the year boundary in every zone', () => {
    for (const zone of ZONES) {
      const t = { time: '02:30', tz: zone.tz };
      expect(checkSeries(rule('FREQ=DAILY'), { date: '2026-12-28', ...t }, 8).map((i) => i.date)).toEqual(['2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04', '2027-01-05']);
      expect(checkSeries(rule('FREQ=WEEKLY;BYDAY=SA,MO;INTERVAL=2'), { date: '2026-12-26', ...t }, 4).map((i) => i.date)).toEqual(['2027-01-04', '2027-01-09', '2027-01-18', '2027-01-23']);
      expect(checkSeries(anchorRecurrence(rule('FREQ=MONTHLY;INTERVAL=2'), '2026-11-30'), { date: '2026-11-30', ...t }, 2).map((i) => i.date)).toEqual(['2027-01-30', '2027-03-30']);
      expect(checkSeries(rule('FREQ=YEARLY;BYMONTH=12;BYMONTHDAY=31'), { date: '2026-12-31', ...t }, 3).map((i) => i.date)).toEqual(['2027-12-31', '2028-12-31', '2029-12-31']);
    }
  });

  it('INTERVAL greater than one steps whole intervals, in every frequency', () => {
    const t = { time: '09:00', tz: 'America/New_York' };
    expect(checkSeries(rule('FREQ=DAILY;INTERVAL=17'), { date: '2026-02-20', ...t }, 3).map((i) => i.date)).toEqual(['2026-03-09', '2026-03-26', '2026-04-12']);
    expect(checkSeries(rule('FREQ=WEEKLY;BYDAY=MO,WE;INTERVAL=3'), { date: '2026-03-02', ...t }, 4).map((i) => i.date)).toEqual(['2026-03-04', '2026-03-23', '2026-03-25', '2026-04-13']);
    expect(checkSeries(rule('FREQ=MONTHLY;BYDAY=2TU;INTERVAL=5'), { date: '2026-01-13', ...t }, 3).map((i) => i.date)).toEqual(['2026-06-09', '2026-11-10', '2027-04-13']);
    expect(checkSeries(rule('FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=8;INTERVAL=3'), { date: '2023-03-08', ...t }, 3).map((i) => i.date)).toEqual(['2026-03-08', '2029-03-08', '2032-03-08']);
  });

  it('COUNT n produces exactly n occurrences then null, and UNTIL is inclusive, in every zone and frequency', () => {
    const shapes = ['FREQ=DAILY', 'FREQ=WEEKLY;BYDAY=TU,TH', 'FREQ=MONTHLY;BYMONTHDAY=31', 'FREQ=MONTHLY;BYDAY=-1FR', 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29'];
    for (const zone of ZONES) {
      for (const shape of shapes) {
        const open = rule(shape);
        const start = { date: '2026-03-06', time: '02:30', tz: zone.tz };
        const all = oracleDates(open, start.date, 8);
        for (const n of [1, 2, 3, 5]) {
          const items = checkSeries({ ...open, count: n }, start, 12);
          expect(items.length + 1, `${shape};COUNT=${n} in ${zone.tz}`).toBe(n);
          // The next call after the last one is null, whatever `occurrencesSoFar` says beyond it.
          const last = items[items.length - 1]?.date ?? start.date;
          expect(nextOccurrence({ ...open, count: n }, { due: { date: last, time: start.time, tz: zone.tz }, now: NOW, tz: zone.tz, occurrencesSoFar: n })).toBeNull();
          expect(nextOccurrence({ ...open, count: n }, { due: { date: last, time: start.time, tz: zone.tz }, now: NOW, tz: zone.tz, occurrencesSoFar: n + 7 })).toBeNull();
        }
        for (const k of [1, 2, 3]) {
          const until = all[k - 1] as string;
          expect(checkSeries({ ...open, until }, start, 12).map((i) => i.date), `${shape};UNTIL=${until}`).toEqual(all.slice(0, k));
          expect(checkSeries({ ...open, until: addDaysIso(until, -1) }, start, 12).map((i) => i.date)).toEqual(all.slice(0, k - 1));
        }
      }
    }
  });

  it('a series started inside a gap keeps its intended wall time when the wall time is carried, and drifts once when only the instant is stored', () => {
    const tz = 'America/New_York';
    const daily = rule('FREQ=DAILY');
    // Carried wall time: 02:30 on 2026-03-08 does not exist (03:30 EDT) but the next day is 02:30 EDT again.
    const carried = checkSeries(daily, { date: '2026-03-07', time: '02:30', tz }, 3);
    expect(carried.map((i) => [i.date, i.time, i.instant])).toEqual([['2026-03-08', '02:30', '2026-03-08T07:30:00.000Z'], ['2026-03-09', '02:30', '2026-03-09T06:30:00.000Z'], ['2026-03-10', '02:30', '2026-03-10T06:30:00.000Z']]);
    // Instant only: the gap occurrence is stored as 03:30 EDT (07:30Z), so the series continues at 03:30 (documented one-time drift).
    const stored = nextOccurrence(daily, { due: '2026-03-08T07:30:00.000Z', now: NOW, tz });
    expect(stored).toEqual({ date: '2026-03-09', time: '03:30', tz, instant: '2026-03-09T07:30:00.000Z' });
    expect(makeAdvanceDue('FREQ=DAILY', { tz, now: NOW })('2026-03-08T07:30:00.000Z')).toBe('2026-03-09T07:30:00.000Z');
  });
});

// ---- Reminders on a time-zone change ----------------------------------------------------------------------------------------------------------------------

describe('reminders reschedule on a time-zone change', () => {
  const REM_NOW = '2026-01-01T00:00:00.000Z';
  const LATER = '2026-01-02T00:00:00.000Z';
  const OFFSETS = [0, 60, 1440];
  const settingsFor = (tz: string, allDayTime: string): ReminderSettings => deepFreeze({ defaultOffsetsMinutes: [...OFFSETS], ownerTz: tz, allDayTime });
  const ids = (task: string): string[] => OFFSETS.map((o) => `rem:${task}:${o === 0 ? 'due' : 'before'}:${o}`);
  const rem2026 = ZONES.filter((z) => z.from === '2025-01-01');

  it('pins a few instants by hand (the oracle and the engine agree with a calendar)', () => {
    const at = (tz: string, date: string, allDayTime = '09:00'): string | undefined => {
      const plan = computeTaskReminders({ id: 't', status: 'todo', due: date }, { defaultOffsetsMinutes: [0], ownerTz: tz, allDayTime }, [], REM_NOW);
      return plan.reminders[0]?.at;
    };
    expect(at('America/New_York', '2026-03-08')).toBe('2026-03-08T13:00:00.000Z'); // EDT, the spring-forward day
    expect(at('America/New_York', '2026-03-07')).toBe('2026-03-07T14:00:00.000Z'); // EST
    expect(at('Asia/Kolkata', '2026-03-08')).toBe('2026-03-08T03:30:00.000Z');
    expect(at('Australia/Lord_Howe', '2026-10-04')).toBe('2026-10-03T22:00:00.000Z'); // +11:00
    expect(at('Australia/Lord_Howe', '2026-10-03')).toBe('2026-10-02T22:30:00.000Z'); // +10:30
    expect(at('Pacific/Chatham', '2026-09-27')).toBe('2026-09-26T19:15:00.000Z'); // +13:45
    expect(at('America/Sao_Paulo', '2026-03-08')).toBe('2026-03-08T12:00:00.000Z'); // no DST since 2019
    expect(at('America/New_York', '2026-03-08', '02:30')).toBe('2026-03-08T07:30:00.000Z'); // in the gap: 03:30 EDT
  });

  it('moves an all-day due with the owner zone, keeps the state of a fired reminder, and re-arms the pending ones in order', () => {
    const r = mulberry32(1024_400);
    for (const from of rem2026) {
      for (const to of rem2026) {
        if (from.tz === to.tz) continue;
        for (let k = 0; k < 4; k++) {
          const pool = [...transitionsOf(from.tz, '2026-01-01', 365), ...transitionsOf(to.tz, '2026-01-01', 365)];
          const date = pool.length > 0 && r() < 0.6 ? pickFrom(r, pool).date : addDaysIso('2026-01-05', int(r, 0, 350));
          const time = pickFrom(r, ['09:00', '00:30', '01:30', '02:30', '23:45']);
          const label = `${date} ${time} ${from.tz} -> ${to.tz}`;
          const task: ReminderTask = { id: 't1', status: 'todo', due: date };
          const before = computeTaskReminders(task, settingsFor(from.tz, time), [], REM_NOW).reminders;
          const oldBase = resolveWall(date, time, from.tz).instantMs;
          expect(before.map((x) => x.id), label).toEqual(ids('t1'));
          expect(before.map((x) => Date.parse(x.at)), label).toEqual(OFFSETS.map((o) => oldBase - o * MIN));
          // The due reminder has fired: a zone change moves its instant but never alerts the owner twice.
          const existing: Reminder[] = before.map((x) => (x.kind === 'due' ? { ...x, state: 'fired' as const } : x));
          const plan = reschedulePlan([task], existing, settingsFor(from.tz, time), { kind: 'zone-changed', newTz: to.tz }, LATER);
          const newBase = resolveWall(date, time, to.tz).instantMs;
          const moved = newBase !== oldBase;
          expect(plan.removeIds, label).toEqual([]);
          const changed = new Map(plan.reminders.map((x) => [x.id, x]));
          expect(changed.size === 0, `${label}: only a moved instant changes a row`).toBe(!moved);
          const after = existing.map((x, i) => {
            const c = changed.get(x.id);
            const expectedAt = new Date(newBase - OFFSETS[i]! * MIN).toISOString();
            if (!moved) {
              expect(c, label).toBeUndefined();
              return x;
            }
            expect(c?.at, `${label} ${x.id}`).toBe(expectedAt);
            expect(c?.state, `${label} ${x.id} keeps its state`).toBe(x.state);
            expect(c?.updatedAt).toBe(LATER);
            return c as Reminder;
          });
          const rearm = after.filter((x) => x.state === 'pending' && Date.parse(x.at) > Date.parse(LATER)).map((x) => ({ id: x.id, at: x.at, ms: Date.parse(x.at) }))
            .sort((a, b) => a.ms - b.ms || (a.id < b.id ? -1 : 1)).map(({ id, at }) => ({ id, at }));
          expect(plan.rearm, `${label}: re-arm`).toEqual(rearm);
          // Going back reproduces the original instants.
          const back = reschedulePlan([task], after, settingsFor(to.tz, time), { kind: 'zone-changed', newTz: from.tz }, LATER);
          const restored = new Map(after.map((x) => [x.id, x]));
          for (const x of back.reminders) restored.set(x.id, x);
          expect(ids('t1').map((id) => restored.get(id)?.at), `${label}: round trip`).toEqual(before.map((x) => x.at));
          // No change of zone or due: nothing to upsert, the clock-jump kind only re-arms.
          expect(reschedulePlan([task], before, settingsFor(from.tz, time), { kind: 'time-set' }, LATER).reminders, label).toEqual([]);
          expect(reschedulePlan([task], before, settingsFor(from.tz, time), { kind: 'zone-changed', newTz: from.tz }, LATER).reminders, label).toEqual([]);
          expect(reschedulePlan([task], before, settingsFor(from.tz, time), { kind: 'zone-changed', newTz: 'Not/AZone' }, LATER).reminders, label).toEqual([]);
        }
      }
    }
  });

  it('never moves the reminders of an absolute-instant due, whatever the zone', () => {
    const r = mulberry32(1024_500);
    for (let k = 0; k < 40; k++) {
      const from = pickFrom(r, ZONES);
      const to = pickFrom(r, ZONES);
      const due = new Date(Date.parse('2026-01-05T00:00:00Z') + int(r, 0, 350 * 24 * 60) * MIN).toISOString();
      const task: ReminderTask = { id: 'abs', status: 'todo', due };
      const label = `${due} ${from.tz} -> ${to.tz}`;
      const before = computeTaskReminders(task, settingsFor(from.tz, '09:00'), [], REM_NOW).reminders;
      expect(before.map((x) => Date.parse(x.at)), label).toEqual(OFFSETS.map((o) => Date.parse(due) - o * MIN)); // an absolute offset, even across a DST change
      const plan = reschedulePlan([task], before, settingsFor(from.tz, '09:00'), { kind: 'zone-changed', newTz: to.tz }, LATER);
      expect(plan.reminders, label).toEqual([]);
      expect(plan.removeIds, label).toEqual([]);
      expect(plan.rearm.map((x) => x.at), label).toEqual(before.map((x) => x.at).filter((at) => Date.parse(at) > Date.parse(LATER)).sort());
      expect(computeTaskReminders(task, settingsFor(to.tz, '09:00'), before, LATER).reminders, label).toEqual(before);
    }
  });

  it('a mixed list of tasks reschedules only the all-day ones, and a completed task drops its derived rows', () => {
    const settings = settingsFor('America/New_York', '09:00');
    const tasks: ReminderTask[] = [
      { id: 'allday', status: 'todo', due: '2026-03-08' },
      { id: 'instant', status: 'todo', due: '2026-03-08T14:00:00.000Z' },
      { id: 'done', status: 'todo', due: '2026-03-09' },
    ];
    const existing = tasks.flatMap((t) => computeTaskReminders(t, settings, [], REM_NOW).reminders);
    expect(existing.length).toBe(9);
    const plan = reschedulePlan([tasks[0]!, tasks[1]!, { ...tasks[2]!, status: 'done' }], existing, settings, { kind: 'zone-changed', newTz: 'Asia/Kolkata' }, LATER);
    expect(new Set(plan.reminders.map((x) => x.itemId))).toEqual(new Set(['allday']));
    expect(plan.removeIds).toEqual(ids('done').sort());
    const byId = new Map(plan.reminders.map((x) => [x.id, x.at]));
    expect(byId.get('rem:allday:due:0')).toBe('2026-03-08T03:30:00.000Z');
    expect(byId.get('rem:allday:before:60')).toBe('2026-03-08T02:30:00.000Z');
    expect(byId.get('rem:allday:before:1440')).toBe('2026-03-07T03:30:00.000Z');
  });
});
