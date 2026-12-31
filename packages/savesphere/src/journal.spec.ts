import { describe, expect, it } from 'vitest';
import { isItemId } from './ids.js';
import {
  JOURNAL_BODY_MAX_BYTES, applyJournalTemplate, isLocalDate, isoWeekOf, journalItemId, journalKeyDate, journalTitle, localDateOf, monthGrid, onThisDay, shiftJournalDate, weekStartOf, weekdayNameOf,
} from './journal.js';
import { utf8ByteLength } from './text-bytes.js';

const OWNER = 'owner-1';

describe('isLocalDate', () => {
  it('accepts real dates in 1970 to 9999 and refuses the rest', () => {
    for (const ok of ['1970-01-01', '2024-02-29', '9999-12-31', '2026-12-14']) expect(isLocalDate(ok)).toBe(true);
    for (const bad of ['1969-12-31', '2023-02-29', '2026-13-01', '2026-00-10', '2026-12-32', '2026-1-1', '', 'x', 20261214, null, '2026-12-14T00:00:00Z']) expect(isLocalDate(bad)).toBe(false);
  });
});

describe('ISO weeks', () => {
  it('names the ISO week and week-year at the year boundaries', () => {
    expect(isoWeekOf('2020-12-31')).toBe('2020-W53');
    expect(isoWeekOf('2021-01-01')).toBe('2020-W53');
    expect(isoWeekOf('2021-01-03')).toBe('2020-W53');
    expect(isoWeekOf('2021-01-04')).toBe('2021-W01');
    expect(isoWeekOf('2024-12-29')).toBe('2024-W52');
    expect(isoWeekOf('2024-12-30')).toBe('2025-W01');
    expect(isoWeekOf('2026-12-14')).toBe('2026-W51');
    expect(isoWeekOf('2026-01-01')).toBe('2026-W01');
    expect(isoWeekOf('2016-01-03')).toBe('2015-W53');
  });

  it('finds the Monday of the week', () => {
    expect(weekStartOf('2026-12-14')).toBe('2026-12-14'); // a Monday
    expect(weekStartOf('2026-12-20')).toBe('2026-12-14'); // the Sunday after it
    expect(weekStartOf('2021-01-03')).toBe('2020-12-28');
    expect(weekStartOf('2024-12-31')).toBe('2024-12-30');
    expect(weekStartOf('2024-03-01')).toBe('2024-02-26'); // across a leap day
    expect(weekdayNameOf('2026-12-14')).toBe('Monday');
    expect(weekdayNameOf('1970-01-01')).toBe('Thursday');
  });

  it('every day of a week has the same Monday and the same ISO week', () => {
    for (let d = 14; d <= 20; d++) {
      const date = `2026-12-${d}`;
      expect(weekStartOf(date)).toBe('2026-12-14');
      expect(isoWeekOf(date)).toBe('2026-W51');
    }
  });

  it('refuses a date that is not a calendar date', () => {
    expect(() => weekStartOf('2026-02-30')).toThrow(RangeError);
    expect(() => isoWeekOf('nope')).toThrow(RangeError);
  });
});

describe('localDateOf', () => {
  it('reads the local date of an instant in a zone', () => {
    expect(localDateOf('2026-12-14T03:30:00.000Z', 'America/New_York')).toBe('2026-12-13');
    expect(localDateOf('2026-12-14T03:30:00.000Z', 'Asia/Tokyo')).toBe('2026-12-14');
    expect(localDateOf(Date.parse('2026-12-14T23:30:00.000Z'), 'UTC')).toBe('2026-12-14');
  });
});

describe('journalTitle', () => {
  it('titles a day and a week', () => {
    expect(journalTitle('day', '2026-12-14')).toBe('Monday, 14 December 2026');
    expect(journalTitle('day', '2024-02-29')).toBe('Thursday, 29 February 2024');
    expect(journalTitle('week', '2026-12-14')).toBe('Week 51, 2026');
    expect(journalTitle('week', '2021-01-03')).toBe('Week 53, 2020');
    expect(journalTitle('week', '2024-12-31')).toBe('Week 1, 2025');
  });

  it('formats a day in a requested locale without moving the date, and falls back on an unknown one', () => {
    expect(journalTitle('day', '2026-12-14', 'en-US')).toContain('December 14, 2026');
    expect(journalTitle('day', '2026-12-14', 'not a locale!!')).toBe('Monday, 14 December 2026');
  });
});

describe('shiftJournalDate', () => {
  it('moves by days and across month, year and leap boundaries', () => {
    expect(shiftJournalDate('2026-12-14', 'day', 1)).toBe('2026-12-15');
    expect(shiftJournalDate('2026-12-31', 'day', 1)).toBe('2027-01-01');
    expect(shiftJournalDate('2027-01-01', 'day', -1)).toBe('2026-12-31');
    expect(shiftJournalDate('2024-02-28', 'day', 1)).toBe('2024-02-29');
    expect(shiftJournalDate('2023-02-28', 'day', 1)).toBe('2023-03-01');
    expect(shiftJournalDate('2026-12-14', 'day', 400)).toBe('2028-01-18');
  });

  it('moves a week by whole weeks and answers the Monday', () => {
    expect(shiftJournalDate('2026-12-16', 'week', 1)).toBe('2026-12-21');
    expect(shiftJournalDate('2026-12-16', 'week', -1)).toBe('2026-12-07');
    expect(shiftJournalDate('2020-12-28', 'week', 1)).toBe('2021-01-04');
    expect(shiftJournalDate('2026-12-14', 'week', 0)).toBe('2026-12-14');
  });

  it('is DST agnostic: a day is always the next calendar date, in every zone-sensitive March and November week', () => {
    // 2026-03-08 and 2026-11-01 are US DST changes; 2026-03-29 and 2026-10-25 the EU ones.
    for (const [from, to] of [['2026-03-07', '2026-03-08'], ['2026-03-08', '2026-03-09'], ['2026-10-31', '2026-11-01'], ['2026-03-28', '2026-03-29'], ['2026-10-24', '2026-10-25']] as const) {
      expect(shiftJournalDate(from, 'day', 1)).toBe(to);
    }
  });

  it('refuses a date out of range or a non-integer step', () => {
    expect(() => shiftJournalDate('1970-01-01', 'day', -1)).toThrow(RangeError);
    expect(() => shiftJournalDate('2026-12-14', 'day', 0.5)).toThrow(RangeError);
  });
});

describe('monthGrid', () => {
  it('lays a month out in Monday-first weeks with entry dots', () => {
    const grid = monthGrid(2026, 12, ['2026-12-14', '2026-12-31', '2026-11-30', '2025-12-14'], ['2026-12-14']);
    expect(grid).toHaveLength(5);
    expect(grid[0]!.weekStart).toBe('2026-11-30');
    expect(grid[0]!.days.map((c) => c.date)).toEqual(['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']);
    expect(grid[0]!.days[0]).toEqual({ date: '2026-11-30', inMonth: false, hasEntry: true });
    expect(grid[0]!.days[1]!.inMonth).toBe(true);
    const mon = grid[2]!.days[0]!;
    expect(mon).toEqual({ date: '2026-12-14', inMonth: true, hasEntry: true });
    expect(grid[2]!.hasWeekEntry).toBe(true);
    expect(grid[2]!.isoWeek).toBe('2026-W51');
    expect(grid[1]!.hasWeekEntry).toBe(false);
    expect(grid[4]!.days.map((c) => c.date)).toEqual(['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03']);
    expect(grid[4]!.days[3]!.hasEntry).toBe(true);
    expect(grid[4]!.days[4]!.inMonth).toBe(false);
  });

  it('has four rows for a February that starts on Monday and six for a long month', () => {
    expect(monthGrid(2027, 2)).toHaveLength(4);
    expect(monthGrid(2026, 8)).toHaveLength(6);
    expect(monthGrid(2024, 2).flatMap((w) => w.days).filter((c) => c.inMonth)).toHaveLength(29);
  });

  it('week rows belong to the ISO week of their Thursday across a year change', () => {
    const grid = monthGrid(2021, 1);
    expect(grid[0]!.weekStart).toBe('2020-12-28');
    expect(grid[0]!.isoWeek).toBe('2020-W53');
    expect(grid[1]!.isoWeek).toBe('2021-W01');
  });

  it('refuses a month that does not exist', () => {
    expect(() => monthGrid(2026, 13)).toThrow(RangeError);
    expect(() => monthGrid(2026, 0)).toThrow(RangeError);
    expect(() => monthGrid(1969, 12)).toThrow(RangeError);
  });
});

describe('onThisDay', () => {
  const entries = ['2025-12-14', '2024-12-14', '2020-12-14', '2026-12-14', '2027-12-14', '2025-12-15', '1990-12-14', 'garbage', '2025-12-14'];

  it('lists prior years of the same month and day, most recent first, without today, the future or duplicates', () => {
    expect(onThisDay(entries, '2026-12-14')).toEqual([
      { date: '2025-12-14', yearsAgo: 1 }, { date: '2024-12-14', yearsAgo: 2 }, { date: '2020-12-14', yearsAgo: 6 }, { date: '1990-12-14', yearsAgo: 36 },
    ]);
  });

  it('honours maxYears', () => {
    expect(onThisDay(entries, '2026-12-14', { maxYears: 2 }).map((e) => e.date)).toEqual(['2025-12-14', '2024-12-14']);
    expect(onThisDay(entries, '2026-12-14', { maxYears: 0 })).toEqual([]);
  });

  it('shows a February 29 entry on February 28 of a year without one, and only on February 29 in a leap year', () => {
    const leapEntries = ['2024-02-29', '2020-02-29', '2025-02-28', '2023-02-28'];
    expect(onThisDay(leapEntries, '2026-02-28').map((e) => e.date)).toEqual(['2025-02-28', '2024-02-29', '2023-02-28', '2020-02-29']);
    expect(onThisDay(leapEntries, '2028-02-28').map((e) => e.date)).toEqual(['2025-02-28', '2023-02-28']);
    expect(onThisDay(leapEntries, '2028-02-29').map((e) => e.date)).toEqual(['2024-02-29', '2020-02-29']);
    expect(onThisDay(leapEntries, '2026-03-01')).toEqual([]);
  });
});

describe('journalItemId', () => {
  it('is deterministic', () => {
    const a = journalItemId({ ownerKey: OWNER, period: 'day', localDate: '2026-12-14' });
    expect(journalItemId({ ownerKey: OWNER, period: 'day', localDate: '2026-12-14' })).toBe(a);
    expect(a.startsWith('01a271d9-5c00-7')).toBe(true); // 2026-12-14T00:00:00Z as the 48-bit timestamp
  });

  it('is a valid UUIDv7 that the item-id check accepts', () => {
    for (const [period, date] of [['day', '1970-01-01'], ['day', '2026-12-14'], ['week', '2026-12-16'], ['day', '9999-12-31']] as const) {
      const id = journalItemId({ ownerKey: OWNER, period, localDate: date });
      expect(isItemId(id)).toBe(true);
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    }
  });

  it('differs across dates, periods and owners', () => {
    const base = journalItemId({ ownerKey: OWNER, period: 'day', localDate: '2026-12-14' });
    expect(journalItemId({ ownerKey: OWNER, period: 'day', localDate: '2026-12-15' })).not.toBe(base);
    expect(journalItemId({ ownerKey: OWNER, period: 'week', localDate: '2026-12-14' })).not.toBe(base);
    expect(journalItemId({ ownerKey: 'owner-2', period: 'day', localDate: '2026-12-14' })).not.toBe(base);
    // Length-prefixed owner key: no join ambiguity.
    expect(journalItemId({ ownerKey: 'a|1:b', period: 'day', localDate: '2026-12-14' })).not.toBe(journalItemId({ ownerKey: 'a', period: 'day', localDate: '2026-12-14' }));
  });

  it('keys a week by its Monday, whatever date of the week it is given', () => {
    const monday = journalItemId({ ownerKey: OWNER, period: 'week', localDate: '2026-12-14' });
    for (const d of ['2026-12-15', '2026-12-18', '2026-12-20']) expect(journalItemId({ ownerKey: OWNER, period: 'week', localDate: d })).toBe(monday);
    expect(journalItemId({ ownerKey: OWNER, period: 'week', localDate: '2026-12-21' })).not.toBe(monday);
    expect(journalKeyDate('week', '2026-12-20')).toBe('2026-12-14');
  });

  it('handles leap days and year edges', () => {
    const ids = new Set(['2024-02-28', '2024-02-29', '2024-03-01', '2023-12-31', '2024-01-01'].map((localDate) => journalItemId({ ownerKey: OWNER, period: 'day', localDate })));
    expect(ids.size).toBe(5);
  });

  it('is a fixed derivation (stable across releases)', () => {
    // A change here would split an owner's replicas into two entries per day: never change the derivation without a new key prefix.
    expect(journalItemId({ ownerKey: 'owner-1', period: 'day', localDate: '2026-12-14' })).toBe('01a271d9-5c00-754e-a388-0960b1170221');
  });

  it('refuses an unusable owner key, period or date', () => {
    expect(() => journalItemId({ ownerKey: '', period: 'day', localDate: '2026-12-14' })).toThrow(RangeError);
    expect(() => journalItemId({ ownerKey: 'x'.repeat(257), period: 'day', localDate: '2026-12-14' })).toThrow(RangeError);
    expect(() => journalItemId({ ownerKey: OWNER, period: 'month' as 'day', localDate: '2026-12-14' })).toThrow(RangeError);
    expect(() => journalItemId({ ownerKey: OWNER, period: 'day', localDate: '1969-12-31' })).toThrow(RangeError);
    expect(() => journalItemId({ ownerKey: OWNER, period: 'day', localDate: '2026-02-30' })).toThrow(RangeError);
  });

  it('a seeded fuzz over 20,000 owner, period and date draws finds no collision between distinct inputs', () => {
    let seed = 0x2f6e2b1;
    const next = (): number => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
    const owners = ['o-a', 'o-b', 'a-owner-with-a-long-name-0123456789', 'ünïcode-ö', 'x'];
    const seen = new Map<string, string>();
    let distinct = 0;
    for (let i = 0; i < 20_000; i++) {
      const owner = owners[next() % owners.length]!;
      const period = next() % 2 === 0 ? 'day' : 'week';
      const year = 1970 + (next() % 200);
      const month = 1 + (next() % 12);
      const day = 1 + (next() % 28);
      const localDate = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const key = `${owner}|${period}|${journalKeyDate(period, localDate)}`;
      const id = journalItemId({ ownerKey: owner, period, localDate });
      const prior = seen.get(id);
      if (prior === undefined) { seen.set(id, key); distinct++; } else expect(prior).toBe(key);
    }
    expect(distinct).toBeGreaterThan(5000);
  });

  it('every day of 1970 to 2100 has its own id per period and owner', () => {
    const seen = new Set<string>();
    let count = 0;
    for (const ownerKey of ['owner-1', 'owner-2']) {
      for (let ms = Date.UTC(1970, 0, 1); ms <= Date.UTC(2100, 0, 1); ms += 86_400_000) {
        seen.add(journalItemId({ ownerKey, period: 'day', localDate: new Date(ms).toISOString().slice(0, 10) }));
        count++;
      }
    }
    expect(seen.size).toBe(count);
  });
});

describe('applyJournalTemplate', () => {
  const input = { date: '2026-12-16', period: 'day' as const };

  it('fills date, weekday and week', () => {
    expect(applyJournalTemplate('# {{date}} ({{weekday}}), {{week}}', input)).toBe('# 2026-12-16 (Wednesday), 2026-W51');
  });

  it('takes the part of a template for its period, split at the week marker', () => {
    const template = 'Day {{date}}\n<!-- week -->\nWeek {{week}}';
    expect(applyJournalTemplate(template, input)).toBe('Day 2026-12-16');
    expect(applyJournalTemplate(template, { ...input, period: 'week' })).toBe('Week 2026-W51');
  });

  it('keys a week template by its Monday', () => {
    expect(applyJournalTemplate('{{date}} {{weekday}} {{week}}', { date: '2026-12-16', period: 'week' })).toBe('2026-12-14 Monday 2026-W51');
  });

  it('leaves unknown placeholders and malformed braces as written', () => {
    const text = '{{unknown}} {{ date }} {{DATE}} {date} {{date} {{prop:missing}} {{}}';
    expect(applyJournalTemplate(text, input)).toBe(text);
  });

  it('reads {{prop:key}} from plain own properties only', () => {
    expect(applyJournalTemplate('{{prop:mood}} {{prop:toString}} {{prop:__proto__}}', { ...input, properties: { mood: 'good' } })).toBe('good {{prop:toString}} {{prop:__proto__}}');
  });

  it('expands in one pass: a value that looks like a placeholder is not expanded again, and nothing is executed', () => {
    expect(applyJournalTemplate('{{prop:a}}', { ...input, properties: { a: '{{date}}' } })).toBe('{{date}}');
    const hostile = '${process.exit(1)} <script>alert(1)</script> `rm -rf` {{constructor}} {{this.x}} {{date}}';
    expect(applyJournalTemplate(hostile, input)).toBe('${process.exit(1)} <script>alert(1)</script> `rm -rf` {{constructor}} {{this.x}} 2026-12-16');
  });

  it('caps the output at 64 KiB of UTF-8 without splitting a character', () => {
    const big = applyJournalTemplate('{{date}}'.repeat(20_000), input);
    expect(utf8ByteLength(big)).toBeLessThanOrEqual(JOURNAL_BODY_MAX_BYTES);
    expect(utf8ByteLength(big)).toBeGreaterThan(JOURNAL_BODY_MAX_BYTES - 10);
    const emoji = applyJournalTemplate('😀'.repeat(20_000), input);
    expect(utf8ByteLength(emoji)).toBeLessThanOrEqual(JOURNAL_BODY_MAX_BYTES);
    expect(emoji.endsWith('😀')).toBe(true);
    expect([...emoji].every((ch) => ch === '😀')).toBe(true);
  });

  it('refuses an invalid date', () => {
    expect(() => applyJournalTemplate('x', { date: '2026-02-30', period: 'day' })).toThrow(RangeError);
  });
});
