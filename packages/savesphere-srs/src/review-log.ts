/**
 * The review log and the daily queue (32-SS5, Milestone 1018, PD-250).
 *
 * The log is APPEND-ONLY and the source of truth; a card's `CardState` is derived by replaying it (`replayCardState`) and is never merged on its own.
 * Two offline replicas converge because:
 * - `mergeReviewLogs` is a set union by entry `id` (commutative, associative, idempotent) kept in the total order (`at`, then `id`), so every replica holds the
 *   same ordered sequence; and
 * - the replay is deterministic: no fuzz, no clock, no random source (`scheduler.ts`).
 *
 * Undo is a COMPENSATING ENTRY, never a delete: `{ kind: 'undo', id, cardId, targetId, at }` names the review it cancels, and replay skips both. A hard delete
 * would be lost when the other replica still holds the entry (the union would bring it back); an undo entry survives the union and wins on every replica. Undoing
 * is one step by contract (the UI offers it for the last rating); an undo entry itself is never undone. Two replicas that undo the same review produce two undo
 * entries with one target, which replay treats as one. The Hub stores undo entries as `card_reviews` rows of kind `undo`.
 */
import { createScheduler, type CardState, type Rating1to4, type ReviewLogCore, type Scheduler } from './scheduler.js';

export interface ReviewLogEntry extends ReviewLogCore {
  /** UUIDv7 (time ordered; unique across replicas). */
  id: string;
  cardId: string;
  kind?: 'review';
}

export interface UndoLogEntry {
  id: string;
  cardId: string;
  kind: 'undo';
  /** The `id` of the review entry this cancels. */
  targetId: string;
  at: string;
}

export type LogEntry = ReviewLogEntry | UndoLogEntry;

export const isUndo = (entry: LogEntry): entry is UndoLogEntry => entry.kind === 'undo';

function atMs(entry: LogEntry): number {
  const ms = Date.parse(entry.at);
  return Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms;
}

/** The total order of the log: `at`, then `id`. */
export function compareEntries(a: LogEntry, b: LogEntry): number {
  const x = atMs(a);
  const y = atMs(b);
  if (x !== y) return x < y ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).filter((k) => record[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(record[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/**
 * The union of two logs by `id`, in the total order. Commutative, associative and idempotent. If two entries share an id but differ (a corrupted or hostile
 * replica), the one with the smaller canonical JSON wins, so the choice does not depend on the argument order.
 */
export function mergeReviewLogs(a: readonly LogEntry[], b: readonly LogEntry[]): LogEntry[] {
  const byId = new Map<string, { entry: LogEntry; key: string }>();
  for (const entry of [...a, ...b]) {
    const key = canonical(entry);
    const held = byId.get(entry.id);
    if (!held || key < held.key) byId.set(entry.id, { entry, key });
  }
  return [...byId.values()].map((v) => v.entry).sort(compareEntries);
}

/** The ids of the reviews cancelled by an undo entry. */
export function undoneIds(log: readonly LogEntry[]): Set<string> {
  const ids = new Set<string>();
  for (const entry of log) if (isUndo(entry)) ids.add(entry.targetId);
  return ids;
}

/** The live (not undone) reviews of one card, in order. */
export function liveReviews(cardId: string, log: readonly LogEntry[]): ReviewLogEntry[] {
  const undone = undoneIds(log);
  return log
    .filter((e): e is ReviewLogEntry => !isUndo(e) && e.cardId === cardId && !undone.has(e.id) && [1, 2, 3, 4].includes(e.rating) && !Number.isNaN(Date.parse(e.at)))
    .sort(compareEntries);
}

let defaultScheduler: Scheduler | undefined;
const sharedScheduler = (): Scheduler => (defaultScheduler ??= createScheduler());

export interface ReplayOptions {
  /** The initial due time of a card with no live review (a new card's `due`). */
  now: Date | string;
  scheduler?: Scheduler;
}

/** Recomputes a card's state from the log: the live reviews in order, each applied with the scheduler, starting from a new card. */
export function replayCardState(cardId: string, log: readonly LogEntry[], options: ReplayOptions): CardState {
  const scheduler = options.scheduler ?? sharedScheduler();
  let state = scheduler.newCardState(options.now);
  for (const entry of liveReviews(cardId, log)) state = scheduler.review(state, entry.rating as Rating1to4, entry.at, entry.durationMs).state;
  return state;
}

/** The replayed state of every card that has a live review (cards without one are new: the caller starts them with `newCardState`). */
export function replayAllCards(log: readonly LogEntry[], options: ReplayOptions): Map<string, CardState> {
  const ids = new Set<string>();
  for (const entry of log) if (!isUndo(entry)) ids.add(entry.cardId);
  const out = new Map<string, CardState>();
  for (const id of [...ids].sort()) if (liveReviews(id, log).length > 0) out.set(id, replayCardState(id, log, options));
  return out;
}

/**
 * Undoes the last live review of `cardId` by appending a compensating undo entry (`entry` supplies its UUIDv7 `id` and the time). Returns the log
 * unchanged when the card has no live review. The result is a new array in the total order; the input is not modified.
 */
export function undoLastReview(log: readonly LogEntry[], cardId: string, entry: { id: string; at: Date | string }): LogEntry[] {
  const live = liveReviews(cardId, log);
  const last = live[live.length - 1];
  if (!last) return [...log];
  const at = entry.at instanceof Date ? entry.at.toISOString() : entry.at;
  return mergeReviewLogs(log, [{ id: entry.id, cardId, kind: 'undo', targetId: last.id, at }]);
}

export interface QueueCard {
  cardId: string;
  state: CardState;
}

export interface QueueOptions<T extends QueueCard> {
  cards: readonly T[];
  now: Date | string;
  /** New cards per day. */
  newLimit: number;
  /** Review cards per day. */
  reviewLimit: number;
  /** What the owner has already done today (new cards started, reviews done). */
  reviewedToday: { new: number; review: number };
}

export interface DueQueue<T extends QueueCard> {
  /** Learning and relearning cards due now, then due reviews, then new cards: each oldest due first, ties by card id. */
  queue: T[];
  counts: {
    learning: number;
    review: number;
    new: number;
    /** Due reviews and new cards left out because of the daily limits. */
    reviewDeferred: number;
    newDeferred: number;
  };
}

const byDue = (a: QueueCard, b: QueueCard): number => {
  const x = Date.parse(a.state.due);
  const y = Date.parse(b.state.due);
  if (x !== y) return x < y ? -1 : 1;
  return a.cardId < b.cardId ? -1 : a.cardId > b.cardId ? 1 : 0;
};

/**
 * The day's queue: cards in a (re)learning step that are due (never limited, the step is the same session), then due review cards up to
 * `reviewLimit - reviewedToday.review`, then new cards up to `newLimit - reviewedToday.new`. Stable: the input order does not matter.
 */
export function selectDueCards<T extends QueueCard>(options: QueueOptions<T>): DueQueue<T> {
  const now = typeof options.now === 'string' ? Date.parse(options.now) : options.now.getTime();
  const left = (limit: number, done: number) => Math.max(0, Math.floor(Number.isFinite(limit) ? limit : 0) - Math.max(0, Math.floor(done)));
  const learning: T[] = [];
  const review: T[] = [];
  const fresh: T[] = [];
  for (const card of options.cards) {
    const s = card.state.state;
    if (s === 'new') fresh.push(card);
    else if (Date.parse(card.state.due) <= now) (s === 'review' ? review : learning).push(card);
  }
  learning.sort(byDue); review.sort(byDue); fresh.sort(byDue);
  const reviewRoom = left(options.reviewLimit, options.reviewedToday.review);
  const newRoom = left(options.newLimit, options.reviewedToday.new);
  const reviewTaken = review.slice(0, reviewRoom);
  const newTaken = fresh.slice(0, newRoom);
  return {
    queue: [...learning, ...reviewTaken, ...newTaken],
    counts: {
      learning: learning.length,
      review: reviewTaken.length,
      new: newTaken.length,
      reviewDeferred: review.length - reviewTaken.length,
      newDeferred: fresh.length - newTaken.length,
    },
  };
}
