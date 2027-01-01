import { NOTIFY_CHANNELS, NOTIFY_SETTINGS_ROW, buildNotificationPayload, decideDelivery, decodeNotifyPreferences, defaultNotifyPreferences, encodeNotifyPreferences, hostTimeZone, parseNotifyPreferences } from '@dude-devtools/savesphere';
import type { NotifyChannel, NotifyKind, NotifyPreferences } from '@dude-devtools/savesphere';
import type { SaveSphereNotifyPayload, SaveSphereNotifyClientEventRequest, SaveSphereNotifyClientEventResponse, SaveSphereNotifyPreferences, SaveSphereNotifyTestRequest, SaveSphereNotifyTestResponse } from '@dude-devtools/contracts/hub';
import type { Db } from '@dude-devtools/sqlite-store';
import { SaveSphereError, auditEvent, commit, iso } from '../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../context.js';
import { readReminderSettings } from '../structure/reminder-settings.js';

/**
 * The notification preferences and the test preview on the Hub (32-SS5, Milestone 1039, PD-260, PD-263, PD-264). The owner's preferences are ONE `settings` row named `notify` in `savesphere.db` (the key
 * `savesphere.notify:preferences` of the persistence package, environment scope), read and written only through the portable parser of `@dude-devtools/savesphere`, so what is stored is always a complete, closed document
 * (an unknown key is dropped on the way in and out). Reads are total; a write is a full document, validated by the route schema and then normalised by the parser.
 *
 * Nothing here sends anything. `test` builds the CONTENT-FREE payload a test count would produce (`buildNotificationPayload`: a fixed sentence, a count and a path) and says whether the saved preferences would deliver it
 * now (`decideDelivery`, quiet hours read in the owner's zone); it audits `savesphere.notification-sent` with `{ channel, count, preview: true }`. `clientEvent` records what only a client saw (a shown toast, a refused
 * permission, a changed consent). Audit details are channel names, counts and group names: never a title, a text or a payload.
 */
export interface NotifyService {
  preferences(): SaveSphereNotifyPreferences;
  updatePreferences(input: unknown, actor: SaveSphereActor): SaveSphereNotifyPreferences;
  test(request: SaveSphereNotifyTestRequest, actor: SaveSphereActor): SaveSphereNotifyTestResponse;
  /** Records what only a client saw (PD-291): a toast shown, a permission refused, a consent changed. */
  clientEvent(request: SaveSphereNotifyClientEventRequest, actor: SaveSphereActor): SaveSphereNotifyClientEventResponse;
}

export function readNotifyPreferences(db: Db): NotifyPreferences {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(NOTIFY_SETTINGS_ROW) as { value: string } | undefined;
  return row === undefined ? defaultNotifyPreferences() : decodeNotifyPreferences(row.value);
}

export const notifyPreferencesView = (prefs: NotifyPreferences): SaveSphereNotifyPreferences => prefs as SaveSphereNotifyPreferences;

/** The groups of the document that differ, by name (`pauseAll`, `channel:desktop-toast`, `quietHours`, `snoozeDefaultMinutes`, `digest`, `guestActivity`). */
export function changedNotifyGroups(before: NotifyPreferences, after: NotifyPreferences): string[] {
  const out: string[] = [];
  if (before.pauseAll !== after.pauseAll) out.push('pauseAll');
  for (const channel of NOTIFY_CHANNELS) if (JSON.stringify(before.channels[channel]) !== JSON.stringify(after.channels[channel])) out.push(`channel:${channel}`);
  if (JSON.stringify(before.quietHours) !== JSON.stringify(after.quietHours)) out.push('quietHours');
  if (before.snoozeDefaultMinutes !== after.snoozeDefaultMinutes) out.push('snoozeDefaultMinutes');
  if (JSON.stringify(before.digest) !== JSON.stringify(after.digest)) out.push('digest');
  if (JSON.stringify(before.guestActivity) !== JSON.stringify(after.guestActivity)) out.push('guestActivity');
  return out;
}

export const NOTIFY_TEST_DEFAULT_COUNT = 2;
export const NOTIFY_TEST_DEFAULT_KIND: NotifyKind = 'reminder';

export function createNotifyService(deps: { ctx: SaveSphereContext }): NotifyService {
  const { ctx } = deps;
  const db: Db = ctx.db;
  const zone = (): string => {
    const tz = readReminderSettings(db).ownerTimeZone;
    return tz === '' ? hostTimeZone() : tz;
  };
  return {
    preferences: () => notifyPreferencesView(readNotifyPreferences(db)),

    updatePreferences(input, actor) {
      if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new SaveSphereError('invalid', 'The notification preferences need an object.');
      const before = readNotifyPreferences(db);
      const next = parseNotifyPreferences(input);
      const changed = changedNotifyGroups(before, next);
      commit(ctx, () => {
        const at = ctx.now();
        db.prepare('INSERT INTO settings(key, value, updated_at) VALUES(?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at').run(NOTIFY_SETTINGS_ROW, encodeNotifyPreferences(next), iso(at));
        if (changed.length > 0) auditEvent(ctx, { event: 'savesphere.settings-changed', actor, at, dedupeKey: `settings.changed:${ctx.newId()}`, detail: { setting: 'notify', changed: changed.join(',') } });
      });
      return notifyPreferencesView(next);
    },

    test(request, actor) {
      const channel: NotifyChannel = request.channel;
      const kind: NotifyKind = request.kind ?? NOTIFY_TEST_DEFAULT_KIND;
      const count = request.count ?? NOTIFY_TEST_DEFAULT_COUNT;
      const payload = buildNotificationPayload({ channel, counts: { [kind]: count } });
      if (payload === null) throw new SaveSphereError('invalid', 'A test needs a count of at least one.');
      const at = ctx.now();
      const decision = decideDelivery(readNotifyPreferences(db), channel, kind, at, zone());
      commit(ctx, () => {
        auditEvent(ctx, { event: 'savesphere.notification-sent', actor, at, dedupeKey: `notification.sent:${ctx.newId()}`, detail: { channel, count: payload.count, preview: true } });
      });
      return {
        payload: payload as SaveSphereNotifyPayload,
        deliver: decision.deliver,
        reason: decision.reason,
        ...(decision.deferUntil === undefined ? {} : { deferUntil: decision.deferUntil.toISOString() }),
        preview: true,
      };
    },

    clientEvent(request, actor) {
      const { event, channel, consent, answer, count } = request;
      const isConsent = event === 'consent-granted' || event === 'consent-withdrawn';
      if (isConsent !== (consent !== undefined)) throw new SaveSphereError('invalid', 'A consent event names the consent, and only a consent event does.');
      const isNotification = event !== 'handwriting-model-consent' && event !== 'image-links-upgraded';
      if (isNotification !== (channel !== undefined)) throw new SaveSphereError('invalid', 'A notification event names its channel, and only a notification event does.');
      if ((event === 'handwriting-model-consent') !== (answer !== undefined)) throw new SaveSphereError('invalid', 'The handwriting model consent names the answer, and only it does.');
      type ClientAuditEvent = 'savesphere.notification-sent' | 'savesphere.notification-permission-denied' | 'savesphere.notification-consent-changed' | 'savesphere.handwriting-model-consent' | 'savesphere.image-links-upgraded';
      const audited: { event: ClientAuditEvent; detail: Record<string, string | number | boolean> } = event === 'handwriting-model-consent'
        ? { event: 'savesphere.handwriting-model-consent', detail: { answer: answer! } }
        : event === 'image-links-upgraded'
          ? { event: 'savesphere.image-links-upgraded', detail: { count } }
          : event === 'notification-shown'
            ? { event: 'savesphere.notification-sent', detail: { channel: channel!, count, preview: false } }
            : event === 'permission-denied'
              ? { event: 'savesphere.notification-permission-denied', detail: { channel: channel!, count } }
              : { event: 'savesphere.notification-consent-changed', detail: { channel: channel!, consent: consent!, granted: event === 'consent-granted', count } };
      commit(ctx, () => {
        auditEvent(ctx, { ...audited, actor, at: ctx.now(), dedupeKey: `notification.client-event:${ctx.newId()}` });
      });
      return { recorded: true };
    },
  };
}
