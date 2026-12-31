import { describe, expect, it } from 'vitest';
import { QUICK_ADD_MAX_LENGTH } from './limits.js';
import { parseQuickAdd } from './quick-add.js';

// 2026-12-16 is a Wednesday.
const NOW = '2026-12-16T12:00:00Z';
const parse = (text: string, now: string = NOW, tz = 'UTC') => parseQuickAdd(text, { now, tz });
const due = (text: string, now?: string) => parse(text, now).due;

describe('dates', () => {
  it('reads today, tonight and tomorrow', () => {
    expect(parse('buy milk today')).toMatchObject({ title: 'buy milk', due: { date: '2026-12-16' } });
    expect(due('call tonight')).toEqual({ date: '2026-12-16' });
    expect(parse('tomorrow pay rent')).toMatchObject({ title: 'pay rent', due: { date: '2026-12-17' } });
    expect(due('x tmrw')).toEqual({ date: '2026-12-17' });
  });

  it('reads in N days, weeks and months, clamping month ends', () => {
    expect(due('x in 3 days')).toEqual({ date: '2026-12-19' });
    expect(due('x in 1 day')).toEqual({ date: '2026-12-17' });
    expect(due('x in 2 weeks')).toEqual({ date: '2026-12-30' });
    expect(due('x in 1 month')).toEqual({ date: '2027-01-16' });
    expect(due('x in 1 month', '2027-01-31T10:00:00Z')).toEqual({ date: '2027-02-28' });
    expect(due('x in 1 month', '2028-01-31T10:00:00Z')).toEqual({ date: '2028-02-29' });
    expect(due('x in 12 months', '2026-12-31T10:00:00Z')).toEqual({ date: '2027-12-31' });
    expect(due('x in 3 days', '2026-12-30T10:00:00Z')).toEqual({ date: '2027-01-02' });
  });

  it('leaves an out-of-range or malformed "in" phrase in the title', () => {
    expect(parse('x in 0 days')).toMatchObject({ title: 'x in 0 days' });
    expect(parse('x in 5000 days').due).toBeUndefined();
    expect(parse('x in 3 fortnights').due).toBeUndefined();
    expect(parse('stay in').title).toBe('stay in');
  });

  it('reads weekdays: bare is strictly after today, next is the following week, this allows today', () => {
    expect(due('x friday')).toEqual({ date: '2026-12-18' });
    expect(due('x wednesday')).toEqual({ date: '2026-12-23' });
    expect(due('x monday')).toEqual({ date: '2026-12-21' });
    expect(due('x next friday')).toEqual({ date: '2026-12-25' });
    expect(due('x next monday')).toEqual({ date: '2026-12-21' });
    expect(due('x next wednesday')).toEqual({ date: '2026-12-23' });
    expect(due('x this wednesday')).toEqual({ date: '2026-12-16' });
    expect(due('x this friday')).toEqual({ date: '2026-12-18' });
    expect(due('x on friday')).toEqual({ date: '2026-12-18' });
    expect(due('x next week')).toEqual({ date: '2026-12-23' });
    // From a Sunday (2026-12-20) the following week starts tomorrow.
    expect(due('x next friday', '2026-12-20T10:00:00Z')).toEqual({ date: '2026-12-25' });
    expect(due('x friday', '2026-12-20T10:00:00Z')).toEqual({ date: '2026-12-25' });
  });

  it('reads "on <month> <day>" and rolls over to the next year', () => {
    expect(due('x on dec 25')).toEqual({ date: '2026-12-25' });
    expect(due('x on December 16')).toEqual({ date: '2026-12-16' });
    expect(due('x on March 3rd')).toEqual({ date: '2027-03-03' });
    expect(due('x on dec 15')).toEqual({ date: '2027-12-15' });
    expect(due('x on sept 9')).toEqual({ date: '2027-09-09' });
  });

  it('waits for a leap day and refuses impossible dates', () => {
    expect(due('x on feb 29')).toEqual({ date: '2028-02-29' });
    expect(due('x on feb 29', '2028-01-10T00:00:00Z')).toEqual({ date: '2028-02-29' });
    expect(parse('x on feb 30')).toMatchObject({ title: 'x on feb 30' });
    expect(parse('x on apr 31').due).toBeUndefined();
  });

  it('does not treat a month name as a date without "on"', () => {
    expect(parse('read may 5 chapter')).toMatchObject({ title: 'read may 5 chapter' });
    expect(parse('read may 5 chapter').due).toBeUndefined();
  });

  it('reads ISO dates and keeps invalid ones in the title', () => {
    expect(due('x 2027-02-28')).toEqual({ date: '2027-02-28' });
    expect(due('x 2028-02-29')).toEqual({ date: '2028-02-29' });
    expect(parse('x 2027-02-29')).toMatchObject({ title: 'x 2027-02-29' });
    expect(parse('x 2026-13-01').due).toBeUndefined();
  });

  it('decides today from the zone', () => {
    const r = parse('x tomorrow', '2026-12-16T23:30:00Z', 'Asia/Tokyo');
    expect(r.due).toEqual({ date: '2026-12-18' });
    expect(parse('x today', '2026-12-16T03:30:00Z', 'America/New_York').due).toEqual({ date: '2026-12-15' });
  });

  it('keeps only the first date phrase', () => {
    const r = parse('tomorrow then friday');
    expect(r.due).toEqual({ date: '2026-12-17' });
    expect(r.title).toBe('then friday');
  });
});

describe('times', () => {
  it('reads 12 and 24 hour times', () => {
    expect(due('x tomorrow 5pm')).toEqual({ date: '2026-12-17', time: '17:00' });
    expect(due('x tomorrow at 5:30pm')).toEqual({ date: '2026-12-17', time: '17:30' });
    expect(due('x friday 17:00')).toEqual({ date: '2026-12-18', time: '17:00' });
    expect(due('x today 5 pm')).toEqual({ date: '2026-12-16', time: '17:00' });
    expect(due('x 12am')).toEqual({ date: '2026-12-16', time: '00:00' });
    expect(due('x 12pm')).toEqual({ date: '2026-12-16', time: '12:00' });
    expect(due('x 9:05am')).toEqual({ date: '2026-12-16', time: '09:05' });
    expect(due('x at noon')).toEqual({ date: '2026-12-16', time: '12:00' });
    expect(due('x 00:00')).toEqual({ date: '2026-12-16', time: '00:00' });
  });

  it('means today when only a time is given', () => {
    expect(parse('call at 5pm')).toMatchObject({ title: 'call', due: { date: '2026-12-16', time: '17:00' } });
  });

  it('refuses impossible times and a bare number', () => {
    expect(parse('x 13pm').due).toBeUndefined();
    expect(parse('x 0pm').due).toBeUndefined();
    expect(parse('x 25:00').due).toBeUndefined();
    expect(parse('x 10:75').due).toBeUndefined();
    expect(parse('buy 5 apples')).toMatchObject({ title: 'buy 5 apples' });
    expect(parse('meet at the cafe').title).toBe('meet at the cafe');
  });
});

describe('priority', () => {
  it.each([
    ['!high', 'high'], ['!h', 'high'], ['!!!', 'high'], ['!medium', 'medium'], ['!m', 'medium'], ['!low', 'low'], ['!l', 'low'], ['!HIGH', 'high'],
  ])('reads %s', (token, priority) => {
    expect(parse(`ship it ${token}`)).toMatchObject({ title: 'ship it', priority });
  });

  it('leaves an unknown bang word alone', () => {
    expect(parse('wow !urgent')).toMatchObject({ title: 'wow !urgent' });
    expect(parse('wow !urgent').priority).toBeUndefined();
  });
});

describe('recurrence', () => {
  it('captures the phrase, removes it from the title and sets no due', () => {
    const r = parse('water plants every monday');
    expect(r).toMatchObject({ title: 'water plants', recurrencePhrase: 'every monday' });
    expect(r.due).toBeUndefined();
  });

  it.each(['every day', 'every week', 'every month', 'every year', 'every weekday', 'every other week', 'every 2 weeks', 'every 3 days', 'daily', 'weekly', 'monthly', 'yearly', 'Every Friday'])('captures %s', (phrase) => {
    expect(parse(`task ${phrase} !low`)).toMatchObject({ title: 'task', recurrencePhrase: phrase, priority: 'low' });
  });

  it.each([
    'every 3 days after completion', '3 days after I finish it', 'every week after done', 'monthly on the 15th', 'every month on the 1st', 'every last friday', 'every first monday of the month',
  ])('captures the whole of %s', (phrase) => {
    expect(parse(`task ${phrase} !low`)).toMatchObject({ title: 'task', recurrencePhrase: phrase, priority: 'low' });
    expect(parse(`task ${phrase}`).due).toBeUndefined();
  });

  it('keeps a dangling every in the title', () => {
    expect(parse('every')).toMatchObject({ title: 'every' });
    expect(parse('every 0 days').recurrencePhrase).toBeUndefined();
    expect(parse('every dayx').recurrencePhrase).toBeUndefined();
    expect(parse('do every thing').recurrencePhrase).toBeUndefined();
  });

  it('combines with a start date and a time', () => {
    const r = parse('standup every day at 9am tomorrow');
    expect(r).toMatchObject({ title: 'standup', recurrencePhrase: 'every day', due: { date: '2026-12-17', time: '09:00' } });
  });
});

describe('tokens and title', () => {
  it('reports offsets so the UI can highlight', () => {
    const text = 'pay rent  tomorrow at 5pm !high';
    const r = parse(text);
    expect(r.title).toBe('pay rent');
    expect(r.tokens.map((t) => [t.kind, t.text, text.slice(t.start, t.end)])).toEqual([
      ['date', 'tomorrow', 'tomorrow'], ['time', 'at 5pm', 'at 5pm'], ['priority', '!high', '!high'],
    ]);
  });

  it('collapses spaces and trims', () => {
    expect(parse('   a    b   tomorrow   c  ').title).toBe('a b c');
  });

  it('returns an empty title for an all-phrase input', () => {
    expect(parse('tomorrow').title).toBe('');
    expect(parse('').title).toBe('');
    expect(parse('   ')).toEqual({ title: '', tokens: [] });
  });

  it('keeps plain text intact', () => {
    expect(parse('Write the report')).toEqual({ title: 'Write the report', tokens: [] });
  });
});

describe('limits and safety', () => {
  it('truncates over-long input', () => {
    const r = parse(`${'a '.repeat(400)}tomorrow`);
    expect(r.title.length).toBeLessThanOrEqual(QUICK_ADD_MAX_LENGTH);
    expect(r.due).toBeUndefined();
  });

  it('does not split a surrogate pair at the boundary', () => {
    const r = parse(`${'a'.repeat(QUICK_ADD_MAX_LENGTH - 1)}\u{1F600}`);
    expect(r.title).toBe('a'.repeat(QUICK_ADD_MAX_LENGTH - 1));
  });

  it('survives a bad clock, a bad zone and non-string input', () => {
    expect(parse('x tomorrow', 'garbage').due).toBeUndefined();
    expect(parse('x tomorrow', NOW, 'Not/AZone').due).toEqual({ date: '2026-12-17' });
    expect(parseQuickAdd(undefined as unknown as string, { now: NOW, tz: 'UTC' })).toEqual({ title: '', tokens: [] });
    expect(parseQuickAdd('x tomorrow', { now: Number.NaN, tz: 'UTC' }).title).toBe('x tomorrow');
  });

  it('accepts epoch milliseconds', () => {
    expect(parseQuickAdd('x tomorrow', { now: Date.UTC(2026, 11, 16, 12), tz: 'UTC' }).due).toEqual({ date: '2026-12-17' });
  });

  it('never throws on random input and keeps its invariants', () => {
    let seed = 0x2f6e2b1;
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    const vocabulary = ['tomorrow', 'today', 'in', 'next', 'this', 'on', 'at', 'every', 'other', 'monday', 'friday', 'dec', 'feb', '29', '30', '5pm', '5:30', 'am', 'pm', '!high', '!!!', '!', '2026-12-31', '2026-02-30', 'daily', 'noon', '99999999999', '-1', '\u{1F600}', '\ud800', '\n', '\t', '', '   ', ',', '.', '__proto__', 'constructor', 'weeks', 'months', 'th'];
    const alphabet = 'abc 0123456789:-,.!?\n\té中😀';
    for (let n = 0; n < 4000; n++) {
      let text = '';
      const parts = Math.floor(random() * 12);
      for (let k = 0; k < parts; k++) {
        text += random() < 0.7 ? vocabulary[Math.floor(random() * vocabulary.length)]! : Array.from({ length: Math.floor(random() * 10) }, () => alphabet.charAt(Math.floor(random() * alphabet.length))).join('');
        text += random() < 0.8 ? ' ' : '';
      }
      if (random() < 0.02) text = text.repeat(60);
      const r = parse(text);
      expect(r.title.length).toBeLessThanOrEqual(QUICK_ADD_MAX_LENGTH);
      let last = -1;
      for (const t of r.tokens) {
        expect(t.start).toBeGreaterThanOrEqual(0);
        expect(t.end).toBeGreaterThan(t.start);
        expect(t.start).toBeGreaterThanOrEqual(last);
        last = t.end;
      }
      if (r.due !== undefined) expect(r.due.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      if (r.due?.time !== undefined) expect(r.due.time).toMatch(/^([01]\d|2[0-3]):[0-5]\d$/);
    }
  });
});
