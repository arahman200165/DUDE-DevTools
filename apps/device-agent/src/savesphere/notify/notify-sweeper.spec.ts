import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { announcedMemory } from './notify-memory.js';
import { defaultNotifyPreferences } from '@dude-devtools/savesphere';
import type { NotifyPreferences, Reminder } from '@dude-devtools/savesphere';
import type { SaveSphereToastRequest } from '@dude-devtools/contracts';
import { T0, makeReplica } from '../replica-fixtures.js';
import { TASK_PROPS, propertyDefOf, writeReminder, writeStoredProperty } from '../replica-structure-store.js';
import { NOTIFY_MAX_SLEEP_MS, createNotifySweeper } from './notify-sweeper.js';
import type { NotifySweeperDeps } from './notify-sweeper.js';
import { readNotifySnapshot } from './notify-snapshot.js';
import type { NotifySnapshot } from './notify-snapshot.js';

/** The reminder sweeper under a fake clock (32-SS5, Milestone 1040, PD-260): due now, due later, quiet hours, the pause, suspend and clock jumps, dedupe, a missing desktop, the denied path, DST. */

const A = '0198f8a0-0000-7000-8000-00000000000a';
const B = '0198f8a0-0000-7000-8000-00000000000b';
const SENTINEL = 'SENTINEL-Quarterly-Salary-9f3a';
const MIN = 60_000;
const HOUR = 60 * MIN;

class Clock {
  t: number;
  private seq = 0;
  readonly timers = new Map<number, { at: number; fn: () => void }>();
  constructor(iso: string) { this.t = Date.parse(iso); }
  now = (): Date => new Date(this.t);
  timersApi = {
    set: (fn: () => void, ms: number): unknown => { const id = ++this.seq; this.timers.set(id, { at: this.t + ms, fn }); return id; },
    clear: (handle: unknown): void => { this.timers.delete(handle as number); },
  };
  /** Moves time forward, running every timer that comes due on the way, in order. */
  advance(ms: number): void {
    const end = this.t + ms;
    for (;;) {
      const next = [...this.timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (next === undefined || next[1].at > end) break;
      this.timers.delete(next[0]);
      this.t = Math.max(this.t, next[1].at);
      next[1].fn();
    }
    this.t = end;
  }
  /** A suspend or a clock change: the wall clock moves and NO timer runs. */
  jump(ms: number): void { this.t += ms; }
  get armed(): number | null { return this.timers.size === 0 ? null : Math.min(...[...this.timers.values()].map((x) => x.at)); }
}

const reminder = (itemId: string, at: string, over: Partial<Reminder> = {}): Reminder => ({ id: `rem:${itemId}:${at}`, itemId, kind: 'custom', at, state: 'pending', updatedAt: T0, ...over });
const item = (id: string, over: Record<string, unknown> = {}) => ({ id, type: 'note', archived: false, trashedAt: null as string | null, ...over });
const snap = (over: Partial<NotifySnapshot> = {}): NotifySnapshot => ({ items: [], reminders: [], tasks: [], cardState: [], nextCardDueMs: null, ...over });

function harness(startIso: string, initial: NotifySnapshot | null, options: { tz?: string; prefs?: NotifyPreferences; connected?: boolean; report?: NotifySweeperDeps['report'] } = {}) {
  const clock = new Clock(startIso);
  const state = { snapshot: initial, prefs: options.prefs ?? defaultNotifyPreferences(), connected: options.connected ?? true };
  const toasts: Array<{ at: number; toast: SaveSphereToastRequest }> = [];
  const make = () => createNotifySweeper({
    read: () => state.snapshot,
    preferences: () => state.prefs,
    now: clock.now,
    timeZone: () => options.tz ?? 'UTC',
    emit: (toast) => { if (!state.connected) return false; toasts.push({ at: clock.t, toast }); return true; },
    ...(options.report === undefined ? {} : { report: options.report }),
    timers: clock.timersApi,
  });
  const sweeper = make();
  return { clock, state, toasts, sweeper, make };
}

describe('the reminder sweeper', () => {
  it('toasts a reminder that is due now, content-free, and arms no polling afterwards beyond the next wake', () => {
    const h = harness('2026-12-18T10:00:00Z', snap({ items: [item(A)], reminders: [reminder(A, '2026-12-18T09:55:00Z')] }));
    h.sweeper.start();
    expect(h.toasts).toHaveLength(0);
    h.clock.advance(2_000);
    expect(h.toasts).toHaveLength(1);
    expect(h.toasts[0]!.toast).toEqual({ kind: 'reminder', count: 1, title: 'DUDE-DevTools', text: '1 reminder is due', deepLink: `/savesphere/${A}` });
    expect(h.clock.timers.size).toBe(1);
    expect(h.clock.armed! - h.clock.t).toBeLessThanOrEqual(NOTIFY_MAX_SLEEP_MS);
  });

  it('sleeps until a later reminder (never past the 15 minute cap) and toasts at its instant', () => {
    const due = '2026-12-18T12:00:00Z';
    const h = harness('2026-12-18T10:00:00Z', snap({ items: [item(A)], reminders: [reminder(A, due)] }));
    h.sweeper.start();
    h.clock.advance(HOUR + 59 * MIN);
    expect(h.toasts).toHaveLength(0);
    // every wake in between was at most the cap apart
    h.clock.advance(MIN + 5_000);
    expect(h.toasts).toHaveLength(1);
    expect(h.toasts[0]!.at).toBeGreaterThanOrEqual(Date.parse(due));
    expect(h.toasts[0]!.at - Date.parse(due)).toBeLessThan(2_000);
  });

  it('arms the next wake at the earliest due instant, midnight, or the cap', () => {
    const h = harness('2026-12-18T10:00:00Z', snap({ items: [item(A)], reminders: [reminder(A, '2026-12-18T10:07:00Z')] }));
    h.sweeper.start();
    h.clock.advance(1_500);
    expect(h.sweeper.sweep().nextAt).toBe(Date.parse('2026-12-18T10:07:00Z'));
    h.state.snapshot = snap({ items: [item(A)], reminders: [reminder(A, '2026-12-19T10:07:00Z')] });
    expect(h.sweeper.sweep().nextAt).toBe(h.clock.t + NOTIFY_MAX_SLEEP_MS);
    h.clock.t = Date.parse('2026-12-18T23:55:00Z');
    expect(h.sweeper.sweep().nextAt).toBe(Date.parse('2026-12-19T00:00:00Z'));
  });

  it('holds a toast through quiet hours and sends it when the window ends (nothing is dropped)', () => {
    const prefs = defaultNotifyPreferences();
    prefs.quietHours = { enabled: true, start: '22:00', end: '07:00' };
    const h = harness('2026-12-18T23:00:00Z', snap({ items: [item(A)], reminders: [reminder(A, '2026-12-18T22:30:00Z')] }), { prefs });
    h.sweeper.start();
    h.clock.advance(5_000);
    expect(h.toasts).toHaveLength(0);
    expect(h.sweeper.sweep().nextAt).toBeLessThanOrEqual(Date.parse('2026-12-19T07:00:00Z'));
    h.clock.advance(7 * HOUR + 59 * MIN);
    expect(h.toasts).toHaveLength(0);
    h.clock.advance(2 * MIN);
    expect(h.toasts).toHaveLength(1);
    expect(h.toasts[0]!.at).toBeGreaterThanOrEqual(Date.parse('2026-12-19T07:00:00Z'));
    expect(h.toasts[0]!.toast.text).toBe('1 reminder is due');
  });

  it('shows nothing while everything is paused, the channel is off or the kind is off, and shows it when allowed again', () => {
    const base = snap({ items: [item(A)], reminders: [reminder(A, '2026-12-18T09:00:00Z')] });
    const h = harness('2026-12-18T10:00:00Z', base);
    h.state.prefs = { ...h.state.prefs, pauseAll: true };
    h.sweeper.start();
    h.clock.advance(5_000);
    expect(h.toasts).toHaveLength(0);
    const channelOff = defaultNotifyPreferences();
    channelOff.channels['desktop-toast'].enabled = false;
    h.state.prefs = channelOff;
    expect(h.sweeper.sweep().fired).toBe(false);
    const kindOff = defaultNotifyPreferences();
    kindOff.channels['desktop-toast'].kinds.reminder = false;
    h.state.prefs = kindOff;
    expect(h.sweeper.sweep().fired).toBe(false);
    h.state.prefs = defaultNotifyPreferences();
    h.sweeper.recompute();
    h.clock.advance(2_000);
    expect(h.toasts).toHaveLength(1);
  });

  it('does not toast cards or review by default, and combines kinds into one replaced-by-count toast', () => {
    const base = snap({
      items: [item(A), item(B, { type: 'task' })], reminders: [reminder(A, '2026-12-18T09:00:00Z')], tasks: [{ itemId: B, status: 'todo', due: '2026-12-18' }],
      cardState: [{ itemId: A, state: 'review', due: '2026-12-18T08:00:00Z' }],
    });
    const h = harness('2026-12-18T10:00:00Z', base);
    h.sweeper.start();
    h.clock.advance(2_000);
    expect(h.toasts).toHaveLength(1);
    expect(h.toasts[0]!.toast).toEqual({ kind: 'mixed', count: 2, title: 'DUDE-DevTools', text: '2 things need your attention', deepLink: '/app' });
  });

  it('after a suspend the timer is stale: a resume report recomputes at once; a clock that went backwards never repeats a toast', () => {
    const h = harness('2026-12-18T10:00:00Z', snap({ items: [item(A)], reminders: [reminder(A, '2026-12-18T11:00:00Z')] }));
    h.sweeper.start();
    h.clock.advance(2_000);
    expect(h.toasts).toHaveLength(0);
    h.clock.jump(3 * HOUR);
    h.sweeper.report('resume');
    h.clock.advance(1_000);
    expect(h.toasts).toHaveLength(1);
    // the wall clock is corrected backwards by two hours (the reminder is no longer due) and forwards again: no second toast
    h.clock.jump(-2 * HOUR);
    expect(h.sweeper.sweep().fired).toBe(false);
    h.clock.jump(2 * HOUR);
    expect(h.sweeper.sweep().fired).toBe(false);
    expect(h.toasts).toHaveLength(1);
  });

  it('announces a due batch once, a new arrival with the new total, and a snoozed one again when its snooze ends', () => {
    const h = harness('2026-12-18T10:00:00Z', snap({ items: [item(A), item(B)], reminders: [reminder(A, '2026-12-18T09:00:00Z')] }));
    h.sweeper.start();
    h.clock.advance(2_000);
    for (let i = 0; i < 5; i++) expect(h.sweeper.sweep().fired).toBe(false);
    expect(h.toasts).toHaveLength(1);
    h.state.snapshot = snap({ items: [item(A), item(B)], reminders: [reminder(A, '2026-12-18T09:00:00Z'), reminder(B, '2026-12-18T10:00:30Z')] });
    h.sweeper.recompute();
    h.clock.advance(31_000);
    expect(h.toasts).toHaveLength(2);
    expect(h.toasts[1]!.toast).toMatchObject({ kind: 'reminder', count: 2, text: '2 reminders are due', deepLink: '/savesphere/reminders' });
    // A is snoozed for an hour: it is not due, then due again with a new instant, which is announced
    h.state.snapshot = snap({ items: [item(A), item(B)], reminders: [reminder(A, '2026-12-18T09:00:00Z', { state: 'snoozed', snoozedUntil: '2026-12-18T11:00:00Z' })] });
    h.sweeper.recompute();
    h.clock.advance(HOUR);
    expect(h.toasts.length).toBeGreaterThanOrEqual(3);
    expect(h.toasts.at(-1)!.toast.text).toBe('1 reminder is due');
  });

  it('with no desktop to take the toast nothing is remembered, so it goes out when one connects; a restart may announce a batch once more', () => {
    const h = harness('2026-12-18T10:00:00Z', snap({ items: [item(A)], reminders: [reminder(A, '2026-12-18T09:00:00Z')] }), { connected: false });
    h.sweeper.start();
    h.clock.advance(2_000);
    expect(h.toasts).toHaveLength(0);
    h.state.connected = true;
    h.sweeper.recompute();
    h.clock.advance(2_000);
    expect(h.toasts).toHaveLength(1);
    const restarted = h.make();
    expect(restarted.sweep().fired).toBe(true);
    expect(h.toasts).toHaveLength(2);
  });

  it('does nothing and keeps a slow timer while no replica is open; drops everything on stop', () => {
    const h = harness('2026-12-18T10:00:00Z', null);
    h.sweeper.start();
    h.clock.advance(2_000);
    expect(h.toasts).toHaveLength(0);
    expect(h.clock.armed! - h.clock.t).toBeLessThanOrEqual(NOTIFY_MAX_SLEEP_MS);
    h.sweeper.stop();
    expect(h.clock.timers.size).toBe(0);
  });

  it('does not toast an item that was trashed, archived or moved out of the replica (the vault)', () => {
    const h = harness('2026-12-18T10:00:00Z', snap({ items: [item(A, { trashedAt: T0 }), item(B, { archived: true })], reminders: [reminder(A, '2026-12-18T09:00:00Z'), reminder(B, '2026-12-18T09:00:00Z'), reminder('0198f8a0-0000-7000-8000-00000000000c', '2026-12-18T09:00:00Z')] }));
    h.sweeper.start();
    h.clock.advance(5_000);
    expect(h.toasts).toHaveLength(0);
  });

  it('a task whose date-only due becomes today at local midnight, across a DST change', () => {
    // New York, 2026-03-08: clocks go forward at 02:00. The local midnight that starts the 8th is 05:00Z (EST); the one that starts the 9th is 04:00Z (EDT).
    const tasks = [{ itemId: B, status: 'todo', due: '2026-03-08' }];
    const h = harness('2026-03-08T04:50:00Z', snap({ items: [item(B, { type: 'task' })], tasks }), { tz: 'America/New_York' });
    h.sweeper.start();
    h.clock.advance(2_000);
    expect(h.toasts).toHaveLength(0);
    expect(h.sweeper.sweep().nextAt).toBe(Date.parse('2026-03-08T05:00:00Z'));
    h.clock.advance(11 * MIN);
    expect(h.toasts).toHaveLength(1);
    expect(h.toasts[0]!.toast.text).toBe('1 task is due today');
    // the day of the change itself is only 23 hours long: at 23:50 EDT the next midnight is ten minutes away
    const day = harness('2026-03-09T03:50:00Z', snap({ items: [item(B, { type: 'task' })], tasks: [{ itemId: B, status: 'todo', due: '2026-03-09' }] }), { tz: 'America/New_York' });
    day.sweeper.start();
    day.clock.advance(2_000);
    expect(day.toasts).toHaveLength(0);
    expect(day.sweeper.sweep().nextAt).toBe(Date.parse('2026-03-09T04:00:00Z'));
    day.clock.advance(11 * MIN);
    expect(day.toasts).toHaveLength(1);
  });
});

describe('the denied path', () => {
  it('counts a refusal locally, reports it to the Hub when it can, and retries a failed report later', async () => {
    const reports: number[] = [];
    let ok = false;
    const h = harness('2026-12-18T10:00:00Z', snap(), { report: async (event, count) => { if (event === 'permission-denied') reports.push(count); return ok; } });
    h.sweeper.start();
    expect(h.sweeper.status()).toEqual({ desktopToast: { supported: true, deniedCount: 0 } });
    h.sweeper.report('denied');
    expect(h.sweeper.status().desktopToast).toEqual({ supported: false, deniedCount: 1 });
    expect(reports).toEqual([1]);
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve));
    // the Hub could not be reached (or there is no owner session): still counted locally, and the next denial reports everything unreported
    h.sweeper.report('denied');
    await new Promise((resolve) => setTimeout(resolve));
    expect(reports).toEqual([1, 2]);
    // once the retry window has passed a sweep tries again; when that succeeds nothing is left to report
    ok = true;
    h.clock.advance(NOTIFY_MAX_SLEEP_MS + 2_000);
    await new Promise((resolve) => setTimeout(resolve));
    expect(reports).toEqual([1, 2, 2]);
    expect(h.sweeper.status().desktopToast.deniedCount).toBe(2);
    h.clock.advance(NOTIFY_MAX_SLEEP_MS * 3);
    await new Promise((resolve) => setTimeout(resolve));
    expect(reports).toEqual([1, 2, 2]);
  });

  it('a shown toast marks the system as supported again and records when', () => {
    const h = harness('2026-12-18T10:00:00Z', snap());
    h.sweeper.report('denied');
    h.sweeper.report('shown');
    expect(h.sweeper.status().desktopToast).toEqual({ supported: true, deniedCount: 1, lastFiredAt: '2026-12-18T10:00:00.000Z' });
  });

  it('reports shown toasts as their own count', async () => {
    const reports: Array<[string, number]> = [];
    const h = harness('2026-12-18T10:00:00Z', snap(), { report: async (event, count) => { reports.push([event, count]); return true; } });
    h.sweeper.report('shown');
    await Promise.resolve();
    expect(reports).toEqual([['notification-shown', 1]]);
  });

  it('without a Hub report function the count only stays local', () => {
    const h = harness('2026-12-18T10:00:00Z', snap());
    h.sweeper.report('denied');
    expect(h.sweeper.status().desktopToast.deniedCount).toBe(1);
  });
});

describe('PRIVACY: a real replica full of sentinel titles', () => {
  const closers: Array<() => void> = [];
  afterEach(() => { while (closers.length > 0) closers.pop()?.(); });

  it('no frame the sweeper emits contains any replica text', () => {
    const made = makeReplica();
    closers.push(made.close);
    const db = made.replica.db;
    const add = (id: string, type: string): void => { db.prepare('INSERT INTO items(item_id, type, title, created_at, updated_at) VALUES(?, ?, ?, ?, ?)').run(id, type, `${SENTINEL} ${type}`, T0, T0); };
    add(A, 'note');
    add(B, 'task');
    writeReminder(db, reminder(A, '2026-12-18T09:00:00Z'), { local: 0, withdrawn: 0, prior: null });
    writeStoredProperty(db, B, TASK_PROPS.due, propertyDefOf(db, TASK_PROPS.due)!.kind, '2026-12-18', 1, T0);
    const frames: string[] = [];
    const clock = new Clock('2026-12-18T10:00:00Z');
    const sweeper = createNotifySweeper({
      read: (nowIso) => readNotifySnapshot(db, nowIso), preferences: () => defaultNotifyPreferences(), now: clock.now, timeZone: () => 'UTC',
      emit: (toast) => { frames.push(JSON.stringify({ type: 'event', event: 'savesphere.notify.toast', toast })); return true; }, timers: clock.timersApi,
    });
    sweeper.start();
    clock.advance(2_000);
    expect(frames).toHaveLength(1);
    expect(frames[0]).not.toContain(SENTINEL);
    expect(frames[0]).not.toContain('Quarterly');
    expect(JSON.parse(frames[0]!).toast).toEqual({ kind: 'mixed', count: 2, title: 'DUDE-DevTools', text: '2 things need your attention', deepLink: '/app' });
    expect(JSON.stringify(sweeper.status())).not.toContain(SENTINEL);
  });
});

describe('the sweeper across an Agent restart (Milestone 1102)', () => {
  it('does not announce the same batch again, and still announces something new', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;');
    const clock = new Clock('2026-12-18T10:00:00Z');
    let snapshot = snap({ items: [item(A), item(B)], reminders: [reminder(A, '2026-12-18T09:55:00Z')] });
    const toasts: SaveSphereToastRequest[] = [];
    const agent = () => createNotifySweeper({
      read: () => snapshot, preferences: () => defaultNotifyPreferences(), now: clock.now, timeZone: () => 'UTC', timers: clock.timersApi,
      emit: (toast) => { toasts.push(toast); return true; }, memory: announcedMemory(db),
    });
    agent().sweep();
    expect(agent().sweep().fired).toBe(false);
    snapshot = snap({ items: [item(A), item(B)], reminders: [reminder(A, '2026-12-18T09:55:00Z'), reminder(B, '2026-12-18T09:56:00Z')] });
    expect(agent().sweep().fired).toBe(true);
    expect(toasts).toHaveLength(2);
    db.close();
  });
});
