import { SAVESPHERE_INLINE_MEDIA_TYPES } from '@dude-devtools/contracts/hub';
import type { SaveSphereGuestAttachment } from '@dude-devtools/contracts/hub';
import type { Db } from '@dude-devtools/sqlite-store';
import { liveLayers } from './guest-copy.js';

/**
 * The files of a shared item (32-SS6, Milestone 1058, PD-273). A file is told and served only as an attachment of an item the guest was given, by the attachment's id: a hash grants nothing. A trashed
 * attachment does not exist here. It decides nothing about access; the caller has asked the grant resolver about the item first.
 */

/** The types a reader shows: the owner's inline images, audio and video, and PDF. Never SVG, HTML or anything else that can run. */
const VIEWABLE = new Set<string>([...SAVESPHERE_INLINE_MEDIA_TYPES.filter((type) => /^(image|audio|video)\//.test(type)), 'application/pdf']);
export const isGuestViewable = (mediaType: string): boolean => VIEWABLE.has(mediaType.toLowerCase());
export interface GuestFile {
  id: string;
  name: string;
  mediaType: string;
  size: number;
  role: 'original' | 'attachment';
  createdAt: string;
  sha256: string;
}

const SELECT = 'SELECT id, name, media_type AS mediaType, size, role, created_at AS createdAt, blob_sha256 AS sha256 FROM attachments WHERE item_id = ? AND trashed_at IS NULL';

export const guestFiles = (db: Db, itemId: string): GuestFile[] =>
  db.prepare(`${SELECT} ORDER BY (role = 'original') DESC, created_at, id`).all(itemId) as unknown as GuestFile[];

/** One live attachment OF THIS ITEM, or undefined. */
export const guestFile = (db: Db, itemId: string, attachmentId: string): GuestFile | undefined =>
  db.prepare(`${SELECT} AND id = ?`).get(itemId, attachmentId) as unknown as GuestFile | undefined;

export function guestAttachmentList(db: Db, itemId: string): SaveSphereGuestAttachment[] {
  const layers = new Map(liveLayers(db, itemId).map((layer) => [layer.attachmentId, layer.docId]));
  return guestFiles(db, itemId).map((file) => ({
    id: file.id, name: file.name, mediaType: file.mediaType, size: file.size, role: file.role, createdAt: file.createdAt, annotationDocId: layers.get(file.id) ?? null,
    ...(isGuestViewable(file.mediaType) && file.mediaType.toLowerCase().startsWith('image/') ? { sha256: file.sha256 } : {}),
  }));
}
