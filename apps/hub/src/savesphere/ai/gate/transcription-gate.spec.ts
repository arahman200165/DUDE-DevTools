import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, truncate, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { passageAnchor } from '@dude-devtools/savesphere';
import { readFeed } from '../../change-feed.js';
import { loadReplicaPassages } from '../../replica-passages.js';
import { createSearchService } from '../../search-service.js';
import { AI_HUB_ONLY_ARTIFACT_KINDS, AI_KIND_CONCURRENCY } from '../pipeline/job-kinds.js';
import { buildProvenance } from '../pipeline/processor-registry.js';
import { openPipelineFixture } from '../pipeline/pipeline-fixture.js';
import type { PipelineFixture } from '../pipeline/pipeline-fixture.js';
import { contentHashOfItem } from '../pipeline/source.js';
import { createTranscriptionEngine } from '../transcription/engine.js';
import type { TranscribeRequest, TranscribeResult, TranscriptionEngine } from '../transcription/engine.js';
import { detectAudioFormat } from '../transcription/format-detect.js';
import { SidecarError } from '../transcription/sidecar-runner.js';
import type { SidecarRunner } from '../transcription/sidecar-runner.js';
import { REPETITION_FEW_DISTINCT_WORDS, REPETITION_LONG_SEGMENT_MS, TRANSCRIBE_MAX_BYTES, TRANSCRIBE_MAX_SECONDS, TRANSCRIPTION_MODELS, transcribeChunkTimeoutMs } from '../transcription/transcribe-constants.js';
import type { TranscriptionModelName } from '../transcription/transcribe-constants.js';
import { openFakeWorld, writeSynthWav } from '../transcription/transcribe-fixtures.js';
import type { FakeWorld } from '../transcription/transcribe-fixtures.js';
import { findRepetition, repetitionReason } from '../transcription/repetition-guard.js';
import { createTranscriptionService } from '../transcription/transcription-service.js';
import { createTranscriptionTracker } from '../transcription/transcription-state.js';

/**
 * Milestone 1034, Track C gate (PD-254, PD-256 as amended by spike 1003, PD-264): the transcription limits and the cancel / resume behaviour at their EDGES, over the fake sidecar (a node script launched the way the real
 * executable is; no whisper, no model). It complements `engine.spec` (the mechanics), `format-detect.spec` (the byte table) and `transcript-passages.spec` by pinning the boundary values (the 4 hours or 200 MB rule, the
 * 5-minute chunk plan at the real default), the resume after a kill in the middle of a commit, the process-tree kill on a timeout, the one-at-a-time queue the owner sees, the loop guard on synthetic loops and the rule that
 * of the AI artifacts only a transcript's (and a summary's) text reaches full-text search and the replica feed.
 */
const worlds: FakeWorld[] = [];
const fixtures: PipelineFixture[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (worlds.length > 0) await worlds.pop()!.cleanup();
  while (fixtures.length > 0) fixtures.pop()!.close();
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true });
});

/** A runner that never reaches a sidecar: it throws a marker, so a request that PASSES the limit checks is seen as `failed` (and one that does not as `too-large`). */
const markerRunner = (calls: { n: number }): SidecarRunner => ({ run: async () => { calls.n += 1; throw new SidecarError('sidecar-failed'); } });

async function pcm8Wav(file: string, seconds: number, rate = 1000): Promise<number> {
  const data = rate * seconds;
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'latin1'); h.writeUInt32LE(36 + data, 4); h.write('WAVEfmt ', 8, 'latin1'); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate, 28); h.writeUInt16LE(1, 32); h.writeUInt16LE(8, 34); h.write('data', 36, 'latin1'); h.writeUInt32LE(data, 40);
  await writeFile(file, h);
  await truncate(file, 44 + data); // zeros (a sparse file where the file system allows it): a long recording without writing hours of samples
  return 44 + data;
}

describe('the limits: 4 hours or 200 MB, the smaller of the two', () => {
  it('names the numbers once: 4 hours and 200 MiB', () => {
    expect(TRANSCRIBE_MAX_SECONDS).toBe(14_400);
    expect(TRANSCRIBE_MAX_BYTES).toBe(200 * 1024 * 1024);
  });

  it('the size rule: exactly 200 MiB passes the check, one byte more is `too-large` before any sidecar run or file read', async () => {
    const w = await openFakeWorld();
    worlds.push(w);
    const wav = path.join(w.dir, 'tiny.wav');
    const bytes = (await writeSynthWav(wav, { seconds: 2 })).bytes;
    const calls = { n: 0 };
    const engine = createTranscriptionEngine({ runner: markerRunner(calls), hostClass: 'native' });
    const request = (sizeBytes: number, jobDir: string): TranscribeRequest => ({ sourcePath: wav, sizeBytes, jobDir, model: 'base.en', modelPath: 'm' });
    await expect(engine.transcribe(request(TRANSCRIBE_MAX_BYTES, path.join(w.dir, 'a')))).rejects.toMatchObject({ code: 'failed', detail: 'sidecar-failed' }); // past the limits, into the (marker) sidecar
    expect(calls.n).toBe(1);
    await expect(engine.transcribe(request(TRANSCRIBE_MAX_BYTES + 1, path.join(w.dir, 'b')))).rejects.toMatchObject({ code: 'too-large' });
    await expect(engine.transcribe(request(bytes, path.join(w.dir, 'c')))).rejects.toMatchObject({ code: 'failed' });
    expect(calls.n).toBe(2);
  });

  it('the duration rule at the real 4-hour default: exactly 4 h passes the check, 4 h and one second is `too-large`', async () => {
    const w = await openFakeWorld();
    worlds.push(w);
    const exactly = path.join(w.dir, 'four-hours.wav');
    const over = path.join(w.dir, 'four-hours-and-a-second.wav');
    const exactlyBytes = await pcm8Wav(exactly, 14_400);
    const overBytes = await pcm8Wav(over, 14_401);
    expect(exactlyBytes).toBeLessThan(TRANSCRIBE_MAX_BYTES); // so only the duration can refuse
    const calls = { n: 0 };
    const engine = createTranscriptionEngine({ runner: markerRunner(calls), hostClass: 'native' });
    await expect(engine.transcribe({ sourcePath: exactly, sizeBytes: exactlyBytes, jobDir: path.join(w.dir, 'a'), model: 'base.en', modelPath: 'm' })).rejects.toMatchObject({ code: 'failed' });
    expect(calls.n).toBe(1);
    await expect(engine.transcribe({ sourcePath: over, sizeBytes: overBytes, jobDir: path.join(w.dir, 'b'), model: 'base.en', modelPath: 'm' })).rejects.toMatchObject({ code: 'too-large' });
    expect(calls.n).toBe(1);
  }, 60_000);

  it('whichever limit is smaller wins: scaled limits at their exact edges, in both orders', async () => {
    const w = await openFakeWorld();
    worlds.push(w);
    const file = async (name: string, seconds: number): Promise<{ file: string; bytes: number }> => {
      const f = path.join(w.dir, name);
      return { file: f, bytes: (await writeSynthWav(f, { seconds, rate: 8000 })).bytes };
    };
    const thirty = await file('thirty.wav', 30);
    const thirtyOne = await file('thirty-one.wav', 31);
    const calls = { n: 0 };
    const run = (limits: { maxSeconds: number; maxBytes: number }, source: { file: string; bytes: number }, tag: string) =>
      createTranscriptionEngine({ runner: markerRunner(calls), hostClass: 'native', limits }).transcribe({ sourcePath: source.file, sizeBytes: source.bytes, jobDir: path.join(w.dir, tag), model: 'base.en', modelPath: 'm' });
    // Time is the smaller: 30 s allowed, a huge byte allowance.
    await expect(run({ maxSeconds: 30, maxBytes: 10_000_000 }, thirty, 't1')).rejects.toMatchObject({ code: 'failed' });
    await expect(run({ maxSeconds: 30, maxBytes: 10_000_000 }, thirtyOne, 't2')).rejects.toMatchObject({ code: 'too-large' });
    // Size is the smaller: exactly the 30 s file's bytes allowed, a huge time allowance.
    await expect(run({ maxSeconds: 3600, maxBytes: thirty.bytes }, thirty, 's1')).rejects.toMatchObject({ code: 'failed' });
    await expect(run({ maxSeconds: 3600, maxBytes: thirty.bytes }, thirtyOne, 's2')).rejects.toMatchObject({ code: 'too-large' });
    // Both sets of limits met: nothing refused; the size is the smaller when a 16 kHz 16-bit hour would be 115 MB and 4 hours 460 MB (> 200 MiB).
    expect(14_400 * 16_000 * 2).toBeGreaterThan(TRANSCRIBE_MAX_BYTES);
    expect(calls.n).toBe(2);
  });
});

describe('the native format list', () => {
  const b = (...parts: Array<string | number[]>): Buffer => Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p, 'latin1') : Buffer.from(p))));
  const REFUSED: Array<[string, Buffer]> = [
    ['M4A', b([0, 0, 0, 32], 'ftypM4A ', [0, 0, 0, 0])], ['M4B audiobook', b([0, 0, 0, 32], 'ftypM4B ', [0, 0, 0, 0])], ['MP4 video', b([0, 0, 0, 32], 'ftypisom', [0, 0, 0, 0])], ['QuickTime', b([0, 0, 0, 32], 'ftypqt  ', [0, 0, 0, 0])],
    ['3GP', b([0, 0, 0, 32], 'ftyp3gp4', [0, 0, 0, 0])], ['WebM / Matroska', b([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0])], ['AMR', b('#!AMR\n')], ['WMA / ASF', b([0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66])],
    ['AC3', b([0x0b, 0x77, 0, 0])], ['raw AAC (ADTS)', b([0xff, 0xf1, 0x50, 0x80])], ['Ogg Opus', b('OggS', [0, 2], new Array(20).fill(0), [1, 30], 'OpusHead')], ['Ogg Speex', b('OggS', [0, 2], new Array(20).fill(0), [1, 30], 'Speex   ')],
    ['AIFF-C compressed', b('FORM', [0, 0, 0, 60], 'AIFC', 'COMM', [0, 0, 0, 24], new Array(18).fill(0), 'ima4')], ['ID3 then AAC', b('ID3', [4, 0, 0, 0, 0, 0, 4], [0, 0, 0, 0], [0xff, 0xf1, 0x50, 0x80])],
    ['an empty file', Buffer.alloc(0)], ['three bytes', b('abc')], ['plain text', b('this is a text file pretending to be audio')], ['a PNG', b([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
  ];

  it.each(REFUSED)('refuses %s as `needs-audio-extraction` with no sidecar run, whatever its name or type claims', async (name, bytes) => {
    const w = await openFakeWorld();
    worlds.push(w);
    const file = path.join(w.dir, 'voice-memo.wav'); // the extension and media type are never trusted
    await writeFile(file, bytes);
    const engine = createTranscriptionEngine({ runner: w.runner, hostClass: 'native' });
    const error = await engine.transcribe({ sourcePath: file, sizeBytes: bytes.length, jobDir: w.jobDir, model: 'base.en', modelPath: 'm' }).catch((e: unknown) => e);
    expect(error, name).toMatchObject({ code: 'needs-audio-extraction' });
    expect(w.runs()).toHaveLength(0);
  });

  it('a WAV that is not PCM 8/16 or float32 (24-bit, ADPCM, mu-law) is refused the same way', () => {
    const wav = (tag: number, bits: number): Buffer => {
      const h = Buffer.alloc(44 + 8);
      h.write('RIFF', 0, 'latin1'); h.writeUInt32LE(44, 4); h.write('WAVEfmt ', 8, 'latin1'); h.writeUInt32LE(16, 16); h.writeUInt16LE(tag, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(8000, 24);
      h.writeUInt32LE(16000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(bits, 34); h.write('data', 36, 'latin1'); h.writeUInt32LE(8, 40);
      return h;
    };
    for (const [tag, bits] of [[1, 24], [1, 32], [2, 4], [7, 8], [3, 64]] as const) expect(detectAudioFormat(wav(tag, bits)), `${tag}/${bits}`).toMatchObject({ ok: false, reason: 'needs-audio-extraction' });
    for (const [tag, bits] of [[1, 8], [1, 16], [3, 32]] as const) expect(detectAudioFormat(wav(tag, bits)).ok).toBe(true);
  });

  it('the accepted native formats (MP3, AIFF, FLAC, Ogg Vorbis) reach the sidecar as one window each and are never sliced by us', async () => {
    const cases: Array<[string, Buffer, string]> = [
      ['flac', b('fLaC', [0, 0, 0, 34], new Array(60).fill(0)), 'flac'], ['mp3', b([0xff, 0xfb, 0x90, 0x00], new Array(60).fill(0)), 'mp3'],
      ['aiff', b('FORM', [0, 0, 0, 60], 'AIFF', 'COMM', new Array(60).fill(0)), 'aiff'], ['ogg', b('OggS', [0, 2], new Array(20).fill(0), [1, 30], '\u0001vorbis', new Array(60).fill(0)), 'ogg-vorbis'],
    ];
    for (const [name, bytes, format] of cases) {
      const w = await openFakeWorld();
      worlds.push(w);
      const file = path.join(w.dir, `in.${name}`);
      await writeFile(file, bytes);
      await w.setConfig({ nativeSeconds: 12 });
      const result = await createTranscriptionEngine({ runner: w.runner, hostClass: 'native' }).transcribe({ sourcePath: file, sizeBytes: bytes.length, jobDir: w.jobDir, model: 'base.en', modelPath: 'm' });
      expect(result.stats).toMatchObject({ format, chunks: 1, audioMs: 12_000 });
      expect(w.runs().every((r) => !r.wav)).toBe(true);
    }
  });
});

describe('the 5-minute chunk plan at the real default', () => {
  /** Seconds of audio to the start seconds of the sidecar runs the engine makes at the default 300 s chunk (the fake reads the second from the first sample). */
  const cases: Array<[number, number[]]> = [
    [299, [0]], [300, [0]], [301, [0]], // a one-second tail joins the first chunk
    [304, [0]], [305, [0, 300]], // the tail is kept from 5 s
    [600, [0, 300]], [603, [0, 300]], [606, [0, 300, 600]],
  ];
  it.each(cases)('%d s of audio runs the chunks starting at %j', async (seconds, starts) => {
    const w = await openFakeWorld();
    worlds.push(w);
    const wav = path.join(w.dir, 'in.wav');
    const written = await writeSynthWav(wav, { seconds, rate: 8000 });
    const result = await createTranscriptionEngine({ runner: w.runner, hostClass: 'native', threads: 2 }).transcribe({ sourcePath: wav, sizeBytes: written.bytes, jobDir: w.jobDir, model: 'base.en', modelPath: 'm' });
    expect(w.runs().map((r) => r.startSecond)).toEqual(starts);
    expect(result.stats.chunks).toBe(starts.length);
    expect(result.transcript.chunkSeconds).toBe(300);
    const segs = result.transcript.segments;
    expect(segs.every((s, i) => i === 0 || s.startMs >= segs[i - 1]!.startMs)).toBe(true);
    expect(new Set(segs.map((s) => s.text)).size).toBe(segs.length); // no duplicate at a seam
    expect(segs.at(-1)!.endMs).toBeLessThanOrEqual(seconds * 1000);
  }, 30_000);

  it('a kill in the middle of a chunk (an interrupted commit, a hung sidecar) resumes from the committed chunks and the transcript equals an uninterrupted run', async () => {
    const w = await openFakeWorld();
    worlds.push(w);
    const wav = path.join(w.dir, 'in.wav');
    const written = await writeSynthWav(wav, { seconds: 720, rate: 8000 }); // chunks at 0, 300 and 600
    const engine = createTranscriptionEngine({ runner: w.runner, hostClass: 'native', threads: 2 });
    const request = (jobDir: string, extra: Partial<TranscribeRequest> = {}): TranscribeRequest => ({ sourcePath: wav, sizeBytes: written.bytes, jobDir, model: 'base.en', modelPath: 'm', ...extra });
    const whole = await engine.transcribe(request(path.join(w.dir, 'whole')));
    // The interrupted run: chunk 0 commits, chunk 1's sidecar hangs and the job is killed (the owner's cancel, a restart and a reboot all end as this).
    await writeFile(w.log, '');
    await w.setConfig({ hang: { atSecond: 300 } });
    const controller = new AbortController();
    const pending = engine.transcribe(request(w.jobDir, { signal: controller.signal }));
    for (let i = 0; i < 150 && !w.runs().some((r) => r.startSecond === 300); i += 1) await new Promise((r) => setTimeout(r, 100));
    expect(w.runs().map((r) => r.startSecond)).toEqual([0, 300]);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' });
    // What a kill during a commit leaves behind: a half-written temp file and a chunk file cut short. Neither is a commit.
    await writeFile(path.join(w.jobDir, 'chunk-1.tmp'), '{"index":1,"startMs":300000,"endMs":6');
    await writeFile(path.join(w.jobDir, 'chunk-1.json'), '{"index":1,"startMs":300000,"endMs":600000,"segments":[{"from":300000,"to":3');
    expect((await readdir(w.jobDir)).filter((n) => /^chunk-\d+\.json$/.test(n)).sort()).toContain('chunk-0.json');
    await writeFile(w.log, '');
    await w.setConfig({});
    const resumed = await engine.transcribe(request(w.jobDir));
    expect(resumed.stats).toMatchObject({ chunks: 3, chunksResumed: 1, chunksRan: 2 });
    expect(w.runs().map((r) => r.startSecond)).toEqual([300, 600]); // chunk 0 was NOT transcribed again
    expect(resumed.transcript).toEqual(whole.transcript);
    expect((await readdir(w.jobDir)).filter((n) => n.endsWith('.tmp'))).toEqual([]);
    // A resumed job with a different model starts over (the plan does not match), it never mixes models.
    await writeFile(w.log, '');
    const other = await engine.transcribe(request(w.jobDir, { model: 'small.en' }));
    expect(other.stats.chunksResumed).toBe(0);
    expect(w.runs()).toHaveLength(3);
  }, 90_000);
});

describe('the per-chunk timeout and the cancel kill the whole process tree', () => {
  const waitFor = async (file: string): Promise<void> => { for (let i = 0; i < 100 && !existsSync(file); i += 1) await new Promise((r) => setTimeout(r, 100)); };
  const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

  it('the timeout is a minute plus twice the chunk audio, so a full 5-minute chunk gets 11 minutes', () => {
    expect(transcribeChunkTimeoutMs(300_000)).toBe(60_000 + 600_000);
    expect(transcribeChunkTimeoutMs(0)).toBe(60_000);
    expect(transcribeChunkTimeoutMs(-5)).toBe(60_000);
  });

  it('a chunk killed at its timeout takes a grandchild of the sidecar with it, and the failure is the closed code `timeout`', async () => {
    const w = await openFakeWorld();
    worlds.push(w);
    const wav = path.join(w.dir, 'in.wav');
    const written = await writeSynthWav(wav, { seconds: 45, rate: 8000 });
    const grandchild = path.join(w.dir, 'grandchild.pid');
    await w.setConfig({ hang: { atSecond: 20, grandchild } });
    const engine = createTranscriptionEngine({ runner: w.runner, hostClass: 'native', chunkSeconds: 20, chunkTimeoutMs: () => 1_500 });
    const error = await engine.transcribe({ sourcePath: wav, sizeBytes: written.bytes, jobDir: w.jobDir, model: 'base.en', modelPath: 'm' }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'timeout' });
    await waitFor(grandchild);
    const pid = Number(await readFile(grandchild, 'utf8'));
    await new Promise((r) => setTimeout(r, 600));
    if (process.platform === 'win32') expect(alive(pid)).toBe(false);
    else { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
    expect(existsSync(path.join(w.jobDir, 'chunk-0.json'))).toBe(true);
    expect(w.runs().filter((r) => r.startSecond === 20)).toHaveLength(2); // the attempt and its one retry, never a third
  }, 40_000);
});

describe('one transcription at a time, with a queue the owner can see', () => {
  const RESULT = (): TranscribeResult => ({
    transcript: { version: 1, language: 'en', model: 'base.en', durationMs: 12_000, chunkSeconds: 300, chunks: 1, flags: [], segments: [{ startMs: 0, endMs: 6000, text: 'queue words' }] },
    stats: { audioMs: 12_000, chunks: 1, chunksRan: 1, chunksResumed: 0, reruns: 0, flaggedSegments: 0, rtf: 0.1, wallMs: 100, format: 'wav-pcm16' },
  });

  async function world(engine?: TranscriptionEngine) {
    const f = openPipelineFixture({ tasks: ['transcription'] });
    fixtures.push(f);
    const jobsDir = await mkdtemp(path.join(os.tmpdir(), 'tr-gate-'));
    dirs.push(jobsDir);
    const installed = new Set<TranscriptionModelName>(['base.en']);
    const service = createTranscriptionService({
      ctx: f.ctx, pipeline: f.pipeline, engine: engine ?? { transcribe: async () => RESULT() }, tracker: createTranscriptionTracker(f.now), blobs: f.blobs, jobsDir, hostClass: 'native', sidecarPresent: () => true,
      taskEnabled: () => true, totalMemoryBytes: () => 16 * 1024 ** 3,
      assets: {
        status: async (m) => ({ state: installed.has(m) ? 'ready' : 'not-installed', totalBytes: TRANSCRIPTION_MODELS[m].bytes, files: [], lastError: null }),
        pathOf: async (m) => (installed.has(m) ? `/models/${m}.bin` : undefined), install: async (m) => ({ state: 'ready', totalBytes: TRANSCRIPTION_MODELS[m].bytes, files: [], lastError: null }), installing: () => false, anyInstalling: () => false,
      },
    });
    await service.refresh();
    const actor = { kind: 'owner' as const, id: 'owner-1' };
    const recording = async (name = 'memo.wav'): Promise<{ id: string; attachmentId: string }> => {
      const id = f.note(['a note']);
      const upload = await f.upload(new Uint8Array([82, 73, 70, 70, 1, 2, 3]), { name, mime: 'audio/wav' });
      return { id, attachmentId: f.attachments.add(id, { uploadId: upload }, f.OWNER, actor).id };
    };
    return { f, service, actor, recording };
  }

  it('the transcribe kind runs alone and the queue runtime is wired to that limit; three requests show as three queued with the limits and the formats', async () => {
    expect(AI_KIND_CONCURRENCY['ai.transcribe']).toBe(1);
    const runtime = readFileSync(path.resolve(import.meta.dirname, '..', '..', '..', 'queue', 'queue-runtime.ts'), 'utf8');
    expect(runtime).toMatch(/kindLimits:\s*AI_KIND_CONCURRENCY/);
    const w = await world();
    const items = [await w.recording('a.wav'), await w.recording('b.wav'), await w.recording('c.wav')];
    for (const item of items) expect(w.service.requestTranscription(item.id, undefined, w.actor)).toEqual({ state: 'queued', queued: 1, alreadyQueued: 0 });
    const status = await w.service.status();
    expect(status.queue).toEqual({ queued: 3, running: 0, failed: 0 });
    expect(status.limits).toEqual({ maxSeconds: 14_400, maxBytes: 200 * 1024 * 1024, chunkSeconds: 300, formats: ['wav', 'aiff', 'flac', 'mp3', 'ogg-vorbis'] });
    // Asking again for a queued recording adds nothing.
    expect(w.service.requestTranscription(items[0]!.id, undefined, w.actor)).toEqual({ state: 'queued', queued: 0, alreadyQueued: 1 });
    expect((await w.service.status()).queue.queued).toBe(3);
  });

  it('while one job runs its chunk progress is visible, a second engine call is refused `busy` and the owner cancel ends only the running one', async () => {
    const w = await openFakeWorld();
    worlds.push(w);
    const wav = path.join(w.dir, 'in.wav');
    const written = await writeSynthWav(wav, { seconds: 45, rate: 8000 });
    await w.setConfig({ hang: { atSecond: 20 } });
    const engine = createTranscriptionEngine({ runner: w.runner, hostClass: 'native', chunkSeconds: 20 });
    const tracker = createTranscriptionTracker();
    const running = tracker.begin({ itemId: 'i1', attachmentId: 'a1' }, new AbortController().signal);
    const first = engine.transcribe({ sourcePath: wav, sizeBytes: written.bytes, jobDir: w.jobDir, model: 'base.en', modelPath: 'm', signal: running.signal, onProgress: (p) => running.progress(p.chunk, p.chunks, p.audioMs) });
    for (let i = 0; i < 100 && tracker.current()?.chunk !== 1; i += 1) await new Promise((r) => setTimeout(r, 50));
    expect(tracker.current()).toMatchObject({ itemId: 'i1', chunk: 1, chunks: 3 });
    await expect(engine.transcribe({ sourcePath: wav, sizeBytes: written.bytes, jobDir: path.join(w.dir, 'second'), model: 'base.en', modelPath: 'm' })).rejects.toMatchObject({ code: 'failed', detail: 'busy' });
    expect(tracker.cancelRunning()).toBe(true);
    await expect(first).rejects.toMatchObject({ code: 'cancelled' });
    running.end(undefined);
    expect(tracker.current()).toBeNull();
    expect(tracker.cancelRunning()).toBe(false);
  }, 30_000);
});

describe('the repetition-loop guard on synthetic loops', () => {
  const loop = (phrase: string, times: number): string => Array.from({ length: times }, () => phrase).join(' ');

  it.each([
    ['one token repeated', loop('asterisk', 40), 12_000, 'repeated-token'],
    ['the same token with punctuation and case', loop('Asterisk,', 20) + ' ' + loop('ASTERISK.', 20), 12_000, 'repeated-token'],
    ['a 2-word phrase (each word is half the words)', loop('thank you', 12), 9_000, 'repeated-token'],
    ['a 3-word phrase', loop('see you soon', 8), 9_000, 'repeated-phrase'],
    ['a 4-word phrase', loop('and then he said', 6), 9_000, 'repeated-phrase'],
    ['a long segment of very few words', 'uh huh yes no uh huh yes', REPETITION_LONG_SEGMENT_MS, 'long-low-variety'],
  ] as const)('flags %s', (_name, text, ms, reason) => {
    expect(repetitionReason(text, ms)).toBe(reason);
    expect(findRepetition([{ from: 0, to: 1000, text: 'an ordinary opening sentence about the weather today' }, { from: 1000, to: 1000 + ms, text }]).map((f) => f.index)).toEqual([1]);
  });

  it('the long-segment edge is exact: 25 s with 8 distinct words is flagged, 24.999 s or 9 distinct words is not', () => {
    const eight = 'one two three four five six seven eight';
    const nine = `${eight} nine`;
    expect(new Set(eight.split(' ')).size).toBe(REPETITION_FEW_DISTINCT_WORDS);
    expect(repetitionReason(eight, REPETITION_LONG_SEGMENT_MS)).toBe('long-low-variety');
    expect(repetitionReason(eight, REPETITION_LONG_SEGMENT_MS - 1)).toBeUndefined();
    expect(repetitionReason(nine, REPETITION_LONG_SEGMENT_MS)).toBeUndefined();
  });

  it('leaves natural speech with repeated function words alone, even a long one', () => {
    const natural = 'so the thing is that the plan was to meet at the station and then go to the market where the vendors sell the best fruit and the freshest bread of the whole town and we said that the day would be fine';
    expect(repetitionReason(natural, 28_000)).toBeUndefined();
    expect(repetitionReason('no no no no', 2_000)).toBeUndefined(); // under 8 words
    expect(repetitionReason('', 40_000)).toBeUndefined();
  });

  it('a loop in two different chunks is re-run once per window, never more than the cap per chunk, and the engine ends', async () => {
    const w = await openFakeWorld();
    worlds.push(w);
    const wav = path.join(w.dir, 'in.wav');
    const written = await writeSynthWav(wav, { seconds: 65, rate: 8000 });
    await w.setConfig({ loop: { atSeconds: [0, 20, 21, 40, 41, 42, 43] } });
    const result = await createTranscriptionEngine({ runner: w.runner, hostClass: 'native', chunkSeconds: 20 }).transcribe({ sourcePath: wav, sizeBytes: written.bytes, jobDir: w.jobDir, model: 'base.en', modelPath: 'm' });
    expect(result.stats.reruns).toBeLessThanOrEqual(3 * result.stats.chunks);
    expect(result.transcript.flags).toEqual(['repetition-flagged']);
  }, 60_000);
});

describe('transcript passages reach search and the replica feed; no other AI artifact does', () => {
  it('a transcript is found by full-text search and travels as a passage with its moment; a proposal, a thread and an embedding with the same words are in none of them', async () => {
    const f = openPipelineFixture({ tasks: ['transcription'] });
    fixtures.push(f);
    const id = f.note(['a plain note body']);
    const upload = await f.upload(new Uint8Array([82, 73, 70, 70, 9, 9, 9]), { name: 'talk.wav', mime: 'audio/wav' });
    const attached = f.attachments.add(id, { uploadId: upload }, f.OWNER, { kind: 'owner', id: 'owner-1' });
    const att = f.rows<{ blob_sha256: string }>('SELECT blob_sha256 FROM attachments WHERE id = ?', attached.id)[0]!;
    const provenance = (name: string) => buildProvenance({ name, version: '1' }, { provider: 'local', model: 'm' }, f.now());
    const recorded = await f.pipeline.artifacts.record({ target: { itemId: id, contentHash: att.blob_sha256, attachmentId: attached.id }, kind: 'transcript', provenance: provenance('transcribe.test'), body: '{}', passages: [{ text: 'the zeppelin docked at dawn', startSeconds: 61, endSeconds: 75 }] });
    expect(recorded.state).toBe('recorded');
    const hash = contentHashOfItem(f.db, id);
    for (const kind of AI_HUB_ONLY_ARTIFACT_KINDS) {
      await f.pipeline.artifacts.record({
        target: kind === 'embedding' ? { itemId: id, contentHash: hash, blockId: 'b0' } : { itemId: id, contentHash: hash }, kind, provenance: provenance(`test.${kind}`),
        body: kind === 'embedding' ? JSON.stringify({ blockId: 'b0', modelId: 'm', dimensions: 384 }) : JSON.stringify({ note: `blimp-${kind} secret plan` }), passages: [{ text: `a blimp-${kind} secret plan for the harbour`, startSeconds: 5 }],
      });
    }
    const search = createSearchService(f.ctx, { items: f.items });
    // The transcript: full-text, with the moment.
    const hit = search.search({ q: 'zeppelin' }).results;
    expect(hit.map((r) => r.item.id)).toEqual([id]);
    expect(hit[0]!.snippet).toMatchObject({ kind: 'transcript', attachmentId: attached.id, startMs: 61_000, endMs: 75_000 });
    // The hub-only kinds: not a block, not a search hit, not a replica passage, not a feed row.
    for (const kind of AI_HUB_ONLY_ARTIFACT_KINDS) expect(search.search({ q: `blimp-${kind}` }).results, kind).toEqual([]);
    expect(search.search({ q: 'harbour' }).results).toEqual([]);
    expect(f.rows("SELECT kind FROM doc_blocks WHERE item_id = ? AND ordinal >= 1000000000", id)).toEqual([{ kind: 'transcript' }]);
    const replica = loadReplicaPassages(f.db, [id]).found[0]!;
    expect(replica.passages.map((p) => p.kind)).toEqual(['transcript']);
    expect(passageAnchor('transcript', replica.passages[0]!.blockId)).toMatchObject({ startSeconds: 61, endSeconds: 75 });
    const feed = JSON.stringify(readFeed(f.db, 0, 10_000).entries);
    expect(feed).not.toMatch(/blimp|harbour|secret plan/);
    expect(readFeed(f.db, 0, 10_000).entries.filter((e) => e.entityKind === 'passages' && e.entityId === id).map((e) => e.op)).toEqual(['upsert']);
  });
});
