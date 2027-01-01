import { effect, inject, untracked, type Signal } from '@angular/core';
import { HUB_ADMIN } from '../../core/hub/hub-admin.token';

/**
 * Tells the Hub the owner opened the item a page shows (32-SS6, Milestone 1097), so resurfacing knows what has not been looked at. Call it in a page's constructor. Hub web only; elsewhere, and when it fails,
 * nothing happens.
 */
export function recordOpenedItem(itemId: Signal<string | null | undefined>): void {
  const admin = inject(HUB_ADMIN);
  effect(() => {
    const id = itemId();
    if (!id || admin.markItemOpened === undefined) return;
    untracked(() => void admin.markItemOpened!(id).catch(() => undefined));
  });
}
