import { describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { HUB_AUDIT_EVENTS } from './audit.js';
import {
  SaveSphereNotifyPayload, SaveSphereNotifyClientEventRequest, SaveSphereNotifyPreferences, SaveSphereNotifyTestRequest, SaveSphereNotifyTestResponse,
} from './savesphere-notify.schema.js';

const kinds = { reminder: true, task: true, cards: false, review: false };
const prefs = {
  pauseAll: false,
  channels: { 'in-app': { enabled: true, kinds }, 'desktop-toast': { enabled: true, kinds }, 'android-notification': { enabled: true, kinds }, 'email-digest': { enabled: false, kinds } },
  quietHours: { enabled: false, start: '22:00', end: '07:00' },
  snoozeDefaultMinutes: 10,
  guestActivity: { bell: true, digest: true },
  digest: { enabled: false, cadence: 'daily', time: '08:00', weekday: 1 },
};

describe('SaveSphere notification contract (Milestone 1039)', () => {
  it('accepts a full, closed preferences document and rejects unknown fields, bad times and bad ranges', () => {
    expect(Value.Check(SaveSphereNotifyPreferences, prefs)).toBe(true);
    expect(Value.Check(SaveSphereNotifyPreferences, { ...prefs, extra: 1 })).toBe(false);
    expect(Value.Check(SaveSphereNotifyPreferences, { ...prefs, quietHours: { ...prefs.quietHours, start: '24:00' } })).toBe(false);
    expect(Value.Check(SaveSphereNotifyPreferences, { ...prefs, snoozeDefaultMinutes: 0 })).toBe(false);
    expect(Value.Check(SaveSphereNotifyPreferences, { ...prefs, digest: { ...prefs.digest, weekday: 8 } })).toBe(false);
    expect(Value.Check(SaveSphereNotifyPreferences, { ...prefs, channels: { ...prefs.channels, sms: { enabled: true, kinds } } })).toBe(false);
    const { pauseAll: _omitted, ...partial } = prefs;
    void _omitted;
    expect(Value.Check(SaveSphereNotifyPreferences, partial)).toBe(false);
  });

  it('closes the test request and the permission report', () => {
    expect(Value.Check(SaveSphereNotifyTestRequest, { channel: 'desktop-toast' })).toBe(true);
    expect(Value.Check(SaveSphereNotifyTestRequest, { channel: 'desktop-toast', kind: 'task', count: 3 })).toBe(true);
    expect(Value.Check(SaveSphereNotifyTestRequest, { channel: 'desktop-toast', count: 0 })).toBe(false);
    expect(Value.Check(SaveSphereNotifyTestRequest, { channel: 'desktop-toast', title: 'x' })).toBe(false);
    expect(Value.Check(SaveSphereNotifyTestRequest, { channel: 'sms' })).toBe(false);
    expect(Value.Check(SaveSphereNotifyClientEventRequest, { event: 'permission-denied', channel: 'android-notification', count: 2 })).toBe(true);
    expect(Value.Check(SaveSphereNotifyClientEventRequest, { event: 'permission-denied', channel: 'in-app', count: 2 })).toBe(false);
    expect(Value.Check(SaveSphereNotifyClientEventRequest, { event: 'permission-denied', channel: 'android-notification', count: 0 })).toBe(false);
  });

  it('a payload is generic: fixed title and public text, a sentence and a path, never a URL', () => {
    const payload = { channel: 'in-app', kind: 'reminder', count: 2, counts: { reminder: 2, task: 0, cards: 0, review: 0 }, title: 'DUDE-DevTools', text: '2 reminders are due', publicText: 'DUDE-DevTools', deepLink: '/savesphere/reminders' };
    expect(Value.Check(SaveSphereNotifyPayload, payload)).toBe(true);
    expect(Value.Check(SaveSphereNotifyPayload, { ...payload, title: 'My salary note' })).toBe(false);
    expect(Value.Check(SaveSphereNotifyPayload, { ...payload, deepLink: 'https://evil.example/x' })).toBe(false);
    expect(Value.Check(SaveSphereNotifyPayload, { ...payload, deepLink: '/savesphere/x?y=1' })).toBe(false);
    expect(Value.Check(SaveSphereNotifyTestResponse, { payload, deliver: true, reason: 'ok', preview: true })).toBe(true);
    expect(Value.Check(SaveSphereNotifyTestResponse, { payload, deliver: true, reason: 'ok', preview: false })).toBe(false);
  });

  it('the audit events are in the closed list', () => {
    expect(HUB_AUDIT_EVENTS).toContain('savesphere.notification-sent');
    expect(HUB_AUDIT_EVENTS).toContain('savesphere.notification-permission-denied');
  });
});
