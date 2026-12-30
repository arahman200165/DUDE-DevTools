import type { Readable } from 'node:stream';
import type { FastifyReply } from 'fastify';
import { SAVESPHERE_BLOB_MAX_CONCURRENT_STREAMS, parseStandbyRange, saveSphereBlobServing, saveSphereContentDisposition } from '@dude-devtools/contracts/hub';
import type { HubErrorCode, SaveSphereBlobDisposition, SaveSphereBlobServing, SaveSphereErrorReason } from '@dude-devtools/contracts/hub';
import type { BlobStore } from '../../blobs/blob-store.js';
import { getBlobRow } from '../../blobs/registry.js';
import { SaveSphereError } from '../../savesphere/context.js';
import type { SaveSphereErrorCode } from '../../savesphere/context.js';
import { DocError } from '../../savesphere/docs/doc-store.js';
import type { DocErrorCode } from '../../savesphere/docs/doc-store.js';
import type { NotesServices } from '../../savesphere/index.js';
import { sniffImage } from '../../savesphere/capture/link-metadata.js';

/**
 * What the owner routes (`savesphere.ts`, Milestone 867) and the device replica routes (`savesphere-replica.ts`, Milestone 876) share: the SaveSphere error
 * envelope, the mapping of service and document-store refusals to a status, strict base64, and the blob streaming logic (ETag/304, one `Range`, the per-principal
 * stream limit, the content-type policy), so the two credentials can never serve a blob differently.
 */
export const SAVESPHERE_UNAVAILABLE_MESSAGE = 'SaveSphere storage is not set up on this Hub yet. Run "dude-devtools-hub provision" first.';

/** The refusals only the structure services raise (32-SS5, Milestone 1007): they are not metadata-operation rejections, so they are not in `SERVICE_FAILURES` (whose keys are pinned to the replica's reject reasons). */
export type StructureErrorCode = 'name-taken' | 'builtin-protected' | 'type-has-items' | 'invalid-config' | 'invalid-formula' | 'kind-change-requires-preview' | 'unknown-property' | 'computed-property' | 'invalid-value' | 'stale-plan' | 'invalid-query' | 'smart-collection-readonly' | 'not-smart-collection' | 'saved-search-in-use' | 'stale-proposal' | 'proposal-decided';

export const SERVICE_FAILURES: Record<Exclude<SaveSphereErrorCode, StructureErrorCode>, { status: number; code: HubErrorCode }> = {
  invalid: { status: 400, code: 'bad-request' },
  'not-found': { status: 404, code: 'not-found' },
  exists: { status: 409, code: 'conflict' },
  'vault-type': { status: 400, code: 'bad-request' },
  'type-immutable': { status: 409, code: 'conflict' },
  cycle: { status: 409, code: 'conflict' },
  'depth-exceeded': { status: 400, code: 'bad-request' },
  'limit-exceeded': { status: 400, code: 'bad-request' },
  'stale-revision': { status: 409, code: 'conflict' },
  'tag-exists': { status: 409, code: 'conflict' },
  'upload-not-complete': { status: 409, code: 'conflict' },
};

export const STRUCTURE_FAILURES: Record<StructureErrorCode, { status: number; code: HubErrorCode }> = {
  'name-taken': { status: 409, code: 'conflict' },
  'builtin-protected': { status: 409, code: 'conflict' },
  'type-has-items': { status: 409, code: 'conflict' },
  'invalid-config': { status: 400, code: 'bad-request' },
  'invalid-formula': { status: 400, code: 'bad-request' },
  'kind-change-requires-preview': { status: 409, code: 'conflict' },
  'unknown-property': { status: 409, code: 'conflict' },
  'computed-property': { status: 409, code: 'conflict' },
  'invalid-value': { status: 400, code: 'bad-request' },
  'stale-plan': { status: 409, code: 'conflict' },
  'invalid-query': { status: 400, code: 'bad-request' },
  'smart-collection-readonly': { status: 409, code: 'conflict' },
  'not-smart-collection': { status: 409, code: 'conflict' },
  'saved-search-in-use': { status: 409, code: 'conflict' },
  'stale-proposal': { status: 409, code: 'conflict' },
  'proposal-decided': { status: 409, code: 'conflict' },
};

/** The status and envelope code of a service refusal (the structure reasons included). */
export const failureOf = (code: SaveSphereErrorCode): { status: number; code: HubErrorCode } =>
  code in STRUCTURE_FAILURES ? STRUCTURE_FAILURES[code as StructureErrorCode] : SERVICE_FAILURES[code as Exclude<SaveSphereErrorCode, StructureErrorCode>];

export const DOC_FAILURES: Record<DocErrorCode, { status: number; code: HubErrorCode }> = {
  'not-found': { status: 404, code: 'not-found' },
  'unsupported-type': { status: 409, code: 'conflict' },
  'update-too-large': { status: 413, code: 'payload-too-large' },
  'doc-too-large': { status: 413, code: 'payload-too-large' },
  'batch-too-large': { status: 413, code: 'payload-too-large' },
  'invalid-update': { status: 400, code: 'bad-request' },
};

/** The annotation-layer answer: the store returns the `doc_id` (`pdf-annotations:<attachmentId>:<sha256>`), the route adds the ids and the exact bytes it names. */
export const annotationLayerBody = (itemId: string, attachmentId: string, layer: { docId: string; created: boolean }): { itemId: string; attachmentId: string; docId: string; sourceSha256: string; created: boolean } =>
  ({ itemId, attachmentId, docId: layer.docId, sourceSha256: layer.docId.slice(layer.docId.lastIndexOf(':') + 1), created: layer.created });

export const saveSphereFail = (reply: FastifyReply, status: number, code: HubErrorCode, message: string, reason?: SaveSphereErrorReason): FastifyReply =>
  reply.code(status).send({ error: { code, message, ...(reason === undefined ? {} : { reason }) } });

/** Answers a service or document-store refusal with its mapped status and reason; anything else is re-thrown (a 500). */
export function saveSphereRefuse(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof SaveSphereError) {
    const failure = failureOf(error.code);
    return saveSphereFail(reply, failure.status, failure.code, error.message, error.code);
  }
  if (error instanceof DocError) {
    const failure = DOC_FAILURES[error.code];
    return saveSphereFail(reply, failure.status, failure.code, error.message, error.code);
  }
  throw error;
}

/** The strict base64 of the contract: a pattern match that also round-trips (so a missing pad or a stray bit is refused, not silently decoded). */
export function decodeBase64(text: string): Uint8Array | null {
  if (text.length % 4 !== 0) return null;
  const bytes = Buffer.from(text, 'base64');
  return bytes.toString('base64') === text ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : null;
}

export const encodeBase64 = (bytes: Uint8Array): string => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');

export interface BlobServeInput {
  reply: FastifyReply;
  notes: NotesServices;
  blobs: BlobStore;
  /** The caller the stream limit counts for (the owner id, or `device:<id>`). */
  principal: string;
  sha: string;
  disposition: SaveSphereBlobDisposition | undefined;
  headers: { 'if-none-match'?: string | string[] | undefined; range?: string | string[] | undefined };
}

const IMAGE_MEDIA_TYPES = { png: 'image/png', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', ico: 'image/x-icon', avif: 'image/avif' } as const;

/**
 * The icon or preview image of a live bookmark (Milestone 899, PD-190): these blobs are held by a `bookmarks` row, not an attachment. They are served only as the raster image their magic number says
 * (the fetch job stored them only after the same check), under a fixed name, so nothing else the store holds becomes reachable through this route.
 */
async function bookmarkImage(notes: NotesServices, blobs: BlobStore, sha: string): Promise<{ mediaType: string; name: string } | undefined> {
  const row = notes.ctx.db.prepare(
    'SELECT 1 AS found FROM bookmarks b JOIN items i ON i.id = b.item_id WHERE (b.icon_sha256 = ? OR b.image_sha256 = ?) AND i.trashed_at IS NULL LIMIT 1',
  ).get(sha, sha);
  if (row === undefined) return undefined;
  const size = getBlobRow(notes.ctx.db, sha)?.size ?? 0;
  if (size === 0) return undefined;
  try {
    const stream = await blobs.open(sha, { start: 0, end: Math.min(31, size - 1) });
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk as Uint8Array));
    const kind = sniffImage(Buffer.concat(chunks));
    return kind === null ? undefined : { mediaType: IMAGE_MEDIA_TYPES[kind], name: `bookmark-image.${kind}` };
  } catch {
    return undefined;
  }
}

export interface BlobStreamInput extends Pick<BlobServeInput, 'reply' | 'principal' | 'sha' | 'disposition' | 'headers'> {
  db: NotesServices['ctx']['db'];
  blobs: BlobStore;
  /** The display name and declared type of the file the caller was allowed to read. */
  name: string;
  mediaType: string;
  cacheControl: string;
  /** A caller with its own content-type policy (a guest viewing a file); the shared one applies otherwise. */
  serving?: SaveSphereBlobServing | undefined;
  /** A caller that may have to stop the bytes part way (a guest's access can end while they are sent). */
  guard?: ((stream: Readable) => Readable) | undefined;
  /** Bytes to serve in place of the stored ones, made from them (a public link's image without its metadata): their length, and a reader of them. */
  source?: { size: number; open(range?: { start: number; end: number }): Promise<Readable> } | undefined;
  /** No ETag: the validator is the hash of the stored file, which a public visitor is not given this way. */
  noValidator?: boolean | undefined;
}

/**
 * The bytes of a blob the CALLER has already authorized (never call this with a hash a request named on its own): ETag/304, one `Range`, the per-principal stream limit and the content-type policy.
 * One streamer per route family: it owns its principals' open-stream counts.
 */
export function createBlobStreamer(): (input: BlobStreamInput) => Promise<FastifyReply> {
  const openStreams = new Map<string, number>();
  return async ({ reply, db, blobs, principal, sha, name, mediaType, disposition, headers, cacheControl, serving: chosen, guard, source, noValidator }) => {
    const blob = getBlobRow(db, sha);
    if (blob === undefined) return saveSphereFail(reply, 404, 'not-found', 'No attached file has that hash.', 'not-found');
    if (blob.state !== 'ok') return saveSphereFail(reply, 409, 'conflict', 'That file is not available right now.', 'blob-unavailable');

    const etag = `"${sha}"`;
    if (noValidator !== true) void reply.header('ETag', etag);
    void reply.header('Cache-Control', cacheControl);
    const given = noValidator === true ? undefined : headers['if-none-match'];
    const tags = (Array.isArray(given) ? given.join(',') : given ?? '').split(',').map((tag) => tag.trim().replace(/^W\//, ''));
    // A 304 has no body and no schema; the validators match is exact because the hash IS the content, so a match can never be stale.
    if (tags.includes(etag) || tags.includes('*')) return reply.code(304).send();

    const size = source?.size ?? blob.size;
    const header = headers.range;
    const range = parseStandbyRange(Array.isArray(header) ? header.join(',') : header, size);
    if (range === 'unsatisfiable') {
      return reply.code(416).header('Content-Range', `bytes */${size}`).send({ error: { code: 'bad-request', message: 'Only one satisfiable byte range is served.' } });
    }
    // A caller that has already gone never gets a `close` to release a slot with.
    if (reply.raw.destroyed) return reply;
    const open = openStreams.get(principal) ?? 0;
    if (open >= SAVESPHERE_BLOB_MAX_CONCURRENT_STREAMS) {
      return reply.code(429).header('Retry-After', '1').send({ error: { code: 'rate-limited', message: 'Too many file downloads at once.' } });
    }
    const start = range?.start ?? 0;
    const end = range?.end ?? size - 1;
    const length = size === 0 ? 0 : end - start + 1;
    // The slot is taken before anything is awaited, so requests arriving together cannot all pass the limit on the same count.
    openStreams.set(principal, open + 1);
    let held = true;
    const release = (): void => {
      if (!held) return;
      held = false;
      const left = (openStreams.get(principal) ?? 1) - 1;
      if (left <= 0) openStreams.delete(principal); else openStreams.set(principal, left);
    };
    reply.raw.once('close', release);
    // Open the bytes BEFORE any status line: a blob the catalogue knows but the disk lost must be an honest 409, not a truncated 200.
    let stream;
    try {
      const wanted = range === null ? undefined : { start, end };
      stream = size === 0 ? undefined : source !== undefined ? await source.open(wanted) : await blobs.open(sha, wanted);
    } catch {
      release();
      return saveSphereFail(reply, 409, 'conflict', 'That file is not available right now.', 'blob-unavailable');
    }
    // The response closed while the bytes were being opened: nobody will read them.
    if (reply.raw.destroyed) {
      stream?.destroy();
      return reply;
    }
    const serving = chosen ?? saveSphereBlobServing(mediaType, disposition);
    void reply
      .code(range === null ? 200 : 206)
      .header('Content-Type', serving.contentType)
      .header('Content-Disposition', saveSphereContentDisposition(serving.disposition, name))
      .header('Accept-Ranges', 'bytes')
      .header('Content-Length', String(length));
    if (range !== null) void reply.header('Content-Range', `bytes ${start}-${end}/${size}`);
    // A stream bypasses the response serializer; the schema documents the bytes.
    return reply.send(stream === undefined ? Buffer.alloc(0) : guard?.(stream) ?? stream);
  };
}

/** The owner's and the replica's blob server: finds what a hash is attached to, then streams it. One per route family. */
export function createBlobServer(): (input: BlobServeInput) => Promise<FastifyReply> {
  const stream = createBlobStreamer();
  return async ({ reply, notes, blobs, principal, sha, disposition, headers }) => {
    // Only a blob an attachment references (or a live bookmark's own icon or image, Milestone 899) is served, whatever else the store holds (another upload, a backup staging blob, a purged file's leftovers).
    const found = notes.attachments.findByBlob(sha);
    const attachment = found === undefined ? await bookmarkImage(notes, blobs, sha) : found;
    if (attachment === undefined) return saveSphereFail(reply, 404, 'not-found', 'No attached file has that hash.', 'not-found');
    return stream({ reply, db: notes.ctx.db, blobs, principal, sha, name: attachment.name, mediaType: attachment.mediaType, disposition, headers, cacheControl: 'private, no-cache' });
  };
}
