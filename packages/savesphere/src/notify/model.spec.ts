import { describe, expect, it } from 'vitest';
import { seeded } from '../resurface/resurface-testing.js';
import { NOTIFY_CHANNELS, NOTIFY_KINDS, NOTIFY_SNOOZE_MINUTES, decodeNotifyPreferences, defaultNotifyPreferences, encodeNotifyPreferences, notifyPreferencesEqual, parseNotifyPreferences } from './model.js';

describe('notification preferences (Milestone 1039, PD-260)', () => {
  it('has the documented defaults', () => {
    const d = defaultNotifyPreferences();
    expect(d.pauseAll).toBe(false);
    expect(d.channels['in-app']).toEqual({ enabled: true, kinds: { reminder: true, task: true, cards: true, review: true } });
    expect(d.channels['desktop-toast']).toEqual({ enabled: true, kinds: { reminder: true, task: true, cards: false, review: false } });
    expect(d.channels['android-notification']).toEqual(d.channels['desktop-toast']);
    expect(d.channels['email-digest'].enabled).toBe(false);
    expect(d.quietHours.enabled).toBe(false);
    expect(d.snoozeDefaultMinutes).toBe(10);
    expect(d.digest).toEqual({ enabled: false, cadence: 'daily', time: '08:00', weekday: 1 });
    expect(Object.keys(d.channels)).toEqual([...NOTIFY_CHANNELS]);
    expect(Object.keys(d.channels['in-app'].kinds)).toEqual([...NOTIFY_KINDS]);
  });

  it('returns a fresh object each time (a caller cannot mutate the defaults)', () => {
    const a = defaultNotifyPreferences();
    a.channels['in-app'].kinds.task = false;
    expect(defaultNotifyPreferences().channels['in-app'].kinds.task).toBe(true);
  });

  it('keeps valid fields and drops unknown keys at every level', () => {
    const parsed = parseNotifyPreferences({
      pauseAll: true, extra: 1,
      channels: { 'in-app': { enabled: false, kinds: { task: false, bogus: true }, color: 'red' }, 'carrier-pigeon': { enabled: true } },
      quietHours: { enabled: true, start: '23:30', end: '06:15', tz: 'UTC' },
      snoozeDefaultMinutes: 25,
      digest: { enabled: true, cadence: 'weekly', time: '07:45', weekday: 5, to: 'x@example.com' },
    });
    expect(parsed.pauseAll).toBe(true);
    expect(parsed.channels['in-app']).toEqual({ enabled: false, kinds: { reminder: true, task: false, cards: true, review: true } });
    expect(parsed.quietHours).toEqual({ enabled: true, start: '23:30', end: '06:15' });
    expect(parsed.snoozeDefaultMinutes).toBe(25);
    expect(parsed.digest).toEqual({ enabled: true, cadence: 'weekly', time: '07:45', weekday: 5 });
    const text = JSON.stringify(parsed);
    for (const dropped of ['extra', 'bogus', 'color', 'carrier-pigeon', 'tz', 'x@example.com']) expect(text).not.toContain(dropped);
  });

  it('falls back per field: a wrong type, a bad time, a bad weekday or an out-of-range snooze', () => {
    const parsed = parseNotifyPreferences({ pauseAll: 'yes', quietHours: { enabled: 1, start: '24:00', end: '7:00' }, snoozeDefaultMinutes: 'ten', digest: { cadence: 'hourly', time: '99:99', weekday: 8 } });
    expect(parsed).toEqual(defaultNotifyPreferences());
    expect(parseNotifyPreferences({ snoozeDefaultMinutes: 0 }).snoozeDefaultMinutes).toBe(NOTIFY_SNOOZE_MINUTES.min);
    expect(parseNotifyPreferences({ snoozeDefaultMinutes: 99999 }).snoozeDefaultMinutes).toBe(NOTIFY_SNOOZE_MINUTES.max);
    expect(parseNotifyPreferences({ snoozeDefaultMinutes: 7.6 }).snoozeDefaultMinutes).toBe(8);
    expect(parseNotifyPreferences({ snoozeDefaultMinutes: Number.NaN }).snoozeDefaultMinutes).toBe(10);
    expect(parseNotifyPreferences({ digest: { weekday: 2.5 } }).digest.weekday).toBe(1);
  });

  it('is total and closed on hostile input (a seeded fuzz of garbage documents)', () => {
    const rand = seeded(1039);
    const atoms = [null, undefined, 0, 1, -1, 1e99, Number.NaN, '', 'x', '10:00', true, false, [], [1, 2], {}, { enabled: 'true' }, Symbol.iterator.toString(), '__proto__'];
    const pick = (): unknown => atoms[Math.floor(rand() * atoms.length)];
    const make = (depth: number): unknown => {
      if (depth === 0 || rand() < 0.3) return pick();
      const out: Record<string, unknown> = {};
      for (const key of ['pauseAll', 'channels', 'in-app', 'enabled', 'kinds', 'task', 'quietHours', 'start', 'end', 'snoozeDefaultMinutes', 'digest', 'cadence', 'weekday', '__proto__', 'constructor', 'zzz']) if (rand() < 0.4) out[key] = make(depth - 1);
      return out;
    };
    for (let i = 0; i < 400; i += 1) {
      const doc = make(4);
      const parsed = parseNotifyPreferences(doc);
      expect(Object.keys(parsed)).toEqual(['pauseAll', 'channels', 'quietHours', 'snoozeDefaultMinutes', 'digest', 'guestActivity']);
      expect(parseNotifyPreferences(parsed)).toEqual(parsed);
      expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'zzz')).toBe(false);
    }
    expect(parseNotifyPreferences(JSON.parse('{"__proto__":{"pauseAll":true},"pauseAll":false}'))).toEqual(defaultNotifyPreferences());
    for (const bad of [null, 5, 'x', [], Symbol('s')]) expect(parseNotifyPreferences(bad)).toEqual(defaultNotifyPreferences());
  });

  it('encodes and decodes losslessly, and bad stored text is the defaults', () => {
    const prefs = parseNotifyPreferences({ pauseAll: true, snoozeDefaultMinutes: 30, channels: { 'email-digest': { enabled: true } } });
    expect(decodeNotifyPreferences(encodeNotifyPreferences(prefs))).toEqual(prefs);
    expect(decodeNotifyPreferences('{not json')).toEqual(defaultNotifyPreferences());
    expect(decodeNotifyPreferences(undefined)).toEqual(defaultNotifyPreferences());
    expect(notifyPreferencesEqual(prefs, decodeNotifyPreferences(encodeNotifyPreferences(prefs)))).toBe(true);
    expect(notifyPreferencesEqual(prefs, defaultNotifyPreferences())).toBe(false);
  });
});
