import type { SaveSphereAttachment } from '@dude-devtools/contracts/hub';
import type { SaveSphereAttachmentWithCopy } from './savesphere.port';
import { formatBudget } from './savesphere-replica-settings';
import { formatBytes, saveSphereBlobHref } from './savesphere-view-model';

/**
 * The pure half of the attachments UI (Milestone 872, chunk B; PD-156, PD-167): how an attachment row reads, what the owner may do with it, and which of
 * them may be shown in place. The preview policy MIRRORS `saveSphereBlobServing` of `@dude-devtools/contracts/hub` (a spec asserts they agree over every inline type and
 * a set of hostile ones), so this eager file need not import the contracts runtime: the Hub is the authority and sends everything else as a download.
 */

/** Only these are inert in a browser; every one may be shown in place. Mirrors `SAVESPHERE_INLINE_MEDIA_TYPES`. */
export const INLINE_MEDIA_TYPES: readonly string[] = [
  'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp',
  'audio/mpeg', 'audio/ogg', 'audio/wav', 'audio/webm', 'audio/mp4', 'audio/aac', 'audio/flac',
  'video/mp4', 'video/webm', 'video/ogg',
  'text/plain',
];

/** `image` `audio` `video` embed in place; `text` opens in a tab (disposition inline); `svg` and `none` are download-only (an SVG can carry script). */
export type PreviewKind = 'image' | 'audio' | 'video' | 'text' | 'svg' | 'none';

export function previewKindOf(mediaType: string): PreviewKind {
  const type = mediaType.toLowerCase();
  if (type === 'image/svg+xml') return 'svg';
  if (!INLINE_MEDIA_TYPES.includes(type)) return 'none';
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('audio/')) return 'audio';
  if (type.startsWith('video/')) return 'video';
  return 'text';
}

/** The same-origin URL that asks the Hub to serve the blob in place (honoured only for the inert types above). Null for a malformed hash. */
export function saveSphereInlineHref(sha256: string): string | null {
  const base = saveSphereBlobHref(sha256);
  return base === null ? null : `${base}?disposition=inline`;
}

export const ORIGINAL_CANNOT_BE_REMOVED = 'A file item’s own file cannot be removed on its own: it goes to the trash with its item.';

/** The largest attachment the page reads into memory to show or save from the desktop copy (a bigger one stays on disk; open it from the Hub). */
export const ATTACHMENT_OPEN_MAX_BYTES = 256 * 1024 * 1024;

// ---- The desktop copy: is the file on this device? --------------------------------------------------------------------------------------------------

/** What the page knows about the desktop copy when it words an attachment: whether the Hub is out of reach and what is left of the storage budget. */
export interface ReplicaAttachmentContext {
  readonly offline: boolean;
  /** Budget minus what is stored; null when unknown. */
  readonly freeBytes: number | null;
  readonly blobUrl?: (sha256: string) => string | null;
}

export type AttachmentAvailabilityKind = 'on-device' | 'not-downloaded' | 'needs-hub' | 'over-budget' | 'too-large';

export interface AttachmentAvailability {
  readonly kind: AttachmentAvailabilityKind;
  /** `On this device` or `Not downloaded`: text, never colour alone. */
  readonly label: string;
  /** The honest sentence under it; null when the file simply is here. */
  readonly note: string | null;
  /** Whether Save and Show preview may try (a file that cannot work here says why instead of offering a dead button). */
  readonly canOpen: boolean;
}

/**
 * How an attachment of the desktop copy reads (null for a Hub-backed row, which has no `localCopy`). A file on the device opens offline; one that is not downloaded
 * is fetched from the Hub only within the storage budget, so the words say what it needs (the Hub, or a larger budget) and never imply the bytes are here.
 */
export function attachmentAvailability(attachment: SaveSphereAttachmentWithCopy, context: ReplicaAttachmentContext): AttachmentAvailability | null {
  const copy = attachment.localCopy;
  if (copy === undefined) return null;
  if (copy === 'present') return { kind: 'on-device', label: 'On this device', note: null, canOpen: attachment.size <= ATTACHMENT_OPEN_MAX_BYTES };
  const label = 'Not downloaded';
  if (attachment.size > ATTACHMENT_OPEN_MAX_BYTES) {
    return { kind: 'too-large', label, note: 'Not downloaded, and larger than DUDE-DevTools opens in memory (256 MiB). Open it from the Hub in a browser.', canOpen: false };
  }
  if (context.offline) {
    return { kind: 'needs-hub', label, note: 'Not downloaded — needs the Hub. You are offline, so it cannot be fetched until you reconnect.', canOpen: false };
  }
  if (context.freeBytes !== null && attachment.size > context.freeBytes) {
    return {
      kind: 'over-budget',
      label,
      note: `Not downloaded — it may not fit what is left of your storage budget (${formatBudget(Math.max(0, context.freeBytes))} free). Increase the budget in Settings > Sync, or open it from the Hub.`,
      canOpen: true,
    };
  }
  return { kind: 'not-downloaded', label, note: 'Not downloaded — opening it fetches it from the Hub, within your storage budget.', canOpen: true };
}

export interface AttachmentRowModel {
  readonly id: string;
  readonly name: string;
  readonly mediaType: string;
  readonly sizeLabel: string;
  readonly isOriginal: boolean;
  readonly roleLabel: string;
  readonly trashed: boolean;
  readonly canTrash: boolean;
  readonly canRestore: boolean;
  readonly preview: PreviewKind;
  /** Where to show media in place; null for a trashed file (still downloadable, never loaded just by opening the page) or a download-only type. */
  readonly inlineHref: string | null;
  readonly downloadHref: string | null;
  /** Set only for the desktop copy: where the bytes are, and whether Save and Show preview can run. Hub rows keep their links and have `null` here. */
  readonly local: AttachmentAvailability | null;
}

export function toAttachmentRow(attachment: SaveSphereAttachment, context?: ReplicaAttachmentContext): AttachmentRowModel {
  const trashed = attachment.trashedAt !== null;
  const original = attachment.role === 'original';
  const preview = previewKindOf(attachment.mediaType);
  const local = attachmentAvailability(attachment as SaveSphereAttachmentWithCopy, context ?? { offline: false, freeBytes: null });
  const localUrl = context?.blobUrl;
  const downloadHref = local !== null ? null : localUrl ? localUrl(attachment.sha256) : saveSphereBlobHref(attachment.sha256);
  let inlineHref: string | null = null;
  if (!trashed && preview !== 'none' && preview !== 'svg' && local === null) {
    inlineHref = localUrl ? downloadHref : saveSphereInlineHref(attachment.sha256);
  }
  return {
    id: attachment.id,
    name: attachment.name,
    mediaType: attachment.mediaType,
    sizeLabel: formatBytes(attachment.size),
    isOriginal: original,
    roleLabel: original ? 'Original file' : 'Attachment',
    trashed,
    canTrash: !trashed && !original,
    canRestore: trashed,
    preview,
    // The desktop copy has no http route for the bytes: they are read over IPC into a Blob (`SaveSphereAttachmentFiles`), so no link is offered.
    inlineHref,
    downloadHref,
    local,
  };
}

/** Removed attachments are hidden unless the owner asks for them (the Hub list is read with `trashed: 'any'` once, and this filters it). */
export const visibleAttachments = (attachments: readonly SaveSphereAttachment[], showRemoved: boolean): readonly SaveSphereAttachment[] =>
  showRemoved ? attachments : attachments.filter((attachment) => attachment.trashedAt === null);

export const removedCount = (attachments: readonly SaveSphereAttachment[]): number => attachments.filter((attachment) => attachment.trashedAt !== null).length;

/** The file of a File item: its original attachment (the one that is not trashed, else any). */
export const originalOf = (attachments: readonly SaveSphereAttachment[]): SaveSphereAttachment | null =>
  attachments.find((attachment) => attachment.role === 'original' && attachment.trashedAt === null) ?? attachments.find((attachment) => attachment.role === 'original') ?? null;
