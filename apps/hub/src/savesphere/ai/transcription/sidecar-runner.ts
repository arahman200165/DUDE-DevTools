import { spawn } from 'node:child_process';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { isSea } from 'node:sea';
import { killTree } from '../../../workers/worker-pool.js';
import { TRANSCRIBER_DIR, TRANSCRIBER_ENV_ALLOWLIST, TRANSCRIBER_EXE_POSIX, TRANSCRIBER_EXE_WINDOWS, TRANSCRIBE_JSON_CAP_BYTES, TRANSCRIBE_STDERR_CAP_BYTES } from './transcribe-constants.js';

/**
 * The Hub's half of the whisper.cpp sidecar contract (32-SS5, Milestone 1030; PD-254, PD-256), spawned the way the ink-recognition helper is (`savesphere/recognition/windows-ink-engine.ts`):
 *  - **Spawn.** The executable directly (no shell) with an ALLOWLISTED environment (`SystemRoot`, `windir`; the sidecar needs no other variable) plus `TEMP`/`TMP` pointing at the job's scratch directory, that directory as the working
 *    directory, no window, stdin ignored, stdout ignored and stderr captured only up to a small cap (it holds the one `processing ... N sec` line a native-format run needs for the duration).
 *  - **One run = one chunk.** `whisper-cli -m <model> -f <input> -t <threads> -oj -of <base>` writes `<base>.json`; the Hub reads it back (capped) and the caller commits the chunk by atomic rename.
 *  - **The kill.** A per-chunk wall-clock timeout (`timeoutMs`) is THE kill; an abort (the owner's cancel) is the other. Both kill the WHOLE process tree (`killTree`: `taskkill /T /F` on Windows), and the scratch output is removed.
 *  - **Closed failures** (`SidecarError.code`): `sidecar-missing`, `timeout`, `cancelled`, `unreadable-audio` (exit 11: the file is not one the sidecar reads), `sidecar-failed` (any other exit, a missing or invalid JSON).
 *    No path, stderr text or audio content is ever in an error.
 */
export type SidecarErrorCode = 'sidecar-missing' | 'timeout' | 'cancelled' | 'unreadable-audio' | 'sidecar-failed';

export class SidecarError extends Error {
  override readonly name = 'SidecarError';
  constructor(readonly code: SidecarErrorCode) {
    super(`The transcription sidecar failed (${code}).`);
  }
}

export interface SidecarSegment { from: number; to: number; text: string }
export interface SidecarRunRequest {
  modelPath: string;
  inputPath: string;
  /** A fresh directory for this run (working directory and TEMP); the output base is inside it. Removed by the runner. */
  scratchDir: string;
  threads: number;
  /** A window of a native-format file, in milliseconds from its start (the sidecar then seeks); never used on a WAV slice. */
  offsetMs?: number;
  durationMs?: number;
  timeoutMs: number;
  signal?: AbortSignal;
}
export interface SidecarRunResult {
  /** The sidecar's own offsets, milliseconds: relative to the input for a slice, absolute for an `offsetMs` window. */
  segments: SidecarSegment[];
  /** The length of the input as the sidecar decoded it, when it said (`processing '...' (N samples, S sec)`). */
  inputMs: number | undefined;
  wallMs: number;
}

export interface SidecarRunner {
  run(request: SidecarRunRequest): Promise<SidecarRunResult>;
}

type SpawnFn = (file: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

export interface SidecarRunnerOptions {
  /** The sidecar's executable path, read on every run (the folder may appear after start). */
  executable: () => string | undefined;
  /** Specs only: how the executable is launched (a fake is a node script). */
  command?: (executable: string, args: readonly string[]) => { file: string; args: readonly string[] };
  spawn?: SpawnFn;
  exists?: (file: string) => boolean;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
}

const PROCESSING = /processing '.*' \((\d+) samples, ([0-9.]+) sec\)/;

export function parseProcessingLine(stderr: string): number | undefined {
  const match = PROCESSING.exec(stderr);
  if (match === null) return undefined;
  const seconds = Number(match[2]);
  return Number.isFinite(seconds) ? Math.round(seconds * 1000) : undefined;
}

/** Reads whisper's `-oj` document: `transcription[].offsets.from/to` in milliseconds and `text`. Undefined unless it is the expected shape. */
export function parseWhisperJson(text: string): SidecarSegment[] | undefined {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return undefined; }
  if (typeof value !== 'object' || value === null) return undefined;
  const list = (value as Record<string, unknown>)['transcription'];
  if (!Array.isArray(list) || list.length > 100_000) return undefined;
  const out: SidecarSegment[] = [];
  for (const entry of list) {
    if (typeof entry !== 'object' || entry === null) return undefined;
    const e = entry as Record<string, unknown>;
    const offsets = e['offsets'];
    if (typeof offsets !== 'object' || offsets === null || typeof e['text'] !== 'string') return undefined;
    const from = (offsets as Record<string, unknown>)['from'];
    const to = (offsets as Record<string, unknown>)['to'];
    if (typeof from !== 'number' || typeof to !== 'number' || !Number.isFinite(from) || !Number.isFinite(to)) return undefined;
    out.push({ from, to, text: e['text'] });
  }
  return out;
}

export function createSidecarRunner(options: SidecarRunnerOptions): SidecarRunner {
  const spawnFn: SpawnFn = options.spawn ?? ((file, args, o) => spawn(file, [...args], o));
  const exists = options.exists ?? existsSync;
  const now = options.now ?? Date.now;
  const launch = options.command ?? ((executable: string, args: readonly string[]) => ({ file: executable, args }));

  return {
    async run(request) {
      const executable = options.executable();
      if (executable === undefined || !exists(executable)) throw new SidecarError('sidecar-missing');
      if (request.signal?.aborted === true) throw new SidecarError('cancelled');
      await mkdir(request.scratchDir, { recursive: true });
      const base = path.join(request.scratchDir, 'out');
      const started = now();
      try {
        const args = ['-m', request.modelPath, '-f', request.inputPath, '-t', String(Math.max(1, Math.round(request.threads))), '-oj', '-of', base];
        if (request.offsetMs !== undefined) args.push('-ot', String(Math.max(0, Math.round(request.offsetMs))));
        if (request.durationMs !== undefined) args.push('-d', String(Math.max(1, Math.round(request.durationMs))));
        const env: Record<string, string> = {};
        const source = options.env ?? process.env;
        for (const name of TRANSCRIBER_ENV_ALLOWLIST) { const value = source[name]; if (value !== undefined) env[name] = value; }
        env['TEMP'] = request.scratchDir;
        env['TMP'] = request.scratchDir;
        const { file, args: finalArgs } = launch(executable, args);
        const outcome = await new Promise<{ code: number | null; stderr: string; killedFor: 'timeout' | 'cancelled' | undefined; spawnFailed: boolean }>((resolve) => {
          let child: ChildProcess;
          try {
            child = spawnFn(file, finalArgs, { cwd: request.scratchDir, env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
          } catch {
            resolve({ code: null, stderr: '', killedFor: undefined, spawnFailed: true });
            return;
          }
          let killedFor: 'timeout' | 'cancelled' | undefined;
          let spawnFailed = false;
          let stderr = '';
          const kill = (why: 'timeout' | 'cancelled'): void => { if (killedFor !== undefined) return; killedFor = why; killTree(child); };
          const timer = setTimeout(() => kill('timeout'), Math.max(1, request.timeoutMs));
          const onAbort = (): void => kill('cancelled');
          request.signal?.addEventListener('abort', onAbort, { once: true });
          child.stderr?.on('data', (chunk: Buffer) => { if (stderr.length < TRANSCRIBE_STDERR_CAP_BYTES) stderr += chunk.toString('utf8'); });
          child.on('error', () => { spawnFailed = true; });
          child.on('close', (code) => {
            clearTimeout(timer);
            request.signal?.removeEventListener('abort', onAbort);
            resolve({ code, stderr, killedFor, spawnFailed });
          });
        });
        if (outcome.killedFor === 'timeout') throw new SidecarError('timeout');
        if (outcome.killedFor === 'cancelled') throw new SidecarError('cancelled');
        if (outcome.spawnFailed && outcome.code === null) throw new SidecarError('sidecar-missing');
        if (outcome.code === 11) throw new SidecarError('unreadable-audio');
        if (outcome.code !== 0) throw new SidecarError('sidecar-failed');
        const jsonPath = `${base}.json`;
        let segments: SidecarSegment[] | undefined;
        try {
          if ((await stat(jsonPath)).size <= TRANSCRIBE_JSON_CAP_BYTES) segments = parseWhisperJson(await readFile(jsonPath, 'utf8'));
        } catch { segments = undefined; }
        if (segments === undefined) throw new SidecarError('sidecar-failed');
        return { segments, inputMs: parseProcessingLine(outcome.stderr), wallMs: now() - started };
      } finally {
        await rm(request.scratchDir, { recursive: true, force: true }).catch(() => undefined);
      }
    },
  };
}

/**
 * Where the sidecar is looked for (no environment or configuration override: the Hub never launches a program a variable names): `dude-transcriber/` beside the executable in the single-executable Hub and in the Docker image
 * (`/opt/dude-devtools-hub/dude-transcriber`, beside the bundle), and `build/vendor/dude-transcriber/` in the repository when running as a Node process from a build. Undefined when the folder or its executable is missing.
 */
export function locateTranscriber(deps: { platform?: NodeJS.Platform; exists?: (file: string) => boolean; sea?: boolean; execPath?: string; scriptPath?: string } = {}): string | undefined {
  const platform = deps.platform ?? process.platform;
  if (platform !== 'win32' && platform !== 'linux') return undefined;
  const p = platform === 'win32' ? path.win32 : path.posix;
  const exe = platform === 'win32' ? TRANSCRIBER_EXE_WINDOWS : TRANSCRIBER_EXE_POSIX;
  const exists = deps.exists ?? existsSync;
  const script = deps.scriptPath ?? process.argv[1] ?? '.';
  const candidates = (deps.sea ?? isSea())
    ? [p.join(p.dirname(deps.execPath ?? process.execPath), TRANSCRIBER_DIR, exe)]
    : [p.join(p.dirname(script), TRANSCRIBER_DIR, exe), p.resolve(p.dirname(script), '..', '..', 'build', 'vendor', TRANSCRIBER_DIR, exe)];
  return candidates.find((candidate) => exists(candidate));
}
