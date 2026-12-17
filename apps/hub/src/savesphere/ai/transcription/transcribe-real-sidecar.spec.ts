import { existsSync, statSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTranscriptionEngine } from './engine.js';
import { createSidecarRunner } from './sidecar-runner.js';

/**
 * Milestone 1030, OPT-IN: the REAL whisper.cpp b5907 CLI and the `base.en-q5_1` model from the spike's git-ignored downloads
 * (`docs/delivery/spikes/ss5/transcription/{bin,models,corpus}`), on short clips of the spike's synthetic speech (Alice's Adventures in Wonderland, Chapter I). It checks that the engine's 16 kHz mono slices, its
 * offsets and its native-window path produce text that contains the words that were read, in order, with sane timestamps. No WER is computed here; the spike did that. Skipped with a message otherwise.
 */
const spike = path.resolve(import.meta.dirname, '..', '..', '..', '..', '..', '..', 'docs', 'delivery', 'spikes', 'ss5', 'transcription');
const exe = path.join(spike, 'bin', 'b5907', 'Release', process.platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli');
const model = path.join(spike, 'models', 'ggml-base.en-q5_1.bin');
const wav30 = path.join(spike, 'corpus', 'slice-30s.wav');
const stereo = path.join(spike, 'corpus', 'fmt', 'pcm16-44k-stereo.wav');
const mp3 = path.join(spike, 'corpus', 'fmt', 'mp3-128k.mp3');
const present = [exe, model, wav30].every((f) => existsSync(f));
const SKIP_NOTE = 'skipped: the spike whisper binary, model or corpus is not on this machine';

const words = (text: string): string[] => text.toLowerCase().replace(/[^a-z' ]+/g, ' ').split(/\s+/).filter(Boolean);
const inOrder = (haystack: string[], needles: string[]): boolean => { let at = 0; for (const n of needles) { at = haystack.indexOf(n, at); if (at < 0) return false; at += 1; } return true; };
const EXPECTED = ['alice', 'beginning', 'tired', 'sitting', 'sister', 'bank', 'book', 'pictures', 'conversations', 'daisy', 'chain'];

describe.skipIf(!present)(`the real whisper.cpp sidecar (opt-in)${present ? '' : ` (${SKIP_NOTE})`}`, () => {
  const runner = createSidecarRunner({ executable: () => exe });
  const engine = createTranscriptionEngine({ runner, hostClass: 'native', chunkSeconds: 10, threads: 4 });
  const job = async <T>(work: (dir: string) => Promise<T>): Promise<T> => { const dir = await mkdtemp(path.join(os.tmpdir(), 'tr-real-')); try { return await work(dir); } finally { await rm(dir, { recursive: true, force: true }); } };

  it('transcribes a 30 s WAV in three 10 s slices: the words that were read, in order, with monotonic absolute timestamps', async () => {
    await job(async (dir) => {
      const result = await engine.transcribe({ sourcePath: wav30, sizeBytes: statSync(wav30).size, jobDir: dir, model: 'base.en-q5_1', modelPath: model });
      const text = result.transcript.segments.map((s) => s.text).join(' ');
      console.log(`real sidecar WAV: ${result.stats.chunks} chunks, ${result.transcript.segments.length} segments, RTF ${result.stats.rtf}, wall ${result.stats.wallMs} ms`);
      expect(result.stats).toMatchObject({ chunks: 3, chunksRan: 3, format: 'wav-pcm16' });
      expect(inOrder(words(text), EXPECTED)).toBe(true);
      expect(result.transcript.segments.length).toBeGreaterThan(3);
      const segs = result.transcript.segments;
      expect(segs.every((s, i) => i === 0 || s.startMs >= segs[i - 1]!.startMs)).toBe(true);
      expect(segs.at(-1)!.startMs).toBeGreaterThan(20_000);
      expect(segs.at(-1)!.endMs).toBeLessThanOrEqual(30_100);
      expect(result.stats.rtf).toBeGreaterThan(0);
    });
  }, 120_000);

  it.skipIf(!existsSync(stereo))('transcribes 44.1 kHz stereo through the slicer (the same words)', async () => {
    await job(async (dir) => {
      const result = await engine.transcribe({ sourcePath: stereo, sizeBytes: statSync(stereo).size, jobDir: dir, model: 'base.en-q5_1', modelPath: model });
      expect(inOrder(words(result.transcript.segments.map((s) => s.text).join(' ')), EXPECTED.slice(0, 8))).toBe(true);
    });
  }, 180_000);

  it.skipIf(!existsSync(mp3))('transcribes an MP3 natively in windows (no slicing), learning the duration from the sidecar', async () => {
    await job(async (dir) => {
      const native = createTranscriptionEngine({ runner, hostClass: 'native', chunkSeconds: 30, threads: 4 });
      const result = await native.transcribe({ sourcePath: mp3, sizeBytes: statSync(mp3).size, jobDir: dir, model: 'base.en-q5_1', modelPath: model });
      console.log(`real sidecar MP3: ${result.stats.chunks} windows, audio ${result.stats.audioMs} ms, RTF ${result.stats.rtf}`);
      expect(result.stats.format).toBe('mp3');
      expect(result.stats.audioMs).toBeGreaterThan(50_000);
      expect(inOrder(words(result.transcript.segments.map((s) => s.text).join(' ')), EXPECTED.slice(0, 8))).toBe(true);
      const segs = result.transcript.segments;
      expect(segs.every((s, i) => i === 0 || s.startMs >= segs[i - 1]!.startMs)).toBe(true);
    });
  }, 180_000);
});
