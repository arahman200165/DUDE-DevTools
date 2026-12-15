import type { SaveSphereCardReviewResponse, SaveSphereCardScheduling, SaveSphereCardState, SaveSphereQueueResponse } from '@dude-devtools/contracts/hub';
import type { SaveSphereLocalCardState, SaveSphereLocalQueue } from '@dude-devtools/contracts';
import { SRS_NEW_PER_DAY_DEFAULT, SRS_REVIEWS_PER_DAY_DEFAULT } from '@dude-devtools/persistence';
import { mapReviewError } from './review-errors';
import { REVIEW_MANAGE_NEEDS_HUB, type SaveSphereReviewPort } from './review.port';
import { needsHub, runOnDesktop, type DesktopStructureHost } from '../desktop-structure';

/** What a queue card carries for its scheduling: the replica answers the state and the due instant, and the review session reads only those (the rest is the Hub's FSRS detail, zero here). */
function schedulingOf(state: SaveSphereLocalQueue['queue'][number]['state'], due: string): SaveSphereCardScheduling {
  return { due, stability: 0, difficulty: 0, elapsedDays: 0, scheduledDays: 0, learningStep: 0, reps: 0, lapses: 0, state, lastReview: null };
}

function cardStateOf(state: SaveSphereLocalCardState, at: string): SaveSphereCardState {
  return { itemId: state.itemId, ordinal: state.ordinal, cardKey: null, kind: state.kind, due: state.due, stability: state.stability, difficulty: state.difficulty, elapsedDays: state.elapsedDays,
    scheduledDays: state.scheduledDays, learningStep: state.learningStep, reps: state.reps, lapses: state.lapses, state: state.state, lastReview: state.lastReview, updatedAt: at, revision: 1 };
}

/**
 * Desktop flashcard adapter (32-SS5, Milestone 1021): the review port answered from the Agent-owned replica, so the deck list, a deck's queue for today, one rating and its undo work with no Hub. A rating is a local
 * review-log row plus one outbox operation; the Hub unions the logs when the device syncs, so two devices that review the same card never lose a review. The queue cards carry their front and back rendered from the
 * item's derived passages (a card whose note this device has not derived yet shows its title). `canManage` is false: making cards from a note, resetting scheduling, the deck export and the daily limits (the
 * replica applies the defaults) have no replica operation, so the screen hides those controls and says so in one line. Holds nothing: no cache, no storage, no logging.
 */
export function createDesktopReview(host: DesktopStructureHost, timeZone: () => string): SaveSphereReviewPort {
  const run = async <T>(call: Promise<T>): Promise<T> => {
    try {
      return await call;
    } catch (error) {
      throw mapReviewError(error);
    }
  };
  const tz = (): { tz: string } => ({ tz: timeZone() });
  const reviewed = (itemId: string, ordinal: number, kind: 'review' | 'undo', rating: number | null, state: SaveSphereLocalCardState, reviewId: string, durationMs: number): SaveSphereCardReviewResponse => {
    const at = new Date().toISOString();
    return { review: { id: reviewId, itemId, ordinal, kind, rating, reviewedAt: at, durationMs, stateBefore: null, targetId: null }, card: cardStateOf(state, at), duplicate: false };
  };
  return {
    kind: 'desktop',
    get available(): boolean {
      return host.available;
    },
    canManage: false,
    decks: () => run(runOnDesktop(host, (b) => b.listDecks?.(tz())).then((r) => ({ decks: r.decks }))),
    queue: (deckId, limit) =>
      run(
        runOnDesktop(host, (b) => b.cardQueue?.({ deckId, ...(limit === undefined ? {} : { limit }), ...tz() })).then(
          (r): SaveSphereQueueResponse => ({
            deckId, now: r.now, counts: r.counts, limits: r.limits,
            queue: r.queue.map((card) => ({ itemId: card.itemId, ordinal: card.ordinal, kind: card.kind, state: schedulingOf(card.state, card.due), front: card.front, back: card.back, intervals: card.intervals })),
          }),
        ),
      ),
    rate: (itemId, ordinal, body) =>
      run(
        runOnDesktop(host, (b) => b.reviewCard?.({ itemId, ordinal, rating: body.rating as 1 | 2 | 3 | 4, ...(body.durationMs === undefined ? {} : { durationMs: body.durationMs }) })).then((r) =>
          reviewed(itemId, ordinal, 'review', body.rating, r.state, r.reviewId, body.durationMs ?? 0),
        ),
      ),
    undoRate: (itemId, ordinal, body) => run(runOnDesktop(host, (b) => b.undoCardReview?.({ itemId, ordinal })).then((r) => reviewed(itemId, ordinal, 'undo', null, r.state, body.id, 0))),
    previewMake: needsHub(REVIEW_MANAGE_NEEDS_HUB),
    confirmMake: needsHub(REVIEW_MANAGE_NEEDS_HUB),
    previewReset: needsHub(REVIEW_MANAGE_NEEDS_HUB),
    confirmReset: needsHub(REVIEW_MANAGE_NEEDS_HUB),
    undoReset: needsHub(REVIEW_MANAGE_NEEDS_HUB),
    exportDeck: needsHub(REVIEW_MANAGE_NEEDS_HUB),
    settings: () => Promise.resolve({ newPerDay: SRS_NEW_PER_DAY_DEFAULT, reviewsPerDay: SRS_REVIEWS_PER_DAY_DEFAULT }),
    updateSettings: needsHub(REVIEW_MANAGE_NEEDS_HUB),
  };
}
