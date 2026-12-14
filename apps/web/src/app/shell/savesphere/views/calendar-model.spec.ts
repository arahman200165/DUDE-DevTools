import { describe, expect, it } from 'vitest';
import {
  addDays, addMonths, dayLabel, daysBetween, endOfMonth, firstWeekdayOf, gridFor, instantAt, isDay, overflowOf, placeOnDays, planDateWrite, queryRange, ruleOfDef, shiftAnchor, startOfWeek, todayIn, wallClockOf,
  weekdayNames, type DateRule,
} from './calendar-model';

const NY = 'America/New_York';
const OWNER_TIME: DateRule = { includeTime: true, timeZone: 'owner' };
const OWNER_DATE: DateRule = { includeTime: false, timeZone: 'owner' };
const UTC_TIME: DateRule = { includeTime: true, timeZone: 'utc' };
const FLOATING_TIME: DateRule = { includeTime: true, timeZone: 'floating' };

describe('civil-day arithmetic', () => {
  it('adds days across month ends, year ends and leap days without ever touching the clock zone', () => {
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29');
    expect(addDays('2023-02-28', 1)).toBe('2023-03-01');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2027-01-01', -1)).toBe('2026-12-31');
    // The US daylight-saving days are 23 and 25 hours long; a civil day is still one day.
    expect(addDays('2026-03-07', 1)).toBe('2026-03-08');
    expect(addDays('2026-03-08', 1)).toBe('2026-03-09');
    expect(addDays('2026-11-01', 1)).toBe('2026-11-02');
    expect(daysBetween('2026-03-07', '2026-03-09')).toBe(2);
    expect(daysBetween('2026-11-02', '2026-10-31')).toBe(-2);
  });

  it('adds months and clamps to the last day of a shorter month', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2024-01-31', 1)).toBe('2024-02-29');
    expect(addMonths('2026-03-31', -1)).toBe('2026-02-28');
    expect(addMonths('2026-12-15', 1)).toBe('2027-01-15');
    expect(addMonths('2026-01-15', -1)).toBe('2025-12-15');
    expect(addMonths('2026-05-31', 12)).toBe('2027-05-31');
    expect(endOfMonth('2024-02-10')).toBe('2024-02-29');
    expect(endOfMonth('2026-04-01')).toBe('2026-04-30');
  });

  it('recognises only real days', () => {
    expect(isDay('2024-02-29')).toBe(true);
    expect(isDay('2026-02-29')).toBe(false);
    expect(isDay('2026-13-01')).toBe(false);
    expect(isDay('2026-12-13T10:00:00Z')).toBe(false);
    expect(isDay(null)).toBe(false);
  });

  it('starts a week on the chosen weekday', () => {
    // 2026-12-13 is a Sunday.
    expect(startOfWeek('2026-12-13', 1)).toBe('2026-12-07');
    expect(startOfWeek('2026-12-13', 0)).toBe('2026-12-13');
    expect(startOfWeek('2026-12-12', 0)).toBe('2026-12-06');
    expect(startOfWeek('2026-12-12', 6)).toBe('2026-12-12');
  });
});

describe('the locale week start', () => {
  it('reads it from Intl.Locale and falls back to Monday when it cannot', () => {
    expect([0, 1]).toContain(firstWeekdayOf('en-US'));
    expect(firstWeekdayOf('de-DE')).toBe(1);
    expect(firstWeekdayOf('not a locale!!')).toBe(1);
  });
});

describe('the grids', () => {
  it('makes a month grid of whole weeks that cover the month: five, six or four', () => {
    // December 2026 starts on a Tuesday: Monday start is 5 weeks, from 30 November to 3 January.
    const december = gridFor('month', '2026-12-13', 1);
    expect(december.weeks).toHaveLength(5);
    expect(december.from).toBe('2026-11-30');
    expect(december.to).toBe('2027-01-03');
    expect(december.days).toHaveLength(35);
    // August 2026 starts on a Saturday and has 31 days: six Monday-start weeks.
    expect(gridFor('month', '2026-08-15', 1).weeks).toHaveLength(6);
    // February 2027 starts on a Monday and has 28 days: exactly four.
    const february = gridFor('month', '2027-02-10', 1);
    expect(february.weeks).toHaveLength(4);
    expect(february.from).toBe('2027-02-01');
    expect(february.to).toBe('2027-02-28');
    // Sunday start moves the grid.
    expect(gridFor('month', '2026-12-13', 0).from).toBe('2026-11-29');
  });

  it('makes a week grid of seven days that holds the anchor', () => {
    const week = gridFor('week', '2026-12-13', 1);
    expect(week.days).toEqual(['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13']);
    expect(week.from).toBe('2026-12-07');
    expect(week.to).toBe('2026-12-13');
  });

  it('shifts the anchor by a month (clamped at a month end) or a week', () => {
    expect(shiftAnchor('month', '2026-01-31', 1)).toBe('2026-02-28');
    expect(shiftAnchor('month', '2026-03-31', -1)).toBe('2026-02-28');
    expect(shiftAnchor('week', '2026-12-30', 1)).toBe('2027-01-06');
    expect(shiftAnchor('week', '2026-03-09', -1)).toBe('2026-03-02');
  });

  it('names the weekdays from the first one', () => {
    expect(weekdayNames(1, 'en-US')).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    expect(weekdayNames(0, 'en-US')[0]).toBe('Sun');
    expect(dayLabel('2026-12-13', 'en-US')).toBe('Sunday, December 13, 2026');
  });
});

describe('which local day a value is on', () => {
  it('a calendar date is its own day with no time', () => {
    expect(wallClockOf('2026-12-13', OWNER_DATE, NY)).toEqual({ day: '2026-12-13', time: null });
    expect(wallClockOf('2026-12-13', OWNER_TIME, NY)).toEqual({ day: '2026-12-13', time: null });
  });

  it('an instant is read in the owner zone for the owner rule, so the local day can differ from the UTC day', () => {
    expect(wallClockOf('2026-12-14T03:30:00.000Z', OWNER_TIME, NY)).toEqual({ day: '2026-12-13', time: '22:30:00.000' });
    expect(wallClockOf('2026-12-14T03:30:00Z', UTC_TIME, NY)).toEqual({ day: '2026-12-14', time: '03:30:00.000' });
    expect(wallClockOf('2026-12-14T03:30:00Z', FLOATING_TIME, NY)).toEqual({ day: '2026-12-14', time: '03:30:00.000' });
  });

  it('reads the wall clock correctly either side of a daylight-saving change', () => {
    expect(wallClockOf('2026-03-08T06:59:00.000Z', OWNER_TIME, NY)).toEqual({ day: '2026-03-08', time: '01:59:00.000' });
    expect(wallClockOf('2026-03-08T07:00:00.000Z', OWNER_TIME, NY)).toEqual({ day: '2026-03-08', time: '03:00:00.000' });
    expect(wallClockOf('2026-11-01T05:30:00.000Z', OWNER_TIME, NY)).toEqual({ day: '2026-11-01', time: '01:30:00.000' });
    expect(wallClockOf('2026-11-01T06:30:00.000Z', OWNER_TIME, NY)).toEqual({ day: '2026-11-01', time: '01:30:00.000' });
    // A zone ahead of UTC: the local day is the next UTC day's.
    expect(wallClockOf('2026-12-13T20:00:00.000Z', OWNER_TIME, 'Asia/Kolkata')).toEqual({ day: '2026-12-14', time: '01:30:00.000' });
  });

  it('is null for anything that is not a date', () => {
    expect(wallClockOf(null, OWNER_TIME, NY)).toBeNull();
    expect(wallClockOf(42, OWNER_TIME, NY)).toBeNull();
    expect(wallClockOf('tomorrow', OWNER_TIME, NY)).toBeNull();
    expect(wallClockOf('2026-13-45T00:00:00Z', OWNER_TIME, NY)).toBeNull();
  });

  it('reads a property definition as a rule', () => {
    expect(ruleOfDef({ config: { includeTime: true, timeZone: 'utc' } } as never)).toEqual({ includeTime: true, timeZone: 'utc' });
    expect(ruleOfDef({ config: {} } as never)).toEqual({ includeTime: false, timeZone: 'owner' });
    expect(ruleOfDef({ config: { includeTime: true, timeZone: 'floating' } } as never)).toEqual({ includeTime: true, timeZone: 'floating' });
  });

  it('knows today in the owner zone', () => {
    expect(todayIn(new Date('2026-12-14T03:30:00.000Z'), NY)).toBe('2026-12-13');
    expect(todayIn(new Date('2026-12-14T03:30:00.000Z'), 'Asia/Tokyo')).toBe('2026-12-14');
    expect(todayIn(new Date('2026-12-14T03:30:00.000Z'), 'UTC')).toBe('2026-12-14');
  });
});

describe('the instant a wall clock reads', () => {
  it('is the ordinary conversion away from a change', () => {
    expect(instantAt('2026-12-13', '09:00:00.000', OWNER_TIME, NY)).toBe('2026-12-13T14:00:00.000Z');
    expect(instantAt('2026-07-04', '09:00:00.000', OWNER_TIME, NY)).toBe('2026-07-04T13:00:00.000Z');
    expect(instantAt('2026-12-13', '09:00:00.000', OWNER_TIME, 'Asia/Kolkata')).toBe('2026-12-13T03:30:00.000Z');
    expect(instantAt('2026-12-13', '09:00:00.000', UTC_TIME, NY)).toBe('2026-12-13T09:00:00.000Z');
  });

  it('a time that never happens (the clock jumped forward) lands the same distance after the jump', () => {
    expect(instantAt('2026-03-08', '02:30:00.000', OWNER_TIME, NY)).toBe('2026-03-08T07:30:00.000Z');
  });

  it('a time that happens twice (the clock went back) is its first occurrence', () => {
    expect(instantAt('2026-11-01', '01:30:00.000', OWNER_TIME, NY)).toBe('2026-11-01T05:30:00.000Z');
  });

  it('round-trips every hour of both change days', () => {
    for (const day of ['2026-03-08', '2026-11-01']) {
      for (let h = 0; h < 24; h++) {
        const time = `${String(h).padStart(2, '0')}:15:00.000`;
        const wall = wallClockOf(instantAt(day, time, OWNER_TIME, NY), OWNER_TIME, NY);
        // A skipped hour comes back an hour later; every other time comes back as it was.
        if (day === '2026-03-08' && h === 2) expect(wall).toEqual({ day, time: '03:15:00.000' });
        else expect(wall).toEqual({ day, time });
      }
    }
  });
});

describe('writing a date', () => {
  it('a calendar-date property takes the day, and the same day is a no-op', () => {
    expect(planDateWrite({ current: '2026-12-13', targetDay: '2026-12-20', rule: OWNER_DATE })).toEqual({ kind: 'write', value: '2026-12-20' });
    expect(planDateWrite({ current: '2026-12-13', targetDay: '2026-12-13', rule: OWNER_DATE })).toEqual({ kind: 'noop' });
    expect(planDateWrite({ current: null, targetDay: '2026-12-20', rule: OWNER_DATE })).toEqual({ kind: 'write', value: '2026-12-20' });
  });

  it('a date-time property keeps the time of day in the owner zone across a daylight-saving change', () => {
    // 09:00 EST on 7 March is 09:00 EDT on 9 March: the UTC hour moves, the wall time does not.
    expect(planDateWrite({ current: '2026-03-07T14:00:00.000Z', targetDay: '2026-03-09', rule: OWNER_TIME, timeZone: NY })).toEqual({ kind: 'write', value: '2026-03-09T13:00:00.000Z' });
    // And back out of summer time.
    expect(planDateWrite({ current: '2026-10-30T13:00:00.000Z', targetDay: '2026-11-03', rule: OWNER_TIME, timeZone: NY })).toEqual({ kind: 'write', value: '2026-11-03T14:00:00.000Z' });
    // A time that does not exist on the target day moves forward with the clock.
    expect(planDateWrite({ current: '2026-03-07T07:30:00.000Z', targetDay: '2026-03-08', rule: OWNER_TIME, timeZone: NY })).toEqual({ kind: 'write', value: '2026-03-08T07:30:00.000Z' });
  });

  it('moves by the LOCAL day: an evening instant whose UTC day is tomorrow is still on today', () => {
    // 22:30 in New York on 13 December is 03:30Z on the 14th.
    expect(planDateWrite({ current: '2026-12-14T03:30:00.000Z', targetDay: '2026-12-13', rule: OWNER_TIME, timeZone: NY })).toEqual({ kind: 'noop' });
    expect(planDateWrite({ current: '2026-12-14T03:30:00.000Z', targetDay: '2026-12-14', rule: OWNER_TIME, timeZone: NY })).toEqual({ kind: 'write', value: '2026-12-15T03:30:00.000Z' });
  });

  it('utc and floating keep the stored UTC time', () => {
    expect(planDateWrite({ current: '2026-12-13T09:15:30.250Z', targetDay: '2027-01-31', rule: UTC_TIME, timeZone: NY })).toEqual({ kind: 'write', value: '2027-01-31T09:15:30.250Z' });
    expect(planDateWrite({ current: '2026-12-13T09:15:00Z', targetDay: '2026-12-14', rule: FLOATING_TIME })).toEqual({ kind: 'write', value: '2026-12-14T09:15:00.000Z' });
  });

  it('an item with no date, or a calendar date in a property that now has a time, goes to the start of the day', () => {
    expect(planDateWrite({ current: null, targetDay: '2026-12-13', rule: OWNER_TIME, timeZone: NY })).toEqual({ kind: 'write', value: '2026-12-13T05:00:00.000Z' });
    expect(planDateWrite({ current: '2026-12-10', targetDay: '2026-12-13', rule: OWNER_TIME, timeZone: NY })).toEqual({ kind: 'write', value: '2026-12-13T05:00:00.000Z' });
    expect(planDateWrite({ current: null, targetDay: '2026-12-13', rule: UTC_TIME })).toEqual({ kind: 'write', value: '2026-12-13T00:00:00.000Z' });
  });

  it('refuses a target that is not a day', () => {
    expect(planDateWrite({ current: null, targetDay: '2026-02-30', rule: OWNER_DATE })).toEqual({ kind: 'refused', reason: 'invalid-day' });
    expect(planDateWrite({ current: null, targetDay: 'soon', rule: OWNER_DATE })).toEqual({ kind: 'refused', reason: 'invalid-day' });
  });
});

describe('the query range and the placement', () => {
  it('asks for exactly the visible days, one day wider each side only for an instant read in the owner zone', () => {
    const grid = gridFor('week', '2026-12-13', 1);
    expect(queryRange(grid, OWNER_DATE)).toEqual({ from: '2026-12-07', to: '2026-12-13' });
    expect(queryRange(grid, UTC_TIME)).toEqual({ from: '2026-12-07', to: '2026-12-13' });
    expect(queryRange(grid, FLOATING_TIME)).toEqual({ from: '2026-12-07', to: '2026-12-13' });
    expect(queryRange(grid, OWNER_TIME)).toEqual({ from: '2026-12-06', to: '2026-12-14' });
    // At a month end the widened range crosses the month.
    expect(queryRange({ from: '2026-12-28', to: '2027-01-31' }, OWNER_TIME)).toEqual({ from: '2026-12-27', to: '2027-02-01' });
  });

  it('puts all-day items first, then by time and title, and drops what is off the grid', () => {
    const visible = ['2026-12-13', '2026-12-14'];
    const e = (id: string, title: string, day: string, time: string | null) => ({ item: id, id, title, time, day });
    const placed = placeOnDays(
      [e('a', 'Zed', '2026-12-13', null), e('b', 'Alpha', '2026-12-13', '09:00:00.000'), e('c', 'Beta', '2026-12-13', null), e('d', 'Early', '2026-12-13', '08:00:00.000'), e('x', 'Off', '2026-12-20', null), e('y', 'Next', '2026-12-14', '10:00:00.000')],
      visible,
    );
    expect(placed.get('2026-12-13')?.map((entry) => entry.id)).toEqual(['c', 'a', 'd', 'b']);
    expect(placed.get('2026-12-14')?.map((entry) => entry.id)).toEqual(['y']);
    expect(placed.has('2026-12-20')).toBe(false);
  });

  it('counts the overflow of a month cell', () => {
    expect(overflowOf(2)).toBe(0);
    expect(overflowOf(3)).toBe(0);
    expect(overflowOf(7)).toBe(4);
  });
});
