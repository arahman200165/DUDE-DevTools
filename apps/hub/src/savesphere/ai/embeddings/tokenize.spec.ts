import { describe, expect, it } from 'vitest';
import { EMBED_CHUNK_TOKENS_MIN, EMBED_CONTENT_TOKENS_MAX, EMBED_TAIL_TOKENS_MIN } from './embed-constants.js';
import { createPassageTokenizer, splitRanges } from './tokenize.js';
import type { TokenizerLike } from './tokenize.js';

/** Milestone 1028 (PD-254): the 512-token window and the deterministic split of a long passage into 400 to 510 content tokens. */
const tiles = (ranges: Array<[number, number]>, length: number): boolean => ranges[0]![0] === 0 && ranges.at(-1)![1] === length && ranges.every((r, i) => i === 0 || r[0] === ranges[i - 1]![1]);

describe('splitRanges', () => {
  it('keeps a passage that fits one window whole (up to 510 content tokens)', () => {
    expect(splitRanges(0, () => false)).toEqual([[0, 0]]);
    expect(splitRanges(37, () => false)).toEqual([[0, 37]]);
    expect(splitRanges(510, () => false)).toEqual([[0, 510]]);
  });

  it('splits at 510 when there is no sentence end, and never leaves a stub shorter than 64 tokens', () => {
    expect(splitRanges(511, () => false)).toEqual([[0, 447], [447, 511]]);
    expect(splitRanges(573, () => false)).toEqual([[0, 509], [509, 573]]);
    expect(splitRanges(574, () => false)).toEqual([[0, 510], [510, 574]]);
    expect(splitRanges(1200, () => false)).toEqual([[0, 510], [510, 1020], [1020, 1200]]);
  });

  it('cuts at the last sentence end inside the 400 to 510 window', () => {
    // Token 449 (the 450th) and token 420 end sentences: the cut is after the later one.
    expect(splitRanges(900, (i) => i === 449 || i === 420)).toEqual([[0, 450], [450, 900]]);
    // A sentence end before the window (token 100) is ignored.
    expect(splitRanges(900, (i) => i === 100)).toEqual([[0, 510], [510, 900]]);
    // One right at the end of the window is taken.
    expect(splitRanges(900, (i) => i === 509)).toEqual([[0, 510], [510, 900]]);
  });

  it('always tiles the passage, with windows of at most 510 and every window but the last at least 400, for every length', () => {
    for (let length = 1; length <= 3000; length += 7) {
      for (const boundary of [() => false, (i: number) => i % 97 === 0, (i: number) => i % 411 === 5]) {
        const ranges = splitRanges(length, boundary);
        expect(tiles(ranges, length), `${length}`).toBe(true);
        ranges.forEach(([a, b], i) => {
          expect(b - a).toBeLessThanOrEqual(EMBED_CONTENT_TOKENS_MAX);
          if (i < ranges.length - 1) expect(b - a).toBeGreaterThanOrEqual(EMBED_CHUNK_TOKENS_MIN);
          if (i === ranges.length - 1 && ranges.length > 1) expect(b - a).toBeGreaterThanOrEqual(EMBED_TAIL_TOKENS_MIN);
        });
      }
    }
  });

  it('is deterministic', () => {
    const boundary = (i: number): boolean => i % 131 === 3;
    expect(splitRanges(2500, boundary)).toEqual(splitRanges(2500, boundary));
  });
});

/** A fake tokenizer: one token per character, ids 1000 + code, `[CLS]` 101 and `[SEP]` 102. */
const fake: TokenizerLike = {
  encode(text) {
    const chars = [...text];
    return { ids: [101, ...chars.map((c) => 1000 + c.charCodeAt(0)), 102], tokens: ['[CLS]', ...chars, '[SEP]'] };
  },
};

describe('createPassageTokenizer', () => {
  it('wraps every window in [CLS] and [SEP], never drops a token, and splits at a sentence end', () => {
    const tokenizer = createPassageTokenizer(fake);
    const short = tokenizer.tokenize('hi');
    expect(short).toEqual({ windows: [[101, 1000 + 104, 1000 + 105, 102]], contentTokens: 2 });
    expect(tokenizer.tokenize('')).toEqual({ windows: [[101, 102]], contentTokens: 0 });
    const text = `${'a'.repeat(449)}.${'b'.repeat(500)}`; // 950 tokens; the sentence ends at token 449
    const { windows, contentTokens } = tokenizer.tokenize(text);
    expect(contentTokens).toBe(950);
    expect(windows.map((w) => w.length - 2)).toEqual([450, 500]);
    for (const w of windows) { expect(w[0]).toBe(101); expect(w.at(-1)).toBe(102); expect(w.length).toBeLessThanOrEqual(512); }
    expect(windows.flatMap((w) => w.slice(1, -1))).toEqual([...text].map((c) => 1000 + c.charCodeAt(0)));
  });
});
