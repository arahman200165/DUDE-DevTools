import Type, { type Static } from 'typebox';
import { HUB_SAVESPHERE_PATH, SAVESPHERE_ID_PATTERN } from './savesphere-notes.schema.js';

/**
 * The SaveSphere flashcard routes (32-SS5, Milestone 1018, PD-250): "Make flashcards from this note" (a two-step preview and confirm), the decks with their due counts, the daily review queue, one rating and its undo,
 * "Reset scheduling" (a two-step preview and confirm, itself undoable) and the owner's daily limits. A card is the pair (flashcard item, ordinal); a deck is an ordinary collection with the deck flag.
 *
 * Credential, route by route: OWNER only (owner cookie plus CSRF in the browser, owner bearer on desktop), no step-up. A device token is 403, an ingest token or anything else 401. None of these routes is in the gating
 * allowlist: a replica schedules and rates on its own store and syncs the append-only review log through the change feed (kinds `card-review` and `card-state`); it never calls them. A vault item never has a card (it has
 * no `items` row, so every route answers 404 for its id).
 *
 * - `POST /cards/make/preview`   `{ noteId, deckId }`: plans the cards of a note and CHANGES AND AUDITS NOTHING. Answers the plan (at most 200 cards, the skipped blocks with a closed reason) and a single-use 60-second
 *                                token bound to the session and to the digest of that exact plan. Consequence class `database-write`.
 * - `POST /cards/make/confirm`   `{ noteId, deckId, confirmToken }`: re-plans, spends the token on every attempt and creates the cards only when the digest still matches (409 `stale-plan` otherwise). Idempotent by
 *                                card key: a card already made from that block is skipped. Flags the collection as a deck. Audit `savesphere.cards-created` (counts and ids only, never a card text).
 * - `GET  /decks`                the decks with their total, new, learning and due counts and the size of today's queue. A read.
 * - `GET  /decks/:id/queue`      today's queue of the deck and its sub-collections: learning cards due now, then due reviews, then new cards, under the daily limits (what the owner already did today is subtracted).
 *                                Each card carries its Markdown sides and the interval each rating would give.
 * - `POST /cards/:itemId/:ordinal/review`        `{ id, rating, at?, durationMs? }`: appends one review (idempotent on `id`) and recomputes the card by replaying its log. Audit `savesphere.card-reviewed`.
 * - `POST /cards/:itemId/:ordinal/review/undo`   `{ id }`: appends a compensating undo entry for the card's last live review (never a delete) and recomputes the card. Same audit event.
 * - `POST /cards/reset/preview`  `{ deckId } | { itemId }`: counts of the cards and live reviews a reset would cancel; changes nothing; issues a single-use token. Consequence class `database-write`.
 * - `POST /cards/reset/confirm`  `{ deckId } | { itemId }` and `confirmToken`: appends one undo entry per live review (the log itself is never deleted) so the cards are new again on every replica, and records ONE undoable
 *                                revision. Audit `savesphere.cards-reset`.
 * - `POST /cards/reset/undo`     `{ revisionId }`: re-appends the cancelled reviews as new entries with their original times, so the cards return to the state they had. Refused (409 `stale-plan`) once a card was reviewed since.
 * - `GET  /decks/export`          `?format=apkg|markdown|csv&deckId=` (Milestone 1019): the deck and its sub-collections (every deck without `deckId`) as an Anki package (legacy schema 11 `.apkg`, with media and the review history), a
 *                                Markdown list or a CSV (`front,back,deck,tags`, formula-injection safe). A READ that streams the finished file as an attachment (`Cache-Control: no-store`), 404 for an unknown or trashed deck,
 *                                409 `limit-exceeded` past 50,000 cards. Audit `savesphere.deck-exported` (ids, format and counts only: never a deck name or a card text).
 * - `GET/PUT /cards/settings`    the daily new-card and review limits (defaults 20 and 200). Audit `savesphere.settings-changed`.
 *
 * Audit events are the closed `savesphere.*` list of PD-263 and carry ids and counts only: never a card text, a title or a deck name.
 */

export const HUB_SAVESPHERE_CARDS_PATH = `${HUB_SAVESPHERE_PATH}/cards`;
export const HUB_SAVESPHERE_CARDS_MAKE_PREVIEW_PATH = `${HUB_SAVESPHERE_CARDS_PATH}/make/preview`;
export const HUB_SAVESPHERE_CARDS_MAKE_CONFIRM_PATH = `${HUB_SAVESPHERE_CARDS_PATH}/make/confirm`;
export const HUB_SAVESPHERE_CARDS_RESET_PREVIEW_PATH = `${HUB_SAVESPHERE_CARDS_PATH}/reset/preview`;
export const HUB_SAVESPHERE_CARDS_RESET_CONFIRM_PATH = `${HUB_SAVESPHERE_CARDS_PATH}/reset/confirm`;
export const HUB_SAVESPHERE_CARDS_RESET_UNDO_PATH = `${HUB_SAVESPHERE_CARDS_PATH}/reset/undo`;
export const HUB_SAVESPHERE_CARDS_SETTINGS_PATH = `${HUB_SAVESPHERE_CARDS_PATH}/settings`;
export const HUB_SAVESPHERE_DECKS_PATH = `${HUB_SAVESPHERE_PATH}/decks`;
export const HUB_SAVESPHERE_DECKS_EXPORT_PATH = `${HUB_SAVESPHERE_DECKS_PATH}/export`;
export const saveSphereCardPath = (itemId: string, ordinal: number): string => `${HUB_SAVESPHERE_CARDS_PATH}/${encodeURIComponent(itemId)}/${ordinal}`;
export const saveSphereDeckQueuePath = (deckId: string): string => `${HUB_SAVESPHERE_DECKS_PATH}/${encodeURIComponent(deckId)}/queue`;

/** The confirmation actions and consequence class tags (the vocabulary of `@dude-devtools/domain` `ConsequenceClass`). */
export const SAVESPHERE_CARDS_MAKE_ACTION = 'savesphere.cards-make';
export const SAVESPHERE_CARDS_MAKE_CONSEQUENCE_CLASS = ['database-write'] as const;
export const SAVESPHERE_CARDS_RESET_ACTION = 'savesphere.cards-reset';
export const SAVESPHERE_CARDS_RESET_CONSEQUENCE_CLASS = ['database-write'] as const;

export const SAVESPHERE_CARD_KINDS = ['basic', 'reversed', 'cloze'] as const;
export const SAVESPHERE_CARD_STATES = ['new', 'learning', 'review', 'relearning'] as const;
export const SAVESPHERE_CARD_REVIEW_KINDS = ['review', 'undo'] as const;
/** The cards a note makes at most (the planner's cap), the highest card ordinal (cloze number 99 minus 1) and the reviews one reset may cancel. */
export const SAVESPHERE_CARDS_PLAN_MAX = 200;
export const SAVESPHERE_CARD_ORDINAL_MAX = 98;
export const SAVESPHERE_CARDS_RESET_REVIEWS_MAX = 50_000;
export const SAVESPHERE_SRS_NEW_PER_DAY_MAX = 1000;
export const SAVESPHERE_SRS_REVIEWS_PER_DAY_MAX = 9999;
/** The closed reasons a block of a note made no card (the planner's `PlanSkipReason`). */
export const SAVESPHERE_CARD_SKIP_REASONS = [
  'unclosed-cloze', 'nested-cloze', 'empty-cloze', 'bad-cloze-number', 'too-many-clozes', 'text-too-long', 'side-too-long', 'empty-side', 'question-without-answer', 'answer-without-question', 'card-cap', 'already-exists',
] as const;
/** A review entry id: a writer-minted UUIDv7 in the replica entity reference alphabet (no colon), 1 to 64 characters. */
export const SAVESPHERE_CARD_REVIEW_ID_PATTERN = '^[A-Za-z0-9_-]{1,64}$';

const Id = Type.String({ pattern: SAVESPHERE_ID_PATTERN });
const ReviewId = Type.String({ pattern: SAVESPHERE_CARD_REVIEW_ID_PATTERN });
const Instant = Type.String({ minLength: 10, maxLength: 40 });
const Count = Type.Integer({ minimum: 0 });
const Ordinal = Type.Integer({ minimum: 0, maximum: SAVESPHERE_CARD_ORDINAL_MAX });
const strEnum = <T extends string>(values: readonly T[]) => Type.Unsafe<T>({ type: 'string', enum: [...values] });
const Token = Type.String({ minLength: 1, maxLength: 128 });
const Side = Type.String({ maxLength: 20_000 });

/** The scheduling state of one card (the `CardState` of `@dude-devtools/savesphere-srs`), JSON. */
export const SaveSphereCardScheduling = Type.Object(
  {
    due: Instant,
    stability: Type.Number({ minimum: 0 }),
    difficulty: Type.Number({ minimum: 0 }),
    elapsedDays: Count,
    scheduledDays: Count,
    learningStep: Count,
    reps: Count,
    lapses: Count,
    state: strEnum(SAVESPHERE_CARD_STATES),
    lastReview: Type.Union([Instant, Type.Null()]),
  },
  { additionalProperties: false },
);
export type SaveSphereCardScheduling = Static<typeof SaveSphereCardScheduling>;

/** One card's derived state, as it travels in the replica entity answer (kind `card-state`, id `<itemId>:<ordinal>`). */
export const SaveSphereCardState = Type.Object(
  {
    itemId: Id,
    ordinal: Ordinal,
    cardKey: Type.Union([Type.String({ minLength: 1, maxLength: 64 }), Type.Null()]),
    kind: strEnum(SAVESPHERE_CARD_KINDS),
    due: Instant,
    stability: Type.Number({ minimum: 0 }),
    difficulty: Type.Number({ minimum: 0 }),
    elapsedDays: Count,
    scheduledDays: Count,
    learningStep: Count,
    reps: Count,
    lapses: Count,
    state: strEnum(SAVESPHERE_CARD_STATES),
    lastReview: Type.Union([Instant, Type.Null()]),
    updatedAt: Instant,
    revision: Type.Integer({ minimum: 1 }),
  },
  { additionalProperties: false },
);
export type SaveSphereCardState = Static<typeof SaveSphereCardState>;

/** One row of the append-only review log (kind `card-review`, id the entry id): a `review` (rating 1 to 4) or a compensating `undo` that names the review it cancels. */
export const SaveSphereCardReview = Type.Object(
  {
    id: ReviewId,
    itemId: Id,
    ordinal: Ordinal,
    kind: strEnum(SAVESPHERE_CARD_REVIEW_KINDS),
    rating: Type.Union([Type.Integer({ minimum: 1, maximum: 4 }), Type.Null()]),
    reviewedAt: Instant,
    durationMs: Type.Integer({ minimum: 0, maximum: 86_400_000 }),
    stateBefore: Type.Union([SaveSphereCardScheduling, Type.Null()]),
    targetId: Type.Union([ReviewId, Type.Null()]),
  },
  { additionalProperties: false },
);
export type SaveSphereCardReview = Static<typeof SaveSphereCardReview>;

// ---- Make flashcards -----------------------------------------------------------------------------------------------------------------------------

export const SaveSphereCardsMakeRequest = Type.Object({ noteId: Id, deckId: Id }, { additionalProperties: false });
export type SaveSphereCardsMakeRequest = Static<typeof SaveSphereCardsMakeRequest>;

export const SaveSphereCardsMakeConfirmRequest = Type.Object({ noteId: Id, deckId: Id, confirmToken: Token }, { additionalProperties: false });
export type SaveSphereCardsMakeConfirmRequest = Static<typeof SaveSphereCardsMakeConfirmRequest>;

export const SaveSpherePlannedCard = Type.Object(
  {
    cardKey: Type.String({ minLength: 1, maxLength: 64 }),
    kind: strEnum(SAVESPHERE_CARD_KINDS),
    ordinal: Ordinal,
    front: Side,
    back: Side,
    blockId: Type.String({ minLength: 1, maxLength: 64 }),
  },
  { additionalProperties: false },
);
export type SaveSpherePlannedCard = Static<typeof SaveSpherePlannedCard>;

export const SaveSphereCardsMakePreview = Type.Object(
  {
    confirmToken: Token,
    expiresAt: Instant,
    consequenceClass: Type.Array(Type.String()),
    summary: Type.Object(
      {
        action: Type.String(),
        noteId: Id,
        deckId: Id,
        /** True when confirming turns the collection into a deck (it was a plain collection). */
        deckIsNew: Type.Boolean(),
        /** The flashcard items that confirming creates (a cloze block is one item with one card per number). */
        items: Count,
        cards: Count,
        skipped: Type.Array(Type.Object({ blockId: Type.String({ maxLength: 64 }), reason: strEnum(SAVESPHERE_CARD_SKIP_REASONS) }, { additionalProperties: false }), { maxItems: 500 }),
        limit: Count,
      },
      { additionalProperties: false },
    ),
    cards: Type.Array(SaveSpherePlannedCard, { maxItems: SAVESPHERE_CARDS_PLAN_MAX }),
  },
  { additionalProperties: false },
);
export type SaveSphereCardsMakePreview = Static<typeof SaveSphereCardsMakePreview>;

export const SaveSphereCardsMakeResponse = Type.Object(
  { deckId: Id, noteId: Id, items: Count, cards: Count, skipped: Count, itemIds: Type.Array(Id, { maxItems: SAVESPHERE_CARDS_PLAN_MAX }) },
  { additionalProperties: false },
);
export type SaveSphereCardsMakeResponse = Static<typeof SaveSphereCardsMakeResponse>;

// ---- Decks and the queue -------------------------------------------------------------------------------------------------------------------------

export const SaveSphereDeck = Type.Object(
  {
    id: Id,
    name: Type.String({ minLength: 1, maxLength: 120 }),
    parentId: Type.Union([Id, Type.Null()]),
    /** Every card of the deck and its sub-collections. */
    total: Count,
    new: Count,
    /** Cards in a (re)learning step that are due now. */
    learning: Count,
    /** Review cards due now. */
    due: Count,
    /** What today's queue holds under the daily limits and what was already done today. */
    queue: Count,
  },
  { additionalProperties: false },
);
export type SaveSphereDeck = Static<typeof SaveSphereDeck>;

export const SaveSphereDecksResponse = Type.Object({ decks: Type.Array(SaveSphereDeck, { maxItems: 1000 }) }, { additionalProperties: false });
export type SaveSphereDecksResponse = Static<typeof SaveSphereDecksResponse>;

export const SaveSphereDeckParams = Type.Object({ id: Id });

export const SaveSphereQueueQuery = Type.Object(
  { limit: Type.Optional(Type.String({ pattern: '^[0-9]{1,3}$' })) },
  { additionalProperties: false },
);
export type SaveSphereQueueQuery = Static<typeof SaveSphereQueueQuery>;

export const SaveSphereRatingPreview = Type.Object({ rating: Type.Integer({ minimum: 1, maximum: 4 }), due: Instant, label: Type.String({ maxLength: 16 }) }, { additionalProperties: false });

export const SaveSphereQueueCard = Type.Object(
  {
    itemId: Id,
    ordinal: Ordinal,
    kind: strEnum(SAVESPHERE_CARD_KINDS),
    state: SaveSphereCardScheduling,
    /** The two sides as Markdown text (a cloze card's front shows the deletion as `[…]`, its back the answer in bold). */
    front: Side,
    back: Side,
    /** The interval each rating would schedule, for the four buttons. */
    intervals: Type.Array(SaveSphereRatingPreview, { maxItems: 4 }),
  },
  { additionalProperties: false },
);
export type SaveSphereQueueCard = Static<typeof SaveSphereQueueCard>;

export const SaveSphereQueueResponse = Type.Object(
  {
    deckId: Id,
    now: Instant,
    queue: Type.Array(SaveSphereQueueCard, { maxItems: 500 }),
    counts: Type.Object({ learning: Count, review: Count, new: Count, reviewDeferred: Count, newDeferred: Count }, { additionalProperties: false }),
    /** The daily limits in force and what the owner already did today (new cards started, reviews done), so the screen can show "12 of 20". */
    limits: Type.Object({ newPerDay: Count, reviewsPerDay: Count, doneNew: Count, doneReview: Count }, { additionalProperties: false }),
  },
  { additionalProperties: false },
);
export type SaveSphereQueueResponse = Static<typeof SaveSphereQueueResponse>;

// ---- Rating and its undo -------------------------------------------------------------------------------------------------------------------------

export const SaveSphereCardParams = Type.Object({ itemId: Id, ordinal: Type.String({ pattern: '^[0-9]{1,2}$' }) });

export const SaveSphereCardReviewRequest = Type.Object(
  { id: ReviewId, rating: Type.Integer({ minimum: 1, maximum: 4 }), at: Type.Optional(Instant), durationMs: Type.Optional(Type.Integer({ minimum: 0, maximum: 86_400_000 })) },
  { additionalProperties: false },
);
export type SaveSphereCardReviewRequest = Static<typeof SaveSphereCardReviewRequest>;

export const SaveSphereCardReviewUndoRequest = Type.Object({ id: ReviewId, at: Type.Optional(Instant) }, { additionalProperties: false });
export type SaveSphereCardReviewUndoRequest = Static<typeof SaveSphereCardReviewUndoRequest>;

/** The review entry that was appended (or, for a replayed id, the one that exists) and the card's state after the recompute. `duplicate` is true for a replayed id. */
export const SaveSphereCardReviewResponse = Type.Object({ review: SaveSphereCardReview, card: SaveSphereCardState, duplicate: Type.Boolean() }, { additionalProperties: false });
export type SaveSphereCardReviewResponse = Static<typeof SaveSphereCardReviewResponse>;

// ---- Reset scheduling ----------------------------------------------------------------------------------------------------------------------------

/** A reset names a deck (every card of it and its sub-collections) or one flashcard item (all its cards): exactly one of the two. */
export const SaveSphereCardsResetRequest = Type.Union([
  Type.Object({ deckId: Id }, { additionalProperties: false }),
  Type.Object({ itemId: Id }, { additionalProperties: false }),
]);
export type SaveSphereCardsResetRequest = Static<typeof SaveSphereCardsResetRequest>;

export const SaveSphereCardsResetConfirmRequest = Type.Union([
  Type.Object({ deckId: Id, confirmToken: Token }, { additionalProperties: false }),
  Type.Object({ itemId: Id, confirmToken: Token }, { additionalProperties: false }),
]);
export type SaveSphereCardsResetConfirmRequest = Static<typeof SaveSphereCardsResetConfirmRequest>;

export const SaveSphereCardsResetPreview = Type.Object(
  {
    confirmToken: Token,
    expiresAt: Instant,
    consequenceClass: Type.Array(Type.String()),
    summary: Type.Object(
      {
        action: Type.String(),
        deckId: Type.Union([Id, Type.Null()]),
        itemId: Type.Union([Id, Type.Null()]),
        /** Cards that have at least one live review (the ones that go back to new). */
        cards: Count,
        /** The live reviews the reset cancels (the log itself is kept). */
        reviews: Count,
        limit: Count,
      },
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
);
export type SaveSphereCardsResetPreview = Static<typeof SaveSphereCardsResetPreview>;

export const SaveSphereCardsResetResponse = Type.Object({ cards: Count, reviews: Count, revisionId: Type.String({ minLength: 1, maxLength: 64 }) }, { additionalProperties: false });
export type SaveSphereCardsResetResponse = Static<typeof SaveSphereCardsResetResponse>;

export const SaveSphereCardsResetUndoRequest = Type.Object({ revisionId: Type.String({ minLength: 1, maxLength: 64 }) }, { additionalProperties: false });
export type SaveSphereCardsResetUndoRequest = Static<typeof SaveSphereCardsResetUndoRequest>;

export const SaveSphereCardsResetUndoResponse = Type.Object({ cards: Count, reviews: Count }, { additionalProperties: false });
export type SaveSphereCardsResetUndoResponse = Static<typeof SaveSphereCardsResetUndoResponse>;

// ---- Settings ------------------------------------------------------------------------------------------------------------------------------------

export const SaveSphereSrsSettings = Type.Object(
  { newPerDay: Type.Integer({ minimum: 0, maximum: SAVESPHERE_SRS_NEW_PER_DAY_MAX }), reviewsPerDay: Type.Integer({ minimum: 0, maximum: SAVESPHERE_SRS_REVIEWS_PER_DAY_MAX }) },
  { additionalProperties: false },
);
export type SaveSphereSrsSettings = Static<typeof SaveSphereSrsSettings>;

/** A partial update: either or both; at least one. */
export const SaveSphereSrsSettingsUpdate = Type.Object(
  {
    newPerDay: Type.Optional(Type.Integer({ minimum: 0, maximum: SAVESPHERE_SRS_NEW_PER_DAY_MAX })),
    reviewsPerDay: Type.Optional(Type.Integer({ minimum: 0, maximum: SAVESPHERE_SRS_REVIEWS_PER_DAY_MAX })),
  },
  { additionalProperties: false, minProperties: 1 },
);
export type SaveSphereSrsSettingsUpdate = Static<typeof SaveSphereSrsSettingsUpdate>;

// ---- Deck export (Milestone 1019) ----------------------------------------------------------------------------------------------------------------

export const SAVESPHERE_DECK_EXPORT_FORMATS = ['apkg', 'markdown', 'csv'] as const;
export type SaveSphereDeckExportFormat = (typeof SAVESPHERE_DECK_EXPORT_FORMATS)[number];
/** The most cards one export holds (a larger deck is refused, never truncated). */
export const SAVESPHERE_DECK_EXPORT_CARDS_MAX = 50_000;

/** `GET /decks/export`: the format, and the deck to export (every deck when absent). */
export const SaveSphereDeckExportQuery = Type.Object(
  { format: strEnum(SAVESPHERE_DECK_EXPORT_FORMATS), deckId: Type.Optional(Id) },
  { additionalProperties: false },
);
export type SaveSphereDeckExportQuery = Static<typeof SaveSphereDeckExportQuery>;

/** The bytes of the exported file (the schema documents a stream, which bypasses the serializer). */
export const SaveSphereDeckExportBytes = Type.Unsafe<Uint8Array>({ type: 'string', format: 'binary' });
