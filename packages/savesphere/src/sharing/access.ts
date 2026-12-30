import { isShareCapability, unionCapabilities } from './capabilities.js';
import type { ShareCapability } from './capabilities.js';
import { shareState } from './lifetime.js';
import { isSharingActive } from './settings.js';
import type { SharingSettings } from './settings.js';
import { isShareableItemType } from './targets.js';

/**
 * The one decision "may this principal do this to this item" (PD-270, PD-271), pure and deny by default. The caller (the Hub grant resolver) passes only the grants of shares that REACH the item for this
 * principal; which shares those are is not decided here. `add` is asked about an item of the container the new one would join.
 */
export type ShareAction = 'read' | ShareCapability;

/** One share reaching the item. */
export interface ShareGrant {
  readonly shareId: string;
  readonly capabilities: readonly ShareCapability[];
  readonly expiresAt: string | null;
  readonly revokedAt: string | null;
}

export interface ShareItemFacts {
  readonly type: string;
  readonly trashed: boolean;
  /** True when the item is in the vault. */
  readonly vault: boolean;
}

export interface ShareAccessContext {
  /** Epoch milliseconds. */
  readonly now: number;
  readonly sharing: Pick<SharingSettings, 'enabled' | 'paused'>;
}

export function can(grants: readonly ShareGrant[], action: ShareAction, item: ShareItemFacts, context: ShareAccessContext): boolean {
  if (!isSharingActive(context.sharing)) return false;
  if (item.vault !== false || !isShareableItemType(item.type)) return false;
  const live = grants.filter((grant) => shareState(grant, context.now) === 'live');
  if (live.length === 0) return false;
  const held = unionCapabilities(live.map((grant) => grant.capabilities));
  // A trashed item exists only for someone who may restore it, and only to be seen and restored.
  if (item.trashed !== false && !(held.includes('trash') && (action === 'read' || action === 'trash'))) return false;
  return action === 'read' || (isShareCapability(action) && held.includes(action));
}
