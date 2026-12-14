import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { mapViewsError } from '../views/views-errors';

/**
 * Fixed sentences for the closed refusals of the task routes. Like every sentence in SaveSphere these never contain Hub or user text: a task title is shown as data in its own element, never inside a sentence.
 */
export const TASKS_REASON_MESSAGES: Readonly<Record<string, string>> = {
  'stale-plan': 'The task changed after it was completed, so the completion can no longer be undone. Nothing was changed.',
  'not-found': 'That task no longer exists.',
  invalid: 'That item is not a task, or it is already done.',
};

interface ErrorShape { name?: unknown; status?: unknown; reason?: unknown }

/** Maps what the adapter or the api-client threw to a `SaveSphereError`: the task sentences first, then the views map (a refused query becomes a `QueryRefusedError`), then the structure and shared maps. */
export function mapTasksError(error: unknown): SaveSphereError {
  if (error instanceof SaveSphereError) return error;
  const e = (typeof error === 'object' && error !== null ? error : {}) as ErrorShape;
  if (e.name === 'HubApiError' && typeof e.reason === 'string' && TASKS_REASON_MESSAGES[e.reason] !== undefined && (e.status === 409 || e.status === 400 || e.status === 404)) {
    return new SaveSphereError(e.status === 409 ? 'conflict' : e.status === 404 ? 'not-found' : 'rejected', TASKS_REASON_MESSAGES[e.reason] as string, e.reason, e.status);
  }
  return mapViewsError(error);
}
