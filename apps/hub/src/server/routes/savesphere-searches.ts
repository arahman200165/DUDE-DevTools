import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import Type from 'typebox';
import {
  HUB_SAVESPHERE_PATHS, HUB_SAVESPHERE_SAVED_SEARCHES_PATH, HUB_SAVESPHERE_SAVED_SEARCHES_REORDER_PATH, SAVESPHERE_ID_PATTERN, SAVESPHERE_SMART_COLLECTION_FREEZE_ACTION,
  SAVESPHERE_SMART_COLLECTION_FREEZE_CONSEQUENCE_CLASS, SAVESPHERE_SMART_COLLECTION_MEMBERS_MAX, SAVESPHERE_STRUCTURE_ID_PATTERN, SaveSphereErrorEnvelope, SaveSphereInvalidQueryBody, SaveSphereQueryResult,
  SaveSphereSavedSearch, SaveSphereSavedSearchCreateRequest, SaveSphereSavedSearchEvaluateRequest, SaveSphereSavedSearchListQuery, SaveSphereSavedSearchReorderRequest, SaveSphereSavedSearchUpdateRequest,
  SaveSphereSavedSearchesResponse, SaveSphereSmartCollection, SaveSphereSmartCollectionCreateRequest, SaveSphereSmartCollectionFreezePreview, SaveSphereSmartCollectionFreezeRequest,
  SaveSphereSmartCollectionFreezeResponse, SaveSphereSmartCollectionFreezeUndoRequest, SaveSphereSmartCollectionFreezeUndoResponse, SaveSphereSmartCollectionMembersQuery,
} from '@dude-devtools/contracts/hub';
import type { OwnerContext } from '../../auth/owner-auth.js';
import { InvalidQueryError, SaveSphereError } from '../../savesphere/context.js';
import type { NotesServices } from '../../savesphere/index.js';
import type { FreezePlan } from '../../savesphere/structure/smart-collections-service.js';
import { ConfirmationStore } from '../../security/confirmation-store.js';
import { SAVESPHERE_UNAVAILABLE_MESSAGE, failureOf, saveSphereFail } from './savesphere-route-support.js';

type Preparer = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

export interface SaveSphereSearchesRouteOptions {
  requireOwner: Preparer;
  /** The notes-core services (they carry the structure services), supplied by `run` once `savesphere.db` is open; without them every route answers 409. */
  notes: () => NotesServices | undefined;
  /** The Hub's single-use confirmation store: the freeze preview issues a token over the plan's digest, the confirmation spends it. */
  confirmations: ConfirmationStore;
  now: () => number;
}

/** 400 is either the invalid-query body (with `issues`) or the plain envelope; the first alternative that validates is serialized. */
const BadRequest = Type.Union([SaveSphereInvalidQueryBody, SaveSphereErrorEnvelope]);
const ERRORS = { 400: BadRequest, 401: SaveSphereErrorEnvelope, 403: SaveSphereErrorEnvelope, 404: SaveSphereErrorEnvelope, 409: SaveSphereErrorEnvelope } as const;
const SearchParams = Type.Object({ id: Type.String({ pattern: SAVESPHERE_STRUCTURE_ID_PATTERN }) });
const CollectionParams = Type.Object({ id: Type.String({ pattern: SAVESPHERE_ID_PATTERN }) });

/**
 * The SaveSphere saved-search and smart-collection routes (32-SS5, Milestone 1013, PD-246; contract `@dude-devtools/contracts/hub` `savesphere-searches-routes.schema.ts`, which lists them): saved searches (CRUD,
 * reorder, evaluation), making a smart collection of one, a smart collection's members, and the two-step freeze of a smart collection into a normal one.
 *
 * Credential type: OWNER on every route (owner cookie plus CSRF in the browser, owner bearer on the desktop); a device token is 403, an ingest token or anything else 401, an anonymous request 401, and none of these
 * routes is in the gating allowlist. A replica evaluates a saved search on its own store and never calls them. The routes only translate: the services own the rules and commit each change in one transaction with its
 * feed rows and its closed `savesphere.*` audit row (ids and counts only: a name, a filter value or a text query is never audited or logged); an evaluation is a read and audits nothing.
 *
 * The freeze follows the Destructive-Action Contract's two steps (consequence class `database-write`): the preview changes and audits nothing and answers a single-use, 60-second token bound to the SESSION and to
 * the digest of the exact plan; the confirmation re-plans, spends the token on every attempt and applies only when the digest still matches. A missing, expired, used or foreign token is 403
 * (`confirmation-required`), a plan that moved since the preview is 409 (`stale-plan`); nothing changes in either case. The undo is a second, token-less route: it only restores what the freeze wrote and refuses
 * (409 `stale-plan`) when the collection has moved on.
 */
export function registerSaveSphereSearchesRoutes(app: FastifyInstance, options: SaveSphereSearchesRouteOptions): void {
  const typed = app.withTypeProvider<TypeBoxTypeProvider>();
  const preHandler = options.requireOwner;
  const actorOf = (request: FastifyRequest): { kind: 'owner'; id: string } => ({ kind: 'owner', id: (request.owner as OwnerContext).ownerId });
  const sessionOf = (request: FastifyRequest): string => (request.owner as OwnerContext).sessionHash;

  const refuse = (reply: FastifyReply, error: unknown): FastifyReply => {
    if (error instanceof InvalidQueryError) return reply.code(400).send({ error: { code: 'bad-request', message: error.message, reason: 'invalid-query' }, issues: error.issues.slice(0, 50).map((issue) => ({ code: issue.code, path: issue.path.slice(0, 200), message: issue.message.slice(0, 300) })) });
    if (error instanceof SaveSphereError) {
      const failure = error.code === 'limit-exceeded' ? { status: 409, code: 'conflict' as const } : failureOf(error.code);
      return saveSphereFail(reply, failure.status, failure.code, error.message, error.code);
    }
    throw error;
  };

  const run = (reply: FastifyReply, work: (notes: NotesServices) => FastifyReply): FastifyReply => {
    void reply.header('Cache-Control', 'no-store');
    const notes = options.notes();
    if (notes === undefined) return saveSphereFail(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');
    try { return work(notes); } catch (error) { return refuse(reply, error); }
  };

  const bool = (value: 'true' | 'false' | undefined): boolean => value === 'true';

  // ---- Saved searches -------------------------------------------------------------------------------------------------------------------------

  typed.get(HUB_SAVESPHERE_SAVED_SEARCHES_PATH, { preHandler, schema: { querystring: SaveSphereSavedSearchListQuery, response: { 200: SaveSphereSavedSearchesResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send({ savedSearches: notes.structure.savedSearches.list({ includeDeleted: bool(request.query.includeDeleted) }) })));

  typed.post(HUB_SAVESPHERE_SAVED_SEARCHES_REORDER_PATH, { preHandler, schema: { body: SaveSphereSavedSearchReorderRequest, response: { 200: SaveSphereSavedSearchesResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send({ savedSearches: notes.structure.savedSearches.reorder(request.body.orderedIds, actorOf(request)) })));

  typed.get(`${HUB_SAVESPHERE_SAVED_SEARCHES_PATH}/:id`, { preHandler, schema: { params: SearchParams, response: { 200: SaveSphereSavedSearch, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      const search = notes.structure.savedSearches.get(request.params.id);
      if (search === undefined) throw new SaveSphereError('not-found', 'That saved search does not exist.');
      return reply.code(200).send(search);
    }));

  typed.post(HUB_SAVESPHERE_SAVED_SEARCHES_PATH, { preHandler, schema: { body: SaveSphereSavedSearchCreateRequest, response: { 201: SaveSphereSavedSearch, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      const { id, name, query } = request.body;
      return reply.code(201).send(notes.structure.savedSearches.create({ name, ...(id === undefined ? {} : { id }), ...(query === undefined ? {} : { query }) }, actorOf(request)));
    }));

  typed.patch(`${HUB_SAVESPHERE_SAVED_SEARCHES_PATH}/:id`, { preHandler, schema: { params: SearchParams, body: SaveSphereSavedSearchUpdateRequest, response: { 200: SaveSphereSavedSearch, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      const { name, query, basedOnRevision } = request.body;
      return reply.code(200).send(notes.structure.savedSearches.update(request.params.id, {
        ...(name === undefined ? {} : { name }), ...(query === undefined ? {} : { query }), ...(basedOnRevision === undefined ? {} : { basedOnRevision }),
      }, actorOf(request)));
    }));

  typed.delete(`${HUB_SAVESPHERE_SAVED_SEARCHES_PATH}/:id`, { preHandler, schema: { params: SearchParams, response: { 200: SaveSphereSavedSearch, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send(notes.structure.savedSearches.delete(request.params.id, actorOf(request)))));

  typed.post(`${HUB_SAVESPHERE_SAVED_SEARCHES_PATH}/:id/evaluate`, { preHandler, schema: { params: SearchParams, body: SaveSphereSavedSearchEvaluateRequest, response: { 200: SaveSphereQueryResult, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      const { cursor, pageSize, visibleProperties } = request.body;
      return reply.code(200).send(notes.structure.queries.evaluateSavedSearch(request.params.id, {
        ...(cursor === undefined ? {} : { cursor }), ...(pageSize === undefined ? {} : { pageSize }), ...(visibleProperties === undefined ? {} : { visibleProperties }),
      }));
    }));

  typed.post(`${HUB_SAVESPHERE_SAVED_SEARCHES_PATH}/:id/smart-collection`, { preHandler, schema: { params: SearchParams, body: SaveSphereSmartCollectionCreateRequest, response: { 201: SaveSphereSmartCollection, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      const { id, name, parentId } = request.body;
      return reply.code(201).send(notes.structure.smartCollections.create(request.params.id, {
        ...(id === undefined ? {} : { id }), ...(name === undefined ? {} : { name }), ...(parentId === undefined ? {} : { parentId }),
      }, actorOf(request)));
    }));

  // ---- Smart collections ----------------------------------------------------------------------------------------------------------------------

  typed.get(`${HUB_SAVESPHERE_PATHS.collections}/:id/members`, { preHandler, schema: { params: CollectionParams, querystring: SaveSphereSmartCollectionMembersQuery, response: { 200: SaveSphereQueryResult, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      const { cursor, pageSize } = request.query;
      return reply.code(200).send(notes.structure.smartCollections.members(request.params.id, { ...(cursor === undefined ? {} : { cursor }), ...(pageSize === undefined ? {} : { pageSize: Number(pageSize) }) }));
    }));

  // ---- The freeze (two steps) -----------------------------------------------------------------------------------------------------------------

  typed.post(`${HUB_SAVESPHERE_PATHS.collections}/:id/freeze/preview`, { preHandler, schema: { params: CollectionParams, body: Type.Optional(Type.Object({}, { additionalProperties: false })), response: { 200: SaveSphereSmartCollectionFreezePreview, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      const plan = notes.structure.smartCollections.planFreeze(request.params.id);
      const at = options.now();
      const confirmToken = options.confirmations.issue({ action: SAVESPHERE_SMART_COLLECTION_FREEZE_ACTION, digest: plan.digest, bindingId: sessionOf(request), now: at });
      return reply.code(200).send({
        confirmToken, expiresAt: ConfirmationStore.expiresAt(at), consequenceClass: [...SAVESPHERE_SMART_COLLECTION_FREEZE_CONSEQUENCE_CLASS],
        summary: { action: SAVESPHERE_SMART_COLLECTION_FREEZE_ACTION, collectionId: plan.collectionId, savedSearchId: plan.savedSearchId, members: plan.memberIds.length, skippedTrashed: plan.skippedTrashed, truncated: plan.truncated, limit: SAVESPHERE_SMART_COLLECTION_MEMBERS_MAX },
      });
    }));

  typed.post(`${HUB_SAVESPHERE_PATHS.collections}/:id/freeze/confirm`, { preHandler, schema: { params: CollectionParams, body: SaveSphereSmartCollectionFreezeRequest, response: { 200: SaveSphereSmartCollectionFreezeResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      // The token is spent on every attempt. A collection that cannot be planned any more (not smart, gone) never matches the digest.
      let plan: FreezePlan | undefined;
      try { plan = notes.structure.smartCollections.planFreeze(request.params.id); } catch (error) { if (!(error instanceof SaveSphereError)) throw error; }
      const verdict = options.confirmations.consumeDetailed({ token: request.body.confirmToken, action: SAVESPHERE_SMART_COLLECTION_FREEZE_ACTION, digest: plan?.digest ?? 'none', bindingId: sessionOf(request), now: options.now() });
      if (verdict === 'invalid') return saveSphereFail(reply, 403, 'forbidden', 'The confirmation is missing, expired, already used or belongs to another collection or session.', 'confirmation-required');
      if (verdict === 'digest-mismatch' || plan === undefined) return saveSphereFail(reply, 409, 'conflict', 'The members changed since the preview. Preview the freeze again.', 'stale-plan');
      return reply.code(200).send(notes.structure.smartCollections.applyFreeze(request.params.id, plan.digest, actorOf(request)));
    }));

  typed.post(`${HUB_SAVESPHERE_PATHS.collections}/:id/freeze/undo`, { preHandler, schema: { params: CollectionParams, body: SaveSphereSmartCollectionFreezeUndoRequest, response: { 200: SaveSphereSmartCollectionFreezeUndoResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send(notes.structure.smartCollections.undoFreeze(request.params.id, request.body.revisionId, actorOf(request)))));
}
