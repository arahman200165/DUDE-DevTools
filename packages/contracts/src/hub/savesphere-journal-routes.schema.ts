import Type, { type Static } from 'typebox';
import { HUB_SAVESPHERE_PATH, SAVESPHERE_ID_PATTERN, SaveSphereItem } from './savesphere-notes.schema.js';

/**
 * The SaveSphere journal routes (32-SS5, Milestone 1017, PD-249): opening (or creating) the entry of a day or an ISO week, the entry dates a calendar month picker dots, and the "On this day" list. A journal entry is
 * an ordinary item of type `journal` whose ID is DETERMINISTIC from the owner, the period and the local date (`journalItemId` of `@dude-devtools/savesphere`), so two offline replicas that both create today's entry
 * produce one item (the Hub treats the second create as an open). Its `date` (the key date: the day, or the Monday of the week) and `period` are the built-in journal properties, written through the ordinary property
 * write path. The body template is the owner-editable one of the `builtin:journal` type row; the Hub creates the item with the empty body every new note gets and hands the template back, and the CLIENT applies it
 * through the document session when the body is still empty (Milestone 1009). The vault has no journal type.
 *
 * Credential, route by route: OWNER only (owner cookie plus CSRF in the browser, owner bearer on desktop), no step-up: opening an entry is neither destructive nor a secret. A device token is 403, an ingest token or
 * anything else 401. None of these routes is in the gating allowlist. A replica opens entries on its own store (the same deterministic id) and syncs them through the feed; it never calls them.
 *
 * - `POST /journal/open`           (200) `{ period, localDate }` returns the existing entry or creates it idempotently. A trashed entry of that day is RESTORED (`restored: true`), never duplicated. `localDate` is the
 *                                  device's local date (any date of the week for a `week`); the response carries the key date. 400 for a malformed or out-of-range date. Audit `savesphere.journal-opened`
 *                                  (item id, period, `created`, `restored`; never the title) and, for a creation, `savesphere.item-created`; a restore writes `savesphere.item-restored`.
 * - `GET  /journal/entries`        `?from=YYYY-MM-DD&to=YYYY-MM-DD` the live entries (day and week) whose key date is in the range, with their ids and dates only (no title, no content): the calendar's dots. A range is at
 *                                  most 400 days. No audit.
 * - `GET  /journal/on-this-day`    `?today=YYYY-MM-DD[&maxYears=n]` the day entries of prior years on today's month and day, most recent year first (a February 29 entry shows on February 28 of a year
 *                                  without one). No audit.
 *
 * Audit events are the closed `savesphere.*` list of PD-263 and carry ids and counts only: never a title.
 */

export const HUB_SAVESPHERE_JOURNAL_PATH = `${HUB_SAVESPHERE_PATH}/journal`;
export const HUB_SAVESPHERE_JOURNAL_OPEN_PATH = `${HUB_SAVESPHERE_JOURNAL_PATH}/open`;
export const HUB_SAVESPHERE_JOURNAL_ENTRIES_PATH = `${HUB_SAVESPHERE_JOURNAL_PATH}/entries`;
export const HUB_SAVESPHERE_JOURNAL_ON_THIS_DAY_PATH = `${HUB_SAVESPHERE_JOURNAL_PATH}/on-this-day`;

export const SAVESPHERE_JOURNAL_PERIODS = ['day', 'week'] as const;
/** The widest calendar range `GET /journal/entries` answers, in days. */
export const SAVESPHERE_JOURNAL_ENTRIES_RANGE_MAX_DAYS = 400;
/** The default and the largest "On this day" look-back, in years. */
export const SAVESPHERE_JOURNAL_ON_THIS_DAY_MAX_YEARS = 50;
/** `YYYY-MM-DD`; the Hub checks that it is a real date in 1970 to 9999. */
export const SAVESPHERE_JOURNAL_LOCAL_DATE_PATTERN = '^[0-9]{4}-[0-9]{2}-[0-9]{2}$';

const Id = Type.String({ pattern: SAVESPHERE_ID_PATTERN });
const LocalDate = Type.String({ pattern: SAVESPHERE_JOURNAL_LOCAL_DATE_PATTERN, minLength: 10, maxLength: 10 });
const Period = Type.Unsafe<(typeof SAVESPHERE_JOURNAL_PERIODS)[number]>({ type: 'string', enum: [...SAVESPHERE_JOURNAL_PERIODS] });

export const SaveSphereJournalOpenRequest = Type.Object({ period: Period, localDate: LocalDate }, { additionalProperties: false });
export type SaveSphereJournalOpenRequest = Static<typeof SaveSphereJournalOpenRequest>;

export const SaveSphereJournalOpenResponse = Type.Object(
  {
    item: SaveSphereItem,
    period: Period,
    /** The key date of the entry: the requested day, or the Monday of the requested week. */
    localDate: LocalDate,
    /** The entry was made by this call. */
    created: Type.Boolean(),
    /** The entry was in the trash and this call restored it. */
    restored: Type.Boolean(),
    /** The effective Markdown body template of the `builtin:journal` type (the owner's, else the built-in one), or null when there is none. The client fills its placeholders and applies it to an empty body. */
    template: Type.Union([Type.String({ maxLength: 20_000 }), Type.Null()]),
  },
  { additionalProperties: false },
);
export type SaveSphereJournalOpenResponse = Static<typeof SaveSphereJournalOpenResponse>;

export const SaveSphereJournalEntriesQuery = Type.Object({ from: LocalDate, to: LocalDate }, { additionalProperties: false });
export type SaveSphereJournalEntriesQuery = Static<typeof SaveSphereJournalEntriesQuery>;

/** One entry the calendar dots: its id, key date and period. No title and no content. */
export const SaveSphereJournalEntry = Type.Object({ id: Id, date: LocalDate, period: Period }, { additionalProperties: false });
export type SaveSphereJournalEntry = Static<typeof SaveSphereJournalEntry>;

export const SaveSphereJournalEntriesResponse = Type.Object({ entries: Type.Array(SaveSphereJournalEntry, { maxItems: 1000 }) }, { additionalProperties: false });
export type SaveSphereJournalEntriesResponse = Static<typeof SaveSphereJournalEntriesResponse>;

export const SaveSphereJournalOnThisDayQuery = Type.Object(
  { today: LocalDate, maxYears: Type.Optional(Type.String({ pattern: '^[0-9]{1,2}$' })) },
  { additionalProperties: false },
);
export type SaveSphereJournalOnThisDayQuery = Static<typeof SaveSphereJournalOnThisDayQuery>;

export const SaveSphereJournalOnThisDayEntry = Type.Object({ id: Id, date: LocalDate, yearsAgo: Type.Integer({ minimum: 1, maximum: SAVESPHERE_JOURNAL_ON_THIS_DAY_MAX_YEARS }) }, { additionalProperties: false });
export type SaveSphereJournalOnThisDayEntry = Static<typeof SaveSphereJournalOnThisDayEntry>;

export const SaveSphereJournalOnThisDayResponse = Type.Object({ entries: Type.Array(SaveSphereJournalOnThisDayEntry, { maxItems: 1000 }) }, { additionalProperties: false });
export type SaveSphereJournalOnThisDayResponse = Static<typeof SaveSphereJournalOnThisDayResponse>;
