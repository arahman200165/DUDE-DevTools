import { Injectable, InjectionToken, inject } from '@angular/core';
import type { SaveSphereAttachment } from '@dude-devtools/contracts/hub';
import { IMAGE_HEADER_BYTES, sniffImageHeader, validateImageFile } from '@dude-devtools/savesphere-editor';
import { saveSphereInlineHref } from './savesphere-attachments';
import { ImageUrlCache } from './savesphere-image-cache';
import { mapSaveSphereError } from './savesphere-errors';
import { SaveSphereError } from './savesphere.port';
import { SAVESPHERE } from './savesphere.token';
import { SaveSphereStore } from './savesphere.store';

/** The same-origin `fetch` the Hub-served page reads attachment bytes with (a seam for specs). */
export const SAVESPHERE_IMAGE_FETCH = new InjectionToken<typeof fetch>('DUDE-DevTools SaveSphere image fetch', {
  providedIn: 'root',
  factory: () => (input, init) => fetch(input, init),
});

/**
 * Images in a note (Milestone 972; PD-223, PD-236), for the lazy editor chunk only (it imports the editor package; never import this from an eager file).
 *
 *  - `addImage` validates a pasted, dropped or picked file against the PD-236 limits (type, 50 MiB, 10,000 px a side, 40 megapixels, from the file's own header), then adds it as an
 *    attachment of the note through the existing resumable upload and attach calls. Nothing is inserted into the note here: the caller inserts the `image` node only when this resolves,
 *    so a refusal or a failed upload leaves no half-inserted image (an uploaded attachment that no node references stays an ordinary attachment of the note, listed with its files).
 *  - `createUrlCache` gives an editor session its `resolveImageSrc`: the bytes of an attachment of THIS note, read through the authenticated attachment path (the Hub's blob route with the
 *    owner's cookie, or the desktop replica over IPC), as a `blob:` object URL, cached for the session.
 */
@Injectable({ providedIn: 'root' })
export class SaveSphereImages {
  private readonly port = inject(SAVESPHERE);
  private readonly store = inject(SaveSphereStore);
  private readonly fetcher = inject(SAVESPHERE_IMAGE_FETCH);

  /** Files can be added (a Hub operation: the desktop copy shows images but cannot upload them). */
  readonly canAdd = this.store.canUploadFiles;

  async addImage(itemId: string, file: File, signal?: AbortSignal): Promise<{ readonly attachment: SaveSphereAttachment; readonly alt: string }> {
    if (!this.canAdd) throw new SaveSphereError('unavailable', 'Adding an image needs your Hub. This copy of the note can show images but not add them.');
    const bytes = new Uint8Array(await file.slice(0, IMAGE_HEADER_BYTES).arrayBuffer());
    const check = validateImageFile(file, bytes);
    if (!check.ok) throw new SaveSphereError('rejected', check.message);
    // A pasted screenshot can come without a name; the attachment needs one and an extension the Hub's type check can read.
    const named = file.name.trim() === '' ? new File([file], `pasted-image.${check.header.mediaType.slice(6).replace('jpeg', 'jpg')}`, { type: check.header.mediaType }) : file;
    try {
      const uploaded = await this.port.uploadFile(named, signal === undefined ? {} : { signal });
      const attachment = await this.port.addAttachment(itemId, { uploadId: uploaded.uploadId });
      this.store.adoptAttachment(attachment);
      return { attachment, alt: check.alt === '' ? 'Image' : check.alt };
    } catch (error) {
      throw mapSaveSphereError(error);
    }
  }

  /** Records the linked-image upgrade in the Hub's audit. Best effort: the note is already changed, so a failure says nothing. */
  reportLinkedImagesShown(count: number): void {
    void this.port.reportLinkedImagesShown?.(count).catch(() => undefined);
  }

  /** The note's attachments (live and removed), for the linked-image scan. */
  async attachmentsOf(itemId: string): Promise<readonly SaveSphereAttachment[]> {
    return (await this.port.listAttachments(itemId, { trashed: 'any' })).attachments;
  }

  /** One editor session's cache: object URLs for the bytes of this note's attachments. Call `destroy()` when the editor closes. */
  createUrlCache(itemId: string): ImageUrlCache {
    const replica = this.port.replica;
    let ids: Map<string, string> | null = null;
    const attachmentId = async (sha256: string, refresh: boolean): Promise<string | undefined> => {
      if (ids === null || (refresh && !ids.has(sha256))) {
        ids = new Map();
        for (const attachment of await this.attachmentsOf(itemId)) if (!ids.has(attachment.sha256) || attachment.trashedAt === null) ids.set(attachment.sha256, attachment.id);
      }
      return ids.get(sha256);
    };
    const fetchBlob = async (sha256: string): Promise<Blob> => {
      let blob: Blob;
      if (replica !== undefined) {
        const id = (await attachmentId(sha256, false)) ?? (await attachmentId(sha256, true));
        if (id === undefined) throw new SaveSphereError('not-found', 'That image is not an attachment of this note.');
        blob = (await replica.readAttachment(id)).blob;
      } else {
        const localUrl = this.port.blobUrl;
        if (localUrl !== undefined && (await attachmentId(sha256, true)) === undefined) {
          throw new SaveSphereError('not-found', 'That image is not an attachment of this note.');
        }
        const href = localUrl === undefined ? saveSphereInlineHref(sha256) : localUrl(sha256);
        if (href === null) throw new SaveSphereError('rejected', 'That image has no valid address.');
        const response = await this.fetcher(href, { credentials: 'same-origin', headers: { Accept: 'image/*' } });
        if (!response.ok) throw new SaveSphereError(response.status === 404 ? 'not-found' : 'unreachable', 'The image could not be loaded.', undefined, response.status);
        blob = await response.blob();
      }
      // The Hub types an inline image itself; the page re-reads the type from the bytes so a mislabelled body is never given an image URL it was not.
      const header = sniffImageHeader(new Uint8Array(await blob.slice(0, IMAGE_HEADER_BYTES).arrayBuffer()));
      const type = header?.mediaType ?? blob.type;
      if (!type.startsWith('image/') || type === 'image/svg+xml') throw new SaveSphereError('rejected', 'That attachment is not a picture the editor shows.');
      return blob.type === type ? blob : new Blob([blob], { type });
    };
    return new ImageUrlCache({ fetchBlob, createUrl: blob => URL.createObjectURL(blob), revokeUrl: url => URL.revokeObjectURL(url) });
  }
}
