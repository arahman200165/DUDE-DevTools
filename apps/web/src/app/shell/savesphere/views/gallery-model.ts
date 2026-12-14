import type { SaveSphereAttachment } from '@dude-devtools/contracts/hub';
import { previewKindOf } from '../../../core/savesphere/savesphere-attachments';

/**
 * The pure rules of the gallery view's cover (32-SS5, Milestone 1012; PD-246): a card shows the cover property's image when the view has one and the item has a usable address there, else the item's first image
 * attachment, else a placeholder with the type's icon. Only the raster types the Hub serves inline are shown (never an SVG, which can carry script, and never a document), and a cover property is drawn only when
 * its value is an `http` or `https` address. Pure: no signal, no Hub, no network.
 */

export type CoverChoice =
  | { readonly kind: 'url'; readonly url: string }
  | { readonly kind: 'attachment'; readonly sha256: string; readonly name: string }
  | { readonly kind: 'none' };

/** The first live attachment whose type is an image the page may show in place, in the order the Hub lists them. */
export function firstImageAttachment(attachments: readonly Pick<SaveSphereAttachment, 'trashedAt' | 'mediaType' | 'sha256' | 'name'>[]): { readonly sha256: string; readonly name: string } | null {
  const found = attachments.find((attachment) => attachment.trashedAt === null && previewKindOf(attachment.mediaType) === 'image');
  return found === undefined ? null : { sha256: found.sha256, name: found.name };
}

/** The address a cover property can be drawn from: an `http` or `https` URL, or null (a `mailto:` address, a script or a malformed value is not an image address). */
export function coverUrlOf(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

/** The cover of one item: the cover property's address, else the first image attachment (`attachments` null while they have not been read), else none. */
export function selectCover(input: { readonly coverValue: unknown; readonly attachments: readonly Pick<SaveSphereAttachment, 'trashedAt' | 'mediaType' | 'sha256' | 'name'>[] | null }): CoverChoice {
  const url = coverUrlOf(input.coverValue);
  if (url !== null) return { kind: 'url', url };
  const image = input.attachments === null ? null : firstImageAttachment(input.attachments);
  return image === null ? { kind: 'none' } : { kind: 'attachment', ...image };
}

/** Whether the attachments must be read to know the cover (no usable cover property value). */
export const needsAttachments = (coverValue: unknown): boolean => coverUrlOf(coverValue) === null;
