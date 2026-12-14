import { Component, inject, signal } from '@angular/core';
import { SaveSphereViewsStore } from '../views.store';

/**
 * The saved views (32-SS5, Milestone 1011; PD-246): open one, rename, duplicate, make it the default (the first view opens with the workspace), move it up or down, and delete it in two steps (ask, then confirm
 * within 60 seconds; nothing is deleted by the first click). The unsaved scratch query is always the first entry. Every refusal is a fixed sentence beside the list; a view's name is data in its own element.
 */
@Component({
  selector: 'app-savesphere-view-list',
  templateUrl: './savesphere-view-list.html',
})
export class SaveSphereViewList {
  protected readonly store = inject(SaveSphereViewsStore);

  protected readonly renamingId = signal<string | null>(null);
  protected readonly message = signal<string | null>(null);

  protected deleting(id: string): boolean {
    const flow = this.store.deleteFlow();
    return flow.request?.viewId === id && flow.phase !== 'idle' && flow.phase !== 'done';
  }

  protected startRename(id: string): void {
    this.message.set(null);
    this.renamingId.set(id);
  }

  protected async commitRename(id: string, event: Event): Promise<void> {
    const text = (event.target as HTMLInputElement).value;
    const refusal = await this.store.rename(id, text);
    this.message.set(refusal);
    if (refusal === null) this.renamingId.set(null);
  }

  protected onRenameKeydown(id: string, event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      this.renamingId.set(null);
      this.message.set(null);
    } else if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      void this.commitRename(id, event);
    }
  }

  protected async act(action: Promise<string | null>): Promise<void> {
    this.message.set(await action);
  }
}
