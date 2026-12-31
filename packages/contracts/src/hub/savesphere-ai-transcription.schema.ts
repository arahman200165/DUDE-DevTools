import Type, { type Static } from 'typebox';
import { SAVESPHERE_AI_PIPELINE_CODES } from './savesphere-ai-processing.schema.js';
import { HUB_SAVESPHERE_AI_PATH } from './savesphere-ai-routes.schema.js';
import { HUB_SAVESPHERE_PATH, SAVESPHERE_ID_PATTERN } from './savesphere-notes.schema.js';

/**
 * The transcription routes (32-SS5, Milestone 1030, PD-254, PD-256, PD-263). They show and steer the local transcription engine (the whisper.cpp sidecar and its model files); they never carry content (a transcript, an
 * audio byte, a title, a path): counts, closed names, ids and times only.
 *
 * Credential, route by route: OWNER only (owner cookie plus CSRF in the browser, owner bearer on desktop); a device token is 403, an ingest token or anything else 401, an anonymous request 401, and none of these is in the
 * gating allowlist. A replica never reads or steers any of it. Every answer is `Cache-Control: no-store`; a Hub with no transcription service answers 409 `unavailable`.
 *
 * - `GET  /ai/transcription`                the status: whether the sidecar and the engine are present, the host class, the three models (state, size, last install error code, refusal), the chosen and default model, the task
 *                                           state, the queue, the running transcription's progress, the real-time factor, the limits and a fixed notice. Writes nothing.
 * - `POST /ai/transcription/model/install`  OWNER plus STEP-UP. `{ model }` starts the opt-in, hash-pinned download in the background and answers the status (`downloading`). 400 for an unknown name, 409 `model-refused`
 *                                           for a model this host may not run (`small.en` in a container or under 3 GiB of memory; the refusal word is in the message). Audit `savesphere.transcription-model-set`.
 * - `PUT  /ai/transcription/settings`       OWNER. `{ model }` chooses the model (one that is not installed yet is allowed: the engine stays `missing` until it is). 400 unknown name, 409 `model-refused`.
 *                                           Audit `savesphere.transcription-model-set` (`action: selected`).
 * - `POST /items/:id/transcribe`            OWNER. `{ attachmentId? }` queues the item's recordings (one, when named) for transcription at the front of the queue. A request the engine cannot honour is still 200 with the
 *                                           closed `reason`; an unknown, trashed or vault item is 404. Writes no audit (the finished transcript writes `savesphere.transcription-completed`, counts only).
 *
 * - `GET  /items/:id/transcript`            OWNER. The item's recordings with their transcript state (`none | queued | running | done | failed`), the closed failure code, the running one's chunk progress and, when done, the timestamped
 *                                           segments (the owner's own transcript, read like a note body; `no-store`). An unknown, trashed or vault item is 404. Writes no audit.
 *
 * A running transcription is stopped by the existing `POST /ai/processing/cancel` (`{ kind: 'ai.transcribe' }`); chunks already committed are kept.
 */
export const HUB_SAVESPHERE_AI_TRANSCRIPTION_PATH = `${HUB_SAVESPHERE_AI_PATH}/transcription`;
export const HUB_SAVESPHERE_AI_TRANSCRIPTION_MODEL_INSTALL_PATH = `${HUB_SAVESPHERE_AI_TRANSCRIPTION_PATH}/model/install`;
export const HUB_SAVESPHERE_AI_TRANSCRIPTION_SETTINGS_PATH = `${HUB_SAVESPHERE_AI_TRANSCRIPTION_PATH}/settings`;
export const saveSphereItemTranscribePath = (itemId: string): string => `${HUB_SAVESPHERE_PATH}/items/${encodeURIComponent(itemId)}/transcribe`;
export const saveSphereItemTranscriptPath = (itemId: string): string => `${HUB_SAVESPHERE_PATH}/items/${encodeURIComponent(itemId)}/transcript`;

/** The closed model names (the Hub's `TRANSCRIBE_MODEL_NAMES`; the contract cannot import the Hub). */
export const SAVESPHERE_TRANSCRIPTION_MODEL_NAMES = ['base.en-q5_1', 'base.en', 'small.en'] as const;
export type SaveSphereTranscriptionModelName = (typeof SAVESPHERE_TRANSCRIPTION_MODEL_NAMES)[number];
export const SAVESPHERE_TRANSCRIPTION_MODEL_STATES = ['not-installed', 'downloading', 'ready', 'corrupt'] as const;
export const SAVESPHERE_TRANSCRIPTION_MODEL_ERROR_CODES = ['download-failed', 'hash-mismatch', 'host-not-allowed', 'too-large', 'busy', 'write-failed', 'aborted'] as const;
export const SAVESPHERE_TRANSCRIPTION_MODEL_REFUSALS = ['container', 'low-memory'] as const;
export const SAVESPHERE_TRANSCRIBE_SKIP_REASONS = ['task-disabled', 'not-eligible', 'engine-missing', 'no-recording'] as const;

const strEnum = <T extends string>(values: readonly T[]) => Type.Unsafe<T>({ type: 'string', enum: [...values] });
const Count = Type.Integer({ minimum: 0 });
const ModelName = strEnum(SAVESPHERE_TRANSCRIPTION_MODEL_NAMES);
const Id = Type.String({ minLength: 1, maxLength: 64, pattern: SAVESPHERE_ID_PATTERN });
const Rtf = Type.Union([Type.Number({ minimum: 0 }), Type.Null()]);

export const SaveSphereTranscriptionModel = Type.Object(
  {
    name: ModelName,
    label: Type.String({ maxLength: 64 }),
    bytes: Count,
    state: strEnum(SAVESPHERE_TRANSCRIPTION_MODEL_STATES),
    lastError: Type.Union([strEnum(SAVESPHERE_TRANSCRIPTION_MODEL_ERROR_CODES), Type.Null()]),
    /** Null when the model may be chosen on this host; a closed word when it may not. */
    refusal: Type.Union([strEnum(SAVESPHERE_TRANSCRIPTION_MODEL_REFUSALS), Type.Null()]),
  },
  { additionalProperties: false },
);
export type SaveSphereTranscriptionModel = Static<typeof SaveSphereTranscriptionModel>;

export const SaveSphereTranscriptionStatus = Type.Object(
  {
    sidecar: strEnum(['present', 'missing'] as const),
    /** `ready` when the sidecar is present and the chosen model is installed and verified. */
    engine: strEnum(['ready', 'missing'] as const),
    hostClass: strEnum(['native', 'container'] as const),
    models: Type.Array(SaveSphereTranscriptionModel, { maxItems: 8 }),
    selectedModel: ModelName,
    defaultModel: ModelName,
    taskEnabled: Type.Boolean(),
    queue: Type.Object({ queued: Count, running: Count, failed: Count }, { additionalProperties: false }),
    current: Type.Union([
      Type.Object({ itemId: Id, attachmentId: Id, chunk: Count, chunks: Count, audioSeconds: Count, elapsedSeconds: Count }, { additionalProperties: false }),
      Type.Null(),
    ]),
    rtf: Type.Object({ last: Rtf, average: Rtf, samples: Count }, { additionalProperties: false }),
    limits: Type.Object({ maxSeconds: Count, maxBytes: Count, chunkSeconds: Count, formats: Type.Array(Type.String({ maxLength: 32 }), { maxItems: 16 }) }, { additionalProperties: false }),
    notice: Type.String({ maxLength: 800 }),
  },
  { additionalProperties: false },
);
export type SaveSphereTranscriptionStatus = Static<typeof SaveSphereTranscriptionStatus>;

export const SaveSphereTranscriptionModelRequest = Type.Object({ model: ModelName }, { additionalProperties: false });
export type SaveSphereTranscriptionModelRequest = Static<typeof SaveSphereTranscriptionModelRequest>;

export const SaveSphereTranscribeParams = Type.Object({ id: Id }, { additionalProperties: false });
export type SaveSphereTranscribeParams = Static<typeof SaveSphereTranscribeParams>;

/**
 * `audioUploadId` (32-SS6, Milestone 1091) is a completed owner upload of a WAV the client decoded from the named recording, for a format the Hub cannot read (M4A, Opus). It needs `attachmentId`; the transcript belongs to
 * that recording and its moments are the recording's own.
 */
export const SaveSphereTranscribeRequest = Type.Object({ attachmentId: Type.Optional(Id), audioUploadId: Type.Optional(Id) }, { additionalProperties: false });
export type SaveSphereTranscribeRequest = Static<typeof SaveSphereTranscribeRequest>;

export const SaveSphereTranscribeResponse = Type.Union([
  Type.Object({ state: Type.Literal('queued'), queued: Count, alreadyQueued: Count }, { additionalProperties: false }),
  Type.Object({ state: Type.Literal('skipped'), reason: strEnum(SAVESPHERE_TRANSCRIBE_SKIP_REASONS) }, { additionalProperties: false }),
]);
export type SaveSphereTranscribeResponse = Static<typeof SaveSphereTranscribeResponse>;

export const SAVESPHERE_RECORDING_TRANSCRIPT_STATES = ['none', 'queued', 'running', 'done', 'failed'] as const;
export const SAVESPHERE_TRANSCRIPT_MAX_SEGMENTS = 20_000;

export const SaveSphereTranscriptSegment = Type.Object(
  {
    startMs: Count,
    endMs: Count,
    text: Type.String({ maxLength: 20_000 }),
    flag: Type.Optional(strEnum(['repetition-flagged'] as const)),
  },
  { additionalProperties: false },
);
export type SaveSphereTranscriptSegment = Static<typeof SaveSphereTranscriptSegment>;

export const SaveSphereRecordingTranscript = Type.Object(
  {
    attachmentId: Id,
    name: Type.String({ maxLength: 512 }),
    mediaType: Type.String({ maxLength: 255 }),
    size: Count,
    state: strEnum(SAVESPHERE_RECORDING_TRANSCRIPT_STATES),
    /** The closed code of a `failed` recording (`needs-audio-extraction`, `too-large`, `sidecar-missing`, `timeout`, `cancelled`, ...). */
    code: Type.Union([strEnum(SAVESPHERE_AI_PIPELINE_CODES), Type.Null()]),
    progress: Type.Union([Type.Object({ chunk: Count, chunks: Count, audioSeconds: Count, elapsedSeconds: Count }, { additionalProperties: false }), Type.Null()]),
    transcript: Type.Union([
      Type.Object({ model: Type.String({ maxLength: 64 }), durationMs: Count, flags: Type.Array(strEnum(['repetition-flagged'] as const), { maxItems: 2 }), segments: Type.Array(SaveSphereTranscriptSegment, { maxItems: SAVESPHERE_TRANSCRIPT_MAX_SEGMENTS }) }, { additionalProperties: false }),
      Type.Null(),
    ]),
  },
  { additionalProperties: false },
);
export type SaveSphereRecordingTranscript = Static<typeof SaveSphereRecordingTranscript>;

export const SaveSphereItemTranscripts = Type.Object({ recordings: Type.Array(SaveSphereRecordingTranscript, { maxItems: 200 }) }, { additionalProperties: false });
export type SaveSphereItemTranscripts = Static<typeof SaveSphereItemTranscripts>;
