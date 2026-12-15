import { emptyPreview, type CardPreview, type CardPreviewSource, type CardTypeKey } from '@dude-devtools/savesphere-canvas';
import { SaveSphereError, type SaveSpherePort } from '../savesphere.port';
import type { SaveSphereReplicaChangeFeed } from './card-change-feed';

/** An image a card may show as a thumbnail: a raster type the browser decodes in an `<img>`, never SVG (script-capable) and never a document. */
const THUMB_MEDIA = /^image\/(png|jpeg|gif|webp|avif|bmp)$/i;
const PDF_MEDIA = /^application\/pdf$/i;
const TYPES: ReadonlySet<string> = new Set<CardTypeKey>(['note', 'file', 'bookmark', 'canvas', 'task', 'journal', 'flashcard', 'person', 'event']);

export interface PortCardPreviewSourceOptions {
  readonly port: SaveSpherePort;
  /**
   * The first lines of a note, for hosts that can read its body (Hub web: the merged document; desktop: the replica's document). Optional and best effort: a failure leaves a title and tags, never an `unavailable`
   * card (the item itself was read).
   */
  readonly noteText?: (itemId: string) => Promise<string>;
  /** Pushed changes of the data behind the port (the desktop replica's feed); without it the Hub web card refreshes when the canvas opens or the owner acts on the card. */
  readonly changes?: SaveSphereReplicaChangeFeed;
  /** Told which item owns a thumbnail, so the view can read the blob through that item's attachments. */
  readonly onThumbnail?: (sha256: string, itemId: string) => void;
}

/**
 * Card previews from the SaveSphere data port (32-SS4, Milestone 993, PD-234), for Hub web and the desktop alike: the item row (title, type, tags, trash state), the first lines of a note, and the image or PDF
 * attachment of a file item as a thumbnail REFERENCE (its SHA-256). A vault item is never asked of this source (the cache answers a vault card itself) and the ordinary routes do not know a vault id, so a card
 * that points at one reads as a deleted item rather than leaking anything. Every failure is a closed state: a missing item is `tombstone`, an unreachable Hub is `unavailable`.
 */
export function createPortCardPreviewSource(options: PortCardPreviewSourceOptions): CardPreviewSource {
  const { port } = options;
  return {
    async get(itemId: string): Promise<CardPreview> {
      let item;
      try {
        item = await port.getItem(itemId);
      } catch (error) {
        if (error instanceof SaveSphereError && error.kind === 'not-found') return emptyPreview(itemId, 'tombstone');
        return emptyPreview(itemId, 'unavailable');
      }
      const type: CardTypeKey = TYPES.has(item.type) ? (item.type as CardTypeKey) : 'note';
      const base = { itemId, title: item.title, type, tags: item.tags.slice(0, 3) };
      if (item.trashedAt !== null) return { state: 'trashed', ...base };
      const preview: CardPreview = { state: 'ready', ...base };
      if (type === 'note' && options.noteText !== undefined) {
        try {
          const text = await options.noteText(itemId);
          if (text !== '') preview.text = text;
        } catch {
          // a body that cannot be read leaves the card with its title and tags
        }
      } else if (type === 'file') {
        try {
          const attachments = await port.listAttachments(itemId);
          const live = attachments.attachments.filter((a) => a.trashedAt === null);
          const image = live.find((a) => THUMB_MEDIA.test(a.mediaType));
          const pdf = image === undefined ? live.find((a) => PDF_MEDIA.test(a.mediaType)) : undefined;
          if (image !== undefined) {
            preview.thumb = { kind: 'image', sha256: image.sha256 };
            options.onThumbnail?.(image.sha256, itemId);
          } else if (pdf !== undefined) preview.thumb = { kind: 'pdf-page', sha256: pdf.sha256, page: 0 };
        } catch {
          // no thumbnail: the card shows the title
        }
      }
      return preview;
    },
    subscribe(itemId: string, callback: () => void): () => void {
      return options.changes?.subscribe(itemId, callback) ?? (() => undefined);
    },
  };
}
