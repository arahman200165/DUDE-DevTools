import type { DesktopHubBridge } from '@dude-devtools/contracts/shared/models/platform-bridge.model';

/**
 * True when the preload carries all three purge methods (an older build does not: the purge then stays "needs the Hub"). Kept out of `desktop-purge.ts` on purpose: the
 * adapter needs this check on every capability read, and a static import of the purge module from the adapter put the whole purge flow in the eager bundle (found at the
 * Milestone 1045 gate).
 */
export const hasPurgeBridge = (hub: DesktopHubBridge | undefined): boolean =>
  typeof hub?.saveSphereTrashSummary === 'function' && typeof hub.saveSpherePurgePreview === 'function' && typeof hub.saveSpherePurge === 'function';
