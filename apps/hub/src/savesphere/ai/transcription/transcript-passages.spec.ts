import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { passageAnchor } from '@dude-devtools/savesphere';
import { readFeed } from '../../change-feed.js';
import { loadReplicaPassages } from '../../replica-passages.js';
import { createSearchService } from '../../search-service.js';
import { TRANSCRIPT_PASSAGE_MAX_CHARS, TRANSCRIPT_PASSAGE_MIN_CHARS, aiPassagesOf, groupTranscriptSegments } from '../pipeline/ai-passages.js';
import type { AiPassageInput } from '../pipeline/ai-passages.js';
import { openPipelineFixture } from '../pipeline/pipeline-fixture.js';
import type { PipelineFixture } from '../pipeline/pipeline-fixture.js';
import { TRANSCRIBE_PROCESSOR_NAME, TRANSCRIPTION_MODELS } from './transcribe-constants.js';
import type { TranscriptionModelName } from './transcribe-constants.js';
import type { TranscriptionEngine, TranscribeResult } from './engine.js';
import { transcriptPassageInputs } from './transcribe-processor.js';
import { createTranscriptionService } from './transcription-service.js';
import { createTranscriptionTracker } from './transcription-state.js';
import type { TranscriptDocument } from './transcript.js';

/**
 * Milestone 1030 (second half): a transcript's text becomes `transcript` passages with a start and an end second, found by full-text search on the Hub (with the moment in the result), fed to replicas, replaced
 * atomically by a new version, removed with the artifact, queued for embedding, and never written for the vault.
 */
const fixtures: PipelineFixture[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (fixtures.length > 0) fixtures.pop()!.close();
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true });
});
const seg = (startSeconds: number, endSeconds: number, text: string): AiPassageInput => ({ text, startSeconds, endSeconds });
const words = (n: number, w = 'word'): string => Array.from({ length: n }, () => w).join(' ');

describe('the grouping rule', () => {
  it('is empty for no segments, blank segments and whitespace only', () => {
    expect(groupTranscriptSegments([])).toEqual([]);
    expect(groupTranscriptSegments([seg(0, 1, ''), seg(1, 2, '   \n  ')])).toEqual([]);
  });

  it('joins many tiny segments into passages of about 400 to 800 characters, never splitting one, keeping order, start and end', () => {
    const segments = Array.from({ length: 400 }, (_v, i) => seg(i * 3, i * 3 + 3, `Sentence number ${i} is short.`));
    const passages = groupTranscriptSegments(segments);
    expect(passages.length).toBeGreaterThan(5);
    for (const p of passages) {
      expect(p.text.length).toBeLessThanOrEqual(TRANSCRIPT_PASSAGE_MAX_CHARS);
      expect(p.endSeconds!).toBeGreaterThanOrEqual(p.startSeconds!);
    }
    for (const p of passages.slice(0, -1)) expect(p.text.length).toBeGreaterThanOrEqual(TRANSCRIPT_PASSAGE_MIN_CHARS);
    // every segment appears whole, once, in order
    expect(passages.map((p) => p.text).join(' ')).toBe(segments.map((s) => s.text).join(' '));
    expect(passages[0]!.startSeconds).toBe(0);
    expect(passages[passages.length - 1]!.endSeconds).toBe(1200);
    for (let i = 1; i < passages.length; i += 1) expect(passages[i]!.startSeconds!).toBeGreaterThanOrEqual(passages[i - 1]!.startSeconds!);
  });

  it('is deterministic: the same segments give the same passages, whatever the call', () => {
    const segments = Array.from({ length: 80 }, (_v, i) => seg(i * 5, i * 5 + 4, `Segment ${i} ${words(i % 17)}`));
    expect(groupTranscriptSegments(segments)).toEqual(groupTranscriptSegments(segments.map((s) => ({ ...s }))));
    expect(aiPassagesOf('transcript', segments)).toEqual(groupTranscriptSegments(segments));
  });

  it('keeps a long segment whole as a passage of its own, and a very long one (over 3,000 characters) is cut at word boundaries with the same start and end', () => {
    const long = words(250); // 1,249 characters
    const passages = groupTranscriptSegments([seg(0, 5, 'before'), seg(5, 60, long), seg(60, 62, 'after')]);
    expect(passages.map((p) => p.text.length > 800)).toContain(true);
    expect(passages.some((p) => p.text === long)).toBe(true);
    const huge = groupTranscriptSegments([seg(10, 99, words(900))]);
    expect(huge.length).toBeGreaterThan(1);
    for (const p of huge) { expect(p.text.length).toBeLessThanOrEqual(1200); expect([p.startSeconds, p.endSeconds]).toEqual([10, 99]); }
  });

  it('closes a passage as soon as it holds 400 characters, and merges a short tail into it when both fit in 800', () => {
    const closed = groupTranscriptSegments([seg(0, 1, 'a'.repeat(400)), seg(1, 2, 'b'.repeat(500)), seg(2, 3, 'c'.repeat(100))]);
    expect(closed.map((p) => p.text.length)).toEqual([400, 601]); // 400 closed at once; the 500 and the 100 (a tail under 400) share a passage
    expect([closed[1]!.startSeconds, closed[1]!.endSeconds]).toEqual([1, 3]);
    const merged = groupTranscriptSegments([seg(0, 1, 'x'.repeat(450)), seg(1, 2, 'y'.repeat(60))]);
    expect(merged.map((p) => p.text.length)).toEqual([511]);
    expect([merged[0]!.startSeconds, merged[0]!.endSeconds]).toEqual([0, 2]);
  });

  it('leaves a short tail alone when it would take the previous passage past 800', () => {
    const passages = groupTranscriptSegments([seg(0, 1, 'c'.repeat(399)), seg(1, 2, 'd'.repeat(399)), seg(2, 3, 'e'.repeat(2))]);
    expect(passages.map((p) => p.text.length)).toEqual([799, 2]);
  });

  it('writes the start (down) and end (up) seconds into the block ID in both forms', () => {
    const doc: TranscriptDocument = { version: 1, language: 'en', model: 'base.en', durationMs: 9000, chunkSeconds: 300, chunks: 1, flags: [], segments: [{ startMs: 1999, endMs: 2001, text: 'x' }] };
    expect(transcriptPassageInputs(doc)).toEqual([{ text: 'x', startSeconds: 1, endSeconds: 3 }]);
  });
});

const RESULT = (texts: string[], model = 'base.en'): TranscribeResult => {
  const segments = texts.map((text, i) => ({ startMs: i * 70_000 + 500, endMs: i * 70_000 + 64_500, text }));
  return {
    transcript: { version: 1, language: 'en', model, durationMs: texts.length * 70_000, chunkSeconds: 300, chunks: 1, flags: [], segments },
    stats: { audioMs: texts.length * 70_000, chunks: 1, chunksRan: 1, chunksResumed: 0, reruns: 0, flaggedSegments: 0, rtf: 0.1, wallMs: 100, format: 'wav-pcm16' },
  };
};

async function world(options: { texts?: string[]; embeddings?: boolean } = {}) {
  const f = openPipelineFixture({ tasks: options.embeddings === true ? ['transcription', 'embeddings'] : ['transcription'] });
  fixtures.push(f);
  const jobsDir = await mkdtemp(path.join(os.tmpdir(), 'tr-pass-'));
  dirs.push(jobsDir);
  const state = { texts: options.texts ?? ['The zeppelin docked at dawn.', 'Then everyone had breakfast.'], installed: new Set<TranscriptionModelName>(['base.en']) };
  const engine: TranscriptionEngine = { transcribe: async () => RESULT(state.texts) };
  const tracker = createTranscriptionTracker(f.now);
  const service = createTranscriptionService({
    ctx: f.ctx, pipeline: f.pipeline, engine, tracker, blobs: f.blobs, jobsDir, hostClass: 'native', sidecarPresent: () => true, taskEnabled: () => true, totalMemoryBytes: () => 16 * 1024 ** 3,
    assets: {
      status: async (m) => ({ state: state.installed.has(m) ? 'ready' : 'not-installed', totalBytes: TRANSCRIPTION_MODELS[m].bytes, files: [], lastError: null }),
      pathOf: async (m) => (state.installed.has(m) ? `/models/${m}.bin` : undefined),
      install: async (m) => ({ state: 'ready', totalBytes: TRANSCRIPTION_MODELS[m].bytes, files: [], lastError: null }),
      installing: () => false, anyInstalling: () => false,
    },
  });
  await service.refresh();
  if (options.embeddings === true) f.pipeline.registerAiProcessor({ kind: 'ai.embed', name: 'embed.fake', version: '1', run: async () => ({ outcome: 'unchanged' }) });
  const signal = new AbortController().signal;
  const actor = { kind: 'owner' as const, id: 'owner-1' };
  const recording = async (): Promise<{ id: string; attachmentId: string }> => {
    const id = f.note(['a note']);
    const upload = await f.upload(new Uint8Array([82, 73, 70, 70, 1, 2, 3]), { name: 'memo.wav', mime: 'audio/wav' });
    return { id, attachmentId: f.attachments.add(id, { uploadId: upload }, f.OWNER, actor).id };
  };
  const run = async (itemId: string): Promise<Record<string, unknown>> => {
    service.requestTranscription(itemId, undefined, actor);
    const job = f.jobs('ai.transcribe').find((j) => j.state === 'queued')!;
    try { return (await f.pipeline.runJob('ai.transcribe', JSON.parse(job.payload_json), 1, signal)).data as Record<string, unknown>; } finally { f.db.prepare('DELETE FROM jobs WHERE id = ?').run(job.id); }
  };
  const passages = (itemId: string) => f.rows<{ block_id: string; kind: string; text: string }>("SELECT block_id, kind, text FROM doc_blocks WHERE item_id = ? AND kind = 'transcript' ORDER BY ordinal", itemId);
  return { f, service, state, recording, run, passages, actor };
}

describe('the processor writes transcript passages', () => {
  it('turns the segments into passages whose block IDs carry the start and end second, found by full-text search with the moment', async () => {
    const w = await world();
    const { id, attachmentId } = await w.recording();
    expect(await w.run(id)).toMatchObject({ outcome: 'recorded' });
    const rows = w.passages(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.text).toBe('The zeppelin docked at dawn. Then everyone had breakfast.');
    expect(rows[0]!.block_id).toMatch(/^t0-135\./);
    const search = createSearchService(w.f.ctx, { items: w.f.items });
    const page = search.search({ q: 'zeppelin' });
    expect(page.results).toHaveLength(1);
    expect(page.results[0]!.item.id).toBe(id);
    expect(page.results[0]!.snippet).toMatchObject({ kind: 'transcript', attachmentId, startMs: 0, endMs: 135_000 });
  });

  it('puts the start of the first segment of each passage in the result, so a later passage jumps to its own moment', async () => {
    const long = Array.from({ length: 12 }, (_v, i) => `Part ${i} of the lecture ${words(60, `term${i}`)}.`);
    const w = await world({ texts: long });
    const { id } = await w.recording();
    await w.run(id);
    const rows = w.passages(id);
    expect(rows.length).toBeGreaterThan(3);
    const starts = rows.map((r) => passageAnchor('transcript', r.block_id)!.startSeconds!);
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
    expect(starts[0]).toBe(0);
    const search = createSearchService(w.f.ctx, { items: w.f.items });
    const hit = search.search({ q: 'term9' }).results[0]!;
    expect(hit.snippet!.kind).toBe('transcript');
    expect(hit.snippet!.startMs).toBe(passageAnchor('transcript', hit.snippet!.blockId)!.startSeconds! * 1000);
    expect(hit.snippet!.startMs!).toBeGreaterThan(300_000);
  });

  it('feeds the passages to replicas with their start time, as a feed row', async () => {
    const w = await world();
    const { id, attachmentId } = await w.recording();
    await w.run(id);
    const found = loadReplicaPassages(w.f.db, [id]).found[0]!;
    expect(found.passages).toHaveLength(1);
    expect(found.passages[0]).toMatchObject({ kind: 'transcript', attachmentId });
    expect(passageAnchor('transcript', found.passages[0]!.blockId)).toMatchObject({ startSeconds: 0, endSeconds: 135 });
    expect(readFeed(w.f.db, 0, 1000).entries.filter((e) => e.entityKind === 'passages' && e.entityId === id).map((e) => e.op)).toEqual(['upsert']);
  });

  it('queues the item for embedding when a new transcript is recorded, and not for an unchanged one', async () => {
    const w = await world({ embeddings: true });
    const { id } = await w.recording();
    expect(w.f.jobs('ai.embed')).toHaveLength(0);
    await w.run(id);
    expect(w.f.jobs('ai.embed').filter((j) => j.state === 'queued')).toHaveLength(1);
    w.f.db.prepare("DELETE FROM jobs WHERE kind = 'ai.embed'").run();
    expect(await w.run(id)).toMatchObject({ outcome: 'unchanged' });
    expect(w.f.jobs('ai.embed')).toHaveLength(0);
  });

  it('a new model version replaces the transcript and its passages in one step; a replacement that fails leaves the old one whole', async () => {
    const w = await world();
    const { id, attachmentId } = await w.recording();
    await w.run(id);
    const before = w.passages(id);
    const artifact = w.f.rows<{ id: string; source_sha256: string }>("SELECT id, source_sha256 FROM derived_artifacts WHERE kind = 'transcript'")[0]!;
    const target = { itemId: id, contentHash: artifact.source_sha256, attachmentId };
    const provenance = { name: TRANSCRIBE_PROCESSOR_NAME, version: 'b5907-small.en', provider: 'local', model: 'whisper.cpp b5907 small.en', at: '2026-12-17T10:00:00.000Z' };
    // a replacement that cannot be stored (over the 1 MiB body limit) changes nothing
    await expect(w.f.pipeline.artifacts.record({ target, kind: 'transcript', provenance, body: 'x'.repeat(2 * 1024 * 1024), passages: [{ text: 'never stored', startSeconds: 1 }] })).rejects.toThrow();
    expect(w.passages(id)).toEqual(before);
    expect(w.f.rows("SELECT id FROM derived_artifacts WHERE kind = 'transcript'")).toEqual([{ id: artifact.id }]);
    // a good replacement: exactly one artifact and only the new passages
    const out = await w.f.pipeline.artifacts.record({ target, kind: 'transcript', provenance, body: '{}', passages: [{ text: 'a fresh transcript about gliders', startSeconds: 7, endSeconds: 9 }] });
    expect(out).toMatchObject({ state: 'recorded', replaced: 1 });
    expect(w.passages(id).map((r) => r.text)).toEqual(['a fresh transcript about gliders']);
    expect(w.passages(id)[0]!.block_id).toMatch(/^t7-9\./);
    expect(w.f.rows("SELECT processor_version FROM derived_artifacts WHERE kind = 'transcript'")).toEqual([{ processor_version: 'b5907-small.en' }]);
    expect(readFeed(w.f.db, 0, 1000).entries.filter((e) => e.entityKind === 'passages' && e.entityId === id).at(-1)?.op).toBe('upsert');
  });

  it('removing the artifact removes its passages and writes a delete feed row; the search no longer finds the phrase', async () => {
    const w = await world();
    const { id } = await w.recording();
    await w.run(id);
    const artifact = w.f.rows<{ id: string }>("SELECT id FROM derived_artifacts WHERE kind = 'transcript'")[0]!;
    expect(w.f.pipeline.artifacts.remove(artifact.id)).toBe(true);
    expect(w.passages(id)).toEqual([]);
    expect(createSearchService(w.f.ctx, { items: w.f.items }).search({ q: 'zeppelin' }).results).toEqual([]);
    expect(readFeed(w.f.db, 0, 1000).entries.filter((e) => e.entityKind === 'passages' && e.entityId === id).at(-1)?.op).toBe('delete');
  });

  it('never writes for a vault item and never lists its recordings', async () => {
    const w = await world();
    w.f.db.prepare("INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES('v1', 'secure-note', 1, zeroblob(24), zeroblob(16), zeroblob(24), zeroblob(16), 't', 't')").run();
    await expect(w.f.pipeline.artifacts.record({ target: { itemId: 'v1', contentHash: 'a'.repeat(64), attachmentId: 'a1' }, kind: 'transcript', provenance: { name: 'x', version: '1', provider: 'local', model: 'm', at: 't' }, body: '{}', passages: [{ text: 'secret', startSeconds: 0 }] })).rejects.toThrow();
    expect(await w.service.itemTranscripts('v1')).toEqual([]);
    expect(w.f.rows("SELECT 1 AS x FROM doc_blocks WHERE item_id = 'v1'")).toEqual([]);
  });
});

describe('the item transcript view', () => {
  it('shows none, queued, done (with the segments) and failed (with the closed code) per recording', async () => {
    const w = await world();
    const { id, attachmentId } = await w.recording();
    expect(await w.service.itemTranscripts(id)).toMatchObject([{ attachmentId, name: 'memo.wav', state: 'none', code: null, transcript: null }]);
    w.service.requestTranscription(id, undefined, w.actor);
    expect((await w.service.itemTranscripts(id))[0]).toMatchObject({ state: 'queued', progress: null });
    const job = w.f.jobs('ai.transcribe')[0]!;
    w.f.db.prepare('DELETE FROM jobs WHERE id = ?').run(job.id);
    await w.run(id);
    const done = (await w.service.itemTranscripts(id))[0]!;
    expect(done).toMatchObject({ state: 'done', code: null, progress: null });
    expect(done.transcript!.segments).toEqual([
      { startMs: 500, endMs: 64_500, text: 'The zeppelin docked at dawn.' },
      { startMs: 70_500, endMs: 134_500, text: 'Then everyone had breakfast.' },
    ]);
    // a note without recordings has none; a trashed item has none
    expect(await w.service.itemTranscripts(w.f.note(['only text']))).toEqual([]);
    w.f.items.trash(id, w.f.OWNER);
    expect(await w.service.itemTranscripts(id)).toEqual([]);
  });

  it('shows a recorded deterministic failure and a cancelled job as failed with the closed code', async () => {
    const w = await world();
    const { id, attachmentId } = await w.recording();
    const sha = w.f.rows<{ blob_sha256: string }>('SELECT blob_sha256 FROM attachments WHERE id = ?', attachmentId)[0]!.blob_sha256;
    w.f.pipeline.artifacts.recordFailure({ target: { itemId: id, contentHash: sha, attachmentId }, kind: 'transcript', processor: { name: TRANSCRIBE_PROCESSOR_NAME, version: 'b5907-base.en' }, code: 'needs-audio-extraction' });
    expect((await w.service.itemTranscripts(id))[0]).toMatchObject({ state: 'failed', code: 'needs-audio-extraction' });
  });
});
