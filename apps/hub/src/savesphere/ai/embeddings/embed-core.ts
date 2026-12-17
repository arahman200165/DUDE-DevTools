import { EMBED_CHILD_MAX_CHUNKS, EMBED_PASSAGE_MAX_CHARS } from './embed-constants.js';
import { createEmbedSession } from './ort-session.js';
import type { OrtModule } from './ort-session.js';
import type { PassageTokenizer } from './tokenize.js';

/**
 * The embedding engine's shared core (32-SS5, Milestone 1028): text in, unit vectors out. It is what the embed child runs (`embed-worker.ts`) and what an in-process embedder (specs, the real-model spec) runs, so
 * the two cannot differ. Nothing here touches the Hub, a database or the network.
 */
export type EmbedFailureCode = 'model-not-installed' | 'runtime-missing' | 'timeout' | 'out-of-memory' | 'crashed' | 'too-large' | 'embed-failed';

/** An embedding attempt that produced no vectors. `retryable` says whether another attempt can help. */
export class EmbedError extends Error {
  override readonly name = 'EmbedError';
  constructor(readonly code: EmbedFailureCode, readonly retryable: boolean) {
    super(`The embedding engine failed (${code}).`);
  }
}

export interface EmbedOptions {
  signal?: AbortSignal | undefined;
}

/** What the `ai.embed` processor embeds with: the unit vectors (float32, one per window) of each passage, in order. A passage over the cap is embedded up to the cap only. */
export interface PassageEmbedder {
  embed(texts: readonly string[], options?: EmbedOptions): Promise<Float32Array[][]>;
}

/** The text that is embedded: the first `EMBED_PASSAGE_MAX_CHARS` characters (the PD-254 cap; a surrogate pair is not cut in half). */
export function capPassageText(text: string): string {
  if (text.length <= EMBED_PASSAGE_MAX_CHARS) return text;
  const end = EMBED_PASSAGE_MAX_CHARS;
  const code = text.charCodeAt(end - 1);
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? end - 1 : end);
}

export interface EmbedCoreDeps {
  tokenizer: PassageTokenizer;
  ort: OrtModule;
  modelPath: string;
  threads?: number | undefined;
  /** A wall-clock budget for one window; exceeded, the attempt ends `timeout` (the next window is not started). */
  chunkTimeoutMs: number;
  maxChunks?: number;
  now?: () => number;
  signal?: AbortSignal | undefined;
}

export interface EmbedCoreResult { vectors: Float32Array[][]; chunks: number; contentTokens: number; elapsedMs: number }

/** Tokenizes every passage, windows it, and embeds the windows one at a time (batch size 1). Throws `EmbedError`. */
export async function embedTexts(texts: readonly string[], deps: EmbedCoreDeps): Promise<EmbedCoreResult> {
  const now = deps.now ?? (() => performance.now());
  const started = now();
  const windows = texts.map((text) => deps.tokenizer.tokenize(capPassageText(text)));
  const total = windows.reduce((sum, w) => sum + w.windows.length, 0);
  if (total > (deps.maxChunks ?? EMBED_CHILD_MAX_CHUNKS)) throw new EmbedError('too-large', false);
  const session = await createEmbedSession({ ort: deps.ort, modelPath: deps.modelPath, ...(deps.threads === undefined ? {} : { threads: deps.threads }) });
  try {
    const vectors: Float32Array[][] = [];
    for (const passage of windows) {
      const own: Float32Array[] = [];
      for (const ids of passage.windows) {
        if (deps.signal?.aborted === true) throw new EmbedError('crashed', true);
        const before = now();
        own.push(await session.embedWindow(ids));
        if (now() - before > deps.chunkTimeoutMs) throw new EmbedError('timeout', true);
      }
      vectors.push(own);
    }
    return { vectors, chunks: total, contentTokens: windows.reduce((sum, w) => sum + w.contentTokens, 0), elapsedMs: now() - started };
  } catch (error) {
    if (error instanceof EmbedError) throw error;
    throw new EmbedError('embed-failed', true);
  } finally {
    await session.release();
  }
}
