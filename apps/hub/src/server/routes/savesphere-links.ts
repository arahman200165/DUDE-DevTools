import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  HUB_PUBLIC_LINK_PAGE, HUB_SAVESPHERE_PUBLIC_LINK_CANDIDATES_PATH, HUB_SAVESPHERE_PUBLIC_LINKS_PATH, SaveSphereErrorEnvelope, SaveSphereShareCandidatesRequest, SaveSphereShareCandidatesResponse, SaveSpherePublicLink, SaveSpherePublicLinkAccessResponse, SaveSpherePublicLinkCreateRequest,
  SaveSpherePublicLinkCreateResponse, SaveSpherePublicLinkListQuery, SaveSpherePublicLinkParams, SaveSpherePublicLinksResponse, SaveSpherePublicLinkUpdateRequest,
} from '@dude-devtools/contracts/hub';
import type { Db } from '@dude-devtools/sqlite-store';
import type { OwnerContext } from '../../auth/owner-auth.js';
import type { PasswordParams } from '../../auth/password.js';
import { createRequireRecentPassword, hasRecentPassword, refuseWithoutPassword } from '../../auth/step-up.js';
import { SaveSphereError } from '../../savesphere/context.js';
import type { NotesServices } from '../../savesphere/index.js';
import { createPublicLinkService, hashLinkPassword } from '../../savesphere/sharing/link-service.js';
import type { PublicLinkService } from '../../savesphere/sharing/link-service.js';
import { clearPublicPasswordAttempts } from '../../savesphere/sharing/link-visits.js';
import { createShareCandidates } from '../../savesphere/sharing/share-candidates.js';
import { SAVESPHERE_UNAVAILABLE_MESSAGE, failureOf, saveSphereFail } from './savesphere-route-support.js';

type Preparer = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

export interface SaveSphereLinkRouteOptions {
  requireOwner: Preparer;
  /** The notes-core services over `savesphere.db`; without them every route answers 409. */
  notes: () => NotesServices | undefined;
  /** `dude-devtools.db`, where password attempts are counted. */
  hubDb: Db;
  /** The Hub's public origin when one is configured, for the link's full address. */
  publicOrigin: () => string | undefined;
  now: () => number;
  /** Specs use cheap Argon2id settings. */
  passwordParams?: PasswordParams;
}

const ERRORS = { 400: SaveSphereErrorEnvelope, 401: SaveSphereErrorEnvelope, 403: SaveSphereErrorEnvelope, 404: SaveSphereErrorEnvelope, 409: SaveSphereErrorEnvelope } as const;

/**
 * The owner's public-link routes (32-SS6, Milestone 1061, PD-277, PD-279; contract `savesphere-links.schema.ts`). OWNER credential on every route. Making a link needs a password entry within 5 minutes on
 * every session kind, and so does a change that widens one (`link-service.ts`: more items, the password removed or replaced, a later expiry or more views, metadata stripping or download hiding off);
 * narrowing and revoking do not. Sharing off or paused does not stop the owner managing links; it closes them to visitors. No token, password or link is logged or audited.
 */
/** Thrown out of the update's transaction when a widening change has no recent password entry. */
class PasswordNeeded extends Error {}
export function registerSaveSphereLinkRoutes(app: FastifyInstance, options: SaveSphereLinkRouteOptions): void {
  const typed = app.withTypeProvider<TypeBoxTypeProvider>();
  const preHandler = options.requireOwner;
  const requireRecentPassword = createRequireRecentPassword(options.now);
  const actorOf = (request: FastifyRequest): { kind: 'owner'; id: string } => ({ kind: 'owner', id: (request.owner as OwnerContext).ownerId });

  const run = async (reply: FastifyReply, work: (links: PublicLinkService) => FastifyReply | Promise<FastifyReply>): Promise<FastifyReply> => {
    void reply.header('Cache-Control', 'no-store');
    const notes = options.notes();
    if (notes === undefined) return saveSphereFail(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');
    try {
      return await work(createPublicLinkService(notes.ctx));
    } catch (error) {
      if (!(error instanceof SaveSphereError)) throw error;
      const failure = error.code === 'limit-exceeded' ? { status: 409, code: 'conflict' as const } : failureOf(error.code);
      return saveSphereFail(reply, failure.status, failure.code, error.message, error.code);
    }
  };

  typed.get(HUB_SAVESPHERE_PUBLIC_LINKS_PATH, { preHandler, schema: { querystring: SaveSpherePublicLinkListQuery, response: { 200: SaveSpherePublicLinksResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (links) => reply.code(200).send({ links: links.list({ includeRevoked: request.query.includeRevoked === 'true' }) })));

  // The linked items one step away, for the owner to tick (PD-273): the same service the share dialog asks.
  typed.post(HUB_SAVESPHERE_PUBLIC_LINK_CANDIDATES_PATH, { preHandler, schema: { body: SaveSphereShareCandidatesRequest, response: { 200: SaveSphereShareCandidatesResponse, ...ERRORS } } },
    async (request, reply) => run(reply, () => {
      const notes = options.notes()!;
      const { target, includedItemIds } = request.body;
      const list = createShareCandidates({ db: notes.ctx.db, engine: () => notes.structure }).list({ target, ...(includedItemIds === undefined ? {} : { includedItemIds }) });
      if (list === null) throw new SaveSphereError('not-found', 'That cannot be shared.');
      return reply.code(200).send(list);
    }));

  typed.get(`${HUB_SAVESPHERE_PUBLIC_LINKS_PATH}/:linkId`, { preHandler, schema: { params: SaveSpherePublicLinkParams, response: { 200: SaveSpherePublicLink, ...ERRORS } } },
    async (request, reply) => run(reply, (links) => {
      const link = links.get(request.params.linkId);
      if (link === undefined) throw new SaveSphereError('not-found', 'That link does not exist.');
      return reply.code(200).send(link);
    }));

  typed.post(
    HUB_SAVESPHERE_PUBLIC_LINKS_PATH,
    { preHandler: [preHandler, requireRecentPassword], schema: { body: SaveSpherePublicLinkCreateRequest, response: { 201: SaveSpherePublicLinkCreateResponse, ...ERRORS } } },
    async (request, reply) => run(reply, async (links) => {
      const { password, ...input } = request.body;
      const stored = password === undefined ? undefined : await hashLinkPassword(password, options.passwordParams);
      const { link, token } = links.create({ ...input, ...(stored === undefined ? {} : { password: stored }) }, actorOf(request));
      const path = `${HUB_PUBLIC_LINK_PAGE}#${token}`;
      const origin = options.publicOrigin();
      return reply.code(201).send({ link, path, url: origin === undefined ? null : `${origin.replace(/\/$/, '')}${path}` });
    }),
  );

  typed.patch(`${HUB_SAVESPHERE_PUBLIC_LINKS_PATH}/:linkId`, { preHandler, schema: { params: SaveSpherePublicLinkParams, body: SaveSpherePublicLinkUpdateRequest, response: { 200: SaveSpherePublicLink, ...ERRORS } } },
    async (request, reply) => run(reply, async (links) => {
      const { linkId } = request.params;
      const { password, ...input } = request.body;
      const stored = typeof password === 'string' ? await hashLinkPassword(password, options.passwordParams) : password;
      let link;
      try {
        link = links.update(linkId, { ...input, ...(stored === undefined ? {} : { password: stored }) }, actorOf(request), () => {
          if (!hasRecentPassword(request, options.now())) throw new PasswordNeeded();
        });
      } catch (error) {
        if (error instanceof PasswordNeeded) return refuseWithoutPassword(reply);
        throw error;
      }
      if (password !== undefined) clearPublicPasswordAttempts(options.hubDb, linkId);
      return reply.code(200).send(link);
    }));

  typed.post(`${HUB_SAVESPHERE_PUBLIC_LINKS_PATH}/:linkId/revoke`, { preHandler, schema: { params: SaveSpherePublicLinkParams, response: { 200: SaveSpherePublicLink, ...ERRORS } } },
    async (request, reply) => run(reply, (links) => reply.code(200).send(links.revoke(request.params.linkId, actorOf(request)))));

  typed.get(`${HUB_SAVESPHERE_PUBLIC_LINKS_PATH}/:linkId/access`, { preHandler, schema: { params: SaveSpherePublicLinkParams, response: { 200: SaveSpherePublicLinkAccessResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (links) => reply.code(200).send({ days: links.access(request.params.linkId) })));
}
