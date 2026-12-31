import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import Type from 'typebox';
import type { Db } from '@dude-devtools/sqlite-store';
import { getRow } from '@dude-devtools/sqlite-store';
import { NOTE_LIKE_ITEM_TYPES } from '@dude-devtools/savesphere';
import {
  HUB_SAVESPHERE_REPLICA_PATH, HUB_SAVESPHERE_REPLICA_PATHS, SAVESPHERE_DOC_PUSH_BODY_LIMIT, SAVESPHERE_ID_PATTERN, SAVESPHERE_REPLICA_BUDGET_LIMITS, SAVESPHERE_REPLICA_CATEGORY,
  SAVESPHERE_REPLICA_DEFAULT_BUDGET_BYTES, SAVESPHERE_REPLICA_OPS_BODY_LIMIT, SAVESPHERE_REPLICA_REJECT_REASONS, SaveSphereBlobBytes, SaveSphereBlobParams, SaveSphereBlobQuery, SaveSphereDocAddressQuery, SaveSphereDocPullQuery,
  SaveSphereDocPullResponse, SaveSphereDocPushRequest, SaveSphereDocPushResponse, SaveSphereDocStateResponse, SaveSphereErrorEnvelope, SaveSphereReplicaBudget,
  SaveSphereReplicaBudgetRequest, SaveSphereReplicaConfirmRequest, SaveSphereReplicaEmptyRequest, SaveSphereReplicaEntitiesRequest, SaveSphereReplicaEntitiesResponse, SaveSphereReplicaFeedQuery, SaveSphereReplicaFeedResponse,
  SAVESPHERE_REPLICA_FEED_VERSION, SaveSphereReplicaOpsRequest, SaveSphereReplicaOpsResponse, SaveSphereReplicaPreview, SaveSphereReplicaPreviewQuery, SaveSphereReplicaState, SaveSphereAttachment, SaveSphereAttachmentCreateRequest, SaveSphereAnnotationLayer, SaveSphereAttachmentParams,
} from '@dude-devtools/contracts/hub';
import type { SaveSphereReplicaEntitiesResponse as EntitiesResponse, SaveSphereReplicaEntityRef, SaveSphereReplicaOpResult, SaveSphereReplicaPlatform } from '@dude-devtools/contracts/hub';
import type { BlobStore } from '../../blobs/blob-store.js';
import { deviceConsents } from '../../collab/collab-consent.js';
import { presenceName } from '../../realtime/item-presence.js';
import { loadReplicaCommentThreads, loadReplicaComments } from '../../savesphere/replica-comments.js';
import { createReplicaMarks } from '../../savesphere/replica-marks.js';
import type { ReplicaMarks } from '../../savesphere/replica-marks.js';
import { createCommentService } from '../../savesphere/sharing/comment-service.js';
import { loadBookmarks } from '../../savesphere/capture/bookmark-rows.js';
import { feedFloor, readFeed, latestFeedSeq } from '../../savesphere/change-feed.js';
import { loadReplicaPassages } from '../../savesphere/replica-passages.js';
import { loadReminders, loadStructureEntities, loadTaskCompletions } from '../../savesphere/structure/replica-entities.js';
import { loadCardReviews, loadCardStates } from '../../savesphere/srs/replica-cards.js';
import { cardsServiceOf } from '../../savesphere/srs/index.js';
import { getOwner } from '../../auth/owner.js';
import { SaveSphereError } from '../../savesphere/context.js';
import { docRefOf } from '../../savesphere/docs/doc-store.js';
import type { DocStore } from '../../savesphere/docs/doc-store.js';
import type { NotesServices } from '../../savesphere/index.js';
import type { MetadataOpEnvelope } from '../../savesphere/metadata-ops.js';
import type { ReplicaService, ReplicaView } from '../../savesphere/replica-service.js';
import { audit } from '../../security/audit.js';
import {
  SAVESPHERE_UNAVAILABLE_MESSAGE, annotationLayerBody, createBlobServer, decodeBase64, encodeBase64, saveSphereFail, saveSphereRefuse,
} from './savesphere-route-support.js';

type Preparer = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

export interface SaveSphereReplicaRouteOptions {
  /** The Hub's `dude-devtools.db`: device registration (platform) and the device's own state report (category consent), and the audit log. */
  db: Db;
  now: () => number;
  /** The device-token resolver with its per-device rate-limit bucket, as every device route uses. */
  requireDevice: Preparer;
  /** The notes-core services, supplied by `run` once `savesphere.db` is open; without them every route answers 409. */
  notes: () => NotesServices | undefined;
  docs: () => DocStore | undefined;
  blobs: () => BlobStore | undefined;
  replicas: () => ReplicaService | undefined;
  /** Told the item whose comments a replica's operation changed. */
  commentsChanged?: (itemId: string) => void;
}

/** `savesphere.replica-refused` at most once per device and reason per hour (memory, bounded), like `standby.denied`. */
export const SAVESPHERE_REPLICA_REFUSED_AUDIT_INTERVAL_MS = 3600_000;
const AUDIT_MEMORY_MAX = 1024;

const ERRORS = { 400: SaveSphereErrorEnvelope, 401: SaveSphereErrorEnvelope, 403: SaveSphereErrorEnvelope, 404: SaveSphereErrorEnvelope, 409: SaveSphereErrorEnvelope } as const;
const DOC_ERRORS = { ...ERRORS, 413: SaveSphereErrorEnvelope } as const;
const BLOB_ERRORS = { ...ERRORS, 416: SaveSphereErrorEnvelope, 429: SaveSphereErrorEnvelope } as const;
const IdParams = Type.Object({ id: Type.String({ pattern: SAVESPHERE_ID_PATTERN }) });
const DOC = `${HUB_SAVESPHERE_REPLICA_PATH}/items/:id/doc`;
const ipOf = (request: FastifyRequest): string => request.ip || 'unknown';

/** How far a route needs the replica to have come: category consent only, an enabled replica, or a confirmed one. */
type Stage = 'category' | 'enabled' | 'confirmed';

/**
 * The SaveSphere replica routes (32-SS2, Milestone 876, PD-158, PD-159, PD-171, PD-174): the device-credential counterpart of the owner routes of Milestone 867.
 * Contracts: `@dude-devtools/contracts/hub` `savesphere-replica.schema.ts`, which lists every route, its stage and its refusals.
 *
 * Credential type: a DEVICE TOKEN only, resolved by `requireDevice` (so a revoked or expired token is 401 on the next call, an owner cookie or bearer the resolver's 403,
 * an ingest token or nothing 401), and then, per route, the SaveSphere gate: the device's OWN last state report must carry `categories.savesphere: true` (403
 * `category-disabled`), its `replicas` row must be enabled (403 `replica-not-enabled`) and, for the sync routes, confirmed (403 `replica-not-confirmed`). The gate is
 * re-read on every request, so a device that turns the category off stops reading and writing on its next report, and a revoked device on its next call.
 * `disable` needs the token alone, so a device can always leave. Nothing here lets a device act as the owner: the owner routes keep their own credential.
 *
 * `POST /replica/entities` is how a replica learns what a feed page names (the feed carries only kind, id, op and revision): the current bodies of at most 100 items,
 * collections, tags, links and attachments. A reference that names nothing a replica may hold answers as `missing`; a vault id is indistinguishable from an unknown one.
 *
 * What a replica can reach is what the services return: `items` holds notes and files only, the vault has no rows in it, in the feed or in the document and blob
 * tables, and an operation naming a vault type is `rejected` with `vault-type`. Audit: `savesphere.replica-enabled`, `-confirmed` and `-disabled` through the services'
 * outbox (device id and counts only) and `savesphere.replica-refused` (hourly per device and reason, closed reason). Feed, operation, document and blob traffic is not audited
 * (the services' own `savesphere.*` rows describe a committed change). Never a credential, a title, a name or a body in an audit row or a log line.
 */
export function registerSaveSphereReplicaRoutes(app: FastifyInstance, options: SaveSphereReplicaRouteOptions): void {
  const { db, now } = options;
  const typed = app.withTypeProvider<TypeBoxTypeProvider>();
  const nostore = (reply: FastifyReply): void => void reply.header('Cache-Control', 'no-store');
  const fail = saveSphereFail;
  const refusedAt = new Map<string, number>();
  const serveBlob = createBlobServer();

  const platformOf = (deviceId: string): SaveSphereReplicaPlatform =>
    getRow<{ platform: string }>(db.prepare('SELECT platform FROM devices WHERE device_id = ?'), deviceId)?.platform === 'android' ? 'android' : 'desktop';

  function noteRefusal(request: FastifyRequest, reason: 'category-disabled' | 'replica-not-enabled' | 'replica-not-confirmed'): void {
    const deviceId = request.device!.deviceId;
    const key = `${deviceId}:${reason}`;
    const at = now();
    const last = refusedAt.get(key);
    if (last !== undefined && at - last < SAVESPHERE_REPLICA_REFUSED_AUDIT_INTERVAL_MS) return;
    refusedAt.delete(key);
    if (refusedAt.size >= AUDIT_MEMORY_MAX) {
      const oldest = refusedAt.keys().next().value;
      if (oldest !== undefined) refusedAt.delete(oldest);
    }
    refusedAt.set(key, at);
    audit(db, { event: 'savesphere.replica-refused', outcome: 'denied', actorKind: 'device', actorId: deviceId, ip: ipOf(request), detail: { deviceId, reason }, now: at });
  }

  /** The device token, then the SaveSphere gate up to `stage`. */
  const gate = (stage: Stage | 'none'): Preparer => async (request, reply) => {
    const denied = await options.requireDevice(request, reply);
    if (denied !== undefined) return denied;
    nostore(reply);
    const replicas = options.replicas();
    if (replicas === undefined) return fail(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');
    if (stage === 'none') return undefined;
    const deviceId = request.device!.deviceId;
    if (!deviceConsents(db, deviceId, SAVESPHERE_REPLICA_CATEGORY, { requireFirstSync: false })) {
      noteRefusal(request, 'category-disabled');
      return fail(reply, 403, 'forbidden', 'This device has not turned on the SaveSphere sync category.', 'category-disabled');
    }
    if (stage === 'category') return undefined;
    const state = replicas.get(deviceId);
    if (state === undefined || !state.enabled) {
      noteRefusal(request, 'replica-not-enabled');
      return fail(reply, 403, 'forbidden', 'This device has not enabled its SaveSphere replica.', 'replica-not-enabled');
    }
    if (stage === 'enabled') return undefined;
    if (!state.confirmed) {
      noteRefusal(request, 'replica-not-confirmed');
      return fail(reply, 403, 'forbidden', 'This device has not confirmed its SaveSphere first-sync preview and budget.', 'replica-not-confirmed');
    }
    return undefined;
  };

  /** The owner id is the key of the deterministic journal entry ids (Milestone 1021): a replica needs it to open an entry offline. */
  const ownerKeyOf = (): string | undefined => getOwner(db)?.ownerId;
  const stateBody = (deviceId: string, view: ReplicaView): SaveSphereReplicaState => ({ ...view, platform: platformOf(deviceId), ...(ownerKeyOf() === undefined ? {} : { ownerKey: ownerKeyOf()! }) });
  const idleState = (deviceId: string): SaveSphereReplicaState => {
    const platform = platformOf(deviceId);
    return { enabled: false, confirmed: false, confirmedAt: null, platform, budgetBytes: SAVESPHERE_REPLICA_DEFAULT_BUDGET_BYTES[platform], usedBytes: 0, lastSeq: 0, lastSyncedAt: null, headSeq: 0 };
  };

  /** Runs `work` against the services; a refusal of a service or the document store is the SaveSphere envelope, anything else a 500. */
  const guarded = (reply: FastifyReply, work: () => FastifyReply): FastifyReply => {
    try { return work(); } catch (error) { return saveSphereRefuse(reply, error); }
  };
  const replicasOf = (): ReplicaService => options.replicas()!;
  let marks: ReplicaMarks | undefined;
  const marksOf = (notes: NotesServices): ReplicaMarks => (marks ??= createReplicaMarks({ ctx: notes.ctx, engine: () => notes.structure, hubDb: db }));

  // ---- Control -----------------------------------------------------------------------------------------------------------------------------------

  typed.post(
    HUB_SAVESPHERE_REPLICA_PATHS.enable,
    { preHandler: gate('category'), schema: { body: SaveSphereReplicaEmptyRequest, response: { 200: SaveSphereReplicaState, ...ERRORS } } },
    async (request, reply) => guarded(reply, () => {
      const deviceId = request.device!.deviceId;
      return reply.code(200).send(stateBody(deviceId, replicasOf().enable(deviceId, platformOf(deviceId))));
    }),
  );

  typed.get(
    HUB_SAVESPHERE_REPLICA_PATHS.preview,
    { preHandler: gate('enabled'), schema: { querystring: SaveSphereReplicaPreviewQuery, response: { 200: SaveSphereReplicaPreview, ...ERRORS } } },
    async (request, reply) => guarded(reply, () => {
      const deviceId = request.device!.deviceId;
      const budget = request.query.budgetBytes === undefined ? undefined : Number(request.query.budgetBytes);
      const preview = replicasOf().preview(deviceId, budget);
      const platform = platformOf(deviceId);
      return reply.code(200).send({
        ...preview, platform, defaultBudgetBytes: SAVESPHERE_REPLICA_DEFAULT_BUDGET_BYTES[platform],
        minBudgetBytes: SAVESPHERE_REPLICA_BUDGET_LIMITS.minBytes, maxBudgetBytes: SAVESPHERE_REPLICA_BUDGET_LIMITS.maxBytes, vaultExcluded: true as const,
      });
    }),
  );

  typed.post(
    HUB_SAVESPHERE_REPLICA_PATHS.confirm,
    { preHandler: gate('enabled'), schema: { body: SaveSphereReplicaConfirmRequest, response: { 200: SaveSphereReplicaState, ...ERRORS } } },
    async (request, reply) => guarded(reply, () => {
      const deviceId = request.device!.deviceId;
      return reply.code(200).send(stateBody(deviceId, replicasOf().confirm(deviceId, request.body.budgetBytes)));
    }),
  );

  const budgetBody = (deviceId: string, view: ReplicaView) => {
    const platform = platformOf(deviceId);
    return {
      platform, budgetBytes: view.budgetBytes, defaultBudgetBytes: SAVESPHERE_REPLICA_DEFAULT_BUDGET_BYTES[platform], usedBytes: view.usedBytes,
      minBudgetBytes: SAVESPHERE_REPLICA_BUDGET_LIMITS.minBytes, maxBudgetBytes: SAVESPHERE_REPLICA_BUDGET_LIMITS.maxBytes,
    };
  };

  typed.get(
    HUB_SAVESPHERE_REPLICA_PATHS.budgets,
    { preHandler: gate('enabled'), schema: { response: { 200: SaveSphereReplicaBudget, ...ERRORS } } },
    async (request, reply) => guarded(reply, () => {
      const deviceId = request.device!.deviceId;
      return reply.code(200).send(budgetBody(deviceId, replicasOf().get(deviceId)!));
    }),
  );

  typed.put(
    HUB_SAVESPHERE_REPLICA_PATHS.budgets,
    { preHandler: gate('enabled'), schema: { body: SaveSphereReplicaBudgetRequest, response: { 200: SaveSphereReplicaBudget, ...ERRORS } } },
    async (request, reply) => guarded(reply, () => {
      const deviceId = request.device!.deviceId;
      const { budgetBytes, usedBytes } = request.body;
      return reply.code(200).send(budgetBody(deviceId, replicasOf().setBudget(deviceId, {
        ...(budgetBytes === undefined ? {} : { budgetBytes }), ...(usedBytes === undefined ? {} : { usedBytes }),
      })));
    }),
  );

  typed.post(
    HUB_SAVESPHERE_REPLICA_PATHS.disable,
    { preHandler: gate('none'), schema: { body: SaveSphereReplicaEmptyRequest, response: { 200: SaveSphereReplicaState, ...ERRORS } } },
    async (request, reply) => guarded(reply, () => {
      const deviceId = request.device!.deviceId;
      const view = replicasOf().disable(deviceId);
      return reply.code(200).send(view === undefined ? idleState(deviceId) : stateBody(deviceId, view));
    }),
  );

  // ---- Metadata feed and operations --------------------------------------------------------------------------------------------------------------

  typed.get(
    HUB_SAVESPHERE_REPLICA_PATHS.feed,
    { preHandler: gate('confirmed'), schema: { querystring: SaveSphereReplicaFeedQuery, response: { 200: SaveSphereReplicaFeedResponse, 410: SaveSphereErrorEnvelope, ...ERRORS } } },
    async (request, reply) => guarded(reply, () => {
      const notes = options.notes();
      if (notes === undefined) return fail(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');
      const afterSeq = request.query.afterSeq === undefined ? 0 : Number(request.query.afterSeq);
      const limit = request.query.limit === undefined ? undefined : Number(request.query.limit);
      // An older replica would pass the kinds it does not know and lose them, so it is refused with its cursor and data untouched (Milestone 1080).
      if (Number(request.query.feedVersion ?? '1') < SAVESPHERE_REPLICA_FEED_VERSION) return fail(reply, 409, 'conflict', 'Update DUDE on this device to keep SaveSphere in sync.', 'replica-outdated');
      // Deletions behind this cursor were compacted (Milestone 1089): the replica resynchronizes before it reads on.
      const floor = feedFloor(notes.ctx.db);
      if (replicasOf().cursorExpired(request.device!.deviceId, afterSeq, floor)) return fail(reply, 410, 'conflict', 'This device has been away too long to catch up change by change. It is checking what it holds against the Hub.', 'cursor-expired');
      // The cursor the device acknowledges is the one it asked after: it has applied everything up to it. A cursor ahead of the head (a restored Hub) is clamped.
      // The marks are brought up to date first, so this page can carry them.
      marksOf(notes).refresh(() => replicasOf().noteFeedPull(request.device!.deviceId, Math.min(afterSeq, latestFeedSeq(notes.ctx.db)), floor));
      const page = readFeed(notes.ctx.db, afterSeq, limit);
      return reply.code(200).send({ ...page, headSeq: latestFeedSeq(notes.ctx.db) });
    }),
  );

  typed.post(
    HUB_SAVESPHERE_REPLICA_PATHS.ops,
    { preHandler: gate('confirmed'), bodyLimit: SAVESPHERE_REPLICA_OPS_BODY_LIMIT, schema: { body: SaveSphereReplicaOpsRequest, response: { 200: SaveSphereReplicaOpsResponse, 413: SaveSphereErrorEnvelope, ...ERRORS } } },
    async (request, reply) => {
      const notes = options.notes();
      if (notes === undefined) return fail(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');
      const deviceId = request.device!.deviceId;
      const results: SaveSphereReplicaOpResult[] = [];
      // What the structure operations need beyond the notes services (Milestone 1021): the owner key of the journal ids and the flashcard service (it needs the document store).
      const docs = options.docs();
      const context = {
        ...(ownerKeyOf() === undefined ? {} : { ownerKey: ownerKeyOf()! }), ...(docs === undefined ? {} : { cards: cardsServiceOf(notes, docs) }),
        ownerName: presenceName(getOwner(db)?.displayName, 'Owner'),
        comments: createCommentService({ ctx: notes.ctx, docs: options.docs, ...(options.commentsChanged === undefined ? {} : { changed: options.commentsChanged }) }),
      };
      // Each operation is its own transaction (`applyOnce`): a refused one writes nothing and never rolls back the others.
      for (const envelope of request.body.ops) {
        try {
          const outcome = notes.ops.apply(deviceId, envelope as unknown as MetadataOpEnvelope, context);
          results.push(outcome.replayed
            ? { opId: envelope.opId, status: 'duplicate', appliedSeq: outcome.appliedSeq }
            : { opId: envelope.opId, status: 'applied', appliedSeq: outcome.appliedSeq, outcome: outcome.value });
        } catch (error) {
          if (!(error instanceof SaveSphereError)) throw error;
          results.push({ opId: envelope.opId, status: 'rejected', reason: (SAVESPHERE_REPLICA_REJECT_REASONS as readonly string[]).includes(error.code) ? (error.code as (typeof SAVESPHERE_REPLICA_REJECT_REASONS)[number]) : 'invalid', message: error.message });
        }
      }
      return reply.code(200).send({ results, headSeq: latestFeedSeq(notes.ctx.db) });
    },
  );

  // ---- Entities ----------------------------------------------------------------------------------------------------------------------------------

  // The types a replica may hold: files, bookmarks, canvases and every note-like type (a note and, from 32-SS5 Milestone 1009, task, journal, flashcard, person and event are served exactly like notes). The vault is not.
  const REPLICA_TYPES: readonly string[] = [...NOTE_LIKE_ITEM_TYPES, 'file', 'bookmark', 'canvas'];
  typed.post(
    HUB_SAVESPHERE_REPLICA_PATHS.entities,
    { preHandler: gate('confirmed'), schema: { body: SaveSphereReplicaEntitiesRequest, response: { 200: SaveSphereReplicaEntitiesResponse, ...ERRORS } } },
    async (request, reply) => guarded(reply, () => {
      const notes = options.notes();
      if (notes === undefined) return fail(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');
      const wanted: Record<SaveSphereReplicaEntityRef['kind'], string[]> = {
        item: [], collection: [], tag: [], link: [], attachment: [], bookmark: [], passages: [], 'item-type': [], 'property-def': [], 'item-property': [], view: [], 'saved-search': [], 'task-completion': [], reminder: [], 'card-review': [], 'card-state': [], 'comment-thread': [], comment: [], mark: [],
      };
      for (const ref of request.body.refs) if (!wanted[ref.kind].includes(ref.id)) wanted[ref.kind].push(ref.id);
      const body: EntitiesResponse = { items: [], collections: [], tags: [], links: [], attachments: [], missing: [] };
      const gone = (kind: SaveSphereReplicaEntityRef['kind'], id: string): void => void body.missing.push({ kind, id });
      // The items table holds notes, files and (from Milestone 898) bookmarks only (its CHECK), but a replica never trusts that alone: a body is returned only for those types, and a link or an
      // attachment only when every item it names is one.
      const known = new Map<string, boolean>();
      const replicable = (itemId: string): boolean => {
        let ok = known.get(itemId);
        if (ok === undefined) { const item = notes.items.get(itemId); ok = item !== undefined && REPLICA_TYPES.includes(item.type); known.set(itemId, ok); }
        return ok;
      };
      const found = new Set<string>();
      for (const item of notes.items.getMany(wanted.item)) {
        if (!REPLICA_TYPES.includes(item.type)) continue;
        known.set(item.id, true);
        found.add(item.id);
        body.items.push(item as EntitiesResponse['items'][number]);
      }
      for (const id of wanted.item) if (!found.has(id)) gone('item', id);
      for (const id of wanted.collection) { const v = notes.collections.get(id); if (v === undefined) gone('collection', id); else body.collections.push(v); }
      for (const id of wanted.tag) { const v = notes.tags.get(id); if (v === undefined) gone('tag', id); else body.tags.push(v); }
      for (const id of wanted.link) {
        const v = notes.links.get(id);
        if (v === undefined || !replicable(v.fromItemId) || (v.toItemId !== null && !replicable(v.toItemId))) gone('link', id); else body.links.push(v);
      }
      for (const id of wanted.attachment) {
        const v = notes.attachments.get(id);
        if (v === undefined || !replicable(v.itemId)) gone('attachment', id); else body.attachments.push(v);
      }
      // A bookmark row (Milestone 898) is answered only for an item that is a bookmark; the key is present only when one was asked for, so an older client still parses the answer.
      if (wanted.bookmark.length > 0) {
        const rows = loadBookmarks(notes.ctx, wanted.bookmark);
        body.bookmarks = [];
        for (const id of wanted.bookmark) { const v = rows.get(id); if (v === undefined || !replicable(id)) gone('bookmark', id); else body.bookmarks.push(v); }
      }
      // The derived passages of an item (Milestone 988, PD-232): its CURRENT bounded `ocr` and `annotation` text, only for an item a replica may hold (a vault id has no `items` row, so it is missing like an unknown one).
      if (wanted.passages.length > 0) {
        const { found, missing } = loadReplicaPassages(notes.ctx.db, wanted.passages);
        body.passages = found;
        for (const id of missing) gone('passages', id);
      }
      // The structure entities (32-SS5, Milestone 1007): the CURRENT bodies of types, definitions, stored values, views and saved searches a feed row named. Each list is present only when its kind was asked for.
      if (['item-type', 'property-def', 'item-property', 'view', 'saved-search'].some((kind) => wanted[kind as SaveSphereReplicaEntityRef['kind']].length > 0)) {
        const structure = loadStructureEntities(notes.ctx.db, {
          'item-type': wanted['item-type'], 'property-def': wanted['property-def'], 'item-property': wanted['item-property'], view: wanted.view, 'saved-search': wanted['saved-search'],
        }, replicable);
        if (wanted['item-type'].length > 0) body.itemTypes = structure.itemTypes;
        if (wanted['property-def'].length > 0) body.propertyDefs = structure.propertyDefs;
        if (wanted['item-property'].length > 0) body.itemProperties = structure.itemProperties;
        if (wanted.view.length > 0) body.views = structure.views;
        if (wanted['saved-search'].length > 0) body.savedSearches = structure.savedSearches;
        body.missing.push(...structure.missing);
      }
      // The task completion log rows (Milestone 1015, PD-247): the key is present only when one was asked for; a withdrawn, pruned or foreign row is missing.
      if (wanted['task-completion'].length > 0) {
        const completions = loadTaskCompletions(notes.ctx.db, wanted['task-completion'], replicable);
        body.taskCompletions = completions.found;
        for (const id of completions.missing) gone('task-completion', id);
      }
      // The reminders (Milestone 1016, PD-248): the key is present only when one was asked for; a deleted, trashed-item or foreign row is missing.
      if (wanted.reminder.length > 0) {
        const reminders = loadReminders(notes.ctx.db, wanted.reminder, replicable);
        body.reminders = reminders.found;
        for (const id of reminders.missing) gone('reminder', id);
      }
      // The flashcard review log rows and card states (Milestone 1018, PD-250): each key is present only when one was asked for; a row of a gone, trashed or foreign item is missing.
      if (wanted['card-review'].length > 0) {
        const reviews = loadCardReviews(notes.ctx.db, wanted['card-review'], replicable);
        body.cardReviews = reviews.found;
        for (const id of reviews.missing) gone('card-review', id);
      }
      if (wanted['card-state'].length > 0) {
        const states = loadCardStates(notes.ctx.db, wanted['card-state'], replicable);
        body.cardStates = states.found;
        for (const id of states.missing) gone('card-state', id);
      }
      // Comments and marks (32-SS6, Milestone 1080): each key is present only when one was asked for.
      if (wanted['comment-thread'].length > 0) {
        body.commentThreads = loadReplicaCommentThreads(notes.ctx.db, wanted['comment-thread'], replicable);
        const have = new Set(body.commentThreads.map((thread) => thread.id));
        for (const id of wanted['comment-thread']) if (!have.has(id)) gone('comment-thread', id);
      }
      if (wanted.comment.length > 0) {
        body.comments = loadReplicaComments(notes.ctx.db, wanted.comment, replicable);
        const have = new Set(body.comments.map((comment) => comment.id));
        for (const id of wanted.comment) if (!have.has(id)) gone('comment', id);
      }
      if (wanted.mark.length > 0) {
        body.marks = [];
        for (const id of wanted.mark) { const v = marksOf(notes).read(id); if (v === undefined) gone('mark', id); else body.marks.push(v); }
      }
      return reply.code(200).send(body);
    }),
  );

  // ---- Attachments (32-SS4, Milestone 972) --------------------------------------------------------------------------------------------------------

  // The device-credential counterpart of the owner's `POST /items/:id/attachments`: it adopts a completed upload of THIS device (the upload principal is the device, so another
  // principal's upload is indistinguishable from none) through the SAME service function, so every rule, ceiling, feed row and the `savesphere.attachment-added` audit row (with the
  // device as the actor) are the owner route's. Only items a replica may hold are reachable; anything else, a vault id included, answers as an unknown item.
  typed.post(
    `${HUB_SAVESPHERE_REPLICA_PATH}/items/:id/attachments`,
    { preHandler: gate('confirmed'), schema: { params: IdParams, body: SaveSphereAttachmentCreateRequest, response: { 201: SaveSphereAttachment, ...ERRORS } } },
    async (request, reply) => guarded(reply, () => {
      const notes = options.notes();
      if (notes === undefined) return fail(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');
      const item = notes.items.get(request.params.id);
      if (item === undefined || !REPLICA_TYPES.includes(item.type)) return fail(reply, 404, 'not-found', 'That item does not exist.', 'not-found');
      const deviceId = request.device!.deviceId;
      return reply.code(201).send(notes.attachments.add(request.params.id, request.body, { kind: 'device', id: deviceId }, { kind: 'device', id: deviceId }));
    }),
  );

  // The annotation layer of a PDF attachment (Milestone 976, PD-218, PD-226), the device-credential counterpart of the owner's route of the same shape: get or create, idempotent, the same store
  // call and the same `savesphere.annotation-layer-created` audit row (the device is the actor). Only items a replica may hold are reachable; anything else, a vault id included, answers as an unknown item.
  typed.post(
    `${HUB_SAVESPHERE_REPLICA_PATH}/items/:id/attachments/:attachmentId/annotation-layer`,
    { preHandler: gate('confirmed'), schema: { params: SaveSphereAttachmentParams, response: { 200: SaveSphereAnnotationLayer, ...ERRORS } } },
    async (request, reply) => guarded(reply, () => {
      const notes = options.notes();
      const docs = options.docs();
      if (notes === undefined || docs === undefined) return fail(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');
      const { id, attachmentId } = request.params;
      const item = notes.items.get(id);
      if (item === undefined || !REPLICA_TYPES.includes(item.type)) return fail(reply, 404, 'not-found', 'That item does not exist.', 'not-found');
      return reply.code(200).send(annotationLayerBody(id, attachmentId, docs.ensurePdfAnnotationLayer(id, attachmentId, request.device!.deviceId)));
    }),
  );

  // ---- Documents ---------------------------------------------------------------------------------------------------------------------------------

  const withDocs = (reply: FastifyReply, work: (docs: DocStore) => FastifyReply): FastifyReply => {
    const docs = options.docs();
    if (docs === undefined || options.notes() === undefined) return fail(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');
    return guarded(reply, () => work(docs));
  };

  typed.get(
    DOC,
    { preHandler: gate('confirmed'), schema: { params: IdParams, querystring: SaveSphereDocAddressQuery, response: { 200: SaveSphereDocStateResponse, ...ERRORS } } },
    async (request, reply) => withDocs(reply, (docs) => {
      const view = docs.getState(docRefOf(request.params.id, request.query.docId));
      return reply.code(200).send({ itemId: request.params.id, docId: view.docId, kind: view.kind, state: encodeBase64(view.state), seq: view.seq, bytes: view.bytes });
    }),
  );

  typed.post(
    `${DOC}/updates`,
    { preHandler: gate('confirmed'), bodyLimit: SAVESPHERE_DOC_PUSH_BODY_LIMIT, schema: { params: IdParams, querystring: SaveSphereDocAddressQuery, body: SaveSphereDocPushRequest, response: { 200: SaveSphereDocPushResponse, ...DOC_ERRORS } } },
    async (request, reply) => withDocs(reply, (docs) => {
      const updates: Uint8Array[] = [];
      for (const input of request.body.updates) {
        const bytes = decodeBase64(input.update);
        if (bytes === null) return fail(reply, 400, 'bad-request', 'An update is not valid base64.', 'invalid-update');
        updates.push(bytes);
      }
      // The writer's own passages and links are shape-checked by the schema and dropped: the materializer derives both from the merged state.
      return reply.code(200).send(docs.batchPush(docRefOf(request.params.id, request.query.docId), updates, request.device!.deviceId));
    }),
  );

  typed.get(
    `${DOC}/updates`,
    { preHandler: gate('confirmed'), schema: { params: IdParams, querystring: SaveSphereDocPullQuery, response: { 200: SaveSphereDocPullResponse, ...ERRORS } } },
    async (request, reply) => withDocs(reply, (docs) => {
      const page = docs.pullUpdates(
        docRefOf(request.params.id, request.query.docId), request.query.afterSeq === undefined ? 0 : Number(request.query.afterSeq), request.query.limit === undefined ? undefined : Number(request.query.limit),
      );
      return reply.code(200).send({
        updates: page.updates.map((u) => ({ seq: u.seq, update: encodeBase64(u.update), origin: u.origin, deviceId: u.deviceId, at: u.at })),
        lastSeq: page.lastSeq,
        hasMore: page.hasMore,
      });
    }),
  );

  // ---- Blobs -------------------------------------------------------------------------------------------------------------------------------------

  typed.get(
    `${HUB_SAVESPHERE_REPLICA_PATHS.blobs}/:sha`,
    {
      // No automatic HEAD: this route streams, as the owner route does.
      exposeHeadRoute: false,
      preHandler: gate('confirmed'),
      schema: { params: SaveSphereBlobParams, querystring: SaveSphereBlobQuery, response: { 200: SaveSphereBlobBytes, 206: SaveSphereBlobBytes, ...BLOB_ERRORS } },
    },
    async (request, reply) => {
      const notes = options.notes();
      const blobs = options.blobs();
      if (notes === undefined || blobs === undefined) return fail(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');
      return serveBlob({
        reply, notes, blobs, principal: `device:${request.device!.deviceId}`, sha: request.params.sha, disposition: request.query.disposition, headers: request.headers,
      });
    },
  );
}
