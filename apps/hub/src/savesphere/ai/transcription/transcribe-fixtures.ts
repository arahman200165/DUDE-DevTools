import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createSidecarRunner } from './sidecar-runner.js';
import type { SidecarRunner } from './sidecar-runner.js';

/** Spec helpers of Milestone 1030: synthetic WAV and native-format files, and a runner over the fake sidecar (`fake-whisper.mjs`, a node script launched the way the real executable is). */
const FAKE = path.join(import.meta.dirname, 'fake-whisper.mjs');

export interface SynthWavOptions { seconds: number; rate?: number; channels?: number; bits?: 8 | 16 | 32; float?: boolean; value?: (second: number) => number }

/** A WAV whose sample value is `value(second)` (default: the whole second), so a slice's first sample tells which second it starts at. Written to `file`. */
export async function writeSynthWav(file: string, o: SynthWavOptions): Promise<{ bytes: number; frames: number }> {
  const rate = o.rate ?? 8000;
  const channels = o.channels ?? 1;
  const bits = o.bits ?? 16;
  const frames = Math.round(o.seconds * rate);
  const bytesPer = bits / 8;
  const data = Buffer.alloc(frames * channels * bytesPer);
  const value = o.value ?? ((s: number) => Math.floor(s));
  for (let f = 0; f < frames; f += 1) {
    const v = value(f / rate);
    for (let c = 0; c < channels; c += 1) {
      const at = (f * channels + c) * bytesPer;
      if (o.float === true) data.writeFloatLE(v / 32768, at);
      else if (bits === 16) data.writeInt16LE(v, at);
      else if (bits === 8) data.writeUInt8(Math.max(0, Math.min(255, Math.round(v / 256 * 128 + 128))), at);
    }
  }
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'latin1'); h.writeUInt32LE(36 + data.length, 4); h.write('WAVEfmt ', 8, 'latin1'); h.writeUInt32LE(16, 16); h.writeUInt16LE(o.float === true ? 3 : 1, 20); h.writeUInt16LE(channels, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * channels * bytesPer, 28); h.writeUInt16LE(channels * bytesPer, 32); h.writeUInt16LE(bits, 34); h.write('data', 36, 'latin1'); h.writeUInt32LE(data.length, 40);
  await writeFile(file, Buffer.concat([h, data]));
  return { bytes: h.length + data.length, frames };
}

export interface FakeWorld { dir: string; cleanup(): Promise<void>; configFile: string; log: string; setConfig(config: Record<string, unknown>): Promise<void>; runner: SidecarRunner; jobDir: string; runs(): Array<{ startSecond: number; offsetMs: number; durationMs?: number; wav: boolean; lengthMs: number }> }

export async function openFakeWorld(): Promise<FakeWorld> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tr-spec-'));
  const configFile = path.join(dir, 'fake.json');
  const log = path.join(dir, 'runs.log');
  const jobDir = path.join(dir, 'job');
  await mkdir(jobDir, { recursive: true });
  const setConfig = async (config: Record<string, unknown>): Promise<void> => { await writeFile(configFile, JSON.stringify({ log, ...config })); };
  await setConfig({});
  const runner = createSidecarRunner({
    executable: () => FAKE, exists: () => true,
    command: (_exe, args) => ({ file: process.execPath, args: [FAKE, configFile, ...args] }),
  });
  const runs = (): ReturnType<FakeWorld['runs']> => {
    try { return readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l: string) => JSON.parse(l)); } catch { return []; }
  };
  return { dir, configFile, log, jobDir, setConfig, runner, runs, cleanup: () => rm(dir, { recursive: true, force: true }) };
}
