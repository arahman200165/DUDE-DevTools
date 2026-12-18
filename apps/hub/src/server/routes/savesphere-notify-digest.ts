import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  HUB_SAVESPHERE_NOTIFY_DIGEST_CONSENT_PATH, HUB_SAVESPHERE_NOTIFY_DIGEST_PATH, HUB_SAVESPHERE_NOTIFY_DIGEST_REVOKE_PATH, HUB_SAVESPHERE_NOTIFY_DIGEST_TEST_PATH, SaveSphereDigestConsentRequest, SaveSphereDigestConsentStart,
  SaveSphereDigestRevokeRequest, SaveSphereDigestRevokeResponse, SaveSphereDigestState, SaveSphereDigestTestResponse, SaveSphereDigestUpdate, SaveSphereErrorEnvelope,
} from '@dude-devtools/contracts/hub';
import type { OwnerContext } from '../../auth/owner-auth.js';
import { createRequireStepUp } from '../../auth/step-up.js';
import { GmailSetupError } from '../../savesphere/mail/gmail/gmail-connector.js';
import { GraphRefusal } from '../../savesphere/mail/graph/graph-connector.js';
import { DigestRefusal } from '../../savesphere/notify/digest/digest-service.js';
import type { DigestService } from '../../savesphere/notify/digest/digest-service.js';
import { SAVESPHERE_UNAVAILABLE_MESSAGE, saveSphereFail, saveSphereRefuse } from './savesphere-route-support.js';

type Preparer = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

export interface SaveSphereNotifyDigestRouteOptions {
  requireOwner: Preparer;
  /** The email digest service, supplied by `run`; without it every route answers 409 `unavailable`. */
  digest: () => DigestService | undefined;
  now: () => number;
}

const ERRORS = { 400: SaveSphereErrorEnvelope, 401: SaveSphereErrorEnvelope, 403: SaveSphereErrorEnvelope, 404: SaveSphereErrorEnvelope, 409: SaveSphereErrorEnvelope } as const;

/**
 * The email digest's routes (32-SS5, Milestone 1041, PD-260; contract `savesphere-notify-digest.schema.ts`, which lists them and their credentials). OWNER credential on every route (a device token is 403, anything else 401), `Cache-Control: no-store`; step-up
 * to start the send consent, to revoke it and to send a test (a real email). The consent's callback is the connector's own (the Gmail or Microsoft callback route, credential type none, single-use state): this module only starts it. Audit events
 * carry ids, counts and closed words, never an address or content.
 */
export function registerSaveSphereNotifyDigestRoutes(app: FastifyInstance, options: SaveSphereNotifyDigestRouteOptions): void {
  const typed = app.withTypeProvider<TypeBoxTypeProvider>();
  const preHandler = options.requireOwner;
  const requireStepUp = createRequireStepUp(options.now);
  const actorOf = (request: FastifyRequest): { kind: 'owner'; id: string } => ({ kind: 'owner', id: (request.owner as OwnerContext).ownerId });

  const run = async (reply: FastifyReply, work: (service: DigestService) => FastifyReply | Promise<FastifyReply>): Promise<FastifyReply> => {
    void reply.header('Cache-Control', 'no-store');
    const service = options.digest();
    if (service === undefined) return saveSphereFail(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');
    try {
      return await work(service);
    } catch (error) {
      if (error instanceof DigestRefusal) return saveSphereFail(reply, 409, 'conflict', error.message, error.reason);
      if (error instanceof GmailSetupError) return saveSphereFail(reply, 409, 'conflict', error.message, 'unavailable');
      if (error instanceof GraphRefusal) return saveSphereFail(reply, error.status, error.status === 400 ? 'bad-request' : 'conflict', error.message, error.reason);
      return saveSphereRefuse(reply, error);
    }
  };

  typed.get(HUB_SAVESPHERE_NOTIFY_DIGEST_PATH, { preHandler, schema: { response: { 200: SaveSphereDigestState, ...ERRORS } } },
    async (_request, reply) => run(reply, (service) => reply.code(200).send(service.state())));

  typed.put(HUB_SAVESPHERE_NOTIFY_DIGEST_PATH, { preHandler, schema: { body: SaveSphereDigestUpdate, response: { 200: SaveSphereDigestState, ...ERRORS } } },
    async (request, reply) => run(reply, (service) => reply.code(200).send(service.update(request.body, actorOf(request)))));

  typed.post(HUB_SAVESPHERE_NOTIFY_DIGEST_TEST_PATH, { preHandler: [preHandler, requireStepUp], schema: { response: { 200: SaveSphereDigestTestResponse, ...ERRORS } } },
    async (request, reply) => run(reply, async (service) => reply.code(200).send(await service.sendTest(actorOf(request)))));

  typed.post(HUB_SAVESPHERE_NOTIFY_DIGEST_CONSENT_PATH, { preHandler: [preHandler, requireStepUp], schema: { body: SaveSphereDigestConsentRequest, response: { 200: SaveSphereDigestConsentStart, ...ERRORS } } },
    async (request, reply) => run(reply, (service) => reply.code(200).send(service.startConsent(request.body.connectionId, actorOf(request)))));

  typed.post(HUB_SAVESPHERE_NOTIFY_DIGEST_REVOKE_PATH, { preHandler: [preHandler, requireStepUp], schema: { body: SaveSphereDigestRevokeRequest, response: { 200: SaveSphereDigestRevokeResponse, ...ERRORS } } },
    async (request, reply) => run(reply, async (service) => reply.code(200).send(await service.revoke(request.body.connectionId, actorOf(request)))));
}
