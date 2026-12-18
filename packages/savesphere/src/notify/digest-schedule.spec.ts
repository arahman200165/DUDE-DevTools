import { describe, expect, it } from 'vitest';
import { digestDue, digestSlots, nextDigestAt } from './digest-schedule.js';
import { parseNotifyPreferences } from './model.js';
import type { NotifyPreferences } from './model.js';

const NY = 'America/New_York';
const prefs = (digest: Partial<NotifyPreferences['digest']> = {}): NotifyPreferences => parseNotifyPreferences({ digest: { enabled: true, cadence: 'daily', time: '08:00', weekday: 1, ...digest } });
const iso = (d: Date | null): string | null => (d === null ? null : d.toISOString());

describe('nextDigestAt (Milestone 1041)', () => {
  it('is null while the schedule is off', () => {
    expect(nextDigestAt(prefs({ enabled: false }), 'UTC', '2026-12-17T00:00:00Z', '2026-12-18T12:00:00Z')).toBeNull();
  });

  it('daily: the first slot after the baseline, which is the next one when the baseline is after today\'s slot', () => {
    expect(iso(nextDigestAt(prefs(), 'UTC', '2026-12-17T09:00:00Z', '2026-12-17T10:00:00Z'))).toBe('2026-12-18T08:00:00.000Z');
    expect(iso(nextDigestAt(prefs(), 'UTC', '2026-12-17T07:00:00Z', '2026-12-17T07:30:00Z'))).toBe('2026-12-17T08:00:00.000Z');
  });

  it('a schedule turned on after today\'s slot has not missed it (the baseline is the turn-on instant)', () => {
    const next = nextDigestAt(prefs(), 'UTC', '2026-12-17T09:00:00Z', '2026-12-17T09:00:00Z');
    expect(iso(next)).toBe('2026-12-18T08:00:00.000Z');
    expect(digestDue(prefs(), 'UTC', '2026-12-17T09:00:00Z', '2026-12-17T09:00:00Z')).toBe(false);
  });

  it('is due at the slot and at any later time until a send moves the baseline', () => {
    const p = prefs();
    expect(digestDue(p, 'UTC', '2026-12-16T08:00:05Z', '2026-12-17T07:59:59Z')).toBe(false);
    expect(digestDue(p, 'UTC', '2026-12-16T08:00:05Z', '2026-12-17T08:00:00Z')).toBe(true);
    expect(digestDue(p, 'UTC', '2026-12-16T08:00:05Z', '2026-12-17T20:00:00Z')).toBe(true);
    expect(digestDue(p, 'UTC', '2026-12-17T08:00:30Z', '2026-12-17T20:00:00Z')).toBe(false);
  });

  it('reads the time as wall time in the owner zone (08:00 New York is 13:00Z in winter, 12:00Z in summer)', () => {
    expect(iso(nextDigestAt(prefs(), NY, '2026-12-17T00:00:00Z', '2026-12-17T01:00:00Z'))).toBe('2026-12-17T13:00:00.000Z');
    expect(iso(nextDigestAt(prefs(), NY, '2026-07-17T00:00:00Z', '2026-07-17T01:00:00Z'))).toBe('2026-07-17T12:00:00.000Z');
  });

  it('weekly: only the chosen ISO weekday (Monday 1 and Sunday 7)', () => {
    // 2026-12-17 is a Thursday.
    expect(iso(nextDigestAt(prefs({ cadence: 'weekly', weekday: 1 }), 'UTC', '2026-12-17T00:00:00Z', '2026-12-17T01:00:00Z'))).toBe('2026-12-21T08:00:00.000Z');
    expect(iso(nextDigestAt(prefs({ cadence: 'weekly', weekday: 7 }), 'UTC', '2026-12-17T00:00:00Z', '2026-12-17T01:00:00Z'))).toBe('2026-12-20T08:00:00.000Z');
    expect(iso(nextDigestAt(prefs({ cadence: 'weekly', weekday: 4 }), 'UTC', '2026-12-17T09:00:00Z', '2026-12-17T09:00:00Z'))).toBe('2026-12-24T08:00:00.000Z');
  });

  it('weekday is read in the owner zone, not UTC (Tokyo Monday 08:00 is Sunday 23:00Z)', () => {
    expect(iso(nextDigestAt(prefs({ cadence: 'weekly', weekday: 1 }), 'Asia/Tokyo', '2026-12-17T00:00:00Z', '2026-12-17T01:00:00Z'))).toBe('2026-12-20T23:00:00.000Z');
  });

  it('DST: the spring-forward day keeps 08:00 local (12:00Z after the change) and a time in the gap moves forward by the gap (02:30 reads as 03:30 EDT)', () => {
    // 2026-03-08: New York jumps 02:00 EST to 03:00 EDT.
    expect(iso(nextDigestAt(prefs(), NY, '2026-03-07T14:00:00Z', '2026-03-07T15:00:00Z'))).toBe('2026-03-08T12:00:00.000Z');
    expect(iso(nextDigestAt(prefs({ time: '02:30' }), NY, '2026-03-07T12:00:00Z', '2026-03-07T12:30:00Z'))).toBe('2026-03-08T07:30:00.000Z');
  });

  it('DST: the fall-back day keeps 08:00 local (13:00Z after the change) and an overlapping time is the first occurrence', () => {
    // 2026-11-01: New York falls back 02:00 EDT to 01:00 EST.
    expect(iso(nextDigestAt(prefs(), NY, '2026-10-31T13:00:00Z', '2026-10-31T14:00:00Z'))).toBe('2026-11-01T13:00:00.000Z');
    expect(iso(nextDigestAt(prefs({ time: '01:30' }), NY, '2026-10-31T12:00:00Z', '2026-10-31T12:30:00Z'))).toBe('2026-11-01T05:30:00.000Z');
  });

  it('missed windows: a Hub that was down for three days finds ONE due slot, and after one send the next is in the future (at most one catch-up)', () => {
    const p = prefs();
    const lastSent = '2026-12-10T08:00:03Z';
    const now = '2026-12-13T12:00:00Z';
    expect(digestDue(p, 'UTC', lastSent, now)).toBe(true);
    // The send happens at `now`: the baseline moves to it and nothing else is due.
    expect(digestDue(p, 'UTC', now, now)).toBe(false);
    expect(iso(nextDigestAt(p, 'UTC', now, now))).toBe('2026-12-14T08:00:00.000Z');
    expect(digestDue(p, 'UTC', now, '2026-12-13T23:59:00Z')).toBe(false);
  });

  it('a baseline months old is due once and never scans without bound', () => {
    expect(digestDue(prefs(), 'UTC', '2026-01-01T00:00:00Z', '2026-12-17T12:00:00Z')).toBe(true);
    expect(digestDue(prefs({ cadence: 'weekly', weekday: 3 }), 'UTC', '2026-01-01T00:00:00Z', '2026-12-17T12:00:00Z')).toBe(true);
    expect(digestDue(prefs(), 'UTC', '2026-12-17T12:00:00Z', '2026-12-17T12:00:00Z')).toBe(false);
  });

  it('a baseline just older than the scan window never yields a slot before it, and the answer never moves earlier as the clock advances (Milestone 1045 gate)', () => {
    // Weekly Sunday 21:40 in Lord Howe (UTC+10:30): the baseline is 21:46 local on the Sunday that opens a window nine days back, six minutes AFTER that day's slot.
    const p = prefs({ cadence: 'weekly', weekday: 7, time: '21:40' });
    const since = '2028-05-07T11:16:06.110Z';
    const next = nextDigestAt(p, 'Australia/Lord_Howe', since, '2028-05-16T15:42:55.701Z')!;
    expect(next.getTime()).toBeGreaterThan(Date.parse(since));
    expect(next.toISOString()).toBe('2028-05-14T11:10:00.000Z');
    // The same baseline, daily 01:18 UTC: a later clock may not answer an earlier slot than an earlier clock did.
    const daily = prefs({ time: '01:18' });
    const early = nextDigestAt(daily, 'UTC', '2026-12-06T02:00:00Z', '2026-12-14T12:00:00Z')!.getTime();
    const late = nextDigestAt(daily, 'UTC', '2026-12-06T02:00:00Z', '2026-12-16T12:00:00Z')!.getTime();
    expect(early).toBe(Date.parse('2026-12-07T01:18:00Z'));
    expect(late).toBeGreaterThanOrEqual(early);
  });

  it('a weekly missed window sends once and the next slot is a week away', () => {
    const p = prefs({ cadence: 'weekly', weekday: 1 });
    expect(digestDue(p, 'UTC', '2026-12-07T08:00:01Z', '2026-12-17T10:00:00Z')).toBe(true);
    expect(iso(nextDigestAt(p, 'UTC', '2026-12-17T10:00:00Z', '2026-12-17T10:00:00Z'))).toBe('2026-12-21T08:00:00.000Z');
  });

  it('is total: an unreadable baseline or clock never throws and an unknown zone reads as UTC', () => {
    expect(nextDigestAt(prefs(), 'UTC', 'never', '2026-12-17T07:00:00Z')?.toISOString()).toBe('2026-12-17T08:00:00.000Z');
    expect(nextDigestAt(prefs(), 'UTC', '2026-12-17T00:00:00Z', 'garbage')).toBeNull();
    expect(nextDigestAt(prefs(), 'Not/AZone', '2026-12-17T00:00:00Z', '2026-12-17T01:00:00Z')?.toISOString()).toBe('2026-12-17T08:00:00.000Z');
  });

  it('digestSlots lists the slots of a range in order, one per matching local day', () => {
    const daily = digestSlots(prefs(), 'UTC', '2026-12-14', '2026-12-16').map((n) => new Date(n).toISOString());
    expect(daily).toEqual(['2026-12-14T08:00:00.000Z', '2026-12-15T08:00:00.000Z', '2026-12-16T08:00:00.000Z']);
    expect(digestSlots(prefs({ cadence: 'weekly', weekday: 2 }), 'UTC', '2026-12-14', '2026-12-27')).toHaveLength(2);
  });
});
