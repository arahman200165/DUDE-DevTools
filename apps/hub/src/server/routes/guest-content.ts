import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  ErrorEnvelope, HUB_GUEST_CONTENT_PATHS, SAVESPHERE_GUEST_EXPORT_MAX_ITEMS, SaveSphereBlobBytes, SaveSphereBlobQuery, SaveSphereGuestAttachmentParams, SaveSphereGuestAttachmentsResponse,
  SaveSphereGuestHistoryQuery, SaveSphereGuestHistoryResponse, SaveSphereGuestItemParams, SaveSphereGuestSearchQuery, SaveSphereGuestSearchResponse, SaveSphereGuestShareParams, SaveSphereGuestVersionParams,
  SaveSphereGuestVersionResponse, saveSphereBlobServing, saveSphereContentDisposition,
} from '@dude-devtools/contracts/hub';
import type { HubAuditEvent } from '@dude-devtools/contracts/hub';
import type { Db } from '@dude-devtools/sqlite-store';
import { SHARING_OFF_MESSAGE, createRequireGuest } from '../../auth/guest/guest-auth.js';
import type { RequireGuestOptions } from '../../auth/guest/guest-auth.js';
import type { BlobStore } from '../../blobs/blob-store.js';
import { SaveSphereError } from '../../savesphere/context.js';
import { createGrantResolver } from '../../savesphere/sharing/grant-resolver.js';
import { createGuestExport } from '../../savesphere/sharing/guest-export.js';
import { currentAccess, guardGuestStream } from '../../savesphere/sharing/guest-stream.js';
import type { GuestArchive } from '../../savesphere/sharing/guest-export.js';
import { guestAttachmentList, guestFile, isGuestViewable } from '../../savesphere/sharing/guest-files.js';
import { guestVersion, guestVersions } from '../../savesphere/sharing/guest-history.js';
import { createGuestSearch } from '../../savesphere/sharing/guest-search.js';
import type { GuestSearch } from '../../savesphere/sharing/guest-search.js';
import type { ReachEngine } from '../../savesphere/sharing/target-reach.js';
import { audit } from '../../security/audit.js';
import { HUB_API_SANDBOX_CSP } from '../../security/headers.js';
import { envelope } from '../errors.js';
import { createBlobStreamer } from './savesphere-route-support.js';

/**
 * The guest content routes (32-SS6, Milestone 1058, PD-270, PD-272, PD-273): search, attachments, download, export and history. GET only, guest cookie only, `no-store`. Each one asks the ONE grant resolver
 * for its capability (`search`, `download`, `history`; the attachment list needs only read); without it the answer is the same 404 as for something that does not exist. Viewing is not downloading (PD-277 calls
 * hiding downloads a deterrent): read alone shows an image, PDF, audio or video inline, sandboxed; `attachment` disposition and every other type need `download`. Reads, viewing included, are not audited
 * (PD-281); a download and an export are, at most once an hour per guest and thing and `GUEST_AUDIT_ROWS_PER_HOUR` rows per guest an hour, so a guest cannot push security events out of the log.
 * A file or archive is checked again while it is being sent and cut off when the answer changes, stalls or runs too long (`guest-stream.ts`, Milestone 1060).
 * A new route here also needs an entry in the leak sweep (`server/guest-sweep-test-helpers.ts`), or `server/guest-leak.spec.ts` fails.
 */
export interface GuestContentRouteOptions extends Pick<RequireGuestOptions, 'store' | 'sharingActive' | 'limiter'> {
  db: () => Db | undefined;
  engine: () => ReachEngine | undefined;
  now: () => number;
  /** The blob store, absent until SaveSphere storage exists: files are then not served. */
  blobs: () => BlobStore | undefined;
  /** The open `dude-devtools.db`, for the audit log. */
  auditDb: Db;
}

const MAX_CONCURRENT_EXPORTS = 2;
const AUDIT_QUIET_MS = 60 * 60 * 1000;
const AUDIT_MEMORY = 2000;
/** At most this many download and export rows per guest in an hour, then one `guest.audit-limited` row: whatever a guest asks for, they cannot push security events out of the log (PD-281). */
export const GUEST_AUDIT_ROWS_PER_HOUR = 60;

export function registerGuestContentRoutes(app: FastifyInstance, options: GuestContentRouteOptions): void {
  const typed = app.withTypeProvider<TypeBoxTypeProvider>();
  const requireGuest = createRequireGuest({ store: options.store, sharingActive: options.sharingActive, limiter: options.limiter });
  const streamBlob = createBlobStreamer();
  const exporting = new Map<string, number>();
  const audited = new Map<string, number>();
  const budgets = new Map<string, { since: number; rows: number; marked: boolean }>();
  let search: GuestSearch | undefined;

  const errors = { 400: ErrorEnvelope, 401: ErrorEnvelope, 403: ErrorEnvelope, 404: ErrorEnvelope, 429: ErrorEnvelope };
  const nostore = (reply: FastifyReply): void => void reply.header('Cache-Control', 'no-store');
  const missing = (reply: FastifyReply): FastifyReply => reply.code(404).send(envelope('not-found', 'Not found.'));
  const off = (reply: FastifyReply): FastifyReply => reply.code(403).send(envelope('forbidden', SHARING_OFF_MESSAGE));
  const invalid = (reply: FastifyReply, error: unknown): FastifyReply => {
    if (error instanceof SaveSphereError && error.code === 'invalid') return reply.code(400).send(envelope('bad-request', 'The request is not valid.'));
    throw error;
  };
  const numberOf = (limit: string | undefined): number | undefined => (limit === undefined ? undefined : Number(limit));
  /** The resolver as of now, for one request. */
  const access = (db: Db, guestId: string) => createGrantResolver({ db, now: options.now, engine: options.engine }).access(guestId);
  /** Whether the session and sharing this answer was started under still stand: asked while its bytes are going out. */
  const stillHere = (request: FastifyRequest) => {
    const { sessionHash } = request.guest!;
    return (): boolean => options.sharingActive() && options.store.isSessionLive(sessionHash);
  };

  function record(request: FastifyRequest, event: HubAuditEvent, thing: string, detail: Record<string, string | number>): void {
    const guestId = request.guest!.guestId;
    const key = `${event}:${guestId}:${thing}`;
    const at = options.now();
    const last = audited.get(key);
    if (last !== undefined && at - last < AUDIT_QUIET_MS) return;
    let budget = budgets.get(guestId);
    if (budget === undefined || at - budget.since >= AUDIT_QUIET_MS) budgets.set(guestId, budget = { since: at, rows: 0, marked: false });
    if (budget.rows >= GUEST_AUDIT_ROWS_PER_HOUR) {
      if (!budget.marked) audit(options.auditDb, { event: 'guest.audit-limited', outcome: 'success', actorKind: 'guest', actorId: guestId, ip: request.ip, detail: { limit: GUEST_AUDIT_ROWS_PER_HOUR }, now: at });
      budget.marked = true;
      return;
    }
    budget.rows += 1;
    if (audited.size >= AUDIT_MEMORY) audited.delete(audited.keys().next().value!);
    audited.delete(key);
    audited.set(key, at);
    audit(options.auditDb, { event, outcome: 'success', actorKind: 'guest', actorId: guestId, ip: request.ip, detail, now: at });
  }

  typed.get(
    HUB_GUEST_CONTENT_PATHS.search,
    { preHandler: requireGuest, schema: { querystring: SaveSphereGuestSearchQuery, response: { 200: SaveSphereGuestSearchResponse, ...errors } } },
    async (request, reply) => {
      nostore(reply);
      const db = options.db();
      if (db === undefined) return off(reply);
      search ??= createGuestSearch({ db, now: options.now, engine: options.engine });
      const { q, shareId, cursor, limit } = request.query;
      try {
        const page = search.search(request.guest!.guestId, { q, shareId, cursor, limit: numberOf(limit) });
        return page === null ? missing(reply) : reply.code(200).send(page);
      } catch (error) {
        return invalid(reply, error);
      }
    },
  );

  typed.get(
    HUB_GUEST_CONTENT_PATHS.attachments,
    { preHandler: requireGuest, schema: { params: SaveSphereGuestItemParams, response: { 200: SaveSphereGuestAttachmentsResponse, ...errors } } },
    async (request, reply) => {
      nostore(reply);
      const db = options.db();
      if (db === undefined) return off(reply);
      const { itemId } = request.params;
      if (access(db, request.guest!.guestId).item(itemId) === null) return missing(reply);
      return reply.code(200).send({ attachments: guestAttachmentList(db, itemId) });
    },
  );

  typed.get(
    HUB_GUEST_CONTENT_PATHS.attachment,
    {
      preHandler: requireGuest,
      schema: { params: SaveSphereGuestAttachmentParams, querystring: SaveSphereBlobQuery, response: { 200: SaveSphereBlobBytes, 206: SaveSphereBlobBytes, 409: ErrorEnvelope, 416: ErrorEnvelope, ...errors } },
    },
    async (request, reply) => {
      nostore(reply);
      const db = options.db();
      const blobs = options.blobs();
      if (db === undefined) return off(reply);
      const { itemId, attachmentId } = request.params;
      const granted = access(db, request.guest!.guestId);
      const file = blobs !== undefined && granted.item(itemId) !== null ? guestFile(db, itemId, attachmentId) : undefined;
      if (blobs === undefined || file === undefined) return missing(reply);
      const download = granted.can(itemId, 'download');
      const viewable = isGuestViewable(file.mediaType);
      // A viewable file is shown when asked for inline, or when showing is all this guest may do and nothing else was asked for.
      const view = viewable && (request.query.disposition === 'inline' || (request.query.disposition === undefined && !download));
      if (!view && !download) return missing(reply);
      if (view) void reply.header('Content-Security-Policy', HUB_API_SANDBOX_CSP);
      else record(request, 'guest.downloaded', attachmentId, { itemId, attachmentId });
      const live = stillHere(request);
      const { guestId } = request.guest!;
      const current = currentAccess({ db, resolve: () => access(db, guestId), now: options.now });
      const allowed = (): boolean => live() && (view ? current().item(itemId) !== null : current().can(itemId, 'download')) && guestFile(db, itemId, attachmentId) !== undefined;
      return streamBlob({
        guard: (stream) => guardGuestStream(stream, { allowed }),
        reply, db, blobs, principal: `guest:${guestId}`, sha: file.sha256, name: file.name, mediaType: file.mediaType,
        disposition: undefined, headers: request.headers, cacheControl: 'no-store',
        serving: view ? { contentType: file.mediaType.toLowerCase(), disposition: 'inline' } : saveSphereBlobServing(file.mediaType, 'attachment'),
      });
    },
  );

  function sendArchive(reply: FastifyReply, guestId: string, archive: GuestArchive): FastifyReply {
    exporting.set(guestId, (exporting.get(guestId) ?? 0) + 1);
    reply.raw.once('close', () => {
      archive.stream.destroy();
      const left = (exporting.get(guestId) ?? 1) - 1;
      if (left <= 0) exporting.delete(guestId); else exporting.set(guestId, left);
    });
    return reply.code(200)
      .header('Content-Type', 'application/gzip')
      .header('Content-Disposition', saveSphereContentDisposition('attachment', archive.fileName))
      .send(archive.stream);
  }
  const busy = (reply: FastifyReply): FastifyReply => reply.code(429).header('Retry-After', '5').send(envelope('rate-limited', 'Too many exports at once.'));
  const exports = () => {
    const db = options.db();
    return db === undefined ? undefined : createGuestExport({ db, blobs: options.blobs, now: options.now, engine: options.engine });
  };

  typed.get(
    HUB_GUEST_CONTENT_PATHS.itemExport,
    { preHandler: requireGuest, schema: { params: SaveSphereGuestItemParams, response: { 200: SaveSphereBlobBytes, ...errors } } },
    async (request, reply) => {
      nostore(reply);
      const builder = exports();
      if (builder === undefined) return off(reply);
      const { guestId } = request.guest!;
      if ((exporting.get(guestId) ?? 0) >= MAX_CONCURRENT_EXPORTS) return busy(reply);
      const { itemId } = request.params;
      const archive = builder.item(guestId, itemId, stillHere(request));
      if (archive === null) return missing(reply);
      record(request, 'guest.exported', itemId, { itemId, items: archive.items });
      return sendArchive(reply, guestId, archive);
    },
  );

  typed.get(
    HUB_GUEST_CONTENT_PATHS.shareExport,
    { preHandler: requireGuest, schema: { params: SaveSphereGuestShareParams, response: { 200: SaveSphereBlobBytes, 409: ErrorEnvelope, ...errors } } },
    async (request, reply) => {
      nostore(reply);
      const builder = exports();
      if (builder === undefined) return off(reply);
      const { guestId } = request.guest!;
      if ((exporting.get(guestId) ?? 0) >= MAX_CONCURRENT_EXPORTS) return busy(reply);
      const { shareId } = request.params;
      const archive = builder.share(guestId, shareId, stillHere(request));
      if (archive === null) return missing(reply);
      if (archive === 'too-large') return reply.code(409).send(envelope('conflict', `This share holds more than ${SAVESPHERE_GUEST_EXPORT_MAX_ITEMS} items. Export its items one at a time.`));
      record(request, 'guest.exported', shareId, { shareId, items: archive.items });
      return sendArchive(reply, guestId, archive);
    },
  );

  typed.get(
    HUB_GUEST_CONTENT_PATHS.history,
    { preHandler: requireGuest, schema: { params: SaveSphereGuestItemParams, querystring: SaveSphereGuestHistoryQuery, response: { 200: SaveSphereGuestHistoryResponse, ...errors } } },
    async (request, reply) => {
      nostore(reply);
      const db = options.db();
      if (db === undefined) return off(reply);
      const { itemId } = request.params;
      if (!access(db, request.guest!.guestId).can(itemId, 'history')) return missing(reply);
      try {
        return reply.code(200).send(guestVersions(db, itemId, { cursor: request.query.cursor, limit: numberOf(request.query.limit) }));
      } catch (error) {
        return invalid(reply, error);
      }
    },
  );

  typed.get(
    HUB_GUEST_CONTENT_PATHS.version,
    { preHandler: requireGuest, schema: { params: SaveSphereGuestVersionParams, response: { 200: SaveSphereGuestVersionResponse, 409: ErrorEnvelope, ...errors } } },
    async (request, reply) => {
      nostore(reply);
      const db = options.db();
      if (db === undefined) return off(reply);
      const { itemId, versionId } = request.params;
      if (!access(db, request.guest!.guestId).can(itemId, 'history')) return missing(reply);
      const found = guestVersion(db, itemId, versionId);
      if (found.status === 'missing') return missing(reply);
      if (found.status === 'pending') return reply.code(409).send(envelope('conflict', 'This version cannot be opened.'));
      return reply.code(200).send({ versionId, createdAt: found.createdAt, stateBase64: Buffer.from(found.state).toString('base64') });
    },
  );
}
