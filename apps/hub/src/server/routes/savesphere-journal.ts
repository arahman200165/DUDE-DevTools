import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  HUB_SAVESPHERE_JOURNAL_ENTRIES_PATH, HUB_SAVESPHERE_JOURNAL_ON_THIS_DAY_PATH, HUB_SAVESPHERE_JOURNAL_OPEN_PATH, SaveSphereErrorEnvelope, SaveSphereJournalEntriesQuery, SaveSphereJournalEntriesResponse,
  SaveSphereJournalOnThisDayQuery, SaveSphereJournalOnThisDayResponse, SaveSphereJournalOpenRequest, SaveSphereJournalOpenResponse,
} from '@dude-devtools/contracts/hub';
import type { OwnerContext } from '../../auth/owner-auth.js';
import { SaveSphereError } from '../../savesphere/context.js';
import type { NotesServices } from '../../savesphere/index.js';
import { SAVESPHERE_UNAVAILABLE_MESSAGE, failureOf, saveSphereFail } from './savesphere-route-support.js';

type Preparer = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

export interface SaveSphereJournalRouteOptions {
  requireOwner: Preparer;
  /** The notes-core services (they carry the structure services), supplied by `run` once `savesphere.db` is open; without them every route answers 409. */
  notes: () => NotesServices | undefined;
}

const ERRORS = { 400: SaveSphereErrorEnvelope, 401: SaveSphereErrorEnvelope, 403: SaveSphereErrorEnvelope, 404: SaveSphereErrorEnvelope, 409: SaveSphereErrorEnvelope } as const;

/**
 * The SaveSphere journal routes (32-SS5, Milestone 1017, PD-249; contract `@dude-devtools/contracts/hub` `savesphere-journal-routes.schema.ts`, which lists them): open or create the entry of a day or week, the entry
 * dates of a month for the calendar's dots, and "On this day".
 *
 * Credential type: OWNER on every route (owner cookie plus CSRF in the browser, owner bearer on the desktop), no step-up: opening an entry is not destructive. A device token is 403, an ingest token or anything else
 * 401, an anonymous request 401, and none of these routes is in the gating allowlist. The owner key of the deterministic entry id is the authenticated owner id, the same string a replica holds. The routes only
 * translate: `journal-service.ts` owns the rules and commits an open in one transaction with its feed rows and its closed `savesphere.*` audit rows (ids, period and flags only; never a title); a read audits nothing.
 */
export function registerSaveSphereJournalRoutes(app: FastifyInstance, options: SaveSphereJournalRouteOptions): void {
  const typed = app.withTypeProvider<TypeBoxTypeProvider>();
  const preHandler = options.requireOwner;
  const ownerOf = (request: FastifyRequest): string => (request.owner as OwnerContext).ownerId;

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

  typed.post(HUB_SAVESPHERE_JOURNAL_OPEN_PATH, { preHandler, schema: { body: SaveSphereJournalOpenRequest, response: { 200: SaveSphereJournalOpenResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      const { period, localDate } = request.body;
      return reply.code(200).send(notes.structure.journal.open({ period, localDate, ownerKey: ownerOf(request) }, { kind: 'owner', id: ownerOf(request) }));
    }));

  typed.get(HUB_SAVESPHERE_JOURNAL_ENTRIES_PATH, { preHandler, schema: { querystring: SaveSphereJournalEntriesQuery, response: { 200: SaveSphereJournalEntriesResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send({ entries: notes.structure.journal.list(request.query) })));

  typed.get(HUB_SAVESPHERE_JOURNAL_ON_THIS_DAY_PATH, { preHandler, schema: { querystring: SaveSphereJournalOnThisDayQuery, response: { 200: SaveSphereJournalOnThisDayResponse, ...ERRORS } } },
    async (request, reply) => {
      const { today, maxYears } = request.query;
      return run(reply, (notes) => reply.code(200).send({ entries: notes.structure.journal.onThisDay({ today, ...(maxYears === undefined ? {} : { maxYears: Number(maxYears) }) }) }));
    });
}
