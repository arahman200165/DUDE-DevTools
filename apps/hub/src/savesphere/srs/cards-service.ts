import * as Y from 'yjs';
import { cardReviewCodec } from '@dude-devtools/persistence';
import { dueInstantOf } from '@dude-devtools/savesphere';
import { createNoteDoc, extractPassages, noteStateToMarkdown } from '@dude-devtools/savesphere-doc';
import {
  createScheduler, filterNewCards, hash128, parseCards, planDigest, planFlashcards, replayCardState, selectDueCards, undoLastReview,
} from '@dude-devtools/savesphere-srs';
import type { CardKind, CardState, CardStateName, FlashcardPlan, LogEntry, PlannedCard, QueueCard, Scheduler, UndoLogEntry } from '@dude-devtools/savesphere-srs';
import {
  SAVESPHERE_CARDS_RESET_REVIEWS_MAX, SAVESPHERE_CARD_REVIEW_ID_PATTERN,
} from '@dude-devtools/contracts/hub';
import type {
  SaveSphereCardReview, SaveSphereCardScheduling, SaveSphereCardState, SaveSphereDeck, SaveSphereQueueCard, SaveSphereSrsSettings,
} from '@dude-devtools/contracts/hub';
import { appendFeed } from '../change-feed.js';
import { buildCaptureBody, titleFromText } from '../capture/capture-body.js';
import type { CollectionsService } from '../collections-service.js';
import { SaveSphereError, auditEvent, commit, deviceIdOf, iso } from '../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../context.js';
import type { DocStore } from '../docs/doc-store.js';
import type { ItemsService } from '../items-service.js';
import { ownerTitleOf } from '../links-service.js';
import type { LinksService } from '../links-service.js';
import { DERIVED_ORDINAL_BASE } from '../processing/derived-passages.js';
import { readReminderSettings } from '../structure/reminder-settings.js';
import type { ItemPropertiesService } from '../structure/item-properties-service.js';
import { loadStructureRevision, markStructureRevisionUndone, recordStructureRevision } from '../structure/revisions.js';
import { sha256Hex } from '../structure/store.js';
import { readSrsSettings, writeSrsSettings } from './srs-settings.js';

/**
 * Flashcards on the Hub (32-SS5, Milestone 1018, PD-250). A card is the pair (flashcard item, ordinal); `card_reviews` is the APPEND-ONLY log and the source of truth, `card_state` the DERIVED scheduling state that
 * `recompute` rebuilds by replaying the card's log with the portable `@dude-devtools/savesphere-srs` scheduler (FSRS-6, no fuzz, no clock), so two replicas that hold the same log hold the same state. Every write is one
 * transaction with its change feed rows (`card-review`, `card-state`) and its closed `savesphere.*` audit row (ids and counts only; never a card text, a title or a deck name).
 *
 * MAKE FLASHCARDS is two steps (consequence class `database-write`): `planMake` reads the note's passages (`doc_blocks`, the body's text blocks), plans the cards with the pure planner and answers the plan, its digest and
 * nothing else changes; the route issues the single-use 60-second token over that digest. `applyMake` re-plans in ONE transaction, refuses a digest that moved (`stale-plan`), creates one `flashcard` item per basic card
 * and one per cloze block (a cloze block is ONE item with a card per cloze number: its Front section holds the block's own text), with the `card_kind` property, the deck as a collection membership, a `source` link back
 * to the note (to the block) and a `new` `card_state` row per card keyed by the planner's deterministic card key (a unique index, so a re-run never duplicates), and flags the collection as a deck. A vault item has no
 * `items` row, so it is `not-found` and never produces a card.
 *
 * REVIEWING: `queue` builds the day's queue (learning cards due now, then due reviews, then new cards, under the owner's daily limits less what was already done today in that deck), `rate` appends one review (idempotent on
 * its id), `undoLast` appends a COMPENSATING undo entry (never a delete). `appendReviews` is the replica ingest: the union of logs by id, then a deterministic recompute of the cards it touched.
 *
 * RESET SCHEDULING is two steps (`database-write`): `planReset` counts what a reset cancels and answers a digest; `applyReset` appends one undo entry per live review, so the cards are `new` again on every replica while the
 * log keeps every review, and records ONE `cards-reset` revision; `undoReset` re-appends the cancelled reviews as new entries with their original times. The undo rows and the re-appended rows carry deterministic ids
 * derived from the revision id, so the revision finds exactly its own rows.
 *
 * The day of the daily limits starts at local midnight in the owner's time zone (the reminder settings' zone); there is no rollover hour.
 */

export const cardIdOf = (itemId: string, ordinal: number): string => `${itemId}:${ordinal}`;

const REVIEW_ID_RE = new RegExp(SAVESPHERE_CARD_REVIEW_ID_PATTERN);
const REPLICA_BATCH_MAX = 500;
const FUTURE_SLACK_MS = 86_400_000;
const QUEUE_LIMIT_DEFAULT = 100;
const QUEUE_LIMIT_MAX = 500;
const CANDIDATE_MAX = 5000;
const FLASHCARD_KIND_PROPERTY = 'builtin:flashcard:card_kind';
const RESET_UNDO_PREFIX = 'rst-';
const RESET_RESTORE_PREFIX = 'rbk-';

interface CardRow {
  item_id: string; ordinal: number; card_key: string | null; kind: string; due: string; stability: number; difficulty: number; elapsed_days: number; scheduled_days: number;
  learning_step: number; reps: number; lapses: number; state: string; last_review: string | null; updated_at: string; revision: number;
}
const CARD_COLUMNS = 'item_id, ordinal, card_key, kind, due, stability, difficulty, elapsed_days, scheduled_days, learning_step, reps, lapses, state, last_review, updated_at, revision';

interface ReviewRow {
  id: string; item_id: string; ordinal: number; kind: string; rating: number | null; reviewed_at: string; duration_ms: number; state_before: string | null; target_id: string | null;
}
const REVIEW_COLUMNS = 'id, item_id, ordinal, kind, rating, reviewed_at, duration_ms, state_before, target_id';

const toState = (row: CardRow): CardState => ({
  due: row.due, stability: row.stability, difficulty: row.difficulty, elapsedDays: row.elapsed_days, scheduledDays: row.scheduled_days, learningStep: row.learning_step, reps: row.reps, lapses: row.lapses,
  state: row.state as CardStateName, ...(row.last_review === null ? {} : { lastReview: row.last_review }),
});
const toScheduling = (state: CardState): SaveSphereCardScheduling => ({
  due: state.due, stability: state.stability, difficulty: state.difficulty, elapsedDays: state.elapsedDays, scheduledDays: state.scheduledDays, learningStep: state.learningStep, reps: state.reps, lapses: state.lapses,
  state: state.state, lastReview: state.lastReview ?? null,
});
const fromScheduling = (value: SaveSphereCardScheduling): CardState => ({
  due: value.due, stability: value.stability, difficulty: value.difficulty, elapsedDays: value.elapsedDays, scheduledDays: value.scheduledDays, learningStep: value.learningStep, reps: value.reps, lapses: value.lapses,
  state: value.state, ...(value.lastReview === null ? {} : { lastReview: value.lastReview }),
});
export const toCardRecord = (row: CardRow): SaveSphereCardState => ({
  itemId: row.item_id, ordinal: row.ordinal, cardKey: row.card_key, kind: row.kind as SaveSphereCardState['kind'], ...toScheduling(toState(row)), updatedAt: row.updated_at, revision: row.revision,
});
const parseScheduling = (text: string | null): SaveSphereCardScheduling | null => {
  if (text === null) return null;
  try { return JSON.parse(text) as SaveSphereCardScheduling; } catch { return null; }
};
export const toReviewRecord = (row: ReviewRow): SaveSphereCardReview => ({
  id: row.id, itemId: row.item_id, ordinal: row.ordinal, kind: row.kind as SaveSphereCardReview['kind'], rating: row.rating, reviewedAt: row.reviewed_at, durationMs: row.duration_ms,
  stateBefore: parseScheduling(row.state_before), targetId: row.target_id,
});
const sameState = (row: CardRow, state: CardState): boolean => (
  row.due === state.due && row.stability === state.stability && row.difficulty === state.difficulty && row.elapsed_days === state.elapsedDays && row.scheduled_days === state.scheduledDays
  && row.learning_step === state.learningStep && row.reps === state.reps && row.lapses === state.lapses && row.state === state.state && (row.last_review ?? null) === (state.lastReview ?? null)
);

/** Heading lines in card text would break the Front and Back sections: escape the marker. */
const guardHeadings = (text: string): string => text.split('\n').map((line) => (/^ {0,3}#{1,6}[ \t]/.test(line) ? `\\${line}` : line)).join('\n');
const isoOrNull = (text: string): string | null => { const ms = Date.parse(text); return Number.isNaN(ms) ? null : new Date(ms).toISOString(); };

export interface MakePlan {
  /** SHA-256 of the exact plan (the planner's digest and the deck). */
  digest: string;
  noteId: string;
  deckId: string;
  /** True when confirming turns the collection into a deck. */
  deckIsNew: boolean;
  /** The plan after the cards that already exist were dropped. */
  plan: FlashcardPlan;
  /** The flashcard items confirming creates. */
  items: number;
}

export interface MakeResult { deckId: string; noteId: string; items: number; cards: number; skipped: number; itemIds: string[] }
export interface QueueResult {
  deckId: string;
  now: string;
  queue: SaveSphereQueueCard[];
  counts: { learning: number; review: number; new: number; reviewDeferred: number; newDeferred: number };
  limits: { newPerDay: number; reviewsPerDay: number; doneNew: number; doneReview: number };
}
export interface RateInput { id: string; at?: string; durationMs?: number }
export interface UndoInput { id: string; at?: string }
export interface ReviewOutcome { review: SaveSphereCardReview; card: SaveSphereCardState; duplicate: boolean }
export interface AppendResult { appended: number; duplicates: number; cards: number; rejected: Array<{ id: string; reason: 'invalid' | 'unknown-card' | 'conflict' | 'future' }> }
export type ResetTarget = { deckId: string } | { itemId: string };

/** One flashcard item an importer makes (Milestone 1019): its Front/Back Markdown body, tags, deck and the card ordinals it holds. `keyBase` is the source's stable id: the card keys derive from it, so a re-import never duplicates. */
export interface ImportedCardItemInput { deckId: string; title: string; kind: CardKind; body: string; tags: readonly string[]; ordinals: readonly number[]; keyBase: string }
/** One imported review: the card, the instant and the rating (the id is deterministic, minted by the importer). */
export interface ImportedReviewInput { id: string; itemId: string; ordinal: number; rating: 1 | 2 | 3 | 4; at: string; durationMs: number; stateBefore: CardState }
export interface ImportedReviewsResult { appended: number; duplicates: number; skipped: number }

/** The deterministic card key of an imported card (at most 64 characters, so it fits the unique index of `card_state`). */
export const importedCardKey = (keyBase: string, ordinal: number): string => `imp-${hash128(`${keyBase}|${ordinal}`)}`;
export interface ResetPlan { digest: string; target: ResetTarget; cards: number; reviews: number }
export interface ResetResult { cards: number; reviews: number; revisionId: string }

export interface CardsService {
  /** Step one of "Make flashcards from this note": reads the note's passages and plans; writes nothing. */
  planMake(noteId: string, deckId: string): MakePlan;
  /** Step two: re-plans, refuses a moved digest (`stale-plan`), creates the cards. One transaction, one audit row. */
  applyMake(noteId: string, deckId: string, digest: string, actor: SaveSphereActor): MakeResult;
  listDecks(options?: { now?: number }): SaveSphereDeck[];
  queue(deckId: string, options?: { now?: number; limit?: number; newLimit?: number; reviewLimit?: number }): QueueResult;
  card(itemId: string, ordinal: number): SaveSphereCardState | undefined;
  rate(itemId: string, ordinal: number, rating: number, input: RateInput, actor: SaveSphereActor): ReviewOutcome;
  /** Cancels the card's last live review with a compensating entry. `not-found` when the card has none. */
  undoLast(itemId: string, ordinal: number, input: UndoInput, actor: SaveSphereActor): ReviewOutcome;
  /** The replica ingest: the union of the entries into the log (idempotent by id, a differing entry under a known id is rejected) and a deterministic recompute of every card they touched. */
  appendReviews(entries: readonly unknown[], actor: SaveSphereActor): AppendResult;
  planReset(target: ResetTarget): ResetPlan;
  applyReset(target: ResetTarget, digest: string, actor: SaveSphereActor): ResetResult;
  undoReset(revisionId: string, actor: SaveSphereActor): { cards: number; reviews: number };
  settings(): SaveSphereSrsSettings;
  updateSettings(input: unknown, actor: SaveSphereActor): SaveSphereSrsSettings;
  /**
   * The importer's surface (Milestone 1019, PD-250). All of these write inside the CALLER's transaction (the import commit's batch, each item in its own savepoint) and audit nothing themselves: the import run audits
   * its own counts. `importCardItem` creates one flashcard item with a new `card_state` row per ordinal (`card_key` from `keyBase`, a unique index); `addImportedCards` adds the ordinals an existing item lacks;
   * `markDeck` flags a collection as a deck; `importReviews` appends reviews to the log (idempotent by id AND by card, instant and rating, so a package exported again still never duplicates a review) without
   * recomputing; `recomputeCard` replays one card's log and stores the state (true when it changed).
   */
  importCardItem(input: ImportedCardItemInput, actor: SaveSphereActor): { itemId: string };
  addImportedCards(itemId: string, kind: CardKind, keyBase: string, ordinals: readonly number[], actor: SaveSphereActor): number;
  markDeck(collectionId: string, actor: SaveSphereActor): boolean;
  importReviews(entries: readonly ImportedReviewInput[], actor: SaveSphereActor): ImportedReviewsResult;
  recomputeCard(itemId: string, ordinal: number, actor: SaveSphereActor): boolean;
}

export interface CardsServiceDeps {
  items: ItemsService;
  collections: CollectionsService;
  links: LinksService;
  itemProperties: ItemPropertiesService;
  docs: Pick<DocStore, 'importUpdates' | 'getState' | 'materializer' | 'flushEvents'>;
  scheduler?: Scheduler;
}

/** `[?]` placeholders for a JSON list in `IN (SELECT value FROM json_each(?))`. */
const SCOPE_OF_DECK = `(WITH RECURSIVE sub(id) AS (
  SELECT id FROM collections WHERE id = ? AND trashed_at IS NULL
  UNION ALL SELECT c.id FROM collections c JOIN sub ON c.parent_id = sub.id WHERE c.trashed_at IS NULL)
  SELECT m.item_id FROM collection_members m WHERE m.collection_id IN (SELECT id FROM sub))`;

export function createCardsService(ctx: SaveSphereContext, deps: CardsServiceDeps): CardsService {
  const { db } = ctx;
  const scheduler = deps.scheduler ?? createScheduler();

  // ---- Rows ---------------------------------------------------------------------------------------------------------------------------------------

  const cardRow = (itemId: string, ordinal: number): CardRow | undefined => db.prepare(`SELECT ${CARD_COLUMNS} FROM card_state WHERE item_id = ? AND ordinal = ?`).get(itemId, ordinal) as CardRow | undefined;
  const reviewRow = (id: string): ReviewRow | undefined => db.prepare(`SELECT ${REVIEW_COLUMNS} FROM card_reviews WHERE id = ?`).get(id) as ReviewRow | undefined;
  const createdAtOf = (itemId: string): string => (db.prepare('SELECT created_at FROM items WHERE id = ?').get(itemId) as { created_at: string } | undefined)?.created_at ?? iso(ctx.now());

  function requireLiveCard(itemId: string, ordinal: number): CardRow {
    if (!Number.isInteger(ordinal) || ordinal < 0 || ordinal > 98) throw new SaveSphereError('invalid', 'The card ordinal is not valid.');
    const row = db.prepare(`SELECT ${CARD_COLUMNS.split(', ').map((c) => `s.${c}`).join(', ')} FROM card_state s JOIN items i ON i.id = s.item_id WHERE s.item_id = ? AND s.ordinal = ? AND i.trashed_at IS NULL`)
      .get(itemId, ordinal) as CardRow | undefined;
    if (row === undefined) throw new SaveSphereError('not-found', 'That card does not exist.');
    return row;
  }

  function insertCard(itemId: string, ordinal: number, key: string | null, kind: CardKind, state: CardState, at: number, deviceId: string | null): void {
    db.prepare(
      `INSERT INTO card_state(item_id, ordinal, card_key, kind, due, stability, difficulty, elapsed_days, scheduled_days, learning_step, reps, lapses, state, last_review, updated_at, revision)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
    ).run(itemId, ordinal, key, kind, state.due, state.stability, state.difficulty, state.elapsedDays, state.scheduledDays, state.learningStep, state.reps, state.lapses, state.state, state.lastReview ?? null, iso(at));
    appendFeed(db, { kind: 'card-state', id: cardIdOf(itemId, ordinal), op: 'upsert', revision: 1, at, deviceId });
  }

  function insertReview(entry: { id: string; itemId: string; ordinal: number; kind: 'review' | 'undo'; rating: number | null; reviewedAt: string; durationMs: number; stateBefore: SaveSphereCardScheduling | null; targetId: string | null }, at: number, deviceId: string | null): void {
    db.prepare(
      'INSERT INTO card_reviews(id, item_id, ordinal, kind, rating, reviewed_at, duration_ms, state_before, target_id, revision, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)',
    ).run(entry.id, entry.itemId, entry.ordinal, entry.kind, entry.rating, entry.reviewedAt, entry.durationMs, entry.stateBefore === null ? null : JSON.stringify(entry.stateBefore), entry.targetId, iso(at));
    appendFeed(db, { kind: 'card-review', id: entry.id, op: 'upsert', revision: 1, at, deviceId });
  }

  /** The card's whole log as portable entries, in the total order. */
  function loadLog(itemId: string, ordinal: number): LogEntry[] {
    const rows = db.prepare(`SELECT ${REVIEW_COLUMNS} FROM card_reviews WHERE item_id = ? AND ordinal = ? ORDER BY reviewed_at, id`).all(itemId, ordinal) as unknown as ReviewRow[];
    const cardId = cardIdOf(itemId, ordinal);
    const placeholder = scheduler.newCardState(createdAtOf(itemId));
    return rows.map((row): LogEntry => row.kind === 'undo'
      ? { id: row.id, cardId, kind: 'undo', targetId: row.target_id as string, at: row.reviewed_at }
      : { id: row.id, cardId, kind: 'review', rating: row.rating as 1 | 2 | 3 | 4, at: row.reviewed_at, durationMs: row.duration_ms, stateBefore: (() => { const before = parseScheduling(row.state_before); return before === null ? placeholder : fromScheduling(before); })() });
  }

  /** Replays the card's log and stores the state when it changed (a revision step and a `card-state` feed row). Runs inside the caller's transaction. */
  function recompute(itemId: string, ordinal: number, at: number, deviceId: string | null): CardRow {
    const row = cardRow(itemId, ordinal);
    if (row === undefined) throw new SaveSphereError('not-found', 'That card does not exist.');
    const state = replayCardState(cardIdOf(itemId, ordinal), loadLog(itemId, ordinal), { now: createdAtOf(itemId), scheduler });
    if (sameState(row, state)) return row;
    const revision = row.revision + 1;
    db.prepare(
      `UPDATE card_state SET due = ?, stability = ?, difficulty = ?, elapsed_days = ?, scheduled_days = ?, learning_step = ?, reps = ?, lapses = ?, state = ?, last_review = ?, updated_at = ?, revision = ?
        WHERE item_id = ? AND ordinal = ?`,
    ).run(state.due, state.stability, state.difficulty, state.elapsedDays, state.scheduledDays, state.learningStep, state.reps, state.lapses, state.state, state.lastReview ?? null, iso(at), revision, itemId, ordinal);
    appendFeed(db, { kind: 'card-state', id: cardIdOf(itemId, ordinal), op: 'upsert', revision, at, deviceId });
    return cardRow(itemId, ordinal) as CardRow;
  }

  // ---- Import (Milestone 1019) --------------------------------------------------------------------------------------------------------------------

  function markDeck(collectionId: string, actor: SaveSphereActor): boolean {
    const row = db.prepare('SELECT is_deck, revision, trashed_at FROM collections WHERE id = ?').get(collectionId) as { is_deck: number; revision: number; trashed_at: string | null } | undefined;
    if (row === undefined || row.trashed_at !== null) throw new SaveSphereError('not-found', 'That collection does not exist.');
    if (row.is_deck === 1) return false;
    const at = ctx.now();
    db.prepare('UPDATE collections SET is_deck = 1, revision = ?, updated_at = ? WHERE id = ?').run(row.revision + 1, iso(at), collectionId);
    appendFeed(db, { kind: 'collection', id: collectionId, op: 'upsert', revision: row.revision + 1, at, deviceId: deviceIdOf(actor) });
    return true;
  }

  function importCardItem(input: ImportedCardItemInput, actor: SaveSphereActor): { itemId: string } {
    const at = ctx.now();
    const deviceId = deviceIdOf(actor);
    const item = deps.items.create({ type: 'flashcard', typeId: 'builtin:flashcard', title: input.title.trim() === '' ? 'Flashcard' : input.title, tags: [...input.tags], collectionIds: [input.deckId] }, actor);
    deps.itemProperties.write(item.id, [{ propertyId: FLASHCARD_KIND_PROPERTY, value: input.kind, basedOnRevision: 0 }], actor);
    const built = buildCaptureBody({ text: input.body });
    if (built !== null) deps.docs.importUpdates(item.id, built.updates, at);
    deps.docs.materializer.run(item.id);
    const base = scheduler.newCardState(createdAtOf(item.id));
    for (const ordinal of input.ordinals) insertCard(item.id, ordinal, importedCardKey(input.keyBase, ordinal), input.kind, base, at, deviceId);
    return { itemId: item.id };
  }

  function addImportedCards(itemId: string, kind: CardKind, keyBase: string, ordinals: readonly number[], actor: SaveSphereActor): number {
    const at = ctx.now();
    const deviceId = deviceIdOf(actor);
    const base = scheduler.newCardState(createdAtOf(itemId));
    let added = 0;
    for (const ordinal of ordinals) {
      if (cardRow(itemId, ordinal) !== undefined) continue;
      insertCard(itemId, ordinal, importedCardKey(keyBase, ordinal), kind, base, at, deviceId);
      added += 1;
    }
    return added;
  }

  function importReviews(entries: readonly ImportedReviewInput[], actor: SaveSphereActor): ImportedReviewsResult {
    const at = ctx.now();
    const deviceId = deviceIdOf(actor);
    const result: ImportedReviewsResult = { appended: 0, duplicates: 0, skipped: 0 };
    for (const entry of entries) {
      const reviewedAt = isoOrNull(entry.at);
      if (reviewedAt === null || !REVIEW_ID_RE.test(entry.id) || cardRow(entry.itemId, entry.ordinal) === undefined) { result.skipped += 1; continue; }
      if (reviewRow(entry.id) !== undefined) { result.duplicates += 1; continue; }
      const same = db.prepare("SELECT 1 AS x FROM card_reviews WHERE item_id = ? AND ordinal = ? AND kind = 'review' AND reviewed_at = ? AND rating = ?").get(entry.itemId, entry.ordinal, reviewedAt, entry.rating);
      if (same !== undefined) { result.duplicates += 1; continue; }
      insertReview({ id: entry.id, itemId: entry.itemId, ordinal: entry.ordinal, kind: 'review', rating: entry.rating, reviewedAt, durationMs: Math.min(Math.max(0, Math.trunc(entry.durationMs) || 0), 86_400_000), stateBefore: toScheduling(entry.stateBefore), targetId: null }, at, deviceId);
      result.appended += 1;
    }
    return result;
  }

  function recomputeCard(itemId: string, ordinal: number, actor: SaveSphereActor): boolean {
    const before = cardRow(itemId, ordinal);
    if (before === undefined) return false;
    return recompute(itemId, ordinal, ctx.now(), deviceIdOf(actor)).revision !== before.revision;
  }

  // ---- Make flashcards ----------------------------------------------------------------------------------------------------------------------------

  function requireDeckCollection(deckId: string): { isDeck: boolean } {
    const row = db.prepare('SELECT is_deck, trashed_at FROM collections WHERE id = ?').get(deckId) as { is_deck: number; trashed_at: string | null } | undefined;
    if (row === undefined || row.trashed_at !== null) throw new SaveSphereError('not-found', 'That collection does not exist.');
    const smart = db.prepare('SELECT 1 AS x FROM saved_searches WHERE smart_collection_of = ? AND deleted_at IS NULL').get(deckId);
    if (smart !== undefined) throw new SaveSphereError('smart-collection-readonly', 'A smart collection cannot hold cards: its members are a saved query.');
    return { isDeck: row.is_deck === 1 };
  }

  function textBlocksWithTitles(noteId: string): Array<{ blockId: string; text: string }> {
    const doc = createNoteDoc();
    try {
      Y.applyUpdate(doc, deps.docs.getState(noteId).state);
      return extractPassages(doc, { titleOf: ownerTitleOf(db) }).map((passage) => ({ blockId: passage.blockId, text: passage.text }));
    } finally {
      doc.destroy();
    }
  }

  function noteBlocks(noteId: string): { title: string; blocks: Array<{ blockId: string; text: string }> } {
    const item = db.prepare('SELECT type, title, trashed_at FROM items WHERE id = ?').get(noteId) as { type: string; title: string; trashed_at: string | null } | undefined;
    if (item === undefined || item.trashed_at !== null) throw new SaveSphereError('not-found', 'That note does not exist.');
    if (item.type === 'file' || item.type === 'flashcard') throw new SaveSphereError('invalid', 'Cards are made from the text of a note.');
    const rows = db.prepare('SELECT block_id, text FROM doc_blocks WHERE item_id = ? AND ordinal < ? ORDER BY ordinal').all(noteId, DERIVED_ORDINAL_BASE) as unknown as Array<{ block_id: string; text: string }>;
    // The stored passages hold no linked titles (PD-273), and a card is made of what the owner reads: a note that links by ID is read from its document with the titles in place.
    if (db.prepare("SELECT 1 AS x FROM links WHERE from_item_id = ? AND source = 'wikilink' AND to_item_id IS NOT NULL LIMIT 1").get(noteId) !== undefined) {
      return { title: item.title, blocks: textBlocksWithTitles(noteId) };
    }
    return { title: item.title, blocks: rows.map((row) => ({ blockId: row.block_id, text: row.text })) };
  }

  function existingKeys(keys: readonly string[]): Set<string> {
    const found = new Set<string>();
    for (let start = 0; start < keys.length; start += 500) {
      const rows = db.prepare('SELECT card_key FROM card_state WHERE card_key IN (SELECT value FROM json_each(?))').all(JSON.stringify(keys.slice(start, start + 500))) as unknown as Array<{ card_key: string }>;
      for (const row of rows) found.add(row.card_key);
    }
    return found;
  }

  /** The cards grouped into items: one per basic card, one per cloze block. */
  function groupsOf(plan: FlashcardPlan): PlannedCard[][] {
    const groups: PlannedCard[][] = [];
    const clozes = new Map<string, PlannedCard[]>();
    for (const card of plan.cards) {
      if (card.kind !== 'cloze') { groups.push([card]); continue; }
      const held = clozes.get(card.source.blockId);
      if (held === undefined) { const fresh = [card]; clozes.set(card.source.blockId, fresh); groups.push(fresh); } else held.push(card);
    }
    return groups;
  }

  function planMake(noteId: string, deckId: string): MakePlan {
    const deck = requireDeckCollection(deckId);
    const { title, blocks } = noteBlocks(noteId);
    const planned = planFlashcards({ noteId, title, blocks, deckId });
    const fresh = filterNewCards(planned, existingKeys(planned.cards.map((card) => card.cardKey)));
    return { digest: sha256Hex(`${planDigest(fresh)}|${deck.isDeck ? 1 : 0}`), noteId, deckId, deckIsNew: !deck.isDeck, plan: fresh, items: groupsOf(fresh).length };
  }

  function applyMake(noteId: string, deckId: string, digest: string, actor: SaveSphereActor): MakeResult {
    const result = commit(ctx, () => {
      const made = planMake(noteId, deckId);
      if (made.digest !== digest) throw new SaveSphereError('stale-plan', 'The note changed since the preview. Preview the cards again.');
      const at = ctx.now();
      const deviceId = deviceIdOf(actor);
      const blockText = new Map(noteBlocks(noteId).blocks.map((block) => [block.blockId, block.text] as const));
      const itemIds: string[] = [];
      for (const group of groupsOf(made.plan)) {
        const first = group[0] as PlannedCard;
        const cloze = first.kind === 'cloze';
        const body = cloze
          ? `## Front\n\n${guardHeadings(blockText.get(first.source.blockId) ?? first.front)}\n`
          : `## Front\n\n${guardHeadings(first.front)}\n\n## Back\n\n${guardHeadings(first.back)}\n`;
        const item = deps.items.create({ type: 'flashcard', typeId: 'builtin:flashcard', title: titleFromText(first.front) || 'Flashcard', collectionIds: [deckId] }, actor);
        deps.itemProperties.write(item.id, [{ propertyId: FLASHCARD_KIND_PROPERTY, value: first.kind, basedOnRevision: 0 }], actor);
        const built = buildCaptureBody({ text: body });
        if (built !== null) deps.docs.importUpdates(item.id, built.updates, at);
        deps.docs.materializer.run(item.id);
        try {
          deps.links.create({ fromItemId: item.id, toItemId: noteId, kind: 'source', toBlockId: first.source.blockId }, { deviceId });
        } catch (error) {
          if (!(error instanceof SaveSphereError) || error.code !== 'invalid') throw error; // a block id the link rules refuse still gets the card, linked to the note alone
          deps.links.create({ fromItemId: item.id, toItemId: noteId, kind: 'source' }, { deviceId });
        }
        const base = scheduler.newCardState(createdAtOf(item.id));
        for (const card of group) insertCard(item.id, cloze ? card.ordinal : 0, card.cardKey, card.kind, base, at, deviceId);
        itemIds.push(item.id);
      }
      if (made.deckIsNew) {
        const row = db.prepare('SELECT revision FROM collections WHERE id = ?').get(deckId) as { revision: number };
        db.prepare('UPDATE collections SET is_deck = 1, revision = ?, updated_at = ? WHERE id = ?').run(row.revision + 1, iso(at), deckId);
        appendFeed(db, { kind: 'collection', id: deckId, op: 'upsert', revision: row.revision + 1, at, deviceId });
      }
      const cards = made.plan.cards.length;
      auditEvent(ctx, {
        event: 'savesphere.cards-created', actor, at, dedupeKey: `cards.created:${ctx.newId()}`,
        detail: { noteId, deckId, items: itemIds.length, cards, skipped: made.plan.skipped.length, deckIsNew: made.deckIsNew },
      });
      return { deckId, noteId, items: itemIds.length, cards, skipped: made.plan.skipped.length, itemIds } satisfies MakeResult;
    });
    deps.docs.flushEvents();
    return result;
  }

  // ---- Decks and the queue ------------------------------------------------------------------------------------------------------------------------

  function dayWindow(nowMs: number, tz: string): { start: string; end: string } {
    let date = new Date(nowMs).toISOString().slice(0, 10);
    try { date = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(nowMs); } catch { /* the zone was validated when stored: fall back to UTC */ }
    const [y, m, d] = date.split('-').map(Number) as [number, number, number];
    const next = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
    const startMs = dueInstantOf(date, tz, '00:00') ?? Date.UTC(y, m - 1, d);
    const endMs = dueInstantOf(next, tz, '00:00') ?? Date.UTC(y, m - 1, d + 1);
    return { start: iso(startMs), end: iso(endMs) };
  }

  /** What was already done today in the cards of `scope`: new cards started (a first rating) and reviews (every other rating), undone ones excluded. */
  function doneToday(deckId: string, nowMs: number): { doneNew: number; doneReview: number } {
    const { start, end } = dayWindow(nowMs, readReminderSettings(db).ownerTimeZone);
    const rows = db.prepare(
      `SELECT json_extract(r.state_before, '$.state') AS st, COUNT(*) AS n FROM card_reviews r
        WHERE r.kind = 'review' AND r.reviewed_at >= ? AND r.reviewed_at < ?
          AND NOT EXISTS (SELECT 1 FROM card_reviews u WHERE u.kind = 'undo' AND u.target_id = r.id)
          AND r.item_id IN ${SCOPE_OF_DECK} GROUP BY st`,
    ).all(start, end, deckId) as unknown as Array<{ st: string | null; n: number }>;
    let doneNew = 0;
    let doneReview = 0;
    for (const row of rows) { if (row.st === 'new') doneNew += row.n; else doneReview += row.n; }
    return { doneNew, doneReview };
  }

  function listDecks(options: { now?: number } = {}): SaveSphereDeck[] {
    const nowMs = options.now ?? ctx.now();
    const now = iso(nowMs);
    const settings = readSrsSettings(db);
    const decks = db.prepare('SELECT id, name, parent_id FROM collections WHERE is_deck = 1 AND trashed_at IS NULL ORDER BY name COLLATE NOCASE, id').all() as unknown as Array<{ id: string; name: string; parent_id: string | null }>;
    return decks.map((deck) => {
      const counts = db.prepare(
        `SELECT COUNT(*) AS total, COALESCE(SUM(s.state = 'new'), 0) AS fresh, COALESCE(SUM(s.state IN ('learning', 'relearning') AND s.due <= ?), 0) AS learning, COALESCE(SUM(s.state = 'review' AND s.due <= ?), 0) AS due
           FROM card_state s JOIN items i ON i.id = s.item_id WHERE i.trashed_at IS NULL AND s.item_id IN ${SCOPE_OF_DECK}`,
      ).get(now, now, deck.id) as { total: number; fresh: number; learning: number; due: number };
      const done = doneToday(deck.id, nowMs);
      const queue = counts.learning + Math.min(counts.due, Math.max(0, settings.reviewsPerDay - done.doneReview)) + Math.min(counts.fresh, Math.max(0, settings.newPerDay - done.doneNew));
      return { id: deck.id, name: deck.name, parentId: deck.parent_id, total: counts.total, new: counts.fresh, learning: counts.learning, due: counts.due, queue };
    });
  }

  function sidesOf(itemId: string, ordinal: number, kind: CardKind, title: string): { front: string; back: string } {
    try {
      // The Markdown copy marks every block with ` ^<block id>`; the card sections are the text without those marks.
      const body = noteStateToMarkdown(deps.docs.getState(itemId).state, { titleOf: ownerTitleOf(db) }).replace(/ \^[A-Za-z0-9_-]+$/gm, '');
      const parsed = parseCards(body, kind);
      if (parsed.ok) {
        const card = parsed.value.find((entry) => entry.ordinal === ordinal);
        if (card !== undefined) return { front: card.front, back: card.back };
      }
    } catch { /* an unreadable body shows the title below */ }
    return { front: title, back: '' };
  }

  function queue(deckId: string, options: { now?: number; limit?: number; newLimit?: number; reviewLimit?: number } = {}): QueueResult {
    const deck = db.prepare('SELECT trashed_at FROM collections WHERE id = ?').get(deckId) as { trashed_at: string | null } | undefined;
    if (deck === undefined || deck.trashed_at !== null) throw new SaveSphereError('not-found', 'That deck does not exist.');
    const nowMs = options.now ?? ctx.now();
    const now = iso(nowMs);
    const settings = readSrsSettings(db);
    const newLimit = options.newLimit ?? settings.newPerDay;
    const reviewLimit = options.reviewLimit ?? settings.reviewsPerDay;
    const limit = Math.min(Math.max(Math.trunc(options.limit ?? QUEUE_LIMIT_DEFAULT) || QUEUE_LIMIT_DEFAULT, 1), QUEUE_LIMIT_MAX);
    const done = doneToday(deckId, nowMs);
    const columns = CARD_COLUMNS.split(', ').map((c) => `s.${c}`).join(', ');
    const base = `FROM card_state s JOIN items i ON i.id = s.item_id WHERE i.trashed_at IS NULL AND s.item_id IN ${SCOPE_OF_DECK}`;
    const order = "ORDER BY s.due, s.item_id || ':' || s.ordinal";
    const due = db.prepare(`SELECT ${columns} ${base} AND s.state <> 'new' AND s.due <= ? ${order} LIMIT ?`).all(deckId, now, CANDIDATE_MAX) as unknown as CardRow[];
    const newRoom = Math.max(0, newLimit - done.doneNew);
    const fresh = newRoom === 0 ? [] : db.prepare(`SELECT ${columns} ${base} AND s.state = 'new' ${order} LIMIT ?`).all(deckId, newRoom) as unknown as CardRow[];
    const picked = selectDueCards<QueueCard & { row: CardRow }>({
      cards: [...due, ...fresh].map((row) => ({ cardId: cardIdOf(row.item_id, row.ordinal), state: toState(row), row })),
      now, newLimit, reviewLimit, reviewedToday: { new: done.doneNew, review: done.doneReview },
    });
    const titles = new Map<string, string>();
    const titleOf = (itemId: string): string => {
      let title = titles.get(itemId);
      if (title === undefined) { title = (db.prepare('SELECT title FROM items WHERE id = ?').get(itemId) as { title: string } | undefined)?.title ?? ''; titles.set(itemId, title); }
      return title;
    };
    const cards = picked.queue.slice(0, limit).map((entry): SaveSphereQueueCard => {
      const row = entry.row;
      const sides = sidesOf(row.item_id, row.ordinal, row.kind as CardKind, titleOf(row.item_id));
      return {
        itemId: row.item_id, ordinal: row.ordinal, kind: row.kind as SaveSphereQueueCard['kind'], state: toScheduling(entry.state), front: sides.front, back: sides.back,
        intervals: scheduler.previewIntervals(entry.state, now).map((preview) => ({ rating: preview.rating, due: preview.due, label: preview.label })),
      };
    });
    const totalNew = (db.prepare(`SELECT COUNT(*) AS n ${base} AND s.state = 'new'`).get(deckId) as { n: number }).n;
    const counts = { ...picked.counts, newDeferred: Math.max(0, totalNew - picked.counts.new) };
    return { deckId, now, queue: cards, counts, limits: { newPerDay: newLimit, reviewsPerDay: reviewLimit, doneNew: done.doneNew, doneReview: done.doneReview } };
  }

  // ---- Reviewing ----------------------------------------------------------------------------------------------------------------------------------

  function atOf(text: string | undefined, now: number): string {
    if (text === undefined) return iso(now);
    const ms = Date.parse(text);
    if (Number.isNaN(ms)) throw new SaveSphereError('invalid', 'The review time is not a valid date.');
    return iso(Math.min(ms, now)); // a device clock ahead of the Hub never writes the future
  }

  function checkId(id: string): void {
    if (typeof id !== 'string' || !REVIEW_ID_RE.test(id)) throw new SaveSphereError('invalid', 'The review id is not valid.');
  }

  function rate(itemId: string, ordinal: number, rating: number, input: RateInput, actor: SaveSphereActor): ReviewOutcome {
    if (!Number.isInteger(rating) || rating < 1 || rating > 4) throw new SaveSphereError('invalid', 'The rating is 1 to 4.');
    checkId(input.id);
    const durationMs = input.durationMs ?? 0;
    if (!Number.isInteger(durationMs) || durationMs < 0 || durationMs > 86_400_000) throw new SaveSphereError('invalid', 'The duration is not valid.');
    return commit(ctx, () => {
      const card = requireLiveCard(itemId, ordinal);
      const held = reviewRow(input.id);
      if (held !== undefined) {
        if (held.item_id !== itemId || held.ordinal !== ordinal || held.kind !== 'review' || held.rating !== rating) throw new SaveSphereError('exists', 'A review with this id already exists.');
        return { review: toReviewRecord(held), card: toCardRecord(card), duplicate: true };
      }
      const now = ctx.now();
      const deviceId = deviceIdOf(actor);
      insertReview({ id: input.id, itemId, ordinal, kind: 'review', rating, reviewedAt: atOf(input.at, now), durationMs, stateBefore: toScheduling(toState(card)), targetId: null }, now, deviceId);
      const next = recompute(itemId, ordinal, now, deviceId);
      auditEvent(ctx, { event: 'savesphere.card-reviewed', actor, at: now, dedupeKey: `card.reviewed:${input.id}`, detail: { itemId, ordinal, kind: 'review', rating } });
      return { review: toReviewRecord(reviewRow(input.id) as ReviewRow), card: toCardRecord(next), duplicate: false };
    });
  }

  function undoLast(itemId: string, ordinal: number, input: UndoInput, actor: SaveSphereActor): ReviewOutcome {
    checkId(input.id);
    return commit(ctx, () => {
      const card = requireLiveCard(itemId, ordinal);
      const held = reviewRow(input.id);
      if (held !== undefined) {
        if (held.item_id !== itemId || held.ordinal !== ordinal || held.kind !== 'undo') throw new SaveSphereError('exists', 'An entry with this id already exists.');
        return { review: toReviewRecord(held), card: toCardRecord(card), duplicate: true };
      }
      const now = ctx.now();
      const at = atOf(input.at, now);
      const log = loadLog(itemId, ordinal);
      const next = undoLastReview(log, cardIdOf(itemId, ordinal), { id: input.id, at });
      const entry = next.find((candidate) => candidate.id === input.id) as UndoLogEntry | undefined;
      if (entry === undefined) throw new SaveSphereError('not-found', 'That card has no review to undo.');
      const deviceId = deviceIdOf(actor);
      insertReview({ id: input.id, itemId, ordinal, kind: 'undo', rating: null, reviewedAt: at, durationMs: 0, stateBefore: null, targetId: entry.targetId }, now, deviceId);
      const after = recompute(itemId, ordinal, now, deviceId);
      auditEvent(ctx, { event: 'savesphere.card-reviewed', actor, at: now, dedupeKey: `card.reviewed:${input.id}`, detail: { itemId, ordinal, kind: 'undo' } });
      return { review: toReviewRecord(reviewRow(input.id) as ReviewRow), card: toCardRecord(after), duplicate: false };
    });
  }

  function appendReviews(entries: readonly unknown[], actor: SaveSphereActor): AppendResult {
    if (!Array.isArray(entries) || entries.length === 0 || entries.length > REPLICA_BATCH_MAX) throw new SaveSphereError('invalid', `A batch holds 1 to ${REPLICA_BATCH_MAX} entries.`);
    return commit(ctx, () => {
      const now = ctx.now();
      const deviceId = deviceIdOf(actor);
      const result: AppendResult = { appended: 0, duplicates: 0, cards: 0, rejected: [] };
      const touched = new Map<string, { itemId: string; ordinal: number }>();
      for (const raw of entries) {
        const entry = cardReviewCodec.decode(raw, undefined);
        const idOfRaw = typeof raw === 'object' && raw !== null && typeof (raw as { id?: unknown }).id === 'string' ? (raw as { id: string }).id.slice(0, 64) : '';
        if (entry === null) { result.rejected.push({ id: idOfRaw, reason: 'invalid' }); continue; }
        const reviewedAt = isoOrNull(entry.reviewedAt) as string;
        const held = reviewRow(entry.id);
        if (held !== undefined) {
          const same = held.item_id === entry.itemId && held.ordinal === entry.ordinal && held.kind === entry.kind && held.rating === entry.rating && held.reviewed_at === reviewedAt && held.target_id === entry.targetId && held.duration_ms === entry.durationMs;
          if (same) result.duplicates += 1; else result.rejected.push({ id: entry.id, reason: 'conflict' });
          continue;
        }
        if (Date.parse(reviewedAt) > now + FUTURE_SLACK_MS) { result.rejected.push({ id: entry.id, reason: 'future' }); continue; }
        const live = db.prepare('SELECT 1 AS x FROM card_state s JOIN items i ON i.id = s.item_id WHERE s.item_id = ? AND s.ordinal = ? AND i.trashed_at IS NULL').get(entry.itemId, entry.ordinal);
        if (live === undefined) { result.rejected.push({ id: entry.id, reason: 'unknown-card' }); continue; }
        insertReview({
          id: entry.id, itemId: entry.itemId, ordinal: entry.ordinal, kind: entry.kind, rating: entry.rating, reviewedAt, durationMs: entry.durationMs,
          stateBefore: entry.stateBefore === null ? null : { ...entry.stateBefore }, targetId: entry.targetId,
        }, now, deviceId);
        result.appended += 1;
        touched.set(cardIdOf(entry.itemId, entry.ordinal), { itemId: entry.itemId, ordinal: entry.ordinal });
      }
      for (const { itemId, ordinal } of [...touched.values()].sort((a, b) => cardIdOf(a.itemId, a.ordinal).localeCompare(cardIdOf(b.itemId, b.ordinal)))) recompute(itemId, ordinal, now, deviceId);
      result.cards = touched.size;
      if (result.appended > 0) {
        auditEvent(ctx, { event: 'savesphere.card-reviewed', actor, at: now, dedupeKey: `card.reviewed:replica:${ctx.newId()}`, detail: { kind: 'replica', appended: result.appended, cards: result.cards, rejected: result.rejected.length } });
      }
      return result;
    });
  }

  // ---- Reset scheduling ---------------------------------------------------------------------------------------------------------------------------

  interface LiveReview { id: string; itemId: string; ordinal: number }

  function liveReviews(target: ResetTarget): LiveReview[] {
    const scoped = 'deckId' in target;
    if (scoped) {
      const deck = db.prepare('SELECT trashed_at FROM collections WHERE id = ?').get(target.deckId) as { trashed_at: string | null } | undefined;
      if (deck === undefined || deck.trashed_at !== null) throw new SaveSphereError('not-found', 'That deck does not exist.');
    } else {
      const item = db.prepare("SELECT trashed_at FROM items WHERE id = ? AND type = 'flashcard'").get(target.itemId) as { trashed_at: string | null } | undefined;
      if (item === undefined || item.trashed_at !== null) throw new SaveSphereError('not-found', 'That card does not exist.');
    }
    const rows = db.prepare(
      `SELECT r.id AS id, r.item_id AS item_id, r.ordinal AS ordinal FROM card_reviews r JOIN items i ON i.id = r.item_id
        WHERE r.kind = 'review' AND i.trashed_at IS NULL AND ${scoped ? `r.item_id IN ${SCOPE_OF_DECK}` : 'r.item_id = ?'}
          AND NOT EXISTS (SELECT 1 FROM card_reviews u WHERE u.kind = 'undo' AND u.target_id = r.id)
        ORDER BY r.item_id, r.ordinal, r.reviewed_at, r.id LIMIT ?`,
    ).all(scoped ? target.deckId : (target as { itemId: string }).itemId, SAVESPHERE_CARDS_RESET_REVIEWS_MAX + 1) as unknown as Array<{ id: string; item_id: string; ordinal: number }>;
    if (rows.length > SAVESPHERE_CARDS_RESET_REVIEWS_MAX) throw new SaveSphereError('limit-exceeded', `A reset cancels at most ${SAVESPHERE_CARDS_RESET_REVIEWS_MAX} reviews: reset a smaller deck or one card.`);
    return rows.map((row) => ({ id: row.id, itemId: row.item_id, ordinal: row.ordinal }));
  }

  function planReset(target: ResetTarget): ResetPlan {
    const live = liveReviews(target);
    const cards = new Set(live.map((review) => cardIdOf(review.itemId, review.ordinal)));
    const digest = sha256Hex(JSON.stringify({ target, reviews: live.map((review) => review.id) }));
    return { digest, target, cards: cards.size, reviews: live.length };
  }

  function applyReset(target: ResetTarget, digest: string, actor: SaveSphereActor): ResetResult {
    return commit(ctx, () => {
      const live = liveReviews(target);
      const plan = planReset(target);
      if (plan.digest !== digest) throw new SaveSphereError('stale-plan', 'The reviews changed since the preview. Preview the reset again.');
      const at = ctx.now();
      const deviceId = deviceIdOf(actor);
      const entityId = 'deckId' in target ? target.deckId : target.itemId;
      const revisionId = recordStructureRevision(ctx, 'cards-reset', entityId, live.length, { target, cards: plan.cards, reviews: live.length }, at);
      const rows = new Map<string, LiveReview>();
      live.forEach((review, index) => {
        insertReview({ id: `${RESET_UNDO_PREFIX}${revisionId}-${index}`, itemId: review.itemId, ordinal: review.ordinal, kind: 'undo', rating: null, reviewedAt: iso(at), durationMs: 0, stateBefore: null, targetId: review.id }, at, deviceId);
        rows.set(cardIdOf(review.itemId, review.ordinal), review);
      });
      for (const review of rows.values()) recompute(review.itemId, review.ordinal, at, deviceId);
      auditEvent(ctx, { event: 'savesphere.cards-reset', actor, at, dedupeKey: `cards.reset:${revisionId}`, detail: { scope: 'deckId' in target ? 'deck' : 'item', entityId, cards: plan.cards, reviews: live.length, revisionId } });
      return { cards: plan.cards, reviews: live.length, revisionId };
    });
  }

  function undoReset(revisionId: string, actor: SaveSphereActor): { cards: number; reviews: number } {
    return commit(ctx, () => {
      const revision = loadStructureRevision<{ cards: number; reviews: number }>(ctx, revisionId, 'cards-reset');
      if (revision.undoneAt !== null) throw new SaveSphereError('invalid', 'That reset was already undone.');
      const undone = db.prepare(`SELECT ${REVIEW_COLUMNS.split(', ').map((c) => `u.${c}`).join(', ')} FROM card_reviews u WHERE u.kind = 'undo' AND u.id GLOB ? ORDER BY u.id`).all(`${RESET_UNDO_PREFIX}${revisionId}-*`) as unknown as ReviewRow[];
      const originals = undone.map((row) => reviewRow(row.target_id as string)).filter((row): row is ReviewRow => row !== undefined && row.kind === 'review');
      const cards = new Map<string, { itemId: string; ordinal: number }>();
      for (const row of originals) cards.set(cardIdOf(row.item_id, row.ordinal), { itemId: row.item_id, ordinal: row.ordinal });
      for (const { itemId, ordinal } of cards.values()) {
        const row = cardRow(itemId, ordinal);
        if (row !== undefined && row.reps > 0) throw new SaveSphereError('stale-plan', 'A card was reviewed after the reset. It can no longer be undone as one revision.');
      }
      const at = ctx.now();
      const deviceId = deviceIdOf(actor);
      originals.forEach((row, index) => {
        insertReview({ id: `${RESET_RESTORE_PREFIX}${revisionId}-${index}`, itemId: row.item_id, ordinal: row.ordinal, kind: 'review', rating: row.rating, reviewedAt: row.reviewed_at, durationMs: row.duration_ms, stateBefore: parseScheduling(row.state_before), targetId: null }, at, deviceId);
      });
      for (const { itemId, ordinal } of cards.values()) recompute(itemId, ordinal, at, deviceId);
      markStructureRevisionUndone(ctx, revisionId, at);
      auditEvent(ctx, { event: 'savesphere.cards-reset', actor, at, dedupeKey: `cards.reset-undone:${revisionId}`, detail: { revisionId, undone: true, cards: cards.size, reviews: originals.length } });
      return { cards: cards.size, reviews: originals.length };
    });
  }

  return {
    planMake,
    applyMake,
    listDecks,
    queue,
    card: (itemId, ordinal) => { const row = cardRow(itemId, ordinal); return row === undefined ? undefined : toCardRecord(row); },
    rate,
    undoLast,
    appendReviews,
    planReset,
    applyReset,
    undoReset,
    settings: () => readSrsSettings(db),
    updateSettings: (input, actor) => writeSrsSettings(ctx, input, actor),
    importCardItem,
    addImportedCards,
    markDeck,
    importReviews,
    recomputeCard,
  };
}
