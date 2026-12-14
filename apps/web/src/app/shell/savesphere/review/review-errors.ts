import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { mapTasksError } from '../tasks/tasks-errors';

/**
 * Fixed sentences for the closed refusals of the flashcard routes (Milestone 1018). Like every sentence in SaveSphere these never contain Hub or user text: a card, a note title or a deck name is shown as data
 * in its own element, never inside a sentence.
 */
export const REVIEW_REASON_MESSAGES: Readonly<Record<string, string>> = {
  'stale-plan': 'The note or the cards changed since the preview, so nothing was changed. Preview again to continue.',
  'confirmation-required': 'The confirmation expired or was already used, so nothing was changed. Preview again to continue.',
  'not-found': 'That note, deck or card no longer exists.',
  invalid: 'Cards cannot be made from that item.',
  'limit-exceeded': 'That deck holds more cards than one export takes (50,000). Nothing was exported.',
};

interface ErrorShape { name?: unknown; status?: unknown; reason?: unknown; code?: unknown }

/** Maps what the adapter or the api-client threw to a `SaveSphereError`: the card sentences first, then the tasks, views, structure and shared maps. */
export function mapReviewError(error: unknown): SaveSphereError {
  if (error instanceof SaveSphereError) return error;
  const e = (typeof error === 'object' && error !== null ? error : {}) as ErrorShape;
  const reason = typeof e.reason === 'string' ? e.reason : typeof e.code === 'string' ? e.code : undefined;
  if (e.name === 'HubApiError' && reason !== undefined && REVIEW_REASON_MESSAGES[reason] !== undefined && (e.status === 409 || e.status === 403 || e.status === 400 || e.status === 404)) {
    return new SaveSphereError(e.status === 409 ? 'conflict' : e.status === 404 ? 'not-found' : 'rejected', REVIEW_REASON_MESSAGES[reason] as string, reason, e.status as number);
  }
  return mapTasksError(error);
}
