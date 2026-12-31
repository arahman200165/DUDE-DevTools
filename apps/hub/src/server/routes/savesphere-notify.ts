import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  HUB_SAVESPHERE_NOTIFY_EVENTS_PATH, HUB_SAVESPHERE_NOTIFY_PREFERENCES_PATH, HUB_SAVESPHERE_NOTIFY_TEST_PATH, SaveSphereErrorEnvelope, SaveSphereNotifyClientEventRequest,
  SaveSphereNotifyClientEventResponse, SaveSphereNotifyPreferences, SaveSphereNotifyTestRequest, SaveSphereNotifyTestResponse,
} from '@dude-devtools/contracts/hub';
import type { OwnerContext } from '../../auth/owner-auth.js';
import type { NotifyService } from '../../savesphere/notify/notify-service.js';
import { callerOf } from './savesphere-caller.js';
import { SAVESPHERE_UNAVAILABLE_MESSAGE, saveSphereFail, saveSphereRefuse } from './savesphere-route-support.js';

export const NOTIFY_CLIENT_EVENTS_PER_HOUR = 60;

type Preparer = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

export interface SaveSphereNotifyRouteOptions {
  requireOwner: Preparer;
  /** The owner session or a device with the SaveSphere category (the client event report only). */
  requireCaller: Preparer;
  now: () => number;
  /** The notification service, supplied by `run`; without it every route answers 409 `unavailable`. */
  notify: () => NotifyService | undefined;
}

const ERRORS = { 400: SaveSphereErrorEnvelope, 401: SaveSphereErrorEnvelope, 403: SaveSphereErrorEnvelope, 404: SaveSphereErrorEnvelope, 409: SaveSphereErrorEnvelope } as const;

/**
 * Notification preferences, the content-free test preview and the client event report (32-SS5, Milestone 1039, PD-260; contract `savesphere-notify.schema.ts`, which lists the routes). OWNER credential on every
 * route (a device token is 403, anything else 401; none is in the gating allowlist), except the client event report, which a device may also send (PD-291), and `Cache-Control: no-store`. Nothing is sent outside the Hub; audit events carry a channel and a count, never content.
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

  // The audit log is capped, so one caller cannot push other events out of it: 60 reports an hour.
  const reports = new Map<string, { since: number; count: number }>();
  const overLimit = (key: string): boolean => {
    const at = options.now();
    const window = reports.get(key);
    if (window === undefined || at - window.since >= 3600_000) {
      reports.set(key, { since: at, count: 1 });
      return false;
    }
    window.count += 1;
    return window.count > NOTIFY_CLIENT_EVENTS_PER_HOUR;
  };

  typed.post(HUB_SAVESPHERE_NOTIFY_EVENTS_PATH, { preHandler: options.requireCaller, schema: { body: SaveSphereNotifyClientEventRequest, response: { 200: SaveSphereNotifyClientEventResponse, ...ERRORS, 429: SaveSphereErrorEnvelope } } },
    async (request, reply) => run(reply, (service) => {
      const caller = callerOf(request);
      if (overLimit(`${caller.kind}:${caller.id}`)) return reply.code(429).header('Retry-After', '3600').send({ error: { code: 'rate-limited', message: 'Too many notification reports. Try again later.' } });
      return reply.code(200).send(service.clientEvent(request.body, caller));
    }));
}
