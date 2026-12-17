import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  HUB_SAVESPHERE_AI_PROCESSING_CANCEL_PATH, HUB_SAVESPHERE_AI_PROCESSING_PATH, HUB_SAVESPHERE_AI_PROCESSING_PAUSE_PATH, HUB_SAVESPHERE_AI_PROCESSING_RESUME_PATH, HUB_SAVESPHERE_PATH,
  SaveSphereAiCancelRequest, SaveSphereAiCancelResponse, SaveSphereAiPauseResponse, SaveSphereAiProcessingStatus, SaveSphereErrorEnvelope, SaveSphereItemDerivedParams, SaveSphereItemDerivedResponse,
} from '@dude-devtools/contracts/hub';
import type { OwnerContext } from '../../auth/owner-auth.js';
import type { AiPipeline } from '../../savesphere/ai/pipeline/pipeline.js';
import { SAVESPHERE_UNAVAILABLE_MESSAGE, saveSphereFail, saveSphereRefuse } from './savesphere-route-support.js';

type Preparer = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

export interface SaveSphereAiProcessingRouteOptions {
  requireOwner: Preparer;
  /** The AI pipeline, supplied by `run` once `savesphere.db` is open; without it every route answers 409 `unavailable`. */
  pipeline: () => AiPipeline | undefined;
}

const ERRORS = { 400: SaveSphereErrorEnvelope, 401: SaveSphereErrorEnvelope, 403: SaveSphereErrorEnvelope, 404: SaveSphereErrorEnvelope, 409: SaveSphereErrorEnvelope } as const;

/**
 * The AI processing status, pause, resume, cancel and per-item derived-data routes (32-SS5, Milestone 1027; contract `savesphere-ai-processing.schema.ts`, which lists them). OWNER credential on every route (a device
 * token is 403, anything else 401; none is in the gating allowlist). Pause and resume are the AI settings change and a cancel is the same audit event with `changed: 'queue-cancel'`, written by the pipeline; the reads write
 * nothing. Nothing here carries content: counts, closed names, ids and times.
 */
export function registerSaveSphereAiProcessingRoutes(app: FastifyInstance, options: SaveSphereAiProcessingRouteOptions): void {
  const typed = app.withTypeProvider<TypeBoxTypeProvider>();
  const preHandler = options.requireOwner;
  const actorOf = (request: FastifyRequest): { kind: 'owner'; id: string } => ({ kind: 'owner', id: (request.owner as OwnerContext).ownerId });

  const run = async (reply: FastifyReply, work: (pipeline: AiPipeline) => FastifyReply | Promise<FastifyReply>): Promise<FastifyReply> => {
    void reply.header('Cache-Control', 'no-store');
    const pipeline = options.pipeline();
    if (pipeline === undefined) return saveSphereFail(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');
    try {
      return await work(pipeline);
    } catch (error) {
      return saveSphereRefuse(reply, error);
    }
  };

  typed.get(HUB_SAVESPHERE_AI_PROCESSING_PATH, { preHandler, schema: { response: { 200: SaveSphereAiProcessingStatus, ...ERRORS } } },
    async (_request, reply) => run(reply, (pipeline) => reply.code(200).send(pipeline.status())));

  typed.post(HUB_SAVESPHERE_AI_PROCESSING_PAUSE_PATH, { preHandler, schema: { response: { 200: SaveSphereAiPauseResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (pipeline) => reply.code(200).send(pipeline.pause(actorOf(request)))));

  typed.post(HUB_SAVESPHERE_AI_PROCESSING_RESUME_PATH, { preHandler, schema: { response: { 200: SaveSphereAiPauseResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (pipeline) => reply.code(200).send(pipeline.resume(actorOf(request)))));

  typed.post(HUB_SAVESPHERE_AI_PROCESSING_CANCEL_PATH, { preHandler, schema: { body: SaveSphereAiCancelRequest, response: { 200: SaveSphereAiCancelResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (pipeline) => reply.code(200).send(pipeline.cancelKind(request.body.kind, actorOf(request)))));

  typed.get(`${HUB_SAVESPHERE_PATH}/items/:id/derived`, { preHandler, schema: { params: SaveSphereItemDerivedParams, response: { 200: SaveSphereItemDerivedResponse, ...ERRORS } } },
    async (request, reply) => run(reply, async (pipeline) => reply.code(200).send({ artifacts: await pipeline.derivedOf(request.params.id) })));
}
