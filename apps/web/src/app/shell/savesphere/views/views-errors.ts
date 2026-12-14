import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { mapStructureError } from '../types/structure-errors';

/** The closed problems a refused query carries (`code`, `path`, message): shown by position, never as raw Hub text. */
export interface QueryProblem { readonly code: string; readonly path: string; readonly message: string }

/** A `400 invalid-query`: the Hub (or the page) refused the query, and `issues` says where. */
export class QueryRefusedError extends SaveSphereError {
  constructor(readonly issues: readonly QueryProblem[], status?: number) {
    super('rejected', 'The query was refused. The problems are listed by position.', 'invalid-query', status);
    this.name = 'QueryRefusedError';
  }
}

export const VIEWS_REASON_MESSAGES: Readonly<Record<string, string>> = {
  'limit-exceeded': 'You can have at most 200 views. Delete one first.',
  exists: 'A view with that id already exists with different content.',
  invalid: 'The Hub refused that request as not valid.',
  'stale-revision': 'This view was changed somewhere else. Reload the views and try again.',
  'revision-conflict': 'This view was changed somewhere else. Reload the views and try again.',
};

interface ErrorShape { name?: unknown; status?: unknown; reason?: unknown; issues?: unknown }

const isProblem = (value: unknown): value is QueryProblem => {
  const v = value as Partial<QueryProblem> | null;
  return typeof v === 'object' && v !== null && typeof v.code === 'string' && typeof v.path === 'string';
};

/** Maps what the adapter or the api-client threw to a `SaveSphereError` (a `QueryRefusedError` for a refused query). */
export function mapViewsError(error: unknown): SaveSphereError {
  if (error instanceof SaveSphereError) return error;
  const e = (typeof error === 'object' && error !== null ? error : {}) as ErrorShape;
  if (e.name === 'HubApiError' && e.reason === 'invalid-query') {
    const issues = Array.isArray(e.issues) ? e.issues.filter(isProblem).map((issue) => ({ code: issue.code, path: issue.path, message: issue.message })) : [];
    return new QueryRefusedError(issues, typeof e.status === 'number' ? e.status : 400);
  }
  if (e.name === 'HubApiError' && typeof e.reason === 'string' && VIEWS_REASON_MESSAGES[e.reason] !== undefined && (e.status === 409 || e.status === 400)) {
    return new SaveSphereError(e.status === 409 ? 'conflict' : 'rejected', VIEWS_REASON_MESSAGES[e.reason] as string, e.reason, e.status);
  }
  return mapStructureError(error);
}
