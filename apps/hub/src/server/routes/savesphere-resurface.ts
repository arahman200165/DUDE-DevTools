import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  HUB_SAVESPHERE_PATH, HUB_SAVESPHERE_RESURFACE_PATH, HUB_SAVESPHERE_RESURFACE_SETTINGS_PATH, SaveSphereErrorEnvelope, SaveSphereResurfaceActionRequest, SaveSphereResurfaceActionResponse,
  SaveSphereResurfaceItemParams, SaveSphereResurfaceQuery, SaveSphereResurfaceResponse, SaveSphereResurfaceSettings, SaveSphereResurfaceSettingsUpdate,
} from '@dude-devtools/contracts/hub';
import type { OwnerContext } from '../../auth/owner-auth.js';
import type { ResurfaceService } from '../../savesphere/resurface/resurface-service.js';
import { SAVESPHERE_UNAVAILABLE_MESSAGE, saveSphereFail, saveSphereRefuse } from './savesphere-route-support.js';

type Preparer = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

export interface SaveSphereResurfaceRouteOptions {
  requireOwner: Preparer;
  /** The resurfacing service, supplied by `run`; without it every route answers 409 `unavailable`. */
  resurface: () => ResurfaceService | undefined;
}

const ERRORS = { 400: SaveSphereErrorEnvelope, 401: SaveSphereErrorEnvelope, 403: SaveSphereErrorEnvelope, 404: SaveSphereErrorEnvelope, 409: SaveSphereErrorEnvelope } as const;

/**
 * Resurfacing (32-SS5, Milestone 1038, PD-259; contract `savesphere-resurface.schema.ts`, which lists the routes). OWNER credential on every route (a device token is 403, anything else 401; none is in the gating allowlist)
 * and `Cache-Control: no-store`. No route reaches a provider: the list is the deterministic engine and the optional re-rank reads stored vectors. Audit events are written by the service, with the action and never a title.
 */
export function registerSaveSphereResurfaceRoutes(app: FastifyInstance, options: SaveSphereResurfaceRouteOptions): void {
  const typed = app.withTypeProvider<TypeBoxTypeProvider>();
  const preHandler = options.requireOwner;
  const actorOf = (request: FastifyRequest): { kind: 'owner'; id: string } => ({ kind: 'owner', id: (request.owner as OwnerContext).ownerId });

  const run = async (reply: FastifyReply, work: (service: ResurfaceService) => FastifyReply | Promise<FastifyReply>): Promise<FastifyReply> => {
    void reply.header('Cache-Control', 'no-store');
    const service = options.resurface();
    if (service === undefined) return saveSphereFail(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');
    try {
      return await work(service);
    } catch (error) {
      return saveSphereRefuse(reply, error);
    }
  };

  typed.get(HUB_SAVESPHERE_RESURFACE_PATH, { preHandler, schema: { querystring: SaveSphereResurfaceQuery, response: { 200: SaveSphereResurfaceResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (service) => reply.code(200).send(service.list(request.query.mode ?? 'home'))));

  typed.get(HUB_SAVESPHERE_RESURFACE_SETTINGS_PATH, { preHandler, schema: { response: { 200: SaveSphereResurfaceSettings, ...ERRORS } } },
    async (_request, reply) => run(reply, (service) => reply.code(200).send(service.settings())));

  typed.put(HUB_SAVESPHERE_RESURFACE_SETTINGS_PATH, { preHandler, schema: { body: SaveSphereResurfaceSettingsUpdate, response: { 200: SaveSphereResurfaceSettings, ...ERRORS } } },
    async (request, reply) => run(reply, (service) => reply.code(200).send(service.updateSettings(request.body, actorOf(request)))));

  typed.post(`${HUB_SAVESPHERE_PATH}/items/:id/resurface`, { preHandler, schema: { params: SaveSphereResurfaceItemParams, body: SaveSphereResurfaceActionRequest, response: { 200: SaveSphereResurfaceActionResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (service) => reply.code(200).send(service.act(request.params.id, request.body, actorOf(request)))));

  typed.delete(`${HUB_SAVESPHERE_PATH}/items/:id/resurface`, { preHandler, schema: { params: SaveSphereResurfaceItemParams, response: { 200: SaveSphereResurfaceActionResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (service) => reply.code(200).send(service.undo(request.params.id, actorOf(request)))));
}
