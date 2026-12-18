import type { SaveSpherePurgePreview, SaveSpherePurgeResponse, SaveSphereTrashSummary } from '@dude-devtools/contracts/hub';
import type { DesktopHubBridge, DesktopHubResult } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { SAVESPHERE_REASON_MESSAGES } from './savesphere-errors';
import { SaveSphereError } from './savesphere.port';

/**
 * The desktop's permanent purge of trashed items (32-SS5, Milestone 1044, PD-261; Destructive-Action Contract). Lazy: the desktop adapter imports this file on first
 * use, so none of it is in the eager bundle. The desktop reaches the Hub purge route through the Device Agent's OWNER session (`window.dude.hub.saveSphere*`): the
 * renderer holds no credential, the call works only while the owner is signed in on this computer, and the credential is never widened (no device-token variant).
 * The preview is the Hub's (counts, bytes, the single-use 60-second token bound to the exact selection); the apply sends the same selection with that token. Every
 * failure is a `SaveSphereError` with a fixed sentence; nothing the Agent or the Hub said reaches a live region.
 */

/**
 * The consequence class of the desktop purge (the vocabulary of `@dude-devtools/domain` `ConsequenceClass`): it deletes stored user data and the files that held it, the same
 * operation as the Hub's `SAVESPHERE_PURGE_CONSEQUENCE_CLASS`, which the Hub also returns with every preview (the boundary spec asserts the two agree). A core flow, so
 * no tool manifest and no `SECURITY.md` row: the SaveSphere operations record their class beside the flow (the capture-queue discard, the embeddings rebuild).
 */
export const DESKTOP_PURGE_CONSEQUENCE_CLASS = ['database-write', 'filesystem-write'] as const;

/** What the desktop says when no owner is signed in on this computer's Agent (or the session ended). */
export const SIGN_IN_TO_PURGE_MESSAGE = 'Sign in to the Hub to purge. Sign in as the Hub owner in Settings > Environment & Hub, then try again.';
const NO_ANSWER_MESSAGE = 'The Hub did not answer. Check the connection and try again; nothing was deleted.';
const NOT_FOUND_MESSAGE = 'An item in the selection is no longer in the trash, so nothing was deleted. Preview the purge again.';
const INVALID_MESSAGE = 'Only items in the trash can be purged, so nothing was deleted. Move the item to the trash first.';
const REFUSED_MESSAGE = 'The Hub refused the purge, so nothing was deleted.';
const UNAVAILABLE_MESSAGE = 'The desktop app could not reach the Hub for a purge, so nothing was deleted.';

/** True when the preload carries all three purge methods (an older build does not: the purge then stays "needs the Hub"). */
export const hasPurgeBridge = (hub: DesktopHubBridge | undefined): boolean =>
  typeof hub?.saveSphereTrashSummary === 'function' && typeof hub.saveSpherePurgePreview === 'function' && typeof hub.saveSpherePurge === 'function';

/** An Agent or Hub failure code (the bridge's `{ code }`) as a `SaveSphereError` with a fixed sentence. */
export function mapDesktopPurgeError(error: { readonly code: string } | undefined, step: 'summary' | 'preview' | 'apply'): SaveSphereError {
  if (error === undefined) return new SaveSphereError('unreachable', NO_ANSWER_MESSAGE);
  const code = error.code;
  if (code === 'owner-not-signed-in' || code === 'owner-session-expired') return new SaveSphereError('unauthorized', SIGN_IN_TO_PURGE_MESSAGE, 'owner-not-signed-in');
  if (code === 'stale-preview') return new SaveSphereError('conflict', SAVESPHERE_REASON_MESSAGES['selection-changed']!, 'selection-changed', 409);
  if (step === 'apply' && code === 'hub-forbidden') return new SaveSphereError('rejected', SAVESPHERE_REASON_MESSAGES['confirmation-expired']!, 'confirmation-expired', 403);
  if (code === 'hub-not-found') return new SaveSphereError('not-found', NOT_FOUND_MESSAGE, 'not-found', 404);
  if (code === 'hub-bad-request') return new SaveSphereError('rejected', INVALID_MESSAGE, 'invalid', 400);
  if (code === 'hub-unreachable' || code === 'timeout' || code === 'internal') return new SaveSphereError('unreachable', NO_ANSWER_MESSAGE, code);
  if (code === 'unavailable' || code === 'hub-unavailable') return new SaveSphereError('unavailable', UNAVAILABLE_MESSAGE, code);
  return new SaveSphereError('rejected', REFUSED_MESSAGE, code);
}

export interface DesktopPurge {
  trashSummary(): Promise<SaveSphereTrashSummary>;
  previewPurge(itemIds?: readonly string[]): Promise<SaveSpherePurgePreview>;
  purge(request: { readonly itemIds?: readonly string[]; readonly confirmToken: string }): Promise<SaveSpherePurgeResponse>;
}

/**
 * @param hub the preload's Hub bridge, looked up per call.
 * @param afterPurge runs once after the Hub deleted (best effort, never throws into the purge): the adapter asks the replica to sync, so the tombstones reach it now.
 */
export function createDesktopPurge(hub: () => DesktopHubBridge | undefined, afterPurge?: () => void): DesktopPurge {
  async function run<T>(step: 'summary' | 'preview' | 'apply', call: (bridge: DesktopHubBridge) => Promise<DesktopHubResult<T>>): Promise<T> {
    const bridge = hub();
    if (!hasPurgeBridge(bridge)) throw new SaveSphereError('unavailable', UNAVAILABLE_MESSAGE, 'unavailable');
    let result: DesktopHubResult<T>;
    try {
      result = await call(bridge!);
    } catch {
      throw mapDesktopPurgeError(undefined, step);
    }
    if (!result.ok) throw mapDesktopPurgeError(result.error, step);
    return result.result;
  }
  return {
    trashSummary: () => run('summary', (b) => b.saveSphereTrashSummary()),
    previewPurge: (itemIds) => run('preview', (b) => b.saveSpherePurgePreview(itemIds)),
    async purge({ itemIds, confirmToken }) {
      const result = await run('apply', (b) => b.saveSpherePurge(confirmToken, itemIds));
      try { afterPurge?.(); } catch { /* the purge happened; a failed nudge only delays the replica's next sync */ }
      return result;
    },
  };
}
