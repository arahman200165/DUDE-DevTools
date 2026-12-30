import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  ErrorEnvelope, HUB_GUEST_COMMENT_PATHS, HUB_SAVESPHERE_COMMENT_PATHS, SaveSphereCommentBodyRequest, SaveSphereCommentCreateRequest, SaveSphereCommentDeleteResponse, SaveSphereCommentItemParams,
  SaveSphereCommentParams, SaveSphereCommentThreadParams, SaveSphereCommentThreadResponse, SaveSphereCommentThreadsResponse, SaveSphereErrorEnvelope,
} from '@dude-devtools/contracts/hub';
import type { Db } from '@dude-devtools/sqlite-store';
import { SHARING_OFF_MESSAGE, createRequireGuest } from '../../auth/guest/guest-auth.js';
import type { RequireGuestOptions } from '../../auth/guest/guest-auth.js';
import type { OwnerContext } from '../../auth/owner-auth.js';
import { getOwner } from '../../auth/owner.js';
import { presenceName } from '../../realtime/item-presence.js';
import { SaveSphereError } from '../../savesphere/context.js';
import type { DocStore } from '../../savesphere/docs/doc-store.js';
import type { NotesServices } from '../../savesphere/index.js';
import { createCommentService } from '../../savesphere/sharing/comment-service.js';
import type { CommentAuthor, CommentService } from '../../savesphere/sharing/comment-service.js';
import { createGrantResolver } from '../../savesphere/sharing/grant-resolver.js';
import type { createGuestWriteBudget } from '../../savesphere/sharing/guest-actions.js';
import { envelope } from '../errors.js';
import { SAVESPHERE_UNAVAILABLE_MESSAGE, failureOf, saveSphereFail } from './savesphere-route-support.js';

type Preparer = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

export interface CommentRouteOptions extends Omit<RequireGuestOptions, 'allowInactive'> {
  requireOwner: Preparer;
  /** The notes-core services over `savesphere.db`, supplied by `run`; without them the owner is answered 409 and a guest 403. */
  services: () => NotesServices | undefined;
  docs: () => DocStore | undefined;
  /** Where the owner's display name is. */
  hubDb: Db;
  /** The hourly guest write budget, shared with the other guest writes. */
  budget: ReturnType<typeof createGuestWriteBudget>;
  /** Told the item whose comments changed. */
  changed: (itemId: string) => void;
  now: () => number;
}

/**
 * The comment routes (32-SS6, Milestone 1073, PD-276; contract `savesphere-comments.schema.ts`): the same five for the owner and for a guest. A guest reads an item's comments when the grant resolver lets them
 * read it, and writes when it also gives them `comment`; every other case is the 404 of something that does not exist. There is no comment route under `/api/v1/public/`, and no count of comments anywhere else.
 */
export function registerCommentRoutes(app: FastifyInstance, options: CommentRouteOptions): void {
  const typed = app.withTypeProvider<TypeBoxTypeProvider>();
  const requireGuest = createRequireGuest({ store: options.store, sharingActive: options.sharingActive, limiter: options.limiter });

  let built: CommentService | undefined;
  let stop: (() => void) | undefined;
  const comments = (): CommentService | undefined => {
    const services = options.services();
    if (services === undefined) return undefined;
    if (built === undefined) {
      built = createCommentService({ ctx: services.ctx, docs: options.docs, changed: options.changed });
      stop = built.watchDocuments();
    }
    return built;
  };
  app.addHook('onReady', async () => { comments(); });
  app.addHook('onClose', async () => { stop?.(); });

  // ---- The owner ----------------------------------------------------------------------------------------------------------------------------------------

  const errors = { 400: SaveSphereErrorEnvelope, 401: SaveSphereErrorEnvelope, 403: SaveSphereErrorEnvelope, 404: SaveSphereErrorEnvelope, 409: SaveSphereErrorEnvelope } as const;
  const preHandler = options.requireOwner;

  const owner = (request: FastifyRequest, reply: FastifyReply, work: (service: CommentService, author: CommentAuthor) => object): FastifyReply => {
    void reply.header('Cache-Control', 'no-store');
    const service = comments();
    if (service === undefined) return saveSphereFail(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');
    const id = (request.owner as OwnerContext).ownerId;
    try {
      return reply.code(200).send(work(service, { kind: 'owner', id, name: presenceName(getOwner(options.hubDb)?.displayName, 'Owner') }));
    } catch (error) {
      if (!(error instanceof SaveSphereError)) throw error;
      const failure = failureOf(error.code);
      return saveSphereFail(reply, failure.status, failure.code, error.message, error.code);
    }
  };

  const owned = HUB_SAVESPHERE_COMMENT_PATHS;
  typed.get(owned.threads, { preHandler, schema: { params: SaveSphereCommentItemParams, response: { 200: SaveSphereCommentThreadsResponse, ...errors } } },
    async (request, reply) => owner(request, reply, (service, author) => ({ threads: service.list(request.params.itemId, author) })));
  typed.post(owned.threads, { preHandler, schema: { params: SaveSphereCommentItemParams, body: SaveSphereCommentCreateRequest, response: { 200: SaveSphereCommentThreadResponse, ...errors } } },
    async (request, reply) => owner(request, reply, (service, author) => ({ thread: service.create(request.params.itemId, request.body.anchor, request.body.body, author) })));
  typed.post(owned.replies, { preHandler, schema: { params: SaveSphereCommentThreadParams, body: SaveSphereCommentBodyRequest, response: { 200: SaveSphereCommentThreadResponse, ...errors } } },
    async (request, reply) => owner(request, reply, (service, author) => ({ thread: service.reply(request.params.itemId, request.params.threadId, request.body.body, author) })));
  for (const [path, resolved] of [[owned.resolve, true], [owned.reopen, false]] as const) {
    typed.post(path, { preHandler, schema: { params: SaveSphereCommentThreadParams, response: { 200: SaveSphereCommentThreadResponse, ...errors } } },
      async (request, reply) => owner(request, reply, (service, author) => ({ thread: service.setResolved(request.params.itemId, request.params.threadId, resolved, author) })));
  }
  typed.patch(owned.comment, { preHandler, schema: { params: SaveSphereCommentParams, body: SaveSphereCommentBodyRequest, response: { 200: SaveSphereCommentThreadResponse, ...errors } } },
    async (request, reply) => owner(request, reply, (service, author) => ({ thread: service.edit(request.params.itemId, request.params.commentId, request.body.body, author) })));
  typed.delete(owned.comment, { preHandler, schema: { params: SaveSphereCommentParams, response: { 200: SaveSphereCommentDeleteResponse, ...errors } } },
    async (request, reply) => owner(request, reply, (service, author) => ({ thread: service.remove(request.params.itemId, request.params.commentId, author) })));

  // ---- A guest ------------------------------------------------------------------------------------------------------------------------------------------

  const guestErrors = { 400: ErrorEnvelope, 401: ErrorEnvelope, 403: ErrorEnvelope, 404: ErrorEnvelope, 409: ErrorEnvelope, 429: ErrorEnvelope } as const;
  const absent = (reply: FastifyReply): FastifyReply => reply.code(404).send(envelope('not-found', 'Not found.'));

  const guest = (request: FastifyRequest<{ Params: { itemId: string } }>, reply: FastifyReply, writes: boolean, work: (service: CommentService, author: CommentAuthor) => object): FastifyReply => {
    void reply.header('Cache-Control', 'no-store');
    const service = comments();
    const services = options.services();
    if (service === undefined || services === undefined) return reply.code(403).send(envelope('forbidden', SHARING_OFF_MESSAGE));
    const { guestId, displayName } = request.guest!;
    if (writes) {
      const wait = options.budget.take(guestId);
      if (wait > 0) return reply.code(429).header('Retry-After', String(wait)).send(envelope('rate-limited', 'Too many changes. Try again later.'));
    }
    // Decided at this request: reading needs the item, writing needs `comment` on it too.
    const access = createGrantResolver({ db: services.ctx.db, now: options.now, engine: () => services.structure }).access(guestId);
    if (access.item(request.params.itemId) === null || (writes && !access.can(request.params.itemId, 'comment'))) return absent(reply);
    try {
      return reply.code(200).send(work(service, { kind: 'guest', id: guestId, name: presenceName(displayName, 'Guest'), history: access.can(request.params.itemId, 'history') }));
    } catch (error) {
      if (!(error instanceof SaveSphereError)) throw error;
      if (error.code === 'not-found') return absent(reply);
      if (error.code === 'invalid') return reply.code(400).send(envelope('bad-request', 'The request is not valid.'));
      return reply.code(409).send(envelope('conflict', 'That cannot be done now.'));
    }
  };

  const shared = HUB_GUEST_COMMENT_PATHS;
  typed.get(shared.threads, { preHandler: requireGuest, schema: { params: SaveSphereCommentItemParams, response: { 200: SaveSphereCommentThreadsResponse, ...guestErrors } } },
    async (request, reply) => guest(request, reply, false, (service, author) => ({ threads: service.list(request.params.itemId, author) })));
  typed.post(shared.threads, { preHandler: requireGuest, schema: { params: SaveSphereCommentItemParams, body: SaveSphereCommentCreateRequest, response: { 200: SaveSphereCommentThreadResponse, ...guestErrors } } },
    async (request, reply) => guest(request, reply, true, (service, author) => ({ thread: service.create(request.params.itemId, request.body.anchor, request.body.body, author) })));
  typed.post(shared.replies, { preHandler: requireGuest, schema: { params: SaveSphereCommentThreadParams, body: SaveSphereCommentBodyRequest, response: { 200: SaveSphereCommentThreadResponse, ...guestErrors } } },
    async (request, reply) => guest(request, reply, true, (service, author) => ({ thread: service.reply(request.params.itemId, request.params.threadId, request.body.body, author) })));
  for (const [path, resolved] of [[shared.resolve, true], [shared.reopen, false]] as const) {
    typed.post(path, { preHandler: requireGuest, schema: { params: SaveSphereCommentThreadParams, response: { 200: SaveSphereCommentThreadResponse, ...guestErrors } } },
      async (request, reply) => guest(request, reply, true, (service, author) => ({ thread: service.setResolved(request.params.itemId, request.params.threadId, resolved, author) })));
  }
  typed.patch(shared.comment, { preHandler: requireGuest, schema: { params: SaveSphereCommentParams, body: SaveSphereCommentBodyRequest, response: { 200: SaveSphereCommentThreadResponse, ...guestErrors } } },
    async (request, reply) => guest(request, reply, true, (service, author) => ({ thread: service.edit(request.params.itemId, request.params.commentId, request.body.body, author) })));
  typed.delete(shared.comment, { preHandler: requireGuest, schema: { params: SaveSphereCommentParams, response: { 200: SaveSphereCommentDeleteResponse, ...guestErrors } } },
    async (request, reply) => guest(request, reply, true, (service, author) => ({ thread: service.remove(request.params.itemId, request.params.commentId, author) })));
}
