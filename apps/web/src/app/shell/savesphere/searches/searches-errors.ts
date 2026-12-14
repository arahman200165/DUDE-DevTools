import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { mapStructureError } from '../types/structure-errors';
import { mapViewsError } from '../views/views-errors';

/**
 * Fixed sentences for the closed refusals of the saved-search routes (the three new reasons of Milestone 1013 and the shared ones that mean something specific here). Like every sentence in SaveSphere these
 * never contain Hub or user text: a name or a query is shown as data in its own element, never inside a sentence.
 */
export const SEARCHES_REASON_MESSAGES: Readonly<Record<string, string>> = {
  'smart-collection-readonly': 'A smart collection lists what its saved search finds, so items cannot be added to it. Change the search, or freeze it into a normal collection first.',
  'not-smart-collection': 'That collection is not a smart collection, so it has no saved search to read.',
  'saved-search-in-use': 'This saved search is the membership of a smart collection. Freeze the collection into a normal one first; the search is not deleted while it is in use.',
  'limit-exceeded': 'You can have at most 100 saved searches. Delete one first.',
  exists: 'A saved search with that id already exists with different content.',
  'stale-revision': 'This saved search was changed somewhere else. Reload and try again.',
  'revision-conflict': 'This saved search was changed somewhere else. Reload and try again.',
};

interface ErrorShape { name?: unknown; status?: unknown; reason?: unknown }

/**
 * Maps what the adapter or the api-client threw to a `SaveSphereError`. The search sentences come first (the views and structure maps say "200 views" for `limit-exceeded`), then the views map (a refused
 * query becomes a `QueryRefusedError`), then the structure map (with its `apply` step for a spent or expired freeze confirmation).
 */
export function mapSearchesError(error: unknown, step: 'read' | 'apply' = 'read'): SaveSphereError {
  if (error instanceof SaveSphereError) return error;
  const e = (typeof error === 'object' && error !== null ? error : {}) as ErrorShape;
  if (e.name === 'HubApiError' && typeof e.reason === 'string' && SEARCHES_REASON_MESSAGES[e.reason] !== undefined && (e.status === 409 || e.status === 400)) {
    return new SaveSphereError(e.status === 409 ? 'conflict' : 'rejected', SEARCHES_REASON_MESSAGES[e.reason] as string, e.reason, e.status);
  }
  return step === 'apply' ? mapStructureError(error, 'apply') : mapViewsError(error);
}
