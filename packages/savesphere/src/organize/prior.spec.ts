import { describe, expect, it } from 'vitest';
import { EMPTY_PRIOR, PRIOR_ENTRIES_MAX, PRIOR_MAX_ADJUSTMENT, applyPrior, isNeverSuggested, priorNudge, reducePrior, scoreAdjust } from './prior.js';
import type { PriorEvent } from './prior.js';
import { NOTEBOOK_A, fullFields, prng, proposal } from './organize-testing.js';

const events = (kind: PriorEvent['kind'], key: string, outcome: PriorEvent['outcome'], n: number): PriorEvent[] => Array.from({ length: n }, () => ({ kind, key, outcome }));

describe('learning prior', () => {
  it('counts accepts and rejects per tag and destination, sorted, without mutating the input', () => {
    const first = reducePrior(EMPTY_PRIOR, [...events('tag', 'cooking', 'accepted', 3), ...events('tag', 'cooking', 'rejected', 1), ...events('destination', NOTEBOOK_A, 'accepted', 2)]);
    expect(first.tags).toEqual([{ key: 'cooking', accepted: 3, rejected: 1, never: false }]);
    expect(first.destinations).toEqual([{ key: NOTEBOOK_A, accepted: 2, rejected: 0, never: false }]);
    const frozen = JSON.stringify(first);
    const second = reducePrior(first, events('tag', 'work', 'accepted', 1));
    expect(JSON.stringify(first)).toBe(frozen);
    expect(second.tags.map((entry) => entry.key)).toEqual(['cooking', 'work']);
  });

  it('is a plain reducer: events fed in two batches equal one batch', () => {
    const all = [...events('tag', 'a', 'accepted', 4), ...events('tag', 'b', 'rejected', 2), ...events('tag', 'a', 'rejected', 1)];
    expect(reducePrior(reducePrior(EMPTY_PRIOR, all.slice(0, 3)), all.slice(3))).toEqual(reducePrior(EMPTY_PRIOR, all));
  });

  it('survives a tag named __proto__ and ignores malformed events', () => {
    const prior = reducePrior(EMPTY_PRIOR, [{ kind: 'tag', key: '__proto__', outcome: 'accepted' }, { kind: 'nope', key: 'x', outcome: 'accepted' }, { kind: 'tag', key: 5, outcome: 'accepted' }, null, { kind: 'tag', key: 'x', outcome: 'maybe' }] as never);
    expect(prior.tags).toEqual([{ key: '__proto__', accepted: 1, rejected: 0, never: false }]);
    expect(({} as Record<string, unknown>).accepted).toBeUndefined();
  });

  it('records "never suggest this"', () => {
    const prior = reducePrior(EMPTY_PRIOR, [{ kind: 'tag', key: 'spam', outcome: 'never' }]);
    expect(isNeverSuggested(prior, 'tag', 'spam')).toBe(true);
    expect(isNeverSuggested(prior, 'tag', 'other')).toBe(false);
    expect(isNeverSuggested(prior, 'destination', 'spam')).toBe(false);
  });

  it('nudges a confidence by at most 0.05 in either direction, and by nothing without history', () => {
    const liked = reducePrior(EMPTY_PRIOR, events('tag', 'cooking', 'accepted', 5000));
    const disliked = reducePrior(EMPTY_PRIOR, events('tag', 'cooking', 'rejected', 5000));
    expect(priorNudge(liked, 'tag', 'cooking')).toBeGreaterThan(0.045);
    expect(priorNudge(liked, 'tag', 'cooking')).toBeLessThanOrEqual(PRIOR_MAX_ADJUSTMENT);
    expect(priorNudge(disliked, 'tag', 'cooking')).toBeLessThan(-0.045);
    expect(priorNudge(disliked, 'tag', 'cooking')).toBeGreaterThanOrEqual(-PRIOR_MAX_ADJUSTMENT);
    expect(scoreAdjust(EMPTY_PRIOR, 'tag', 'cooking', 0.8)).toBe(0.8);
    expect(scoreAdjust(liked, 'tag', 'cooking', 0.8)).toBeCloseTo(0.85, 2);
    expect(scoreAdjust(liked, 'tag', 'cooking', 0.99)).toBeLessThanOrEqual(1);
    expect(scoreAdjust(disliked, 'tag', 'cooking', 0.02)).toBeGreaterThanOrEqual(0);
    expect(scoreAdjust(liked, 'tag', 'cooking', NaN)).toBe(0);
    expect(scoreAdjust(liked, 'tag', 'cooking', 7)).toBe(0);
  });

  it('few decisions move a score little (smoothing)', () => {
    const one = reducePrior(EMPTY_PRIOR, events('tag', 'x', 'accepted', 1));
    expect(priorNudge(one, 'tag', 'x')).toBeLessThan(0.011);
  });

  it('is bounded for any history (randomised)', () => {
    const rand = prng(11);
    let prior = EMPTY_PRIOR;
    for (let i = 0; i < 200; i++) {
      prior = reducePrior(prior, Array.from({ length: 50 }, () => ({ kind: rand() < 0.5 ? 'tag' : 'destination', key: `k${Math.floor(rand() * 30)}`, outcome: (['accepted', 'rejected', 'never'] as const)[Math.floor(rand() * 3)]! })));
    }
    for (const entry of [...prior.tags, ...prior.destinations]) {
      const nudge = priorNudge(prior, 'tag', entry.key);
      expect(Math.abs(nudge)).toBeLessThanOrEqual(PRIOR_MAX_ADJUSTMENT);
    }
  });

  it('saturates its counters and caps its entries', () => {
    const big = reducePrior(EMPTY_PRIOR, events('tag', 'a', 'accepted', 10_001));
    expect(big.tags[0]!.accepted).toBeLessThanOrEqual(10_000);
    const many = reducePrior(EMPTY_PRIOR, Array.from({ length: PRIOR_ENTRIES_MAX + 50 }, (_, i) => ({ kind: 'tag' as const, key: `t${i}`, outcome: 'accepted' as const })));
    expect(many.tags).toHaveLength(PRIOR_ENTRIES_MAX);
  });

  it('applyPrior nudges tag and notebook confidences only, on a copy', () => {
    const prior = reducePrior(EMPTY_PRIOR, [...events('tag', 'cooking', 'accepted', 9000), ...events('destination', NOTEBOOK_A, 'rejected', 9000)]);
    const original = proposal(fullFields(0.8));
    const before = JSON.stringify(original);
    const adjusted = applyPrior(original, prior);
    expect(JSON.stringify(original)).toBe(before);
    expect(adjusted.fields.tags!.values[0]!.confidence).toBeGreaterThan(0.8);
    expect(adjusted.fields.tags!.values[1]!.confidence).toBe(0.8);
    expect(adjusted.fields.notebook!.confidence).toBeLessThan(0.8);
    expect(adjusted.fields.title).toEqual(original.fields.title);
    expect(adjusted.fields.properties).toEqual(original.fields.properties);
  });
});
