import Type, { type Static } from 'typebox';
import { HUB_SAVESPHERE_AI_PATH, SAVESPHERE_AI_TASKS } from './savesphere-ai-routes.schema.js';
import { HUB_SAVESPHERE_PATH } from './savesphere-notes.schema.js';

/**
 * The AI processing status and control routes and the per-item derived-data list (32-SS5, Milestone 1027, PD-254, PD-263, PD-264). They show and steer the pipeline behind the six `ai.*` queue kinds; they never
 * carry content (a note's text, a prompt, a model answer, a transcript, an embedding or a proposal): counts, closed names, ids and times only.
 *
 * Credential, route by route: OWNER only (owner cookie plus CSRF in the browser, owner bearer on desktop); a device token is 403, an ingest token or anything else 401, an anonymous request 401, and none of these is in the
 * gating allowlist. A replica never reads or steers any of it (`proposal`, `thread` and `embedding` artifacts are Hub-only; only the TEXT of a `transcript` and a `summary` reaches a replica, as derived passages).
 * Audit: pause and resume are the AI settings change (`savesphere.settings-changed`, `setting: 'ai'`), and a cancel is the same event with `changed: 'queue-cancel'`; the reads write nothing.
 *
 * - `GET  /ai/processing`          the status: per kind the queue depth (queued, running, failed), the task state (`enabled`, `disabled`, `paused`), whether an engine is installed, the last error (a closed code and its time),
 *                                  the backfill progress, and a provenance summary (artifacts by kind, processor and version).
 * - `POST /ai/processing/pause`    sets the global pause: AI jobs stay queued and are not claimed.
 * - `POST /ai/processing/resume`   clears it.
 * - `POST /ai/processing/cancel`   `{ kind }` removes the QUEUED jobs of that kind (a running job finishes or times out); answers how many.
 * - `GET  /items/:id/derived`      the AI artifacts of an item with their provenance (processor, version, provider, model, time); never their content.
 */

export const HUB_SAVESPHERE_AI_PROCESSING_PATH = `${HUB_SAVESPHERE_AI_PATH}/processing`;
export const HUB_SAVESPHERE_AI_PROCESSING_PAUSE_PATH = `${HUB_SAVESPHERE_AI_PROCESSING_PATH}/pause`;
export const HUB_SAVESPHERE_AI_PROCESSING_RESUME_PATH = `${HUB_SAVESPHERE_AI_PROCESSING_PATH}/resume`;
export const HUB_SAVESPHERE_AI_PROCESSING_CANCEL_PATH = `${HUB_SAVESPHERE_AI_PROCESSING_PATH}/cancel`;
export const saveSphereItemDerivedPath = (itemId: string): string => `${HUB_SAVESPHERE_PATH}/items/${encodeURIComponent(itemId)}/derived`;

/** The closed AI queue kinds (the same names as `AI_JOB_KINDS` of the Hub; a Hub spec holds the two equal). */
export const SAVESPHERE_AI_JOB_KINDS = ['ai.embed', 'ai.transcribe', 'ai.organize', 'ai.summarize', 'ai.recognize-cloud', 'ai.resurface-rank'] as const;
export type SaveSphereAiJobKind = (typeof SAVESPHERE_AI_JOB_KINDS)[number];
/** The closed derived-artifact kinds of the pipeline. */
export const SAVESPHERE_AI_ARTIFACT_KINDS = ['embedding', 'transcript', 'summary', 'proposal', 'thread'] as const;
/** The closed failure codes a job reports (the broker's codes and the pipeline's own). */
export const SAVESPHERE_AI_PIPELINE_CODES = [
  'no-provider', 'task-disabled', 'vault', 'never-cloud', 'spend-cap', 'circuit-open', 'timeout', 'provider-error', 'provider-refused', 'invalid-response', 'unsupported-slot', 'input-too-large', 'aborted',
  'engine-missing', 'not-found', 'malformed-job', 'model-not-installed',
  // Milestone 1030 (transcription): the sidecar executable is absent, the file is not a format the sidecar reads, the recording is over the length or size cap, the running transcription was cancelled.
  'sidecar-missing', 'needs-audio-extraction', 'too-large', 'cancelled',
] as const;

const strEnum = <T extends string>(values: readonly T[]) => Type.Unsafe<T>({ type: 'string', enum: [...values] });
const Kind = strEnum(SAVESPHERE_AI_JOB_KINDS);
const Count = Type.Integer({ minimum: 0 });
const Time = Type.String({ maxLength: 40 });

export const SaveSphereAiKindStatus = Type.Object(
  {
    kind: Kind,
    task: strEnum(SAVESPHERE_AI_TASKS),
    taskState: strEnum(['enabled', 'disabled', 'paused'] as const),
    /** `missing` while the kind's engine is not installed (the job would fail closed with `engine-missing`); the triggers and the backfill queue nothing for it. */
    engine: strEnum(['ready', 'missing'] as const),
    processor: Type.Union([Type.String({ maxLength: 97 }), Type.Null()]),
    concurrency: Type.Integer({ minimum: 1, maximum: 8 }),
    queued: Count,
    running: Count,
    failed: Count,
    lastError: Type.Union([Type.Object({ code: strEnum(SAVESPHERE_AI_PIPELINE_CODES), at: Time }, { additionalProperties: false }), Type.Null()]),
    /**
     * `ai.recognize-cloud` only (Milestone 1031): pages whose latest job ended `refused` by the page cap, the spend cap or the broker (the job is final and not retried; the owner raises the cap and asks again), with the closed code of
     * the most recent one. Absent for every other kind.
     */
    refused: Type.Optional(Type.Union([Type.Object({ count: Count, code: strEnum(['no-provider', 'page-cap', 'unsupported-kind', 'spend-cap'] as const), at: Time }, { additionalProperties: false }), Type.Null()])),
    backfill: Type.Union([
      Type.Object({ state: strEnum(['idle', 'running', 'done', 'failed'] as const), scanned: Count, queued: Count, startedAt: Type.Union([Time, Type.Null()]), completedAt: Type.Union([Time, Type.Null()]) }, { additionalProperties: false }),
      Type.Null(),
    ]),
  },
  { additionalProperties: false },
);
export type SaveSphereAiKindStatus = Static<typeof SaveSphereAiKindStatus>;

export const SaveSphereAiProcessingStatus = Type.Object(
  {
    paused: Type.Boolean(),
    hubBusy: Type.Boolean(),
    queued: Count,
    alarm: Type.Object({ threshold: Count, active: Type.Boolean() }, { additionalProperties: false }),
    kinds: Type.Array(SaveSphereAiKindStatus, { maxItems: 6 }),
    provenance: Type.Array(Type.Object({ kind: Type.String({ maxLength: 32 }), processor: Type.String({ maxLength: 64 }), version: Type.String({ maxLength: 32 }), ok: Count, failed: Count }, { additionalProperties: false }), { maxItems: 200 }),
  },
  { additionalProperties: false },
);
export type SaveSphereAiProcessingStatus = Static<typeof SaveSphereAiProcessingStatus>;

export const SaveSphereAiPauseResponse = Type.Object({ paused: Type.Boolean() }, { additionalProperties: false });
export type SaveSphereAiPauseResponse = Static<typeof SaveSphereAiPauseResponse>;
export const SaveSphereAiCancelRequest = Type.Object({ kind: Kind }, { additionalProperties: false });
export type SaveSphereAiCancelRequest = Static<typeof SaveSphereAiCancelRequest>;
export const SaveSphereAiCancelResponse = Type.Object({ cancelled: Count }, { additionalProperties: false });
export type SaveSphereAiCancelResponse = Static<typeof SaveSphereAiCancelResponse>;

export const SaveSphereItemDerivedParams = Type.Object({ id: Type.String({ minLength: 1, maxLength: 64, pattern: '^[A-Za-z0-9_-]+$' }) }, { additionalProperties: false });
export type SaveSphereItemDerivedParams = Static<typeof SaveSphereItemDerivedParams>;

/** One AI artifact of an item with its provenance. No content, ever; `blockId` names the block an `embedding` pointer is for. */
export const SaveSphereDerivedArtifact = Type.Object(
  {
    id: Type.String({ maxLength: 64 }),
    kind: strEnum(SAVESPHERE_AI_ARTIFACT_KINDS),
    state: strEnum(['ok', 'failed'] as const),
    processor: Type.String({ maxLength: 64 }),
    version: Type.String({ maxLength: 32 }),
    provider: Type.String({ maxLength: 64 }),
    model: Type.String({ maxLength: 128 }),
    at: Time,
    error: Type.Union([Type.String({ maxLength: 64 }), Type.Null()]),
    blockId: Type.Union([Type.String({ maxLength: 64 }), Type.Null()]),
  },
  { additionalProperties: false },
);
export type SaveSphereDerivedArtifact = Static<typeof SaveSphereDerivedArtifact>;
export const SaveSphereItemDerivedResponse = Type.Object({ artifacts: Type.Array(SaveSphereDerivedArtifact, { maxItems: 500 }) }, { additionalProperties: false });
export type SaveSphereItemDerivedResponse = Static<typeof SaveSphereItemDerivedResponse>;
