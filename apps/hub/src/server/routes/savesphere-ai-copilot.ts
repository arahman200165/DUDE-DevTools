import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  HUB_SAVESPHERE_COPILOT_ASK_PATH, HUB_SAVESPHERE_COPILOT_PREVIEW_PATH, HUB_SAVESPHERE_COPILOT_THREADS_PATH, SaveSphereCopilotAskRequest, SaveSphereCopilotAskResponse, SaveSphereCopilotDeleteAllRequest,
  SaveSphereCopilotDeleteResponse, SaveSphereCopilotPreviewRequest, SaveSphereCopilotPreviewResponse, SaveSphereCopilotThread, SaveSphereCopilotThreadParams, SaveSphereCopilotThreadsResponse, SaveSphereErrorEnvelope,
} from '@dude-devtools/contracts/hub';
import type { OwnerContext } from '../../auth/owner-auth.js';
import { CopilotRefusal } from '../../savesphere/copilot/copilot-service.js';
import type { CopilotService } from '../../savesphere/copilot/copilot-service.js';
import { SAVESPHERE_UNAVAILABLE_MESSAGE, saveSphereFail, saveSphereRefuse } from './savesphere-route-support.js';

type Preparer = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

export interface SaveSphereAiCopilotRouteOptions {
  requireOwner: Preparer;
  /** The Copilot service, supplied by `run` once the AI broker, the hybrid search and the pipeline exist; without it every route answers 409 `unavailable`. */
  copilot: () => CopilotService | undefined;
}

const ERRORS = { 400: SaveSphereErrorEnvelope, 401: SaveSphereErrorEnvelope, 403: SaveSphereErrorEnvelope, 404: SaveSphereErrorEnvelope, 409: SaveSphereErrorEnvelope } as const;

/**
 * The Copilot routes (32-SS5, Milestone 1035, PD-258; contract `savesphere-copilot.schema.ts`, which lists them). OWNER credential on every route (a device token is 403, anything else 401; none is in the gating allowlist) and
 * `Cache-Control: no-store`. `ask` is the only route that can reach a provider, and only through the broker; `preview` never does. A refusal (the task is off, no provider, the spend cap, no sources, a full thread, an answer
 * that did not fit the schema) is 409 with a closed `reason` and a fixed message. Audit events (`savesphere.copilot-answer|copilot-thread-created|copilot-thread-deleted`) are written by the service: counts only.
 */
export function registerSaveSphereAiCopilotRoutes(app: FastifyInstance, options: SaveSphereAiCopilotRouteOptions): void {
  const typed = app.withTypeProvider<TypeBoxTypeProvider>();
  const preHandler = options.requireOwner;
  const actorOf = (request: FastifyRequest): { kind: 'owner'; id: string } => ({ kind: 'owner', id: (request.owner as OwnerContext).ownerId });

  const run = async (reply: FastifyReply, work: (service: CopilotService) => FastifyReply | Promise<FastifyReply>): Promise<FastifyReply> => {
    void reply.header('Cache-Control', 'no-store');
    const service = options.copilot();
    if (service === undefined) return saveSphereFail(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');
    try {
      return await work(service);
    } catch (error) {
      if (error instanceof CopilotRefusal) return saveSphereFail(reply, 409, 'conflict', error.message, error.reason);
      return saveSphereRefuse(reply, error);
    }
  };

  typed.post(HUB_SAVESPHERE_COPILOT_ASK_PATH, { preHandler, schema: { body: SaveSphereCopilotAskRequest, response: { 200: SaveSphereCopilotAskResponse, ...ERRORS } } },
    async (request, reply) => {
      // A client that goes away stops the wait for the provider; the broker's own timeout still bounds the call.
      const controller = new AbortController();
      reply.raw.once('close', () => { if (!reply.raw.writableFinished) controller.abort(); });
      return run(reply, async (service) => reply.code(200).send(await service.ask(request.body, actorOf(request), controller.signal)));
    });

  typed.post(HUB_SAVESPHERE_COPILOT_PREVIEW_PATH, { preHandler, schema: { body: SaveSphereCopilotPreviewRequest, response: { 200: SaveSphereCopilotPreviewResponse, ...ERRORS } } },
    async (request, reply) => run(reply, async (service) => reply.code(200).send(await service.preview(request.body))));

  typed.get(HUB_SAVESPHERE_COPILOT_THREADS_PATH, { preHandler, schema: { response: { 200: SaveSphereCopilotThreadsResponse, ...ERRORS } } },
    async (_request, reply) => run(reply, (service) => reply.code(200).send(service.listThreads())));

  typed.get(`${HUB_SAVESPHERE_COPILOT_THREADS_PATH}/:id`, { preHandler, schema: { params: SaveSphereCopilotThreadParams, response: { 200: SaveSphereCopilotThread, ...ERRORS } } },
    async (request, reply) => run(reply, (service) => reply.code(200).send(service.getThread(request.params.id))));

  typed.delete(`${HUB_SAVESPHERE_COPILOT_THREADS_PATH}/:id`, { preHandler, schema: { params: SaveSphereCopilotThreadParams, response: { 200: SaveSphereCopilotDeleteResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (service) => reply.code(200).send(service.deleteThread(request.params.id, actorOf(request)))));

  typed.delete(HUB_SAVESPHERE_COPILOT_THREADS_PATH, { preHandler, schema: { body: SaveSphereCopilotDeleteAllRequest, response: { 200: SaveSphereCopilotDeleteResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (service) => reply.code(200).send(service.deleteAllThreads(actorOf(request)))));
}
