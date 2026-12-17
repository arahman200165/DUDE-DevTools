import { describe, expect, it } from 'vitest';
import { LINK_BOOST_FRACTION, LINK_BOOST_TOP_N, RRF_K, applyLinkBoost, fuseRanks, topHitIds } from './rrf.js';

/** Hand-computed: score = sum of weight / (60 + rank). */
const r = (rank: number): number => 1 / (RRF_K + rank);

describe('reciprocal rank fusion (Milestone 1029, PD-255)', () => {
  it('uses the conventional constant 60 and the fixed weights of 1', () => {
    expect(RRF_K).toBe(60);
    const [only] = fuseRanks({ fts: ['a'], vector: [] });
    expect(only!.score).toBeCloseTo(1 / 61, 12);
  });

  it('adds the reciprocal ranks of both legs: an item both legs found beats one found by a single leg at the same rank', () => {
    // fts a(1) b(2) c(3); vector b(1) d(2): b = 1/62 + 1/61, a = 1/61, d = 1/62, c = 1/63.
    const fused = fuseRanks({ fts: ['a', 'b', 'c'], vector: ['b', 'd'] });
    expect(fused.map((e) => e.id)).toEqual(['b', 'a', 'd', 'c']);
    const by = Object.fromEntries(fused.map((e) => [e.id, e]));
    expect(by['b']!.score).toBeCloseTo(r(2) + r(1), 12);
    expect(by['a']!.score).toBeCloseTo(r(1), 12);
    expect(by['d']!.score).toBeCloseTo(r(2), 12);
    expect(by['c']!.score).toBeCloseTo(r(3), 12);
    expect([by['b']!.ftsRank, by['b']!.vectorRank]).toEqual([2, 1]);
    expect([by['a']!.ftsRank, by['a']!.vectorRank]).toEqual([1, null]);
    expect(by['d']!.ftsRank).toBeNull();
  });

  it('keeps a one-sided result list and an empty leg working', () => {
    expect(fuseRanks({ fts: [], vector: ['x', 'y'] }).map((e) => [e.id, e.score])).toEqual([['x', r(1)], ['y', r(2)]]);
    expect(fuseRanks({ fts: ['x'], vector: [] }).map((e) => e.id)).toEqual(['x']);
    expect(fuseRanks({ fts: [], vector: [] })).toEqual([]);
  });

  it('breaks an exact tie by the keyword rank, then the vector rank, then the id', () => {
    // Both score 1/61: the keyword-ranked item wins, whichever leg the other came from.
    expect(fuseRanks({ fts: ['a'], vector: ['b'] }).map((e) => e.id)).toEqual(['a', 'b']);
    expect(fuseRanks({ fts: ['b'], vector: ['a'] }).map((e) => e.id)).toEqual(['b', 'a']);
    // Two vector-only items cannot tie (their ranks differ), but two items at the same rank in different legs and no keyword rank do: ids decide.
    expect(fuseRanks({ fts: [], vector: ['z', 'a'] }).map((e) => e.id)).toEqual(['z', 'a']);
    // A swap of legs: x is fts 1 + vector 2, y is fts 2 + vector 1, equal sums, x has the better keyword rank.
    expect(fuseRanks({ fts: ['x', 'y'], vector: ['y', 'x'] }).map((e) => e.id)).toEqual(['x', 'y']);
  });

  it('applies the fixed weights as given (a spec may change them; the Hub never does)', () => {
    const fused = fuseRanks({ fts: ['a'], vector: ['b'] }, { fts: 2, vector: 1 });
    expect(fused.map((e) => [e.id, Number(e.score.toFixed(12))])).toEqual([['a', Number((2 / 61).toFixed(12))], ['b', Number((1 / 61).toFixed(12))]]);
    expect(fuseRanks({ fts: ['a'], vector: ['b'] }, { fts: 1, vector: 3 }).map((e) => e.id)).toEqual(['b', 'a']);
  });

  it('counts an id repeated inside one leg at its first position only', () => {
    const fused = fuseRanks({ fts: ['a', 'a', 'b'], vector: [] });
    expect(fused.map((e) => [e.id, e.ftsRank])).toEqual([['a', 1], ['b', 2]]);
    expect(fused[0]!.score).toBeCloseTo(r(1), 12);
  });
});

describe('the link boost', () => {
  const ids = ['i1', 'i2', 'i3', 'i4', 'i5', 'i6', 'i7', 'i8'];
  const fused = fuseRanks({ fts: ids, vector: [] });

  it('promotes a result linked from a top hit by at most the fixed fraction of its own score, in either link direction', () => {
    expect(LINK_BOOST_TOP_N).toBe(5);
    expect(LINK_BOOST_FRACTION).toBe(0.05);
    // i1 (a top hit) links to i7; i8 links to i2 (a top hit): both are boosted by 5 percent of their own RRF score.
    const boosted = applyLinkBoost(fused, [['i1', 'i7'], ['i8', 'i2']]);
    const by = Object.fromEntries(boosted.map((e) => [e.id, e]));
    expect(by['i7']!.boost).toBeCloseTo(0.05 * r(7), 12);
    expect(by['i7']!.score).toBeCloseTo(1.05 * r(7), 12);
    expect(by['i8']!.boost).toBeCloseTo(0.05 * r(8), 12);
    // Hand computed: i1 .016393, i2 .016129, i3 .015873, i7 boosted 1.05/67 = .015672, i4 .015625, i8 boosted 1.05/68 = .015441 beats i5 .015385 and i6 .015152.
    expect(boosted.map((e) => e.id)).toEqual(['i1', 'i2', 'i3', 'i7', 'i4', 'i8', 'i5', 'i6']);
    // The boost never exceeds the fraction of the RRF score, so no item can leap more than that.
    for (const e of boosted) expect(e.boost).toBeLessThanOrEqual(LINK_BOOST_FRACTION * e.rrf + 1e-15);
  });

  it('boosts only for links from the TOP hits: a link from rank 6 or lower earns nothing', () => {
    const boosted = applyLinkBoost(fused, [['i6', 'i8'], ['i7', 'i8'], ['i8', 'i6']]);
    expect(boosted.every((e) => e.boost === 0)).toBe(true);
    expect(boosted.map((e) => e.id)).toEqual(ids);
    expect(topHitIds(fused)).toEqual(['i1', 'i2', 'i3', 'i4', 'i5']);
  });

  it('is once per result however many top hits link it, never boosts a result for linking itself, and never adds an item that no leg found', () => {
    const once = applyLinkBoost(fused, [['i1', 'i8'], ['i2', 'i8'], ['i3', 'i8'], ['i8', 'i4']]);
    expect(once.find((e) => e.id === 'i8')!.boost).toBeCloseTo(0.05 * r(8), 12);
    const self = applyLinkBoost(fused, [['i1', 'i1']]);
    expect(self.every((e) => e.boost === 0)).toBe(true);
    const stranger = applyLinkBoost(fused, [['i1', 'not-in-pool'], ['not-in-pool', 'i2']]);
    expect(stranger.map((e) => e.id)).toEqual(ids);
  });

  it('boosts both of two top hits that link each other (their order holds) and leaves its input untouched', () => {
    const before = JSON.stringify(fused);
    const boosted = applyLinkBoost(fused, [['i1', 'i2']]);
    expect(boosted.filter((e) => e.boost > 0).map((e) => e.id).sort()).toEqual(['i1', 'i2']);
    expect(boosted.map((e) => e.id)).toEqual(ids);
    expect(JSON.stringify(fused)).toBe(before);
  });

  it('is a no-op without links and with a one-item pool', () => {
    expect(applyLinkBoost(fused, []).map((e) => e.id)).toEqual(ids);
    expect(applyLinkBoost(fuseRanks({ fts: ['solo'], vector: [] }), [['solo', 'solo']])).toHaveLength(1);
  });
});
