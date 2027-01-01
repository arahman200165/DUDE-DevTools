import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isSea } from 'node:sea';
import path from 'node:path';
import { EMBEDDING_DIMENSION, EMBEDDING_POOLING, EMBED_THREADS_MAX, EMBED_THREADS_MIN, EMBED_WINDOW_TOKENS, ORT_NATIVE_DIR } from './embed-constants.js';

/**
 * The ONNX Runtime session (32-SS5, Milestone 1028; PD-254 and PD-255 as amended by spike 1002). `onnxruntime-node` 1.31.1 (MIT) is a native add-on: it cannot go inside the SEA, so the embed child loads it itself
 * from a directory the Hub names (`loadOrt`), exactly like `@napi-rs/canvas` (`recognition/pdf-page-render.ts`): the `ort-native/` side folder beside the executable in the installed Hub, or the repository
 * `node_modules` in a source or Docker Hub. It is never imported at the top level of anything the Hub process loads.
 *
 * - **By file path.** The model is handed to ONNX Runtime as a PATH: loading from a buffer added about 120 MB of RSS in the spike.
 * - **Batch size 1**, `intraOpNumThreads` 2 to 4 (`clampThreads`), `interOpNumThreads` 1, sequential execution, the CPU provider only (no DirectML: `DirectML.dll` is not staged).
 * - **Pooling.** bge-small-en-v1.5 pools the CLS token (its `1_Pooling/config.json`), then the vector is L2-normalized. `poolAndNormalize` also does the mean pooling of the MiniLM family (the spike's `lib-embed.mjs`
 *   supports both); the production path is CLS.
 * - **Telemetry.** Since 1.31 the official non-Windows builds of ONNX Runtime upload 1DS telemetry by default (the `ort-telemetry` CI capture saw it from the Linux image). The JS API has no option for it; the documented
 *   switch (ONNX Runtime `docs/Privacy.md`) is the environment variable `ORT_DISABLE_TELEMETRY=1`, set before the runtime initializes, so `loadOrt` sets it before it loads the add-on. The CI capture is the proof
 *   (OWED-ORT-TELEMETRY); nothing here claims more than it shows.
 */

/** The slice of the `onnxruntime-node` API this module uses. */
export interface OrtTensorLike { readonly dims: readonly number[]; readonly data: ArrayLike<number> }
export interface OrtSessionLike {
  readonly inputNames: readonly string[];
  readonly outputNames: readonly string[];
  run(feeds: Record<string, unknown>): Promise<Record<string, OrtTensorLike>>;
  release?(): Promise<void>;
}
export interface OrtModule {
  InferenceSession: { create(modelPath: string, options: Record<string, unknown>): Promise<OrtSessionLike> };
  Tensor: new (type: 'int64', data: BigInt64Array, dims: readonly number[]) => unknown;
}

/** Clamps a configured thread count to the 2 to 4 of PD-254 (a non-integer or non-number is the default 4). */
export const clampThreads = (threads: number | undefined): number => (typeof threads === 'number' && Number.isFinite(threads) ? Math.min(EMBED_THREADS_MAX, Math.max(EMBED_THREADS_MIN, Math.trunc(threads))) : EMBED_THREADS_MAX);

/**
 * Where `onnxruntime-node` can be loaded from, mirroring `locatePdfCanvasRoot`: `<directory of the executable>/ort-native` in the single-executable Hub (a directory whose `node_modules` holds `onnxruntime-node` and
 * `onnxruntime-common`; `hub:stage` copies it there), and `<directory of the bundle>/ort-native` in the Docker image, and the repository root (two levels above `dist/hub`) when running as a Node process from a build. No environment or configuration override: the Hub never loads
 * a native add-on from a path an environment variable names. Undefined when it is nowhere.
 */
export function locateOrtRoot(deps: { sea?: boolean; execPath?: string; scriptPath?: string; exists?: (file: string) => boolean } = {}): string | undefined {
  const exists = deps.exists ?? existsSync;
  const holdsRuntime = (root: string): boolean => exists(path.join(root, 'node_modules', 'onnxruntime-node', 'package.json'));
  if (deps.sea ?? isSea()) {
    const root = path.join(path.dirname(deps.execPath ?? process.execPath), ORT_NATIVE_DIR);
    return holdsRuntime(root) ? root : undefined;
  }
  const scriptDir = path.dirname(deps.scriptPath ?? process.argv[1] ?? '.');
  // The Docker image carries the add-on beside the bundle (`<install>/ort-native`, copied by the Dockerfile); a source run resolves it from the repository's `node_modules` two levels above `dist/hub`.
  for (const root of [path.join(scriptDir, ORT_NATIVE_DIR), path.resolve(scriptDir, '..', '..')]) if (holdsRuntime(root)) return root;
  return undefined;
}

/** Loads `onnxruntime-node`, with its telemetry switched off, as `require` would from a file inside `root`. Undefined when it is not there or its native binding does not load (a closed answer: no path or message escapes). */
export function loadOrt(root: string | undefined): OrtModule | undefined {
  if (root === undefined) return undefined;
  // Before the native library loads: it reads this once, when it initializes, and then creates no uploader, event or device id.
  process.env['ORT_DISABLE_TELEMETRY'] = '1';
  try {
    const loaded = createRequire(path.join(root, 'noop.cjs'))('onnxruntime-node') as OrtModule;
    return typeof loaded.InferenceSession?.create === 'function' && typeof loaded.Tensor === 'function' ? loaded : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Pools one sequence's hidden states into a unit vector. `hidden` is the flat `[tokenCount, dimension]` output of one sequence (batch size 1). `cls` takes the first token; `mean` averages the `tokenCount` tokens.
 * The result is L2-normalized (a zero vector stays zero, never NaN).
 */
export function poolAndNormalize(hidden: ArrayLike<number>, tokenCount: number, dimension: number, pooling: 'cls' | 'mean' = EMBEDDING_POOLING): Float32Array {
  const vector = new Float32Array(dimension);
  if (pooling === 'cls') {
    for (let d = 0; d < dimension; d += 1) vector[d] = hidden[d] as number;
  } else {
    for (let t = 0; t < tokenCount; t += 1) for (let d = 0; d < dimension; d += 1) vector[d] = (vector[d] as number) + (hidden[t * dimension + d] as number);
    for (let d = 0; d < dimension; d += 1) vector[d] = (vector[d] as number) / Math.max(1, tokenCount);
  }
  let norm = 0;
  for (let d = 0; d < dimension; d += 1) norm += (vector[d] as number) * (vector[d] as number);
  norm = Math.sqrt(norm);
  if (norm > 0) for (let d = 0; d < dimension; d += 1) vector[d] = (vector[d] as number) / norm;
  return vector;
}

export interface EmbedSession {
  /** Embeds ONE window of token ids (including `[CLS]` and `[SEP]`) at batch size 1; the unit vector, float32. */
  embedWindow(ids: readonly number[]): Promise<Float32Array>;
  release(): Promise<void>;
}

export interface EmbedSessionOptions {
  ort: OrtModule;
  /** The model file's PATH (never its bytes). */
  modelPath: string;
  threads?: number | undefined;
  dimension?: number;
  pooling?: 'cls' | 'mean';
}

export async function createEmbedSession(options: EmbedSessionOptions): Promise<EmbedSession> {
  const { ort } = options;
  const dimension = options.dimension ?? EMBEDDING_DIMENSION;
  const pooling = options.pooling ?? EMBEDDING_POOLING;
  const session = await ort.InferenceSession.create(options.modelPath, {
    graphOptimizationLevel: 'all', executionProviders: ['cpu'], intraOpNumThreads: clampThreads(options.threads), interOpNumThreads: 1, executionMode: 'sequential',
  });
  const hasTypeIds = session.inputNames.includes('token_type_ids');
  const outputName = session.outputNames[0] as string;
  return {
    async embedWindow(ids) {
      if (ids.length < 2 || ids.length > EMBED_WINDOW_TOKENS) throw new RangeError('A window is 2 to 512 tokens.');
      const length = ids.length;
      const inputIds = new BigInt64Array(length);
      const mask = new BigInt64Array(length);
      for (let i = 0; i < length; i += 1) { inputIds[i] = BigInt(ids[i] as number); mask[i] = 1n; }
      const feeds: Record<string, unknown> = { input_ids: new ort.Tensor('int64', inputIds, [1, length]), attention_mask: new ort.Tensor('int64', mask, [1, length]) };
      if (hasTypeIds) feeds['token_type_ids'] = new ort.Tensor('int64', new BigInt64Array(length), [1, length]);
      const out = await session.run(feeds);
      const hidden = out[outputName] as OrtTensorLike;
      return poolAndNormalize(hidden.data, length, dimension, pooling);
    },
    async release() { try { await session.release?.(); } catch { /* already released */ } },
  };
}
