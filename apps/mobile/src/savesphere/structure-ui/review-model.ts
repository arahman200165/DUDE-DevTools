import type { QueueEntry, QueueResult, DeckRow } from '../structure-reads';

/** Pure view-models of the Android review session (32-SS5, Milestone 1021; PD-250): the queue, the reveal, the four ratings with their intervals, undo, and the daily-limit words. No React, no replica. Works with no network. */

export type Rating = 1 | 2 | 3 | 4;

export const RATINGS: readonly { readonly rating: Rating; readonly name: string; readonly hint: string }[] = [
  { rating: 1, name: 'Again', hint: 'I did not remember it' },
  { rating: 2, name: 'Hard', hint: 'I remembered it with difficulty' },
  { rating: 3, name: 'Good', hint: 'I remembered it' },
  { rating: 4, name: 'Easy', hint: 'I remembered it with no effort' },
];

export const KIND_LABELS: Readonly<Record<QueueEntry['kind'], string>> = { basic: 'Basic', reversed: 'Reversed', cloze: 'Cloze' };

/** The text of a card side for reading: heading marks and emphasis markers are taken out, nothing is ever treated as markup. Bounded, so a hostile card cannot flood the screen. */
export function cardText(text: string): string {
  const lines = text.slice(0, 20_000).split(/\r?\n/).slice(0, 200).filter(line => !/^\s*(```|~~~)/.test(line));
  return lines.map(line => line.replace(/^\s{0,3}#{1,6}\s+/, '').replace(/(\*\*|__)([^\n]+?)\1/g, '$2')).join('\n').trim();
}

export interface ReviewSession {
  readonly queue: readonly QueueEntry[];
  readonly index: number;
  readonly revealed: boolean;
  /** The cards rated in this session, newest last; Undo takes the last. */
  readonly rated: ReadonlyArray<{ readonly itemId: string; readonly ordinal: number; readonly rating: Rating; readonly index: number }>;
  /** When the current card was shown (milliseconds since the epoch), for the review's duration. */
  readonly shownAt: number;
}

export const startSession = (queue: readonly QueueEntry[], now: number): ReviewSession => ({ queue, index: 0, revealed: false, rated: [], shownAt: now });
export const currentCard = (session: ReviewSession): QueueEntry | null => session.queue[session.index] ?? null;
export const isFinished = (session: ReviewSession): boolean => session.index >= session.queue.length;
export const reveal = (session: ReviewSession): ReviewSession => (isFinished(session) ? session : { ...session, revealed: true });

export interface RateCall { readonly itemId: string; readonly ordinal: number; readonly rating: Rating; readonly durationMs: number }

/** Rating is only possible after the answer is shown. The call to make, and the session after it. */
export function rate(session: ReviewSession, rating: Rating, now: number): { readonly session: ReviewSession; readonly call: RateCall } | null {
  const card = currentCard(session);
  if (card === null || !session.revealed) return null;
  const durationMs = Math.max(0, Math.min(3_600_000, Math.round(now - session.shownAt)));
  return {
    call: { itemId: card.itemId, ordinal: card.ordinal, rating, durationMs },
    session: { ...session, index: session.index + 1, revealed: false, shownAt: now, rated: [...session.rated, { itemId: card.itemId, ordinal: card.ordinal, rating, index: session.index }] },
  };
}

export const canUndo = (session: ReviewSession): boolean => session.rated.length > 0;

/** Undo the last rating: the call to make and the session back on that card, answer hidden. */
export function undoLast(session: ReviewSession, now: number): { readonly session: ReviewSession; readonly call: { readonly itemId: string; readonly ordinal: number } } | null {
  const last = session.rated[session.rated.length - 1];
  if (last === undefined) return null;
  return { call: { itemId: last.itemId, ordinal: last.ordinal }, session: { ...session, index: last.index, revealed: false, shownAt: now, rated: session.rated.slice(0, -1) } };
}

export interface RatingButton { readonly rating: Rating; readonly name: string; readonly interval: string; readonly accessibilityLabel: string; readonly hint: string }

/** The four buttons with the interval each would give ("Good, 3 days"); a missing interval reads as no label. */
export function ratingButtons(card: QueueEntry): readonly RatingButton[] {
  return RATINGS.map(entry => {
    const interval = card.intervals.find(candidate => candidate.rating === entry.rating)?.label ?? '';
    return { rating: entry.rating, name: entry.name, interval, accessibilityLabel: interval === '' ? entry.name : `${entry.name}, next review in ${interval}`, hint: entry.hint };
  });
}

export const progressText = (session: ReviewSession): string => (isFinished(session) ? `All ${session.queue.length} reviewed.` : `Card ${session.index + 1} of ${session.queue.length}`);

/** The queue's counts and the daily limits in words (the defaults apply: settings are not synced to the phone). */
export function limitsText(result: QueueResult): string {
  const { counts, limits } = result;
  const parts = [`${counts.learning} learning`, `${counts.review} to review`, `${counts.new} new`];
  const deferred = counts.reviewDeferred + counts.newDeferred;
  return `${parts.join(', ')}. Today's limits: ${limits.newPerDay} new, ${limits.reviewsPerDay} reviews; ${limits.doneNew} new and ${limits.doneReview} reviews done${deferred > 0 ? `; ${deferred} waiting for tomorrow` : ''}.`;
}

export interface DeckRowModel { readonly id: string; readonly name: string; readonly counts: string; readonly accessibilityLabel: string; readonly depth: number }

/** The deck list: name and counts, indented by nesting. */
export function deckRows(decks: readonly DeckRow[]): readonly DeckRowModel[] {
  const byId = new Map(decks.map(deck => [deck.id, deck]));
  const depthOf = (deck: DeckRow): number => { let depth = 0; let at: DeckRow | undefined = deck; while (at?.parentId != null && byId.has(at.parentId) && depth < 8) { at = byId.get(at.parentId); depth += 1; } return depth; };
  return decks.map(deck => {
    const counts = `${deck.queue} to do today · ${deck.new} new · ${deck.learning} learning · ${deck.due} due · ${deck.total} cards`;
    return { id: deck.id, name: deck.name, counts, accessibilityLabel: `${deck.name}. ${counts}`, depth: depthOf(deck) };
  });
}
