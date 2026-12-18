import { describe, expect, it } from 'vitest';
import { channelAllows, decideDelivery, isInQuietHours } from './delivery.js';
import { NOTIFY_CHANNELS, NOTIFY_KINDS, defaultNotifyPreferences, parseNotifyPreferences } from './model.js';
import type { NotifyPreferences } from './model.js';

const NY = 'America/New_York';
const quiet = (start = '22:00', end = '07:00'): NotifyPreferences => parseNotifyPreferences({ quietHours: { enabled: true, start, end } });

describe('quiet hours (Milestone 1039)', () => {
  it('is off unless enabled, and a window with equal ends is none', () => {
    expect(isInQuietHours(defaultNotifyPreferences(), '2026-12-17T03:00:00Z', 'UTC')).toBe(false);
    expect(isInQuietHours(quiet('10:00', '10:00'), '2026-12-17T10:00:00Z', 'UTC')).toBe(false);
  });

  it('spans midnight: 22:00 to 07:00 is in at 23:00 and 06:59 and out at 07:00 and 21:59', () => {
    const prefs = quiet();
    const at = (time: string): boolean => isInQuietHours(prefs, `2026-12-17T${time}:00Z`, 'UTC');
    expect([at('23:00'), at('00:00'), at('06:59'), at('22:00')]).toEqual([true, true, true, true]);
    expect([at('07:00'), at('12:00'), at('21:59')]).toEqual([false, false, false]);
  });

  it('is a same-day window too, read in the given zone, and accepts a Date, a number and a string', () => {
    const prefs = quiet('12:00', '13:00');
    expect(isInQuietHours(prefs, new Date('2026-12-17T17:30:00Z'), NY)).toBe(true); // 12:30 EST
    expect(isInQuietHours(prefs, Date.parse('2026-12-17T17:30:00Z'), 'UTC')).toBe(false);
    expect(isInQuietHours(prefs, 'not a time', NY)).toBe(false);
  });

  it('reads wall time across the spring-forward gap (the window does not move) and defers to 07:00 local', () => {
    const prefs = quiet();
    // 2026-03-08: 02:00 EST jumps to 03:00 EDT. 06:30Z is 01:30 EST, 07:30Z is 03:30 EDT: both quiet; 07:00 EDT is 11:00Z.
    for (const at of ['2026-03-08T06:30:00Z', '2026-03-08T07:30:00Z']) {
      const decision = decideDelivery(prefs, 'desktop-toast', 'reminder', at, NY);
      expect(decision.reason).toBe('quiet-hours');
      expect(decision.deferUntil?.toISOString()).toBe('2026-03-08T11:00:00.000Z');
    }
    expect(decideDelivery(prefs, 'desktop-toast', 'reminder', '2026-03-08T11:00:00Z', NY).deliver).toBe(true);
  });

  it('reads wall time across the fall-back overlap and defers to the first 07:00 local', () => {
    const prefs = quiet();
    // 2026-11-01: 02:00 EDT falls back to 01:00 EST. 05:30Z is 01:30 EDT, 06:30Z is 01:30 EST: both quiet; 07:00 EST is 12:00Z.
    for (const at of ['2026-11-01T05:30:00Z', '2026-11-01T06:30:00Z']) expect(decideDelivery(prefs, 'android-notification', 'task', at, NY).deferUntil?.toISOString()).toBe('2026-11-01T12:00:00.000Z');
  });
});

describe('decideDelivery (Milestone 1039)', () => {
  const NOON = '2026-12-17T12:00:00Z';
  const NIGHT = '2026-12-17T23:30:00Z';

  it('delivers by default on in-app, toast and Android, and not on the email digest', () => {
    const d = defaultNotifyPreferences();
    expect(decideDelivery(d, 'in-app', 'cards', NOON, 'UTC')).toEqual({ deliver: true, reason: 'ok' });
    expect(decideDelivery(d, 'desktop-toast', 'reminder', NOON, 'UTC').deliver).toBe(true);
    expect(decideDelivery(d, 'desktop-toast', 'review', NOON, 'UTC')).toEqual({ deliver: false, reason: 'kind-off' });
    expect(decideDelivery(d, 'email-digest', 'task', NOON, 'UTC')).toEqual({ deliver: false, reason: 'channel-off' });
  });

  it('pause stops every channel and kind, even in-app', () => {
    const prefs = parseNotifyPreferences({ pauseAll: true });
    for (const channel of NOTIFY_CHANNELS) for (const kind of NOTIFY_KINDS) expect(decideDelivery(prefs, channel, kind, NOON, 'UTC')).toEqual({ deliver: false, reason: 'paused' });
  });

  it('a channel switch and a kind switch each stop only their own', () => {
    const prefs = parseNotifyPreferences({ channels: { 'in-app': { enabled: false }, 'desktop-toast': { kinds: { reminder: false } } } });
    expect(decideDelivery(prefs, 'in-app', 'task', NOON, 'UTC').reason).toBe('channel-off');
    expect(decideDelivery(prefs, 'desktop-toast', 'reminder', NOON, 'UTC').reason).toBe('kind-off');
    expect(decideDelivery(prefs, 'desktop-toast', 'task', NOON, 'UTC').deliver).toBe(true);
    expect(decideDelivery(prefs, 'android-notification', 'reminder', NOON, 'UTC').deliver).toBe(true);
  });

  it('quiet hours defer the toast, the Android notification and the digest but never the in-app channel', () => {
    const prefs = parseNotifyPreferences({ quietHours: { enabled: true, start: '22:00', end: '07:00' }, channels: { 'email-digest': { enabled: true } }, digest: { enabled: true } });
    for (const channel of ['desktop-toast', 'android-notification', 'email-digest'] as const) {
      const decision = decideDelivery(prefs, channel, 'reminder', NIGHT, 'UTC');
      expect(decision).toMatchObject({ deliver: false, reason: 'quiet-hours' });
      expect(decision.deferUntil?.toISOString()).toBe('2026-12-18T07:00:00.000Z');
    }
    expect(decideDelivery(prefs, 'in-app', 'reminder', NIGHT, 'UTC')).toEqual({ deliver: true, reason: 'ok' });
    expect(decideDelivery(prefs, 'desktop-toast', 'reminder', NOON, 'UTC').deliver).toBe(true);
  });

  it('the digest needs its schedule on as well as its channel', () => {
    const off = parseNotifyPreferences({ channels: { 'email-digest': { enabled: true } } });
    expect(decideDelivery(off, 'email-digest', 'task', NOON, 'UTC')).toEqual({ deliver: false, reason: 'digest-off' });
    const on = parseNotifyPreferences({ channels: { 'email-digest': { enabled: true } }, digest: { enabled: true } });
    expect(channelAllows(on, 'email-digest', 'task', NOON, 'UTC')).toBe(true);
  });

  it('order of rules: pause, then channel, then kind, then quiet hours', () => {
    const prefs = parseNotifyPreferences({ quietHours: { enabled: true, start: '22:00', end: '07:00' }, channels: { 'desktop-toast': { enabled: false } } });
    expect(decideDelivery(prefs, 'desktop-toast', 'cards', NIGHT, 'UTC').reason).toBe('channel-off');
    expect(decideDelivery(prefs, 'android-notification', 'cards', NIGHT, 'UTC').reason).toBe('kind-off');
  });

  it('refuses an unknown channel or kind at run time', () => {
    const d = defaultNotifyPreferences();
    expect(decideDelivery(d, 'sms' as never, 'task', NOON, 'UTC').deliver).toBe(false);
    expect(decideDelivery(d, 'in-app', 'title' as never, NOON, 'UTC').deliver).toBe(false);
  });
});
