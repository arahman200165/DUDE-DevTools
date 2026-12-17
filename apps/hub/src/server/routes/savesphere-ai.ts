import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  HUB_SAVESPHERE_AI_CAP_PATH, HUB_SAVESPHERE_AI_DISCLOSURE_PATH, HUB_SAVESPHERE_AI_LEDGER_PATH, HUB_SAVESPHERE_AI_PROVIDERS_PATH, HUB_SAVESPHERE_AI_SETTINGS_PATH, HUB_SAVESPHERE_AI_USAGE_PATH,
  SaveSphereAiCapRequest, SaveSphereAiCapResponse, SaveSphereAiDisclosureResponse, SaveSphereAiKeyRequest, SaveSphereAiKeyResponse, SaveSphereAiLedgerQuery, SaveSphereAiLedgerResponse, SaveSphereAiProvider,
  SaveSphereAiProviderCreate, SaveSphereAiProviderParams, SaveSphereAiProviderRemoveResponse, SaveSphereAiSettings, SaveSphereAiSettingsUpdate, SaveSphereAiUsageResponse, SaveSphereErrorEnvelope,
} from '@dude-devtools/contracts/hub';
import type { OwnerContext } from '../../auth/owner-auth.js';
import { createRequireStepUp } from '../../auth/step-up.js';
import type { HubAi } from '../../savesphere/ai/index.js';
import { SAVESPHERE_UNAVAILABLE_MESSAGE, saveSphereFail, saveSphereRefuse } from './savesphere-route-support.js';

type Preparer = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

export interface SaveSphereAiRouteOptions {
  requireOwner: Preparer;
  /** The Hub's AI foundation, supplied by `run` once `savesphere.db` is open; without it every route answers 409 `unavailable`. */
  ai: () => HubAi | undefined;
  now: () => number;
}

const ERRORS = { 400: SaveSphereErrorEnvelope, 401: SaveSphereErrorEnvelope, 403: SaveSphereErrorEnvelope, 404: SaveSphereErrorEnvelope, 409: SaveSphereErrorEnvelope } as const;

/**
 * The SaveSphere AI settings, provider, key, spend-cap, ledger, usage and disclosure routes (32-SS5, Milestone 1025, PD-252, PD-253, PD-263, PD-264; contract `savesphere-ai-routes.schema.ts`, which lists them).
 *
 * Credential type: OWNER on every route (owner cookie plus CSRF in the browser, owner bearer on the desktop); a device token is 403, an ingest token or anything else 401, an anonymous request 401, and none of these routes
 * is in the gating allowlist. Adding or removing a provider, setting or clearing a key and changing the monthly cap also need step-up (the IMAP password pattern); the reads and the task, threshold and pause update do not.
 * The routes only translate: `savesphere/ai/` owns the rules and writes each change with its closed `savesphere.ai-*` audit row in one transaction (ids, counts and closed names only).
 *
 * A KEY is write-only. `PUT /providers/:id/key` takes it in the body and answers presence only; no read route, response, audit row, log line or error carries it (the Hub's `HubAiKeys` has no read, and the route never
 * touches the `KeyReader` the adapters use). This milestone registers no provider adapter, so nothing here makes a network call.
 */
export function registerSaveSphereAiRoutes(app: FastifyInstance, options: SaveSphereAiRouteOptions): void {
  const requireStepUp = createRequireStepUp(options.now);
  const typed = app.withTypeProvider<TypeBoxTypeProvider>();
  const preHandler = options.requireOwner;
  const withStepUp = [preHandler, requireStepUp];
  const actorOf = (request: FastifyRequest): { kind: 'owner'; id: string } => ({ kind: 'owner', id: (request.owner as OwnerContext).ownerId });

  const run = (reply: FastifyReply, work: (ai: HubAi) => FastifyReply): FastifyReply => {
    void reply.header('Cache-Control', 'no-store');
    const ai = options.ai();
    if (ai === undefined) return saveSphereFail(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');
    try {
      return work(ai);
    } catch (error) {
      return saveSphereRefuse(reply, error);
    }
  };

  typed.get(HUB_SAVESPHERE_AI_SETTINGS_PATH, { preHandler, schema: { response: { 200: SaveSphereAiSettings, ...ERRORS } } },
    async (_request, reply) => run(reply, (ai) => reply.code(200).send(ai.settings.view())));

  typed.put(HUB_SAVESPHERE_AI_SETTINGS_PATH, { preHandler, schema: { body: SaveSphereAiSettingsUpdate, response: { 200: SaveSphereAiSettings, ...ERRORS } } },
    async (request, reply) => run(reply, (ai) => reply.code(200).send(ai.settings.update(request.body, actorOf(request)))));

  typed.post(HUB_SAVESPHERE_AI_PROVIDERS_PATH, { preHandler: withStepUp, schema: { body: SaveSphereAiProviderCreate, response: { 200: SaveSphereAiProvider, ...ERRORS } } },
    async (request, reply) => run(reply, (ai) => {
      const provider = ai.settings.addProvider(request.body, actorOf(request));
      const view = ai.providerViews().find((p) => p.id === provider.id);
      return reply.code(200).send(view as NonNullable<typeof view>);
    }));

  typed.delete(`${HUB_SAVESPHERE_AI_PROVIDERS_PATH}/:id`, { preHandler: withStepUp, schema: { params: SaveSphereAiProviderParams, response: { 200: SaveSphereAiProviderRemoveResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (ai) => {
      const tasksDisabled = ai.settings.removeProvider(request.params.id, actorOf(request));
      ai.providers.unregister(request.params.id);
      return reply.code(200).send({ removed: true, tasksDisabled });
    }));

  typed.put(`${HUB_SAVESPHERE_AI_PROVIDERS_PATH}/:id/key`, { preHandler: withStepUp, schema: { params: SaveSphereAiProviderParams, body: SaveSphereAiKeyRequest, response: { 200: SaveSphereAiKeyResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (ai) => {
      ai.keys.set(request.params.id, request.body.key, actorOf(request));
      return reply.code(200).send({ providerId: request.params.id, keyPresent: ai.keys.has(request.params.id) });
    }));

  typed.delete(`${HUB_SAVESPHERE_AI_PROVIDERS_PATH}/:id/key`, { preHandler: withStepUp, schema: { params: SaveSphereAiProviderParams, response: { 200: SaveSphereAiKeyResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (ai) => {
      ai.keys.clear(request.params.id, actorOf(request));
      return reply.code(200).send({ providerId: request.params.id, keyPresent: ai.keys.has(request.params.id) });
    }));

  typed.put(HUB_SAVESPHERE_AI_CAP_PATH, { preHandler: withStepUp, schema: { body: SaveSphereAiCapRequest, response: { 200: SaveSphereAiCapResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (ai) => reply.code(200).send(ai.settings.setCap(request.body.monthlyCapMicroUsd, actorOf(request)))));

  typed.get(HUB_SAVESPHERE_AI_LEDGER_PATH, { preHandler, schema: { querystring: SaveSphereAiLedgerQuery, response: { 200: SaveSphereAiLedgerResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (ai) => {
      const month = request.query.month ?? ai.month();
      return reply.code(200).send({ month, rows: ai.ledger.listLedger({ month, ...(request.query.limit === undefined ? {} : { limit: request.query.limit }) }) });
    }));

  typed.get(HUB_SAVESPHERE_AI_USAGE_PATH, { preHandler, schema: { response: { 200: SaveSphereAiUsageResponse, ...ERRORS } } },
    async (_request, reply) => run(reply, (ai) => reply.code(200).send(ai.usage())));

  typed.get(HUB_SAVESPHERE_AI_DISCLOSURE_PATH, { preHandler, schema: { response: { 200: SaveSphereAiDisclosureResponse, ...ERRORS } } },
    async (_request, reply) => run(reply, (ai) => reply.code(200).send(ai.disclosure())));
}
