import { Injectable, signal } from '@angular/core';

/**
 * The audio and video players of the open item, by attachment id (32-SS5, Milestone 1030; PD-256). A player registers itself when it is created and leaves when it is destroyed, so the transcript panel can seek a
 * recording and follow its time without a DOM query or a reference to the file preview. One entry per attachment (a later player of the same file replaces the earlier one and the earlier one's removal is ignored).
 */
@Injectable({ providedIn: 'root' })
export class SaveSphereMediaRegistry {
  private readonly players = signal<ReadonlyMap<string, HTMLMediaElement>>(new Map());

  /** The player of a recording, or undefined while it has none on the page (a preview not shown yet). A signal read. */
  player(attachmentId: string | null): HTMLMediaElement | undefined {
    if (attachmentId === null) return undefined;
    return this.players().get(attachmentId);
  }

  /** The first player on the page, for a link that names no recording. */
  first(): { attachmentId: string; element: HTMLMediaElement } | undefined {
    for (const [attachmentId, element] of this.players()) return { attachmentId, element };
    return undefined;
  }

  register(attachmentId: string, element: HTMLMediaElement): void {
    this.players.update((current) => new Map(current).set(attachmentId, element));
  }

  unregister(attachmentId: string, element: HTMLMediaElement): void {
    this.players.update((current) => {
      if (current.get(attachmentId) !== element) return current;
      const next = new Map(current);
      next.delete(attachmentId);
      return next;
    });
  }
}
