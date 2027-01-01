import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import Type from 'typebox';
import {
  HUB_SAVESPHERE_HISTORY_SETTINGS_PATH, SaveSphereHistoryVersion, SaveSphereNameVersionRequest, HUB_SAVESPHERE_PATHS, HUB_SAVESPHERE_PURGE_PATH, HUB_SAVESPHERE_PURGE_PREVIEW_PATH, HUB_SAVESPHERE_SEARCH_PATH, HUB_SAVESPHERE_TRASH_PATH, OkResponse,
  SAVESPHERE_PURGE_ACTION, SAVESPHERE_PURGE_CONSEQUENCE_CLASS, SaveSpherePurgePreview, SaveSpherePurgePreviewRequest, SaveSpherePurgeRequest, SaveSpherePurgeResponse, SaveSphereTrashSummary, SaveSphereHistoryCompareQuery, SaveSphereHistoryCompareResponse, SaveSphereHistoryParams,
  SaveSphereHistoryQuery, SaveSphereHistoryResponse, SaveSphereHistoryRestoreResponse, SaveSphereHistorySettings, SaveSphereHistorySettingsRequest, SAVESPHERE_DOC_PUSH_BODY_LIMIT, SaveSphereAttachment, SaveSphereAttachmentCreateRequest,
  SaveSphereAnnotationLayer, SaveSphereCanvasCreateRequest, SaveSphereAttachmentListQuery, SaveSphereAttachmentParams, SaveSphereAttachmentsResponse, SaveSphereBacklinksQuery, SaveSphereBacklinksResponse, SaveSphereBlobBytes,
  SaveSphereBlobParams, SaveSphereBlobQuery, SaveSphereCollection, SaveSphereCollectionCreateRequest,
  SaveSphereCollectionItemsQuery, SaveSphereCollectionListQuery, SaveSphereCollectionReorderRequest, SaveSphereCollectionTreeResponse, SaveSphereCollectionUpdateRequest,
  SaveSphereCollectionsResponse, SaveSphereDocAddressQuery, SaveSphereDocPullQuery, SaveSphereDocPullResponse, SaveSphereDocPushRequest, SaveSphereDocPushResponse, SaveSphereDocStateResponse,
  SaveSphereErrorEnvelope, SaveSphereItemOpenedResponse, SaveSphereFeedQuery, SaveSphereFeedResponse, SaveSphereItem, SaveSphereItemCreateRequest, SaveSphereItemListQuery, SaveSphereItemPage,
  SaveSphereItemUpdateRequest, SaveSphereItemUpdateResult, SaveSphereLink, SaveSphereLinkCreateRequest, SaveSphereLinkUpdateRequest, SaveSphereLinksResponse,
  SaveSphereMembershipAddedResponse, SaveSphereMembershipRemovedResponse, SaveSpherePageQuery, SaveSphereTag, SaveSphereTagAddedResponse, SaveSphereTagMergeRequest,
  SaveSphereSearchQuery, SaveSphereSearchResponse, SaveSphereTagMergeResponse, SaveSphereTagNameRequest, SaveSphereTagRemovedResponse, SaveSphereTagsResponse,
} from '@dude-devtools/contracts/hub';
import { isValidCollectionName } from '@dude-devtools/savesphere';
import type { OwnerContext } from '../../auth/owner-auth.js';
import type { BlobStore } from '../../blobs/blob-store.js';
import { readFeed } from '../../savesphere/change-feed.js';
import { SaveSphereError } from '../../savesphere/context.js';
import type { SaveSphereActor } from '../../savesphere/context.js';
import { docRefOf } from '../../savesphere/docs/doc-store.js';
import type { DocStore } from '../../savesphere/docs/doc-store.js';
import type { ListItemsQuery } from '../../savesphere/items-service.js';
import type { SearchQuery } from '../../savesphere/search-service.js';
import type { HybridSearchService } from '../../savesphere/ai/hybrid/hybrid-search.js';
import type { HistoryService } from '../../savesphere/history-service.js';
import type { PurgePlan, PurgeSelection, PurgeService } from '../../savesphere/purge-service.js';
import { createRequireStepUp } from '../../auth/step-up.js';
import { ConfirmationStore } from '../../security/confirmation-store.js';
import type { NotesServices } from '../../savesphere/index.js';
import {
  SAVESPHERE_UNAVAILABLE_MESSAGE, annotationLayerBody, createBlobServer, decodeBase64, encodeBase64, saveSphereFail, saveSphereRefuse,
} from './savesphere-route-support.js';

type Preparer = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

export interface SaveSphereRouteOptions {
  requireOwner: Preparer;
  /** The notes-core services, supplied by `run` once `savesphere.db` is open; without them every route answers 409. */
  notes: () => NotesServices | undefined;
  /** The document store (the same instance the document socket uses); without it the document routes answer 409. */
  docs: () => DocStore | undefined;
  /** The blob store `GET /blobs/:sha` streams from (the one the uploads wrote into); without it the download answers 409. */
  blobs: () => BlobStore | undefined;
  /** The version history service (Milestone 873); without it the history routes answer 409. */
  history: () => HistoryService | undefined;
  /** The trash and purge service (Milestone 874); without it the trash and purge routes answer 409. */
  purge: () => PurgeService | undefined;
  /** The hybrid search (Milestone 1029); without it `GET /search` is the keyword search alone and its answer carries no header. */
  hybrid?: () => HybridSearchService | undefined;
  /** Whether a device id is a registered desktop (windows, macos or linux): the only device an owner BEARER session may say `client: 'desktop'` for (Milestone 1044). Absent: nobody may. */
  desktopDevice?: (deviceId: string) => boolean;
  /** The Hub's single-use confirmation store (the purge's preview issues a token, the apply spends it) and its clock. */
  confirmations: ConfirmationStore;
  now: () => number;
}

export { SAVESPHERE_UNAVAILABLE_MESSAGE };

const ERRORS = { 400: SaveSphereErrorEnvelope, 401: SaveSphereErrorEnvelope, 403: SaveSphereErrorEnvelope, 404: SaveSphereErrorEnvelope, 409: SaveSphereErrorEnvelope } as const;
const DOC_ERRORS = { ...ERRORS, 413: SaveSphereErrorEnvelope } as const;
const BLOB_ERRORS = { ...ERRORS, 416: SaveSphereErrorEnvelope, 429: SaveSphereErrorEnvelope } as const;
const IdParams = Type.Object({ id: Type.String({ pattern: '^[A-Za-z0-9_-]{1,64}$' }) });
const MemberParams = Type.Object({ id: Type.String({ pattern: '^[A-Za-z0-9_-]{1,64}$' }), itemId: Type.String({ pattern: '^[A-Za-z0-9_-]{1,64}$' }) });
const ItemTagParams = Type.Object({ id: Type.String({ pattern: '^[A-Za-z0-9_-]{1,64}$' }), name: Type.String({ minLength: 1, maxLength: 200 }) });

const ITEM = `${HUB_SAVESPHERE_PATHS.items}/:id`;
const COLLECTION = `${HUB_SAVESPHERE_PATHS.collections}/:id`;
const COLLECTION_ITEMS = `${COLLECTION}/items`;
const COLLECTION_ITEM = `${COLLECTION_ITEMS}/:itemId`;

const bool = (value: 'true' | 'false' | undefined): boolean | undefined => (value === undefined ? undefined : value === 'true');
const tri = (value: 'true' | 'false' | 'any' | undefined): boolean | 'any' | undefined => (value === 'any' ? 'any' : bool(value));
const num = (value: string | undefined): number | undefined => (value === undefined ? undefined : Number(value));

/**
 * The SaveSphere notes-core routes (32-SS2, Milestone 867, PD-156, PD-158, PD-159, PD-160, PD-161). Contracts: `@dude-devtools/contracts/hub`
 * `savesphere-notes.schema.ts` and `savesphere-doc-http.schema.ts`, which list every route.
 *
 * Credential type: owner cookie (plus CSRF) or owner bearer session on every route; a device token is 403, an ingest token or anything else 401, an
 * anonymous request 401 (none of these routes is in the gating allowlist). The device-credential variants of the document updates and the feed that the
 * Device Agent and Android use arrive with the replica routes of Milestone 876. The routes only translate: the services own every rule, commit each mutation
 * in one transaction with its feed row and its closed `savesphere.*` audit row (ids and counts only), and the document store owns the PD-161 ceilings.
 * Nothing here logs a title, a name, a tag, a body or a credential, and a vault item type is refused by the services (`vault-type`).
 *
 * Errors carry the standard envelope code plus a SaveSphere `reason`. A stale edit is merged and answers 200 with its `status`; only an edit that had to
 * be settled by a conflict copy answers 409 (`revision-conflict`) with the committed outcome in `outcome`.
 */
export function registerSaveSphereRoutes(app: FastifyInstance, options: SaveSphereRouteOptions): void {
  const typed = app.withTypeProvider<TypeBoxTypeProvider>();
  const preHandler = options.requireOwner;
  const nostore = (reply: FastifyReply): void => void reply.header('Cache-Control', 'no-store');
  const fail = saveSphereFail;
  const unavailable = (reply: FastifyReply): FastifyReply => fail(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');
  const actorOf = (request: FastifyRequest): SaveSphereActor => ({ kind: 'owner', id: (request.owner as OwnerContext).ownerId });
  /** The upload principal of the owner: an upload belongs to the owner who created it, so only that owner can attach it. */
  const principalOf = (request: FastifyRequest): { kind: 'owner'; id: string } => ({ kind: 'owner', id: (request.owner as OwnerContext).ownerId });
  const serveBlob = createBlobServer();
  const requireStepUp = createRequireStepUp(options.now);

  const refuse = saveSphereRefuse;

  const run = (reply: FastifyReply, work: (notes: NotesServices) => FastifyReply): FastifyReply => {
    nostore(reply);
    const notes = options.notes();
    if (notes === undefined) return unavailable(reply);
    try { return work(notes); } catch (error) { return refuse(reply, error); }
  };

  const runDocs = (reply: FastifyReply, work: (notes: NotesServices, docs: DocStore) => FastifyReply): FastifyReply => {
    nostore(reply);
    const notes = options.notes();
    const docs = options.docs();
    if (notes === undefined || docs === undefined) return unavailable(reply);
    try { return work(notes, docs); } catch (error) { return refuse(reply, error); }
  };

  const runHistory = (reply: FastifyReply, work: (history: HistoryService) => FastifyReply): FastifyReply => {
    nostore(reply);
    const history = options.history();
    if (history === undefined) return unavailable(reply);
    try { return work(history); } catch (error) { return refuse(reply, error); }
  };

  const runPurge = (reply: FastifyReply, work: (purge: PurgeService) => FastifyReply): FastifyReply => {
    nostore(reply);
    const purge = options.purge();
    if (purge === undefined) return unavailable(reply);
    try { return work(purge); } catch (error) { return refuse(reply, error); }
  };

  const requireItem = (notes: NotesServices, id: string): void => {
    if (notes.items.get(id) === undefined) throw new SaveSphereError('not-found', 'That item does not exist.');
  };

  const listQuery = (query: { includeDescendants?: 'true' | 'false'; tag?: string; title?: string; type?: 'note' | 'file' | 'bookmark' | 'canvas'; pinned?: 'true' | 'false'; archived?: 'true' | 'false' | 'any'; trashed?: 'true' | 'false' | 'any'; needsReview?: 'true' | 'false'; sort?: ListItemsQuery['sort']; direction?: 'asc' | 'desc'; limit?: string; cursor?: string; collectionId?: string }): ListItemsQuery => {
    const out: ListItemsQuery = {};
    if (query.collectionId !== undefined) out.collectionId = query.collectionId;
    if (query.includeDescendants !== undefined) out.includeDescendants = query.includeDescendants === 'true';
    if (query.tag !== undefined) out.tag = query.tag;
    if (query.title !== undefined) out.title = query.title;
    if (query.type !== undefined) out.type = query.type;
    if (query.pinned !== undefined) out.pinned = query.pinned === 'true';
    const archived = tri(query.archived);
    if (archived !== undefined) out.archived = archived;
    const trashed = tri(query.trashed);
    if (trashed !== undefined) out.trashed = trashed;
    if (query.needsReview !== undefined) out.needsReview = query.needsReview === 'true';
    if (query.sort !== undefined) out.sort = query.sort;
    if (query.direction !== undefined) out.direction = query.direction;
    if (query.limit !== undefined) out.limit = Number(query.limit);
    if (query.cursor !== undefined) out.cursor = query.cursor;
    return out;
  };

  const searchQuery = (query: SaveSphereSearchQuery): SearchQuery => {
    const out: SearchQuery = { q: query.q };
    if (query.type !== undefined) out.type = query.type;
    if (query.tag !== undefined) out.tag = query.tag;
    if (query.collectionId !== undefined) out.collectionId = query.collectionId;
    if (query.includeDescendants !== undefined) out.includeDescendants = query.includeDescendants === 'true';
    if (query.from !== undefined) out.from = query.from;
    if (query.to !== undefined) out.to = query.to;
    if (query.dateField !== undefined) out.dateField = query.dateField;
    const archived = tri(query.archived);
    if (archived !== undefined) out.archived = archived;
    const trashed = tri(query.trashed);
    if (trashed !== undefined) out.trashed = trashed;
    if (query.limit !== undefined) out.limit = Number(query.limit);
    if (query.offset !== undefined) out.offset = Number(query.offset);
    return out;
  };

  // ---- Items ---------------------------------------------------------------------------------------------------------------------------------

  typed.post(
    HUB_SAVESPHERE_PATHS.items,
    { preHandler, schema: { body: SaveSphereItemCreateRequest, response: { 201: SaveSphereItem, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      const { file, ...input } = request.body;
      if (file === undefined) return reply.code(201).send(notes.items.create(input, actorOf(request)));
      // A file source makes the file item and its original in one transaction; a note takes attachments through its own route.
      if (input.type !== 'file') throw new SaveSphereError('invalid', 'Only a file item is created from a file.');
      const { type: _type, ...rest } = input;
      return reply.code(201).send(notes.attachments.createFileItem({ ...rest, file }, actorOf(request), principalOf(request)).item);
    }),
  );

  // Canvas creation (Milestone 990, PD-218, PD-233): a canvas item and its empty `canvas` document in one transaction. Owner credential (cookie plus CSRF, or owner bearer) like every route here; audited as
  // `savesphere.canvas-created` (item id and counts only, never the title). A canvas is never a vault item: the vault routes do not create one and this route has no vault form.
  typed.post(
    HUB_SAVESPHERE_PATHS.canvases,
    { preHandler, schema: { body: SaveSphereCanvasCreateRequest, response: { 201: SaveSphereItem, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(201).send(notes.items.createCanvas(request.body, actorOf(request)))),
  );

  typed.get(
    HUB_SAVESPHERE_PATHS.items,
    { preHandler, schema: { querystring: SaveSphereItemListQuery, response: { 200: SaveSphereItemPage, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send(notes.items.list(listQuery(request.query)))),
  );

  // Search (Milestone 869): a read, owner only, no audit row. The query text is raw user input (the service quotes every term) and the response carries plain
  // text with highlight ranges, never markup.
  // Hybrid search (Milestone 1029, PD-255): the same route with a `mode` and a result header. Omitting `mode` on a Hub whose vector index is not ready answers the keyword search exactly as before (the header then says why).
  typed.get(
    HUB_SAVESPHERE_SEARCH_PATH,
    { preHandler, schema: { querystring: SaveSphereSearchQuery, response: { 200: SaveSphereSearchResponse, ...ERRORS } } },
    async (request, reply) => {
      nostore(reply);
      const notes = options.notes();
      if (notes === undefined) return unavailable(reply);
      try {
        const query = searchQuery(request.query);
        const hybrid = options.hybrid?.();
        if (hybrid === undefined) return reply.code(200).send(notes.search.search(query));
        return reply.code(200).send(await hybrid.search(request.query.mode === undefined ? query : { ...query, mode: request.query.mode }));
      } catch (error) { return refuse(reply, error); }
    },
  );

  typed.get(
    HUB_SAVESPHERE_PATHS.needsReview,
    { preHandler, schema: { querystring: SaveSpherePageQuery, response: { 200: SaveSphereItemPage, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send(notes.items.needsReviewList({
      ...(request.query.limit === undefined ? {} : { limit: Number(request.query.limit) }),
      ...(request.query.cursor === undefined ? {} : { cursor: request.query.cursor }),
    }))),
  );

  typed.get(
    ITEM,
    { preHandler, schema: { params: IdParams, response: { 200: SaveSphereItem, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      const item = notes.items.get(request.params.id);
      return item === undefined ? fail(reply, 404, 'not-found', 'That item does not exist.', 'not-found') : reply.code(200).send(item);
    }),
  );

  typed.patch(
    ITEM,
    { preHandler, schema: { params: IdParams, body: SaveSphereItemUpdateRequest, response: { 200: SaveSphereItemUpdateResult, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      const { basedOnRevision, patch, base, at } = request.body;
      const result = notes.items.update(request.params.id, { basedOnRevision, patch, ...(base === undefined ? {} : { base }), ...(at === undefined ? {} : { at }) }, actorOf(request));
      if (result.status === 'conflict-copied') {
        return reply.code(409).send({
          error: { code: 'conflict', message: 'The edit could not be merged; the other side was kept as a conflict copy that needs review.', reason: 'revision-conflict' },
          outcome: result,
        });
      }
      return reply.code(200).send(result);
    }),
  );

  typed.post(
    `${ITEM}/opened`,
    { preHandler, schema: { params: IdParams, response: { 200: SaveSphereItemOpenedResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send(notes.items.markOpened(request.params.id, actorOf(request)))),
  );

  typed.post(
    `${ITEM}/trash`,
    { preHandler, schema: { params: IdParams, response: { 200: SaveSphereItem, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send(notes.items.trash(request.params.id, actorOf(request)))),
  );

  typed.post(
    `${ITEM}/restore`,
    { preHandler, schema: { params: IdParams, response: { 200: SaveSphereItem, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send(notes.items.restore(request.params.id, actorOf(request)))),
  );

  typed.post(
    `${ITEM}/resolve-review`,
    { preHandler, schema: { params: IdParams, response: { 200: SaveSphereItem, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send(notes.items.resolveReview(request.params.id, actorOf(request)))),
  );

  typed.post(
    `${ITEM}/tags`,
    { preHandler, schema: { params: IdParams, body: SaveSphereTagNameRequest, response: { 200: SaveSphereTagAddedResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      requireItem(notes, request.params.id);
      return reply.code(200).send(notes.tags.addToItem(request.params.id, request.body.name, actorOf(request)));
    }),
  );

  typed.delete(
    `${ITEM}/tags/:name`,
    { preHandler, schema: { params: ItemTagParams, response: { 200: SaveSphereTagRemovedResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      requireItem(notes, request.params.id);
      return reply.code(200).send(notes.tags.removeFromItem(request.params.id, request.params.name, actorOf(request)));
    }),
  );

  // ---- Attachments and blobs -----------------------------------------------------------------------------------------------------------------

  typed.post(
    `${ITEM}/attachments`,
    { preHandler, schema: { params: IdParams, body: SaveSphereAttachmentCreateRequest, response: { 201: SaveSphereAttachment, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(201).send(notes.attachments.add(request.params.id, request.body, actorOf(request), principalOf(request)))),
  );

  typed.get(
    `${ITEM}/attachments`,
    { preHandler, schema: { params: IdParams, querystring: SaveSphereAttachmentListQuery, response: { 200: SaveSphereAttachmentsResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      requireItem(notes, request.params.id);
      const trashed = tri(request.query.trashed);
      return reply.code(200).send({ attachments: notes.attachments.list(request.params.id, trashed === undefined ? {} : { trashed }) });
    }),
  );

  typed.post(
    `${ITEM}/attachments/:attachmentId/trash`,
    { preHandler, schema: { params: SaveSphereAttachmentParams, response: { 200: SaveSphereAttachment, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send(notes.attachments.trash(request.params.id, request.params.attachmentId, actorOf(request)))),
  );

  typed.post(
    `${ITEM}/attachments/:attachmentId/restore`,
    { preHandler, schema: { params: SaveSphereAttachmentParams, response: { 200: SaveSphereAttachment, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send(notes.attachments.restore(request.params.id, request.params.attachmentId, actorOf(request)))),
  );

  // The annotation layer of a PDF attachment (Milestone 976, PD-218, PD-226): get or create, idempotent. Owner credential like every route here; a new layer is audited by the document store
  // (`savesphere.annotation-layer-created`, ids only). The PDF blob is not read or written.
  typed.post(
    `${ITEM}/attachments/:attachmentId/annotation-layer`,
    { preHandler, schema: { params: SaveSphereAttachmentParams, response: { 200: SaveSphereAnnotationLayer, ...ERRORS } } },
    async (request, reply) => runDocs(reply, (_notes, docs) => {
      const { id, attachmentId } = request.params;
      return reply.code(200).send(annotationLayerBody(id, attachmentId, docs.ensurePdfAnnotationLayer(id, attachmentId, null)));
    }),
  );

  typed.get(
    `${HUB_SAVESPHERE_PATHS.blobs}/:sha`,
    {
      // No automatic HEAD: this route streams, and a client that wants the size or the type lists the item's attachments.
      exposeHeadRoute: false,
      preHandler,
      schema: { params: SaveSphereBlobParams, querystring: SaveSphereBlobQuery, response: { 200: SaveSphereBlobBytes, 206: SaveSphereBlobBytes, ...BLOB_ERRORS } },
    },
    async (request, reply) => {
      const notes = options.notes();
      const blobs = options.blobs();
      if (notes === undefined || blobs === undefined) return unavailable(reply);
      return serveBlob({
        reply, notes, blobs, principal: (request.owner as OwnerContext).ownerId, sha: request.params.sha, disposition: request.query.disposition, headers: request.headers,
      });
    },
  );

  // ---- Collections ---------------------------------------------------------------------------------------------------------------------------

  typed.post(
    HUB_SAVESPHERE_PATHS.collections,
    { preHandler, schema: { body: SaveSphereCollectionCreateRequest, response: { 201: SaveSphereCollection, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(201).send(notes.collections.create(request.body, actorOf(request)))),
  );

  typed.get(
    HUB_SAVESPHERE_PATHS.collections,
    { preHandler, schema: { querystring: SaveSphereCollectionListQuery, response: { 200: SaveSphereCollectionsResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send({ collections: notes.collections.list({ includeTrashed: request.query.includeTrashed === 'true', counts: true }) })),
  );

  typed.get(
    HUB_SAVESPHERE_PATHS.collectionsTree,
    { preHandler, schema: { querystring: SaveSphereCollectionListQuery, response: { 200: SaveSphereCollectionTreeResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send({ collections: notes.collections.tree({ includeTrashed: request.query.includeTrashed === 'true', counts: true }) })),
  );

  typed.post(
    HUB_SAVESPHERE_PATHS.collectionsReorder,
    { preHandler, schema: { body: SaveSphereCollectionReorderRequest, response: { 200: SaveSphereCollectionsResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send({ collections: notes.collections.reorder(request.body.parentId, request.body.orderedIds, actorOf(request)) })),
  );

  typed.patch(
    COLLECTION,
    { preHandler, schema: { params: IdParams, body: SaveSphereCollectionUpdateRequest, response: { 200: SaveSphereCollection, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      const { name, parentId } = request.body;
      if (name === undefined && parentId === undefined) throw new SaveSphereError('invalid', 'A collection edit names a new name, a new parent or both.');
      if (name !== undefined && !isValidCollectionName(name)) throw new SaveSphereError('invalid', 'The collection name is not valid.');
      const actor = actorOf(request);
      // The move can refuse (a cycle, too deep) and the name was validated above, so the move goes first and a refused one leaves the name alone.
      let view = notes.collections.get(request.params.id);
      if (view === undefined) throw new SaveSphereError('not-found', 'That collection does not exist.');
      if (parentId !== undefined) view = notes.collections.move(request.params.id, parentId, actor);
      if (name !== undefined) view = notes.collections.rename(request.params.id, name, actor);
      return reply.code(200).send(view);
    }),
  );

  typed.post(
    `${COLLECTION}/trash`,
    { preHandler, schema: { params: IdParams, response: { 200: SaveSphereCollection, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send(notes.collections.trash(request.params.id, actorOf(request)))),
  );

  typed.post(
    `${COLLECTION}/restore`,
    { preHandler, schema: { params: IdParams, response: { 200: SaveSphereCollection, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send(notes.collections.restore(request.params.id, actorOf(request)))),
  );

  typed.get(
    COLLECTION_ITEMS,
    { preHandler, schema: { params: IdParams, querystring: SaveSphereCollectionItemsQuery, response: { 200: SaveSphereItemPage, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      if (notes.collections.get(request.params.id) === undefined) throw new SaveSphereError('not-found', 'That collection does not exist.');
      return reply.code(200).send(notes.collections.listItems(request.params.id, listQuery(request.query)));
    }),
  );

  typed.put(
    COLLECTION_ITEM,
    { preHandler, schema: { params: MemberParams, response: { 200: SaveSphereMembershipAddedResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      requireItem(notes, request.params.itemId);
      return reply.code(200).send(notes.collections.addItem(request.params.id, request.params.itemId, actorOf(request)));
    }),
  );

  typed.delete(
    COLLECTION_ITEM,
    { preHandler, schema: { params: MemberParams, response: { 200: SaveSphereMembershipRemovedResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      requireItem(notes, request.params.itemId);
      return reply.code(200).send(notes.collections.removeItem(request.params.id, request.params.itemId, actorOf(request)));
    }),
  );

  // ---- Tags ----------------------------------------------------------------------------------------------------------------------------------

  typed.get(
    HUB_SAVESPHERE_PATHS.tags,
    { preHandler, schema: { response: { 200: SaveSphereTagsResponse, ...ERRORS } } },
    async (_request, reply) => run(reply, (notes) => reply.code(200).send({ tags: notes.tags.list() })),
  );

  typed.patch(
    `${HUB_SAVESPHERE_PATHS.tags}/:id`,
    { preHandler, schema: { params: IdParams, body: SaveSphereTagNameRequest, response: { 200: SaveSphereTag, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send(notes.tags.rename(request.params.id, request.body.name, actorOf(request)))),
  );

  typed.post(
    `${HUB_SAVESPHERE_PATHS.tags}/:id/merge`,
    { preHandler, schema: { params: IdParams, body: SaveSphereTagMergeRequest, response: { 200: SaveSphereTagMergeResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send(notes.tags.merge(request.params.id, request.body.targetId, actorOf(request)))),
  );

  // ---- Links ---------------------------------------------------------------------------------------------------------------------------------

  typed.post(
    HUB_SAVESPHERE_PATHS.links,
    { preHandler, schema: { body: SaveSphereLinkCreateRequest, response: { 201: SaveSphereLink, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(201).send(notes.links.create(request.body))),
  );

  typed.patch(
    `${HUB_SAVESPHERE_PATHS.links}/:id`,
    { preHandler, schema: { params: IdParams, body: SaveSphereLinkUpdateRequest, response: { 200: SaveSphereLink, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send(notes.links.updateLabel(request.params.id, request.body.label))),
  );

  typed.delete(
    `${HUB_SAVESPHERE_PATHS.links}/:id`,
    { preHandler, schema: { params: IdParams, response: { 200: OkResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => (notes.links.remove(request.params.id)
      ? reply.code(200).send({ ok: true as const })
      : fail(reply, 404, 'not-found', 'That link does not exist.', 'not-found'))),
  );

  typed.get(
    `${ITEM}/links`,
    { preHandler, schema: { params: IdParams, response: { 200: SaveSphereLinksResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      requireItem(notes, request.params.id);
      return reply.code(200).send({ links: notes.links.listFrom(request.params.id) });
    }),
  );

  typed.get(
    `${ITEM}/backlinks`,
    { preHandler, schema: { params: IdParams, querystring: SaveSphereBacklinksQuery, response: { 200: SaveSphereBacklinksResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      requireItem(notes, request.params.id);
      const { blockId, includeTrashed, limit, cursor } = request.query;
      return reply.code(200).send(notes.links.backlinks(request.params.id, {
        ...(blockId === undefined ? {} : { blockId }),
        ...(includeTrashed === undefined ? {} : { includeTrashed: includeTrashed === 'true' }),
        ...(limit === undefined ? {} : { limit: Number(limit) }),
        ...(cursor === undefined ? {} : { cursor }),
      }));
    }),
  );

  // ---- Change feed ---------------------------------------------------------------------------------------------------------------------------

  typed.get(
    HUB_SAVESPHERE_PATHS.feed,
    { preHandler, schema: { querystring: SaveSphereFeedQuery, response: { 200: SaveSphereFeedResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send(readFeed(notes.ctx.db, num(request.query.afterSeq) ?? 0, num(request.query.limit)))),
  );

  // ---- Documents -----------------------------------------------------------------------------------------------------------------------------

  typed.get(
    `${ITEM}/doc`,
    { preHandler, schema: { params: IdParams, querystring: SaveSphereDocAddressQuery, response: { 200: SaveSphereDocStateResponse, ...ERRORS } } },
    async (request, reply) => runDocs(reply, (_notes, docs) => {
      const view = docs.getState(docRefOf(request.params.id, request.query.docId));
      return reply.code(200).send({ itemId: request.params.id, docId: view.docId, kind: view.kind, state: encodeBase64(view.state), seq: view.seq, bytes: view.bytes });
    }),
  );

  typed.post(
    `${ITEM}/doc/updates`,
    { preHandler, bodyLimit: SAVESPHERE_DOC_PUSH_BODY_LIMIT, schema: { params: IdParams, querystring: SaveSphereDocAddressQuery, body: SaveSphereDocPushRequest, response: { 200: SaveSphereDocPushResponse, ...DOC_ERRORS } } },
    async (request, reply) => runDocs(reply, (_notes, docs) => {
      const updates: Uint8Array[] = [];
      for (const input of request.body.updates) {
        const bytes = decodeBase64(input.update);
        if (bytes === null) return fail(reply, 400, 'bad-request', 'An update is not valid base64.', 'invalid-update');
        updates.push(bytes);
      }
      // The writer's own passages and links are shape-checked by the schema and dropped: the materializer derives both from the merged state.
      return reply.code(200).send(docs.batchPush(docRefOf(request.params.id, request.query.docId), updates, null));
    }),
  );

  typed.get(
    `${ITEM}/doc/updates`,
    { preHandler, schema: { params: IdParams, querystring: SaveSphereDocPullQuery, response: { 200: SaveSphereDocPullResponse, ...ERRORS } } },
    async (request, reply) => runDocs(reply, (_notes, docs) => {
      const page = docs.pullUpdates(docRefOf(request.params.id, request.query.docId), num(request.query.afterSeq) ?? 0, num(request.query.limit));
      return reply.code(200).send({
        updates: page.updates.map((u) => ({ seq: u.seq, update: encodeBase64(u.update), origin: u.origin, deviceId: u.deviceId, at: u.at })),
        lastSeq: page.lastSeq,
        hasMore: page.hasMore,
      });
    }),
  );

  // ---- Version history and the history setting (Milestone 873) ---------------------------------------------------------------------------------

  typed.get(
    `${ITEM}/history`,
    { preHandler, schema: { params: IdParams, querystring: SaveSphereHistoryQuery, response: { 200: SaveSphereHistoryResponse, ...ERRORS } } },
    async (request, reply) => runHistory(reply, (history) => reply.code(200).send(history.list(request.params.id, {
      ...(request.query.limit === undefined ? {} : { limit: Number(request.query.limit) }),
      ...(request.query.cursor === undefined ? {} : { cursor: request.query.cursor }),
    }))),
  );

  typed.get(
    `${ITEM}/history/compare`,
    { preHandler, schema: { params: IdParams, querystring: SaveSphereHistoryCompareQuery, response: { 200: SaveSphereHistoryCompareResponse, ...ERRORS } } },
    async (request, reply) => runHistory(reply, (history) => reply.code(200).send(history.compare(request.params.id, request.query.from, request.query.to))),
  );

  typed.post(
    `${ITEM}/history/named`,
    { preHandler, schema: { params: IdParams, body: SaveSphereNameVersionRequest, response: { 200: SaveSphereHistoryVersion, ...DOC_ERRORS } } },
    async (request, reply) => runHistory(reply, (history) => reply.code(200).send(history.nameVersion(request.params.id, request.body.label, actorOf(request)))),
  );

  typed.post(
    `${ITEM}/history/:versionId/restore`,
    { preHandler, schema: { params: SaveSphereHistoryParams, response: { 200: SaveSphereHistoryRestoreResponse, ...DOC_ERRORS } } },
    async (request, reply) => runHistory(reply, (history) => reply.code(200).send(history.restore(request.params.id, request.params.versionId, actorOf(request)))),
  );

  typed.get(
    HUB_SAVESPHERE_HISTORY_SETTINGS_PATH,
    { preHandler, schema: { response: { 200: SaveSphereHistorySettings, ...ERRORS } } },
    async (_request, reply) => runHistory(reply, (history) => reply.code(200).send(history.getSettings())),
  );

  typed.put(
    HUB_SAVESPHERE_HISTORY_SETTINGS_PATH,
    { preHandler, schema: { body: SaveSphereHistorySettingsRequest, response: { 200: SaveSphereHistorySettings, ...ERRORS } } },
    async (request, reply) => runHistory(reply, (history) => reply.code(200).send(history.updateSettings(request.body, actorOf(request)))),
  );
  // ---- Trash and the permanent purge (Milestone 874, PD-167) ---------------------------------------------------------------------------------
  // The Destructive-Action Contract: `purge/preview` changes and audits nothing and issues a single-use, 60-second token bound to the SESSION and to the digest of
  // the exact selection (item ids and revisions); `purge` needs step-up and that token, re-reads the selection and deletes. Consequence class: database-write and
  // filesystem-write. A token for another selection, another session, an older state of the trash, a spent or expired one all delete nothing.

  typed.get(
    HUB_SAVESPHERE_TRASH_PATH,
    { preHandler, schema: { response: { 200: SaveSphereTrashSummary, ...ERRORS } } },
    async (_request, reply) => runPurge(reply, (purge) => reply.code(200).send(purge.trashSummary())),
  );

  const selectionOf = (body: { itemIds?: string[] | undefined }): PurgeSelection => (body.itemIds === undefined ? {} : { itemIds: body.itemIds });

  typed.post(
    HUB_SAVESPHERE_PURGE_PREVIEW_PATH,
    { preHandler: [preHandler, requireStepUp], schema: { body: SaveSpherePurgePreviewRequest, response: { 200: SaveSpherePurgePreview, ...ERRORS } } },
    async (request, reply) => runPurge(reply, (purge) => {
      const plan = purge.plan(selectionOf(request.body));
      const at = options.now();
      const confirmToken = options.confirmations.issue({ action: SAVESPHERE_PURGE_ACTION, digest: plan.digest, bindingId: (request.owner as OwnerContext).sessionHash, now: at });
      return reply.code(200).send({
        confirmToken, expiresAt: ConfirmationStore.expiresAt(at), consequenceClass: [...SAVESPHERE_PURGE_CONSEQUENCE_CLASS],
        summary: { action: SAVESPHERE_PURGE_ACTION, ...plan.summary },
      });
    }),
  );

  typed.post(
    HUB_SAVESPHERE_PURGE_PATH,
    { preHandler: [preHandler, requireStepUp], schema: { body: SaveSpherePurgeRequest, response: { 200: SaveSpherePurgeResponse, ...ERRORS } } },
    async (request, reply) => {
      nostore(reply);
      const purge = options.purge();
      if (purge === undefined) return unavailable(reply);
      // `client: 'desktop'` is a claim only an owner bearer bound to a registered desktop can make (checked before the token is touched, so a refused claim spends nothing).
      let desktopDeviceId: string | undefined;
      if (request.body.client === 'desktop') {
        const ctx = request.owner as OwnerContext;
        if (ctx.kind !== 'bearer' || ctx.deviceId === null || options.desktopDevice?.(ctx.deviceId) !== true) return fail(reply, 400, 'bad-request', 'Only the desktop app can say it is the desktop app.', 'invalid');
        desktopDeviceId = ctx.deviceId;
      }
      // The token is spent on every attempt. A selection that cannot be planned any more (an item restored or purged since the preview) never matches the digest.
      let plan: PurgePlan | undefined;
      try { plan = purge.plan(selectionOf(request.body)); } catch (error) { if (!(error instanceof SaveSphereError)) throw error; }
      const verdict = options.confirmations.consumeDetailed({
        token: request.body.confirmToken, action: SAVESPHERE_PURGE_ACTION, digest: plan?.digest ?? 'none', bindingId: (request.owner as OwnerContext).sessionHash, now: options.now(),
      });
      if (verdict === 'invalid') return fail(reply, 403, 'forbidden', 'The confirmation is missing, expired, already used or belongs to another selection or session.');
      const stale = (): FastifyReply => fail(reply, 409, 'conflict', 'The trash changed since the preview. Preview the purge again.', 'stale-preview');
      if (verdict === 'digest-mismatch' || plan === undefined) return stale();
      try {
        const result = await purge.apply(plan, actorOf(request), desktopDeviceId === undefined ? {} : { desktopDeviceId });
        for (const id of plan.itemIds) app.saveSphereDocSockets?.endItem(id);
        return reply.code(200).send(result);
      } catch (error) {
        // The service re-reads the selection inside the transaction: a revision that moved in between is the same stale preview.
        if (error instanceof SaveSphereError && error.code === 'stale-revision') return stale();
        return refuse(reply, error);
      }
    },
  );
}
