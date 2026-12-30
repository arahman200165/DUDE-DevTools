import { Injectable } from '@angular/core';

/** The seam between the Hub web realtime link and the item page's comments (32-SS6, Milestone 1074, PD-276). On other hosts nothing ever calls `notify`. */
@Injectable({ providedIn: 'root' })
export class HubWebItemComments {
  private readonly listeners = new Set<{ readonly itemId: string; readonly changed: () => void }>();

  /** Told when this item's comments changed. Returns the unsubscribe. */
  subscribe(itemId: string, changed: () => void): () => void {
    const entry = { itemId, changed };
    this.listeners.add(entry);
    return () => this.listeners.delete(entry);
  }

  /** An `item-comments` event; null when the link came up and any item may have changed. */
  notify(itemId: string | null): void {
    for (const entry of [...this.listeners]) if (itemId === null || entry.itemId === itemId) entry.changed();
  }
}
