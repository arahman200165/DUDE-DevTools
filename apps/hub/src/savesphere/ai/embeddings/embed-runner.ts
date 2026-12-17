import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { WorkerJobError } from '../../../workers/worker-pool.js';
import type { WorkerRunner } from '../../../workers/worker-pool.js';
import {
  EMBEDDING_DIMENSION, EMBED_CHILD_BASE_TIMEOUT_MS, EMBED_CHILD_MAX_PASSAGES, EMBED_CHILD_MAX_TIMEOUT_MS, EMBED_CHUNK_TIMEOUT_MS, EMBED_WORKER_KIND, EMBED_WORKER_MEMORY_MB,
} from './embed-constants.js';
import { EmbedError, capPassageText, embedTexts } from './embed-core.js';
import type { EmbedFailureCode, PassageEmbedder } from './embed-core.js';
import { clampThreads, loadOrt } from './ort-session.js';
import { loadPassageTokenizer } from './tokenize.js';
import type { EmbedWorkerData } from './embed-worker.js';

/**
 * The Hub side of the embedding engine (32-SS5, Milestone 1028; PD-254 as amended by spike 1002). Embedding runs in a CHILD PROCESS of the Hub's worker pool (the 384 MB class), never in the Hub:
 *
 * - **One child at a time.** Calls are serialised here; a request is at most `EMBED_CHILD_MAX_PASSAGES` passages, larger requests are split across children so ONNX Runtime's native memory never accumulates.
 * - **Files, not lines.** The passages go to a file in a private directory under `workDir`, the vectors come back as one float32 file; the directory is removed after every run.
 * - **Timeouts.** A kill after `EMBED_CHILD_BASE_TIMEOUT_MS` plus `EMBED_CHUNK_TIMEOUT_MS` per estimated window (at most 4 minutes), and the child itself ends a request whose window took longer than the per-chunk budget.
 * - **Closed failures.** `EmbedError` carries a closed code and whether another attempt can help: a timeout or a crash is retryable; a missing model, a missing runtime, an out-of-memory kill and an oversized request are not.
 */
export interface ModelPaths { modelPath: string; tokenizerPath: string }

export interface EmbedRunnerOptions {
  workers: WorkerRunner;
  /** A directory the runner may create private per-run directories in. */
  workDir: string;
  /** The verified model files, or undefined while the model is not installed (the runner then fails `model-not-installed` without starting a child). */
  modelPaths: () => ModelPaths | undefined | Promise<ModelPaths | undefined>;
  /** A directory `onnxruntime-node` resolves from (`locateOrtRoot`); undefined when the runtime is not installed. */
  ortRoot: string | undefined;
  /** 2 to 4 (clamped). */
  threads?: number;
  /** The worker kind to run (default `embed.passages`); specs substitute a misbehaving one. */
  kind?: string;
  memoryLimitMb?: number;
}

/** A rough upper bound of the windows in `texts`, for the kill timeout (one window per 1,500 characters, at least one per passage). */
export const estimateWindows = (texts: readonly string[]): number => texts.reduce((sum, text) => sum + Math.max(1, Math.ceil(capPassageText(text).length / 1500)), 0);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const FAILURE_CODES: ReadonlySet<string> = new Set<EmbedFailureCode>(['model-not-installed', 'runtime-missing', 'timeout', 'out-of-memory', 'crashed', 'too-large', 'embed-failed']);

export function createEmbedRunner(options: EmbedRunnerOptions): PassageEmbedder {
  const kind = options.kind ?? EMBED_WORKER_KIND;
  const memoryLimitMb = options.memoryLimitMb ?? EMBED_WORKER_MEMORY_MB;
  const threads = clampThreads(options.threads);
  let tail: Promise<unknown> = Promise.resolve();
  let counter = 0;

  async function runChild(texts: readonly string[], paths: ModelPaths, signal: AbortSignal | undefined): Promise<Float32Array[][]> {
    await mkdir(options.workDir, { recursive: true });
    const dir = await mkdtemp(path.join(options.workDir, 'e-'));
    counter += 1;
    try {
      const inputPath = path.join(dir, 'in.json');
      const outputPath = path.join(dir, 'out.f32');
      await writeFile(inputPath, JSON.stringify({ texts }), 'utf8');
      const timeoutMs = Math.min(EMBED_CHILD_MAX_TIMEOUT_MS, EMBED_CHILD_BASE_TIMEOUT_MS + estimateWindows(texts) * EMBED_CHUNK_TIMEOUT_MS);
      let data: unknown;
      try {
        const result = await options.workers.run(
          {
            jobId: `embed-${process.pid}-${counter}`, kind, attempt: 1, timeoutMs, memoryLimitMb,
            payload: { inputPath, outputPath, modelPath: paths.modelPath, tokenizerPath: paths.tokenizerPath, threads, chunkTimeoutMs: EMBED_CHUNK_TIMEOUT_MS, ...(options.ortRoot === undefined ? {} : { ortRoot: options.ortRoot }) },
          },
          signal === undefined ? {} : { signal },
        );
        data = result.data;
      } catch (error) {
        if (error instanceof WorkerJobError) {
          if (error.code === 'timeout') throw new EmbedError('timeout', true);
          if (error.code === 'oom') throw new EmbedError('out-of-memory', false);
          if (error.code === 'handler-error' && !error.retryable) throw new EmbedError('embed-failed', false);
        }
        throw new EmbedError('crashed', true);
      }
      if (!isRecord(data)) throw new EmbedError('crashed', true);
      if (data['outcome'] === 'failed') {
        const code = typeof data['code'] === 'string' && FAILURE_CODES.has(data['code']) ? (data['code'] as EmbedFailureCode) : 'embed-failed';
        throw new EmbedError(code, data['retryable'] === true);
      }
      const ok = data as unknown as EmbedWorkerData & { outcome: 'ok' };
      const per = Array.isArray(ok.chunksPerPassage) ? ok.chunksPerPassage : undefined;
      if (ok.outcome !== 'ok' || ok.dimension !== EMBEDDING_DIMENSION || per === undefined || per.length !== texts.length || per.some((n) => !Number.isInteger(n) || n < 1)) throw new EmbedError('crashed', true);
      const total = per.reduce((sum, n) => sum + n, 0);
      if ((await stat(outputPath)).size !== total * EMBEDDING_DIMENSION * 4) throw new EmbedError('crashed', true);
      const bytes = await readFile(outputPath);
      const flat = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      let offset = 0;
      return per.map((count) => Array.from({ length: count }, () => { const vector = flat.slice(offset, offset + EMBEDDING_DIMENSION); offset += EMBEDDING_DIMENSION; return vector; }));
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async function embedAll(texts: readonly string[], signal: AbortSignal | undefined): Promise<Float32Array[][]> {
    const paths = await options.modelPaths();
    if (paths === undefined) throw new EmbedError('model-not-installed', false);
    if (options.ortRoot === undefined) throw new EmbedError('runtime-missing', false);
    const out: Float32Array[][] = [];
    for (let start = 0; start < texts.length; start += EMBED_CHILD_MAX_PASSAGES) {
      if (signal?.aborted === true) throw new EmbedError('crashed', true);
      out.push(...(await runChild(texts.slice(start, start + EMBED_CHILD_MAX_PASSAGES), paths, signal)));
    }
    return out;
  }

  return {
    embed: (texts, embedOptions) => {
      const run = tail.then(() => embedAll(texts, embedOptions?.signal));
      tail = run.catch(() => undefined);
      return run;
    },
  };
}

/**
 * An embedder that runs the core IN this process: the specs and the opt-in real-model spec use it, and nothing in the Hub's `run` does (the Hub process never loads ONNX Runtime or the tokenizer; production embeds
 * in the pool's child). It is `runtime-missing` without a runtime root.
 */
export function createInProcessEmbedder(options: { modelPaths: () => ModelPaths | undefined | Promise<ModelPaths | undefined>; ortRoot: string | undefined; threads?: number; chunkTimeoutMs?: number }): PassageEmbedder {
  let tail: Promise<unknown> = Promise.resolve();
  async function embedAll(texts: readonly string[], signal: AbortSignal | undefined): Promise<Float32Array[][]> {
    const paths = await options.modelPaths();
    if (paths === undefined) throw new EmbedError('model-not-installed', false);
    const ort = loadOrt(options.ortRoot);
    if (ort === undefined) throw new EmbedError('runtime-missing', false);
    const tokenizer = await loadPassageTokenizer(paths.tokenizerPath);
    const out: Float32Array[][] = [];
    for (let start = 0; start < texts.length; start += EMBED_CHILD_MAX_PASSAGES) {
      const result = await embedTexts(texts.slice(start, start + EMBED_CHILD_MAX_PASSAGES), { tokenizer, ort, modelPath: paths.modelPath, threads: options.threads, chunkTimeoutMs: options.chunkTimeoutMs ?? 60_000, signal });
      out.push(...result.vectors);
    }
    return out;
  }
  return {
    embed: (texts, embedOptions) => {
      const run = tail.then(() => embedAll(texts, embedOptions?.signal));
      tail = run.catch(() => undefined);
      return run;
    },
  };
}
