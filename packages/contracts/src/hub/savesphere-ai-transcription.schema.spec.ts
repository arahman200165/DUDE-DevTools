import { describe, expect, it } from 'vitest';
import type { TSchema } from 'typebox';
import { Value } from 'typebox/value';
import {
  HUB_SAVESPHERE_AI_TRANSCRIPTION_MODEL_INSTALL_PATH, HUB_SAVESPHERE_AI_TRANSCRIPTION_PATH, HUB_SAVESPHERE_AI_TRANSCRIPTION_SETTINGS_PATH, SAVESPHERE_TRANSCRIBE_SKIP_REASONS,
  SAVESPHERE_TRANSCRIPTION_MODEL_ERROR_CODES, SAVESPHERE_TRANSCRIPTION_MODEL_NAMES, SaveSphereTranscribeParams, SaveSphereTranscribeRequest, SaveSphereTranscribeResponse,
  SaveSphereTranscriptionModelRequest, SaveSphereTranscriptionStatus, saveSphereItemTranscribePath, saveSphereItemTranscriptPath, SaveSphereItemTranscripts, SAVESPHERE_TRANSCRIPT_MAX_SEGMENTS,
} from './savesphere-ai-transcription.schema.js';
import { SAVESPHERE_AI_PIPELINE_CODES } from './savesphere-ai-processing.schema.js';
import { SAVESPHERE_ERROR_REASONS } from './savesphere-notes.schema.js';
import { HUB_AUDIT_EVENTS } from './audit.js';

const ok = (schema: TSchema, value: unknown): boolean => Value.Check(schema, value);

const status = {
  sidecar: 'present', engine: 'ready', hostClass: 'native',
  models: [{ name: 'base.en', label: 'Base', bytes: 147964211, state: 'ready', lastError: null, refusal: null }, { name: 'small.en', label: 'Small', bytes: 1, state: 'corrupt', lastError: 'hash-mismatch', refusal: 'low-memory' }],
  selectedModel: 'base.en', defaultModel: 'base.en', taskEnabled: true, queue: { queued: 0, running: 1, failed: 0 },
  current: { itemId: 'i1', attachmentId: 'a1', chunk: 1, chunks: 4, audioSeconds: 300, elapsedSeconds: 12 }, rtf: { last: 0.3, average: null, samples: 1 },
  limits: { maxSeconds: 14400, maxBytes: 209715200, chunkSeconds: 300, formats: ['wav', 'mp3'] }, notice: 'n',
};

describe('SaveSphere transcription contract (Milestone 1030)', () => {
  it('builds the paths and closes the model names, install error codes and skip reasons', () => {
    expect(HUB_SAVESPHERE_AI_TRANSCRIPTION_PATH).toBe('/api/v1/savesphere/ai/transcription');
    expect(HUB_SAVESPHERE_AI_TRANSCRIPTION_MODEL_INSTALL_PATH).toBe('/api/v1/savesphere/ai/transcription/model/install');
    expect(HUB_SAVESPHERE_AI_TRANSCRIPTION_SETTINGS_PATH).toBe('/api/v1/savesphere/ai/transcription/settings');
    expect(saveSphereItemTranscribePath('n 1')).toBe('/api/v1/savesphere/items/n%201/transcribe');
    expect([...SAVESPHERE_TRANSCRIPTION_MODEL_NAMES]).toEqual(['base.en-q5_1', 'base.en', 'small.en']);
    expect([...SAVESPHERE_TRANSCRIPTION_MODEL_ERROR_CODES]).toEqual(['download-failed', 'hash-mismatch', 'host-not-allowed', 'too-large', 'busy', 'write-failed', 'aborted']);
    expect([...SAVESPHERE_TRANSCRIBE_SKIP_REASONS]).toEqual(['task-disabled', 'not-eligible', 'engine-missing', 'no-recording']);
  });

  it('adds the audit events, the error reasons and the four closed job codes', () => {
    expect(HUB_AUDIT_EVENTS).toEqual(expect.arrayContaining(['savesphere.transcription-completed', 'savesphere.transcription-model-set']));
    for (const reason of ['unknown-model', 'model-refused', 'model-not-installed']) expect(SAVESPHERE_ERROR_REASONS).toContain(reason);
    for (const code of ['sidecar-missing', 'needs-audio-extraction', 'too-large', 'cancelled']) expect(SAVESPHERE_AI_PIPELINE_CODES).toContain(code);
  });

  it('accepts a status and rejects an unknown model, code, refusal or extra field (never a path or content)', () => {
    expect(ok(SaveSphereTranscriptionStatus, status)).toBe(true);
    expect(ok(SaveSphereTranscriptionStatus, { ...status, current: null, rtf: { last: null, average: null, samples: 0 } })).toBe(true);
    expect(ok(SaveSphereTranscriptionStatus, { ...status, selectedModel: 'large-v3' })).toBe(false);
    expect(ok(SaveSphereTranscriptionStatus, { ...status, hostClass: 'vm' })).toBe(false);
    expect(ok(SaveSphereTranscriptionStatus, { ...status, models: [{ ...status.models[0], lastError: 'ENOENT /tmp/x' }] })).toBe(false);
    expect(ok(SaveSphereTranscriptionStatus, { ...status, models: [{ ...status.models[0], refusal: 'because' }] })).toBe(false);
    expect(ok(SaveSphereTranscriptionStatus, { ...status, queue: { queued: -1, running: 0, failed: 0 } })).toBe(false);
    expect(ok(SaveSphereTranscriptionStatus, { ...status, path: '/data/models' })).toBe(false);
    expect(ok(SaveSphereTranscriptionStatus, { ...status, current: { ...status.current, transcript: 'hello' } })).toBe(false);
  });

  it('validates the model request and the transcribe request, params and response', () => {
    expect(ok(SaveSphereTranscriptionModelRequest, { model: 'small.en' })).toBe(true);
    expect(ok(SaveSphereTranscriptionModelRequest, { model: 'tiny' })).toBe(false);
    expect(ok(SaveSphereTranscriptionModelRequest, {})).toBe(false);
    expect(ok(SaveSphereTranscriptionModelRequest, { model: 'base.en', x: 1 })).toBe(false);
    expect(ok(SaveSphereTranscribeRequest, {})).toBe(true);
    expect(ok(SaveSphereTranscribeRequest, { attachmentId: 'att_1' })).toBe(true);
    expect(ok(SaveSphereTranscribeRequest, { attachmentId: 'a b' })).toBe(false);
    expect(ok(SaveSphereTranscribeRequest, { attachmentId: 'a', extra: 1 })).toBe(false);
    expect(ok(SaveSphereTranscribeParams, { id: 'n1' })).toBe(true);
    expect(ok(SaveSphereTranscribeParams, { id: '' })).toBe(false);
    expect(ok(SaveSphereTranscribeResponse, { state: 'queued', queued: 2, alreadyQueued: 0 })).toBe(true);
    expect(ok(SaveSphereTranscribeResponse, { state: 'skipped', reason: 'no-recording' })).toBe(true);
    expect(ok(SaveSphereTranscribeResponse, { state: 'skipped', reason: 'whatever' })).toBe(false);
    expect(ok(SaveSphereTranscribeResponse, { state: 'queued' })).toBe(false);
  });
});

describe('the item transcript (Milestone 1030)', () => {
  const recording = (over: Record<string, unknown> = {}) => ({
    attachmentId: 'a1', name: 'talk.wav', mediaType: 'audio/wav', size: 10, state: 'done', code: null, progress: null,
    transcript: { model: 'base.en', durationMs: 5000, flags: [], segments: [{ startMs: 0, endMs: 2000, text: 'hi' }, { startMs: 2000, endMs: 5000, text: 'there', flag: 'repetition-flagged' }] }, ...over,
  });
  it('builds the path and accepts every state', () => {
    expect(saveSphereItemTranscriptPath('n 1')).toBe('/api/v1/savesphere/items/n%201/transcript');
    expect(ok(SaveSphereItemTranscripts, { recordings: [] })).toBe(true);
    expect(ok(SaveSphereItemTranscripts, { recordings: [recording()] })).toBe(true);
    expect(ok(SaveSphereItemTranscripts, { recordings: [recording({ state: 'failed', code: 'needs-audio-extraction', transcript: null }), recording({ state: 'running', progress: { chunk: 1, chunks: 3, audioSeconds: 300, elapsedSeconds: 9 }, transcript: null }), recording({ state: 'queued', transcript: null }), recording({ state: 'none', transcript: null })] })).toBe(true);
  });
  it('refuses an unknown state, an unknown code, a negative time, an unknown flag and an extra field', () => {
    for (const bad of [recording({ state: 'paused' }), recording({ code: 'whatever' }), recording({ transcript: { model: 'm', durationMs: 1, flags: [], segments: [{ startMs: -1, endMs: 2, text: 'x' }] } }),
      recording({ transcript: { model: 'm', durationMs: 1, flags: ['odd'], segments: [] } }), recording({ extra: 1 }), recording({ transcript: { model: 'm', durationMs: 1, flags: [], segments: [{ startMs: 0, endMs: 1, text: 'x', speaker: 'a' }] } })]) {
      expect(ok(SaveSphereItemTranscripts, { recordings: [bad] }), JSON.stringify(bad)).toBe(false);
    }
    expect(SAVESPHERE_TRANSCRIPT_MAX_SEGMENTS).toBe(20_000);
  });
});
