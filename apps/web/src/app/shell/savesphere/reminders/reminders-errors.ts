import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { mapTasksError } from '../tasks/tasks-errors';

/** Fixed sentences for the closed refusals of the reminder routes. They never contain Hub or user text: a title is shown as data in its own element. */
export const REMINDERS_REASON_MESSAGES: Readonly<Record<string, string>> = {
  'limit-exceeded': 'This item already has 10 reminders. Delete one first.',
  'not-found': 'That item or reminder no longer exists.',
  invalid: 'A reminder that comes from a task\'s due date follows the task. Dismiss it instead of changing or deleting it.',
};

interface ErrorShape { name?: unknown; status?: unknown; reason?: unknown }

/** Maps what the adapter or the api-client threw to a `SaveSphereError`: the reminder sentences first, then the tasks, views, structure and shared maps. */
export function mapRemindersError(error: unknown): SaveSphereError {
  if (error instanceof SaveSphereError) return error;
  const e = (typeof error === 'object' && error !== null ? error : {}) as ErrorShape;
  if (e.name === 'HubApiError' && typeof e.reason === 'string' && REMINDERS_REASON_MESSAGES[e.reason] !== undefined && (e.status === 400 || e.status === 404)) {
    return new SaveSphereError(e.status === 404 ? 'not-found' : 'rejected', REMINDERS_REASON_MESSAGES[e.reason] as string, e.reason, e.status);
  }
  return mapTasksError(error);
}
