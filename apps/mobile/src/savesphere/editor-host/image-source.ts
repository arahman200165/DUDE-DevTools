import { BRIDGE_IMAGE_CHUNK_BYTES, BRIDGE_IMAGE_MAX_BYTES, bytesToBase64, type BridgeImageError, type BridgeImageType, type ToEditorMessage } from '@dude-devtools/savesphere/bridge/index';
import { isNoteLikeItemType } from '@dude-devtools/savesphere/item';
import { sniffImageHeader, validateImageFile } from '@dude-devtools/savesphere/image-file';
import type { AttachmentRow } from '../query';
import type { ReplicaItem } from '../types';

/**
 * The bytes of an `image` node for the Android editor (32-SS4, Milestone 972, PD-223, PD-236). The WebView has no network (`connect-src 'none'`), so it asks over the bridge for the picture of an
 * attachment by SHA-256 and this module answers from the replica. Pure: the replica, the blob files and the engine are ports, so a node spec runs it over fakes.
 *
 * The rules, in order, each a closed answer for the WebView (`BridgeImageError`):
 * - only an attachment of THE OPEN ITEM, live (not trashed), found by hash among that item's own attachments: a hash that names another item's blob, a vault item (the replica holds none and
 *   a note or a canvas is the only item type an image lives in) or no attachment at all is `not-attached`, whatever blob happens to be on the phone;
 * - the recorded size over the PD-236 50 MiB is `too-large` before anything is read;
 * - bytes not on this phone are fetched through the same resumable, hash-verified download the sync uses (`fetchAttachment`); when that cannot run (offline, no session) it is `not-cached`,
 *   which the page retries a few times later;
 * - the type is re-read from the bytes (the stored media type and name are never believed) and must be PNG, JPEG, GIF or WebP within the PD-236 header limits; SVG, which can carry script,
 *   is `type`.
 */
export interface ImageSourceDeps {
  readonly replica: {
    getItem(itemId: string): Promise<Pick<ReplicaItem, 'type'> | null>;
    listAttachments(itemId: string): Promise<readonly AttachmentRow[]>;
    touchBlob?(sha256: string): Promise<unknown>;
  };
  readonly files: { read(sha256: string, offset: number, length: number): Promise<Uint8Array | null> };
  /** The sync engine's on-demand download while a device session exists, else null. */
  readonly fetchAttachment: () => ((attachmentId: string) => Promise<unknown>) | null;
}

export type ImageSourceResult = { readonly ok: true; readonly mime: BridgeImageType; readonly bytes: Uint8Array } | { readonly ok: false; readonly reason: BridgeImageError };

const SHA256 = /^[0-9a-f]{64}$/;
const READ_PIECE_BYTES = 2 * 1024 * 1024;
const refuse = (reason: BridgeImageError): ImageSourceResult => ({ ok: false, reason });

async function readWhole(deps: ImageSourceDeps, sha256: string, size: number): Promise<Uint8Array | null> {
  const out = new Uint8Array(size);
  let at = 0;
  while (at < size) {
    const piece = await deps.files.read(sha256, at, Math.min(READ_PIECE_BYTES, size - at));
    if (piece === null || piece.byteLength === 0) return null;
    out.set(piece.subarray(0, Math.min(piece.byteLength, size - at)), at);
    at += piece.byteLength;
  }
  return out;
}

export async function loadNoteImage(deps: ImageSourceDeps, itemId: string, sha256: string): Promise<ImageSourceResult> {
  try {
    if (!SHA256.test(sha256)) return refuse('not-attached');
    const item = await deps.replica.getItem(itemId);
    // an `image` node lives in a note, an `image` element on a canvas (Milestone 994 part B): both are attachments of the open item
    if (item === null || (!isNoteLikeItemType(item.type) && item.type !== 'canvas')) return refuse('not-attached');
    const attachment = (await deps.replica.listAttachments(itemId)).find(a => a.itemId === itemId && a.sha256 === sha256 && a.trashedAt === null);
    if (attachment === undefined) return refuse('not-attached');
    if (!Number.isSafeInteger(attachment.size) || attachment.size < 1) return refuse('type');
    if (attachment.size > BRIDGE_IMAGE_MAX_BYTES) return refuse('too-large');
    let bytes = attachment.blob === 'present' ? await readWhole(deps, sha256, attachment.size) : null;
    if (bytes === null) {
      const fetch = deps.fetchAttachment();
      if (fetch === null) return refuse('not-cached');
      try { await fetch(attachment.id); } catch { return refuse('not-cached'); }
      bytes = await readWhole(deps, sha256, attachment.size);
      if (bytes === null) return refuse('not-cached');
    }
    const header = sniffImageHeader(bytes);
    if (header === null) return refuse('type');
    const check = validateImageFile({ name: 'image', size: bytes.byteLength, type: '' }, bytes);
    if (!check.ok) return refuse(check.problem === 'too-large' || check.problem === 'dimensions' ? 'too-large' : 'type');
    try { await deps.replica.touchBlob?.(sha256); } catch { /* the LRU stamp is a courtesy */ }
    return { ok: true, mime: header.mediaType, bytes };
  } catch {
    return refuse('unavailable');
  }
}

/** The `image-data` frames of one answer, in order: every chunk but the last holds exactly `BRIDGE_IMAGE_CHUNK_BYTES`. */
export function imageDataMessages(requestId: string, sha256: string, mime: BridgeImageType, bytes: Uint8Array): ToEditorMessage[] {
  const count = Math.max(1, Math.ceil(bytes.byteLength / BRIDGE_IMAGE_CHUNK_BYTES));
  const out: ToEditorMessage[] = [];
  for (let index = 0; index < count; index++) {
    out.push({
      type: 'image-data', requestId, sha256, mime, index, count, totalBytes: bytes.byteLength,
      dataBase64: bytesToBase64(bytes.subarray(index * BRIDGE_IMAGE_CHUNK_BYTES, (index + 1) * BRIDGE_IMAGE_CHUNK_BYTES)),
    });
  }
  return out;
}
