import { describe, expect, it } from 'vitest';
import {
  anchorRecurrence, formatRecurrence, makeAdvanceDue, nextOccurrence, nextOccurrenceAfter, parseRecurrence, parseRecurrencePhrase, validateRecurrenceRule, validateRecurrenceValue, WEEKDAYS, zonedWallToInstant,
} from './recurrence.js';
import type { RecurrenceRule, Weekday } from './recurrence.js';
import { completeTask } from './task.js';

/** mulberry32, so the fuzz is reproducible. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rule = (text: string): RecurrenceRule => {
  const r = parseRecurrence(text);
  if (!r.ok) throw new Error(`bad rule ${text}: ${r.code}`);
  return r.rule;
};
const NOW = '2026-12-14T12:00:00.000Z';
const date = (text: string, due: string, extra: { tz?: string; so?: number; completedAt?: string; now?: string } = {}): string | null => {
  const input = { due, now: extra.now ?? NOW, tz: extra.tz ?? 'UTC', ...(extra.so !== undefined ? { occurrencesSoFar: extra.so } : {}), ...(extra.completedAt !== undefined ? { completedAt: extra.completedAt } : {}) };
  return nextOccurrence(rule(text), input)?.date ?? null;
};
const walls = (text: string, due: { date: string; time: string; tz: string }) => {
  const n = nextOccurrence(rule(text), { due, now: NOW, tz: due.tz });
  return n === null ? null : [n.date, n.time, n.instant];
};

describe('parse and format', () => {
  it('round-trips the documented form', () => {
    const text = 'FREQ=WEEKLY;BYDAY=MO,WE;INTERVAL=2;COUNT=5;MODE=AFTER';
    expect(parseRecurrence(text).ok).toBe(false); // after-completion with BYDAY conflicts
    const ok = 'FREQ=WEEKLY;BYDAY=MO,WE;INTERVAL=2;COUNT=5';
    expect(formatRecurrence(rule(ok))).toBe(ok);
    expect(formatRecurrence(rule('FREQ=DAILY;INTERVAL=3;UNTIL=20271231;MODE=AFTER'))).toBe('FREQ=DAILY;INTERVAL=3;UNTIL=20271231;MODE=AFTER');
    expect(formatRecurrence(rule('FREQ=MONTHLY;BYDAY=-1FR'))).toBe('FREQ=MONTHLY;BYDAY=-1FR');
    expect(formatRecurrence(rule('FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29'))).toBe('FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29');
    expect(formatRecurrence(rule('FREQ=WEEKLY;BYDAY=WE,MO;INTERVAL=1;MODE=FIXED'))).toBe('FREQ=WEEKLY;BYDAY=MO,WE');
  });

  it('refuses what is outside the subset with a typed code', () => {
    const code = (t: string) => {
      const r = parseRecurrence(t);
      return r.ok ? 'ok' : r.code;
    };
    expect(code('')).toBe('empty');
    expect(code('x'.repeat(201))).toBe('too-long');
    expect(code('FREQ')).toBe('syntax');
    expect(code('FREQ=HOURLY')).toBe('freq');
    expect(code('INTERVAL=2')).toBe('freq');
    expect(code('FREQ=DAILY;FREQ=DAILY')).toBe('duplicate-key');
    expect(code('FREQ=DAILY;BYSETPOS=1')).toBe('unknown-key');
    expect(code('FREQ=DAILY;INTERVAL=0')).toBe('interval');
    expect(code('FREQ=DAILY;INTERVAL=1000')).toBe('interval');
    expect(code('FREQ=DAILY;COUNT=0')).toBe('count');
    expect(code('FREQ=DAILY;COUNT=2;UNTIL=20270101')).toBe('count-and-until');
    expect(code('FREQ=DAILY;UNTIL=20270230')).toBe('until');
    expect(code('FREQ=DAILY;BYDAY=MO')).toBe('conflict');
    expect(code('FREQ=WEEKLY;BYDAY=XX')).toBe('byday');
    expect(code('FREQ=WEEKLY;BYDAY=MO,MO')).toBe('byday');
    expect(code('FREQ=WEEKLY;BYDAY=1MO')).toBe('byday');
    expect(code('FREQ=MONTHLY;BYMONTHDAY=32')).toBe('bymonthday');
    expect(code('FREQ=MONTHLY;BYMONTHDAY=15;BYDAY=1MO')).toBe('conflict');
    expect(code('FREQ=MONTHLY;BYDAY=5MO')).toBe('byday');
    expect(code('FREQ=YEARLY;BYMONTH=2')).toBe('conflict');
    expect(code('FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30')).toBe('bymonthday');
    expect(code('FREQ=YEARLY;BYMONTH=13;BYMONTHDAY=1')).toBe('bymonth');
    expect(code('FREQ=DAILY;MODE=SOON')).toBe('mode');
    expect(code('freq=daily')).toBe('unknown-key');
    expect(code('FREQ=MONTHLY;BYMONTHDAY=15;MODE=AFTER')).toBe('conflict');
  });

  it('validates a stored value', () => {
    expect(validateRecurrenceValue('FREQ=DAILY').ok).toBe(true);
    expect(validateRecurrenceValue(5).ok).toBe(false);
    expect(validateRecurrenceValue(null).ok).toBe(false);
    expect(validateRecurrenceRule({ freq: 'daily', interval: 1, mode: 'fixed' })).toBeNull();
    expect(validateRecurrenceRule({ freq: 'daily', interval: 1.5, mode: 'fixed' })).toBe('interval');
  });

  function randomRule(r: () => number): RecurrenceRule {
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
    const freq = pick(['daily', 'weekly', 'monthly', 'yearly'] as const);
    const out: RecurrenceRule = { freq, interval: 1 + Math.floor(r() * 999), mode: 'fixed' };
    if (r() < 0.2) out.mode = 'after-completion';
    if (out.mode === 'fixed') {
      if (freq === 'weekly' && r() < 0.8) out.byDay = WEEKDAYS.filter(() => r() < 0.4) as Weekday[];
      if (out.byDay !== undefined && out.byDay.length === 0) out.byDay = [pick(WEEKDAYS)];
      if (freq === 'monthly' && r() < 0.8) out.monthly = r() < 0.5 ? { dayOfMonth: 1 + Math.floor(r() * 31) } : { position: pick([1, 2, 3, 4, -1] as const), weekday: pick(WEEKDAYS) };
      if (freq === 'yearly' && r() < 0.7) {
        const month = 1 + Math.floor(r() * 12);
        out.yearly = { month, day: 1 + Math.floor(r() * ([4, 6, 9, 11].includes(month) ? 30 : month === 2 ? 29 : 31)) };
      }
    }
    if (r() < 0.4) out.count = 1 + Math.floor(r() * 10_000);
    else if (r() < 0.4) out.until = `${String(2000 + Math.floor(r() * 100))}-${String(1 + Math.floor(r() * 12)).padStart(2, '0')}-${String(1 + Math.floor(r() * 28)).padStart(2, '0')}`;
    return out;
  }

  it('round-trips 2,000 seeded random valid rules', () => {
    const r = rng(1016);
    for (let i = 0; i < 2000; i++) {
      const original = randomRule(r);
      if (original.byDay !== undefined) original.byDay = [...original.byDay].sort((a, b) => WEEKDAYS.indexOf(a) - WEEKDAYS.indexOf(b));
      expect(validateRecurrenceRule(original)).toBeNull();
      const text = formatRecurrence(original);
      const back = parseRecurrence(text);
      expect(back.ok, text).toBe(true);
      if (back.ok) {
        expect(back.rule).toEqual(original);
        expect(formatRecurrence(back.rule)).toBe(text);
      }
    }
  });

  it('never throws on garbage', () => {
    const r = rng(7);
    const atoms = ['FREQ', '=', ';', ',', 'DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY', 'BYDAY', 'MO', '-1', 'FR', 'INTERVAL', 'COUNT', 'UNTIL', '20271231', '99999999999', 'MODE', 'AFTER', 'BYMONTHDAY', 'BYMONTH', '\u0000', '😀', ' ', '-', '1', '0', 'every', 'monday', 'last', 'friday', 'after', 'completion'];
    for (let i = 0; i < 4000; i++) {
      let s = '';
      for (let k = Math.floor(r() * 14); k >= 0; k--) s += atoms[Math.floor(r() * atoms.length)]!;
      expect(() => parseRecurrence(s)).not.toThrow();
      expect(() => parseRecurrencePhrase(s)).not.toThrow();
    }
    const junk: unknown[] = [undefined, null, 1, {}, [], Symbol.iterator.toString(), { freq: 'daily' }, { freq: 'daily', interval: 'x', mode: 'fixed' }, { freq: 'weekly', interval: 1, mode: 'fixed', byDay: 'MO' }, { freq: 'monthly', interval: 1, mode: 'fixed', monthly: null }];
    for (const j of junk) {
      expect(() => parseRecurrence(j)).not.toThrow();
      expect(() => parseRecurrencePhrase(j)).not.toThrow();
      expect(() => validateRecurrenceRule(j)).not.toThrow();
      expect(() => nextOccurrence(j as RecurrenceRule, { due: '2026-12-14', now: NOW, tz: 'UTC' })).not.toThrow();
      expect(nextOccurrence(j as RecurrenceRule, { due: '2026-12-14', now: NOW, tz: 'UTC' })).toBeNull();
    }
    for (const due of ['', 'x', '2026-02-30', '2026-12-14T99:00:00Z', null, 5, {}] as unknown[]) {
      expect(nextOccurrence(rule('FREQ=DAILY'), { due: due as string, now: NOW, tz: 'UTC' })).toBeNull();
    }
    expect(nextOccurrence(rule('FREQ=DAILY'), { due: '2026-12-14', now: 'garbage', tz: 'Not/AZone' })?.date).toBe('2026-12-15');
  });
});

describe('parseRecurrencePhrase', () => {
  const f = (p: string, anchor?: string) => {
    const r = parseRecurrencePhrase(p, anchor);
    return r === null ? null : formatRecurrence(r);
  };
  it('maps the quick-add phrases', () => {
    expect(f('daily')).toBe('FREQ=DAILY');
    expect(f('Weekly')).toBe('FREQ=WEEKLY');
    expect(f('monthly')).toBe('FREQ=MONTHLY');
    expect(f('yearly')).toBe('FREQ=YEARLY');
    expect(f('annually')).toBe('FREQ=YEARLY');
    expect(f('every day')).toBe('FREQ=DAILY');
    expect(f('every monday')).toBe('FREQ=WEEKLY;BYDAY=MO');
    expect(f('every  Friday.')).toBe('FREQ=WEEKLY;BYDAY=FR');
    expect(f('every weekday')).toBe('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR');
    expect(f('every 2 weeks')).toBe('FREQ=WEEKLY;INTERVAL=2');
    expect(f('every other month')).toBe('FREQ=MONTHLY;INTERVAL=2');
    expect(f('every 3 days')).toBe('FREQ=DAILY;INTERVAL=3');
    expect(f('every month on the 15th')).toBe('FREQ=MONTHLY;BYMONTHDAY=15');
    expect(f('monthly on the 1st')).toBe('FREQ=MONTHLY;BYMONTHDAY=1');
    expect(f('every last friday')).toBe('FREQ=MONTHLY;BYDAY=-1FR');
    expect(f('every second tuesday of the month')).toBe('FREQ=MONTHLY;BYDAY=2TU');
    expect(f('every 3 days after completion')).toBe('FREQ=DAILY;INTERVAL=3;MODE=AFTER');
    expect(f('3 days after I finish it')).toBe('FREQ=DAILY;INTERVAL=3;MODE=AFTER');
    expect(f('every week after completion')).toBe('FREQ=WEEKLY;MODE=AFTER');
  });
  it('refuses other text', () => {
    for (const p of ['', 'every', 'every blue moon', 'every 0 days', 'every 1000 days', 'every 3', 'tomorrow', 'every month on the 32nd', 'every last', 'every fifth monday', 'every monday after completion']) expect(f(p), p).toBeNull();
  });
  it('anchors a rule to a date', () => {
    expect(f('monthly', '2026-01-31')).toBe('FREQ=MONTHLY;BYMONTHDAY=31');
    expect(f('weekly', '2026-12-16')).toBe('FREQ=WEEKLY;BYDAY=WE');
    expect(f('yearly', '2028-02-29')).toBe('FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29');
    expect(f('every 3 days after completion', '2026-12-16')).toBe('FREQ=DAILY;INTERVAL=3;MODE=AFTER');
    expect(anchorRecurrence(rule('FREQ=MONTHLY'), 'nope')).toEqual(rule('FREQ=MONTHLY'));
  });
});

describe('nextOccurrence, floating dates', () => {
  it('daily with an interval, across a year end', () => {
    expect(date('FREQ=DAILY', '2026-12-31')).toBe('2027-01-01');
    expect(date('FREQ=DAILY;INTERVAL=10', '2026-12-25')).toBe('2027-01-04');
  });
  it('weekly walks the days of the week, then the interval', () => {
    expect(date('FREQ=WEEKLY;BYDAY=MO,WE', '2026-12-14')).toBe('2026-12-16'); // Mon -> Wed
    expect(date('FREQ=WEEKLY;BYDAY=MO,WE', '2026-12-16')).toBe('2026-12-21'); // Wed -> next Mon
    expect(date('FREQ=WEEKLY;BYDAY=MO,WE;INTERVAL=2', '2026-12-16')).toBe('2026-12-28');
    expect(date('FREQ=WEEKLY;INTERVAL=2', '2026-12-14')).toBe('2026-12-28');
    expect(date('FREQ=WEEKLY;BYDAY=SU,SA', '2026-12-13')).toBe('2026-12-19'); // Sun -> next week's Sat
  });
  it('clamps a day of the month to short months and does not drift when anchored', () => {
    expect(date('FREQ=MONTHLY;BYMONTHDAY=31', '2026-01-31')).toBe('2026-02-28');
    expect(date('FREQ=MONTHLY;BYMONTHDAY=31', '2026-02-28')).toBe('2026-03-31');
    expect(date('FREQ=MONTHLY;BYMONTHDAY=31', '2028-01-31')).toBe('2028-02-29');
    expect(date('FREQ=MONTHLY;BYMONTHDAY=31', '2026-03-31')).toBe('2026-04-30');
    expect(date('FREQ=MONTHLY;BYMONTHDAY=30', '2026-01-30')).toBe('2026-02-28');
    // Unanchored: takes the day from the due it is computed from, so it drifts after a clamp (documented; anchor the rule).
    expect(date('FREQ=MONTHLY', '2026-01-31')).toBe('2026-02-28');
    expect(date('FREQ=MONTHLY', '2026-02-28')).toBe('2026-03-28');
    expect(date('FREQ=MONTHLY;INTERVAL=12', '2026-01-31')).toBe('2027-01-31');
    expect(date('FREQ=MONTHLY;BYMONTHDAY=15', '2026-12-10')).toBe('2026-12-15'); // a due before the day stays in its month
  });
  it('last Friday across years, and the nth weekday', () => {
    expect(date('FREQ=MONTHLY;BYDAY=-1FR', '2026-11-27')).toBe('2026-12-25');
    expect(date('FREQ=MONTHLY;BYDAY=-1FR', '2026-12-25')).toBe('2027-01-29');
    expect(date('FREQ=MONTHLY;BYDAY=-1FR', '2027-12-31')).toBe('2028-01-28');
    expect(date('FREQ=MONTHLY;BYDAY=-1FR', '2028-01-28')).toBe('2028-02-25');
    expect(date('FREQ=MONTHLY;BYDAY=2TU', '2026-12-08')).toBe('2027-01-12');
    expect(date('FREQ=MONTHLY;BYDAY=1MO', '2026-12-07')).toBe('2027-01-04');
    expect(date('FREQ=MONTHLY;BYDAY=4TH;INTERVAL=2', '2026-12-24')).toBe('2027-02-25');
    expect(date('FREQ=MONTHLY;BYDAY=-1FR', '2026-12-10')).toBe('2026-12-25'); // due earlier in the same month
  });
  it('yearly keeps Feb 29 as Feb 28 in common years and returns to Feb 29', () => {
    expect(date('FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29', '2028-02-29')).toBe('2029-02-28');
    expect(date('FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29', '2029-02-28')).toBe('2030-02-28');
    expect(date('FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29', '2031-02-28')).toBe('2032-02-29');
    expect(date('FREQ=YEARLY', '2028-02-29')).toBe('2029-02-28');
    expect(date('FREQ=YEARLY;INTERVAL=5', '2024-02-29')).toBe('2029-02-28'); // unanchored takes the day from the due
    expect(date('FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29;INTERVAL=4', '2024-02-29')).toBe('2028-02-29');
    expect(date('FREQ=YEARLY', '2026-12-14')).toBe('2027-12-14');
  });
  it('honours COUNT and UNTIL', () => {
    expect(date('FREQ=DAILY;COUNT=3', '2026-12-14', { so: 1 })).toBe('2026-12-15');
    expect(date('FREQ=DAILY;COUNT=3', '2026-12-15', { so: 2 })).toBe('2026-12-16');
    expect(date('FREQ=DAILY;COUNT=3', '2026-12-16', { so: 3 })).toBeNull();
    expect(date('FREQ=DAILY;COUNT=1', '2026-12-14')).toBeNull();
    expect(date('FREQ=WEEKLY;UNTIL=20261221', '2026-12-14')).toBe('2026-12-21'); // inclusive
    expect(date('FREQ=WEEKLY;UNTIL=20261220', '2026-12-14')).toBeNull();
    expect(date('FREQ=DAILY;UNTIL=20261231', '2026-12-31')).toBeNull();
  });
  it('after-completion counts from the completion, not the old due', () => {
    expect(date('FREQ=DAILY;INTERVAL=3;MODE=AFTER', '2026-12-01', { completedAt: '2026-12-14T09:00:00.000Z' })).toBe('2026-12-17');
    expect(date('FREQ=WEEKLY;MODE=AFTER', '2026-12-30', { completedAt: '2026-12-14T09:00:00.000Z' })).toBe('2026-12-21');
    expect(date('FREQ=MONTHLY;MODE=AFTER', '2026-01-01', { completedAt: '2026-01-31T09:00:00.000Z' })).toBe('2026-02-28');
    expect(date('FREQ=YEARLY;MODE=AFTER', '2026-01-01', { completedAt: '2028-02-29T09:00:00.000Z' })).toBe('2029-02-28');
    expect(date('FREQ=DAILY;MODE=AFTER;COUNT=2', '2026-12-01', { so: 2 })).toBeNull();
    // The completion's LOCAL date decides: 23:30Z is already the 15th in Kolkata.
    expect(date('FREQ=DAILY;MODE=AFTER', '2026-12-01', { completedAt: '2026-12-14T23:30:00.000Z', tz: 'Asia/Kolkata' })).toBe('2026-12-16');
    // Without a completion it uses now.
    expect(date('FREQ=DAILY;MODE=AFTER', '2026-12-01')).toBe('2026-12-15');
  });
  it('stops at the end of the calendar', () => {
    expect(date('FREQ=YEARLY', '9999-12-31')).toBeNull();
    expect(date('FREQ=DAILY', '9999-12-31')).toBeNull();
  });
});

describe('nextOccurrence, time zones', () => {
  it('keeps the wall time across DST (America/New_York)', () => {
    // Spring forward 2026-03-08: 09:00 EST is 14:00Z, 09:00 EDT is 13:00Z.
    expect(walls('FREQ=DAILY', { date: '2026-03-07', time: '09:00', tz: 'America/New_York' })).toEqual(['2026-03-08', '09:00', '2026-03-08T13:00:00.000Z']);
    expect(walls('FREQ=DAILY', { date: '2026-03-06', time: '09:00', tz: 'America/New_York' })).toEqual(['2026-03-07', '09:00', '2026-03-07T14:00:00.000Z']);
  });
  it('moves a wall time inside a DST gap forward by the gap (New_York, London, Lord_Howe)', () => {
    expect(walls('FREQ=DAILY', { date: '2026-03-07', time: '02:30', tz: 'America/New_York' })).toEqual(['2026-03-08', '02:30', '2026-03-08T07:30:00.000Z']); // 03:30 EDT
    expect(zonedWallToInstant('2026-03-08', '02:00', 'America/New_York')).toBe('2026-03-08T07:00:00.000Z'); // 03:00 EDT
    expect(walls('FREQ=DAILY', { date: '2026-03-28', time: '01:30', tz: 'Europe/London' })).toEqual(['2026-03-29', '01:30', '2026-03-29T01:30:00.000Z']); // 02:30 BST
    // Lord Howe (+10:30 -> +11:00 at 02:00 on 2026-10-04): 02:15 does not exist and becomes 02:45 (+11).
    expect(zonedWallToInstant('2026-10-04', '02:15', 'Australia/Lord_Howe')).toBe('2026-10-03T15:45:00.000Z');
    expect(zonedWallToInstant('2026-10-04', '02:30', 'Australia/Lord_Howe')).toBe('2026-10-03T15:30:00.000Z');
    expect(zonedWallToInstant('2026-10-04', '01:59', 'Australia/Lord_Howe')).toBe('2026-10-03T15:29:00.000Z');
  });
  it('takes the earlier instant of an overlap (New_York, London, Lord_Howe)', () => {
    expect(walls('FREQ=DAILY', { date: '2026-10-31', time: '01:30', tz: 'America/New_York' })).toEqual(['2026-11-01', '01:30', '2026-11-01T05:30:00.000Z']); // the EDT 01:30
    expect(walls('FREQ=DAILY', { date: '2026-10-24', time: '01:30', tz: 'Europe/London' })).toEqual(['2026-10-25', '01:30', '2026-10-25T00:30:00.000Z']); // the BST 01:30
    // Lord Howe falls back 02:00 (+11) to 01:30 (+10:30) on 2026-04-05: 01:45 occurs twice, the +11 one is first.
    expect(zonedWallToInstant('2026-04-05', '01:45', 'Australia/Lord_Howe')).toBe('2026-04-04T14:45:00.000Z');
    expect(zonedWallToInstant('2026-04-05', '01:30', 'Australia/Lord_Howe')).toBe('2026-04-04T14:30:00.000Z');
    expect(zonedWallToInstant('2026-04-05', '02:00', 'Australia/Lord_Howe')).toBe('2026-04-04T15:30:00.000Z');
  });
  it('has no shift in Asia/Kolkata and reads an unknown zone as UTC', () => {
    expect(walls('FREQ=DAILY', { date: '2026-03-07', time: '09:00', tz: 'Asia/Kolkata' })).toEqual(['2026-03-08', '09:00', '2026-03-08T03:30:00.000Z']);
    expect(zonedWallToInstant('2026-03-08', '09:00', 'Nowhere/Land')).toBe('2026-03-08T09:00:00.000Z');
    expect(zonedWallToInstant('2026-02-30', '09:00', 'UTC')).toBeNull();
    expect(zonedWallToInstant('2026-03-08', '24:00', 'UTC')).toBeNull();
  });
  it('reads an instant due in the owner zone and keeps its wall time', () => {
    // 09:00 EST on Sat 2026-03-07 is 14:00Z; the next daily is 09:00 EDT on the 8th.
    const n = nextOccurrence(rule('FREQ=DAILY'), { due: '2026-03-07T14:00:00.000Z', now: NOW, tz: 'America/New_York' });
    expect(n).toEqual({ date: '2026-03-08', time: '09:00', tz: 'America/New_York', instant: '2026-03-08T13:00:00.000Z' });
  });
  it('applies the wall time of a weekly and a monthly series across DST', () => {
    expect(walls('FREQ=WEEKLY;BYDAY=SU', { date: '2026-03-01', time: '08:00', tz: 'America/New_York' })).toEqual(['2026-03-08', '08:00', '2026-03-08T12:00:00.000Z']);
    expect(walls('FREQ=MONTHLY;BYDAY=-1SU', { date: '2026-09-27', time: '08:00', tz: 'Europe/London' })).toEqual(['2026-10-25', '08:00', '2026-10-25T08:00:00.000Z']);
  });
  it('uses the local date of an after-completion in a zone', () => {
    const n = nextOccurrence(rule('FREQ=DAILY;MODE=AFTER'), { due: { date: '2026-12-01', time: '09:00', tz: 'Asia/Kolkata' }, completedAt: '2026-12-14T20:00:00.000Z', now: NOW, tz: 'Asia/Kolkata' });
    expect(n?.date).toBe('2026-12-16'); // 01:30 on the 15th in Kolkata, plus one day
    expect(n?.instant).toBe('2026-12-16T03:30:00.000Z');
  });
});

describe('nextOccurrenceAfter', () => {
  const after = (text: string, due: string, now: string, extra: { tz?: string; so?: number } = {}) => {
    const n = nextOccurrenceAfter(rule(text), { due, now, tz: extra.tz ?? 'UTC', ...(extra.so !== undefined ? { occurrencesSoFar: extra.so } : {}) });
    return n === null ? null : (n.instant ?? n.date);
  };
  it('skips missed slots to the first one strictly after now', () => {
    expect(after('FREQ=DAILY', '2026-12-01', '2026-12-14T12:00:00.000Z')).toBe('2026-12-15');
    expect(after('FREQ=WEEKLY;BYDAY=MO', '2026-11-02', '2026-12-14T12:00:00.000Z')).toBe('2026-12-21'); // Monday the 14th is today: not strictly after for a date
    expect(after('FREQ=MONTHLY;BYMONTHDAY=31', '2026-01-31', '2026-12-14T12:00:00.000Z')).toBe('2026-12-31');
  });
  it('compares an instant due by the instant, so later today still counts', () => {
    expect(after('FREQ=DAILY', '2026-12-01T09:00:00.000Z', '2026-12-14T08:00:00.000Z')).toBe('2026-12-14T09:00:00.000Z');
    expect(after('FREQ=DAILY', '2026-12-01T09:00:00.000Z', '2026-12-14T09:00:00.000Z')).toBe('2026-12-15T09:00:00.000Z');
  });
  it('counts skipped slots toward COUNT and UNTIL', () => {
    expect(after('FREQ=DAILY;COUNT=5', '2026-12-01', '2026-12-14T12:00:00.000Z')).toBeNull();
    expect(after('FREQ=DAILY;COUNT=20', '2026-12-01', '2026-12-14T12:00:00.000Z')).toBe('2026-12-15');
    expect(after('FREQ=DAILY;UNTIL=20261213', '2026-12-01', '2026-12-14T12:00:00.000Z')).toBeNull();
    expect(after('FREQ=DAILY', '2026-12-01', 'garbage')).toBeNull();
  });
  it('after-completion is one step from now', () => {
    expect(after('FREQ=DAILY;INTERVAL=3;MODE=AFTER', '2020-01-01', '2026-12-14T12:00:00.000Z')).toBe('2026-12-17');
  });
  it('uses the zone for today', () => {
    // 2026-12-14T20:00Z is already the 15th in Kolkata, so the next daily after "today" is the 16th.
    expect(after('FREQ=DAILY', '2026-12-10', '2026-12-14T20:00:00.000Z', { tz: 'Asia/Kolkata' })).toBe('2026-12-16');
  });
});

describe('makeAdvanceDue with completeTask', () => {
  const task = { id: 't1', status: 'todo' as const, due: '2026-12-14', completedAt: null };
  it('advances a recurring completion and keeps one task', () => {
    const r = completeTask(task, NOW, { advanceDue: makeAdvanceDue('FREQ=WEEKLY;BYDAY=MO', { tz: 'UTC', now: NOW }) });
    expect(r.advanced).toBe(true);
    expect(r.changes).toEqual({ status: 'todo', completed_at: NOW, due: '2026-12-21' });
    expect(r.record.satisfiedDue).toBe('2026-12-14');
  });
  it('advances an instant due to an instant at the same wall time', () => {
    const r = completeTask({ ...task, due: '2026-03-07T14:00:00.000Z' }, NOW, { advanceDue: makeAdvanceDue(rule('FREQ=DAILY'), { tz: 'America/New_York', now: NOW }) });
    expect(r.changes.due).toBe('2026-03-08T13:00:00.000Z');
  });
  it('catches up to the future when asked', () => {
    const r = completeTask({ ...task, due: '2026-12-01' }, NOW, { advanceDue: makeAdvanceDue('FREQ=DAILY', { tz: 'UTC', now: NOW, catchUp: true }) });
    expect(r.changes.due).toBe('2026-12-15');
    const plain = completeTask({ ...task, due: '2026-12-01' }, NOW, { advanceDue: makeAdvanceDue('FREQ=DAILY', { tz: 'UTC', now: NOW }) });
    expect(plain.changes.due).toBe('2026-12-02');
  });
  it('returns the task done when the rule is exhausted, invalid or the due is missing', () => {
    const last = completeTask({ ...task, due: '2026-12-16' }, NOW, { advanceDue: makeAdvanceDue('FREQ=DAILY;COUNT=3', { tz: 'UTC', now: NOW, occurrencesSoFar: 3 }) });
    expect(last.advanced).toBe(false);
    expect(last.changes.status).toBe('done');
    expect(completeTask(task, NOW, { advanceDue: makeAdvanceDue('nonsense', { tz: 'UTC', now: NOW }) }).changes.status).toBe('done');
    expect(completeTask({ ...task, due: null }, NOW, { advanceDue: makeAdvanceDue('FREQ=DAILY', { tz: 'UTC', now: NOW }) }).changes.status).toBe('done');
    const noDue = completeTask({ ...task, due: null }, NOW, { advanceDue: makeAdvanceDue('FREQ=DAILY;INTERVAL=2;MODE=AFTER', { tz: 'UTC', now: NOW }) });
    expect(noDue.changes.due).toBe('2026-12-16');
  });
});
