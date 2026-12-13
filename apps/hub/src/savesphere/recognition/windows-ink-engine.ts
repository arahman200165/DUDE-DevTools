import { spawn } from 'node:child_process';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { isSea } from 'node:sea';
import type { DecodedStrokeSet, InkRecognizerAvailability, RecognizedInk } from '@dude-devtools/savesphere';
import { killTree } from '../../workers/worker-pool.js';
import type { InkRecognitionEngine } from './engine.js';

/**
 * The Windows ink-recognizer engine (32-SS4, Milestone 984, PD-224, PD-229): `native/dude-recognizer`'s `dude-recognizer.exe`, `Windows.UI.Input.Inking.InkRecognizerContainer`, spawned once per job.
 *
 * The Hub's half of the helper contract (the helper's half is in `native/dude-recognizer/dude-recognizer.cpp`):
 *  - **Spawn.** The executable is started directly (no shell) with an ALLOWLISTED environment (`SystemRoot`, `windir`, `CommonProgramFiles` when present, and `TEMP`/`TMP` pointing at a scratch directory), that scratch directory as its
 *    working directory, no window, stdin and stdout piped and stderr discarded (so no other handle is passed on), and a wall-clock kill of the whole process tree. The helper restores `CommonProgramFiles` and `SystemDrive` itself when
 *    they are missing, so a scrubbed environment still finds the handwriting recognizers.
 *  - **One request in, one answer out.** A JSON request on stdin (`check` or `recognize`), one JSON document on stdout, capped at `OUTPUT_CAP_BYTES`; anything beyond is a kill.
 *  - **Engine unavailable.** ANY non-zero exit (an access violation `0xC0000005` included), a signal, a timeout, output over the cap, output that is not the expected JSON, a missing binary or a helper that reports no usable recognizer
 *    rejects with `InkEngineUnavailableError` (code `engine-unavailable`) and marks the engine `unavailable` for `failureCooldownMs`, so the registry's next selection is Tesseract on the rendered strokes (985) rather than the same crash again.
 *    The error is retryable on purpose: `ink.recognize` has three attempts, and the next one selects the fallback. (`RecognitionUnavailableError` is the framework's permanent "no engine at all" error for the `ocr.*` kinds.)
 *  - **Input errors are not engine errors.** A stroke set over the helper's bounds or holding a non-finite number rejects with `InkEngineInputError` and leaves the engine's availability alone.
 *  - **`available()`** runs the helper's startup `check` (at least one English handwriting recognizer registered; the distinct reason `handwriting-language-feature-missing` otherwise) and caches the answer; it never throws. It is `unavailable` off
 *    Windows and when the binary is missing, without spawning anything.
 */

export const WINDOWS_INK_ENGINE_ID = 'windows-ink-recognizer';
/** The helper protocol version this engine speaks (`"v":1` in every request). It is also the engine's version, so a new helper build is a new processor identity. */
export const WINDOWS_INK_ENGINE_VERSION = '1';
export const DUDE_RECOGNIZER_EXE = 'dude-recognizer.exe';

/** The helper's own bounds (`kMax...` in dude-recognizer.cpp); a stroke set outside them is refused here, before a process is started. */
export const WINDOWS_INK_LIMITS = {
  maxStrokes: 4_000,
  maxPointsPerStroke: 12_000,
  maxTotalPoints: 150_000,
  maxRequestBytes: 16 * 1024 * 1024,
  maxCoordinate: 1_000_000,
  maxStrokeMs: 86_400_000,
  maxStartMs: 100_000_000_000_000,
} as const;
export const WINDOWS_INK_OUTPUT_CAP_BYTES = 4 * 1024 * 1024;
export const WINDOWS_INK_RECOGNIZE_TIMEOUT_MS = 45_000;
export const WINDOWS_INK_CHECK_TIMEOUT_MS = 15_000;
export const WINDOWS_INK_CHECK_TTL_MS = 10 * 60_000;
export const WINDOWS_INK_FAILURE_COOLDOWN_MS = 5 * 60_000;

/** Environment variables the helper may inherit. Everything else is dropped. */
export const WINDOWS_INK_ENV_ALLOWLIST = ['SystemRoot', 'windir', 'CommonProgramFiles'] as const;

export const INK_ENGINE_UNAVAILABLE_REASONS = ['platform', 'helper-missing', 'spawn-failed', 'helper-exit', 'helper-timeout', 'helper-output-too-large', 'helper-output-invalid', 'helper-unavailable', 'aborted'] as const;
export type InkEngineUnavailableReason = (typeof INK_ENGINE_UNAVAILABLE_REASONS)[number];

/** The engine could not give an answer: the caller treats it as "engine unavailable" and falls back. `reason` is a closed word; `detail` never holds stroke data or text. */
export class InkEngineUnavailableError extends Error {
  override readonly name = 'InkEngineUnavailableError';
  readonly code = 'engine-unavailable';
  constructor(readonly reason: InkEngineUnavailableReason, detail: string, readonly helperReason?: string) {
    super(`engine-unavailable: ${detail}`);
  }
}

/** The stroke set cannot be sent to the helper (outside its bounds, or a number that is not finite). The engine itself is fine. */
export class InkEngineInputError extends Error {
  override readonly name = 'InkEngineInputError';
  readonly code = 'input-invalid';
}

type SpawnFn = (file: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

export interface WindowsInkEngineOptions {
  /** Absolute path of `dude-recognizer.exe`. */
  helperPath: string;
  /** Parent of the per-run scratch directories (the helper's working directory and its TEMP). Created on demand, removed after every run. */
  scratchRoot: string;
  /** Specs only: how the helper is launched. Defaults to the helper itself with no arguments; a spec points it at a node script. */
  command?: (helperPath: string) => { file: string; args: readonly string[] };
  /** Specs only: the spawn function (defaults to `child_process.spawn`). */
  spawn?: SpawnFn;
  /** Specs only: file existence (defaults to `fs.existsSync`). */
  exists?: (file: string) => boolean;
  platform?: NodeJS.Platform;
  /** The environment the allowlist is read from (defaults to `process.env`). */
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  recognizeTimeoutMs?: number;
  checkTimeoutMs?: number;
  outputCapBytes?: number;
  checkTtlMs?: number;
  failureCooldownMs?: number;
}

export interface WindowsInkEngine extends InkRecognitionEngine {
  readonly kind: 'windows-ink';
  /** The last reason the engine was unavailable, as a closed word (the helper's own reason when it gave one), or undefined while it is ready or not yet checked. */
  lastUnavailableReason(): string | undefined;
  /** Forgets the cached check and any cooldown (an owner-triggered re-check, and specs). */
  reset(): void;
}

// ---- request and response ----------------------------------------------------------------------------------------------------------------------------------------

interface HelperLine { text: string; strokeIndexes: number[] }
type HelperAnswer =
  | { available: true; recognizer: string; lines: HelperLine[] }
  | { available: false; reason: string };

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

const clamp = (value: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, value));

/** Builds the helper request from a stroke set; returns the request text and, per sent stroke, the index of the input stroke it came from. Refuses what the helper would refuse. */
export function buildRecognizeRequest(set: DecodedStrokeSet): { body: string; sent: number[] } {
  if (set.strokes.length > WINDOWS_INK_LIMITS.maxStrokes) throw new InkEngineInputError(`The note has more than ${WINDOWS_INK_LIMITS.maxStrokes} strokes in one container.`);
  const strokes: Array<{ start: number; x: number[]; y: number[]; t: number[]; pressure: number[] }> = [];
  const sent: number[] = [];
  let total = 0;
  set.strokes.forEach((stroke, index) => {
    const n = stroke.x.length;
    if (n === 0) return;
    if (stroke.y.length !== n || stroke.t.length !== n || stroke.pressure.length !== n) throw new InkEngineInputError('A stroke has columns of different lengths.');
    if (n > WINDOWS_INK_LIMITS.maxPointsPerStroke) throw new InkEngineInputError(`A stroke has more than ${WINDOWS_INK_LIMITS.maxPointsPerStroke} points.`);
    total += n;
    if (total > WINDOWS_INK_LIMITS.maxTotalPoints) throw new InkEngineInputError(`The container has more than ${WINDOWS_INK_LIMITS.maxTotalPoints} points.`);
    if (!finite(stroke.startTime) || ![...stroke.x, ...stroke.y, ...stroke.t, ...stroke.pressure].every(finite)) throw new InkEngineInputError('A stroke holds a number that is not finite.');
    const c = WINDOWS_INK_LIMITS.maxCoordinate;
    strokes.push({
      start: Math.round(clamp(stroke.startTime, 0, WINDOWS_INK_LIMITS.maxStartMs)),
      x: stroke.x.map((v) => clamp(v, -c, c)),
      y: stroke.y.map((v) => clamp(v, -c, c)),
      t: stroke.t.map((v) => Math.round(clamp(v, 0, WINDOWS_INK_LIMITS.maxStrokeMs))),
      pressure: stroke.pressure.map((v) => clamp(v, 0, 1)),
    });
    sent.push(index);
  });
  const body = JSON.stringify({ v: 1, command: 'recognize', strokes });
  if (Buffer.byteLength(body) > WINDOWS_INK_LIMITS.maxRequestBytes) throw new InkEngineInputError('The stroke set is too large to send to the recognizer.');
  return { body, sent };
}

/** Strict reading of the helper's single JSON answer. Undefined for anything else (the caller treats that as "engine unavailable"). */
export function parseHelperAnswer(text: string, command: 'check' | 'recognize'): HelperAnswer | undefined {
  let value: unknown;
  try { value = JSON.parse(text.trim()); } catch { return undefined; }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const o = value as Record<string, unknown>;
  if (o['ok'] !== true || o['command'] !== command || typeof o['available'] !== 'boolean') return undefined;
  if (o['available'] === false) {
    return typeof o['reason'] === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(o['reason']) ? { available: false, reason: o['reason'] } : undefined;
  }
  if (typeof o['recognizer'] !== 'string' || o['recognizer'].length > 200) return undefined;
  const rawLines = o['lines'];
  if (!Array.isArray(rawLines) || rawLines.length > 100_000) return undefined;
  const lines: HelperLine[] = [];
  for (const raw of rawLines) {
    if (typeof raw !== 'object' || raw === null) return undefined;
    const line = raw as Record<string, unknown>;
    const indexes = line['strokeIndexes'];
    if (typeof line['text'] !== 'string' || !Array.isArray(indexes) || indexes.length > WINDOWS_INK_LIMITS.maxStrokes) return undefined;
    if (!indexes.every((i) => Number.isInteger(i) && (i as number) >= 0 && (i as number) < WINDOWS_INK_LIMITS.maxStrokes)) return undefined;
    lines.push({ text: line['text'], strokeIndexes: indexes as number[] });
  }
  if (command === 'check' && lines.length > 0) return undefined;
  return { available: true, recognizer: o['recognizer'], lines };
}

const hex = (code: number): string => `0x${(code >>> 0).toString(16).toUpperCase()}`;

// ---- the engine --------------------------------------------------------------------------------------------------------------------------------------------------

/** The fixed sentences Settings shows for the Windows ink recognizer (Milestone 985): what the startup check found, or the closed reason it is not usable. Never a path, an exit code or stderr. */
const WINDOWS_INK_NOTES: Readonly<Record<string, string>> = {
  'handwriting-language-feature-missing': 'Windows has no handwriting recognizer installed: add the English handwriting language feature in Windows Settings.',
  'english-recognizer-missing': 'Windows has handwriting recognizers, but not an English one.',
  platform: 'The Windows ink recognizer exists only on a Windows Hub.',
  'helper-missing': 'The recognizer helper was not found beside the Hub.',
  'helper-timeout': 'The recognizer helper did not answer in time.',
  'helper-exit': 'The recognizer helper stopped unexpectedly (checked again in a few minutes).',
  'spawn-failed': 'The recognizer helper could not be started.',
};

export function windowsInkStatusNote(cached: { availability: InkRecognizerAvailability; reason?: string } | undefined): string {
  if (cached === undefined) return 'Not checked yet; the check runs when the engine is first needed.';
  if (cached.availability === 'ready') return 'An English handwriting recognizer was found by the startup check; Tesseract on rendered strokes is the fallback.';
  return (cached.reason !== undefined ? WINDOWS_INK_NOTES[cached.reason] : undefined) ?? 'The recognizer helper is not usable right now (checked again in a few minutes).';
}

export function createWindowsInkEngine(options: WindowsInkEngineOptions): WindowsInkEngine {
  const platform = options.platform ?? process.platform;
  const exists = options.exists ?? existsSync;
  const spawnFn: SpawnFn = options.spawn ?? ((file, args, spawnOptions) => spawn(file, [...args], spawnOptions));
  const now = options.now ?? Date.now;
  const env = (): NodeJS.ProcessEnv => options.env ?? process.env;
  const recognizeTimeoutMs = options.recognizeTimeoutMs ?? WINDOWS_INK_RECOGNIZE_TIMEOUT_MS;
  const checkTimeoutMs = options.checkTimeoutMs ?? WINDOWS_INK_CHECK_TIMEOUT_MS;
  const outputCap = options.outputCapBytes ?? WINDOWS_INK_OUTPUT_CAP_BYTES;
  const checkTtlMs = options.checkTtlMs ?? WINDOWS_INK_CHECK_TTL_MS;
  const cooldownMs = options.failureCooldownMs ?? WINDOWS_INK_FAILURE_COOLDOWN_MS;
  const launch = options.command ?? ((helperPath: string) => ({ file: helperPath, args: [] as string[] }));

  let cached: { availability: InkRecognizerAvailability; until: number; reason?: string } | undefined;
  let inFlight: Promise<InkRecognizerAvailability> | undefined;

  const markUnavailable = (reason: string): void => { cached = { availability: 'unavailable', until: now() + cooldownMs, reason }; };

  /** Runs the helper once: spawn, write the request, read one answer, enforce the wall-clock and the output cap. Throws `InkEngineUnavailableError` for every failure. */
  async function runHelper(body: string, command: 'check' | 'recognize', timeoutMs: number, signal?: AbortSignal): Promise<HelperAnswer> {
    if (platform !== 'win32') throw new InkEngineUnavailableError('platform', 'The Windows ink recognizer exists only on a Windows Hub.');
    if (!exists(options.helperPath)) throw new InkEngineUnavailableError('helper-missing', `${DUDE_RECOGNIZER_EXE} was not found beside the Hub.`);
    if (signal?.aborted === true) throw new InkEngineUnavailableError('aborted', 'The recognition run was cancelled.');
    const scratch = path.join(options.scratchRoot, `ink-${randomBytes(6).toString('hex')}`);
    try {
      await mkdir(scratch, { recursive: true });
    } catch {
      throw new InkEngineUnavailableError('spawn-failed', 'The recognizer scratch directory could not be created.');
    }
    try {
      return await new Promise<HelperAnswer>((resolve, reject) => {
        const childEnv: Record<string, string> = {};
        for (const name of WINDOWS_INK_ENV_ALLOWLIST) {
          const value = env()[name];
          if (value !== undefined) childEnv[name] = value;
        }
        childEnv['TEMP'] = scratch;
        childEnv['TMP'] = scratch;
        let child: ChildProcess;
        try {
          const { file, args } = launch(options.helperPath);
          // stdin and stdout are the only handles the helper gets: stderr is discarded, so nothing else of the Hub's is passed on.
          child = spawnFn(file, args, { cwd: scratch, env: childEnv, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
        } catch {
          reject(new InkEngineUnavailableError('spawn-failed', `${DUDE_RECOGNIZER_EXE} could not be started.`));
          return;
        }
        let killedFor: 'timeout' | 'too-large' | 'aborted' | undefined;
        let spawnFailed = false;
        const chunks: Buffer[] = [];
        let received = 0;
        const kill = (why: 'timeout' | 'too-large' | 'aborted'): void => {
          if (killedFor !== undefined) return;
          killedFor = why;
          killTree(child);
        };
        const timer = setTimeout(() => kill('timeout'), Math.max(1, timeoutMs));
        const onAbort = (): void => kill('aborted');
        signal?.addEventListener('abort', onAbort, { once: true });
        child.stdout?.on('data', (chunk: Buffer) => {
          received += chunk.length;
          if (received > outputCap) { kill('too-large'); return; }
          chunks.push(chunk);
        });
        child.stdin?.on('error', () => undefined);
        child.on('error', () => { spawnFailed = true; });
        child.on('close', (code, closeSignal) => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          if (killedFor === 'timeout') { reject(new InkEngineUnavailableError('helper-timeout', `The recognizer did not finish within ${timeoutMs} ms and was stopped.`)); return; }
          if (killedFor === 'too-large') { reject(new InkEngineUnavailableError('helper-output-too-large', 'The recognizer returned more than the output cap and was stopped.')); return; }
          if (killedFor === 'aborted') { reject(new InkEngineUnavailableError('aborted', 'The recognition run was cancelled and the recognizer stopped.')); return; }
          if (spawnFailed && code === null) { reject(new InkEngineUnavailableError('spawn-failed', `${DUDE_RECOGNIZER_EXE} could not be started.`)); return; }
          if (code !== 0) { reject(new InkEngineUnavailableError('helper-exit', `The recognizer exited with ${closeSignal ?? (code === null ? 'no exit code' : `code ${hex(code)}`)}.`)); return; }
          const answer = parseHelperAnswer(Buffer.concat(chunks).toString('utf8'), command);
          if (answer === undefined) { reject(new InkEngineUnavailableError('helper-output-invalid', 'The recognizer answered with something that is not the expected document.')); return; }
          resolve(answer);
        });
        child.stdin?.end(body);
      });
    } finally {
      void rm(scratch, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async function check(): Promise<InkRecognizerAvailability> {
    try {
      const answer = await runHelper(JSON.stringify({ v: 1, command: 'check' }), 'check', checkTimeoutMs);
      if (answer.available) { cached = { availability: 'ready', until: now() + checkTtlMs }; return 'ready'; }
      markUnavailable(answer.reason);
      return 'unavailable';
    } catch (error) {
      markUnavailable(error instanceof InkEngineUnavailableError ? error.reason : 'helper-exit');
      return 'unavailable';
    }
  }

  const engine: WindowsInkEngine = {
    id: WINDOWS_INK_ENGINE_ID,
    version: WINDOWS_INK_ENGINE_VERSION,
    language: 'en',
    source: 'hub',
    kind: 'windows-ink',
    lastUnavailableReason: () => (cached?.availability === 'unavailable' ? cached.reason : undefined),
    statusNote: () => windowsInkStatusNote(cached),
    reset() { cached = undefined; },

    async available() {
      if (platform !== 'win32') return 'unavailable';
      if (!exists(options.helperPath)) { cached = undefined; return 'unavailable'; }
      if (cached !== undefined && now() < cached.until) return cached.availability;
      inFlight ??= check().finally(() => { inFlight = undefined; });
      return inFlight;
    },

    async recognize(strokes, signal): Promise<RecognizedInk> {
      const { body, sent } = buildRecognizeRequest(strokes);
      let answer: HelperAnswer;
      try {
        answer = await runHelper(body, 'recognize', recognizeTimeoutMs, signal);
      } catch (error) {
        if (error instanceof InkEngineUnavailableError && error.reason !== 'aborted') markUnavailable(error.reason);
        throw error;
      }
      if (!answer.available) {
        markUnavailable(answer.reason);
        throw new InkEngineUnavailableError('helper-unavailable', `The recognizer is not usable on this machine (${answer.reason}).`, answer.reason);
      }
      return {
        lines: answer.lines.map((line) => {
          const ids = line.strokeIndexes.map((index) => sent[index]).filter((original): original is number => original !== undefined).map((original) => strokes.strokes[original]?.id).filter((id): id is string => id !== undefined);
          return { text: line.text, strokeIds: ids };
        }),
      };
    },
  };
  return engine;
}

// ---- locating the helper -----------------------------------------------------------------------------------------------------------------------------------------

/**
 * Where `dude-recognizer.exe` is looked for: beside the executable in the single-executable Hub (the installed layout; `hub:stage` copies it there, like `vec0.dll`), and in the repository's `build/` directory (two levels above
 * `dist/hub`) when running as a Node process from a build. There is no environment or configuration override: the Hub never launches a program an environment variable names. Windows only; undefined elsewhere or when
 * the file is not there (the engine is then simply not registered and Tesseract on the rendered strokes is the working path).
 */
export function findRecognizerHelper(deps: { platform?: NodeJS.Platform; exists?: (file: string) => boolean; sea?: boolean; execPath?: string; scriptPath?: string } = {}): string | undefined {
  if ((deps.platform ?? process.platform) !== 'win32') return undefined;
  const exists = deps.exists ?? existsSync;
  const candidate = (deps.sea ?? isSea())
    ? path.win32.join(path.win32.dirname(deps.execPath ?? process.execPath), DUDE_RECOGNIZER_EXE)
    : path.win32.resolve(path.win32.dirname(deps.scriptPath ?? process.argv[1] ?? '.'), '..', '..', 'build', DUDE_RECOGNIZER_EXE);
  return exists(candidate) ? candidate : undefined;
}

/**
 * Registers the Windows ink-recognizer engine into the Hub's ink registry when the helper is installed beside the Hub (Windows only). Scratch directories a previous process left behind are removed first. Returns the engine, or
 * undefined when there is no helper, in which case nothing is registered and the registry is exactly as it was.
 */
export function registerWindowsInkEngine(registry: { register(engine: InkRecognitionEngine): void }, options: { scratchRoot: string; helperPath?: string | undefined }): WindowsInkEngine | undefined {
  const helperPath = options.helperPath ?? findRecognizerHelper();
  if (helperPath === undefined) return undefined;
  try { rmSync(options.scratchRoot, { recursive: true, force: true }); } catch { /* a busy leftover is swept by the next start */ }
  const engine = createWindowsInkEngine({ helperPath, scratchRoot: options.scratchRoot });
  registry.register(engine);
  return engine;
}
