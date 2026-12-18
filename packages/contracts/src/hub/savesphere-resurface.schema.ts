import Type, { type Static } from 'typebox';
import { HUB_SAVESPHERE_PATH, SAVESPHERE_ID_PATTERN } from './savesphere-notes.schema.js';

/**
 * Resurfacing (32-SS5, Milestone 1038, PD-259, PD-263, PD-264). The Hub runs the deterministic rule engine of `@dude-devtools/savesphere` over its own data (reminders due, flashcards due, items linked from today's journal or an
 * open task, "on this day", notes not opened for a while) and answers the list; an optional re-rank (`ai.resurface-rank`, only when the owner enabled the task and the vector index is ready) only REORDERS it. Nothing is
 * invented by a model, the vault, the trash, archived and shared items are never candidates, and the owner's dismiss, snooze and never-resurface choices are a field on the item (migration 0038, `resurface` on the item entity).
 *
 * Credential, route by route: OWNER only (owner cookie plus CSRF in the browser, owner bearer on desktop); a device token is 403, anything else 401; none is in the gating allowlist. Every route answers `Cache-Control: no-store`.
 *
 * - `GET    /resurface`               `?mode=home|review`: the candidates (home: the daily caps apply; review: no cap, the whole list), the closed `emptyReasons`, the per-rule counts and whether a re-rank was applied.
 * - `GET    /resurface/settings`      the rule toggles, daily caps and stale days (`savesphere.resurface:*`).
 * - `PUT    /resurface/settings`      a strict partial update; audit `savesphere.settings-changed` (setting names only).
 * - `POST   /items/:id/resurface`     `{ action: 'dismiss' | 'snooze' | 'never', until? }`: audit `savesphere.resurface-updated` (the action only, never a title).
 * - `DELETE /items/:id/resurface`     undo: clears the choice. Audit `savesphere.resurface-updated` with the action `undo`.
 */
export const HUB_SAVESPHERE_RESURFACE_PATH = `${HUB_SAVESPHERE_PATH}/resurface`;
export const HUB_SAVESPHERE_RESURFACE_SETTINGS_PATH = `${HUB_SAVESPHERE_RESURFACE_PATH}/settings`;
export const saveSphereItemResurfacePath = (itemId: string): string => `${HUB_SAVESPHERE_PATH}/items/${encodeURIComponent(itemId)}/resurface`;

export const SAVESPHERE_RESURFACE_RULES = ['reminders', 'cards', 'linked', 'on-this-day', 'stale'] as const;
export const SAVESPHERE_RESURFACE_MODES = ['home', 'review'] as const;
export const SAVESPHERE_RESURFACE_ACTIONS = ['dismiss', 'snooze', 'never'] as const;
export const SAVESPHERE_RESURFACE_EMPTY_REASONS = ['all-rules-off', 'nothing-due', 'all-dismissed', 'no-data'] as const;
/** `off`: the re-rank task is off or paused. `unavailable`: it is on but the vector index is not ready or holds nothing for the recent notes. `applied`: the order was changed by similarity. */
export const SAVESPHERE_RESURFACE_RERANK = ['off', 'unavailable', 'applied'] as const;

const Instant = Type.String({ minLength: 1, maxLength: 40 });
const Id = Type.String({ pattern: SAVESPHERE_ID_PATTERN, maxLength: 64 });
const strEnum = <T extends readonly string[]>(values: T) => Type.Unsafe<T[number]>(Type.String({ enum: [...values] }));
const RuleCount = Type.Object({ matched: Type.Integer({ minimum: 0 }), shown: Type.Integer({ minimum: 0 }), cut: Type.Integer({ minimum: 0 }) }, { additionalProperties: false });

export const SaveSphereResurfaceQuery = Type.Object({ mode: Type.Optional(strEnum(SAVESPHERE_RESURFACE_MODES)) }, { additionalProperties: false });
export type SaveSphereResurfaceQuery = Static<typeof SaveSphereResurfaceQuery>;

export const SaveSphereResurfaceCandidate = Type.Object({
  itemId: Id,
  title: Type.String({ maxLength: 300 }),
  type: Type.String({ maxLength: 32 }),
  rule: strEnum(SAVESPHERE_RESURFACE_RULES),
  /** A fixed sentence about why (counts and ages only). */
  reason: Type.String({ maxLength: 120 }),
  rank: Type.Integer({ minimum: 1 }),
}, { additionalProperties: false });
export type SaveSphereResurfaceCandidate = Static<typeof SaveSphereResurfaceCandidate>;

export const SaveSphereResurfaceResponse = Type.Object({
  mode: strEnum(SAVESPHERE_RESURFACE_MODES),
  candidates: Type.Array(SaveSphereResurfaceCandidate, { maxItems: 5000 }),
  emptyReasons: Type.Array(strEnum(SAVESPHERE_RESURFACE_EMPTY_REASONS), { maxItems: 1 }),
  counts: Type.Object({ reminders: RuleCount, cards: RuleCount, linked: RuleCount, 'on-this-day': RuleCount, stale: RuleCount }, { additionalProperties: false }),
  rerank: strEnum(SAVESPHERE_RESURFACE_RERANK),
  /** The owner's zone the day was read in. */
  timeZone: Type.String({ maxLength: 64 }),
  generatedAt: Instant,
}, { additionalProperties: false });
export type SaveSphereResurfaceResponse = Static<typeof SaveSphereResurfaceResponse>;

const Cap = Type.Integer({ minimum: 0, maximum: 50 });
const Flag = Type.Boolean();
export const SaveSphereResurfaceSettings = Type.Object({
  remindersEnabled: Flag, remindersCap: Cap, cardsEnabled: Flag, cardsCap: Cap, linkedEnabled: Flag, linkedCap: Cap, onThisDayEnabled: Flag, onThisDayCap: Cap, staleEnabled: Flag, staleCap: Cap,
  staleDays: Type.Integer({ minimum: 7, maximum: 3650 }),
}, { additionalProperties: false });
export type SaveSphereResurfaceSettings = Static<typeof SaveSphereResurfaceSettings>;

/** A strict partial update: at least one setting; the Hub refuses the whole call when any value is out of range. */
export const SaveSphereResurfaceSettingsUpdate = Type.Partial(SaveSphereResurfaceSettings, { additionalProperties: false, minProperties: 1 });
export type SaveSphereResurfaceSettingsUpdate = Static<typeof SaveSphereResurfaceSettingsUpdate>;

export const SaveSphereResurfaceItemParams = Type.Object({ id: Id }, { additionalProperties: false });

export const SaveSphereResurfaceActionRequest = Type.Object({
  action: strEnum(SAVESPHERE_RESURFACE_ACTIONS),
  /** `snooze` only: the instant the snooze ends, in the future and at most a year ahead. */
  until: Type.Optional(Instant),
}, { additionalProperties: false });
export type SaveSphereResurfaceActionRequest = Static<typeof SaveSphereResurfaceActionRequest>;

/** The choice now on the item (empty after an undo). */
export const SaveSphereResurfaceActionResponse = Type.Object({
  itemId: Id,
  changed: Type.Boolean(),
  resurface: Type.Object({ dismissedAt: Type.Optional(Instant), snoozedUntil: Type.Optional(Instant), never: Type.Optional(Type.Literal(true)) }, { additionalProperties: false }),
}, { additionalProperties: false });
export type SaveSphereResurfaceActionResponse = Static<typeof SaveSphereResurfaceActionResponse>;
