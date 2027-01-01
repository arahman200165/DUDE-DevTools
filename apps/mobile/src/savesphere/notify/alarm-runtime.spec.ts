import { describe, expect, it } from 'vitest';
import { ALARM_ARM_CAP, isArmable, planAlarms, planNudges } from './alarm-plan';
import type { ArmableReminder } from './alarm-plan';
import { createReminderAlarms, readPreferences } from './alarm-runtime';
import type { AlarmNativePort, AlarmStatus } from './alarm-native';
import { parseNotifyPreferences } from '@dude-devtools/savesphere/notify/model';
import { INEXACT_TIMING_TEXT, describeReminderNotifications } from './reminder-notify-model';
import { routeForNotifyPath } from './notify-open';

const NOW = '2026-12-18T12:00:00.000Z';
const ITEM = '0198a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a01';
const row = (id: string, at: string, over: Partial<ArmableReminder> = {}): ArmableReminder => ({ id, itemId: ITEM, itemType: 'task', kind: 'due', at, state: 'pending', snoozedUntil: null, trashedAt: null, archived: false, conflictOf: null, ...over });
const STATUS: AlarmStatus = { sdk: 35, notificationsAllowed: true, exactAvailable: false, exactOptIn: false, tier: 'inexact', armedCount: 0, deniedCount: 0 };

function fakeNative(initial: Partial<AlarmStatus> = {}) {
  const status = { ...STATUS, ...initial };
  const calls: Array<{ entries: string; exactOptIn: boolean; nudges: string }> = [];
  const port: AlarmNativePort = {
    arm: (entries, exactOptIn, nudges) => { calls.push({ entries, exactOptIn, nudges }); status.exactOptIn = exactOptIn; return { armed: JSON.parse(entries).length, exact: 0, inexact: JSON.parse(entries).length, fellBack: 0, tier: 'inexact' }; },
    status: () => ({ ...status }), resetDeniedCount: () => undefined, openExactAlarmSettings: () => true, clearNotification: () => undefined, takeOpenRequest: () => null, subscribeOpenRequest: () => () => undefined,
  };
  return { port, calls, status };
}

const NOTHING_DUE = async () => ({ tasks: [], cards: [] });
const OTHER = '0198a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a02';

describe('task, card and review alarms', () => {
  const due = { tasks: [{ itemId: ITEM, due: '2026-12-19' }, { itemId: OTHER, due: '2026-12-10' }], cards: [{ itemId: ITEM, due: '2026-12-18T11:00:00.000Z' }, { itemId: OTHER, due: '2026-12-18T15:00:00.000Z' }] };
  const prefs = (over: object = {}) => parseNotifyPreferences({ channels: { 'android-notification': { kinds: { cards: true, review: true } } }, ...over });

  it('arms the next instant something new comes due, with the count due by then', () => {
    const nudges = planNudges({ due, review: { atMs: Date.parse('2026-12-19T00:00:00Z'), itemIds: [ITEM, ITEM] }, prefs: prefs(), now: NOW, tz: 'UTC' });
    expect(nudges.map(({ at, kind, count, itemId }) => [kind, at, count, itemId])).toEqual([
      ['task', '2026-12-19T09:00:00.000Z', 2, null],
      ['cards', '2026-12-18T15:00:00.000Z', 2, null],
      ['review', '2026-12-19T00:00:00.000Z', 1, ITEM],
    ]);
  });

  it('defers through quiet hours and plans nothing for a kind that is off or paused', () => {
    // a date-only task rings at 09:00, not midnight; a quiet window that still covers 09:00 defers it to the window's end
    const quiet = planNudges({ due, review: null, prefs: prefs({ quietHours: { enabled: true, start: '22:00', end: '10:00' } }), now: NOW, tz: 'UTC' });
    expect(quiet.find((n) => n.kind === 'task')?.at).toBe('2026-12-19T10:00:00.000Z');
    expect(planNudges({ due, review: null, prefs: parseNotifyPreferences(null), now: NOW, tz: 'UTC' }).map((n) => n.kind)).toEqual(['task']);
    expect(planNudges({ due, review: null, prefs: prefs({ pauseAll: true }), now: NOW, tz: 'UTC' })).toEqual([]);
  });

  it('reads review candidates only when review notifications are on, and sends no title', async () => {
    const asked: string[] = [];
    const run = async (preferences: unknown) => {
      const { port, calls } = fakeNative();
      await createReminderAlarms({ native: port, now: () => new Date(NOW), timeZone: () => 'UTC', preferences: async () => preferences, due: async () => due, reminders: async () => [], review: async (at) => { asked.push(at); return [ITEM]; } }).rearm();
      return JSON.parse(calls[0]!.nudges) as Array<Record<string, unknown>>;
    };
    await run(null);
    expect(asked).toEqual([]);
    const nudges = await run(prefs());
    expect(asked).toEqual(['2026-12-19T00:00:00.000Z']);
    expect(Object.keys(nudges[0]!).sort()).toEqual(['at', 'count', 'id', 'itemId', 'kind']);
  });
});

describe('the foreground alarm planner and runtime', () => {
  it('arms ids and instants only: no field but id and at crosses the bridge, and a sentinel title never appears', async () => {
    const { port, calls } = fakeNative();
    const alarms = createReminderAlarms({ native: port, now: () => new Date(NOW), timeZone: () => 'UTC', preferences: async () => null, due: NOTHING_DUE, review: async () => [], reminders: async () => [row('rem:a', '2026-12-18T13:00:00.000Z'), row('rem:b', '2026-12-18T09:00:00.000Z')] });
    const result = await alarms.rearm();
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]!.entries)).toEqual([{ id: 'rem:a', at: '2026-12-18T13:00:00.000Z' }]);
    expect(calls[0]!.entries).not.toMatch(/title|text|SECRET/i);
    expect(result?.plan.dueIds).toEqual(['rem:b']);
  });

  it('never plans a vault, trashed, archived or conflicted item, or a resolved reminder', () => {
    expect(isArmable(row('rem:a', NOW))).toBe(true);
    for (const over of [{ itemType: 'vault-note' }, { trashedAt: NOW }, { archived: true }, { conflictOf: ITEM }, { state: 'fired' as const }, { state: 'dismissed' as const }]) expect(isArmable(row('rem:x', NOW, over))).toBe(false);
  });

  it('caps the armed set at the nearest 64', () => {
    const reminders = Array.from({ length: 100 }, (_, i) => row(`rem:${String(i).padStart(3, '0')}`, new Date(Date.parse(NOW) + (i + 1) * 60_000).toISOString()));
    const plan = planAlarms({ reminders, prefs: parseNotifyPreferences(null), now: NOW, tz: 'UTC' });
    expect(plan.arm).toHaveLength(ALARM_ARM_CAP);
    expect(plan.arm.at(-1)!.id).toBe('rem:063');
    expect(planAlarms({ reminders, prefs: parseNotifyPreferences(null), now: NOW, tz: 'UTC', cap: 3 }).arm).toHaveLength(3);
  });

  it('reads the preferences as the stored document or as its JSON text, and anything else as the defaults', () => {
    expect(readPreferences({ pauseAll: true }).pauseAll).toBe(true);
    expect(readPreferences('{"pauseAll":true}').pauseAll).toBe(true);
    expect(readPreferences('not json').pauseAll).toBe(false);
    expect(readPreferences(null).channels['android-notification'].enabled).toBe(true);
  });

  it('records the owner\'s exact choice once and keeps it for the next plan; concurrent calls fold into one more run', async () => {
    const { port, calls } = fakeNative();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let reads = 0;
    const alarms = createReminderAlarms({ native: port, now: () => new Date(NOW), timeZone: () => 'UTC', preferences: async () => null, due: NOTHING_DUE, review: async () => [], reminders: async () => { reads++; if (reads === 1) await gate; return []; } });
    const first = alarms.rearm({ exactOptIn: true });
    const second = alarms.rearm();
    const third = alarms.rearm();
    release();
    await Promise.all([first, second, third]);
    expect(reads).toBe(2);
    expect(calls.map((c) => c.exactOptIn)).toEqual([true, true]);
  });

  it('a plan that fails leaves the alarms as they were', async () => {
    const { port, calls } = fakeNative();
    const alarms = createReminderAlarms({ native: port, now: () => new Date(NOW), timeZone: () => 'UTC', preferences: async () => null, due: NOTHING_DUE, review: async () => [], reminders: async () => { throw new Error('locked'); } });
    expect(await alarms.rearm()).toBeNull();
    expect(calls).toHaveLength(0);
  });
});

describe('the settings words', () => {
  it('says notifications are off with the overdue count, and offers the permission button', () => {
    const view = describeReminderNotifications({ ...STATUS, notificationsAllowed: false, deniedCount: 2 }, 3);
    expect(view.headline).toBe('Notifications are off; reminders appear in the bell, 3 overdue.');
    expect(view.showPermissionButton).toBe(true);
    expect(view.denied).toBe('Android blocked 2 reminders from notifying since this count was last cleared.');
    expect(describeReminderNotifications({ ...STATUS, deniedCount: 1 }, 0).denied).toContain('1 reminder from');
  });

  it('states the approximate tier and its lateness, and which tier is active', () => {
    const inexact = describeReminderNotifications(STATUS, 0);
    expect(inexact.timing).toBe(INEXACT_TIMING_TEXT);
    expect(inexact.timing).toMatch(/three quarters/);
    expect(inexact.showPermissionButton).toBe(false);
    expect(describeReminderNotifications({ ...STATUS, exactOptIn: true, exactAvailable: true, tier: 'exact' }, 0).timing).toMatch(/exact, to the minute/);
  });

  it('explains an exact choice Android has not allowed, and states the force-stop limit', () => {
    const view = describeReminderNotifications({ ...STATUS, exactOptIn: true, exactAvailable: false }, 0);
    expect(view.exact?.note).toMatch(/Alarms & reminders/);
    expect(view.exact?.action).toBe('disable');
    expect(view.lines.join(' ')).toMatch(/force-stop/);
    expect(describeReminderNotifications(null, 4).headline).toMatch(/not available.*4 overdue/);
  });
});

describe('where a tapped notification goes', () => {
  it('maps the list paths and an item id to screens, and refuses anything else', () => {
    expect(routeForNotifyPath('/savesphere/reminders')).toBe('/(tabs)/savesphere');
    expect(routeForNotifyPath('/app')).toBe('/(tabs)/savesphere');
    expect(routeForNotifyPath('/savesphere/agenda')).toBe('/savesphere/agenda');
    expect(routeForNotifyPath('/savesphere/review')).toBe('/savesphere/review');
    expect(routeForNotifyPath('/savesphere/resurfaced')).toBe('/savesphere/resurfaced');
    expect(routeForNotifyPath(`/savesphere/${ITEM}`)).toBe(`/savesphere/${ITEM}`);
    for (const bad of [null, '', 'https://evil.test', '/savesphere/../app', '/savesphere/reminders?x=1', '/vault', '/tools/base64']) expect(routeForNotifyPath(bad)).toBeNull();
  });
});
