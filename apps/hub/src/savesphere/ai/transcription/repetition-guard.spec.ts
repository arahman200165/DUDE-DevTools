import { describe, expect, it } from 'vitest';
import { findRepetition, repetitionReason } from './repetition-guard.js';
import { buildTranscript, mergeChunks } from './transcript.js';

describe('the repetition guard', () => {
  it('flags the spike loop: a long segment of a repeated token', () => {
    expect(repetitionReason(` ${'asterisk '.repeat(40)}`, 12_000)).toBe('repeated-token');
    expect(repetitionReason(` ${'asterisk '.repeat(40)}`, 28_000)).toBe('long-low-variety');
    expect(repetitionReason('asterisk asterisk asterisk', 26_000)).toBe('long-low-variety');
  });
  it('flags a repeated phrase', () => {
    expect(repetitionReason('thank you for watching thank you for watching thank you for watching thank you for watching', 8_000)).toBe('repeated-phrase');
  });
  it('leaves ordinary speech, short repeats and a long real segment alone', () => {
    expect(repetitionReason('Alice was beginning to get very tired of sitting by her sister on the bank and of having nothing to do', 5_400)).toBeUndefined();
    expect(repetitionReason('no no no', 1_000)).toBeUndefined();
    expect(repetitionReason('so she was considering in her own mind as well as she could for the hot day made her feel very sleepy and stupid whether the pleasure of making a daisy chain would be worth the trouble', 26_000)).toBeUndefined();
    expect(repetitionReason('', 30_000)).toBeUndefined();
  });
  it('finds the indexes in a segment list', () => {
    expect(findRepetition([{ from: 0, to: 4000, text: 'hello there, how are you today my friend' }, { from: 4000, to: 32_000, text: 'asterisk '.repeat(20) }]).map((f) => f.index)).toEqual([1]);
  });
});

describe('the transcript merge', () => {
  const chunk = (index: number, startMs: number, segments: Array<[number, number, string]>) => ({ index, startMs, endMs: startMs + 300_000, segments: segments.map(([from, to, text]) => ({ from, to, text })) });
  it('concatenates chunks with absolute offsets, trims text, drops annotations and empty text and keeps timestamps monotonic', () => {
    const out = mergeChunks([
      chunk(1, 300_000, [[300_000, 304_000, ' second chunk'], [304_000, 305_000, ' [BLANK_AUDIO]'], [305_000, 306_000, '   '], [306_000, 307_000, '(music)']]),
      chunk(0, 0, [[0, 4_000, '  first   chunk  '], [3_000, 2_000, ' out of order'], [4_000, 5_000, ' ♪ ']]),
    ], 400_000);
    expect(out.map((s) => s.text)).toEqual(['first chunk', 'out of order', 'second chunk']);
    expect(out[1]).toMatchObject({ startMs: 3_000, endMs: 3_000 });
    for (let i = 1; i < out.length; i += 1) expect(out[i]!.startMs).toBeGreaterThanOrEqual(out[i - 1]!.startMs);
    expect(out.every((s) => s.endMs >= s.startMs && s.startMs >= 0)).toBe(true);
  });
  it('drops an exact repeat of the previous segment that overlaps it (the native-window seam)', () => {
    expect(mergeChunks([chunk(0, 0, [[0, 5_000, 'same words'], [4_000, 9_000, 'same words'], [9_000, 12_000, 'next']])], 0).map((s) => s.text)).toEqual(['same words', 'next']);
  });
  it('builds the document with its flags and no speaker labels', () => {
    const doc = buildTranscript({ model: 'base.en', durationMs: 10_000, chunkSeconds: 300, chunks: [{ index: 0, startMs: 0, endMs: 10_000, segments: [{ from: 0, to: 1000, text: 'a', flag: 'repetition-flagged' }] }] });
    expect(doc).toEqual({ version: 1, language: 'en', model: 'base.en', durationMs: 10_000, chunkSeconds: 300, chunks: 1, flags: ['repetition-flagged'], segments: [{ startMs: 0, endMs: 1000, text: 'a', flag: 'repetition-flagged' }] });
    expect(JSON.stringify(doc)).not.toMatch(/speaker/i);
  });
});
