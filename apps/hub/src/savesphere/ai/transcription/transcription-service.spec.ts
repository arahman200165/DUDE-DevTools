import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AiJobFailure } from '../pipeline/failures.js';
import { openPipelineFixture } from '../pipeline/pipeline-fixture.js';
import type { PipelineFixture } from '../pipeline/pipeline-fixture.js';
import { TranscribeFailure } from './engine.js';
import type { TranscribeRequest, TranscribeResult, TranscriptionEngine } from './engine.js';
import { TRANSCRIBE_PROCESSOR_NAME, TRANSCRIPTION_MODELS } from './transcribe-constants.js';
import type { TranscriptionHostClass, TranscriptionModelName } from './transcribe-constants.js';
import type { TranscriptionModelAssets } from './transcribe-model-assets.js';
import { createTranscriptionService } from './transcription-service.js';
import { createTranscriptionTracker } from './transcription-state.js';

/**
 * Milestone 1030: the real `ai.transcribe` processor and the controller around it, over a fake engine: registration only when the sidecar and the chosen model are there, the artifact with provenance, the closed failures,
 * resumable staging, the audit event with counts only, the model choice rules, the install, cancel, and the refusal of vault and trashed items.
 */
const fixtures: PipelineFixture[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (fixtures.length > 0) fixtures.pop()!.close();
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true });
});
const signal = new AbortController().signal;
const AUDIO = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4, 5, 6]);

const RESULT = (text = 'private words spoken here'): TranscribeResult => ({
  transcript: { version: 1, language: 'en', model: 'base.en', durationMs: 12_000, chunkSeconds: 300, chunks: 1, flags: [], segments: [{ startMs: 0, endMs: 6000, text }, { startMs: 6000, endMs: 12_000, text: 'and more' }] },
  stats: { audioMs: 12_000, chunks: 1, chunksRan: 1, chunksResumed: 0, reruns: 0, flaggedSegments: 0, rtf: 0.12, wallMs: 1500, format: 'wav-pcm16' },
});

async function world(options: { hostClass?: TranscriptionHostClass; sidecar?: boolean; installed?: TranscriptionModelName[]; memory?: number; engine?: (request: TranscribeRequest) => Promise<TranscribeResult> } = {}) {
  const f = openPipelineFixture({ tasks: ['transcription'] });
  fixtures.push(f);
  const jobsDir = await mkdtemp(path.join(os.tmpdir(), 'tr-svc-'));
  dirs.push(jobsDir);
  const state = { sidecar: options.sidecar ?? true, installed: new Set<TranscriptionModelName>(options.installed ?? ['base.en']), installs: 0 };
  const seen: TranscribeRequest[] = [];
  let input: Buffer | undefined;
  const engine: TranscriptionEngine = {
    async transcribe(request) {
      seen.push(request);
      input = await readFile(request.sourcePath);
      return (options.engine ?? (async () => RESULT()))(request);
    },
  };
  const assets: TranscriptionModelAssets = {
    status: async (m) => ({ state: state.installed.has(m) ? 'ready' : 'not-installed', totalBytes: TRANSCRIPTION_MODELS[m].bytes, files: [], lastError: null }),
    pathOf: async (m) => (state.installed.has(m) ? `/models/${m}.bin` : undefined),
    install: async (m) => { state.installs += 1; state.installed.add(m); return { state: 'ready', totalBytes: TRANSCRIPTION_MODELS[m].bytes, files: [], lastError: null }; },
    installing: () => false,
    anyInstalling: () => false,
  };
  const tracker = createTranscriptionTracker(f.now);
  const service = createTranscriptionService({
    ctx: f.ctx, pipeline: f.pipeline, engine, assets, tracker, blobs: f.blobs, jobsDir, hostClass: options.hostClass ?? 'native', sidecarPresent: () => state.sidecar,
    taskEnabled: () => true, totalMemoryBytes: () => options.memory ?? 16 * 1024 ** 3,
  });
  const itemWithRecording = async (name = 'memo.wav', bytes: Uint8Array = AUDIO): Promise<{ id: string; attachmentId: string }> => {
    const id = f.note(['a note']);
    const upload = await f.upload(bytes, { name, mime: 'audio/wav' });
    const attached = f.attachments.add(id, { uploadId: upload }, f.OWNER, { kind: 'owner', id: 'owner-1' });
    return { id, attachmentId: attached.id };
  };
  /** Runs (and removes) every queued `ai.transcribe` job as the queue runner would; resolves the outcomes, or rejects with the first failure. */
  const drain = async (): Promise<Array<Record<string, unknown>>> => {
    const out: Array<Record<string, unknown>> = [];
    for (const job of f.jobs('ai.transcribe').filter((j) => j.state === 'queued')) {
      try {
        out.push((await f.pipeline.runJob('ai.transcribe', JSON.parse(job.payload_json), 1, signal)).data as Record<string, unknown>);
      } finally { f.db.prepare('DELETE FROM jobs WHERE id = ?').run(job.id); }
    }
    return out;
  };
  const failureOf = async (): Promise<{ code?: string; permanent: boolean; message: string }> => {
    try { await drain(); } catch (e) { return { code: (e as { code?: string }).code, permanent: e instanceof AiJobFailure, message: (e as Error).message }; }
    throw new Error('expected a failure');
  };
  return { f, service, state, seen, tracker, jobsDir, itemWithRecording, drain, failureOf, input: () => input, actor: { kind: 'owner' as const, id: 'owner-1' } };
}

describe('when the real processor is registered', () => {
  it('only when the sidecar is present AND the chosen model is installed; until then the 1027 stub stays and nothing is queued', async () => {
    const w = await world({ sidecar: false, installed: [] });
    const { id } = await w.itemWithRecording();
    expect(await w.service.refresh()).toBe(false);
    expect(w.f.pipeline.processors.get('ai.transcribe')?.stub).toBe(true);
    expect(w.f.pipeline.enqueueItem('ai.transcribe', id)).toEqual([{ state: 'skipped', reason: 'engine-missing' }]);
    w.state.sidecar = true;
    expect(await w.service.refresh()).toBe(false); // no model yet
    w.state.installed.add('base.en');
    expect(await w.service.refresh()).toBe(true);
    expect(w.f.pipeline.processors.identity('ai.transcribe')).toBe(`${TRANSCRIBE_PROCESSOR_NAME}@b5907-base.en`);
    expect(w.f.pipeline.processors.get('ai.transcribe')?.stub).toBeUndefined();
    expect(w.f.pipeline.enqueueItem('ai.transcribe', id)).toMatchObject([{ state: 'queued' }]);
  });
});

describe('a finished transcription', () => {
  it('records a transcript artifact with provenance, copies the recording to staging, removes the staging and audits counts only', async () => {
    const w = await world();
    await w.service.refresh();
    const { id, attachmentId } = await w.itemWithRecording();
    expect(w.service.requestTranscription(id, undefined, w.actor)).toEqual({ state: 'queued', queued: 1, alreadyQueued: 0 });
    expect(w.service.requestTranscription(id, attachmentId, w.actor)).toEqual({ state: 'queued', queued: 0, alreadyQueued: 1 });
    const [outcome] = await w.drain();
    expect(outcome).toMatchObject({ outcome: 'recorded', kind: 'ai.transcribe' });
    expect(Buffer.from(w.input()!)).toEqual(Buffer.from(AUDIO)); // the engine worked from a copy of the stored recording
    expect(w.seen[0]).toMatchObject({ model: 'base.en', modelPath: '/models/base.en.bin', sizeBytes: AUDIO.length });
    expect(existsSync(w.seen[0]!.jobDir)).toBe(false);
    const artifacts = await w.f.pipeline.derivedOf(id);
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]).toMatchObject({ kind: 'transcript', state: 'ok', processor: TRANSCRIBE_PROCESSOR_NAME, version: 'b5907-base.en', provider: 'local', model: 'whisper.cpp b5907 base.en' });
    expect(JSON.stringify(artifacts)).not.toContain('private words');
    const events = w.f.outbox().filter((r) => r.event === 'savesphere.transcription-completed');
    expect(events).toHaveLength(1);
    const detail = JSON.parse(events[0]!.payload_json) as Record<string, unknown>;
    expect(JSON.stringify(detail)).toContain('"seconds":12');
    expect(JSON.stringify(detail)).toContain('"segments":2');
    expect(JSON.stringify(detail)).not.toMatch(/private|words|memo/);
    expect((await w.service.status()).rtf).toMatchObject({ last: 0.12, samples: 1 });
    // The work is done by this processor version: the next run is a no-op.
    expect(w.service.requestTranscription(id, undefined, w.actor)).toMatchObject({ state: 'queued' });
    expect((await w.drain())[0]).toMatchObject({ outcome: 'unchanged' });
  });

  it('reports the chunk progress while it runs and the owner cancel stops it (the job fails `cancelled`, non-retryable)', async () => {
    let release: (() => void) | undefined;
    const w = await world({
      engine: (request) => new Promise<TranscribeResult>((_resolve, reject) => {
        request.onProgress?.({ chunk: 2, chunks: 5, audioMs: 300_000, resumed: false });
        request.signal?.addEventListener('abort', () => reject(new TranscribeFailure('cancelled')));
        release = () => reject(new Error('unused'));
      }),
    });
    await w.service.refresh();
    const { id } = await w.itemWithRecording();
    w.service.requestTranscription(id, undefined, w.actor);
    const running = w.failureOf();
    for (let i = 0; i < 100 && w.tracker.current() === null; i += 1) await new Promise((r) => setTimeout(r, 20));
    expect((await w.service.status()).current).toMatchObject({ chunk: 2, chunks: 5, audioSeconds: 300 });
    // (the spec's job row is still `queued`, as drain does not claim it, so the queued count is 1 and the running job adds 1)
    expect(w.f.pipeline.cancelKind('ai.transcribe', w.actor).cancelled).toBe(2);
    expect(await running).toMatchObject({ code: 'cancelled', permanent: true });
    expect((await w.service.status()).current).toBeNull();
    expect(release).toBeDefined();
  });
});

describe('converted audio (Milestone 1091)', () => {
  const wav = (): Uint8Array => {
    const b = Buffer.alloc(48);
    b.write('RIFF', 0); b.writeUInt32LE(40, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
    b.writeUInt32LE(16_000, 24); b.writeUInt32LE(32_000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(4, 40);
    return b;
  };

  it('the engine reads the owner\'s WAV in place of the recording, once, and only a completed WAV upload of the owner is taken', async () => {
    const w = await world();
    await w.service.refresh();
    const { id, attachmentId } = await w.itemWithRecording('voice.m4a');
    const other = await w.f.upload(new TextEncoder().encode('not audio at all'), { name: 'x.wav', mime: 'audio/wav' });
    expect(await w.service.stageAudio(id, attachmentId, other, w.actor)).toBe('not-wav');
    expect(await w.service.stageAudio(id, attachmentId, other, { kind: 'owner', id: 'someone-else' })).toBe('not-found');
    const upload = await w.f.upload(wav(), { name: 'converted-audio.wav', mime: 'audio/wav' });
    expect(await w.service.stageAudio(id, 'no-such-attachment', upload, w.actor)).toBe('not-found');
    expect(await w.service.stageAudio(id, attachmentId, upload, w.actor)).toBe('staged');
    w.service.requestTranscription(id, attachmentId, w.actor);
    await w.drain();
    expect(Buffer.from(w.input()!)).toEqual(Buffer.from(wav()));
    expect(w.seen[0]!.sizeBytes).toBe(48);
    expect(existsSync(w.seen[0]!.sourcePath)).toBe(false);
  });
});

describe('the closed failures', () => {
  it.each([
    ['needs-audio-extraction', new TranscribeFailure('needs-audio-extraction', 'mp4-m4a'), 'needs-audio-extraction'],
    ['too-large', new TranscribeFailure('too-large'), 'too-large'],
    ['sidecar-missing', new TranscribeFailure('sidecar-missing'), 'sidecar-missing'],
    ['timeout', new TranscribeFailure('timeout'), 'timeout'],
    ['cancelled', new TranscribeFailure('cancelled'), 'cancelled'],
  ])('%s is a permanent job failure with its closed code', async (_name, error, code) => {
    const w = await world({ engine: async () => { throw error; } });
    await w.service.refresh();
    const { id } = await w.itemWithRecording();
    w.service.requestTranscription(id, undefined, w.actor);
    expect(await w.failureOf()).toMatchObject({ code, permanent: true });
    expect(w.seen[0] && existsSync(w.seen[0].jobDir) && (code === 'needs-audio-extraction' || code === 'too-large')).toBeFalsy();
  });

  it('any other engine failure is an ordinary error the queue retries; the failure carries no path or text', async () => {
    const w = await world({ engine: async () => { throw new TranscribeFailure('failed', 'sidecar-failed'); } });
    await w.service.refresh();
    const { id } = await w.itemWithRecording();
    w.service.requestTranscription(id, undefined, w.actor);
    const failure = await w.failureOf();
    expect(failure.permanent).toBe(false);
    expect(failure.message).not.toMatch(/sidecar-failed|memo|[\\/]/);
  });

  it('a recording that needs audio extraction is recorded once and not tried again until the owner asks', async () => {
    let calls = 0;
    const w = await world({ engine: async () => { calls += 1; throw new TranscribeFailure('needs-audio-extraction'); } });
    await w.service.refresh();
    const { id } = await w.itemWithRecording('voice.m4a');
    w.service.requestTranscription(id, undefined, w.actor);
    await w.failureOf();
    expect((await w.f.pipeline.derivedOf(id))[0]).toMatchObject({ kind: 'transcript', state: 'failed', error: 'needs-audio-extraction' });
    expect(w.f.pipeline.enqueueItem('ai.transcribe', id)).toMatchObject([{ state: 'queued' }]); // the pipeline's backfill would skip it (current); an explicit enqueue still queues
    await w.drain().catch(() => undefined);
    // the owner's explicit request clears the recorded failure first
    w.service.requestTranscription(id, undefined, w.actor);
    expect((await w.f.pipeline.derivedOf(id)).filter((a) => a.state === 'failed')).toHaveLength(0);
    expect(calls).toBeGreaterThanOrEqual(1);
  });

  it('fails `model-not-installed` and `sidecar-missing` before any work when the files vanished after registration', async () => {
    const w = await world();
    await w.service.refresh();
    const { id } = await w.itemWithRecording();
    w.service.requestTranscription(id, undefined, w.actor);
    w.state.installed.clear();
    expect(await w.failureOf()).toMatchObject({ code: 'model-not-installed', permanent: true });
    w.state.installed.add('base.en');
    w.state.sidecar = false;
    w.service.requestTranscription(id, undefined, w.actor);
    expect(await w.failureOf()).toMatchObject({ code: 'sidecar-missing', permanent: true });
    expect(w.seen).toHaveLength(0);
  });
});

describe('who may be transcribed', () => {
  it('never a trashed item (the job is skipped), never an unknown or vault id, and an item with no recording says so', async () => {
    const w = await world();
    await w.service.refresh();
    const { id } = await w.itemWithRecording();
    w.service.requestTranscription(id, undefined, w.actor);
    w.f.items.trash(id, w.f.OWNER);
    expect((await w.drain())[0]).toMatchObject({ outcome: 'skipped', reason: 'item-unavailable' });
    expect(w.seen).toHaveLength(0);
    expect(w.service.requestTranscription('00000000-0000-4000-8000-000000000000', undefined, w.actor)).toEqual({ state: 'skipped', reason: 'not-eligible' });
    expect(w.service.requestTranscription(w.f.note(['text only']), undefined, w.actor)).toEqual({ state: 'skipped', reason: 'no-recording' });
  });
});

describe('the model choice', () => {
  it('defaults by host class; small.en is refused in a container and on a host with little memory with a closed refusal; unknown names are refused', async () => {
    const container = await world({ hostClass: 'container', installed: [] });
    expect((await container.service.status())).toMatchObject({ selectedModel: 'base.en-q5_1', defaultModel: 'base.en-q5_1', hostClass: 'container' });
    await expect(container.service.setModel('small.en', container.actor)).rejects.toMatchObject({ code: 'model-refused', refusal: 'container' });
    await expect(container.service.startInstall('small.en', container.actor)).rejects.toMatchObject({ code: 'model-refused' });
    const small = await world({ memory: 2 * 1024 ** 3 });
    await expect(small.service.setModel('small.en', small.actor)).rejects.toMatchObject({ code: 'model-refused', refusal: 'low-memory' });
    await expect(small.service.setModel('large-v3', small.actor)).rejects.toMatchObject({ code: 'unknown-model' });
    const native = await world();
    expect(native.service.selectedModel()).toBe('base.en');
    const view = await native.service.status();
    expect(view.models.map((m) => [m.name, m.refusal])).toEqual([['base.en-q5_1', null], ['base.en', null], ['small.en', null]]);
  });

  it('choosing another model re-registers the processor under the new version (the lazy backfill re-transcribes) and audits the choice', async () => {
    const w = await world({ installed: ['base.en', 'small.en'] });
    await w.service.refresh();
    expect(w.f.pipeline.processors.identity('ai.transcribe')).toBe(`${TRANSCRIBE_PROCESSOR_NAME}@b5907-base.en`);
    const view = await w.service.setModel('small.en', w.actor);
    expect(view).toMatchObject({ selectedModel: 'small.en', engine: 'ready' });
    expect(w.f.pipeline.processors.identity('ai.transcribe')).toBe(`${TRANSCRIBE_PROCESSOR_NAME}@b5907-small.en`);
    const set = w.f.outbox().filter((r) => r.event === 'savesphere.transcription-model-set');
    expect(set.map((r) => JSON.parse(r.payload_json))).toEqual([expect.objectContaining({ model: 'small.en', action: 'selected' })]);
    // a model that is not installed may be chosen, and then the engine is missing
    const w2 = await world({ installed: [] });
    expect(await w2.service.setModel('base.en-q5_1', w2.actor)).toMatchObject({ selectedModel: 'base.en-q5_1', engine: 'missing' });
  });

  it('the install is audited once with the model and the byte count, then the engine is ready', async () => {
    const w = await world({ installed: [] });
    expect((await w.service.status()).engine).toBe('missing');
    await w.service.startInstall('base.en', w.actor);
    await w.service.whenIdle();
    expect(w.state.installs).toBe(1);
    expect(await w.service.status()).toMatchObject({ engine: 'ready', sidecar: 'present' });
    const rows = w.f.outbox().filter((r) => r.event === 'savesphere.transcription-model-set').map((r) => JSON.parse(r.payload_json) as Record<string, unknown>);
    expect(rows).toEqual([expect.objectContaining({ model: 'base.en', action: 'installed', bytes: TRANSCRIPTION_MODELS['base.en'].bytes })]);
    await w.service.startInstall('base.en', w.actor); // already there: no second download, no second event
    expect(w.state.installs).toBe(1);
  });
});

describe('the status', () => {
  it('shows the limits, the formats and the fixed notice, and no path or url', async () => {
    const w = await world();
    const view = await w.service.status();
    expect(view.limits).toEqual({ maxSeconds: 14_400, maxBytes: 200 * 1024 * 1024, chunkSeconds: 300, formats: ['wav', 'aiff', 'flac', 'mp3', 'ogg-vorbis'] });
    expect(view.taskEnabled).toBe(true);
    expect(JSON.stringify(view)).not.toMatch(/huggingface|[A-Za-z]:\\|\/models\//);
  });
});
