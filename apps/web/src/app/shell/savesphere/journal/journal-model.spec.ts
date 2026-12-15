import { describe, expect, it } from 'vitest';
import { calendarView, entryTitle, journalLink, moveFocus, neighbour, resolveJournalRoute, shiftYearMonth, splitEntries, withPeriod, yearsAgoLabel } from './journal-model';

describe('resolveJournalRoute', () => {
  it('the bare route is today, a full route is moved to the key date, anything else is not an entry', () => {
    expect(resolveJournalRoute(null, null, '2026-12-14')).toEqual({ period: 'day', date: '2026-12-14' });
    expect(resolveJournalRoute('day', '2026-12-16', '2026-12-14')).toEqual({ period: 'day', date: '2026-12-16' });
    expect(resolveJournalRoute('week', '2026-12-16', '2026-12-14')).toEqual({ period: 'week', date: '2026-12-14' });
    expect(resolveJournalRoute('week', '1970-01-01', '2026-12-14')).toBeNull();
    expect(resolveJournalRoute('month', '2026-12-16', '2026-12-14')).toBeNull();
    expect(resolveJournalRoute('day', '2026-02-30', '2026-12-14')).toBeNull();
    expect(resolveJournalRoute('day', null, '2026-12-14')).toBeNull();
  });
});

describe('navigation', () => {
  it('moves by a day or a week, across month and year ends, and stops at the supported years', () => {
    expect(neighbour({ period: 'day', date: '2026-12-31' }, 1)).toEqual({ period: 'day', date: '2027-01-01' });
    expect(neighbour({ period: 'day', date: '2026-03-01' }, -1)).toEqual({ period: 'day', date: '2026-02-28' });
    expect(neighbour({ period: 'week', date: '2026-12-14' }, 1)).toEqual({ period: 'week', date: '2026-12-21' });
    expect(neighbour({ period: 'day', date: '9999-12-31' }, 1)).toBeNull();
  });

  it('the day/week toggle keeps the moment: a day becomes its week, a week its Monday', () => {
    expect(withPeriod({ period: 'day', date: '2026-12-17' }, 'week')).toEqual({ period: 'week', date: '2026-12-14' });
    expect(withPeriod({ period: 'week', date: '2026-12-14' }, 'day')).toEqual({ period: 'day', date: '2026-12-14' });
  });

  it('names entries and links them', () => {
    expect(entryTitle({ period: 'day', date: '2026-12-14' })).toBe('Monday, 14 December 2026');
    expect(entryTitle({ period: 'week', date: '2026-12-14' })).toBe('Week 51, 2026');
    expect(journalLink('week', '2026-12-14')).toEqual(['/savesphere/journal', 'week', '2026-12-14']);
    expect(yearsAgoLabel(1)).toBe('1 year ago');
    expect(yearsAgoLabel(3)).toBe('3 years ago');
  });

  it('shifts the shown month and stops at the supported years', () => {
    expect(shiftYearMonth({ year: 2026, month: 12 }, 1)).toEqual({ year: 2027, month: 1 });
    expect(shiftYearMonth({ year: 2026, month: 1 }, -1)).toEqual({ year: 2025, month: 12 });
    expect(shiftYearMonth({ year: 2026, month: 3 }, -15)).toEqual({ year: 2024, month: 12 });
    expect(shiftYearMonth({ year: 1970, month: 1 }, -1)).toBeNull();
  });
});

describe('moveFocus', () => {
  it('arrows move a day or a week, Home and End the ends of the row, PageUp and PageDown a month with the day clamped', () => {
    expect(moveFocus('2026-12-14', 'ArrowLeft')).toBe('2026-12-13');
    expect(moveFocus('2026-12-14', 'ArrowRight')).toBe('2026-12-15');
    expect(moveFocus('2026-12-14', 'ArrowUp')).toBe('2026-12-07');
    expect(moveFocus('2026-12-14', 'ArrowDown')).toBe('2026-12-21');
    expect(moveFocus('2026-12-17', 'Home')).toBe('2026-12-14');
    expect(moveFocus('2026-12-17', 'End')).toBe('2026-12-20');
    expect(moveFocus('2026-01-31', 'PageDown')).toBe('2026-02-28');
    expect(moveFocus('2026-03-31', 'PageUp')).toBe('2026-02-28');
    expect(moveFocus('2026-12-14', 'PageDown')).toBe('2027-01-14');
    expect(moveFocus('2026-12-14', 'x')).toBeNull();
    expect(moveFocus('9999-12-31', 'ArrowRight')).toBeNull();
  });
});

describe('calendarView', () => {
  const entries = [
    { id: 'a', date: '2026-12-14', period: 'day' as const },
    { id: 'b', date: '2026-12-02', period: 'day' as const },
    { id: 'c', date: '2026-12-07', period: 'week' as const },
  ];

  it('splits day and week entries', () => {
    const { days, weeks } = splitEntries(entries);
    expect([...days].sort()).toEqual(['2026-12-02', '2026-12-14']);
    expect([...weeks]).toEqual(['2026-12-07']);
  });

  it('builds the month grid Monday first with dots, today, the open day and accessible labels; the range covers the whole grid', () => {
    const view = calendarView({ year: 2026, month: 12 }, entries, '2026-12-15', { period: 'day', date: '2026-12-14' });
    expect(view.title).toBe('December 2026');
    expect(view.from).toBe('2026-11-30');
    expect(view.to).toBe('2027-01-03');
    expect(view.weeks).toHaveLength(5);
    const cells = view.weeks.flatMap((week) => week.days);
    const open = cells.find((cell) => cell.date === '2026-12-14')!;
    expect(open).toMatchObject({ hasEntry: true, selected: true, isToday: false, inMonth: true, day: 14 });
    expect(open.label).toBe('Monday, 14 December 2026, has an entry, open');
    expect(cells.find((cell) => cell.date === '2026-12-15')!.label).toBe('Tuesday, 15 December 2026, today');
    expect(cells.find((cell) => cell.date === '2026-11-30')!.inMonth).toBe(false);
    expect(view.weeks[1]!.hasWeekEntry).toBe(true);
    expect(view.weeks[1]!.weekAriaLabel).toBe('Week 50, has an entry');
  });

  it('a week entry marks its row and every day of it, not the days', () => {
    const view = calendarView({ year: 2026, month: 12 }, entries, '2026-12-15', { period: 'week', date: '2026-12-14' });
    const row = view.weeks.find((week) => week.weekStart === '2026-12-14')!;
    expect(row.selected).toBe(true);
    expect(row.weekAriaLabel).toContain('open');
    expect(row.days.every((cell) => cell.inSelectedWeek && !cell.selected)).toBe(true);
    expect(view.weeks.filter((week) => week.selected)).toHaveLength(1);
  });
});
