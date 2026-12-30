import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { mapSaveSphereError } from '../../../core/savesphere/savesphere-errors';

export const NOT_CONFIRMED = 'Your password was not confirmed, so nothing was created.';
export const NEEDS_GOOGLE = 'Set up Google sign-in on this Hub before inviting guests.';
export const SHARE_CHANGED = 'This share changed somewhere else. It was reloaded; apply your change again.';
export const NOT_SET_UP = 'SaveSphere storage is not set up on this Hub yet. Run "dude-devtools-hub provision" first.';
export const SHARING_LIMIT = 'A sharing limit was reached (guests, shares, links or included items). Remove one first.';

/** Fixed sentences for the refusals the sharing routes have that the shared mapping would word wrongly, then the shared mapping. */
export function mapSharingError(error: unknown): SaveSphereError {
  if (error instanceof SaveSphereError) return error;
  const e = (typeof error === 'object' && error !== null ? error : {}) as { name?: unknown; status?: unknown; code?: unknown; reason?: unknown };
  if (e.name === 'HubApiError') {
    if (e.reason === 'unavailable') return new SaveSphereError('rejected', NOT_SET_UP, 'unavailable', 409);
    if (e.code === 'oidc-unavailable') return new SaveSphereError('rejected', NEEDS_GOOGLE, 'oidc-unavailable', 503);
    if (e.reason === 'stale-revision') return new SaveSphereError('conflict', SHARE_CHANGED, 'stale-revision', 409);
    if (e.reason === 'limit-exceeded') return new SaveSphereError('rejected', SHARING_LIMIT, 'limit-exceeded', 409);
  }
  return mapSaveSphereError(error);
}
