import type { SaveSphereCardReviewResponse, SaveSphereCardScheduling, SaveSphereCardState, SaveSphereDeckExportFormat, SaveSphereQueueResponse } from '@dude-devtools/contracts/hub';
import { OWNER_FAILURE_MESSAGES, isOwnerFailureCode } from '@dude-devtools/contracts';
import type { SaveSphereLocalCardState, SaveSphereLocalQueue } from '@dude-devtools/contracts';
import { SRS_NEW_PER_DAY_DEFAULT, SRS_REVIEWS_PER_DAY_DEFAULT } from '@dude-devtools/persistence';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { DESKTOP_STRUCTURE_SIGN_IN, createDesktopOwnerStructure } from '../desktop-owner-structure';
import { REVIEW_REASON_MESSAGES, mapReviewError } from './review-errors';
import { REVIEW_MANAGE_NEEDS_HUB, type SaveSphereReviewPort } from './review.port';
import { needsHub, runOnDesktop, type DesktopStructureHost } from '../desktop-structure';

export const REVIEW_DEFAULTS_SHOWN = 'These are the default limits, not yours, because the Hub could not be read. Sign in, then open this screen again before saving.';

/** What a queue card carries for its scheduling: the replica answers the state and the due instant, and the review session reads only those (the rest is the Hub's FSRS detail, zero here). */
function schedulingOf(state: SaveSphereLocalQueue['queue'][number]['state'], due: string): SaveSphereCardScheduling {
  return { due, stability: 0, difficulty: 0, elapsedDays: 0, scheduledDays: 0, learningStep: 0, reps: 0, lapses: 0, state, lastReview: null };
}

function cardStateOf(state: SaveSphereLocalCardState, at: string): SaveSphereCardState {
  return { itemId: state.itemId, ordinal: state.ordinal, cardKey: null, kind: state.kind, due: state.due, stability: state.stability, difficulty: state.difficulty, elapsedDays: state.elapsedDays,
    scheduledDays: state.scheduledDays, learningStep: state.learningStep, reps: state.reps, lapses: state.lapses, state: state.state, lastReview: state.lastReview, updatedAt: at, revision: 1 };
}

/** Main asks where to save, and the Agent downloads the deck there; false when the owner cancelled. */
async function saveDesktopDeck(host: DesktopStructureHost, options: { format: SaveSphereDeckExportFormat; deckId?: string; name: string }): Promise<boolean> {
  const answer = await host.owner?.()?.saveDeck?.({ format: options.format, deckId: options.deckId ?? null, name: options.name });
  if (answer === undefined) throw new SaveSphereError('unavailable', REVIEW_MANAGE_NEEDS_HUB, 'needs-hub');
  if (answer.ok) return answer.result.saved;
  const code = isOwnerFailureCode(answer.error.code) ? answer.error.code : 'failed';
  if (code === 'signed-out' || code === 'session-expired') throw new SaveSphereError('unauthorized', DESKTOP_STRUCTURE_SIGN_IN, code);
  throw new SaveSphereError('rejected', code === 'limit-exceeded' ? (REVIEW_REASON_MESSAGES['limit-exceeded'] as string) : OWNER_FAILURE_MESSAGES[code], code);
}

/**
 * Desktop flashcard adapter (32-SS5, Milestone 1021): the review port answered from the Agent-owned replica, so the deck list, a deck's queue for today, one rating and its undo work with no Hub. A rating is a local
 * review-log row plus one outbox operation; the Hub unions the logs when the device syncs, so two devices that review the same card never lose a review. The queue cards carry their front and back rendered from the
 * item's derived passages (a card whose note this device has not derived yet shows its title). Making cards from a note, resetting scheduling and the
 * daily limits go to the Hub over the owner bridge, and a deck is saved by the desktop itself to a file the owner picks (32-SS6, Milestone 1102); a build without that bridge has `canManage` false and says so. Holds nothing: no cache, no storage, no logging.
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
  const hub = createDesktopOwnerStructure(host, mapReviewError);
  const canManage = host.owner?.() !== undefined;
  const defaults = { newPerDay: SRS_NEW_PER_DAY_DEFAULT, reviewsPerDay: SRS_REVIEWS_PER_DAY_DEFAULT };
  // True while the limits shown are the defaults: saving them would overwrite the owner's real ones.
  let shownDefaults = false;
  return {
    kind: 'desktop',
    get available(): boolean {
      return host.available;
    },
    canManage,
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
    // A preview syncs first, so the Hub plans from this device's latest note.
    previewMake: (body) => run(hub.preview('cards.makePreview', { body })),
    confirmMake: (body) => run(hub.write('cards.make', { body })),
    previewReset: (body) => run(hub.preview('cards.resetPreview', { body })),
    confirmReset: (body) => run(hub.write('cards.reset', { body })),
    undoReset: (body) => run(hub.write('cards.resetUndo', { body })),
    exportDeck: needsHub(REVIEW_MANAGE_NEEDS_HUB),
    ...(canManage ? { saveDeck: (options) => run(saveDesktopDeck(host, options)) } : {}),
    settings: () =>
      run(
        hub.read(
          async () => {
            const settings = await hub.call('cards.settings', {});
            shownDefaults = false;
            return settings;
          },
          async () => {
            shownDefaults = true;
            return defaults;
          },
        ),
      ),
    updateSettings: (body) =>
      canManage && !shownDefaults
        ? run(hub.write('cards.updateSettings', { body }))
        : Promise.reject(new SaveSphereError('unavailable', canManage ? REVIEW_DEFAULTS_SHOWN : REVIEW_MANAGE_NEEDS_HUB, 'needs-hub')),
  };
}
