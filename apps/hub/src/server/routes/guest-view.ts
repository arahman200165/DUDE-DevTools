import type { FastifyInstance, FastifyReply } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  ErrorEnvelope, HUB_GUEST_VIEW_PATHS, SaveSphereGuestItemParams, SaveSphereGuestItemResponse, SaveSphereGuestItemsQuery, SaveSphereGuestItemsResponse, SaveSphereGuestShareParams,
  SaveSphereGuestShareResponse, SaveSphereGuestSharesResponse,
} from '@dude-devtools/contracts/hub';
import type { Db } from '@dude-devtools/sqlite-store';
import { SHARING_OFF_MESSAGE, createRequireGuest } from '../../auth/guest/guest-auth.js';
import type { RequireGuestOptions } from '../../auth/guest/guest-auth.js';
import { SaveSphereError } from '../../savesphere/context.js';
import { createGuestReadModel } from '../../savesphere/sharing/guest-read-model.js';
import type { GuestReadModel } from '../../savesphere/sharing/guest-read-model.js';
import type { ReachEngine } from '../../savesphere/sharing/target-reach.js';
import { envelope } from '../errors.js';

/**
 * The guest read routes (32-SS6, Milestone 1056, PD-270): GET only, guest cookie only (`requireGuest`: an owner cookie is ignored, any `Authorization` header refused, sharing must be active, per-guest rate
 * limit). Every answer comes from the guest read model, `no-store`. Anything the guest cannot reach is the same 404 as something that does not exist. Reads are not audited (PD-281 audits lifecycle events).
 * A new route here also needs an entry in the leak sweep (`server/guest-leak-sweep.ts`), or `server/guest-leak.spec.ts` fails.
 */
export interface GuestViewRouteOptions extends Pick<RequireGuestOptions, 'store' | 'sharingActive' | 'limiter'> {
  /** The open `savesphere.db`, absent until SaveSphere storage exists. */
  db: () => Db | undefined;
  /** The owner's query and formula engine over that database. Absent, query shares reach nothing and no property is told. */
  engine: () => ReachEngine | undefined;
  now: () => number;
}

export function registerGuestViewRoutes(app: FastifyInstance, options: GuestViewRouteOptions): void {
  const typed = app.withTypeProvider<TypeBoxTypeProvider>();
  const requireGuest = createRequireGuest({ store: options.store, sharingActive: options.sharingActive, limiter: options.limiter });
  let model: GuestReadModel | undefined;
  const readModel = (): GuestReadModel | undefined => {
    const db = options.db();
    if (db === undefined) return undefined;
    model ??= createGuestReadModel({ db, now: options.now, engine: options.engine });
    return model;
  };
  const errors = { 400: ErrorEnvelope, 401: ErrorEnvelope, 403: ErrorEnvelope, 404: ErrorEnvelope, 429: ErrorEnvelope };
  const nostore = (reply: FastifyReply): void => void reply.header('Cache-Control', 'no-store');
  const missing = (reply: FastifyReply): FastifyReply => reply.code(404).send(envelope('not-found', 'Not found.'));
  const off = (reply: FastifyReply): FastifyReply => reply.code(403).send(envelope('forbidden', SHARING_OFF_MESSAGE));

  typed.get(HUB_GUEST_VIEW_PATHS.shares, { preHandler: requireGuest, schema: { response: { 200: SaveSphereGuestSharesResponse, ...errors } } }, async (request, reply) => {
    nostore(reply);
    const read = readModel();
    if (read === undefined) return off(reply);
    return reply.code(200).send({ shares: read.shares(request.guest!.guestId) });
  });

  typed.get(HUB_GUEST_VIEW_PATHS.share, { preHandler: requireGuest, schema: { params: SaveSphereGuestShareParams, response: { 200: SaveSphereGuestShareResponse, ...errors } } }, async (request, reply) => {
    nostore(reply);
    const read = readModel();
    if (read === undefined) return off(reply);
    const found = read.share(request.guest!.guestId, request.params.shareId);
    return found === null ? missing(reply) : reply.code(200).send(found);
  });

  typed.get(
    HUB_GUEST_VIEW_PATHS.shareItems,
    { preHandler: requireGuest, schema: { params: SaveSphereGuestShareParams, querystring: SaveSphereGuestItemsQuery, response: { 200: SaveSphereGuestItemsResponse, ...errors } } },
    async (request, reply) => {
      nostore(reply);
      const read = readModel();
      if (read === undefined) return off(reply);
      const { notebookId, cursor, limit } = request.query;
      try {
        const page = read.items(request.guest!.guestId, request.params.shareId, { notebookId, cursor, limit: limit === undefined ? undefined : Number(limit) });
        return page === null ? missing(reply) : reply.code(200).send(page);
      } catch (error) {
        if (error instanceof SaveSphereError && error.code === 'invalid') return reply.code(400).send(envelope('bad-request', 'The request is not valid.'));
        throw error;
      }
    },
  );

  typed.get(HUB_GUEST_VIEW_PATHS.item, { preHandler: requireGuest, schema: { params: SaveSphereGuestItemParams, response: { 200: SaveSphereGuestItemResponse, ...errors } } }, async (request, reply) => {
    nostore(reply);
    const read = readModel();
    if (read === undefined) return off(reply);
    const item = read.item(request.guest!.guestId, request.params.itemId);
    return item === null ? missing(reply) : reply.code(200).send({ item });
  });
}
