import { readFile, writeFile } from 'node:fs/promises';
import { PermanentJobError } from '../../../queue/job-error.js';
import type { WorkerJobImplementation } from '../../../workers/job-worker-host.js';
import { EMBEDDING_DIMENSION, EMBED_CHILD_MAX_CHUNKS, EMBED_CHILD_MAX_PASSAGES, EMBED_CHUNK_TIMEOUT_MS, EMBED_WORKER_KIND } from './embed-constants.js';
import { EmbedError, embedTexts } from './embed-core.js';
import type { EmbedFailureCode } from './embed-core.js';
import { loadOrt } from './ort-session.js';
import type { OrtModule } from './ort-session.js';
import { loadPassageTokenizer } from './tokenize.js';
import type { PassageTokenizer } from './tokenize.js';

/**
 * The worker-side code of the embedding engine (32-SS5, Milestone 1028; PD-254 as amended by spike 1002): the implementation of the worker job kind `embed.passages`, registered in `workers/worker-job-handlers.ts`.
 * It is the 384 MB class (`EMBED_WORKER_MEMORY_MB`): the Hub (`embed-runner.ts`) starts it with `--max-old-space-size=384`; ONNX Runtime's own memory is native and that flag does not bound it, which is why the model is
 * given to it by file path and the child ends after one request of at most `EMBED_CHILD_MAX_PASSAGES` passages (the next request starts a fresh process).
 *
 * - **Files, not lines.** The passages are a JSON file in the child's private directory (`{ texts: string[] }`) and the vectors come back as one file of little-endian float32 (windows in order, 384 numbers each); the
 *   answer line is a small closed outcome (`chunksPerPassage` and counts). A result line is capped at 1 MiB, a request of 48 long passages is more than that.
 * - **Outcomes are values.** A missing runtime, a request over the bounds or an engine failure is RETURNED with a closed code, never thrown (a throw is an unexpected failure and is retried).
 * - **No Hub state.** The child has no database, no secret and no network of its own; it reads the model, the tokenizer and the passages it is told about and writes the vectors file.
 */
export interface EmbedWorkerPayload {
  inputPath: string;
  outputPath: string;
  modelPath: string;
  tokenizerPath: string;
  /** A directory `onnxruntime-node` resolves from; absent when the runtime is not installed. */
  ortRoot?: string;
  threads?: number;
  chunkTimeoutMs?: number;
}

export type EmbedWorkerData =
  | { outcome: 'ok'; dimension: number; chunksPerPassage: number[]; chunks: number; contentTokens: number; elapsedMs: number }
  | { outcome: 'failed'; code: EmbedFailureCode; retryable: boolean };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function parsePayload(payload: unknown): EmbedWorkerPayload {
  if (!isRecord(payload)) throw new PermanentJobError('The embedding payload must be an object.');
  for (const key of ['inputPath', 'outputPath', 'modelPath', 'tokenizerPath'] as const) {
    if (typeof payload[key] !== 'string' || (payload[key] as string).length === 0) throw new PermanentJobError('The embedding payload is incomplete.');
  }
  const threads = payload['threads'];
  const chunkTimeoutMs = payload['chunkTimeoutMs'];
  const ortRoot = payload['ortRoot'];
  return {
    inputPath: payload['inputPath'] as string, outputPath: payload['outputPath'] as string, modelPath: payload['modelPath'] as string, tokenizerPath: payload['tokenizerPath'] as string,
    ...(typeof ortRoot === 'string' && ortRoot.length > 0 ? { ortRoot } : {}),
    ...(typeof threads === 'number' && Number.isFinite(threads) ? { threads } : {}),
    ...(typeof chunkTimeoutMs === 'number' && Number.isFinite(chunkTimeoutMs) && chunkTimeoutMs > 0 ? { chunkTimeoutMs } : {}),
  };
}

export interface EmbedWorkerSeams {
  loadOrt?: (root: string | undefined) => OrtModule | undefined;
  loadTokenizer?: (path: string) => Promise<PassageTokenizer>;
}

/** Reads the passages, embeds them and writes the vectors file; the testable heart of the worker (a spec passes a fake runtime and tokenizer). */
export async function runEmbedRequest(payload: EmbedWorkerPayload, seams: EmbedWorkerSeams = {}): Promise<EmbedWorkerData> {
  let parsed: unknown;
  try { parsed = JSON.parse(await readFile(payload.inputPath, 'utf8')); } catch { throw new PermanentJobError('The embedding request file could not be read.'); }
  const texts = isRecord(parsed) ? parsed['texts'] : undefined;
  if (!Array.isArray(texts) || texts.length === 0 || texts.length > EMBED_CHILD_MAX_PASSAGES || texts.some((t) => typeof t !== 'string')) throw new PermanentJobError(`The embedding request must name 1 to ${EMBED_CHILD_MAX_PASSAGES} passages.`);
  const ort = (seams.loadOrt ?? loadOrt)(payload.ortRoot);
  if (ort === undefined) return { outcome: 'failed', code: 'runtime-missing', retryable: false };
  try {
    const tokenizer = await (seams.loadTokenizer ?? loadPassageTokenizer)(payload.tokenizerPath);
    const result = await embedTexts(texts as string[], {
      tokenizer, ort, modelPath: payload.modelPath, threads: payload.threads, chunkTimeoutMs: payload.chunkTimeoutMs ?? EMBED_CHUNK_TIMEOUT_MS, maxChunks: EMBED_CHILD_MAX_CHUNKS,
    });
    const flat = new Float32Array(result.chunks * EMBEDDING_DIMENSION);
    let offset = 0;
    for (const passage of result.vectors) for (const vector of passage) { flat.set(vector, offset); offset += EMBEDDING_DIMENSION; }
    await writeFile(payload.outputPath, new Uint8Array(flat.buffer, flat.byteOffset, flat.byteLength), { flag: 'w' });
    return { outcome: 'ok', dimension: EMBEDDING_DIMENSION, chunksPerPassage: result.vectors.map((p) => p.length), chunks: result.chunks, contentTokens: result.contentTokens, elapsedMs: Math.round(result.elapsedMs) };
  } catch (error) {
    if (error instanceof EmbedError) return { outcome: 'failed', code: error.code, retryable: error.retryable };
    return { outcome: 'failed', code: 'embed-failed', retryable: true };
  }
}

export const embedWorker: WorkerJobImplementation = async ({ payload }) => {
  const data = await runEmbedRequest(parsePayload(payload));
  return { summary: data.outcome === 'ok' ? `${data.chunks} windows embedded.` : `Embedding failed (${data.code}).`, data };
};

export { EMBED_WORKER_KIND };
