import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  HUB_SAVESPHERE_AI_CAP_PATH, HUB_SAVESPHERE_AI_DISCLOSURE_PATH, HUB_SAVESPHERE_AI_LEDGER_PATH, HUB_SAVESPHERE_AI_PROVIDERS_PATH, HUB_SAVESPHERE_AI_SETTINGS_PATH, HUB_SAVESPHERE_AI_USAGE_PATH,
  SaveSphereAiCapRequest, SaveSphereAiCapResponse, SaveSphereAiDisclosureResponse, SaveSphereAiKeyRequest, SaveSphereAiKeyResponse, SaveSphereAiLedgerQuery, SaveSphereAiLedgerResponse,   SAVESPHERE_AI_ENDPOINT_CONFIRM_ACTION, SAVESPHERE_AI_ENDPOINT_CONSEQUENCE_CLASS, SaveSphereAiProviderAddResponse, SaveSphereAiProviderCreate, SaveSphereAiProvider, SaveSphereAiProviderModelsUpdate, SaveSphereAiProviderParams, SaveSphereAiProviderRemoveResponse, SaveSphereAiSettings, SaveSphereAiSettingsUpdate, SaveSphereAiUsageResponse, SaveSphereErrorEnvelope,
} from '@dude-devtools/contracts/hub';
import type { OwnerContext } from '../../auth/owner-auth.js';
import { createRequireStepUp } from '../../auth/step-up.js';
import { ConfirmationStore } from '../../security/confirmation-store.js';
import type { HubAi } from '../../savesphere/ai/index.js';
import { AI_ENDPOINT_CONFIRM_ACTION, endpointDigest } from '../../savesphere/ai/local-endpoint-guard.js';
import { SAVESPHERE_UNAVAILABLE_MESSAGE, saveSphereFail, saveSphereRefuse } from './savesphere-route-support.js';

type Preparer = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

export interface SaveSphereAiRouteOptions {
  requireOwner: Preparer;
  /** The Hub's AI foundation, supplied by `run` once `savesphere.db` is open; without it every route answers 409 `unavailable`. */
  ai: () => HubAi | undefined;
  now: () => number;
  /** The Hub's single-use confirmation store: a local endpoint outside the private range gets a token over (provider id, host, port), spent by the confirming request. */
  confirmations: ConfirmationStore;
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
  const sessionOf = (request: FastifyRequest): string => (request.owner as OwnerContext).sessionHash;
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

  // The provider is built and registered here (Milestone 1026). A local endpoint outside the private range is the two-step confirmation: the first call writes nothing and answers the preview; the same request
  // with the token adds it with the confirmed host. The checks run before anything is written and use the same resolver the pinned fetch will.
  typed.post(HUB_SAVESPHERE_AI_PROVIDERS_PATH, { preHandler: withStepUp, schema: { body: SaveSphereAiProviderCreate, response: { 200: SaveSphereAiProviderAddResponse, ...ERRORS } } },
    async (request, reply) => {
      void reply.header('Cache-Control', 'no-store');
      const ai = options.ai();
      if (ai === undefined) return saveSphereFail(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');
      try {
        const { confirmToken, ...create } = request.body;
        const prepared = ai.settings.prepareProvider(create); // shape, duplicate id and limit, before any network lookup
        let confirmedHost: string | undefined;
        if (prepared.kind === 'local-openai') {
          const verdict = await ai.endpoints.assess(prepared.baseUrl as string);
          if (verdict.status === 'refused') {
            const why = verdict.reason === 'unresolvable' ? 'The host of that base URL did not resolve, so its address cannot be checked.' : verdict.reason === 'bad-url' ? 'The base URL is not valid.' : 'That address is never allowed for a local AI endpoint (it is a metadata, unspecified or multicast address).';
            return saveSphereFail(reply, 400, 'bad-request', why, 'invalid');
          }
          if (verdict.status === 'needs-confirmation') {
            const digest = endpointDigest(prepared.id, verdict.host, verdict.port);
            if (confirmToken === undefined) {
              const at = options.now();
              const token = options.confirmations.issue({ action: AI_ENDPOINT_CONFIRM_ACTION, digest, bindingId: sessionOf(request), now: at });
              return reply.code(200).send({
                status: 'confirmation-required', confirmToken: token, expiresAt: ConfirmationStore.expiresAt(at), consequenceClass: [...SAVESPHERE_AI_ENDPOINT_CONSEQUENCE_CLASS], host: verdict.host, port: verdict.port, plaintext: verdict.plaintext,
                summary: `This address is outside your private network. Confirm to allow connections to the host ${verdict.host}${verdict.plaintext ? ' over unencrypted http' : ''}. Nothing has been saved yet.`,
              });
            }
            if (!options.confirmations.consume({ token: confirmToken, action: AI_ENDPOINT_CONFIRM_ACTION, digest, bindingId: sessionOf(request), now: options.now() })) {
              return saveSphereFail(reply, 403, 'forbidden', 'The confirmation is missing, expired, already used or belongs to another host or session.', 'confirmation-required');
            }
            confirmedHost = verdict.host;
          }
        }
        const provider = ai.settings.addProvider(create, actorOf(request), confirmedHost === undefined ? undefined : { confirmedHost });
        ai.activate(provider);
        const view = ai.providerViews().find((p) => p.id === provider.id);
        return reply.code(200).send(view as NonNullable<typeof view>);
      } catch (error) {
        return saveSphereRefuse(reply, error);
      }
    });

  typed.delete(`${HUB_SAVESPHERE_AI_PROVIDERS_PATH}/:id`, { preHandler: withStepUp, schema: { params: SaveSphereAiProviderParams, response: { 200: SaveSphereAiProviderRemoveResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (ai) => {
      const tasksDisabled = ai.settings.removeProvider(request.params.id, actorOf(request));
      ai.providers.unregister(request.params.id);
      return reply.code(200).send({ removed: true, tasksDisabled });
    }));

  // Models and the owner's price estimates (Milestone 1033, additive): step-up because a price changes what the spend cap estimates. The adapter is rebuilt so the new list and prices apply at once.
  typed.put(`${HUB_SAVESPHERE_AI_PROVIDERS_PATH}/:id/models`, { preHandler: withStepUp, schema: { params: SaveSphereAiProviderParams, body: SaveSphereAiProviderModelsUpdate, response: { 200: SaveSphereAiProvider, ...ERRORS } } },
    async (request, reply) => run(reply, (ai) => {
      const provider = ai.settings.setProviderModels(request.params.id, request.body, actorOf(request));
      ai.activate(provider);
      const view = ai.providerViews().find((p) => p.id === provider.id);
      return reply.code(200).send(view as NonNullable<typeof view>);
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
