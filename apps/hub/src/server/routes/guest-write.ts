import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  ErrorEnvelope, HUB_GUEST_WRITE_PATHS, OkResponse, SaveSphereGuestAnnotationLayerResponse, SaveSphereGuestAttachRequest, SaveSphereGuestAttachmentParams, SaveSphereGuestAttachResponse, SaveSphereGuestEditablePropertiesResponse, SaveSphereGuestItemCreateRequest,
  SaveSphereGuestItemParams, SaveSphereGuestItemRenameRequest, SaveSphereGuestItemsResponse, SaveSphereGuestItemWriteResponse, SaveSphereGuestMoveRequest, SaveSphereGuestNotebookNameRequest,
  SaveSphereGuestNotebookParams, SaveSphereGuestNotebookWriteResponse, SaveSphereGuestPropertyResponse, SaveSphereGuestPropertyUpdateRequest, SaveSphereGuestShareParams, SaveSphereGuestTagRequest,
  SaveSphereGuestTagsResponse, SaveSphereGuestTaskUpdateRequest, SaveSphereGuestTaskWriteResponse, SaveSphereGuestTrashQuery,
} from '@dude-devtools/contracts/hub';
import { SHARING_OFF_MESSAGE, createRequireGuest } from '../../auth/guest/guest-auth.js';
import type { RequireGuestOptions } from '../../auth/guest/guest-auth.js';
import { SaveSphereError } from '../../savesphere/context.js';
import type { DocStore } from '../../savesphere/docs/doc-store.js';
import type { NotesServices } from '../../savesphere/index.js';
import { createGuestActions, createGuestWriteBudget } from '../../savesphere/sharing/guest-actions.js';
import type { GuestActions } from '../../savesphere/sharing/guest-actions.js';
import type { UploadFailure, UploadService } from '../../uploads/upload-service.js';
import { envelope } from '../errors.js';
import { registerGuestUploadRoutes } from './uploads.js';

/**
 * The guest write routes other than documents (32-SS6, Milestone 1069, PD-274): guest cookie, CSRF and same Origin (the request guard), per-guest rate limit and an hourly write budget. What each may do
 * is decided in `savesphere/sharing/guest-actions.ts` by the one grant resolver. A refusal never carries a service message, a name or a count. Each change writes a `guest.*` audit event.
 * A new route here also needs an entry in the leak sweep (`server/guest-sweep-test-helpers.ts`), or `server/guest-leak.spec.ts` fails.
 */
export interface GuestWriteRouteOptions extends Pick<RequireGuestOptions, 'store' | 'sharingActive' | 'limiter'> {
  /** The owner's services over `savesphere.db`, absent until SaveSphere storage exists. */
  services: () => NotesServices | undefined;
  uploads: () => UploadService | undefined;
  /** The document store, for registering a PDF's annotation layer. */
  docs: () => DocStore | undefined;
  /** The hourly write budget, when other guest writes (comments) share it. */
  budget?: ReturnType<typeof createGuestWriteBudget>;
  now: () => number;
}

const QUOTA_MESSAGE = 'Your storage limit is reached.';
const TOO_MANY_MESSAGE = 'Too many changes. Try again later.';

export function registerGuestWriteRoutes(app: FastifyInstance, options: GuestWriteRouteOptions): void {
  const typed = app.withTypeProvider<TypeBoxTypeProvider>();
  const requireGuest = createRequireGuest({ store: options.store, sharingActive: options.sharingActive, limiter: options.limiter });
  const budget = options.budget ?? createGuestWriteBudget(options.now);
  let built: GuestActions | undefined;
  const actions = (): GuestActions | undefined => {
    const services = options.services();
    if (services === undefined) return undefined;
    built ??= createGuestActions({ services, now: options.now });
    return built;
  };

  const errors = { 400: ErrorEnvelope, 401: ErrorEnvelope, 403: ErrorEnvelope, 404: ErrorEnvelope, 409: ErrorEnvelope, 429: ErrorEnvelope };

  /** One request: `no-store`, the write budget for a change, and service refusals as closed messages. */
  function answer<T>(request: FastifyRequest, reply: FastifyReply, work: (guest: GuestActions, guestId: string) => T, writes = true): FastifyReply {
    void reply.header('Cache-Control', 'no-store');
    const guest = actions();
    if (guest === undefined) return reply.code(403).send(envelope('forbidden', SHARING_OFF_MESSAGE));
    const { guestId } = request.guest!;
    const wait = writes ? budget.take(guestId) : 0;
    if (wait > 0) return reply.code(429).header('Retry-After', String(wait)).send(envelope('rate-limited', TOO_MANY_MESSAGE));
    try {
      const body = work(guest, guestId);
      return body === null ? reply.code(404).send(envelope('not-found', 'Not found.')) : reply.code(200).send(body);
    } catch (error) {
      if (!(error instanceof SaveSphereError)) throw error;
      if (error.code === 'not-found' || error.code === 'unknown-property') return reply.code(404).send(envelope('not-found', 'Not found.'));
      if (error.code === 'invalid' || error.code === 'invalid-value' || error.code === 'computed-property') return reply.code(400).send(envelope('bad-request', 'The request is not valid.'));
      return reply.code(409).send(envelope('conflict', 'That cannot be done now.'));
    }
  }
  const ok = { ok: true as const };

  typed.post(
    HUB_GUEST_WRITE_PATHS.items,
    { preHandler: requireGuest, schema: { params: SaveSphereGuestNotebookParams, body: SaveSphereGuestItemCreateRequest, response: { 200: SaveSphereGuestItemWriteResponse, ...errors } } },
    async (request, reply) => answer(request, reply, (guest, id) => ({ item: guest.createItem(id, request.params.notebookId, request.body) })),
  );
  typed.post(
    HUB_GUEST_WRITE_PATHS.notebooks,
    { preHandler: requireGuest, schema: { params: SaveSphereGuestNotebookParams, body: SaveSphereGuestNotebookNameRequest, response: { 200: SaveSphereGuestNotebookWriteResponse, ...errors } } },
    async (request, reply) => answer(request, reply, (guest, id) => ({ notebook: guest.createNotebook(id, request.params.notebookId, request.body.name) })),
  );
  typed.patch(
    HUB_GUEST_WRITE_PATHS.notebook,
    { preHandler: requireGuest, schema: { params: SaveSphereGuestNotebookParams, body: SaveSphereGuestNotebookNameRequest, response: { 200: SaveSphereGuestNotebookWriteResponse, ...errors } } },
    async (request, reply) => answer(request, reply, (guest, id) => ({ notebook: guest.renameNotebook(id, request.params.notebookId, request.body.name) })),
  );
  typed.patch(
    HUB_GUEST_WRITE_PATHS.item,
    { preHandler: requireGuest, schema: { params: SaveSphereGuestItemParams, body: SaveSphereGuestItemRenameRequest, response: { 200: SaveSphereGuestItemWriteResponse, ...errors } } },
    async (request, reply) => answer(request, reply, (guest, id) => ({ item: guest.renameItem(id, request.params.itemId, request.body.title) })),
  );
  typed.post(
    HUB_GUEST_WRITE_PATHS.itemTrash,
    { preHandler: requireGuest, schema: { params: SaveSphereGuestItemParams, response: { 200: OkResponse, ...errors } } },
    async (request, reply) => answer(request, reply, (guest, id) => { guest.trash(id, request.params.itemId); return ok; }),
  );
  typed.post(
    HUB_GUEST_WRITE_PATHS.itemRestore,
    { preHandler: requireGuest, schema: { params: SaveSphereGuestItemParams, response: { 200: OkResponse, ...errors } } },
    async (request, reply) => answer(request, reply, (guest, id) => { guest.restore(id, request.params.itemId); return ok; }),
  );
  typed.get(
    HUB_GUEST_WRITE_PATHS.shareTrash,
    { preHandler: requireGuest, schema: { params: SaveSphereGuestShareParams, querystring: SaveSphereGuestTrashQuery, response: { 200: SaveSphereGuestItemsResponse, ...errors } } },
    async (request, reply) => answer(request, reply, (guest, id) => {
      const { cursor, limit } = request.query;
      return guest.trashed(id, request.params.shareId, { cursor, limit: limit === undefined ? undefined : Number(limit) });
    }, false),
  );
  typed.post(
    HUB_GUEST_WRITE_PATHS.move,
    { preHandler: requireGuest, schema: { params: SaveSphereGuestItemParams, body: SaveSphereGuestMoveRequest, response: { 200: OkResponse, ...errors } } },
    async (request, reply) => answer(request, reply, (guest, id) => { guest.move(id, request.params.itemId, request.body.fromNotebookId, request.body.toNotebookId); return ok; }),
  );
  for (const [path, add] of [[HUB_GUEST_WRITE_PATHS.tags, true], [HUB_GUEST_WRITE_PATHS.tagRemove, false]] as const) {
    typed.post(
      path,
      { preHandler: requireGuest, schema: { params: SaveSphereGuestItemParams, body: SaveSphereGuestTagRequest, response: { 200: SaveSphereGuestTagsResponse, ...errors } } },
      async (request, reply) => answer(request, reply, (guest, id) => ({ tags: guest.tag(id, request.params.itemId, request.body.name, add) })),
    );
  }
  typed.get(
    HUB_GUEST_WRITE_PATHS.properties,
    { preHandler: requireGuest, schema: { params: SaveSphereGuestItemParams, response: { 200: SaveSphereGuestEditablePropertiesResponse, ...errors } } },
    async (request, reply) => answer(request, reply, (guest, id) => ({ properties: guest.properties(id, request.params.itemId) }), false),
  );
  typed.patch(
    HUB_GUEST_WRITE_PATHS.properties,
    { preHandler: requireGuest, schema: { params: SaveSphereGuestItemParams, body: SaveSphereGuestPropertyUpdateRequest, response: { 200: SaveSphereGuestPropertyResponse, ...errors } } },
    async (request, reply) => answer(request, reply, (guest, id) => ({ property: guest.setProperty(id, request.params.itemId, request.body) })),
  );
  typed.post(
    HUB_GUEST_WRITE_PATHS.attachments,
    { preHandler: requireGuest, schema: { params: SaveSphereGuestItemParams, body: SaveSphereGuestAttachRequest, response: { 200: SaveSphereGuestAttachResponse, ...errors } } },
    async (request, reply) => answer(request, reply, (guest, id) => ({ attachment: guest.attach(id, request.params.itemId, request.body.uploadId) })),
  );

  typed.patch(
    HUB_GUEST_WRITE_PATHS.task,
    { preHandler: requireGuest, schema: { params: SaveSphereGuestItemParams, body: SaveSphereGuestTaskUpdateRequest, response: { 200: SaveSphereGuestTaskWriteResponse, ...errors } } },
    async (request, reply) => answer(request, reply, (guest, id) => ({ task: guest.updateTask(id, request.params.itemId, request.body) })),
  );
  typed.post(
    HUB_GUEST_WRITE_PATHS.taskComplete,
    { preHandler: requireGuest, schema: { params: SaveSphereGuestItemParams, response: { 200: SaveSphereGuestTaskWriteResponse, ...errors } } },
    async (request, reply) => answer(request, reply, (guest, id) => ({ task: guest.completeTask(id, request.params.itemId) })),
  );

  typed.post(
    HUB_GUEST_WRITE_PATHS.annotationLayer,
    { preHandler: requireGuest, schema: { params: SaveSphereGuestAttachmentParams, response: { 200: SaveSphereGuestAnnotationLayerResponse, ...errors } } },
    async (request, reply) => answer(request, reply, (guest, id) => {
      const docs = options.docs();
      return docs === undefined ? null : { docId: guest.annotationLayer(id, request.params.itemId, request.params.attachmentId, docs) };
    }),
  );

  const uploadRefusal = (guestId: string, size: number): UploadFailure | undefined => {
    const guest = actions();
    if (guest === undefined) return { ok: false, status: 409, code: 'conflict', message: 'Uploads are not available.' };
    if (budget.take(guestId) > 0) return { ok: false, status: 429, code: 'rate-limited', message: TOO_MANY_MESSAGE };
    const refused = guest.uploadRefusal(guestId, size);
    if (refused === 'forbidden') return { ok: false, status: 404, code: 'not-found', message: 'Not found.' };
    if (refused === 'too-large') return { ok: false, status: 413, code: 'payload-too-large', message: 'A file is at most 100 MB.' };
    return refused === 'quota' ? { ok: false, status: 409, code: 'conflict', message: QUOTA_MESSAGE } : undefined;
  };
  registerGuestUploadRoutes(app, { requireGuest, service: options.uploads, admit: uploadRefusal });
}
