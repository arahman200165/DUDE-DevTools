import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createSidecarRunner, locateTranscriber, parseProcessingLine, parseWhisperJson } from './sidecar-runner.js';
import { openFakeWorld, writeSynthWav } from './transcribe-fixtures.js';

describe('reading the sidecar', () => {
  it('parses the `-oj` document (ms offsets) and rejects anything else', () => {
    expect(parseWhisperJson(JSON.stringify({ transcription: [{ offsets: { from: 0, to: 5440 }, text: ' Alice was' }] }))).toEqual([{ from: 0, to: 5440, text: ' Alice was' }]);
    for (const bad of ['', 'nope', '[]', '{"transcription":1}', '{"transcription":[{"offsets":{"from":"0","to":1},"text":"x"}]}', '{"transcription":[{"offsets":{"from":0,"to":1}}]}']) expect(parseWhisperJson(bad), bad).toBeUndefined();
  });
  it('reads the duration from the `processing` line', () => {
    expect(parseProcessingLine("main: processing 'a b.mp3' (960000 samples, 60.0 sec), 4 threads, 1 processors")).toBe(60_000);
    expect(parseProcessingLine('nothing here')).toBeUndefined();
  });
});

describe('locating the sidecar', () => {
  it('looks beside the executable in a SEA and beside the bundle or in build/vendor otherwise; Windows and Linux only', () => {
    expect(locateTranscriber({ platform: 'win32', sea: true, execPath: 'C:\\Hub\\dude-devtools-hub.exe', exists: (f) => f === 'C:\\Hub\\dude-transcriber\\whisper-cli.exe' })).toBe('C:\\Hub\\dude-transcriber\\whisper-cli.exe');
    expect(locateTranscriber({ platform: 'linux', sea: false, scriptPath: '/opt/dude-devtools-hub/dude-devtools-hub.cjs', exists: (f) => f === '/opt/dude-devtools-hub/dude-transcriber/whisper-cli' })).toBe('/opt/dude-devtools-hub/dude-transcriber/whisper-cli');
    expect(locateTranscriber({ platform: 'win32', sea: false, scriptPath: 'C:\\r\\dist\\hub\\hub.cjs', exists: (f) => f === 'C:\\r\\build\\vendor\\dude-transcriber\\whisper-cli.exe' })).toBe('C:\\r\\build\\vendor\\dude-transcriber\\whisper-cli.exe');
    expect(locateTranscriber({ platform: 'win32', sea: true, execPath: 'C:\\Hub\\h.exe', exists: () => false })).toBeUndefined();
    expect(locateTranscriber({ platform: 'darwin', exists: () => true })).toBeUndefined();
  });
});

describe('running it', () => {
  it('fails `sidecar-missing` without an executable and never starts anything', async () => {
    const w = await openFakeWorld();
    try {
      const request = { modelPath: 'm', inputPath: 'i', scratchDir: path.join(w.dir, 's'), threads: 1, timeoutMs: 1000 };
      await expect(createSidecarRunner({ executable: () => undefined }).run(request)).rejects.toMatchObject({ code: 'sidecar-missing' });
      await expect(createSidecarRunner({ executable: () => 'C:\\nope\\whisper-cli.exe', exists: () => false }).run(request)).rejects.toMatchObject({ code: 'sidecar-missing' });
    } finally { await w.cleanup(); }
  });

  it('hands the sidecar only an allowlisted environment (no secret) and removes its scratch directory', async () => {
    const w = await openFakeWorld();
    try {
      const seen: Array<NodeJS.ProcessEnv | undefined> = [];
      const runner = createSidecarRunner({
        executable: () => 'x', exists: () => true, env: { SystemRoot: 'C:\\Windows', DUDE_SECRET: 'nope', PATH: 'p' },
        command: (_e, args) => ({ file: process.execPath, args: [path.join(import.meta.dirname, 'fake-whisper.mjs'), w.configFile, ...args] }),
        spawn: (file, args, options) => { seen.push(options.env); return spawn(file, [...args], options); },
      });
      const wavPath = path.join(w.dir, 'in.wav');
      await writeSynthWav(wavPath, { seconds: 2, rate: 16_000 });
      const scratch = path.join(w.dir, 'scratch');
      const result = await runner.run({ modelPath: 'm', inputPath: wavPath, scratchDir: scratch, threads: 2, timeoutMs: 20_000 });
      expect(result.segments.length).toBeGreaterThan(0);
      expect(Object.keys(seen[0] ?? {}).sort()).toEqual(['SystemRoot', 'TEMP', 'TMP']);
      expect(existsSync(scratch)).toBe(false);
    } finally { await w.cleanup(); }
  }, 30_000);
});
