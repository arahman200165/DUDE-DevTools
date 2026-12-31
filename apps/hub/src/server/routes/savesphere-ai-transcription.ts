import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  HUB_SAVESPHERE_AI_TRANSCRIPTION_MODEL_INSTALL_PATH, HUB_SAVESPHERE_AI_TRANSCRIPTION_PATH, HUB_SAVESPHERE_AI_TRANSCRIPTION_SETTINGS_PATH, HUB_SAVESPHERE_PATH,
  SaveSphereErrorEnvelope, SaveSphereItemTranscripts, SaveSphereTranscribeParams, SaveSphereTranscribeRequest, SaveSphereTranscribeResponse, SaveSphereTranscriptionModelRequest, SaveSphereTranscriptionStatus,
} from '@dude-devtools/contracts/hub';
import type { OwnerContext } from '../../auth/owner-auth.js';
import { createRequireStepUp } from '../../auth/step-up.js';
import { TranscriptionSettingsError } from '../../savesphere/ai/transcription/transcription-service.js';
import type { TranscriptionService, TranscriptionStatusView } from '../../savesphere/ai/transcription/transcription-service.js';
import { SAVESPHERE_UNAVAILABLE_MESSAGE, saveSphereFail, saveSphereRefuse } from './savesphere-route-support.js';

type Preparer = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

export interface SaveSphereAiTranscriptionRouteOptions {
  requireOwner: Preparer;
  /** The transcription controller, supplied by `run` once `savesphere.db` is open; without it every route answers 409 `unavailable`. */
  transcription: () => TranscriptionService | undefined;
  /** Whether an item may be transcribed at all (it exists, is not in the trash and is not a vault item); anything else is 404. Absent means every id is passed to the service. */
  itemEligible?: (itemId: string) => boolean;
  now: () => number;
}

const ERRORS = { 400: SaveSphereErrorEnvelope, 401: SaveSphereErrorEnvelope, 403: SaveSphereErrorEnvelope, 404: SaveSphereErrorEnvelope, 409: SaveSphereErrorEnvelope } as const;

/** The status as the contract has it (a mutable `formats` array; the service's view is `readonly`). */
const body = (view: TranscriptionStatusView): SaveSphereTranscriptionStatus => ({ ...view, limits: { ...view.limits, formats: [...view.limits.formats] } });

const REFUSAL_MESSAGES = {
  container: 'This model cannot run in a container. Choose a smaller model or run the Hub natively.',
  'low-memory': 'This host does not have enough memory for this model (3 GiB or more is needed). Choose a smaller model.',
} as const;

/**
 * The transcription status, model install, model choice and per-item transcribe routes (32-SS5, Milestone 1030; contract `savesphere-ai-transcription.schema.ts`, which lists them). OWNER credential on every route (a device
 * token is 403, anything else 401; none is in the gating allowlist) and `Cache-Control: no-store` on every answer. The install is also step-up (it is the one route that makes the Hub fetch a model). The service writes the
 * audit events (`savesphere.transcription-model-set`, `savesphere.transcription-completed`); the status and the transcribe request write none. A running transcription is stopped by `POST /ai/processing/cancel`.
 */
export function registerSaveSphereAiTranscriptionRoutes(app: FastifyInstance, options: SaveSphereAiTranscriptionRouteOptions): void {
  const typed = app.withTypeProvider<TypeBoxTypeProvider>();
  const preHandler = options.requireOwner;
  const withStepUp = [preHandler, createRequireStepUp(options.now)];
  const actorOf = (request: FastifyRequest): { kind: 'owner'; id: string } => ({ kind: 'owner', id: (request.owner as OwnerContext).ownerId });

  const run = async (reply: FastifyReply, work: (service: TranscriptionService) => FastifyReply | Promise<FastifyReply>): Promise<FastifyReply> => {
    void reply.header('Cache-Control', 'no-store');
    const service = options.transcription();
    if (service === undefined) return saveSphereFail(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');
    try {
      return await work(service);
    } catch (error) {
      if (error instanceof TranscriptionSettingsError) {
        if (error.code === 'unknown-model') return saveSphereFail(reply, 400, 'bad-request', 'That is not a transcription model.', 'unknown-model');
        if (error.code === 'model-refused') return saveSphereFail(reply, 409, 'conflict', REFUSAL_MESSAGES[error.refusal ?? 'container'], 'model-refused');
        return saveSphereFail(reply, 409, 'conflict', 'The model is not installed.', 'model-not-installed');
      }
      return saveSphereRefuse(reply, error);
    }
  };

  typed.get(HUB_SAVESPHERE_AI_TRANSCRIPTION_PATH, { preHandler, schema: { response: { 200: SaveSphereTranscriptionStatus, ...ERRORS } } },
    async (_request, reply) => run(reply, async (service) => reply.code(200).send(body(await service.status()))));

  // The install is the one route that makes the Hub fetch a model (the named model host only, hash-pinned): owner plus step-up, as adding a provider or setting a key is.
  typed.post(HUB_SAVESPHERE_AI_TRANSCRIPTION_MODEL_INSTALL_PATH, { preHandler: withStepUp, schema: { body: SaveSphereTranscriptionModelRequest, response: { 200: SaveSphereTranscriptionStatus, ...ERRORS } } },
    async (request, reply) => run(reply, async (service) => reply.code(200).send(body(await service.startInstall(request.body.model, actorOf(request))))));

  typed.put(HUB_SAVESPHERE_AI_TRANSCRIPTION_SETTINGS_PATH, { preHandler, schema: { body: SaveSphereTranscriptionModelRequest, response: { 200: SaveSphereTranscriptionStatus, ...ERRORS } } },
    async (request, reply) => run(reply, async (service) => reply.code(200).send(body(await service.setModel(request.body.model, actorOf(request))))));

  // The item page's Transcript panel: the recordings' transcript state and the stored segments (the owner's own transcript, like a note body). No audit; `no-store`.
  typed.get(`${HUB_SAVESPHERE_PATH}/items/:id/transcript`, { preHandler, schema: { params: SaveSphereTranscribeParams, response: { 200: SaveSphereItemTranscripts, ...ERRORS } } },
    async (request, reply) => run(reply, async (service) => {
      if (options.itemEligible !== undefined && !options.itemEligible(request.params.id)) return saveSphereFail(reply, 404, 'not-found', 'There is no such item.', 'not-found');
      return reply.code(200).send({ recordings: await service.itemTranscripts(request.params.id) });
    }));

  typed.post(`${HUB_SAVESPHERE_PATH}/items/:id/transcribe`, { preHandler, schema: { params: SaveSphereTranscribeParams, body: SaveSphereTranscribeRequest, response: { 200: SaveSphereTranscribeResponse, ...ERRORS } } },
    async (request, reply) => run(reply, async (service) => {
      if (options.itemEligible !== undefined && !options.itemEligible(request.params.id)) return saveSphereFail(reply, 404, 'not-found', 'There is no such item.', 'not-found');
      const { attachmentId, audioUploadId } = request.body;
      if (audioUploadId !== undefined) {
        if (attachmentId === undefined) return saveSphereFail(reply, 400, 'bad-request', 'Converted audio needs the recording it was made from.', 'invalid');
        const staged = await service.stageAudio(request.params.id, attachmentId, audioUploadId, actorOf(request));
        if (staged === 'not-found') return saveSphereFail(reply, 404, 'not-found', 'There is no such recording or upload.', 'not-found');
        if (staged === 'not-wav') return saveSphereFail(reply, 400, 'bad-request', 'The converted audio must be a PCM WAV file.', 'invalid');
        if (staged === 'too-large') return saveSphereFail(reply, 400, 'bad-request', 'The converted audio is too large to transcribe.', 'limit-exceeded');
      }
      return reply.code(200).send(service.requestTranscription(request.params.id, attachmentId, actorOf(request)));
    }));
}
