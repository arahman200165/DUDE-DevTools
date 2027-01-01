import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { HUB_AUDIT_EVENTS, SaveSphereNotifyClientEventResponse, SaveSphereNotifyPreferences, SaveSphereNotifyTestResponse } from '@dude-devtools/contracts/hub';
import { defaultNotifyPreferences } from '@dude-devtools/savesphere';
import { SYNC_WIRE_CATEGORY_IDS, wireCategoryFlags } from '@dude-devtools/contracts/hub';
import { SETTING_DEFINITIONS } from '@dude-devtools/persistence';
import { listAudit } from '../security/audit.js';
import { startStructureHub } from './savesphere-structure-test-helpers.js';
import type { StructureHub } from './savesphere-structure-test-helpers.js';

/**
 * The notification routes (32-SS5, Milestone 1039) against the real Hub: credentials on every route, the preferences contract and its strict storage, the content-free test preview (a fixed sentence, a count and a
 * path, never an item's title), the quiet-hours and pause decisions, and an audit trail of channels, counts and group names only.
 */
const owner = { kind: 'owner' as const, id: 'owner-1' };
const SENTINEL = 'SENTINEL-NOTIFY-ROUTE-77310';
let t: StructureHub;
beforeAll(async () => { t = await startStructureHub({}); });
afterAll(async () => { await t.close(); });

const audit = (event: string): Array<{ detail: Record<string, unknown> }> => listAudit(t.h.hub.hub.db, { limit: 500 }).filter((r) => r.event === event) as never;
const PREFS = '/savesphere/notifications/preferences';
const TEST = '/savesphere/notifications/test';
const EVENTS = '/savesphere/notifications/events';

describe('credentials', () => {
  it('refuses anonymous (401), a cookie without CSRF (403) and a device token (403) on every route', async () => {
    const routes: Array<[string, string, unknown?]> = [
      ['GET', PREFS], ['PUT', PREFS, defaultNotifyPreferences()], ['POST', TEST, { channel: 'in-app' }], ['POST', EVENTS, { event: 'permission-denied', channel: 'android-notification', count: 1 }],
    ];
    for (const [method, path, body] of routes) {
      const options = body === undefined ? {} : { body };
      expect((await t.h.call(method, path, { noOrigin: true, ...options })).status, `anonymous ${method} ${path}`).toBe(401);
      if (method !== 'GET') expect((await t.h.call(method, path, { cookie: t.owner.cookie, ...options })).status, `no csrf ${method} ${path}`).toBe(403);
      expect((await t.h.call(method, path, { bearer: t.device, noOrigin: true, ...options })).status, `device ${method} ${path}`).toBe(403);
    }
  });
});

describe('preferences', () => {
  it('reads the defaults, replaces them, answers no-store with the contract shape and audits group names only', async () => {
    const first = await t.call('GET', PREFS);
    expect(first.status).toBe(200);
    expect(first.raw.headers['cache-control']).toBe('no-store');
    expect(first.json).toEqual(defaultNotifyPreferences());
    expect(Value.Check(SaveSphereNotifyPreferences, first.json)).toBe(true);

    const next = { ...defaultNotifyPreferences(), pauseAll: true, snoozeDefaultMinutes: 25 };
    next.channels['desktop-toast'].kinds.cards = true;
    next.quietHours = { enabled: true, start: '23:00', end: '06:30' };
    const put = await t.call('PUT', PREFS, next);
    expect(put.status).toBe(200);
    expect(put.json).toEqual(next);
    expect((await t.call('GET', PREFS)).json).toEqual(next);

    const rows = audit('savesphere.settings-changed').filter((r) => r.detail.setting === 'notify');
    expect(rows).toHaveLength(1);
    expect(String(rows[0]!.detail.changed).split(',').sort()).toEqual(['channel:desktop-toast', 'pauseAll', 'quietHours', 'snoozeDefaultMinutes']);
    // Saving the same document again changes nothing and audits nothing.
    expect((await t.call('PUT', PREFS, next)).status).toBe(200);
    expect(audit('savesphere.settings-changed').filter((r) => r.detail.setting === 'notify')).toHaveLength(1);
    await t.call('PUT', PREFS, defaultNotifyPreferences());
  });

  it('refuses an unknown field, a bad time, an out-of-range snooze, a partial document and a non-object', async () => {
    const good = defaultNotifyPreferences();
    expect((await t.call('PUT', PREFS, { ...good, extra: 1 })).status).toBe(400);
    expect((await t.call('PUT', PREFS, { ...good, quietHours: { enabled: true, start: '25:00', end: '07:00' } })).status).toBe(400);
    expect((await t.call('PUT', PREFS, { ...good, snoozeDefaultMinutes: 0 })).status).toBe(400);
    expect((await t.call('PUT', PREFS, { pauseAll: true })).status).toBe(400);
    expect((await t.call('PUT', PREFS, [])).status).toBe(400);
    expect((await t.call('GET', PREFS)).json).toEqual(good);
  });

  it('reads a damaged stored row as the defaults and the service drops unknown keys it is handed directly', () => {
    t.sdb.db.prepare('INSERT INTO settings(key, value, updated_at) VALUES(?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run('notify', '{"pauseAll":"maybe","x":1}', new Date().toISOString());
    expect(t.notify.preferences()).toEqual(defaultNotifyPreferences());
    const saved = t.notify.updatePreferences({ ...defaultNotifyPreferences(), unknown: SENTINEL, pauseAll: 'maybe' }, owner);
    expect(saved).toEqual(defaultNotifyPreferences());
    expect(JSON.stringify(t.sdb.db.prepare("SELECT value FROM settings WHERE key = 'notify'").get())).not.toContain(SENTINEL);
  });

  it('the settings key exists, is environment scoped and never a session scope', () => {
    const definition = SETTING_DEFINITIONS.find((d) => d.key === 'savesphere.notify:preferences');
    expect(definition).toMatchObject({ scope: 'environment', sensitivity: 'non-sensitive', storage: 'kv', journal: true });
  });
});

describe('the test preview', () => {
  it('returns the content-free payload for a channel and sends nothing: a sentence, a count and a path, not a title', async () => {
    const item = t.ss.notes.items.create({ type: 'note', title: `Secret plan ${SENTINEL}` }, owner);
    t.sdb.db.prepare("INSERT INTO reminders(id, item_id, kind, at, state, updated_at, created_at) VALUES('r-notify', ?, 'custom', ?, 'pending', ?, ?)").run(item.id, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
    const response = await t.call('POST', TEST, { channel: 'desktop-toast' });
    expect(response.status).toBe(200);
    expect(response.raw.headers['cache-control']).toBe('no-store');
    expect(Value.Check(SaveSphereNotifyTestResponse, response.json)).toBe(true);
    expect(response.json).toMatchObject({
      deliver: true, reason: 'ok', preview: true,
      payload: { channel: 'desktop-toast', kind: 'reminder', count: 2, title: 'DUDE-DevTools', text: '2 reminders are due', publicText: 'DUDE-DevTools', deepLink: '/savesphere/reminders' },
    });
    expect(JSON.stringify(response.json)).not.toContain(SENTINEL);
    expect(JSON.stringify(response.json)).not.toContain('Secret');
    const tasks = await t.call('POST', TEST, { channel: 'in-app', kind: 'task', count: 1 });
    expect(tasks.json.payload).toMatchObject({ text: '1 task is due today', deepLink: '/savesphere/agenda' });
    expect((await t.call('POST', TEST, { channel: 'in-app', kind: 'review', count: 4 })).json.payload.text).toBe('4 items to review');
  });

  it('refuses a request that has a title, a bad channel or a count out of range', async () => {
    expect((await t.call('POST', TEST, { channel: 'in-app', title: SENTINEL })).status).toBe(400);
    expect((await t.call('POST', TEST, { channel: 'sms' })).status).toBe(400);
    expect((await t.call('POST', TEST, { channel: 'in-app', count: 0 })).status).toBe(400);
    expect((await t.call('POST', TEST, { channel: 'in-app', count: 10000 })).status).toBe(400);
  });

  it('says why a notification would not be delivered: paused, channel and kind off, quiet hours (never for in-app)', async () => {
    const base = defaultNotifyPreferences();
    await t.call('PUT', PREFS, { ...base, pauseAll: true });
    expect((await t.call('POST', TEST, { channel: 'in-app' })).json).toMatchObject({ deliver: false, reason: 'paused' });
    await t.call('PUT', PREFS, base);
    expect((await t.call('POST', TEST, { channel: 'email-digest' })).json).toMatchObject({ deliver: false, reason: 'channel-off' });
    expect((await t.call('POST', TEST, { channel: 'desktop-toast', kind: 'review' })).json).toMatchObject({ deliver: false, reason: 'kind-off' });

    const hour = (offset: number): string => `${String(new Date(Date.now() + offset * 3_600_000).getUTCHours()).padStart(2, '0')}:00`;
    await t.call('PUT', PREFS, { ...base, quietHours: { enabled: true, start: hour(-1), end: hour(2) } });
    const quiet = await t.call('POST', TEST, { channel: 'android-notification' });
    expect(quiet.json).toMatchObject({ deliver: false, reason: 'quiet-hours' });
    expect(Date.parse(quiet.json.deferUntil)).toBeGreaterThan(Date.now());
    expect((await t.call('POST', TEST, { channel: 'in-app' })).json).toMatchObject({ deliver: true, reason: 'ok' });
    await t.call('PUT', PREFS, base);
  });

  it('audits the channel and the count only, marked as a preview', async () => {
    const before = audit('savesphere.notification-sent').length;
    await t.call('POST', TEST, { channel: 'android-notification', kind: 'cards', count: 5 });
    const rows = audit('savesphere.notification-sent');
    expect(rows.length).toBe(before + 1);
    expect(rows[0]!.detail).toMatchObject({ channel: 'android-notification', count: 5, preview: true });
    expect(Object.keys(rows[0]!.detail).sort()).toEqual(['channel', 'count', 'outboxRef', 'preview']);
    expect(JSON.stringify(rows)).not.toContain(SENTINEL);
    expect(HUB_AUDIT_EVENTS).toContain('savesphere.notification-sent');
  });
});

describe('the client event report', () => {
  const denied = (count: number) => ({ event: 'permission-denied', channel: 'android-notification', count });

  it('records the channel and the count and nothing else', async () => {
    const response = await t.call('POST', EVENTS, denied(3));
    expect(response.status).toBe(200);
    expect(Value.Check(SaveSphereNotifyClientEventResponse, response.json)).toBe(true);
    expect(response.raw.headers['cache-control']).toBe('no-store');
    const rows = audit('savesphere.notification-permission-denied');
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]!.detail).sort()).toEqual(['channel', 'count', 'outboxRef']);
    expect(rows[0]!.detail).toMatchObject({ channel: 'android-notification', count: 3 });
    expect(HUB_AUDIT_EVENTS).toContain('savesphere.notification-permission-denied');
  });

  it('takes a device with the SaveSphere category, and records a shown toast and a consent', async () => {
    const flags = wireCategoryFlags({ ...Object.fromEntries(SYNC_WIRE_CATEGORY_IDS.map((id) => [id, false])), savesphere: true });
    const state = await t.h.call('PUT', '/sync/state', { bearer: t.device, noOrigin: true, body: { cursor: 0, pending: 0, quarantined: 0, conflicts: 0, stranded: 0, categories: flags, lastSyncAt: null } });
    expect(state.status).toBe(200);
    const send = (body: unknown) => t.h.call('POST', EVENTS, { bearer: t.device, noOrigin: true, body });
    expect((await send({ event: 'notification-shown', channel: 'desktop-toast', count: 2 })).status).toBe(200);
    expect((await send({ event: 'consent-granted', channel: 'android-notification', consent: 'exact-alarms', count: 1 })).status).toBe(200);
    expect(audit('savesphere.notification-sent').some((r) => r.detail.preview === false && r.detail.channel === 'desktop-toast')).toBe(true);
    expect(audit('savesphere.notification-consent-changed')[0]!.detail).toMatchObject({ consent: 'exact-alarms', granted: true });
    // A consent event names a consent, and only a consent event does.
    expect((await send({ event: 'consent-withdrawn', channel: 'android-notification', count: 1 })).status).toBe(400);
    expect((await send({ ...denied(1), consent: 'exact-alarms' })).status).toBe(400);
  });

  it('records the handwriting model answer and the linked-image upgrade without a channel or any content', async () => {
    expect((await t.call('POST', EVENTS, { event: 'handwriting-model-consent', answer: 'declined', count: 1 })).status).toBe(200);
    expect((await t.call('POST', EVENTS, { event: 'image-links-upgraded', count: 4 })).status).toBe(200);
    expect(Object.keys(audit('savesphere.handwriting-model-consent')[0]!.detail).sort()).toEqual(['answer', 'outboxRef']);
    expect(audit('savesphere.handwriting-model-consent')[0]!.detail).toMatchObject({ answer: 'declined' });
    expect(Object.keys(audit('savesphere.image-links-upgraded')[0]!.detail).sort()).toEqual(['count', 'outboxRef']);
    expect(audit('savesphere.image-links-upgraded')[0]!.detail).toMatchObject({ count: 4 });
    // The answer belongs to the handwriting event only, a channel to the notification events only.
    expect((await t.call('POST', EVENTS, { event: 'handwriting-model-consent', count: 1 })).status).toBe(400);
    expect((await t.call('POST', EVENTS, { event: 'image-links-upgraded', answer: 'accepted', count: 1 })).status).toBe(400);
    expect((await t.call('POST', EVENTS, { event: 'image-links-upgraded', channel: 'desktop-toast', count: 1 })).status).toBe(400);
    expect((await t.call('POST', EVENTS, { event: 'permission-denied', count: 1 })).status).toBe(400);
  });

  it('refuses a channel that has no permission, a missing count and extra fields', async () => {
    expect((await t.call('POST', EVENTS, { ...denied(1), channel: 'in-app' })).status).toBe(400);
    expect((await t.call('POST', EVENTS, { event: 'permission-denied', channel: 'desktop-toast' })).status).toBe(400);
    expect((await t.call('POST', EVENTS, { ...denied(1), reason: SENTINEL })).status).toBe(400);
    expect(audit('savesphere.notification-permission-denied')).toHaveLength(1);
  });

  it('stops a caller at 60 reports an hour so the audit log cannot be flooded', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 62; i += 1) statuses.push((await t.call('POST', EVENTS, denied(1))).status);
    expect(statuses.filter((s) => s === 429).length).toBeGreaterThan(0);
    expect(audit('savesphere.notification-permission-denied').length).toBeLessThanOrEqual(60);
  });
});
