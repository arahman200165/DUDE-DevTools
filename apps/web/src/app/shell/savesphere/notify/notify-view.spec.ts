import { describe, expect, it } from 'vitest';
import { defaultNotifyPreferences, parseNotifyPreferences } from '@dude-devtools/savesphere';
import { CHANNEL_COPY, CHANNEL_LABELS, DELIVERY_REASON_TEXT, KIND_LABELS, NOTIFY_PRIVACY_NOTE, bellModel, channelRows, snoozeFromInput, toastStatusLine } from './notify-view';

const NOW = '2026-12-17T23:30:00.000Z';

describe('the desktop toast status line (Milestone 1040)', () => {
  it('says nothing until the Agent has attempted a toast', () => {
    expect(toastStatusLine(null)).toBeNull();
    expect(toastStatusLine({ supported: true, deniedCount: 0 })).toBeNull();
  });

  it('says the system blocked them, that the bell still has the reminders, and what to do', () => {
    const line = toastStatusLine({ supported: false, deniedCount: 3 })!;
    expect(line.blocked).toBe(true);
    expect(line.text).toBe('Desktop notifications are blocked by the system; reminders still appear in the bell.');
    expect(line.detail).toContain('3 notifications were refused');
    expect(line.detail).toContain('Windows Settings');
    expect(toastStatusLine({ supported: false, deniedCount: 1 })!.detail).toContain('1 notification was refused');
  });

  it('shows when the last one was shown, and recovers after a refusal', () => {
    expect(toastStatusLine({ supported: true, deniedCount: 0, lastFiredAt: '2026-12-17T10:00:00.000Z' }, 'en-US')!.text).toMatch(/^The last desktop notification was shown .*2026/);
    expect(toastStatusLine({ supported: true, deniedCount: 2, lastFiredAt: 'nonsense' })).toMatchObject({ blocked: false, text: 'Desktop notifications work again.' });
    expect(toastStatusLine({ supported: true, deniedCount: 0, lastFiredAt: 'nonsense' })).toBeNull();
  });
});

describe('the notification settings view model (Milestone 1039)', () => {
  it('says honestly where each channel works: toast on the desktop only, Android on the phone only, the digest through the Hub', () => {
    const web = Object.fromEntries(channelRows('hub-web').map((r) => [r.channel, r]));
    expect(web['in-app']).toMatchObject({ here: true, note: null });
    expect(web['desktop-toast']!.here).toBe(false);
    expect(web['desktop-toast']!.note).toBe(CHANNEL_COPY['desktop-toast'].elsewhere);
    expect(web['android-notification']!.note).toBe(CHANNEL_COPY['android-notification'].elsewhere);
    expect(web['email-digest']).toMatchObject({ here: true, note: null });
    expect(web['email-digest']!.about).toContain('Gmail or Microsoft 365');
    const desktop = Object.fromEntries(channelRows('desktop').map((r) => [r.channel, r]));
    expect(desktop['desktop-toast']).toMatchObject({ here: true, note: null });
    expect(desktop['email-digest']).toMatchObject({ here: false, note: CHANNEL_COPY['email-digest'].elsewhere });
    expect(channelRows('other').map((r) => r.label)).toEqual(Object.values(CHANNEL_LABELS));
  });

  it('has a label for every kind and a sentence for every delivery reason', () => {
    expect(Object.keys(KIND_LABELS)).toEqual(['reminder', 'task', 'cards', 'review']);
    expect(Object.keys(DELIVERY_REASON_TEXT).sort()).toEqual(['channel-off', 'digest-off', 'kind-off', 'ok', 'paused', 'quiet-hours']);
    expect(NOTIFY_PRIVACY_NOTE).toContain('never contain the title');
  });

  it('reads the snooze box as a whole number of minutes, clamped, keeping the old value for text', () => {
    expect(snoozeFromInput('25', 10)).toBe(25);
    expect(snoozeFromInput('0', 10)).toBe(1);
    expect(snoozeFromInput('99999', 10)).toBe(1440);
    expect(snoozeFromInput('7.6', 10)).toBe(8);
    expect(snoozeFromInput('', 10)).toBe(10);
    expect(snoozeFromInput('ten', 10)).toBe(10);
  });
});

describe('the bell model (Milestone 1039)', () => {
  it('keeps the reminders-only label and announcement and adds summary rows for the other kinds', () => {
    const only = bellModel(defaultNotifyPreferences(), { reminder: 2 }, NOW, 'UTC');
    expect(only).toMatchObject({ paused: false, showReminders: true, reminderCount: 2, total: 2, label: 'Reminders, 2 due', announcement: '2 reminders are due.' });
    expect(only.summary).toEqual([]);
    const more = bellModel(defaultNotifyPreferences(), { reminder: 1, task: 3, cards: 5, review: 4 }, NOW, 'UTC');
    expect(more.summary).toEqual([
      { kind: 'task', count: 3, text: '3 tasks are due today', path: '/savesphere/agenda' },
      { kind: 'cards', count: 5, text: '5 cards are due', path: '/savesphere/review' },
      { kind: 'review', count: 4, text: '4 items to review', path: '/savesphere/resurfaced' },
    ]);
    expect(more).toMatchObject({ total: 13, label: 'Notifications, 13 need your attention', announcement: '13 things need your attention.' });
    expect(bellModel(defaultNotifyPreferences(), {}, NOW, 'UTC')).toMatchObject({ total: 0, label: 'Reminders', announcement: '', summary: [] });
  });

  it('pause zeroes everything and says so', () => {
    const paused = bellModel(parseNotifyPreferences({ pauseAll: true }), { reminder: 2, task: 1 }, NOW, 'UTC');
    expect(paused).toMatchObject({ paused: true, showReminders: false, total: 0, summary: [], announcement: '' });
  });

  it('a kind switched off in-app is not counted or listed, and quiet hours never apply in-app', () => {
    const prefs = parseNotifyPreferences({ channels: { 'in-app': { kinds: { reminder: false, cards: false } } }, quietHours: { enabled: true, start: '22:00', end: '07:00' } });
    const model = bellModel(prefs, { reminder: 2, task: 1, cards: 4 }, NOW, 'UTC');
    expect(model.showReminders).toBe(false);
    expect(model.reminderCount).toBe(0);
    expect(model.summary.map((r) => r.kind)).toEqual(['task']);
    expect(model.total).toBe(1);
  });

  it('never carries anything but a count: hostile counts read as 0', () => {
    const model = bellModel(defaultNotifyPreferences(), { reminder: 'Quarterly Salary' as never, task: Number.NaN }, NOW, 'UTC');
    expect(model.total).toBe(0);
    expect(JSON.stringify(model)).not.toContain('Salary');
  });
});

