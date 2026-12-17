import type { ItemGuardPort } from '@dude-devtools/savesphere-ai';
import type { Db } from '@dude-devtools/sqlite-store';
import { neverCloud } from '../recognition/cloud-slot.js';
import { isVaultItem } from '../recognition/vault-guard.js';

/**
 * The broker's item guards over `savesphere.db` (32-SS5, Milestone 1025; PD-229, PD-264). Both answer true when ANY id is excluded, so one flagged item refuses the whole call. They use the SAME two helpers every
 * recognition entry point uses (`isVaultItem`: by id in `vault_items` and by vault type; `neverCloud`: the owner's `recognition_item_flags` row, a vault item reading as flagged), so the AI has no private copy of the rule.
 */
export function createItemGuard(db: Db): ItemGuardPort {
  return {
    isVault: (itemIds) => Promise.resolve(itemIds.some((id) => isVaultItem(db, id))),
    neverCloud: (itemIds) => Promise.resolve(itemIds.some((id) => neverCloud(db, id))),
  };
}
