import { describe, expect, it } from 'vitest';
import type { TSchema } from 'typebox';
import { Value } from 'typebox/value';
import {
  HUB_SAVESPHERE_AI_EMBEDDINGS_DRIFT_PATH, HUB_SAVESPHERE_AI_EMBEDDINGS_PATH, HUB_SAVESPHERE_AI_EMBEDDINGS_REBUILD_PATH, HUB_SAVESPHERE_AI_EMBEDDINGS_REBUILD_PREVIEW_PATH,
  SAVESPHERE_EMBEDDINGS_REBUILD_ACTION, SAVESPHERE_EMBEDDINGS_REBUILD_CONSEQUENCE_CLASS, SAVESPHERE_EMBEDDINGS_UNAVAILABLE_CODES,
  HUB_SAVESPHERE_AI_EMBEDDINGS_MODEL_INSTALL_PATH, HUB_SAVESPHERE_AI_EMBEDDINGS_MODEL_PATH, SAVESPHERE_EMBEDDING_MODEL_ERROR_CODES, SaveSphereEmbeddingModelStatus,
  SaveSphereEmbeddingsDriftReport, SaveSphereEmbeddingsDriftRequest, SaveSphereEmbeddingsRebuildPreview, SaveSphereEmbeddingsRebuildRequest, SaveSphereEmbeddingsRebuildResponse, SaveSphereEmbeddingsStatus,
} from './savesphere-ai-embeddings.schema.js';
import { HUB_AUDIT_EVENTS } from './audit.js';

const ok = (schema: TSchema, value: unknown): boolean => Value.Check(schema, value);
const token = 'a'.repeat(43);

describe('SaveSphere embeddings contract (Milestone 1028)', () => {
  it('builds the paths, the action and the consequence classes, and closes the unavailable codes', () => {
    expect(HUB_SAVESPHERE_AI_EMBEDDINGS_PATH).toBe('/api/v1/savesphere/ai/embeddings');
    expect(HUB_SAVESPHERE_AI_EMBEDDINGS_DRIFT_PATH).toBe('/api/v1/savesphere/ai/embeddings/drift-check');
    expect(HUB_SAVESPHERE_AI_EMBEDDINGS_REBUILD_PREVIEW_PATH).toBe('/api/v1/savesphere/ai/embeddings/rebuild/preview');
    expect(HUB_SAVESPHERE_AI_EMBEDDINGS_REBUILD_PATH).toBe('/api/v1/savesphere/ai/embeddings/rebuild');
    expect(SAVESPHERE_EMBEDDINGS_REBUILD_ACTION).toBe('savesphere.embeddings-rebuild');
    expect([...SAVESPHERE_EMBEDDINGS_REBUILD_CONSEQUENCE_CLASS]).toEqual(['database-write', 'filesystem-write']);
    expect([...SAVESPHERE_EMBEDDINGS_UNAVAILABLE_CODES]).toEqual(['unsupported-platform', 'library-missing', 'hash-mismatch', 'load-failed']);
    expect(HUB_AUDIT_EVENTS).toEqual(expect.arrayContaining(['savesphere.embedding-model-set', 'savesphere.embeddings-rebuilt']));
  });

  it('accepts a status and rejects an unknown code, quantization or extra field (never a path or content)', () => {
    const status = {
      available: true, unavailableCode: null, initialized: true, model: { modelId: 'bge-small-en-v1.5', dimension: 384, quantization: 'int8' }, quantization: 'int8', quantizationSetting: 'int8',
      vectors: 4, vectorItems: 2, passages: 5, drift: { checkedAt: '2026-12-17T10:00:00.000Z', missing: 1, stale: 0, orphaned: 0, itemsToEmbed: 1, modelMismatch: false }, engine: 'missing',
      backfill: { state: 'idle', scanned: 0, queued: 0, startedAt: null, completedAt: null }, queuedJobs: 0, rebuiltAt: null,
    };
    expect(ok(SaveSphereEmbeddingsStatus, status)).toBe(true);
    expect(ok(SaveSphereEmbeddingsStatus, { ...status, available: false, unavailableCode: 'library-missing', model: null, backfill: null, drift: null })).toBe(true);
    expect(ok(SaveSphereEmbeddingsStatus, { ...status, unavailableCode: 'vec0.so not found at /opt/x' })).toBe(false);
    expect(ok(SaveSphereEmbeddingsStatus, { ...status, quantization: 'int4' })).toBe(false);
    expect(ok(SaveSphereEmbeddingsStatus, { ...status, path: '/data/vectors.db' })).toBe(false);
    expect(ok(SaveSphereEmbeddingsStatus, { ...status, model: { ...status.model, dimension: 0 } })).toBe(false);
  });

  it('validates the drift request and report', () => {
    expect(ok(SaveSphereEmbeddingsDriftRequest, {})).toBe(true);
    expect(ok(SaveSphereEmbeddingsDriftRequest, { repair: true })).toBe(true);
    expect(ok(SaveSphereEmbeddingsDriftRequest, { repair: 'yes' })).toBe(false);
    expect(ok(SaveSphereEmbeddingsDriftRequest, { repair: true, extra: 1 })).toBe(false);
    const report = { checkedAt: 't', comparable: true, items: 1, passages: 2, vectors: 2, missing: 0, stale: 0, orphaned: 0, itemsToEmbed: 0, modelMismatch: false };
    expect(ok(SaveSphereEmbeddingsDriftReport, report)).toBe(true);
    expect(ok(SaveSphereEmbeddingsDriftReport, { ...report, repair: { enqueuedItems: 1, skippedItems: 0, orphansDeleted: 2 } })).toBe(true);
    expect(ok(SaveSphereEmbeddingsDriftReport, { ...report, missing: -1 })).toBe(false);
    expect(ok(SaveSphereEmbeddingsDriftReport, { ...report, itemIds: ['a'] })).toBe(false);
  });

  it('validates the two rebuild steps', () => {
    const preview = { confirmToken: token, expiresAt: 't', consequenceClass: ['database-write', 'filesystem-write'], summary: { action: SAVESPHERE_EMBEDDINGS_REBUILD_ACTION, vectors: 1, vectorItems: 1, passages: 1, modelId: null, engine: 'ready' } };
    expect(ok(SaveSphereEmbeddingsRebuildPreview, preview)).toBe(true);
    expect(ok(SaveSphereEmbeddingsRebuildPreview, { ...preview, confirmToken: 'short' })).toBe(false);
    expect(ok(SaveSphereEmbeddingsRebuildRequest, { confirmToken: token })).toBe(true);
    expect(ok(SaveSphereEmbeddingsRebuildRequest, {})).toBe(false);
    expect(ok(SaveSphereEmbeddingsRebuildRequest, { confirmToken: token, extra: 1 })).toBe(false);
    expect(ok(SaveSphereEmbeddingsRebuildRequest, { confirmToken: `${'a'.repeat(42)}!` })).toBe(false);
    expect(ok(SaveSphereEmbeddingsRebuildResponse, { discardedVectors: 3, passages: 5, engine: 'missing', queued: 0 })).toBe(true);
    expect(ok(SaveSphereEmbeddingsRebuildResponse, { discardedVectors: 3, passages: 5, engine: 'idle', queued: 0 })).toBe(false);
  });

  it('builds the model paths and accepts a model status but never a path, a URL or an unknown error code (Milestone 1028)', () => {
    expect(HUB_SAVESPHERE_AI_EMBEDDINGS_MODEL_PATH).toBe('/api/v1/savesphere/ai/embeddings/model');
    expect(HUB_SAVESPHERE_AI_EMBEDDINGS_MODEL_INSTALL_PATH).toBe('/api/v1/savesphere/ai/embeddings/model/install');
    expect([...SAVESPHERE_EMBEDDING_MODEL_ERROR_CODES]).toEqual(['download-failed', 'hash-mismatch', 'host-not-allowed', 'too-large', 'busy', 'write-failed', 'aborted']);
    const model = { state: 'ready', modelId: 'bge-small-en-v1.5-onnx-int8-6c9c6101', totalBytes: 34725822, files: [{ name: 'tokenizer.json', present: true, verified: true, bytes: 711396 }], lastError: null, runtime: 'present', vectors: 'available', engine: 'ready', notice: 'Local.' };
    expect(ok(SaveSphereEmbeddingModelStatus, model)).toBe(true);
    expect(ok(SaveSphereEmbeddingModelStatus, { ...model, lastError: 'hash-mismatch', state: 'corrupt' })).toBe(true);
    expect(ok(SaveSphereEmbeddingModelStatus, { ...model, lastError: 'ENOENT /data/models' })).toBe(false);
    expect(ok(SaveSphereEmbeddingModelStatus, { ...model, state: 'half' })).toBe(false);
    expect(ok(SaveSphereEmbeddingModelStatus, { ...model, path: '/data/models/embeddings' })).toBe(false);
    expect(ok(SaveSphereEmbeddingModelStatus, { ...model, url: 'https://huggingface.co/x' })).toBe(false);
  });
});
