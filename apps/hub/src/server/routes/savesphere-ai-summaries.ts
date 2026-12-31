import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  HUB_SAVESPHERE_PATH, HUB_SAVESPHERE_SUMMARIES_PATH, HUB_SAVESPHERE_SUMMARIES_PREVIEW_PATH, SaveSphereErrorEnvelope, SaveSphereRelatedParams, SaveSphereRelatedResponse, SaveSphereSummarizeRequest,
  SaveSphereSummarizeResponse, SaveSphereSummaryDeleteResponse, SaveSphereSummaryGetResponse, SaveSphereSummaryParams, SaveSphereSummaryPreviewResponse, SaveSphereSummaryQuery,
} from '@dude-devtools/contracts/hub';
import type { OwnerContext } from '../../auth/owner-auth.js';
import type { RelatedService } from '../../savesphere/summaries/related-service.js';
import { SummaryRefusal } from '../../savesphere/summaries/summary-service.js';
import type { SummaryService } from '../../savesphere/summaries/summary-service.js';
import { SAVESPHERE_UNAVAILABLE_MESSAGE, saveSphereFail, saveSphereRefuse } from './savesphere-route-support.js';

type Preparer = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

export interface SaveSphereAiSummariesRouteOptions {
  requireOwner: Preparer;
  /** The summaries and related-items services, supplied by `run`; without them every route answers 409 `unavailable`. */
  summaries: () => { summaries: SummaryService; related: RelatedService } | undefined;
}

const ERRORS = { 400: SaveSphereErrorEnvelope, 401: SaveSphereErrorEnvelope, 403: SaveSphereErrorEnvelope, 404: SaveSphereErrorEnvelope, 409: SaveSphereErrorEnvelope } as const;

/**
 * Summaries and related items (32-SS5, Milestone 1037, PD-258; contract `savesphere-summaries.schema.ts`, which lists the routes). OWNER credential on every route (a device token is 403, anything else 401; none is in the
 * gating allowlist) and `Cache-Control: no-store`. `POST /summaries` is the only route that can reach a provider, and only through the broker; the preview, the reads and the related items never do. A refusal is 409 with a
 * closed `reason` and a fixed message. Audit events (`savesphere.summary-created|summary-deleted`) are written by the service: counts only.
 */
export function registerSaveSphereAiSummariesRoutes(app: FastifyInstance, options: SaveSphereAiSummariesRouteOptions): void {
  const typed = app.withTypeProvider<TypeBoxTypeProvider>();
  const preHandler = options.requireOwner;
  const actorOf = (request: FastifyRequest): { kind: 'owner'; id: string } => ({ kind: 'owner', id: (request.owner as OwnerContext).ownerId });

  const run = async (reply: FastifyReply, work: (services: NonNullable<ReturnType<SaveSphereAiSummariesRouteOptions['summaries']>>) => FastifyReply | Promise<FastifyReply>): Promise<FastifyReply> => {
    void reply.header('Cache-Control', 'no-store');
    const services = options.summaries();
    if (services === undefined) return saveSphereFail(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');
    try {
      return await work(services);
    } catch (error) {
      if (error instanceof SummaryRefusal) return saveSphereFail(reply, 409, 'conflict', error.message, error.reason);
      return saveSphereRefuse(reply, error);
    }
  };

  typed.post(HUB_SAVESPHERE_SUMMARIES_PATH, { preHandler, schema: { body: SaveSphereSummarizeRequest, response: { 200: SaveSphereSummarizeResponse, ...ERRORS } } },
    async (request, reply) => {
      const controller = new AbortController();
      reply.raw.once('close', () => { if (!reply.raw.writableFinished) controller.abort(); });
      return run(reply, async ({ summaries }) => reply.code(200).send(await summaries.summarize(request.body.target, actorOf(request), controller.signal)));
    });

  typed.post(HUB_SAVESPHERE_SUMMARIES_PREVIEW_PATH, { preHandler, schema: { body: SaveSphereSummarizeRequest, response: { 200: SaveSphereSummaryPreviewResponse, ...ERRORS } } },
    async (request, reply) => run(reply, ({ summaries }) => reply.code(200).send(summaries.preview(request.body.target))));

  typed.get(HUB_SAVESPHERE_SUMMARIES_PATH, { preHandler, schema: { querystring: SaveSphereSummaryQuery, response: { 200: SaveSphereSummaryGetResponse, ...ERRORS } } },
    async (request, reply) => run(reply, ({ summaries }) => reply.code(200).send(summaries.get(request.query.targetKind, request.query.targetId))));

  typed.delete(`${HUB_SAVESPHERE_SUMMARIES_PATH}/:id`, { preHandler, schema: { params: SaveSphereSummaryParams, response: { 200: SaveSphereSummaryDeleteResponse, ...ERRORS } } },
    async (request, reply) => run(reply, ({ summaries }) => reply.code(200).send(summaries.delete(request.params.id, actorOf(request)))));

  typed.get(`${HUB_SAVESPHERE_PATH}/items/:id/related`, { preHandler, schema: { params: SaveSphereRelatedParams, response: { 200: SaveSphereRelatedResponse, ...ERRORS } } },
    async (request, reply) => run(reply, async ({ related }) => reply.code(200).send(await related.related(request.params.id))));
}
