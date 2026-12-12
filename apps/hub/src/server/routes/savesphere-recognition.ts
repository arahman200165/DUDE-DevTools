import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  HUB_SAVESPHERE_RECOGNITION_PATH, HUB_SAVESPHERE_RECOGNITION_RERUN_PATH, HUB_SAVESPHERE_RECOGNITION_RERUN_PREVIEW_PATH, HUB_SAVESPHERE_RECOGNITION_SETTINGS_PATH, SAVESPHERE_RECOGNITION_RERUN_ACTION,
  SAVESPHERE_RECOGNITION_RERUN_CONSEQUENCE_CLASS, SaveSphereErrorEnvelope, SaveSphereRecognitionRerunPreview, SaveSphereRecognitionRerunRequest, SaveSphereRecognitionRerunResponse,
  SaveSphereRecognitionSettings, SaveSphereRecognitionSettingsUpdate, SaveSphereRecognitionStatus,
} from '@dude-devtools/contracts/hub';
import type { OwnerContext } from '../../auth/owner-auth.js';
import { createRequireStepUp } from '../../auth/step-up.js';
import type { SaveSphereActor } from '../../savesphere/context.js';
import { RecognitionUnavailableError } from '../../savesphere/recognition/recognition-framework.js';
import type { RecognitionFramework, RerunPlan } from '../../savesphere/recognition/recognition-framework.js';
import { ConfirmationStore } from '../../security/confirmation-store.js';
import { SAVESPHERE_UNAVAILABLE_MESSAGE, saveSphereFail, saveSphereRefuse } from './savesphere-route-support.js';

type Preparer = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

export interface SaveSphereRecognitionRouteOptions {
  requireOwner: Preparer;
  /** The recognition framework (`HubSaveSphere.recognitionFramework`); without it every route answers 409 `unavailable`. */
  service: () => RecognitionFramework | undefined;
  /** The Hub's single-use confirmation store (the re-run preview issues a token, the re-run spends it) and its clock. */
  confirmations: ConfirmationStore;
  now: () => number;
}

const ERRORS = { 400: SaveSphereErrorEnvelope, 401: SaveSphereErrorEnvelope, 403: SaveSphereErrorEnvelope, 404: SaveSphereErrorEnvelope, 409: SaveSphereErrorEnvelope } as const;
const NO_ENGINE_MESSAGE = 'No text recognition engine is installed on this Hub yet, so there is nothing to re-run.';

/**
 * The recognition routes (32-SS4, Milestone 983; contract `savesphere-recognition.schema.ts`, which lists every route). OWNER only (cookie plus CSRF, or an owner bearer): a device token is 403, an ingest token
 * 401. The routes only translate: the framework owns the rules. The read model changes and audits nothing; the settings write audits `savesphere.settings-changed` (the service writes it); the re-run is the Destructive-Action
 * pattern of the purge (preview writes nothing and issues a single-use 60-second token bound to the session and the digest of the engine and the counts; the re-run needs step-up and that token, and spends it on
 * every attempt) and audits `savesphere.recognition-backfill-started` (ids and counts only). Consequence class: `database-write`.
 */
export function registerSaveSphereRecognitionRoutes(app: FastifyInstance, options: SaveSphereRecognitionRouteOptions): void {
  const typed = app.withTypeProvider<TypeBoxTypeProvider>();
  const preHandler = options.requireOwner;
  const requireStepUp = createRequireStepUp(options.now);
  const nostore = (reply: FastifyReply): void => void reply.header('Cache-Control', 'no-store');
  const actorOf = (request: FastifyRequest): SaveSphereActor => ({ kind: 'owner', id: (request.owner as OwnerContext).ownerId });
  const unavailable = (reply: FastifyReply): FastifyReply => saveSphereFail(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');
  const noEngine = (reply: FastifyReply): FastifyReply => saveSphereFail(reply, 409, 'conflict', NO_ENGINE_MESSAGE, 'unavailable');

  typed.get(
    HUB_SAVESPHERE_RECOGNITION_PATH,
    { preHandler, schema: { response: { 200: SaveSphereRecognitionStatus, ...ERRORS } } },
    async (_request, reply) => {
      nostore(reply);
      const service = options.service();
      if (service === undefined) return unavailable(reply);
      return reply.code(200).send(await service.status());
    },
  );

  typed.put(
    HUB_SAVESPHERE_RECOGNITION_SETTINGS_PATH,
    { preHandler, schema: { body: SaveSphereRecognitionSettingsUpdate, response: { 200: SaveSphereRecognitionSettings, ...ERRORS } } },
    async (request, reply) => {
      nostore(reply);
      const service = options.service();
      if (service === undefined) return unavailable(reply);
      try { return reply.code(200).send(service.updateSettings(request.body, actorOf(request))); } catch (error) { return saveSphereRefuse(reply, error); }
    },
  );

  typed.post(
    HUB_SAVESPHERE_RECOGNITION_RERUN_PREVIEW_PATH,
    { preHandler: [preHandler, requireStepUp], schema: { response: { 200: SaveSphereRecognitionRerunPreview, ...ERRORS } } },
    async (request, reply) => {
      nostore(reply);
      const service = options.service();
      if (service === undefined) return unavailable(reply);
      let plan: RerunPlan;
      try { plan = await service.planRerun(); } catch (error) { if (error instanceof RecognitionUnavailableError) return noEngine(reply); return saveSphereRefuse(reply, error); }
      const at = options.now();
      const confirmToken = options.confirmations.issue({ action: SAVESPHERE_RECOGNITION_RERUN_ACTION, digest: plan.digest, bindingId: (request.owner as OwnerContext).sessionHash, now: at });
      return reply.code(200).send({
        confirmToken, expiresAt: ConfirmationStore.expiresAt(at), consequenceClass: [...SAVESPHERE_RECOGNITION_RERUN_CONSEQUENCE_CLASS],
        summary: { action: SAVESPHERE_RECOGNITION_RERUN_ACTION, ...plan.summary },
      });
    },
  );

  typed.post(
    HUB_SAVESPHERE_RECOGNITION_RERUN_PATH,
    { preHandler: [preHandler, requireStepUp], schema: { body: SaveSphereRecognitionRerunRequest, response: { 200: SaveSphereRecognitionRerunResponse, ...ERRORS } } },
    async (request, reply) => {
      nostore(reply);
      const service = options.service();
      if (service === undefined) return unavailable(reply);
      // The token is spent on every attempt. A state that cannot be planned any more (the engine went away) never matches the digest.
      let plan: RerunPlan | undefined;
      try { plan = await service.planRerun(); } catch (error) { if (!(error instanceof RecognitionUnavailableError)) return saveSphereRefuse(reply, error); }
      const verdict = options.confirmations.consumeDetailed({
        token: request.body.confirmToken, action: SAVESPHERE_RECOGNITION_RERUN_ACTION, digest: plan?.digest ?? 'none', bindingId: (request.owner as OwnerContext).sessionHash, now: options.now(),
      });
      if (verdict === 'invalid') return saveSphereFail(reply, 403, 'forbidden', 'The confirmation is missing, expired, already used or belongs to another session.');
      if (verdict === 'digest-mismatch' || plan === undefined) return saveSphereFail(reply, 409, 'conflict', 'Recognition changed since the preview. Preview the re-run again.', 'stale-revision');
      try { return reply.code(200).send(await service.applyRerun(plan, actorOf(request))); } catch (error) { return saveSphereRefuse(reply, error); }
    },
  );
}
