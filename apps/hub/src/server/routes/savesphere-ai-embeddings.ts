import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  HUB_SAVESPHERE_AI_EMBEDDINGS_DRIFT_PATH, HUB_SAVESPHERE_AI_EMBEDDINGS_MODEL_INSTALL_PATH, HUB_SAVESPHERE_AI_EMBEDDINGS_MODEL_PATH, SaveSphereEmbeddingModelStatus, HUB_SAVESPHERE_AI_EMBEDDINGS_PATH, HUB_SAVESPHERE_AI_EMBEDDINGS_REBUILD_PATH, HUB_SAVESPHERE_AI_EMBEDDINGS_REBUILD_PREVIEW_PATH,
  SAVESPHERE_EMBEDDINGS_REBUILD_ACTION, SAVESPHERE_EMBEDDINGS_REBUILD_CONSEQUENCE_CLASS,
  SaveSphereEmbeddingsDriftReport, SaveSphereEmbeddingsDriftRequest, SaveSphereEmbeddingsRebuildPreview, SaveSphereEmbeddingsRebuildRequest, SaveSphereEmbeddingsRebuildResponse, SaveSphereEmbeddingsStatus,
  SaveSphereErrorEnvelope,
} from '@dude-devtools/contracts/hub';
import type { OwnerContext } from '../../auth/owner-auth.js';
import { createRequireStepUp } from '../../auth/step-up.js';
import type { EmbedEngine } from '../../savesphere/ai/embeddings/embed-engine.js';
import { ConfirmationStore } from '../../security/confirmation-store.js';
import { VectorStoreError } from '../../savesphere/ai/vectors/vector-store.js';
import type { EmbeddingsService } from '../../savesphere/ai/vectors/embeddings-service.js';
import { SAVESPHERE_UNAVAILABLE_MESSAGE, saveSphereFail, saveSphereRefuse } from './savesphere-route-support.js';

type Preparer = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

export interface SaveSphereAiEmbeddingsRouteOptions {
  requireOwner: Preparer;
  /** The embeddings service, supplied by `run` once `savesphere.db` is open; without it every route answers 409 `unavailable`. */
  embeddings: () => EmbeddingsService | undefined;
  /** The local model's install and status (Milestone 1028); without it the model routes answer 409 `unavailable`. */
  engine?: () => EmbedEngine | undefined;
  now: () => number;
  /** The Hub's single-use confirmation store: the rebuild's token is bound to the session, the action and the digest of the plan. */
  confirmations: ConfirmationStore;
}

const ERRORS = { 400: SaveSphereErrorEnvelope, 401: SaveSphereErrorEnvelope, 403: SaveSphereErrorEnvelope, 404: SaveSphereErrorEnvelope, 409: SaveSphereErrorEnvelope } as const;

/**
 * The embeddings status, drift-check and rebuild routes (32-SS5, Milestone 1028; contract `savesphere-ai-embeddings.schema.ts`, which lists them). OWNER credential on every route (a device token is 403, anything else 401;
 * none is in the gating allowlist). The status and a drift check without `repair` write nothing; a repair and a rebuild write `savesphere.embeddings-rebuilt` (counts only). The rebuild discards derived data that takes hours
 * of CPU to make again, so it is the two-step Destructive-Action Contract (consequence classes database-write and filesystem-write): the preview changes and audits NOTHING, the confirmation re-plans, spends the
 * single-use token on every attempt and applies only when the digest still matches (403 `confirmation-required` for a missing, expired, spent, foreign-session or other-action token; 409 `stale-plan` when the vectors moved).
 */
export function registerSaveSphereAiEmbeddingsRoutes(app: FastifyInstance, options: SaveSphereAiEmbeddingsRouteOptions): void {
  const typed = app.withTypeProvider<TypeBoxTypeProvider>();
  const preHandler = options.requireOwner;
  const withStepUp = [preHandler, createRequireStepUp(options.now)];
  const sessionOf = (request: FastifyRequest): string => (request.owner as OwnerContext).sessionHash;
  const actorOf = (request: FastifyRequest): { kind: 'owner'; id: string } => ({ kind: 'owner', id: (request.owner as OwnerContext).ownerId });

  const run = async (reply: FastifyReply, work: (service: EmbeddingsService) => FastifyReply | Promise<FastifyReply>): Promise<FastifyReply> => {
    void reply.header('Cache-Control', 'no-store');
    const service = options.embeddings();
    if (service === undefined) return saveSphereFail(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');
    try {
      return await work(service);
    } catch (error) {
      if (error instanceof VectorStoreError && error.code === 'vectors-unavailable') return saveSphereFail(reply, 409, 'conflict', error.message, 'unavailable');
      return saveSphereRefuse(reply, error);
    }
  };

  typed.get(HUB_SAVESPHERE_AI_EMBEDDINGS_PATH, { preHandler, schema: { response: { 200: SaveSphereEmbeddingsStatus, ...ERRORS } } },
    async (_request, reply) => run(reply, (service) => reply.code(200).send(service.status())));

  const model = async (reply: FastifyReply, work: (engine: EmbedEngine) => Promise<FastifyReply>): Promise<FastifyReply> => {
    void reply.header('Cache-Control', 'no-store');
    const engine = options.engine?.();
    if (engine === undefined) return saveSphereFail(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');
    try { return await work(engine); } catch (error) { return saveSphereRefuse(reply, error); }
  };

  typed.get(HUB_SAVESPHERE_AI_EMBEDDINGS_MODEL_PATH, { preHandler, schema: { response: { 200: SaveSphereEmbeddingModelStatus, ...ERRORS } } },
    async (_request, reply) => model(reply, async (engine) => reply.code(200).send(await engine.modelView())));

  // The install is the one route that makes the Hub fetch the model (the named model host only, hash-pinned): owner plus step-up, as adding a provider or setting a key is.
  typed.post(HUB_SAVESPHERE_AI_EMBEDDINGS_MODEL_INSTALL_PATH, { preHandler: withStepUp, schema: { response: { 200: SaveSphereEmbeddingModelStatus, ...ERRORS } } },
    async (request, reply) => model(reply, async (engine) => reply.code(200).send(await engine.startInstall(actorOf(request)))));

  typed.post(HUB_SAVESPHERE_AI_EMBEDDINGS_DRIFT_PATH, { preHandler, schema: { body: SaveSphereEmbeddingsDriftRequest, response: { 200: SaveSphereEmbeddingsDriftReport, ...ERRORS } } },
    async (request, reply) => run(reply, (service) => reply.code(200).send(service.driftCheck({ repair: request.body.repair === true }, actorOf(request)))));

  typed.post(HUB_SAVESPHERE_AI_EMBEDDINGS_REBUILD_PREVIEW_PATH, { preHandler, schema: { response: { 200: SaveSphereEmbeddingsRebuildPreview, ...ERRORS } } },
    async (request, reply) => run(reply, (service) => {
      const plan = service.planRebuild();
      const at = options.now();
      const confirmToken = options.confirmations.issue({ action: SAVESPHERE_EMBEDDINGS_REBUILD_ACTION, digest: plan.digest, bindingId: sessionOf(request), now: at });
      return reply.code(200).send({
        confirmToken, expiresAt: ConfirmationStore.expiresAt(at), consequenceClass: [...SAVESPHERE_EMBEDDINGS_REBUILD_CONSEQUENCE_CLASS],
        summary: { action: SAVESPHERE_EMBEDDINGS_REBUILD_ACTION, vectors: plan.vectors, vectorItems: plan.vectorItems, passages: plan.passages, modelId: plan.modelId, engine: plan.engine },
      });
    }));

  typed.post(HUB_SAVESPHERE_AI_EMBEDDINGS_REBUILD_PATH, { preHandler, schema: { body: SaveSphereEmbeddingsRebuildRequest, response: { 200: SaveSphereEmbeddingsRebuildResponse, ...ERRORS } } },
    async (request, reply) => run(reply, async (service) => {
      // The plan is re-made from the current state; an unavailable store never matches a token, so the confirmation is spent and refused like any other.
      let digest: string | undefined;
      try { digest = service.planRebuild().digest; } catch (error) { if (!(error instanceof VectorStoreError)) throw error; }
      const verdict = options.confirmations.consumeDetailed({ token: request.body.confirmToken, action: SAVESPHERE_EMBEDDINGS_REBUILD_ACTION, digest: digest ?? 'none', bindingId: sessionOf(request), now: options.now() });
      if (verdict === 'invalid') return saveSphereFail(reply, 403, 'forbidden', 'The confirmation is missing, expired, already used or belongs to another action or session.', 'confirmation-required');
      if (verdict === 'digest-mismatch' || digest === undefined) return saveSphereFail(reply, 409, 'conflict', 'The vectors changed since the preview. Preview the rebuild again.', 'stale-plan');
      return reply.code(200).send(await service.applyRebuild(digest, actorOf(request)));
    }));
}
