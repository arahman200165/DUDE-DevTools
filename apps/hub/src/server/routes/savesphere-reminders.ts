import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  HUB_SAVESPHERE_REMINDERS_PATH, HUB_SAVESPHERE_REMINDERS_RESCHEDULE_PATH, HUB_SAVESPHERE_REMINDERS_SETTINGS_PATH, SaveSphereErrorEnvelope, SaveSphereReminder, SaveSphereReminderCreateRequest,
  SaveSphereReminderDeleteResponse, SaveSphereReminderParams, SaveSphereReminderSettings, SaveSphereReminderSettingsUpdate, SaveSphereReminderUpdateRequest, SaveSphereRemindersQuery,
  SaveSphereRemindersRescheduleRequest, SaveSphereRemindersRescheduleResponse, SaveSphereRemindersResponse,
} from '@dude-devtools/contracts/hub';
import type { OwnerContext } from '../../auth/owner-auth.js';
import { SaveSphereError } from '../../savesphere/context.js';
import type { NotesServices } from '../../savesphere/index.js';
import { SAVESPHERE_UNAVAILABLE_MESSAGE, failureOf, saveSphereFail } from './savesphere-route-support.js';

type Preparer = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

export interface SaveSphereRemindersRouteOptions {
  requireOwner: Preparer;
  /** The notes-core services (they carry the structure services), supplied by `run` once `savesphere.db` is open; without them every route answers 409. */
  notes: () => NotesServices | undefined;
}

const ERRORS = { 400: SaveSphereErrorEnvelope, 401: SaveSphereErrorEnvelope, 403: SaveSphereErrorEnvelope, 404: SaveSphereErrorEnvelope, 409: SaveSphereErrorEnvelope } as const;

/**
 * The SaveSphere reminder routes (32-SS5, Milestone 1016, PD-248; contract `@dude-devtools/contracts/hub` `savesphere-reminders-routes.schema.ts`, which lists them): list, create a custom reminder, snooze or dismiss,
 * delete a custom one, reschedule after a time-zone change and the owner's reminder settings.
 *
 * Credential type: OWNER on every route (owner cookie plus CSRF in the browser, owner bearer on the desktop), no step-up: a reminder is neither destructive nor secret. A device token is 403, an ingest token or anything
 * else 401, an anonymous request 401, and none of these routes is in the gating allowlist. A replica derives and changes reminders on its own store and syncs them through the feed. The routes only translate:
 * `reminders-service.ts` owns the rules and commits each change in one transaction with its feed rows and its closed `savesphere.*` audit row (ids and counts only; never a title); a read audits nothing.
 */
export function registerSaveSphereRemindersRoutes(app: FastifyInstance, options: SaveSphereRemindersRouteOptions): void {
  const typed = app.withTypeProvider<TypeBoxTypeProvider>();
  const preHandler = options.requireOwner;
  const actorOf = (request: FastifyRequest): { kind: 'owner'; id: string } => ({ kind: 'owner', id: (request.owner as OwnerContext).ownerId });

  const run = (reply: FastifyReply, work: (notes: NotesServices) => FastifyReply): FastifyReply => {
    void reply.header('Cache-Control', 'no-store');
    const notes = options.notes();
    if (notes === undefined) return saveSphereFail(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');
    try {
      return work(notes);
    } catch (error) {
      if (!(error instanceof SaveSphereError)) throw error;
      const failure = failureOf(error.code);
      return saveSphereFail(reply, failure.status, failure.code, error.message, error.code);
    }
  };

  // Registered before the `:id` routes so `reschedule` and `settings` are never read as an id (static segments win in find-my-way, this keeps the intent plain).
  typed.get(HUB_SAVESPHERE_REMINDERS_SETTINGS_PATH, { preHandler, schema: { response: { 200: SaveSphereReminderSettings, ...ERRORS } } },
    async (_request, reply) => run(reply, (notes) => reply.code(200).send(notes.structure.reminders.settings())));

  typed.put(HUB_SAVESPHERE_REMINDERS_SETTINGS_PATH, { preHandler, schema: { body: SaveSphereReminderSettingsUpdate, response: { 200: SaveSphereReminderSettings, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send(notes.structure.reminders.updateSettings(request.body, actorOf(request)).settings)));

  typed.post(HUB_SAVESPHERE_REMINDERS_RESCHEDULE_PATH, { preHandler, schema: { body: SaveSphereRemindersRescheduleRequest, response: { 200: SaveSphereRemindersRescheduleResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      const { kind, newTz } = request.body;
      return reply.code(200).send(notes.structure.reminders.reschedule({ kind, ...(newTz === undefined ? {} : { newTz }) }, actorOf(request)));
    }));

  typed.get(HUB_SAVESPHERE_REMINDERS_PATH, { preHandler, schema: { querystring: SaveSphereRemindersQuery, response: { 200: SaveSphereRemindersResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      const { itemId, state, from, to, limit, cursor } = request.query;
      return reply.code(200).send(notes.structure.reminders.list({
        ...(itemId === undefined ? {} : { itemId }), ...(state === undefined ? {} : { state }), ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }),
        ...(limit === undefined ? {} : { limit: Number(limit) }), ...(cursor === undefined ? {} : { cursor }),
      }));
    }));

  typed.post(HUB_SAVESPHERE_REMINDERS_PATH, { preHandler, schema: { body: SaveSphereReminderCreateRequest, response: { 201: SaveSphereReminder, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      const { itemId, at, id } = request.body;
      return reply.code(201).send(notes.structure.reminders.createCustom(itemId, { at, ...(id === undefined ? {} : { id }) }, actorOf(request)));
    }));

  typed.patch(`${HUB_SAVESPHERE_REMINDERS_PATH}/:id`, { preHandler, schema: { params: SaveSphereReminderParams, body: SaveSphereReminderUpdateRequest, response: { 200: SaveSphereReminder, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      const { state, snoozedUntil, at } = request.body;
      return reply.code(200).send(notes.structure.reminders.update(request.params.id, {
        ...(state === undefined ? {} : { state }), ...(snoozedUntil === undefined ? {} : { snoozedUntil }), ...(at === undefined ? {} : { at }),
      }, actorOf(request)));
    }));

  typed.delete(`${HUB_SAVESPHERE_REMINDERS_PATH}/:id`, { preHandler, schema: { params: SaveSphereReminderParams, response: { 200: SaveSphereReminderDeleteResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send(notes.structure.reminders.delete(request.params.id, actorOf(request)))));
}
