import { Injectable, inject } from '@angular/core';
import { saveSphereInlineHref, previewKindOf } from '../../../core/savesphere/savesphere-attachments';
import { ImageUrlCache } from '../../../core/savesphere/savesphere-image-cache';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { SAVESPHERE } from '../../../core/savesphere/savesphere.token';
import { firstImageAttachment } from './gallery-model';

/** Attachment lists read at once (a gallery of 200 cards does not open 200 requests). */
export const COVER_LIST_CONCURRENCY = 4;

/** The same-origin `fetch` a gallery reads image bytes with. */
const sameOriginFetch: typeof fetch = (input, init) => fetch(input, init);

/**
 * The covers of a gallery's cards (32-SS5, Milestone 1012; PD-246): for an item with no usable cover property, its first image attachment, read through the AUTHENTICATED attachment path (the Hub's blob route with
 * the owner's cookie) as a `blob:` object URL, never a bare address. Attachment lists and image fetches are limited to a few at a time, an image is fetched once per SHA-256, and `destroy()` revokes every object
 * URL (the gallery provides one of these and destroys it with itself). Only raster images the Hub serves inline are shown; anything else is "no cover". Every failure is "no cover", never an error screen.
 */
@Injectable()
export class SaveSphereGalleryCovers {
  private readonly port = inject(SAVESPHERE);
  private readonly asked = new Map<string, Promise<{ readonly url: string; readonly name: string } | null>>();
  private readonly waiting: Array<() => void> = [];
  private running = 0;
  private fetcher: typeof fetch = sameOriginFetch;
  /** On a desktop the bytes come from the replica, which reads an attachment by its id. */
  private readonly attachmentIds = new Map<string, string>();
  private readonly cache = new ImageUrlCache({
    fetchBlob: async (sha256) => {
      const replica = this.port.replica;
      const attachmentId = this.attachmentIds.get(sha256);
      if (replica !== undefined && attachmentId !== undefined) {
        const blob = (await replica.readAttachment(attachmentId)).blob;
        if (previewKindOf(blob.type) !== 'image') throw new SaveSphereError('rejected', 'That attachment is not a picture the gallery shows.');
        return blob;
      }
      const href = this.port.blobUrl === undefined ? saveSphereInlineHref(sha256) : this.port.blobUrl(sha256);
      if (href === null) throw new SaveSphereError('rejected', 'That image has no valid address.');
      const response = await this.fetcher(href, { credentials: 'same-origin', headers: { Accept: 'image/*' } });
      if (!response.ok) throw new SaveSphereError(response.status === 404 ? 'not-found' : 'unreachable', 'The image could not be loaded.', undefined, response.status);
      const blob = await response.blob();
      if (previewKindOf(blob.type) !== 'image') throw new SaveSphereError('rejected', 'That attachment is not a picture the gallery shows.');
      return blob;
    },
    createUrl: (blob) => URL.createObjectURL(blob),
    revokeUrl: (url) => URL.revokeObjectURL(url),
  });

  /** A seam for specs. */
  useFetch(fetcher: typeof fetch): void {
    this.fetcher = fetcher;
  }

  /** The cover of an item: the object URL of its first image attachment, or null (no image, or it could not be read). Asked at most once per item. */
  coverOf(itemId: string): Promise<{ readonly url: string; readonly name: string } | null> {
    let pending = this.asked.get(itemId);
    if (pending === undefined) {
      pending = this.load(itemId);
      this.asked.set(itemId, pending);
    }
    return pending;
  }

  private async load(itemId: string): Promise<{ readonly url: string; readonly name: string } | null> {
    try {
      const attachments = await this.limited(() => this.port.listAttachments(itemId));
      const image = firstImageAttachment(attachments.attachments);
      if (image === null) return null;
      const found = attachments.attachments.find((attachment) => attachment.sha256 === image.sha256 && attachment.trashedAt === null);
      if (found !== undefined) this.attachmentIds.set(image.sha256, found.id);
      return { url: await this.cache.resolve(image.sha256), name: image.name };
    } catch {
      this.asked.delete(itemId);
      return null;
    }
  }

  private async limited<T>(work: () => Promise<T>): Promise<T> {
    if (this.running >= COVER_LIST_CONCURRENCY) await new Promise<void>((resolve) => this.waiting.push(resolve));
    this.running++;
    try {
      return await work();
    } finally {
      this.running--;
      this.waiting.shift()?.();
    }
  }

  destroy(): void {
    this.waiting.length = 0;
    this.cache.destroy();
  }
}
