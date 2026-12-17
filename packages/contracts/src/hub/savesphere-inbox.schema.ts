import Type, { type Static } from 'typebox';
import { SaveSphereBookmark, SAVESPHERE_CAPTURE_CHANNELS } from './savesphere-capture.schema.js';
import { HUB_SAVESPHERE_PATH, SAVESPHERE_ERROR_REASONS, SAVESPHERE_ID_PATTERN, SAVESPHERE_NOTES_ITEM_TYPES, SaveSphereItem } from './savesphere-notes.schema.js';

/**
 * The SaveSphere inbox (32-SS3, Milestone 898, PD-183, PD-199). Credential: the OWNER on every route (owner cookie with CSRF in the browser, owner bearer on desktop); a device token is 403.
 * A device does not call these: a replica triages offline through `item.update` (the inbox fields of `SaveSphereItemPatch`) and lists its own replica, so the routes serve the Hub web and
 * anything else holding an owner credential. Nothing here returns content beyond what the item rows already carry; the audit row `savesphere.inbox-triaged` holds the action and counts only.
 *
 * - `GET  /api/v1/savesphere/inbox`                    the untriaged items, newest first (by when they ENTERED the inbox), with the filters below and keyset paging. Snoozed items are hidden.
 * - `GET  /api/v1/savesphere/inbox/count`              the numbers of the navigation badge and the tabs, and when the next snooze ends.
 * - `POST /api/v1/savesphere/inbox/items/:id/triage`   one action on one item. A refusal is the usual HTTP error (404 `not-found`, 400 `invalid`, 400 `limit-exceeded`, ...).
 * - `POST /api/v1/savesphere/inbox/triage`             the same action on up to 200 items. NOT all-or-nothing: each item is its own transaction and its own answer, so one that fails (it no
 *                                                      longer exists, its notebook is full) never blocks the others. Always 200 once the request itself is valid.
 * - `POST /api/v1/savesphere/inbox/snooze`             `until` hides up to 200 items until then; `until: null` ends a snooze. The same as `triage` with `snooze` or `unsnooze`.
 *
 * The inbox list rule (the same on every replica): an item is listed when `inboxAt` is set, it is not in the trash unless it is a deleted-edit item (PD-159: edited after it was deleted
 * elsewhere, it stays in the trash and waits here for the owner), and it is not snoozed past now (`snoozedUntil` null or not after now). There is no job: a snooze simply stops hiding the item
 * when its time passes (PD-183). The `needs-review` tab lists reason `needs-review` (conflict copies and deleted-edit items), `duplicates` lists reason `duplicate`.
 */
export const HUB_SAVESPHERE_INBOX_PATH = `${HUB_SAVESPHERE_PATH}/inbox`;
export const HUB_SAVESPHERE_INBOX_PATHS = {
  list: HUB_SAVESPHERE_INBOX_PATH,
  count: `${HUB_SAVESPHERE_INBOX_PATH}/count`,
  triage: `${HUB_SAVESPHERE_INBOX_PATH}/triage`,
  snooze: `${HUB_SAVESPHERE_INBOX_PATH}/snooze`,
} as const;
export const saveSphereInboxItemTriagePath = (id: string): string => `${HUB_SAVESPHERE_INBOX_PATH}/items/${encodeURIComponent(id)}/triage`;

/** The most items one bulk triage or snooze names. */
export const SAVESPHERE_INBOX_BULK_MAX = 200;
export const SAVESPHERE_INBOX_PAGE_DEFAULT = 50;
export const SAVESPHERE_INBOX_PAGE_MAX = 200;
/** The most tags one `tag` action adds, and the farthest a snooze may reach (a year). */
export const SAVESPHERE_INBOX_TAGS_MAX = 20;
export const SAVESPHERE_INBOX_SNOOZE_MAX_DAYS = 366;

/** The inbox tabs (PD-183): everything, the `needs-review` reason, the `duplicate` reason. */
export const SAVESPHERE_INBOX_TABS = ['all', 'needs-review', 'duplicates'] as const;
export type SaveSphereInboxTab = (typeof SAVESPHERE_INBOX_TABS)[number];
/** `hide` (the default) leaves out snoozed items, `show` lists them with the rest, `only` lists just the snoozed ones. */
export const SAVESPHERE_INBOX_SNOOZE_FILTERS = ['hide', 'show', 'only'] as const;
export type SaveSphereInboxSnoozeFilter = (typeof SAVESPHERE_INBOX_SNOOZE_FILTERS)[number];

/**
 * What a triage does. The five that LEAVE the inbox are `INBOX_TRIAGE_ACTIONS` of `@dude-devtools/savesphere` (`file` into `collectionId`, `tag` with `tags`, `archive`, `trash`, `done`); leaving also
 * resolves the review flag (a conflict copy or deleted-edit item stops being "needs review" once the owner has dealt with it). `snooze` (needs `until`) and `unsnooze` keep the item in the inbox;
 * `return` puts a triaged item back with reason `capture` (a trashed item cannot return).
 */
export const SAVESPHERE_INBOX_LEAVE_ACTIONS = ['file', 'tag', 'archive', 'trash', 'done'] as const;
export const SAVESPHERE_INBOX_TRIAGE_ACTIONS = ['file', 'tag', 'archive', 'trash', 'done', 'snooze', 'unsnooze', 'return'] as const;
export type SaveSphereInboxTriageAction = (typeof SAVESPHERE_INBOX_TRIAGE_ACTIONS)[number];
/** How one item of a triage ended: `applied`, `unchanged` (already in that state, or not in the inbox for a snooze) or `failed` (with a `reason`). */
export const SAVESPHERE_INBOX_RESULT_STATUSES = ['applied', 'unchanged', 'failed'] as const;

const strEnum = <T extends string>(values: readonly T[]) => Type.Unsafe<T>({ type: 'string', enum: [...values] });
const Id = Type.String({ pattern: SAVESPHERE_ID_PATTERN });
const Instant = Type.String({ minLength: 1, maxLength: 40 });
const NullableInstant = Type.Union([Instant, Type.Null()]);
const Limit = Type.String({ pattern: '^[1-9][0-9]{0,3}$' });
const Cursor = Type.String({ minLength: 1, maxLength: 512 });
const ItemIds = Type.Array(Id, { minItems: 1, maxItems: SAVESPHERE_INBOX_BULK_MAX, uniqueItems: true });

/** The query string of the inbox list (everything optional; every value is a string on the wire). `from` is inclusive and `to` exclusive, on when the item ENTERED the inbox. */
export const SaveSphereInboxListQuery = Type.Object(
  {
    tab: Type.Optional(strEnum(SAVESPHERE_INBOX_TABS)),
    type: Type.Optional(strEnum(SAVESPHERE_NOTES_ITEM_TYPES)),
    /** The channel that CAPTURED the item (`SAVESPHERE_CAPTURE_CHANNELS`); items with no capture (a conflict copy) have none and never match. */
    channel: Type.Optional(strEnum(SAVESPHERE_CAPTURE_CHANNELS)),
    from: Type.Optional(Instant),
    to: Type.Optional(Instant),
    snoozed: Type.Optional(strEnum(SAVESPHERE_INBOX_SNOOZE_FILTERS)),
    limit: Type.Optional(Limit),
    cursor: Type.Optional(Cursor),
  },
  { additionalProperties: false },
);
export type SaveSphereInboxListQuery = Static<typeof SaveSphereInboxListQuery>;

/** The typed form of the list query a client passes (the client turns it into the string form). */
export interface SaveSphereInboxListOptions {
  tab?: SaveSphereInboxTab;
  type?: (typeof SAVESPHERE_NOTES_ITEM_TYPES)[number];
  channel?: (typeof SAVESPHERE_CAPTURE_CHANNELS)[number];
  from?: string;
  to?: string;
  snoozed?: SaveSphereInboxSnoozeFilter;
  limit?: number;
  cursor?: string;
}

/**
 * One inbox row: the item (with its inbox fields), the channel that captured it, how often the same thing was captured again after it (the duplicate badge of PD-185: `seenAgainCount` and the
 * latest `lastSeenAt`) and, for a bookmark, its URL fields. The newest `inboxAt` first.
 */
export const SaveSphereInboxEntry = Type.Object({
  item: SaveSphereItem,
  channel: Type.Union([strEnum(SAVESPHERE_CAPTURE_CHANNELS), Type.Null()]),
  seenAgainCount: Type.Integer({ minimum: 0 }),
  lastSeenAt: NullableInstant,
  bookmark: Type.Union([SaveSphereBookmark, Type.Null()]),
  /** The open AI organization suggestions waiting for this item (Milestone 1032, PD-257): the number of suggested fields, for a badge. Omitted when there is none; never any suggestion text (read `GET /items/:id/proposal`). */
  suggestionCount: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
}, { additionalProperties: false });
export type SaveSphereInboxEntry = Static<typeof SaveSphereInboxEntry>;

export const SaveSphereInboxListResponse = Type.Object({
  entries: Type.Array(SaveSphereInboxEntry),
  nextCursor: Type.Union([Type.String(), Type.Null()]),
}, { additionalProperties: false });
export type SaveSphereInboxListResponse = Static<typeof SaveSphereInboxListResponse>;

/**
 * The counts of the badge and the tabs, all of items SHOWN now (not snoozed): `total` is the badge and `all` tab, `needsReview` and `duplicates` the other tabs. `snoozed` is how many are hidden by a
 * snooze, and `nextWakeAt` the earliest `snoozedUntil` still in the future (null when none), so a client knows when to ask again.
 */
export const SaveSphereInboxCount = Type.Object({
  total: Type.Integer({ minimum: 0 }),
  needsReview: Type.Integer({ minimum: 0 }),
  duplicates: Type.Integer({ minimum: 0 }),
  snoozed: Type.Integer({ minimum: 0 }),
  nextWakeAt: NullableInstant,
}, { additionalProperties: false });
export type SaveSphereInboxCount = Static<typeof SaveSphereInboxCount>;

const TriageFields = {
  action: strEnum(SAVESPHERE_INBOX_TRIAGE_ACTIONS),
  /** `file`: the notebook or collection to add the item to (it may not be in the trash). */
  collectionId: Type.Optional(Id),
  /** `tag`: the tag names to add (created on first use). */
  tags: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { minItems: 1, maxItems: SAVESPHERE_INBOX_TAGS_MAX })),
  /** `snooze`: when the item comes back (ISO-8601 UTC, in the future, at most a year away). */
  until: Type.Optional(Instant),
};

export const SaveSphereInboxTriageRequest = Type.Object(TriageFields, { additionalProperties: false });
export type SaveSphereInboxTriageRequest = Static<typeof SaveSphereInboxTriageRequest>;

export const SaveSphereInboxBulkTriageRequest = Type.Object({ itemIds: ItemIds, ...TriageFields }, { additionalProperties: false });
export type SaveSphereInboxBulkTriageRequest = Static<typeof SaveSphereInboxBulkTriageRequest>;

/** `until` is a string to snooze and null to end the snooze. */
export const SaveSphereInboxSnoozeRequest = Type.Object({ itemIds: ItemIds, until: NullableInstant }, { additionalProperties: false });
export type SaveSphereInboxSnoozeRequest = Static<typeof SaveSphereInboxSnoozeRequest>;

/** The answer of the single-item route: the item as it is now. */
export const SaveSphereInboxTriageResponse = Type.Object({
  status: strEnum(['applied', 'unchanged'] as const),
  item: SaveSphereItem,
}, { additionalProperties: false });
export type SaveSphereInboxTriageResponse = Static<typeof SaveSphereInboxTriageResponse>;

export const SaveSphereInboxTriageResult = Type.Object({
  itemId: Id,
  status: strEnum(SAVESPHERE_INBOX_RESULT_STATUSES),
  /** Only with `failed`: the SaveSphere reason (`not-found`, `invalid`, `limit-exceeded`, `type-immutable`, ...). Never a message. */
  reason: Type.Optional(strEnum(SAVESPHERE_ERROR_REASONS)),
}, { additionalProperties: false });
export type SaveSphereInboxTriageResult = Static<typeof SaveSphereInboxTriageResult>;

export const SaveSphereInboxBulkResponse = Type.Object({
  action: strEnum(SAVESPHERE_INBOX_TRIAGE_ACTIONS),
  results: Type.Array(SaveSphereInboxTriageResult),
  applied: Type.Integer({ minimum: 0 }),
  unchanged: Type.Integer({ minimum: 0 }),
  failed: Type.Integer({ minimum: 0 }),
}, { additionalProperties: false });
export type SaveSphereInboxBulkResponse = Static<typeof SaveSphereInboxBulkResponse>;
