import { readFile } from 'node:fs/promises';
import { EMBEDDING_TOKENIZER_CONFIG, EMBED_CHUNK_TOKENS_MIN, EMBED_CONTENT_TOKENS_MAX, EMBED_TAIL_TOKENS_MIN } from './embed-constants.js';

/**
 * The tokenizer wrapper and the window (32-SS5, Milestone 1028; PD-254 as amended by spike 1002). `@huggingface/tokenizers` 0.2.0 (Apache-2.0, zero dependencies) reads the model's own `tokenizer.json`; the spike
 * compared its ids with an independent WordPiece on 3,264 of 3,264 inputs.
 *
 * The model reads at most 512 tokens including `[CLS]` and `[SEP]`, so a passage has at most 510 content tokens per window. A longer one is split, DETERMINISTICALLY, into windows of 400 to 510 content tokens:
 * each cut is at the last sentence end (`.` `!` `?` `;`) inside the 400 to 510 window, else at 510; and the cut is pulled back so the remainder is never a stub shorter than 64 tokens (a remainder of 511 tokens
 * becomes 447 and 64, not 510 and 1). Each window is wrapped in `[CLS]` and `[SEP]` again. The windows are slices of the token ids, never of the text, so no re-tokenizing and nothing is dropped.
 */
export interface TokenEncoding {
  ids: readonly number[];
  tokens: readonly string[];
}

/** The slice of the `@huggingface/tokenizers` `Tokenizer` this module uses (a spec passes a fake). */
export interface TokenizerLike {
  encode(text: string, options?: { add_special_tokens?: boolean }): TokenEncoding;
}

export interface PassageWindows {
  /** The model input of each window: `[CLS]`, the content ids, `[SEP]`. At least one. */
  windows: number[][];
  /** Content tokens of the whole passage (without `[CLS]` and `[SEP]`). */
  contentTokens: number;
}

export interface PassageTokenizer {
  tokenize(text: string): PassageWindows;
}

const SENTENCE_END = new Set(['.', '!', '?', ';']);

/**
 * The half-open ranges `[start, end)` over `length` content tokens. `isBoundary(i)` says token `i` ends a sentence. Pure and total: the ranges tile `[0, length)` exactly, none is longer than 510, and every range
 * but the last is at least 400 long.
 */
export function splitRanges(length: number, isBoundary: (index: number) => boolean): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let start = 0;
  while (length - start > EMBED_CONTENT_TOKENS_MAX) {
    const remaining = length - start;
    const high = Math.min(EMBED_CONTENT_TOKENS_MAX, remaining - EMBED_TAIL_TOKENS_MIN);
    let cut = high;
    for (let size = high; size >= EMBED_CHUNK_TOKENS_MIN; size -= 1) {
      if (isBoundary(start + size - 1)) { cut = size; break; }
    }
    ranges.push([start, start + cut]);
    start += cut;
  }
  ranges.push([start, length]);
  return ranges;
}

/** Wraps a tokenizer: encodes once with the special tokens, takes the content ids out, and windows them. */
export function createPassageTokenizer(tokenizer: TokenizerLike): PassageTokenizer {
  const marks = tokenizer.encode('');
  const cls = marks.ids[0] as number;
  const sep = marks.ids[marks.ids.length - 1] as number;
  return {
    tokenize(text: string): PassageWindows {
      const encoded = tokenizer.encode(text);
      const ids = encoded.ids.slice(1, -1);
      const tokens = encoded.tokens.slice(1, -1);
      if (ids.length === 0) return { windows: [[cls, sep]], contentTokens: 0 };
      const windows = splitRanges(ids.length, (index) => SENTENCE_END.has(tokens[index] as string)).map(([start, end]) => [cls, ...ids.slice(start, end), sep]);
      return { windows, contentTokens: ids.length };
    },
  };
}

/** Loads the pinned `tokenizer.json` (read from the model directory, verified by `model-assets.ts`) and wraps it. Loaded lazily and only in the embed child and the specs: the Hub process never parses it. */
export async function loadPassageTokenizer(tokenizerPath: string): Promise<PassageTokenizer> {
  const { Tokenizer } = await import('@huggingface/tokenizers');
  const json = JSON.parse(await readFile(tokenizerPath, 'utf8')) as object;
  const tokenizer = new Tokenizer(json, { ...EMBEDDING_TOKENIZER_CONFIG });
  return createPassageTokenizer(tokenizer as unknown as TokenizerLike);
}
