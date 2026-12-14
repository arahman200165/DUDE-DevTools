import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  HUB_SAVESPHERE_TASKS_PATH, HUB_SAVESPHERE_TASKS_SUMMARY_PATH, SaveSphereErrorEnvelope, SaveSphereTaskCompleteRequest, SaveSphereTaskCompleteResponse, SaveSphereTaskCompleteUndoRequest,
  SaveSphereTaskCompleteUndoResponse, SaveSphereTaskCompletionsQuery, SaveSphereTaskCompletionsResponse, SaveSphereTaskParams, SaveSphereTaskSkipRequest, SaveSphereTaskSkipResponse, SaveSphereTaskSkipUndoRequest, SaveSphereTaskSkipUndoResponse, SaveSphereTasksSummary,
} from '@dude-devtools/contracts/hub';
import type { OwnerContext } from '../../auth/owner-auth.js';
import { SaveSphereError } from '../../savesphere/context.js';
import type { NotesServices } from '../../savesphere/index.js';
import { SAVESPHERE_UNAVAILABLE_MESSAGE, failureOf, saveSphereFail } from './savesphere-route-support.js';

type Preparer = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

export interface SaveSphereTasksRouteOptions {
  requireOwner: Preparer;
  /** The notes-core services (they carry the structure services), supplied by `run` once `savesphere.db` is open; without them every route answers 409. */
  notes: () => NotesServices | undefined;
}

const ERRORS = { 400: SaveSphereErrorEnvelope, 401: SaveSphereErrorEnvelope, 403: SaveSphereErrorEnvelope, 404: SaveSphereErrorEnvelope, 409: SaveSphereErrorEnvelope } as const;

/**
 * The SaveSphere task routes (32-SS5, Milestone 1015, PD-247; contract `@dude-devtools/contracts/hub` `savesphere-tasks-routes.schema.ts`, which lists them): complete a task, undo that completion, the completion log
 * and the task count, and (Milestone 1016, PD-248) skipping an occurrence of a recurring task and undoing that. `tz` on a complete or a skip is the IANA zone a recurring task's wall time is read in (absent: the
 * owner's stored zone, default UTC); an unknown zone is 400.
 *
 * Credential type: OWNER on every route (owner cookie plus CSRF in the browser, owner bearer on the desktop), no step-up: a completion is one undoable revision, not a destructive action. A device token is 403, an
 * ingest token or anything else 401, an anonymous request 401, and none of these routes is in the gating allowlist. A replica completes on its own store and syncs the log through the feed. The routes only
 * translate: `tasks-service.ts` owns the rules and commits each change in one transaction with its feed rows and its closed `savesphere.*` audit row (ids and counts only; never a title); a read audits nothing.
 */
export function registerSaveSphereTasksRoutes(app: FastifyInstance, options: SaveSphereTasksRouteOptions): void {
  const typed = app.withTypeProvider<TypeBoxTypeProvider>();
  const preHandler = options.requireOwner;
  const actorOf = (request: FastifyRequest): { kind: 'owner'; id: string } => ({ kind: 'owner', id: (request.owner as OwnerContext).ownerId });

  const run = (reply: FastifyReply, work: (notes: NotesServices) => FastifyReply): FastifyReply => {
    void reply.header('Cache-Control', 'no-store');
    const notes = options.notes();
    if (notes === undefined) return saveSphereFail(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');
    try {
      return work(notes);
    } catch (error) {
      if (!(error instanceof SaveSphereError)) throw error;
      const failure = failureOf(error.code);
      return saveSphereFail(reply, failure.status, failure.code, error.message, error.code);
    }
  };

  typed.get(HUB_SAVESPHERE_TASKS_SUMMARY_PATH, { preHandler, schema: { response: { 200: SaveSphereTasksSummary, ...ERRORS } } },
    async (_request, reply) => run(reply, (notes) => reply.code(200).send(notes.structure.tasks.counts())));

  typed.post(`${HUB_SAVESPHERE_TASKS_PATH}/:id/complete`, { preHandler, schema: { params: SaveSphereTaskParams, body: SaveSphereTaskCompleteRequest, response: { 200: SaveSphereTaskCompleteResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      const { id, tz } = request.body;
      return reply.code(200).send(notes.structure.tasks.complete(request.params.id, { ...(id === undefined ? {} : { id }), ...(tz === undefined ? {} : { tz }) }, actorOf(request)));
    }));

  typed.post(`${HUB_SAVESPHERE_TASKS_PATH}/:id/complete/undo`, { preHandler, schema: { params: SaveSphereTaskParams, body: SaveSphereTaskCompleteUndoRequest, response: { 200: SaveSphereTaskCompleteUndoResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      const { revisionId, completionId } = request.body;
      return reply.code(200).send(notes.structure.tasks.undoComplete(request.params.id, { ...(revisionId === undefined ? {} : { revisionId }), ...(completionId === undefined ? {} : { completionId }) }, actorOf(request)));
    }));

  typed.post(`${HUB_SAVESPHERE_TASKS_PATH}/:id/skip`, { preHandler, schema: { params: SaveSphereTaskParams, body: SaveSphereTaskSkipRequest, response: { 200: SaveSphereTaskSkipResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      const { tz } = request.body;
      return reply.code(200).send(notes.structure.tasks.skip(request.params.id, tz === undefined ? {} : { tz }, actorOf(request)));
    }));

  typed.post(`${HUB_SAVESPHERE_TASKS_PATH}/:id/skip/undo`, { preHandler, schema: { params: SaveSphereTaskParams, body: SaveSphereTaskSkipUndoRequest, response: { 200: SaveSphereTaskSkipUndoResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send(notes.structure.tasks.undoSkip(request.params.id, { revisionId: request.body.revisionId }, actorOf(request)))));

  typed.get(`${HUB_SAVESPHERE_TASKS_PATH}/:id/completions`, { preHandler, schema: { params: SaveSphereTaskParams, querystring: SaveSphereTaskCompletionsQuery, response: { 200: SaveSphereTaskCompletionsResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      const { limit, cursor } = request.query;
      return reply.code(200).send(notes.structure.tasks.listCompletions(request.params.id, { ...(limit === undefined ? {} : { limit: Number(limit) }), ...(cursor === undefined ? {} : { cursor }) }));
    }));
}
