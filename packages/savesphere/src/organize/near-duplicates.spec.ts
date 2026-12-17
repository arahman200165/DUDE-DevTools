import { describe, expect, it } from 'vitest';
import { NEAR_DUPLICATE_THRESHOLD_DEFAULT, diffNearDuplicate, suggestNearDuplicates } from './near-duplicates.js';
import type { NearDuplicateCandidate, NearDuplicateSubject } from './near-duplicates.js';
import { ITEM_ID, prng, uid } from './organize-testing.js';

const subject: NearDuplicateSubject = { itemId: ITEM_ID, title: 'Pad Thai', tags: ['cooking', 'thai'], sourceUrl: 'https://example.com/pad-thai' };
const cand = (n: number, similarity: number, extra: Partial<NearDuplicateCandidate> = {}): NearDuplicateCandidate => ({ itemId: uid(500 + n), similarity, title: 'Other', tags: [], sourceUrl: null, ...extra });

describe('near-duplicate suggestions', () => {
  it('suggests at most three, most similar first, only above the threshold', () => {
    const out = suggestNearDuplicates(subject, [cand(1, 0.93), cand(2, 0.99), cand(3, 0.95), cand(4, 0.97), cand(5, 0.5), cand(6, 0.91)]);
    expect(out.map((entry) => entry.itemId)).toEqual([uid(502), uid(504), uid(503)]);
    expect(NEAR_DUPLICATE_THRESHOLD_DEFAULT).toBe(0.92);
  });

  it('a threshold is clamped to [0.5, 1]', () => {
    const list = [cand(1, 0.6), cand(2, 0.3)];
    expect(suggestNearDuplicates(subject, list, { threshold: 0 })).toHaveLength(1);
    expect(suggestNearDuplicates(subject, list, { threshold: 0.55 })).toHaveLength(1);
    expect(suggestNearDuplicates(subject, list, { threshold: NaN })).toHaveLength(0);
    expect(suggestNearDuplicates(subject, [cand(1, 1)], { threshold: 7 })).toHaveLength(1);
  });

  it('ignores the item itself, repeats, bad IDs and bad similarities', () => {
    const out = suggestNearDuplicates(subject, [
      { ...cand(1, 0.99), itemId: ITEM_ID }, cand(2, 0.95), cand(2, 0.96), { ...cand(3, 0.97), itemId: 'nope' }, cand(4, NaN), cand(5, Infinity), cand(6, 1.5), cand(7, -1), cand(8, '0.99' as never), null as never,
    ]);
    expect(out.map((entry) => entry.itemId)).toEqual([uid(502)]);
  });

  it('breaks ties by item ID, so the order is stable', () => {
    const out = suggestNearDuplicates(subject, [cand(9, 0.95), cand(3, 0.95), cand(6, 0.95)]);
    expect(out.map((entry) => entry.itemId)).toEqual([uid(503), uid(506), uid(509)]);
  });

  it('diffs title, tags and source URL', () => {
    expect(diffNearDuplicate(subject, cand(1, 0.99, { title: '  pad   thai', tags: ['Thai', 'cooking'], sourceUrl: 'https://example.com/pad-thai ' }))).toEqual({ titleEqual: true, sameTags: true, sameSourceUrl: true });
    expect(diffNearDuplicate(subject, cand(1, 0.99, { tags: ['thai'] }))).toEqual({ titleEqual: false, sameTags: false, sameSourceUrl: false });
    expect(diffNearDuplicate({ ...subject, sourceUrl: null }, cand(1, 0.99, { sourceUrl: null })).sameSourceUrl).toBe(false);
  });

  it('explains each suggestion in one short line and never carries a merge', () => {
    const [first] = suggestNearDuplicates(subject, [cand(1, 0.96, { title: 'Pad Thai', sourceUrl: 'https://example.com/pad-thai' })]);
    expect(first!.reason).toBe('96% similar; same title, source URL');
    expect(Object.keys(first!).sort()).toEqual(['diff', 'itemId', 'reason', 'similarity']);
  });

  it('is bounded for any input (randomised)', () => {
    const rand = prng(3);
    for (let i = 0; i < 300; i++) {
      const list = Array.from({ length: Math.floor(rand() * 40) }, (_, n) => cand(n, rand() * 1.4 - 0.2));
      const out = suggestNearDuplicates(subject, list);
      expect(out.length).toBeLessThanOrEqual(3);
      for (const entry of out) expect(entry.similarity).toBeGreaterThanOrEqual(NEAR_DUPLICATE_THRESHOLD_DEFAULT);
    }
  });
});
