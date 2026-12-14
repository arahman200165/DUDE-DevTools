import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import Type from 'typebox';
import {
  HUB_SAVESPHERE_QUERY_EVALUATE_PATH, HUB_SAVESPHERE_VIEWS_PATH, HUB_SAVESPHERE_VIEWS_REORDER_PATH, SAVESPHERE_STRUCTURE_ID_PATTERN, SaveSphereErrorEnvelope, SaveSphereInvalidQueryBody,
  SaveSphereQueryRequest, SaveSphereQueryResult, SaveSphereView, SaveSphereViewCreateRequest, SaveSphereViewEvaluateRequest, SaveSphereViewListQuery, SaveSphereViewReorderRequest,
  SaveSphereViewUpdateRequest, SaveSphereViewsResponse,
} from '@dude-devtools/contracts/hub';
import type { OwnerContext } from '../../auth/owner-auth.js';
import { InvalidQueryError, SaveSphereError } from '../../savesphere/context.js';
import type { NotesServices } from '../../savesphere/index.js';
import { SAVESPHERE_UNAVAILABLE_MESSAGE, failureOf, saveSphereFail } from './savesphere-route-support.js';

type Preparer = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

export interface SaveSphereViewsRouteOptions {
  requireOwner: Preparer;
  /** The notes-core services (they carry the structure services), supplied by `run` once `savesphere.db` is open; without them every route answers 409. */
  notes: () => NotesServices | undefined;
}

/** 400 is either the invalid-query body (with `issues`) or the plain envelope; the first alternative that validates is serialized. */
const BadRequest = Type.Union([SaveSphereInvalidQueryBody, SaveSphereErrorEnvelope]);
const ERRORS = { 400: BadRequest, 401: SaveSphereErrorEnvelope, 403: SaveSphereErrorEnvelope, 404: SaveSphereErrorEnvelope, 409: SaveSphereErrorEnvelope } as const;
const ViewParams = Type.Object({ id: Type.String({ pattern: SAVESPHERE_STRUCTURE_ID_PATTERN }) });

/**
 * The SaveSphere views and query routes (32-SS5, Milestone 1011, PD-246; contract `@dude-devtools/contracts/hub` `savesphere-views-routes.schema.ts`, which lists them): saved view definitions, their evaluation
 * one page at a time, and ad hoc query evaluation.
 *
 * Credential type: OWNER on every route (owner cookie plus CSRF in the browser, owner bearer on the desktop); a device token is 403, an ingest token or anything else 401, an anonymous request 401, and none of
 * these routes is in the gating allowlist. A replica evaluates a view on its own store and never calls them. The routes only translate: `views-service.ts` owns the rules and commits each change in one
 * transaction with its `view` feed row and its closed `savesphere.view-*` audit row (the view id and counts only: a name, a filter value or a text query is never audited or logged); evaluation is a read, so it
 * writes no audit row. A query that does not validate is 400 `invalid-query` with the closed `issues` (code, path, message: never a value of the query); 200 views is 409 `limit-exceeded`.
 */
export function registerSaveSphereViewsRoutes(app: FastifyInstance, options: SaveSphereViewsRouteOptions): void {
  const typed = app.withTypeProvider<TypeBoxTypeProvider>();
  const preHandler = options.requireOwner;
  const actorOf = (request: FastifyRequest): { kind: 'owner'; id: string } => ({ kind: 'owner', id: (request.owner as OwnerContext).ownerId });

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

  typed.get(HUB_SAVESPHERE_VIEWS_PATH, { preHandler, schema: { querystring: SaveSphereViewListQuery, response: { 200: SaveSphereViewsResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send({ views: notes.structure.views.list({ includeDeleted: request.query.includeDeleted === 'true' }) })));

  typed.post(HUB_SAVESPHERE_VIEWS_REORDER_PATH, { preHandler, schema: { body: SaveSphereViewReorderRequest, response: { 200: SaveSphereViewsResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send({ views: notes.structure.views.reorder(request.body.orderedIds, actorOf(request)) })));

  typed.get(`${HUB_SAVESPHERE_VIEWS_PATH}/:id`, { preHandler, schema: { params: ViewParams, response: { 200: SaveSphereView, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      const view = notes.structure.views.get(request.params.id);
      if (view === undefined) throw new SaveSphereError('not-found', 'That view does not exist.');
      return reply.code(200).send(view);
    }));

  typed.post(HUB_SAVESPHERE_VIEWS_PATH, { preHandler, schema: { body: SaveSphereViewCreateRequest, response: { 201: SaveSphereView, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      const { id, name, kind, source, query, visibleProperties, pageSize } = request.body;
      const created = notes.structure.views.create({
        name, kind, ...(id === undefined ? {} : { id }), ...(source === undefined ? {} : { source }), ...(query === undefined ? {} : { query }),
        ...(visibleProperties === undefined ? {} : { visibleProperties }), ...(pageSize === undefined ? {} : { pageSize }),
      }, actorOf(request));
      return reply.code(201).send(created);
    }));

  typed.patch(`${HUB_SAVESPHERE_VIEWS_PATH}/:id`, { preHandler, schema: { params: ViewParams, body: SaveSphereViewUpdateRequest, response: { 200: SaveSphereView, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      const { name, kind, source, query, visibleProperties, pageSize, basedOnRevision } = request.body;
      const updated = notes.structure.views.update(request.params.id, {
        ...(name === undefined ? {} : { name }), ...(kind === undefined ? {} : { kind }), ...(source === undefined ? {} : { source }), ...(query === undefined ? {} : { query }),
        ...(visibleProperties === undefined ? {} : { visibleProperties }), ...(pageSize === undefined ? {} : { pageSize }), ...(basedOnRevision === undefined ? {} : { basedOnRevision }),
      }, actorOf(request));
      return reply.code(200).send(updated);
    }));

  typed.delete(`${HUB_SAVESPHERE_VIEWS_PATH}/:id`, { preHandler, schema: { params: ViewParams, response: { 200: SaveSphereView, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send(notes.structure.views.delete(request.params.id, actorOf(request)))));

  typed.post(`${HUB_SAVESPHERE_VIEWS_PATH}/:id/evaluate`, { preHandler, schema: { params: ViewParams, body: SaveSphereViewEvaluateRequest, response: { 200: SaveSphereQueryResult, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send(notes.structure.queries.evaluateView(request.params.id, { ...(request.body.cursor === undefined ? {} : { cursor: request.body.cursor }), ...(request.body.pageSize === undefined ? {} : { pageSize: request.body.pageSize }) }))));

  typed.post(HUB_SAVESPHERE_QUERY_EVALUATE_PATH, { preHandler, schema: { body: SaveSphereQueryRequest, response: { 200: SaveSphereQueryResult, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send(notes.structure.queries.evaluate(request.body))));
}
