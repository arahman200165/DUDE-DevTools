import Type, { type Static } from 'typebox';
import { HUB_SAVESPHERE_AI_PATH } from './savesphere-ai-routes.schema.js';

/**
 * The embeddings status, drift-check and rebuild routes (32-SS5, Milestone 1028, PD-255, PD-263). They show and steer the vector component (`data/vectors.db`, the derived embedding store); they never carry content (a
 * passage, a title, a vector): counts, closed names and times only.
 *
 * Credential, route by route: OWNER only (owner cookie plus CSRF in the browser, owner bearer on desktop); a device token is 403, an ingest token or anything else 401, an anonymous request 401, and none of these is in the
 * gating allowlist. A replica never reads or steers any of it (vectors are Hub-only and never in a backup, export or replica).
 *
 * - `GET  /ai/embeddings`                   the status: availability (a closed code), the model, the counts, the last drift summary, the `ai.embed` backfill and the engine state. Writes nothing.
 * - `POST /ai/embeddings/drift-check`       `{ repair? }` compares `vectors.db` with the passage table and answers the counts. With `repair: true` it enqueues `ai.embed` for missing and stale items and deletes orphans
 *                                           (audit `savesphere.embeddings-rebuilt`, scope `repair`, counts only); without it nothing is written.
 * - `POST /ai/embeddings/rebuild/preview`   the first step: nothing changes and nothing is audited; answers a single-use 60-second token bound to the session, the action and the digest of what a rebuild would discard.
 * - `POST /ai/embeddings/rebuild`           the second step `{ confirmToken }`: re-plans, spends the token, discards every vector (the model meta is kept), forgets the embedding pointers and the backfill cursors, and starts the
 *                                           backfill. A plan that moved since the preview is 409 `stale-plan`; a Hub with no vector library is 409 `unavailable`. Audit `savesphere.embeddings-rebuilt` (scope `rebuild`).
 *
 * - `GET  /ai/embeddings/model`             the local embedding model's state (`not-installed`, `downloading`, `ready`, `corrupt`), the pinned files with their sizes and verdicts, the closed code of the last failed install, whether the
 *                                           ONNX runtime and the vector library are present, whether the engine is `ready`, and a fixed notice. Writes nothing; no path, URL or content.
 * - `POST /ai/embeddings/model/install`     OWNER plus STEP-UP. Starts the opt-in download of the two pinned files (the int8 ONNX model, 34.0 MB, and its tokenizer, 0.7 MB) in the background and answers the status at once
 *                                           (`downloading`); a model that is already `ready` is answered as is. The only host the Hub reaches for it is the named model repository and its CDN (`AI_MODEL_DOWNLOAD_HOSTS`), only during this
 *                                           install, and every byte is checked against a pinned SHA-256. Audit `savesphere.embedding-model-set` (`action: installed`) once the files verified.
 *
 * The model change event `savesphere.embedding-model-set` is also written by the Hub when the embedding model it is configured with differs from the one in the store (which resets the store).
 */
export const HUB_SAVESPHERE_AI_EMBEDDINGS_PATH = `${HUB_SAVESPHERE_AI_PATH}/embeddings`;
export const HUB_SAVESPHERE_AI_EMBEDDINGS_DRIFT_PATH = `${HUB_SAVESPHERE_AI_EMBEDDINGS_PATH}/drift-check`;
export const HUB_SAVESPHERE_AI_EMBEDDINGS_REBUILD_PREVIEW_PATH = `${HUB_SAVESPHERE_AI_EMBEDDINGS_PATH}/rebuild/preview`;
export const HUB_SAVESPHERE_AI_EMBEDDINGS_REBUILD_PATH = `${HUB_SAVESPHERE_AI_EMBEDDINGS_PATH}/rebuild`;
export const HUB_SAVESPHERE_AI_EMBEDDINGS_MODEL_PATH = `${HUB_SAVESPHERE_AI_EMBEDDINGS_PATH}/model`;
export const HUB_SAVESPHERE_AI_EMBEDDINGS_MODEL_INSTALL_PATH = `${HUB_SAVESPHERE_AI_EMBEDDINGS_MODEL_PATH}/install`;

/** The confirmation action and consequence class of the rebuild (the vocabulary of `@dude-devtools/domain` `ConsequenceClass`): it deletes derived data and costs hours of CPU to make again. */
export const SAVESPHERE_EMBEDDINGS_REBUILD_ACTION = 'savesphere.embeddings-rebuild';
export const SAVESPHERE_EMBEDDINGS_REBUILD_CONSEQUENCE_CLASS = ['database-write', 'filesystem-write'] as const;

export const SAVESPHERE_EMBEDDINGS_UNAVAILABLE_CODES = ['unsupported-platform', 'library-missing', 'hash-mismatch', 'load-failed'] as const;
export const SAVESPHERE_EMBEDDINGS_QUANTIZATIONS = ['int8', 'float32'] as const;

const strEnum = <T extends string>(values: readonly T[]) => Type.Unsafe<T>({ type: 'string', enum: [...values] });
const Count = Type.Integer({ minimum: 0 });
const Time = Type.String({ maxLength: 40 });
const Quantization = strEnum(SAVESPHERE_EMBEDDINGS_QUANTIZATIONS);
const Engine = strEnum(['ready', 'missing'] as const);

export const SaveSphereEmbeddingsStatus = Type.Object(
  {
    available: Type.Boolean(),
    unavailableCode: Type.Union([strEnum(SAVESPHERE_EMBEDDINGS_UNAVAILABLE_CODES), Type.Null()]),
    initialized: Type.Boolean(),
    model: Type.Union([Type.Object({ modelId: Type.String({ maxLength: 128 }), dimension: Type.Integer({ minimum: 1, maximum: 4096 }), quantization: Quantization }, { additionalProperties: false }), Type.Null()]),
    /** The quantization actually stored (always `int8` in this build). */
    quantization: Quantization,
    /** The owner's setting (`savesphere.ai.embeddings:quantization`); `float32` is recorded but not built. */
    quantizationSetting: Quantization,
    vectors: Count,
    vectorItems: Count,
    passages: Count,
    drift: Type.Union([
      Type.Object({ checkedAt: Time, missing: Count, stale: Count, orphaned: Count, itemsToEmbed: Count, modelMismatch: Type.Boolean() }, { additionalProperties: false }),
      Type.Null(),
    ]),
    engine: Engine,
    backfill: Type.Union([
      Type.Object({ state: strEnum(['idle', 'running', 'done', 'failed'] as const), scanned: Count, queued: Count, startedAt: Type.Union([Time, Type.Null()]), completedAt: Type.Union([Time, Type.Null()]) }, { additionalProperties: false }),
      Type.Null(),
    ]),
    queuedJobs: Count,
    rebuiltAt: Type.Union([Time, Type.Null()]),
  },
  { additionalProperties: false },
);
export type SaveSphereEmbeddingsStatus = Static<typeof SaveSphereEmbeddingsStatus>;

export const SaveSphereEmbeddingsDriftRequest = Type.Object({ repair: Type.Optional(Type.Boolean()) }, { additionalProperties: false });
export type SaveSphereEmbeddingsDriftRequest = Static<typeof SaveSphereEmbeddingsDriftRequest>;

export const SaveSphereEmbeddingsDriftReport = Type.Object(
  {
    checkedAt: Time,
    /** False when the store is unavailable or empty: there was nothing to compare. */
    comparable: Type.Boolean(),
    items: Count,
    passages: Count,
    vectors: Count,
    missing: Count,
    stale: Count,
    orphaned: Count,
    itemsToEmbed: Count,
    modelMismatch: Type.Boolean(),
    repair: Type.Optional(Type.Object({ enqueuedItems: Count, skippedItems: Count, orphansDeleted: Count }, { additionalProperties: false })),
  },
  { additionalProperties: false },
);
export type SaveSphereEmbeddingsDriftReport = Static<typeof SaveSphereEmbeddingsDriftReport>;

const Token = Type.String({ minLength: 43, maxLength: 43, pattern: '^[A-Za-z0-9_-]{43}$' });

export const SaveSphereEmbeddingsRebuildPreview = Type.Object(
  {
    confirmToken: Token,
    expiresAt: Time,
    consequenceClass: Type.Array(Type.String()),
    summary: Type.Object(
      { action: Type.String(), vectors: Count, vectorItems: Count, passages: Count, modelId: Type.Union([Type.String({ maxLength: 128 }), Type.Null()]), engine: Engine },
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
);
export type SaveSphereEmbeddingsRebuildPreview = Static<typeof SaveSphereEmbeddingsRebuildPreview>;

export const SaveSphereEmbeddingsRebuildRequest = Type.Object({ confirmToken: Token }, { additionalProperties: false });
export type SaveSphereEmbeddingsRebuildRequest = Static<typeof SaveSphereEmbeddingsRebuildRequest>;

export const SaveSphereEmbeddingsRebuildResponse = Type.Object({ discardedVectors: Count, passages: Count, engine: Engine, queued: Count }, { additionalProperties: false });
export type SaveSphereEmbeddingsRebuildResponse = Static<typeof SaveSphereEmbeddingsRebuildResponse>;

export const SAVESPHERE_EMBEDDING_MODEL_STATES = ['not-installed', 'downloading', 'ready', 'corrupt'] as const;
export const SAVESPHERE_EMBEDDING_MODEL_ERROR_CODES = ['download-failed', 'hash-mismatch', 'host-not-allowed', 'too-large', 'busy', 'write-failed', 'aborted'] as const;

export const SaveSphereEmbeddingModelStatus = Type.Object(
  {
    state: strEnum(SAVESPHERE_EMBEDDING_MODEL_STATES),
    modelId: Type.String({ maxLength: 128 }),
    /** Bytes the install downloads in total (both pinned files). */
    totalBytes: Count,
    files: Type.Array(Type.Object({ name: Type.String({ maxLength: 64 }), present: Type.Boolean(), verified: Type.Boolean(), bytes: Count }, { additionalProperties: false }), { maxItems: 8 }),
    lastError: Type.Union([strEnum(SAVESPHERE_EMBEDDING_MODEL_ERROR_CODES), Type.Null()]),
    runtime: strEnum(['present', 'missing'] as const),
    vectors: strEnum(['available', 'unavailable'] as const),
    engine: Engine,
    notice: Type.String({ maxLength: 500 }),
  },
  { additionalProperties: false },
);
export type SaveSphereEmbeddingModelStatus = Static<typeof SaveSphereEmbeddingModelStatus>;
