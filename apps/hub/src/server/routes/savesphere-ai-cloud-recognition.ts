import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  HUB_SAVESPHERE_PATH, SaveSphereCloudItemParams, SaveSphereErrorEnvelope, SaveSphereNeverCloudRequest, SaveSphereNeverCloudResponse, SaveSphereRecognizeCloudRequest, SaveSphereRecognizeCloudResponse,
} from '@dude-devtools/contracts/hub';
import type { OwnerContext } from '../../auth/owner-auth.js';
import type { CloudRecognitionService } from '../../savesphere/ai/recognition/cloud-recognition-service.js';
import { SAVESPHERE_UNAVAILABLE_MESSAGE, saveSphereFail, saveSphereRefuse } from './savesphere-route-support.js';

type Preparer = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

export interface SaveSphereAiCloudRecognitionRouteOptions {
  requireOwner: Preparer;
  /** The per-item cloud recognition service, supplied by `run` once the AI pipeline exists; without it both routes answer 409 `unavailable`. */
  cloud: () => CloudRecognitionService | undefined;
  /** Whether an item may be sent at all (it exists, is not in the trash and is not a vault item); anything else is 404. Absent means every id is passed to the service (which refuses the same way). */
  itemEligible?: (itemId: string) => boolean;
}

const ERRORS = { 400: SaveSphereErrorEnvelope, 401: SaveSphereErrorEnvelope, 403: SaveSphereErrorEnvelope, 404: SaveSphereErrorEnvelope, 409: SaveSphereErrorEnvelope } as const;

/**
 * The per-item cloud recognition request and the per-item "never send to cloud" flag (32-SS5, Milestone 1031; contract `savesphere-recognition-cloud.schema.ts`, which lists them). OWNER credential on both routes (a device
 * token is 403, anything else 401; neither is in the gating allowlist) and `Cache-Control: no-store`. The request ONLY queues jobs (or, with `dryRun`, counts): nothing is sent from the request. Audit: the service writes the
 * existing `savesphere.recognition-backfill-started` (`mode: 'cloud'`) when something was queued and `savesphere.settings-changed` for the flag; the broker audits each page when its job runs.
 */
export function registerSaveSphereAiCloudRecognitionRoutes(app: FastifyInstance, options: SaveSphereAiCloudRecognitionRouteOptions): void {
  const typed = app.withTypeProvider<TypeBoxTypeProvider>();
  const preHandler = options.requireOwner;
  const actorOf = (request: FastifyRequest): { kind: 'owner'; id: string } => ({ kind: 'owner', id: (request.owner as OwnerContext).ownerId });

  const run = async (reply: FastifyReply, itemId: string, work: (service: CloudRecognitionService) => FastifyReply | Promise<FastifyReply>): Promise<FastifyReply> => {
    void reply.header('Cache-Control', 'no-store');
    const service = options.cloud();
    if (service === undefined) return saveSphereFail(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');
    if (options.itemEligible !== undefined && !options.itemEligible(itemId)) return saveSphereFail(reply, 404, 'not-found', 'There is no such item.', 'not-found');
    try {
      return await work(service);
    } catch (error) {
      return saveSphereRefuse(reply, error);
    }
  };

  typed.post(`${HUB_SAVESPHERE_PATH}/items/:id/recognize-cloud`, { preHandler, schema: { params: SaveSphereCloudItemParams, body: SaveSphereRecognizeCloudRequest, response: { 200: SaveSphereRecognizeCloudResponse, ...ERRORS } } },
    async (request, reply) => run(reply, request.params.id, async (service) => reply.code(200).send(await service.request(request.params.id, request.body, actorOf(request)))));

  typed.put(`${HUB_SAVESPHERE_PATH}/items/:id/never-cloud`, { preHandler, schema: { params: SaveSphereCloudItemParams, body: SaveSphereNeverCloudRequest, response: { 200: SaveSphereNeverCloudResponse, ...ERRORS } } },
    async (request, reply) => run(reply, request.params.id, (service) => reply.code(200).send(service.setNeverCloud(request.params.id, request.body.value, actorOf(request)))));
}
