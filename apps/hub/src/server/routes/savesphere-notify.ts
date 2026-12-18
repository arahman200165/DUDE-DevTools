import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  HUB_SAVESPHERE_NOTIFY_PERMISSION_DENIED_PATH, HUB_SAVESPHERE_NOTIFY_PREFERENCES_PATH, HUB_SAVESPHERE_NOTIFY_TEST_PATH, SaveSphereErrorEnvelope, SaveSphereNotifyPermissionDeniedRequest,
  SaveSphereNotifyPermissionDeniedResponse, SaveSphereNotifyPreferences, SaveSphereNotifyTestRequest, SaveSphereNotifyTestResponse,
} from '@dude-devtools/contracts/hub';
import type { OwnerContext } from '../../auth/owner-auth.js';
import type { NotifyService } from '../../savesphere/notify/notify-service.js';
import { SAVESPHERE_UNAVAILABLE_MESSAGE, saveSphereFail, saveSphereRefuse } from './savesphere-route-support.js';

type Preparer = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

export interface SaveSphereNotifyRouteOptions {
  requireOwner: Preparer;
  /** The notification service, supplied by `run`; without it every route answers 409 `unavailable`. */
  notify: () => NotifyService | undefined;
}

const ERRORS = { 400: SaveSphereErrorEnvelope, 401: SaveSphereErrorEnvelope, 403: SaveSphereErrorEnvelope, 404: SaveSphereErrorEnvelope, 409: SaveSphereErrorEnvelope } as const;

/**
 * Notification preferences, the content-free test preview and the permission-denied report (32-SS5, Milestone 1039, PD-260; contract `savesphere-notify.schema.ts`, which lists the routes). OWNER credential on every
 * route (a device token is 403, anything else 401; none is in the gating allowlist) and `Cache-Control: no-store`. Nothing is sent outside the Hub; audit events carry a channel and a count, never content.
 */
export function registerSaveSphereNotifyRoutes(app: FastifyInstance, options: SaveSphereNotifyRouteOptions): void {
  const typed = app.withTypeProvider<TypeBoxTypeProvider>();
  const preHandler = options.requireOwner;
  const actorOf = (request: FastifyRequest): { kind: 'owner'; id: string } => ({ kind: 'owner', id: (request.owner as OwnerContext).ownerId });

  const run = async (reply: FastifyReply, work: (service: NotifyService) => FastifyReply | Promise<FastifyReply>): Promise<FastifyReply> => {
    void reply.header('Cache-Control', 'no-store');
    const service = options.notify();
    if (service === undefined) return saveSphereFail(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');
    try {
      return await work(service);
    } catch (error) {
      return saveSphereRefuse(reply, error);
    }
  };

  typed.get(HUB_SAVESPHERE_NOTIFY_PREFERENCES_PATH, { preHandler, schema: { response: { 200: SaveSphereNotifyPreferences, ...ERRORS } } },
    async (_request, reply) => run(reply, (service) => reply.code(200).send(service.preferences())));

  typed.put(HUB_SAVESPHERE_NOTIFY_PREFERENCES_PATH, { preHandler, schema: { body: SaveSphereNotifyPreferences, response: { 200: SaveSphereNotifyPreferences, ...ERRORS } } },
    async (request, reply) => run(reply, (service) => reply.code(200).send(service.updatePreferences(request.body, actorOf(request)))));

  typed.post(HUB_SAVESPHERE_NOTIFY_TEST_PATH, { preHandler, schema: { body: SaveSphereNotifyTestRequest, response: { 200: SaveSphereNotifyTestResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (service) => reply.code(200).send(service.test(request.body, actorOf(request)))));

  typed.post(HUB_SAVESPHERE_NOTIFY_PERMISSION_DENIED_PATH, { preHandler, schema: { body: SaveSphereNotifyPermissionDeniedRequest, response: { 200: SaveSphereNotifyPermissionDeniedResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (service) => reply.code(200).send(service.permissionDenied(request.body, actorOf(request)))));
}
