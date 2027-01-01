import Type, { type Static } from 'typebox';
import { HUB_SAVESPHERE_PATH } from './savesphere-notes.schema.js';

/**
 * Notifications (32-SS5, Milestone 1039, PD-260, PD-263, PD-264). The Hub holds the owner's notification PREFERENCES (one document, `savesphere.notify:preferences`, parsed strictly by `parseNotifyPreferences` of
 * `@dude-devtools/savesphere`), previews what a test notification would say, and records the one thing a client can only report in the foreground: how many times the operating system refused notification
 * permission. **Nothing here carries item content**: a payload is a fixed sentence with a count and a path (`buildNotificationPayload`), and an audit event is a channel and a number.
 *
 * Credential, route by route: OWNER only (owner cookie plus CSRF in the browser, owner bearer on desktop); a device token is 403, anything else 401; none is in the gating allowlist. Every route answers `Cache-Control: no-store`.
 * The one exception is `events` (32-SS6, Milestone 1090, PD-291): the owner, or a paired device whose SaveSphere category is on, records what only the client saw.
 *
 * - `GET  /notifications/preferences`        the owner's preferences (the defaults until they are saved).
 * - `PUT  /notifications/preferences`        replaces them (a full document, validated by the portable parser); audit `savesphere.settings-changed` with the names of the groups that changed.
 * - `POST /notifications/test`               a PREVIEW: the content-free payload a test count would produce on a channel, and whether the preferences would deliver it now. Sends nothing; audit `savesphere.notification-sent`
 *                                            with `{ channel, count, preview: true }` only.
 * - `POST /notifications/events`             `{ event, channel?, consent?, answer?, count }`, owner OR device token: `notification-shown` (audit `savesphere.notification-sent`, `preview: false`), `permission-denied`
 *                                            (audit `savesphere.notification-permission-denied`), `consent-granted` and `consent-withdrawn` of a closed consent name (audit `savesphere.notification-consent-changed`).
 *                                            Two reports are not about a notification and name no channel (Milestone 1113): `handwriting-model-consent` with the `answer` (audit `savesphere.handwriting-model-consent`)
 *                                            and `image-links-upgraded` with the number of images (audit `savesphere.image-links-upgraded`).
 *                                            Ids, closed names and counts only; at most 60 reports an hour per caller.
 */
export const HUB_SAVESPHERE_NOTIFICATIONS_PATH = `${HUB_SAVESPHERE_PATH}/notifications`;
export const HUB_SAVESPHERE_NOTIFY_PREFERENCES_PATH = `${HUB_SAVESPHERE_NOTIFICATIONS_PATH}/preferences`;
export const HUB_SAVESPHERE_NOTIFY_TEST_PATH = `${HUB_SAVESPHERE_NOTIFICATIONS_PATH}/test`;
export const HUB_SAVESPHERE_NOTIFY_EVENTS_PATH = `${HUB_SAVESPHERE_NOTIFICATIONS_PATH}/events`;

export const SAVESPHERE_NOTIFY_CHANNELS = ['in-app', 'desktop-toast', 'android-notification', 'email-digest'] as const;
export const SAVESPHERE_NOTIFY_KINDS = ['reminder', 'task', 'cards', 'review'] as const;
export const SAVESPHERE_NOTIFY_DECISION_REASONS = ['ok', 'paused', 'channel-off', 'kind-off', 'digest-off', 'quiet-hours'] as const;
/** The channels an operating system can refuse permission for. */
export const SAVESPHERE_NOTIFY_PERMISSION_CHANNELS = ['desktop-toast', 'android-notification'] as const;

const strEnum = <T extends readonly string[]>(values: T) => Type.Unsafe<T[number]>(Type.String({ enum: [...values] }));
const Time = Type.String({ pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$', minLength: 5, maxLength: 5 });
const Flag = Type.Boolean();
const Kinds = Type.Object({ reminder: Flag, task: Flag, cards: Flag, review: Flag }, { additionalProperties: false });
const Channel = Type.Object({ enabled: Flag, kinds: Kinds }, { additionalProperties: false });

export const SaveSphereNotifyPreferences = Type.Object({
  pauseAll: Flag,
  channels: Type.Object({ 'in-app': Channel, 'desktop-toast': Channel, 'android-notification': Channel, 'email-digest': Channel }, { additionalProperties: false }),
  quietHours: Type.Object({ enabled: Flag, start: Time, end: Time }, { additionalProperties: false }),
  snoozeDefaultMinutes: Type.Integer({ minimum: 1, maximum: 1440 }),
  /** The digest schedule: data only until Milestone 1041 builds the sender. */
  digest: Type.Object({ enabled: Flag, cadence: strEnum(['daily', 'weekly'] as const), time: Time, weekday: Type.Integer({ minimum: 1, maximum: 7 }) }, { additionalProperties: false }),
  /** What guests do in what is shared (Milestone 1079, PD-279). */
  guestActivity: Type.Object({ bell: Flag, digest: Flag }, { additionalProperties: false }),
}, { additionalProperties: false });
export type SaveSphereNotifyPreferences = Static<typeof SaveSphereNotifyPreferences>;

/** The test count defaults to 2 of one kind; the whole preview is numbers and enums. */
export const SaveSphereNotifyTestRequest = Type.Object({
  channel: strEnum(SAVESPHERE_NOTIFY_CHANNELS),
  kind: Type.Optional(strEnum(SAVESPHERE_NOTIFY_KINDS)),
  count: Type.Optional(Type.Integer({ minimum: 1, maximum: 9999 })),
}, { additionalProperties: false });
export type SaveSphereNotifyTestRequest = Static<typeof SaveSphereNotifyTestRequest>;

const Count = Type.Integer({ minimum: 0, maximum: 9999 });
export const SaveSphereNotifyPayload = Type.Object({
  channel: strEnum(SAVESPHERE_NOTIFY_CHANNELS),
  kind: strEnum([...SAVESPHERE_NOTIFY_KINDS, 'mixed'] as const),
  count: Type.Integer({ minimum: 0, maximum: 39996 }),
  counts: Type.Object({ reminder: Count, task: Count, cards: Count, review: Count }, { additionalProperties: false }),
  title: Type.Literal('DUDE-DevTools'),
  text: Type.String({ maxLength: 80 }),
  publicText: Type.Literal('DUDE-DevTools'),
  deepLink: Type.String({ pattern: '^/[A-Za-z0-9/-]{1,80}$', maxLength: 82 }),
}, { additionalProperties: false });
export type SaveSphereNotifyPayload = Static<typeof SaveSphereNotifyPayload>;

export const SaveSphereNotifyTestResponse = Type.Object({
  payload: SaveSphereNotifyPayload,
  /** Whether the saved preferences would deliver it on that channel right now, and why not. */
  deliver: Type.Boolean(),
  reason: strEnum(SAVESPHERE_NOTIFY_DECISION_REASONS),
  /** Present for `quiet-hours`: when the window ends. */
  deferUntil: Type.Optional(Type.String({ minLength: 1, maxLength: 40 })),
  /** Always true: this route sends nothing outside the Hub. */
  preview: Type.Literal(true),
}, { additionalProperties: false });
export type SaveSphereNotifyTestResponse = Static<typeof SaveSphereNotifyTestResponse>;

export const SAVESPHERE_NOTIFY_CLIENT_EVENTS = ['notification-shown', 'permission-denied', 'consent-granted', 'consent-withdrawn', 'handwriting-model-consent', 'image-links-upgraded'] as const;
export const SAVESPHERE_NOTIFY_CONSENT_ANSWERS = ['accepted', 'declined'] as const;
/** What a device's user can turn on or off that the Hub cannot see. */
export const SAVESPHERE_NOTIFY_CONSENTS = ['exact-alarms'] as const;

export const SaveSphereNotifyClientEventRequest = Type.Object({
  event: strEnum(SAVESPHERE_NOTIFY_CLIENT_EVENTS),
  /** Required for the notification and consent events, refused on the two others. */
  channel: Type.Optional(strEnum(SAVESPHERE_NOTIFY_PERMISSION_CHANNELS)),
  /** Required for the two consent events, refused on the others. */
  consent: Type.Optional(strEnum(SAVESPHERE_NOTIFY_CONSENTS)),
  /** The owner's answer to the handwriting model download: required for `handwriting-model-consent`, refused on the others. */
  answer: Type.Optional(strEnum(SAVESPHERE_NOTIFY_CONSENT_ANSWERS)),
  /** How many times it happened since the last report (`image-links-upgraded`: how many images). */
  count: Type.Integer({ minimum: 1, maximum: 100000 }),
}, { additionalProperties: false });
export type SaveSphereNotifyClientEventRequest = Static<typeof SaveSphereNotifyClientEventRequest>;

export const SaveSphereNotifyClientEventResponse = Type.Object({ recorded: Type.Literal(true) }, { additionalProperties: false });
export type SaveSphereNotifyClientEventResponse = Static<typeof SaveSphereNotifyClientEventResponse>;
