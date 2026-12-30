import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  ErrorEnvelope, HUB_PUBLIC_PATHS, PublicLinkAttachmentParams, PublicLinkAttachmentsResponse, PublicLinkItemParams, PublicLinkItemResponse, PublicLinkItemsResponse, PublicLinkShareResponse,
  PublicLinkVisitParams, SaveSphereBlobBytes, SaveSphereBlobQuery, SaveSphereGuestDocumentQuery, SaveSphereGuestDocumentResponse, SaveSphereGuestItemsQuery, saveSphereBlobServing,
} from '@dude-devtools/contracts/hub';
import type { Db } from '@dude-devtools/sqlite-store';
import { createRequirePublicVisit } from '../../auth/public/require-visit.js';
import type { BlobStore } from '../../blobs/blob-store.js';
import { SaveSphereError } from '../../savesphere/context.js';
import type { DocStore } from '../../savesphere/docs/doc-store.js';
import { createGrantResolver } from '../../savesphere/sharing/grant-resolver.js';
import { createGuestDocumentReader } from '../../savesphere/sharing/guest-document.js';
import { guestFile, isGuestViewable } from '../../savesphere/sharing/guest-files.js';
import { currentAccess, guardGuestStream } from '../../savesphere/sharing/guest-stream.js';
import type { PublicVisits } from '../../savesphere/sharing/link-visits.js';
import { createImageCleaner, publicAttachmentList } from '../../savesphere/sharing/public-files.js';
import { createPublicReadModel, withoutRecognition } from '../../savesphere/sharing/public-read-model.js';
import type { PublicReadModel } from '../../savesphere/sharing/public-read-model.js';
import type { ReachEngine } from '../../savesphere/sharing/target-reach.js';
import { addressGroup } from '../../security/address-group.js';
import { audit } from '../../security/audit.js';
import { HUB_API_SANDBOX_CSP } from '../../security/headers.js';
import { envelope } from '../errors.js';
import { createBlobStreamer } from './savesphere-route-support.js';

/**
 * What a public link's visitor reads (32-SS6, Milestone 1062, PD-270, PD-273, PD-277; contracts `public-link.schema.ts`). GET only, the link's visit cookie only (`requirePublicVisit`), `no-store`. Every route
 * asks the ONE grant resolver for the link (`linkAccess`) on each request, so anything the link does not reach (not ticked, never shareable, trashed, gone) is the same 404 as something that does not exist.
 * Documents are prepared exactly as for a guest and lose their handwriting recognition; files are served only as attachments of a reached item, images without their metadata unless the owner turned that off,
 * and a file still being sent is cut when the visit, the item or the link's options stop allowing it. Reads and downloads are not audited (PD-281: visitors must not fill the audit log).
 * A new route here also needs an entry in the leak sweep (`server/guest-sweep-test-helpers.ts`), or `server/guest-leak.spec.ts` fails.
 */
export interface PublicContentRouteOptions {
  visits: PublicVisits;
  sharingActive: () => boolean;
  db: () => Db | undefined;
  engine: () => ReachEngine | undefined;
  docs: () => DocStore | undefined;
  blobs: () => BlobStore | undefined;
  /** The open `dude-devtools.db`, for the audit log. */
  auditDb: Db;
  now: () => number;
}

/** At most this many `savesphere.doc-prepared` rows from visitors in an hour: what a visitor does cannot push security events out of the log. */
export const PUBLIC_PREPARED_ROWS_PER_HOUR = 30;
const HOUR_MS = 60 * 60_000;
export const PUBLIC_IMAGE_REFUSED_MESSAGE = 'This kind of image is not shown while photo details are removed.';

export function registerPublicContentRoutes(app: FastifyInstance, options: PublicContentRouteOptions): void {
  const typed = app.withTypeProvider<TypeBoxTypeProvider>();
  const preHandler = createRequirePublicVisit(options);
  const streamBlob = createBlobStreamer();
  const clean = createImageCleaner();
  let prepared = { since: 0, rows: 0 };
  let model: PublicReadModel | undefined;

  const errors = { 400: ErrorEnvelope, 401: ErrorEnvelope, 403: ErrorEnvelope, 404: ErrorEnvelope, 409: ErrorEnvelope, 429: ErrorEnvelope };
  const nostore = (reply: FastifyReply): void => void reply.header('Cache-Control', 'no-store');
  const missing = (reply: FastifyReply): FastifyReply => reply.code(404).send(envelope('not-found', 'Not found.'));
  const unavailable = (reply: FastifyReply): FastifyReply => reply.code(409).send(envelope('conflict', 'That is not available right now.'));
  const access = (db: Db, linkId: string) => createGrantResolver({ db, now: options.now, engine: options.engine }).linkAccess(linkId);
  const readModel = (): PublicReadModel | undefined => {
    const db = options.db();
    if (db === undefined) return undefined;
    model ??= createPublicReadModel({ db, now: options.now, engine: options.engine });
    return model;
  };

  typed.get(HUB_PUBLIC_PATHS.share, { preHandler, schema: { params: PublicLinkVisitParams, response: { 200: PublicLinkShareResponse, ...errors } } }, async (request, reply) => {
    nostore(reply);
    const found = readModel()?.share(request.publicVisit!.linkId);
    return found === null || found === undefined ? missing(reply) : reply.code(200).send(found);
  });

  typed.get(HUB_PUBLIC_PATHS.items, { preHandler, schema: { params: PublicLinkVisitParams, querystring: SaveSphereGuestItemsQuery, response: { 200: PublicLinkItemsResponse, ...errors } } }, async (request, reply) => {
    nostore(reply);
    const { notebookId, cursor, limit } = request.query;
    try {
      const page = readModel()?.items(request.publicVisit!.linkId, { notebookId, cursor, limit: limit === undefined ? undefined : Number(limit) });
      return page === null || page === undefined ? missing(reply) : reply.code(200).send(page);
    } catch (error) {
      if (error instanceof SaveSphereError && error.code === 'invalid') return reply.code(400).send(envelope('bad-request', 'The request is not valid.'));
      throw error;
    }
  });

  typed.get(HUB_PUBLIC_PATHS.item, { preHandler, schema: { params: PublicLinkItemParams, response: { 200: PublicLinkItemResponse, ...errors } } }, async (request, reply) => {
    nostore(reply);
    const item = readModel()?.item(request.publicVisit!.linkId, request.params.itemId);
    return item === null || item === undefined ? missing(reply) : reply.code(200).send({ item });
  });

  typed.get(HUB_PUBLIC_PATHS.document, { preHandler, schema: { params: PublicLinkItemParams, querystring: SaveSphereGuestDocumentQuery, response: { 200: SaveSphereGuestDocumentResponse, ...errors } } }, async (request, reply) => {
    nostore(reply);
    const db = options.db();
    const docs = options.docs();
    const { itemId } = request.params;
    if (db === undefined || docs === undefined || access(db, request.publicVisit!.linkId).item(itemId) === null) return missing(reply);
    const read = createGuestDocumentReader({ db, docs }).read(itemId, request.query.docId);
    if (read.status === 'missing') return missing(reply);
    if (read.status === 'pending') return reply.code(409).send(envelope('conflict', 'This document is still being saved. Try again shortly.'));
    if (read.prepared.pinned + read.prepared.scrubbed + read.prepared.cards > 0) {
      const at = options.now();
      if (at - prepared.since >= HOUR_MS) prepared = { since: at, rows: 0 };
      if (prepared.rows < PUBLIC_PREPARED_ROWS_PER_HOUR) {
        prepared.rows += 1;
        audit(options.auditDb, { event: 'savesphere.doc-prepared', outcome: 'success', actorKind: 'anonymous', ip: request.ip, detail: { itemId, kind: read.kind, ...read.prepared }, now: at });
      }
    }
    return reply.code(200).send({ docId: read.docId, kind: read.kind, stateBase64: Buffer.from(withoutRecognition(read.state)).toString('base64') });
  });

  typed.get(HUB_PUBLIC_PATHS.attachments, { preHandler, schema: { params: PublicLinkItemParams, response: { 200: PublicLinkAttachmentsResponse, ...errors } } }, async (request, reply) => {
    nostore(reply);
    const db = options.db();
    const visit = request.publicVisit!;
    const { itemId } = request.params;
    if (db === undefined || access(db, visit.linkId).item(itemId) === null) return missing(reply);
    return reply.code(200).send({ attachments: publicAttachmentList(db, itemId, visit.stripMetadata) });
  });

  /** A link's options as they are while bytes go out: turning metadata removal on stops an answer that sends the stored file. */
  const strips = (db: Db, linkId: string): boolean => (db.prepare('SELECT strip_metadata FROM public_links WHERE id = ?').get(linkId) as { strip_metadata: number } | undefined)?.strip_metadata !== 0;

  typed.get(
    HUB_PUBLIC_PATHS.attachment,
    { preHandler, schema: { params: PublicLinkAttachmentParams, querystring: SaveSphereBlobQuery, response: { 200: SaveSphereBlobBytes, 206: SaveSphereBlobBytes, 416: ErrorEnvelope, ...errors } } },
    async (request: FastifyRequest<{ Params: { linkId: string; itemId: string; attachmentId: string }; Querystring: { disposition?: 'inline' | 'attachment' } }>, reply) => {
      nostore(reply);
      const db = options.db();
      const blobs = options.blobs();
      const visit = request.publicVisit!;
      const { itemId, attachmentId } = request.params;
      if (db === undefined || blobs === undefined) return missing(reply);
      const granted = access(db, visit.linkId);
      const file = granted.item(itemId) === null ? undefined : guestFile(db, itemId, attachmentId);
      if (file === undefined) return missing(reply);
      const download = granted.can(itemId, 'download');
      const view = isGuestViewable(file.mediaType) && (request.query.disposition === 'inline' || (request.query.disposition === undefined && !download));
      if (!view && !download) return missing(reply);

      const image = visit.stripMetadata ? await clean({ db, blobs, sha256: file.sha256, mediaType: file.mediaType }) : { status: 'as-stored' as const };
      if (image.status === 'unavailable') return unavailable(reply);
      if (image.status === 'refused') return reply.code(403).send(envelope('forbidden', PUBLIC_IMAGE_REFUSED_MESSAGE));
      const declared = file.mediaType.toLowerCase();
      // A cleaned image declared as another kind of image is shown as what it is.
      const mediaType = image.status === 'clean' && declared.startsWith('image/') ? image.mediaType : declared;
      void reply.header('Content-Security-Policy', HUB_API_SANDBOX_CSP);

      const current = currentAccess({ db, resolve: () => access(db, visit.linkId), now: options.now });
      const allowed = (): boolean => options.visits.isLive(visit)
        && (view ? current().item(itemId) !== null : current().can(itemId, 'download'))
        && guestFile(db, itemId, attachmentId) !== undefined
        && (visit.stripMetadata || !strips(db, visit.linkId));
      return streamBlob({
        guard: (stream) => guardGuestStream(stream, { allowed }),
        reply, db, blobs, principal: `public:${addressGroup(request.ip)}`, sha: file.sha256, name: file.name, mediaType,
        disposition: undefined, headers: request.headers, cacheControl: 'no-store', noValidator: true,
        source: image.status === 'clean' ? image.source : undefined,
        serving: view ? { contentType: mediaType, disposition: 'inline' } : saveSphereBlobServing(mediaType, 'attachment'),
      });
    },
  );
}
