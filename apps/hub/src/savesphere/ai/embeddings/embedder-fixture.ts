import { fakeEmbedding } from '@dude-devtools/savesphere-ai';
import { EmbedError, capPassageText } from './embed-core.js';
import type { EmbedFailureCode, PassageEmbedder } from './embed-core.js';

/**
 * Test-only embedders (never imported by production code): a deterministic one over the `savesphere-ai` fake provider's hash-based unit vectors (`fakeEmbedding`: words that two texts share make them closer), so the
 * processor, the backfill and the kNN can run end to end with no model and no native runtime. A passage longer than `windowChars` is split into windows of that many characters (a stand-in for the token windows).
 */
export interface FakeEmbedder extends PassageEmbedder {
  /** Every `embed` call's texts, in order. */
  readonly calls: string[][];
  /** The next call throws this failure once (then it clears). */
  failNext(code: EmbedFailureCode, retryable?: boolean): void;
}

export function createFakeEmbedder(options: { windowChars?: number } = {}): FakeEmbedder {
  const windowChars = options.windowChars ?? 1000;
  const calls: string[][] = [];
  let failure: { code: EmbedFailureCode; retryable: boolean } | undefined;
  return {
    calls,
    failNext(code, retryable = false) { failure = { code, retryable }; },
    async embed(texts) {
      calls.push([...texts]);
      if (failure !== undefined) { const f = failure; failure = undefined; throw new EmbedError(f.code, f.retryable); }
      return texts.map((text) => {
        const capped = capPassageText(text);
        const pieces: string[] = [];
        for (let i = 0; i < capped.length; i += windowChars) pieces.push(capped.slice(i, i + windowChars));
        return (pieces.length === 0 ? [''] : pieces).map((piece) => Float32Array.from(fakeEmbedding(piece)));
      });
    },
  };
}
