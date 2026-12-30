import { effect, inject, signal, untracked, type Signal } from '@angular/core';
import { HubWebItemComments } from '../../../core/hub-web/hub-web-item-comments';
import { SAVESPHERE } from '../../../core/savesphere/savesphere.token';
import { ItemCommentsState } from '../../../shared/components/item-comments/item-comments.state';
import { SAVESPHERE_COMMENTS } from './comments.token';

/** The open item's comments for an owner page (PD-276), read again as they change; null where the host has none. Call it in an injection context. */
export function injectOwnerItemComments(itemId: () => string | null): Signal<ItemCommentsState | null> {
  const gateway = inject(SAVESPHERE_COMMENTS);
  const events = inject(HubWebItemComments);
  // A desktop hears of new comments from its own copy.
  const replica = inject(SAVESPHERE).replica;
  const state = signal<ItemCommentsState | null>(null);
  effect((onCleanup) => {
    const id = itemId();
    if (id === null || gateway === null) return;
    onCleanup(untracked(() => {
      const comments = new ItemCommentsState(id, gateway, (error) => (error instanceof Error ? error.message : 'The comments could not be reached.'));
      state.set(comments);
      void comments.refresh();
      const stop = events.subscribe(id, () => void comments.refresh());
      const stopLocal = replica?.subscribe((event) => {
        if (event.kind === 'changed' && (event.change.itemsTruncated || event.change.items.includes(id))) void comments.refresh();
      });
      return () => {
        stop();
        stopLocal?.();
        state.set(null);
      };
    }));
  });
  return state.asReadonly();
}
