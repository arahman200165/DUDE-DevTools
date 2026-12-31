import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  HUB_SAVESPHERE_AI_PROPOSALS_PATH, HUB_SAVESPHERE_PATH, SaveSphereAcceptProposalRequest, SaveSphereAcceptProposalResponse, SaveSphereErrorEnvelope, SaveSphereItemProposalResponse, SaveSphereNearDuplicatesResponse,
  SaveSphereOrganizeItemParams, SaveSphereOrganizeRequestBody, SaveSphereOrganizeRequestResponse, SaveSpherePinParams, SaveSpherePinsRequest, SaveSpherePinsResponse, SaveSphereProposalParams, SaveSphereProposalsQuery, SaveSphereProposalsResponse,
  SaveSphereRejectProposalRequest, SaveSphereRejectProposalResponse, SaveSphereUndoProposalResponse,
} from '@dude-devtools/contracts/hub';
import type { OwnerContext } from '../../auth/owner-auth.js';
import type { OrganizeService } from '../../savesphere/ai/organize/organize-service.js';
import { SAVESPHERE_UNAVAILABLE_MESSAGE, saveSphereFail, saveSphereRefuse } from './savesphere-route-support.js';

type Preparer = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

export interface SaveSphereAiOrganizeRouteOptions {
  requireOwner: Preparer;
  /** The organization service, supplied by `run` once the AI pipeline exists; without it every route answers 409 `unavailable`. */
  organize: () => OrganizeService | undefined;
  /** Whether an item may be organized at all (it exists, is not in the trash and is not a vault item); anything else is 404. Absent means every id is passed to the service (which refuses the same way). */
  itemEligible?: (itemId: string) => boolean;
}

const ERRORS = { 400: SaveSphereErrorEnvelope, 401: SaveSphereErrorEnvelope, 403: SaveSphereErrorEnvelope, 404: SaveSphereErrorEnvelope, 409: SaveSphereErrorEnvelope } as const;

/**
 * Confidence-gated organization (32-SS5, Milestone 1032, PD-257; contract `savesphere-organize.schema.ts`, which lists the routes). OWNER credential on every route (a device token is 403, anything else 401; none is in the
 * gating allowlist) and `Cache-Control: no-store`. The routes only read stored proposals, decide them through the apply service, set pins, queue a job and read vector neighbours: none calls a provider. Audit events
 * (`savesphere.ai-proposal-applied|rejected|undone`, `ai-pin-set`) are written by the services and carry ids and counts only.
 */
export function registerSaveSphereAiOrganizeRoutes(app: FastifyInstance, options: SaveSphereAiOrganizeRouteOptions): void {
  const typed = app.withTypeProvider<TypeBoxTypeProvider>();
  const preHandler = options.requireOwner;
  const actorOf = (request: FastifyRequest): { kind: 'owner'; id: string } => ({ kind: 'owner', id: (request.owner as OwnerContext).ownerId });

  const run = async (reply: FastifyReply, itemId: string | undefined, work: (service: OrganizeService) => FastifyReply | Promise<FastifyReply>): Promise<FastifyReply> => {
    void reply.header('Cache-Control', 'no-store');
    const service = options.organize();
    if (service === undefined) return saveSphereFail(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');
    if (itemId !== undefined && options.itemEligible !== undefined && !options.itemEligible(itemId)) return saveSphereFail(reply, 404, 'not-found', 'There is no such item.', 'not-found');
    try {
      return await work(service);
    } catch (error) {
      return saveSphereRefuse(reply, error);
    }
  };

  typed.get(HUB_SAVESPHERE_AI_PROPOSALS_PATH, { preHandler, schema: { querystring: SaveSphereProposalsQuery, response: { 200: SaveSphereProposalsResponse, ...ERRORS } } },
    async (request, reply) => run(reply, request.query.itemId, async (service) => reply.code(200).send({
      proposals: await service.list({ ...(request.query.itemId === undefined ? {} : { itemId: request.query.itemId }), ...(request.query.status === undefined ? {} : { status: request.query.status }), ...(request.query.limit === undefined ? {} : { limit: Number(request.query.limit) }) }),
    })));

  typed.get(`${HUB_SAVESPHERE_PATH}/items/:id/proposal`, { preHandler, schema: { params: SaveSphereOrganizeItemParams, response: { 200: SaveSphereItemProposalResponse, ...ERRORS } } },
    async (request, reply) => run(reply, request.params.id, async (service) => reply.code(200).send({ proposal: await service.forItem(request.params.id) })));

  typed.post(`${HUB_SAVESPHERE_AI_PROPOSALS_PATH}/:id/accept`, { preHandler, schema: { params: SaveSphereProposalParams, body: SaveSphereAcceptProposalRequest, response: { 200: SaveSphereAcceptProposalResponse, ...ERRORS } } },
    async (request, reply) => run(reply, undefined, async (service) => reply.code(200).send(await service.accept(request.params.id, { ...(request.body.fields === undefined ? {} : { fields: request.body.fields }), ...(request.body.edits === undefined ? {} : { edits: request.body.edits }) }, actorOf(request)))));

  typed.post(`${HUB_SAVESPHERE_AI_PROPOSALS_PATH}/:id/reject`, { preHandler, schema: { params: SaveSphereProposalParams, body: SaveSphereRejectProposalRequest, response: { 200: SaveSphereRejectProposalResponse, ...ERRORS } } },
    async (request, reply) => run(reply, undefined, async (service) => reply.code(200).send(await service.reject(request.params.id, { ...(request.body.fields === undefined ? {} : { fields: request.body.fields }), ...(request.body.neverSuggestTags === undefined ? {} : { neverSuggestTags: request.body.neverSuggestTags }) }, actorOf(request)))));

  typed.post(`${HUB_SAVESPHERE_AI_PROPOSALS_PATH}/:id/undo`, { preHandler, schema: { params: SaveSphereProposalParams, response: { 200: SaveSphereUndoProposalResponse, ...ERRORS } } },
    async (request, reply) => run(reply, undefined, (service) => reply.code(200).send(service.undo(request.params.id, actorOf(request)))));

  typed.put(`${HUB_SAVESPHERE_PATH}/items/:id/pins`, { preHandler, schema: { params: SaveSphereOrganizeItemParams, body: SaveSpherePinsRequest, response: { 200: SaveSpherePinsResponse, ...ERRORS } } },
    async (request, reply) => run(reply, request.params.id, (service) => reply.code(200).send(service.setPins(request.params.id, request.body.pins, actorOf(request)))));

  typed.delete(`${HUB_SAVESPHERE_PATH}/items/:id/pins/:field`, { preHandler, schema: { params: SaveSpherePinParams, response: { 200: SaveSpherePinsResponse, ...ERRORS } } },
    async (request, reply) => run(reply, request.params.id, (service) => reply.code(200).send(service.removePin(request.params.id, request.params.field, actorOf(request)))));

  typed.post(`${HUB_SAVESPHERE_PATH}/items/:id/organize`, { preHandler, schema: { params: SaveSphereOrganizeItemParams, body: SaveSphereOrganizeRequestBody, response: { 200: SaveSphereOrganizeRequestResponse, ...ERRORS } } },
    async (request, reply) => run(reply, request.params.id, (service) => reply.code(200).send(service.request(request.params.id))));

  typed.get(`${HUB_SAVESPHERE_PATH}/items/:id/near-duplicates`, { preHandler, schema: { params: SaveSphereOrganizeItemParams, response: { 200: SaveSphereNearDuplicatesResponse, ...ERRORS } } },
    async (request, reply) => run(reply, request.params.id, async (service) => reply.code(200).send(await service.nearDuplicates(request.params.id))));
}
