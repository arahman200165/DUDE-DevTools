import { SaveSphereError, type SaveSphereErrorKind } from './savesphere.port';

/** The sentence a screen shows for each kind. Never built from Hub text or user content, so it is safe to put in a live region. */
export const SAVESPHERE_ERROR_MESSAGES: Readonly<Record<Exclude<SaveSphereErrorKind, 'rejected'>, string>> = {
  unavailable: 'SaveSphere is not available in this app. Open DUDE-DevTools from your Hub to use it.',
  unreachable: 'The Hub could not be reached. Nothing was changed. Check that it is running, then retry.',
  unauthorized: 'Your Hub session expired. Sign in again; nothing was changed.',
  transferred: 'This Hub was transferred to another machine and is read-only.',
  'not-found': 'That item no longer exists.',
  conflict: 'The item changed somewhere else, so this change was not applied. Reload it and try again.',
  'too-large': 'That is too large for the Hub to accept.',
  incompatible: 'This page and the Hub are out of date with each other. Reload the page.',
};

/**
 * Fixed sentences for the closed SaveSphere reasons a collection, tag or link change can be refused with. They replace the generic sentence of the kind
 * (a cycle is a 409, which would otherwise read "the item changed somewhere else"), and, like every sentence here, never contain Hub or user text.
 */
export const SAVESPHERE_REASON_MESSAGES: Readonly<Record<string, string>> = {
  cycle: 'A collection cannot be moved into itself or into one of its own sub-collections.',
  'depth-exceeded': 'That would nest collections deeper than the limit of 8 levels.',
  'tag-exists': 'A tag with that name already exists. Merge the two tags to combine them.',
  exists: 'Something with that name already exists.',
  'limit-exceeded': 'That would go past a limit (50 tags or collections per item, 1,000 links per item).',
  'vault-type': 'That kind of item is not handled here.',
  // Smart collections (Milestone 1013, PD-246): an item is never added to one by hand.
  'smart-collection-readonly': 'That is a smart collection: it lists what its saved search finds, so items cannot be added to it. Edit its search, or freeze it into a normal collection first.',
  'upload-not-complete': 'The Hub has not finished receiving that file. Retry the upload.',
  'storage-full': 'The Hub does not have enough free disk space for this file. Nothing was kept.',
  'upload-abandoned': 'This upload can no longer be continued (it was cancelled, failed or expired). Start it again.',
  // Permanent purge (Milestone 874, PD-167). The Hub sends these as codes without a reason, so `mapPurgeError` assigns them.
  'step-up-required': 'Your password was not confirmed, so nothing was deleted.',
  'confirmation-expired': 'The confirmation expired or was already used, so nothing was deleted. Preview the purge again.',
  'selection-changed': 'The trash changed since the preview (an item was restored, edited or deleted), so nothing was deleted. Preview the purge again.',
};

interface ErrorShape {
  name?: unknown;
  status?: unknown;
  code?: unknown;
  reason?: unknown;
  message?: unknown;
}

/**
 * Maps whatever an adapter or the api-client threw to a `SaveSphereError`. Classified by shape (`name`, `status`, `code`, `reason`), so this file needs no
 * runtime import of `@dude-devtools/api-client` (the client is a lazy chunk, only in the Hub web build). Anything that is not a Hub answer (a failed fetch, a client
 * chunk that would not load, a service-worker 504) is `unreachable`: the honest reading is "no answer", never "something is wrong with your data".
 */
export function mapSaveSphereError(error: unknown): SaveSphereError {
  if (error instanceof SaveSphereError) return error;
  const e = (typeof error === 'object' && error !== null ? error : {}) as ErrorShape;
  const reason = typeof e.reason === 'string' ? e.reason : undefined;
  const status = typeof e.status === 'number' ? e.status : undefined;
  const make = (kind: SaveSphereErrorKind, fallback?: string, forceReason?: string): SaveSphereError => {
    const why = forceReason ?? reason;
    const known = why !== undefined && (kind === 'conflict' || kind === 'rejected') ? SAVESPHERE_REASON_MESSAGES[why] : undefined;
    return new SaveSphereError(kind, known ?? (kind === 'rejected' ? fallback ?? 'The Hub refused the request.' : SAVESPHERE_ERROR_MESSAGES[kind]), why, status);
  };

  if (e.name === 'HubApiError' && status !== undefined) {
    // A transferred Hub is retired for good (PD-071): never mistaken for an outage.
    if (status === 503 && e.code === 'hub-transferred') return make('transferred');
    // A full disk is the Hub answering, not an outage (507): saying "could not be reached" would send the owner to check the wrong thing.
    if (status === 507 || e.code === 'storage-full') return make('rejected', undefined, 'storage-full');
    if (status === 401) return make('unauthorized');
    if (status === 404 || reason === 'not-found') return make('not-found');
    if (status === 413 || e.code === 'payload-too-large') return make('too-large');
    if (status === 409) return make('conflict');
    if (status === 426 || e.code === 'unsupported-protocol') return make('incompatible');
    if (status >= 500 || status === 429) return make('unreachable');
    // A 400 or 403 carries the Hub's own fixed sentence (it never contains item content), worth showing.
    return make('rejected', typeof e.message === 'string' && e.message !== '' ? e.message : undefined);
  }
  // The resumable upload gave up on a session the Hub says is final (aborted, failed, expired) or that does not match the file.
  if (e.name === 'UploadAbandonedError') return make('rejected', undefined, 'upload-abandoned');
  if (e.name === 'HubProtocolError') return status !== undefined && status >= 500 ? make('unreachable') : make('incompatible');
  return make('unreachable');
}

/** The user-facing sentence for any thrown value. */
export const describeSaveSphereError = (error: unknown): string => mapSaveSphereError(error).message;

/**
 * `mapSaveSphereError` for the two purge routes, which answer with codes and no reason: a 403 `step-up-required` (the password was not confirmed), a 403
 * `forbidden` on the apply (the single-use confirmation is missing, expired, spent, for another session or selection) and a 409 on the apply (the trash changed
 * since the preview, so the digest moved) each get a fixed sentence and a reason the store can act on. Everything else is the ordinary mapping.
 */
export function mapPurgeError(error: unknown, step: 'preview' | 'apply'): SaveSphereError {
  if (error instanceof SaveSphereError) return error;
  const e = (typeof error === 'object' && error !== null ? error : {}) as ErrorShape;
  const status = typeof e.status === 'number' ? e.status : undefined;
  if (e.name === 'HubApiError' && status === 403 && e.code === 'step-up-required') {
    return new SaveSphereError('rejected', SAVESPHERE_REASON_MESSAGES['step-up-required']!, 'step-up-required', status);
  }
  if (step === 'apply' && e.name === 'HubApiError' && status === 403 && e.code === 'forbidden') {
    return new SaveSphereError('rejected', SAVESPHERE_REASON_MESSAGES['confirmation-expired']!, 'confirmation-expired', status);
  }
  if (step === 'apply' && e.name === 'HubApiError' && status === 409) {
    return new SaveSphereError('conflict', SAVESPHERE_REASON_MESSAGES['selection-changed']!, 'selection-changed', status);
  }
  return mapSaveSphereError(error);
}

/** The refusal for a preview that is too old to apply (raised on this page, so the single-use confirmation is not spent on a request that would only be refused). */
export const purgeExpiredError = (): SaveSphereError =>
  new SaveSphereError('rejected', SAVESPHERE_REASON_MESSAGES['confirmation-expired']!, 'confirmation-expired');
