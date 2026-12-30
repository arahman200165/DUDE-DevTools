import type { PublicLinkAttachment } from '@dude-devtools/contracts/hub';
import type { Db } from '@dude-devtools/sqlite-store';
import type { BlobStore } from '../../blobs/blob-store.js';
import { getBlobRow } from '../../blobs/registry.js';
import { guestAttachmentList } from './guest-files.js';
import { SNIFF_BYTES, STRIP_MAX_BYTES, planStrippedImage, sniffImage, strippedStream } from './image-metadata.js';
import type { StripPlan, StripType } from './image-metadata.js';

/**
 * The files of a public link's item (32-SS6, Milestone 1062, PD-277): the guest's list with what a link that removes photo metadata changes, and the bytes to serve instead of a stored image. It decides nothing
 * about access.
 */
const CLEANABLE = new Set(['image/jpeg', 'image/png', 'image/webp']);

export function publicAttachmentList(db: Db, itemId: string, stripMetadata: boolean): PublicLinkAttachment[] {
  return guestAttachmentList(db, itemId).map((file) => {
    const image = file.mediaType.toLowerCase().startsWith('image/');
    const available = !stripMetadata || !image || CLEANABLE.has(file.mediaType.toLowerCase());
    const { sha256, size, ...rest } = file;
    return { ...rest, available, ...(stripMetadata && image ? {} : { size }), ...(available && sha256 !== undefined ? { sha256 } : {}) };
  });
}

export type PublicImage =
  /** Serve the stored bytes: not an image. */
  | { status: 'as-stored' }
  /** Serve these instead. */
  | { status: 'clean'; mediaType: StripType; source: { size: number; open(range?: { start: number; end: number }): ReturnType<BlobStore['open']> } }
  /** An image that cannot be cleaned: not served. */
  | { status: 'refused' }
  /** The stored bytes cannot be read right now. */
  | { status: 'unavailable' };

/** How many plans are kept (the blob a hash names never changes) and how many files are read for one at a time. */
const PLANS_KEPT = 256;
const PARSES_AT_ONCE = 2;

export function createImageCleaner(): (input: { db: Db; blobs: BlobStore; sha256: string; mediaType: string }) => Promise<PublicImage> {
  const plans = new Map<string, StripPlan | null>();
  const pending = new Map<string, Promise<StripPlan | null>>();
  const waiting: Array<() => void> = [];
  let running = 0;

  async function read(blobs: BlobStore, sha256: string, range?: { start: number; end: number }): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const chunk of await blobs.open(sha256, range)) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks);
  }

  async function plan(blobs: BlobStore, sha256: string, type: StripType): Promise<StripPlan | null> {
    const known = plans.get(sha256);
    if (known !== undefined) return known;
    let parse = pending.get(sha256);
    if (parse === undefined) {
      parse = (async () => {
        while (running >= PARSES_AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve));
        running += 1;
        try {
          const made = planStrippedImage(await read(blobs, sha256), type);
          if (plans.size >= PLANS_KEPT) plans.delete(plans.keys().next().value!);
          plans.set(sha256, made);
          return made;
        } finally {
          running -= 1;
          waiting.shift()?.();
          pending.delete(sha256);
        }
      })();
      pending.set(sha256, parse);
    }
    return parse;
  }

  return async ({ db, blobs, sha256, mediaType }) => {
    const blob = getBlobRow(db, sha256);
    if (blob === undefined || blob.state !== 'ok' || blob.size === 0) return { status: 'unavailable' };
    try {
      // What the bytes are decides, not what the upload called them.
      const sniffed = sniffImage(await read(blobs, sha256, { start: 0, end: Math.min(blob.size, SNIFF_BYTES) - 1 }));
      if (sniffed === 'other-image' || (sniffed === null && mediaType.toLowerCase().startsWith('image/'))) return { status: 'refused' };
      if (sniffed === null) return { status: 'as-stored' };
      const made = blob.size > STRIP_MAX_BYTES ? null : await plan(blobs, sha256, sniffed);
      if (made === null) return { status: 'refused' };
      return {
        status: 'clean', mediaType: sniffed,
        source: { size: made.size, open: async (range) => strippedStream(made, (part) => blobs.open(sha256, part), range) },
      };
    } catch {
      return { status: 'unavailable' };
    }
  };
}
