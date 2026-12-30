import { Injectable, inject } from '@angular/core';
import { CardPreviewCache, type CardThumbRef } from '@dude-devtools/savesphere-canvas';
import { PLATFORM_BRIDGE } from '../../platform/platform-bridge.adapter';
import { SaveSphereImages } from '../savesphere-images.service';
import type { ImageUrlCache } from '../savesphere-image-cache';
import { SAVESPHERE } from '../savesphere.token';
import { createReplicaChangeFeed } from './card-change-feed';
import { textFromMarkdown, textFromNoteState } from './card-note-text';
import { createPortCardPreviewSource } from './card-preview-source';

/** At most this many items' attachment URL caches are alive at once in one canvas session (a card with a thumbnail opens one); the oldest is destroyed first. */
const MAX_THUMB_OWNERS = 24;

/** One canvas's card previews: the bounded cache, the thumbnail resolver and its teardown. */
export interface CardPreviewSession {
  readonly cache: CardPreviewCache;
  /** An object URL for a card's image thumbnail, or null (a PDF page thumbnail is not drawn on the web). */
  thumbnail(ref: CardThumbRef): Promise<string | null>;
  destroy(): void;
}

/**
 * Card previews and the "Add item card" hook for the canvas page (32-SS4, Milestone 993, PD-234). `createSession()` gives one canvas its own bounded preview cache (per-session, never persisted, never shared
 * between canvases) over the SaveSphere port: Hub web reads items and note bodies through the owner's cookie, the desktop through its replica. A vault item is never asked of any of them.
 */
@Injectable({ providedIn: 'root' })
export class SaveSphereCanvasCards {
  private readonly port = inject(SAVESPHERE);
  private readonly images = inject(SaveSphereImages);
  private readonly bridge = inject(PLATFORM_BRIDGE);

  createSession(): CardPreviewSession {
    const port = this.port;
    const images = this.images;
    const owners = new Map<string, string>(); // sha256 -> the item whose attachment it is
    const caches = new Map<string, ImageUrlCache>(); // item -> its URL cache, oldest first
    const noteText = (): ((id: string) => Promise<string>) | undefined => {
      if (port.readNoteState !== undefined) {
        const read = port.readNoteState.bind(port);
        return async (id) => textFromNoteState(await read(id), (target) => port.getItem(target).then((item) => item.title, () => null));
      }
      if (port.replica !== undefined) {
        return async (id) => {
          const { replicaDocToBody } = await import('../mirror/mirror-payload-builder');
          return textFromMarkdown(await replicaDocToBody(() => this.bridge.get()?.savesphere)(id));
        };
      }
      return undefined;
    };
    const text = noteText();
    const source = createPortCardPreviewSource({
      port,
      ...(text === undefined ? {} : { noteText: text }),
      ...(port.replica === undefined ? {} : { changes: createReplicaChangeFeed(port.replica) }),
      onThumbnail: (sha, itemId) => owners.set(sha, itemId),
    });
    const cache = new CardPreviewCache(source);
    return {
      cache,
      async thumbnail(ref) {
        if (ref.kind !== 'image') return null;
        const itemId = owners.get(ref.sha256);
        if (itemId === undefined) return null;
        let urls = caches.get(itemId);
        if (urls === undefined) {
          if (caches.size >= MAX_THUMB_OWNERS) {
            const oldest = caches.keys().next().value as string;
            caches.get(oldest)?.destroy();
            caches.delete(oldest);
          }
          caches.set(itemId, (urls = createUrls(itemId)));
        }
        try {
          return await urls.resolve(ref.sha256);
        } catch {
          return null;
        }
      },
      destroy() {
        cache.dispose();
        for (const urls of caches.values()) urls.destroy();
        caches.clear();
        owners.clear();
      },
    };
    function createUrls(itemId: string): ImageUrlCache {
      return images.createUrlCache(itemId);
    }
  }
}
