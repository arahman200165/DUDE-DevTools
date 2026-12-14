import Type, { type Static } from 'typebox';
import { HUB_SAVESPHERE_PATH, SAVESPHERE_ID_PATTERN } from './savesphere-notes.schema.js';
import { SaveSphereTimeZone } from './savesphere-tasks-routes.schema.js';

/**
 * The SaveSphere reminder routes (32-SS5, Milestone 1016, PD-248): the `reminders` rows the Hub stores for owner clients that read them (the web app) and for the replica change feed (kind `reminder`). A reminder is
 * DERIVED on every client from a task's `due` and the owner's default offsets (kinds `due` and `before`, the deterministic id `rem:<itemId>:<kind>:<offsetMinutes>`), plus CUSTOM reminders on any item ("remind me
 * about this note on Friday"). `at` is ALWAYS an absolute UTC instant. A vault item never has a reminder (it has no `items` row), and a reminder carries no title: the device reads the item's own title.
 *
 * Credential, route by route: OWNER only (owner cookie plus CSRF in the browser, owner bearer on desktop), no step-up: a reminder is neither destructive nor a secret. A device token is 403, an ingest token or anything
 * else 401. None of these routes is in the gating allowlist. A replica derives and changes reminders on its own store and syncs them through the feed; it never calls them.
 *
 * - `GET    /reminders`            a page, soonest first: filters `itemId`, `state`, `from` and `to` (UTC instants on `at`), `limit` (default 50, at most 200), `cursor`. Trashed items' reminders are not listed.
 * - `POST   /reminders`            (201) creates a CUSTOM reminder on a live item (not a vault item: 404); at most 10 per item (400 `limit-exceeded`). Audit `savesphere.reminder-created`.
 * - `PATCH  /reminders/:id`        snooze, dismiss or mark fired (`state`, `snoozedUntil`) and, for a custom reminder, move it (`at`). Last writer wins by instant; replaying the same body changes nothing. Audit
 *                                  `savesphere.reminder-updated`.
 * - `DELETE /reminders/:id`        deletes a CUSTOM reminder (a derived one is dismissed instead: 400). Audit `savesphere.reminder-deleted`.
 * - `POST   /reminders/reschedule` recomputes the local-time reminders after the owner's zone changed (`zone-changed` with `newTz`, which also becomes the owner's stored zone) or the device clock was set (`time-set`: instants
 *                                  are absolute, so nothing moves and the counts say so). Answers counts only. Audit `savesphere.reminder-updated`.
 * - `GET    /reminders/settings`   the owner's reminder settings (default offsets, quiet hours, owner time zone); `PUT` changes any of them and recomputes every task's derived reminders. Audit `savesphere.settings-changed`.
 *
 * Audit events are the closed `savesphere.*` list of PD-263 and carry ids and counts only: never a title.
 */

export const HUB_SAVESPHERE_REMINDERS_PATH = `${HUB_SAVESPHERE_PATH}/reminders`;
export const HUB_SAVESPHERE_REMINDERS_RESCHEDULE_PATH = `${HUB_SAVESPHERE_REMINDERS_PATH}/reschedule`;
export const HUB_SAVESPHERE_REMINDERS_SETTINGS_PATH = `${HUB_SAVESPHERE_REMINDERS_PATH}/settings`;
export const saveSphereReminderPath = (id: string): string => `${HUB_SAVESPHERE_REMINDERS_PATH}/${encodeURIComponent(id)}`;

export const SAVESPHERE_REMINDER_KINDS = ['due', 'before', 'custom'] as const;
export const SAVESPHERE_REMINDER_STATES = ['pending', 'fired', 'snoozed', 'dismissed'] as const;
/** Reminders one item carries, derived and custom together (PD-248). */
export const SAVESPHERE_REMINDERS_PER_ITEM_LIMIT = 10;
export const SAVESPHERE_REMINDERS_PAGE_MAX = 200;
export const SAVESPHERE_REMINDERS_PAGE_DEFAULT = 50;
/** A reminder id: the replica entity reference alphabet, 1 to 128 characters (a derived id is `rem:<itemId>:<kind>:<offset>`). */
export const SAVESPHERE_REMINDER_ID_PATTERN = '^[A-Za-z0-9_:-]{1,128}$';
export const SAVESPHERE_REMINDER_OFFSET_MAX_MINUTES = 525_600;

const Id = Type.String({ pattern: SAVESPHERE_ID_PATTERN });
const ReminderId = Type.String({ pattern: SAVESPHERE_REMINDER_ID_PATTERN });
const Instant = Type.String({ minLength: 10, maxLength: 40 });
const Count = Type.Integer({ minimum: 0 });
const strEnum = <T extends string>(values: readonly T[]) => Type.Unsafe<T>({ type: 'string', enum: [...values] });
const ReminderState = strEnum(SAVESPHERE_REMINDER_STATES);

/** One reminder, as it travels in the owner routes and the replica entity answer. `snoozedUntil` is set only while `state` is `snoozed`. */
export const SaveSphereReminder = Type.Object(
  {
    id: ReminderId,
    itemId: Id,
    kind: strEnum(SAVESPHERE_REMINDER_KINDS),
    at: Instant,
    state: ReminderState,
    snoozedUntil: Type.Union([Instant, Type.Null()]),
    updatedAt: Instant,
  },
  { additionalProperties: false },
);
export type SaveSphereReminder = Static<typeof SaveSphereReminder>;

export const SaveSphereReminderParams = Type.Object({ id: ReminderId });

export const SaveSphereRemindersQuery = Type.Object(
  {
    itemId: Type.Optional(Id),
    state: Type.Optional(ReminderState),
    from: Type.Optional(Instant),
    to: Type.Optional(Instant),
    limit: Type.Optional(Type.String({ pattern: '^[0-9]{1,3}$' })),
    cursor: Type.Optional(Type.String({ minLength: 1, maxLength: 2048 })),
  },
  { additionalProperties: false },
);
export type SaveSphereRemindersQuery = Static<typeof SaveSphereRemindersQuery>;

export const SaveSphereRemindersResponse = Type.Object(
  { reminders: Type.Array(SaveSphereReminder, { maxItems: SAVESPHERE_REMINDERS_PAGE_MAX }), nextCursor: Type.Union([Type.String(), Type.Null()]) },
  { additionalProperties: false },
);
export type SaveSphereRemindersResponse = Static<typeof SaveSphereRemindersResponse>;

/** Creates a custom reminder. The optional `id` is the writer-minted id (a replay of the same id changes nothing and answers the stored row). */
export const SaveSphereReminderCreateRequest = Type.Object({ itemId: Id, at: Instant, id: Type.Optional(ReminderId) }, { additionalProperties: false });
export type SaveSphereReminderCreateRequest = Static<typeof SaveSphereReminderCreateRequest>;

/** Changes a reminder: `state` (with `snoozedUntil` for `snoozed`) and, for a custom one, `at`. At least one field. */
export const SaveSphereReminderUpdateRequest = Type.Object(
  { state: Type.Optional(ReminderState), snoozedUntil: Type.Optional(Type.Union([Instant, Type.Null()])), at: Type.Optional(Instant) },
  { additionalProperties: false, minProperties: 1 },
);
export type SaveSphereReminderUpdateRequest = Static<typeof SaveSphereReminderUpdateRequest>;

export const SaveSphereReminderDeleteResponse = Type.Object({ id: ReminderId, deleted: Type.Boolean() }, { additionalProperties: false });
export type SaveSphereReminderDeleteResponse = Static<typeof SaveSphereReminderDeleteResponse>;

export const SaveSphereRemindersRescheduleRequest = Type.Object(
  { kind: strEnum(['time-set', 'zone-changed'] as const), newTz: Type.Optional(SaveSphereTimeZone) },
  { additionalProperties: false },
);
export type SaveSphereRemindersRescheduleRequest = Static<typeof SaveSphereRemindersRescheduleRequest>;

/** Counts only: tasks looked at, rows written (created or moved) and removed. */
export const SaveSphereRemindersRescheduleResponse = Type.Object({ tasks: Count, upserted: Count, removed: Count }, { additionalProperties: false });
export type SaveSphereRemindersRescheduleResponse = Static<typeof SaveSphereRemindersRescheduleResponse>;

const HHMM = '^([01][0-9]|2[0-3]):[0-5][0-9]$';
export const SaveSphereReminderQuietHours = Type.Object({ start: Type.String({ pattern: HHMM }), end: Type.String({ pattern: HHMM }), tz: SaveSphereTimeZone }, { additionalProperties: false });
export type SaveSphereReminderQuietHours = Static<typeof SaveSphereReminderQuietHours>;

export const SaveSphereReminderSettings = Type.Object(
  {
    defaultOffsetsMinutes: Type.Array(Type.Integer({ minimum: 0, maximum: SAVESPHERE_REMINDER_OFFSET_MAX_MINUTES }), { maxItems: SAVESPHERE_REMINDERS_PER_ITEM_LIMIT }),
    quietHours: Type.Union([SaveSphereReminderQuietHours, Type.Null()]),
    ownerTimeZone: SaveSphereTimeZone,
  },
  { additionalProperties: false },
);
export type SaveSphereReminderSettings = Static<typeof SaveSphereReminderSettings>;

/** A partial update: any of the settings; at least one. `quietHours: null` turns quiet hours off. */
export const SaveSphereReminderSettingsUpdate = Type.Object(
  {
    defaultOffsetsMinutes: Type.Optional(Type.Array(Type.Integer({ minimum: 0, maximum: SAVESPHERE_REMINDER_OFFSET_MAX_MINUTES }), { maxItems: SAVESPHERE_REMINDERS_PER_ITEM_LIMIT })),
    quietHours: Type.Optional(Type.Union([SaveSphereReminderQuietHours, Type.Null()])),
    ownerTimeZone: Type.Optional(SaveSphereTimeZone),
  },
  { additionalProperties: false, minProperties: 1 },
);
export type SaveSphereReminderSettingsUpdate = Static<typeof SaveSphereReminderSettingsUpdate>;
