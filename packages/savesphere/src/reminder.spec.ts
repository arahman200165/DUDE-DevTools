import { describe, expect, it } from 'vitest';
import { REMINDERS_PER_ITEM_LIMIT } from './limits.js';
import {
  computeTaskReminders, deliverAt, dismiss, dueInstantOf, dueReminders, inQuietHours, markFired, mergeReminder, REMINDER_KINDS, REMINDER_STATES, reminderId, reschedulePlan, snooze, validateReminderSettings,
} from './reminder.js';
import type { QuietHours, Reminder, ReminderSettings, ReminderTask } from './reminder.js';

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

const NOW = '2026-12-14T12:00:00.000Z';
const settings = (over: Partial<ReminderSettings> = {}): ReminderSettings => ({ defaultOffsetsMinutes: [0], ownerTz: 'America/New_York', ...over });
const task = (over: Partial<ReminderTask> = {}): ReminderTask => ({ id: 't1', status: 'todo', due: '2026-12-15', ...over });
const rem = (over: Partial<Reminder> = {}): Reminder => ({ id: 'r1', itemId: 'i1', kind: 'custom', at: '2026-12-15T14:00:00.000Z', state: 'pending', updatedAt: '2026-12-14T00:00:00.000Z', ...over });

describe('computeTaskReminders', () => {
  it('derives deterministic ids and a 09:00 local reminder for an all-day task', () => {
    const plan = computeTaskReminders(task(), settings({ defaultOffsetsMinutes: [60, 0, 15] }), [], NOW);
    expect(plan.reminders.map((r) => [r.id, r.kind, r.at, r.state])).toEqual([
      ['rem:t1:due:0', 'due', '2026-12-15T14:00:00.000Z', 'pending'], // 09:00 EST
      ['rem:t1:before:15', 'before', '2026-12-15T13:45:00.000Z', 'pending'],
      ['rem:t1:before:60', 'before', '2026-12-15T13:00:00.000Z', 'pending'],
    ]);
    expect(plan.removeIds).toEqual([]);
    expect(reminderId('t1', 'before', 15)).toBe('rem:t1:before:15');
  });

  it('two offline replicas derive the same rows', () => {
    const a = computeTaskReminders(task(), settings({ defaultOffsetsMinutes: [0, 30] }), [], '2026-12-14T10:00:00.000Z');
    const b = computeTaskReminders(task(), settings({ defaultOffsetsMinutes: [30, 0, 0] }), [], '2026-12-14T11:00:00.000Z');
    expect(a.reminders.map((r) => [r.id, r.at])).toEqual(b.reminders.map((r) => [r.id, r.at]));
    expect(mergeReminder(a.reminders[0]!, b.reminders[0]!).id).toBe('rem:t1:due:0');
  });

  it('uses the all-day time and the zone, and an instant due as it is', () => {
    expect(computeTaskReminders(task(), settings({ allDayTime: '18:30', ownerTz: 'Asia/Kolkata' }), [], NOW).reminders[0]!.at).toBe('2026-12-15T13:00:00.000Z');
    expect(computeTaskReminders(task({ due: '2026-12-15T16:20:00.000Z' }), settings({ ownerTz: 'Asia/Kolkata' }), [], NOW).reminders[0]!.at).toBe('2026-12-15T16:20:00.000Z');
    expect(dueInstantOf('2026-03-08', 'America/New_York', '02:30')).toBe(Date.parse('2026-03-08T07:30:00.000Z')); // a gap resolves forward
    expect(dueInstantOf('nonsense', 'UTC')).toBeNull();
  });

  it('yields none for a completed, cancelled or undated task and lists the stored rows to remove', () => {
    const stored = computeTaskReminders(task(), settings({ defaultOffsetsMinutes: [0, 15] }), [], NOW).reminders;
    const custom = rem({ id: 'rem:t1:custom:x', itemId: 't1', kind: 'custom' });
    for (const t of [task({ status: 'done' }), task({ status: 'cancelled' }), task({ due: null }), task({ due: 'garbage' })]) {
      const plan = computeTaskReminders(t, settings({ defaultOffsetsMinutes: [0, 15] }), [...stored, custom], NOW);
      expect(plan.reminders).toEqual([]);
      expect(plan.removeIds).toEqual(['rem:t1:before:15', 'rem:t1:due:0']);
    }
  });

  it('keeps a fired or dismissed reminder for an unchanged instant and resets it when the due changes', () => {
    const [first] = computeTaskReminders(task(), settings(), [], NOW).reminders;
    const dismissed = dismiss(first!, '2026-12-15T14:05:00.000Z');
    const same = computeTaskReminders(task(), settings(), [dismissed], '2026-12-15T15:00:00.000Z');
    expect(same.reminders).toEqual([dismissed]);
    const moved = computeTaskReminders(task({ due: '2026-12-16' }), settings(), [dismissed], '2026-12-15T15:00:00.000Z');
    expect(moved.reminders).toEqual([{ id: 'rem:t1:due:0', itemId: 't1', kind: 'due', at: '2026-12-16T14:00:00.000Z', state: 'pending', updatedAt: '2026-12-15T15:00:00.000Z' }]);
    const fired = markFired(first!, '2026-12-15T14:00:00.000Z');
    expect(computeTaskReminders(task(), settings(), [fired], NOW).reminders[0]!.state).toBe('fired');
  });

  it('drops a removed offset, ignores other items and custom rows, and honours the per-item limit', () => {
    const before = computeTaskReminders(task(), settings({ defaultOffsetsMinutes: [0, 10] }), [], NOW).reminders;
    const other = rem({ id: 'rem:t2:due:0', itemId: 't2', kind: 'due' });
    const plan = computeTaskReminders(task(), settings({ defaultOffsetsMinutes: [0] }), [...before, other], NOW);
    expect(plan.reminders.map((r) => r.id)).toEqual(['rem:t1:due:0']);
    expect(plan.removeIds).toEqual(['rem:t1:before:10']);
    const many = computeTaskReminders(task(), settings({ defaultOffsetsMinutes: Array.from({ length: 25 }, (_, i) => i * 5) }), [], NOW);
    expect(many.reminders).toHaveLength(REMINDERS_PER_ITEM_LIMIT);
    expect(REMINDERS_PER_ITEM_LIMIT).toBe(10);
    const customs = Array.from({ length: 4 }, (_, i) => rem({ id: `c${i}`, itemId: 't1' }));
    expect(computeTaskReminders(task(), settings({ defaultOffsetsMinutes: Array.from({ length: 10 }, (_, i) => i) }), customs, NOW).reminders).toHaveLength(6);
  });

  it('skips invalid offsets', () => {
    const plan = computeTaskReminders(task(), settings({ defaultOffsetsMinutes: [-5, 1.5, 0, 9_999_999, Number.NaN] }), [], NOW);
    expect(plan.reminders.map((r) => r.id)).toEqual(['rem:t1:due:0']);
  });
});

describe('validateReminderSettings', () => {
  it('names the first problem', () => {
    expect(validateReminderSettings(settings())).toBeNull();
    expect(validateReminderSettings(settings({ defaultOffsetsMinutes: [0, 0] }))).toBe('offsets');
    expect(validateReminderSettings(settings({ defaultOffsetsMinutes: Array.from({ length: 11 }, (_, i) => i) }))).toBe('offsets');
    expect(validateReminderSettings(settings({ ownerTz: 'Nope/Nope' }))).toBe('owner-tz');
    expect(validateReminderSettings(settings({ allDayTime: '25:00' }))).toBe('all-day-time');
    expect(validateReminderSettings(settings({ quietHours: { start: '22:00', end: '7:00', tz: 'UTC' } }))).toBe('quiet-hours');
    expect(validateReminderSettings(settings({ quietHours: { start: '22:00', end: '07:00', tz: 'UTC' } }))).toBeNull();
  });
});

describe('reschedulePlan', () => {
  const all = (tasks: ReminderTask[], s: ReminderSettings, existing: Reminder[] = []) => computeTaskReminders(tasks[0]!, s, existing, NOW).reminders;

  it('recomputes an all-day reminder when the owner zone changes, but not an instant due', () => {
    const tasks = [task(), task({ id: 't2', due: '2026-12-15T16:20:00.000Z' })];
    const existing = [...all([tasks[0]!], settings()), ...computeTaskReminders(tasks[1]!, settings(), [], NOW).reminders];
    const plan = reschedulePlan(tasks, existing, settings(), { kind: 'zone-changed', newTz: 'Europe/London' }, NOW);
    expect(plan.reminders.map((r) => [r.id, r.at])).toEqual([['rem:t1:due:0', '2026-12-15T09:00:00.000Z']]);
    expect(plan.rearm.map((r) => r.id)).toEqual(['rem:t1:due:0', 'rem:t2:due:0']);
    expect(plan.removeIds).toEqual([]);
  });

  it('does not alert twice for travelling: a zone change keeps a resolved state, a due change resets it', () => {
    const [first] = all([task()], settings());
    const fired = markFired(first!, '2026-12-15T14:00:00.000Z');
    const zone = reschedulePlan([task()], [fired], settings(), { kind: 'zone-changed', newTz: 'Asia/Kolkata' }, '2026-12-15T15:00:00.000Z');
    expect(zone.reminders[0]).toMatchObject({ at: '2026-12-15T03:30:00.000Z', state: 'fired' });
    expect(zone.rearm).toEqual([]);
    const due = reschedulePlan([task({ due: '2026-12-20' })], [fired], settings(), { kind: 'due-changed' }, '2026-12-15T15:00:00.000Z');
    expect(due.reminders[0]).toMatchObject({ at: '2026-12-20T14:00:00.000Z', state: 'pending' });
    expect(due.rearm).toEqual([{ id: 'rem:t1:due:0', at: '2026-12-20T14:00:00.000Z' }]);
  });

  it('a clock change changes no row and re-arms the future ones, deferred past quiet hours', () => {
    const quiet: QuietHours = { start: '22:00', end: '07:00', tz: 'America/New_York' };
    const rows = [rem({ id: 'a', at: '2026-12-15T04:00:00.000Z' }), rem({ id: 'b', at: '2026-12-15T20:00:00.000Z' }), rem({ id: 'c', at: '2026-12-13T20:00:00.000Z' }), rem({ id: 'd', at: '2026-12-16T20:00:00.000Z', state: 'dismissed' })];
    const plan = reschedulePlan([], rows, settings({ quietHours: quiet }), { kind: 'time-set' }, NOW);
    expect(plan.reminders).toEqual([]);
    expect(plan.rearm).toEqual([{ id: 'a', at: '2026-12-15T12:00:00.000Z' }, { id: 'b', at: '2026-12-15T20:00:00.000Z' }]);
  });

  it('removes the rows of a task that was completed', () => {
    const rows = all([task()], settings());
    const plan = reschedulePlan([task({ status: 'done' })], rows, settings(), { kind: 'due-changed' }, NOW);
    expect(plan.removeIds).toEqual(['rem:t1:due:0']);
    expect(plan.rearm).toEqual([]);
  });
});

describe('dueReminders and quiet hours', () => {
  const quiet: QuietHours = { start: '22:00', end: '07:00', tz: 'America/New_York' };

  it('returns pending reminders that have passed and snoozed ones whose snooze ended, soonest first', () => {
    const rows = [
      rem({ id: 'b', at: '2026-12-14T11:00:00.000Z' }),
      rem({ id: 'a', at: '2026-12-14T10:00:00.000Z' }),
      rem({ id: 'future', at: '2026-12-14T13:00:00.000Z' }),
      rem({ id: 'snoozed-over', at: '2026-12-14T09:00:00.000Z', state: 'snoozed', snoozedUntil: '2026-12-14T11:30:00.000Z' }),
      rem({ id: 'snoozed-on', at: '2026-12-14T09:00:00.000Z', state: 'snoozed', snoozedUntil: '2026-12-14T12:30:00.000Z' }),
      rem({ id: 'fired', at: '2026-12-14T09:00:00.000Z', state: 'fired' }),
      rem({ id: 'dismissed', at: '2026-12-14T09:00:00.000Z', state: 'dismissed' }),
    ];
    expect(dueReminders(rows, NOW).map((r) => r.id)).toEqual(['a', 'b', 'snoozed-over']);
    expect(dueReminders(rows, 'garbage')).toEqual([]);
  });

  it('defers delivery to the end of a window that spans midnight, and never drops', () => {
    const r = rem({ at: '2026-12-15T04:00:00.000Z' }); // 23:00 EST
    expect(inQuietHours(Date.parse(r.at), quiet)).toBe(true);
    expect(dueReminders([r], '2026-12-15T05:00:00.000Z', quiet)).toEqual([]);
    expect(dueReminders([r], '2026-12-15T11:59:00.000Z', quiet)).toEqual([]); // 06:59
    expect(dueReminders([r], '2026-12-15T12:00:00.000Z', quiet)).toEqual([r]); // 07:00
    expect(deliverAt(r, quiet)).toBe('2026-12-15T12:00:00.000Z');
    // After midnight, still inside: the end is the same date.
    const after = rem({ at: '2026-12-15T09:00:00.000Z' }); // 04:00 EST
    expect(deliverAt(after, quiet)).toBe('2026-12-15T12:00:00.000Z');
    // A reminder due before the window but read during it is held too.
    expect(dueReminders([rem({ at: '2026-12-15T02:00:00.000Z' })], '2026-12-15T04:00:00.000Z', quiet)).toEqual([]);
    expect(deliverAt(rem({ at: '2026-12-15T15:00:00.000Z' }), quiet)).toBe('2026-12-15T15:00:00.000Z');
    expect(deliverAt(rem({ state: 'fired' }), quiet)).toBeNull();
  });

  it('handles a window within one day, an empty window and no window', () => {
    const noon: QuietHours = { start: '12:00', end: '13:00', tz: 'UTC' };
    expect(deliverAt(rem({ at: '2026-12-15T12:30:00.000Z' }), noon)).toBe('2026-12-15T13:00:00.000Z');
    expect(deliverAt(rem({ at: '2026-12-15T13:00:00.000Z' }), noon)).toBe('2026-12-15T13:00:00.000Z');
    expect(deliverAt(rem({ at: '2026-12-15T12:30:00.000Z' }), { start: '12:00', end: '12:00', tz: 'UTC' })).toBe('2026-12-15T12:30:00.000Z');
    expect(deliverAt(rem({ at: '2026-12-15T12:30:00.000Z' }), { start: 'x', end: '12:00', tz: 'UTC' })).toBe('2026-12-15T12:30:00.000Z');
    expect(deliverAt(rem({ at: '2026-12-15T12:30:00.000Z' }))).toBe('2026-12-15T12:30:00.000Z');
  });

  it('keeps the window in local wall time across DST', () => {
    // Spring forward 2026-03-08: 22:00-07:00 ends at 07:00 EDT (11:00Z), not 07:00 EST.
    expect(deliverAt(rem({ at: '2026-03-08T05:00:00.000Z' }), quiet)).toBe('2026-03-08T11:00:00.000Z');
    expect(inQuietHours(Date.parse('2026-03-08T10:59:00.000Z'), quiet)).toBe(true);
    expect(inQuietHours(Date.parse('2026-03-08T11:00:00.000Z'), quiet)).toBe(false);
    // Fall back 2026-11-01: ends at 07:00 EST (12:00Z).
    expect(deliverAt(rem({ at: '2026-11-01T05:30:00.000Z' }), quiet)).toBe('2026-11-01T12:00:00.000Z');
    expect(inQuietHours(Date.parse('2026-11-01T11:59:00.000Z'), quiet)).toBe(true);
    // A window ending inside the gap ends at the first instant after the jump (03:00 EDT), not at the shifted 03:30.
    const gap: QuietHours = { start: '01:00', end: '02:30', tz: 'America/New_York' };
    expect(deliverAt(rem({ at: '2026-03-08T06:30:00.000Z' }), gap)).toBe('2026-03-08T07:00:00.000Z');
    // A window ending in the overlap ends at its first 01:30 for a reminder before it, and at the second for one in the repeated hour.
    const fold: QuietHours = { start: '00:00', end: '01:30', tz: 'America/New_York' };
    expect(deliverAt(rem({ at: '2026-11-01T04:10:00.000Z' }), fold)).toBe('2026-11-01T05:30:00.000Z');
    expect(deliverAt(rem({ at: '2026-11-01T06:10:00.000Z' }), fold)).toBe('2026-11-01T06:30:00.000Z');
  });

  it('uses a half-hour zone', () => {
    const kolkata: QuietHours = { start: '22:00', end: '07:00', tz: 'Asia/Kolkata' };
    expect(deliverAt(rem({ at: '2026-12-15T17:00:00.000Z' }), kolkata)).toBe('2026-12-16T01:30:00.000Z'); // 22:30 IST is inside; 07:00 IST next day is 01:30Z on the 16th
  });
});

describe('state changes', () => {
  it('snoozes, dismisses and fires', () => {
    const r = rem();
    const s = snooze(r, '2026-12-15T15:00:00.000Z', NOW);
    expect(s).toMatchObject({ state: 'snoozed', snoozedUntil: '2026-12-15T15:00:00.000Z', updatedAt: NOW });
    expect(dueReminders([s], '2026-12-15T14:59:00.000Z')).toEqual([]);
    expect(dueReminders([s], '2026-12-15T15:00:00.000Z')).toEqual([s]);
    const f = markFired(s, '2026-12-15T15:00:01.000Z');
    expect(f.state).toBe('fired');
    expect('snoozedUntil' in f).toBe(false);
    expect(markFired(f, 'later')).toBe(f);
    const d = dismiss(f, '2026-12-15T16:00:00.000Z');
    expect(d.state).toBe('dismissed');
    expect(markFired(d, 'later')).toBe(d);
    expect(snooze(d, '2026-12-16T00:00:00.000Z', 'later')).toBe(d);
    expect(snooze(r, 'garbage', NOW)).toBe(r);
    expect(dismiss(d, 'later')).toBe(d);
  });
});

describe('mergeReminder', () => {
  const t = (n: number): string => new Date(Date.UTC(2026, 11, 14, 0, n)).toISOString();
  it('is last writer wins, then state rank at an equal instant', () => {
    const pending = rem({ updatedAt: t(5) });
    const fired = rem({ state: 'fired', updatedAt: t(5) });
    const dismissed = rem({ state: 'dismissed', updatedAt: t(5) });
    expect(mergeReminder(pending, fired)).toBe(fired);
    expect(mergeReminder(fired, pending)).toBe(fired);
    expect(mergeReminder(fired, dismissed)).toBe(dismissed);
    const later = rem({ updatedAt: t(6), at: '2026-12-20T14:00:00.000Z' }); // a rescheduled due beats an earlier fire
    expect(mergeReminder(fired, later)).toBe(later);
    expect(mergeReminder(later, fired)).toBe(later);
  });

  it('is commutative, associative and idempotent over a seeded random set', () => {
    const r = rng(2026);
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
    const rows: Reminder[] = [];
    for (let i = 0; i < 300; i++) {
      const state = pick(REMINDER_STATES);
      rows.push({
        id: 'r',
        itemId: pick(['i1', 'i2']),
        kind: pick(REMINDER_KINDS),
        at: t(Math.floor(r() * 4)),
        state,
        ...(state === 'snoozed' ? { snoozedUntil: t(Math.floor(r() * 4)) } : {}),
        updatedAt: t(Math.floor(r() * 5)),
      });
    }
    const eq = (x: Reminder, y: Reminder) => expect(x).toEqual(y);
    for (let i = 0; i + 2 < rows.length; i++) {
      const [a, b, c] = [rows[i]!, rows[i + 1]!, rows[i + 2]!];
      eq(mergeReminder(a, b), mergeReminder(b, a));
      eq(mergeReminder(a, a), a);
      eq(mergeReminder(mergeReminder(a, b), c), mergeReminder(a, mergeReminder(b, c)));
      eq(mergeReminder(mergeReminder(a, b), b), mergeReminder(a, b));
    }
    // Any merge order of the whole set converges.
    const fold = (xs: Reminder[]) => xs.reduce((acc, x) => mergeReminder(acc, x));
    const shuffled = [...rows].sort(() => r() - 0.5);
    eq(fold(rows), fold(shuffled));
    eq(fold(rows), fold([...rows].reverse()));
  });
});
