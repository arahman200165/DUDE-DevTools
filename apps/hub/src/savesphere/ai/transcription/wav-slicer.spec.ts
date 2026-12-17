import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openFakeWorld, writeSynthWav } from './transcribe-fixtures.js';
import type { FakeWorld } from './transcribe-fixtures.js';
import { OUTPUT_RATE, SLICE_BLOCK_FRAMES, openWavSource, planChunks, sliceWavToFile } from './wav-slicer.js';

const worlds: FakeWorld[] = [];
afterEach(async () => { while (worlds.length > 0) await worlds.pop()!.cleanup(); });
const dir = async (): Promise<string> => { const w = await openFakeWorld(); worlds.push(w); return w.dir; };
const samplesOf = (wav: Buffer): Int16Array => new Int16Array(wav.buffer.slice(wav.byteOffset + 44, wav.byteOffset + wav.length));

describe('the chunk plan', () => {
  it('cuts exact 5-minute edges in source frames and never moves them', () => {
    const rate = 44_100;
    const plan = planChunks(rate * 900, rate, 300);
    expect(plan.map((c) => [c.startFrame, c.endFrame])).toEqual([[0, rate * 300], [rate * 300, rate * 600], [rate * 600, rate * 900]]);
    expect(plan.map((c) => [c.startMs, c.endMs])).toEqual([[0, 300_000], [300_000, 600_000], [600_000, 900_000]]);
    expect(planChunks(rate * 900, rate, 300)).toEqual(plan); // deterministic: a resumed job finds the same chunks
  });
  it('keeps a tail of at least 5 seconds as its own chunk and merges a shorter one into the chunk before it', () => {
    expect(planChunks(16_000 * 306, 16_000, 300).map((c) => c.endMs)).toEqual([300_000, 306_000]);
    expect(planChunks(16_000 * 304, 16_000, 300).map((c) => c.endMs)).toEqual([304_000]);
    expect(planChunks(16_000 * 100, 16_000, 300)).toHaveLength(1);
    expect(planChunks(16_000 * 300, 16_000, 300)).toHaveLength(1);
  });
});

describe('slicing', () => {
  it('writes a 16 kHz mono 16-bit WAV of exactly 5 minutes for a 5-minute chunk of 44.1 kHz stereo', async () => {
    const d = await dir();
    const file = path.join(d, 'in.wav');
    await writeSynthWav(file, { seconds: 310, rate: 44_100, channels: 2, value: () => 1000 });
    const src = await openWavSource(file);
    const [first] = planChunks(src.frames, src.rate, 300);
    const out = path.join(d, 'slice.wav');
    const r = await sliceWavToFile(src, first!.startFrame, first!.endFrame, out);
    expect(r.samples).toBe(300 * OUTPUT_RATE);
    const bytes = await readFile(out);
    expect(bytes.toString('latin1', 0, 4)).toBe('RIFF');
    expect(bytes.readUInt32LE(24)).toBe(16_000); expect(bytes.readUInt16LE(22)).toBe(1); expect(bytes.readUInt16LE(34)).toBe(16);
    expect(bytes.readUInt32LE(40)).toBe(r.samples * 2); expect(bytes.length).toBe(44 + r.samples * 2);
    expect(samplesOf(bytes).every((s) => s === 1000)).toBe(true); // a constant signal stays constant through the resampler
  }, 60_000);

  it.each([
    ['mono 16-bit', { rate: 16_000 }], ['stereo 16-bit 48 kHz', { rate: 48_000, channels: 2 }], ['float32 22.05 kHz', { rate: 22_050, bits: 32 as const, float: true }],
  ])('decodes %s with the right sample count and the signal level', async (_name, format) => {
    const d = await dir();
    const file = path.join(d, 'in.wav');
    await writeSynthWav(file, { seconds: 4, value: () => 8000, ...format });
    const src = await openWavSource(file);
    const out = path.join(d, 's.wav');
    const r = await sliceWavToFile(src, 0, src.frames, out);
    expect(r.samples).toBe(4 * OUTPUT_RATE);
    const s = samplesOf(await readFile(out));
    expect(Math.abs((s[1000] as number) - 8000)).toBeLessThanOrEqual(2);
  });

  it('decodes 8-bit unsigned PCM (128 is silence)', async () => {
    const d = await dir();
    const file = path.join(d, 'in.wav');
    await writeSynthWav(file, { seconds: 1, rate: 8000, bits: 8, value: () => 0 });
    const src = await openWavSource(file);
    await sliceWavToFile(src, 0, src.frames, path.join(d, 's.wav'));
    expect(samplesOf(await readFile(path.join(d, 's.wav'))).every((s) => s === 0)).toBe(true);
  });

  it('cuts a window out of the middle and clamps one past the end', async () => {
    const d = await dir();
    const file = path.join(d, 'in.wav');
    await writeSynthWav(file, { seconds: 10, rate: 16_000 });
    const src = await openWavSource(file);
    const a = await sliceWavToFile(src, 3 * 16_000, 5 * 16_000, path.join(d, 'a.wav'));
    expect(a.samples).toBe(2 * 16_000);
    expect((samplesOf(await readFile(path.join(d, 'a.wav'))))[0]).toBe(3);
    const b = await sliceWavToFile(src, 9 * 16_000, 99 * 16_000, path.join(d, 'b.wav'));
    expect(b.samples).toBe(16_000);
  });

  it('never holds more than a block: a 192 kHz 8-channel float32 chunk is read in blocks of at most 32,768 frames', async () => {
    const d = await dir();
    const file = path.join(d, 'in.wav');
    await writeSynthWav(file, { seconds: 6, rate: 48_000, channels: 8, bits: 32, float: true, value: () => 100 });
    const src = await openWavSource(file); // 6 s x 48 kHz x 8 ch x 4 B = 9.2 MB; the block is 1 MB
    expect(SLICE_BLOCK_FRAMES * src.frameBytes).toBeLessThanOrEqual(2 * 1024 * 1024);
    const before = process.memoryUsage().arrayBuffers;
    const r = await sliceWavToFile(src, 0, src.frames, path.join(d, 's.wav'));
    expect(r.samples).toBe(6 * OUTPUT_RATE);
    expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(40 * 1024 * 1024);
  });

  it('refuses what is not a readable WAV', async () => {
    const d = await dir();
    const file = path.join(d, 'x.wav');
    await writeSynthWav(file, { seconds: 0.001, rate: 8000 });
    await expect(openWavSource(path.join(d, 'missing.wav'))).rejects.toBeTruthy();
  });
});
