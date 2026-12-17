import { describe, expect, it } from 'vitest';
import type { TSchema } from 'typebox';
import { Value } from 'typebox/value';
import {
  HUB_SAVESPHERE_AI_PROCESSING_CANCEL_PATH, HUB_SAVESPHERE_AI_PROCESSING_PATH, HUB_SAVESPHERE_AI_PROCESSING_PAUSE_PATH, HUB_SAVESPHERE_AI_PROCESSING_RESUME_PATH, SAVESPHERE_AI_JOB_KINDS,
  SaveSphereAiCancelRequest, SaveSphereAiProcessingStatus, SaveSphereDerivedArtifact, SaveSphereItemDerivedResponse, saveSphereItemDerivedPath,
} from './savesphere-ai-processing.schema.js';

const ok = (schema: TSchema, value: unknown): boolean => Value.Check(schema, value);

describe('SaveSphere AI processing contract (Milestone 1027)', () => {
  it('builds the paths and closes the kind list', () => {
    expect(HUB_SAVESPHERE_AI_PROCESSING_PATH).toBe('/api/v1/savesphere/ai/processing');
    expect(HUB_SAVESPHERE_AI_PROCESSING_PAUSE_PATH).toBe('/api/v1/savesphere/ai/processing/pause');
    expect(HUB_SAVESPHERE_AI_PROCESSING_RESUME_PATH).toBe('/api/v1/savesphere/ai/processing/resume');
    expect(HUB_SAVESPHERE_AI_PROCESSING_CANCEL_PATH).toBe('/api/v1/savesphere/ai/processing/cancel');
    expect(saveSphereItemDerivedPath('a b')).toBe('/api/v1/savesphere/items/a%20b/derived');
    expect([...SAVESPHERE_AI_JOB_KINDS]).toEqual(['ai.embed', 'ai.transcribe', 'ai.organize', 'ai.summarize', 'ai.recognize-cloud', 'ai.resurface-rank']);
  });

  it('accepts a status and rejects an unknown kind, error code or extra field', () => {
    const kind = {
      kind: 'ai.embed', task: 'embeddings', taskState: 'enabled', engine: 'missing', processor: 'embed.none@0', concurrency: 1, queued: 0, running: 0, failed: 0,
      lastError: { code: 'engine-missing', at: '2026-12-17T10:00:00.000Z' }, backfill: null,
    };
    const status = { paused: false, hubBusy: false, queued: 0, alarm: { threshold: 1000, active: false }, kinds: [kind], provenance: [{ kind: 'summary', processor: 'summarize.chat', version: '1', ok: 2, failed: 0 }] };
    expect(ok(SaveSphereAiProcessingStatus, status)).toBe(true);
    expect(ok(SaveSphereAiProcessingStatus, { ...status, kinds: [{ ...kind, kind: 'ai.run-anything' }] })).toBe(false);
    expect(ok(SaveSphereAiProcessingStatus, { ...status, kinds: [{ ...kind, lastError: { code: 'a prompt', at: 'x' } }] })).toBe(false);
    expect(ok(SaveSphereAiProcessingStatus, { ...status, extra: 1 })).toBe(false);
    expect(ok(SaveSphereAiCancelRequest, { kind: 'ai.summarize' })).toBe(true);
    expect(ok(SaveSphereAiCancelRequest, { kind: 'jobs.purge' })).toBe(false);
  });

  it('a derived artifact carries provenance and no content field', () => {
    const artifact = { id: 'a1', kind: 'summary', state: 'ok', processor: 'summarize.chat', version: '1', provider: 'local', model: 'm', at: '2026-12-17T10:00:00.000Z', error: null, blockId: null };
    expect(ok(SaveSphereDerivedArtifact, artifact)).toBe(true);
    expect(ok(SaveSphereDerivedArtifact, { ...artifact, content: 'text' })).toBe(false);
    expect(ok(SaveSphereDerivedArtifact, { ...artifact, kind: 'ocr' })).toBe(false);
    expect(ok(SaveSphereItemDerivedResponse, { artifacts: [artifact] })).toBe(true);
  });
});
