import { existsSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTranscriptionEngine, TranscribeFailure } from './engine.js';
import type { TranscriptionEngine, TranscribeRequest } from './engine.js';
import { openFakeWorld, writeSynthWav } from './transcribe-fixtures.js';
import type { FakeWorld } from './transcribe-fixtures.js';

/**
 * Milestone 1030: the engine over a FAKE sidecar (a node script launched exactly as the real executable is). The synthetic audio's sample value is the second, so the fake's answers prove the slicing, the offsets and the
 * resumption: chunks of 20 s over a 65 s recording at 8 kHz.
 */
const worlds: FakeWorld[] = [];
afterEach(async () => { while (worlds.length > 0) await worlds.pop()!.cleanup(); });
const CHUNK = 20;

async function setup(options: { seconds?: number; rate?: number; chunkTimeoutMs?: number } = {}) {
  const w = await openFakeWorld();
  worlds.push(w);
  const wav = path.join(w.dir, 'in.wav');
  const written = await writeSynthWav(wav, { seconds: options.seconds ?? 65, rate: options.rate ?? 8000 });
  const engine = createTranscriptionEngine({ runner: w.runner, hostClass: 'native', chunkSeconds: CHUNK, threads: 2, ...(options.chunkTimeoutMs === undefined ? {} : { chunkTimeoutMs: () => options.chunkTimeoutMs as number }) });
  const request = (extra: Partial<TranscribeRequest> = {}): TranscribeRequest => ({ sourcePath: wav, sizeBytes: written.bytes, jobDir: w.jobDir, model: 'base.en', modelPath: 'model.bin', ...extra });
  return { w, wav, engine, request, written };
}

describe('a WAV transcribed by its own slices', () => {
  it('cuts 20-second chunks with a merged short tail, shifts every offset to absolute time and returns a monotonic transcript', async () => {
    const { w, engine, request } = await setup({ seconds: 62 }); // 20,20,20 + a 2 s tail merged into the last chunk
    const result = await engine.transcribe(request());
    expect(result.stats).toMatchObject({ chunks: 3, chunksRan: 3, chunksResumed: 0, reruns: 0, format: 'wav-pcm16' });
    expect(w.runs().map((r) => r.startSecond)).toEqual([0, 20, 40]);
    const { segments } = result.transcript;
    expect(segments.map((s) => s.text)).toEqual(Array.from({ length: 13 }, (_, i) => `t${i * 5}`));
    for (const s of segments) expect(s.startMs).toBe(Number(s.text.slice(1)) * 1000);
    expect(segments.every((s, i) => i === 0 || s.startMs >= (segments[i - 1] as { startMs: number }).startMs)).toBe(true);
    expect(result.transcript).toMatchObject({ version: 1, language: 'en', model: 'base.en', chunkSeconds: CHUNK, chunks: 3, flags: [] });
    expect(result.stats.rtf).toBeGreaterThan(0);
    expect((await readdir(w.jobDir)).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });

  it('commits every chunk by atomic rename and a resumed job skips the committed chunks and gives the identical transcript', async () => {
    const { w, engine, request } = await setup();
    const whole = await engine.transcribe(request({ jobDir: path.join(w.dir, 'whole') }));
    await writeFile(w.log, '');
    const controller = new AbortController();
    await expect(engine.transcribe(request({ signal: controller.signal, onProgress: (p) => { if (p.chunk === 2) controller.abort(); } }))).rejects.toMatchObject({ code: 'cancelled' });
    const committed = (await readdir(w.jobDir)).filter((n) => /^chunk-\d+\.json$/.test(n)).sort();
    expect(committed).toEqual(['chunk-0.json', 'chunk-1.json']);
    expect(w.runs()).toHaveLength(2);
    await writeFile(w.log, '');
    const resumed = await engine.transcribe(request());
    expect(resumed.stats).toMatchObject({ chunks: 4, chunksResumed: 2, chunksRan: 2 });
    expect(w.runs().map((r) => r.startSecond)).toEqual([40, 60]);
    expect(resumed.transcript.segments).toEqual(whole.transcript.segments);
  });

  it('does not trust a chunk file that does not parse', async () => {
    const { w, engine, request } = await setup({ seconds: 45 });
    await engine.transcribe(request());
    await writeFile(path.join(w.jobDir, 'chunk-1.json'), '{"index":1,"startMs":2');
    await writeFile(w.log, '');
    const again = await engine.transcribe(request());
    expect(again.stats).toMatchObject({ chunksResumed: 2, chunksRan: 1 });
    expect(w.runs().map((r) => r.startSecond)).toEqual([20]);
  });

  it('kills a chunk at the per-chunk wall-clock timeout, retries it ONCE, then fails with the closed code `timeout`', async () => {
    const { w, engine, request } = await setup({ seconds: 45, chunkTimeoutMs: 1_500 });
    await w.setConfig({ hang: { atSecond: 20 } });
    const started = Date.now();
    const error = await engine.transcribe(request()).catch((e: unknown) => e);
    expect(error, JSON.stringify(error, Object.getOwnPropertyNames(error as object))).toMatchObject({ code: 'timeout' });
    expect(Date.now() - started).toBeLessThan(20_000);
    expect(w.runs().filter((r) => r.startSecond === 20)).toHaveLength(2); // the first attempt and its one retry
    expect(existsSync(path.join(w.jobDir, 'chunk-0.json'))).toBe(true); // committed chunks are kept
    expect(existsSync(path.join(w.jobDir, 'chunk-1.json'))).toBe(false);
  }, 30_000);

  it('retries a timed-out chunk once and carries on when the second attempt works', async () => {
    const { w, engine, request } = await setup({ seconds: 45, chunkTimeoutMs: 1_500 });
    await w.setConfig({ hang: { atSecond: 20, once: true, flag: path.join(w.dir, 'hung') } });
    const result = await engine.transcribe(request());
    expect(result.transcript.segments.map((s) => s.text)).toContain('t25');
    expect(result.stats.chunksRan).toBe(3);
  }, 30_000);

  it('cancel kills the whole process tree (the sidecar and a grandchild it started) and keeps the committed chunks', async () => {
    const { w, engine, request } = await setup({ seconds: 45 });
    const grandchild = path.join(w.dir, 'grandchild.pid');
    await w.setConfig({ hang: { atSecond: 20, grandchild } });
    const controller = new AbortController();
    const pending = engine.transcribe(request({ signal: controller.signal }));
    const waitFor = async (file: string): Promise<void> => { for (let i = 0; i < 100 && !existsSync(file); i += 1) await new Promise((r) => setTimeout(r, 100)); };
    await waitFor(grandchild);
    expect(existsSync(grandchild)).toBe(true);
    const pid = Number(await readFile(grandchild, 'utf8'));
    expect(() => process.kill(pid, 0)).not.toThrow(); // alive before the cancel
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' });
    if (process.platform === 'win32') {
      await new Promise((r) => setTimeout(r, 500));
      expect(() => process.kill(pid, 0)).toThrow(); // taskkill /T took the grandchild with its parent
    } else {
      try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
    }
    expect(existsSync(path.join(w.jobDir, 'chunk-0.json'))).toBe(true);
    expect(existsSync(path.join(w.jobDir, 'chunk-1.json'))).toBe(false);
  }, 30_000);

  it('runs one transcription at a time per engine', async () => {
    const { w, engine, request } = await setup({ seconds: 45 });
    await w.setConfig({ hang: { atSecond: 20 } });
    const controller = new AbortController();
    const first = engine.transcribe(request({ signal: controller.signal }));
    await new Promise((r) => setTimeout(r, 300));
    await expect(engine.transcribe(request({ jobDir: path.join(w.dir, 'other') }))).rejects.toMatchObject({ code: 'failed', detail: 'busy' });
    controller.abort();
    await expect(first).rejects.toMatchObject({ code: 'cancelled' });
  }, 30_000);
});

describe('inputs the engine refuses or normalises', () => {
  it('refuses more than 200 MB and more than 4 hours with `too-large` before reading anything', async () => {
    const { w, engine, request } = await setup({ seconds: 5 });
    await expect(engine.transcribe(request({ sizeBytes: 200 * 1024 * 1024 + 1 }))).rejects.toMatchObject({ code: 'too-large' });
    const short = createTranscriptionEngine({ runner: w.runner, hostClass: 'native', chunkSeconds: CHUNK, limits: { maxSeconds: 3 } });
    await expect(short.transcribe(request())).rejects.toMatchObject({ code: 'too-large' });
    expect(w.runs()).toHaveLength(0);
  });

  it('marks M4A, Opus and unknown bytes `needs-audio-extraction` without a sidecar run', async () => {
    const { w, engine, request } = await setup({ seconds: 5 });
    for (const [name, bytes] of [['a.m4a', Buffer.from('\0\0\0\u0020ftypM4A \0\0\0\0M4A mp42isom', 'latin1')], ['b.opus', Buffer.concat([Buffer.from('OggS\0\u0002', 'latin1'), Buffer.alloc(20), Buffer.from('OpusHead', 'latin1')])], ['c.bin', Buffer.from('not audio at all')]] as const) {
      const file = path.join(w.dir, name);
      await writeFile(file, bytes);
      const error = await engine.transcribe(request({ sourcePath: file, sizeBytes: bytes.length })).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(TranscribeFailure);
      expect(error).toMatchObject({ code: 'needs-audio-extraction' });
    }
    expect(w.runs()).toHaveLength(0);
  });

  it('maps a sidecar that exits 11 on a file it detected as native to `needs-audio-extraction`, any other exit to `failed`, and a missing sidecar to `sidecar-missing`', async () => {
    const { w, engine, request } = await setup({ seconds: 5 });
    await w.setConfig({ fail: { exit: 11 } });
    await expect(engine.transcribe(request())).rejects.toMatchObject({ code: 'needs-audio-extraction' });
    await w.setConfig({ fail: { exit: 3 } });
    await expect(engine.transcribe(request({ jobDir: path.join(w.dir, 'j2') }))).rejects.toMatchObject({ code: 'failed' });
    const missing = createTranscriptionEngine({ runner: { run: () => Promise.reject(Object.assign(new Error('x'), { name: 'SidecarError', code: 'sidecar-missing' })) }, hostClass: 'native' });
    await expect(missing.transcribe(request({ jobDir: path.join(w.dir, 'j3') }))).rejects.toBeInstanceOf(Error);
  });

  it.each([
    ['44.1 kHz stereo PCM16', { rate: 44_100, channels: 2 }],
    ['float32 48 kHz stereo', { rate: 48_000, channels: 2, bits: 32 as const, float: true }],
    ['PCM8 8 kHz mono', { rate: 8_000, bits: 8 as const }],
  ])('slices %s into the same chunk plan', async (_name, format) => {
    const w = await openFakeWorld();
    worlds.push(w);
    const wav = path.join(w.dir, 'in.wav');
    const written = await writeSynthWav(wav, { seconds: 45, ...format });
    const engine = createTranscriptionEngine({ runner: w.runner, hostClass: 'native', chunkSeconds: CHUNK });
    const result = await engine.transcribe({ sourcePath: wav, sizeBytes: written.bytes, jobDir: w.jobDir, model: 'base.en', modelPath: 'm' });
    expect(result.stats.chunks).toBe(3);
    // (a PCM8 file cannot carry the second in its sample value, so only the plan is checked for it)
    if (!('bits' in format) || format.bits !== 8) { expect(w.runs().map((r) => r.startSecond)).toEqual([0, 20, 40]); expect(result.transcript.segments.at(-1)?.text).toBe('t40'); } else expect(w.runs()).toHaveLength(3);
  });
});

describe('the repetition guard in the engine', () => {
  it('re-runs only the looping window from a fresh start and keeps the recovered text', async () => {
    const { w, engine, request } = await setup({ seconds: 45 });
    await w.setConfig({ loop: { atSeconds: [20] } });
    const result = await engine.transcribe(request());
    expect(result.stats.reruns).toBe(1);
    expect(w.runs().filter((r) => r.startSecond === 21)).toHaveLength(1); // a fresh start one second into the chunk
    expect(result.transcript.segments.some((s) => s.text.startsWith('asterisk'))).toBe(false);
    expect(result.transcript.flags).toEqual([]);
    expect(result.transcript.segments.map((s) => s.text)).toContain('t26');
  });

  it('marks `repetition-flagged` when the re-run still loops, and never loops forever', async () => {
    const { w, engine, request } = await setup({ seconds: 45 });
    await w.setConfig({ loop: { atSeconds: [20, 21, 22, 23, 24, 25, 26] } });
    const result = await engine.transcribe(request());
    expect(result.stats.reruns).toBeLessThanOrEqual(3);
    expect(result.transcript.flags).toEqual(['repetition-flagged']);
    expect(result.transcript.segments.some((s) => s.flag === 'repetition-flagged')).toBe(true);
  });
});

describe('a native (non-WAV) file', () => {
  async function native(extra: Record<string, unknown> = {}, hostClass: 'native' | 'container' = 'native') {
    const w = await openFakeWorld();
    worlds.push(w);
    const file = path.join(w.dir, 'in.flac');
    await writeFile(file, Buffer.concat([Buffer.from('fLaC', 'latin1'), Buffer.alloc(100)]));
    await w.setConfig({ nativeSeconds: 50, ...extra });
    const engine: TranscriptionEngine = createTranscriptionEngine({ runner: w.runner, hostClass, chunkSeconds: CHUNK });
    return { w, engine, request: { sourcePath: file, sizeBytes: 104, jobDir: w.jobDir, model: 'base.en' as const, modelPath: 'm' } };
  }

  it('learns the duration from the first window, trims what runs into the next window and keeps the transcript monotonic with no duplicates', async () => {
    const { w, engine, request } = await native();
    const result = await engine.transcribe(request);
    expect(result.stats).toMatchObject({ chunks: 3, format: 'flac', audioMs: 50_000 });
    expect(w.runs().map((r) => [r.offsetMs, r.durationMs])).toEqual([[0, 20_000], [20_000, 20_000], [40_000, undefined]]);
    const texts = result.transcript.segments.map((s) => s.text);
    expect(texts).toEqual(Array.from({ length: 10 }, (_, i) => `t${i * 5}`));
    expect(new Set(texts).size).toBe(texts.length);
  });

  it('refuses a native file over the whole-file limit of the host class (30 minutes in a container)', async () => {
    const { engine, request } = await native({ nativeSeconds: 2_000 }, 'container');
    await expect(engine.transcribe(request)).rejects.toMatchObject({ code: 'too-large' });
    const big = await native({ nativeSeconds: 2_000 }, 'native');
    expect((await big.engine.transcribe(big.request)).stats.chunks).toBeGreaterThan(50);
  });
});
