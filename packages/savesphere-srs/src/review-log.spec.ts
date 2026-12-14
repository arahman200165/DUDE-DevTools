import { describe, expect, it } from 'vitest';
import {
  compareEntries, mergeReviewLogs, replayAllCards, replayCardState, selectDueCards, undoLastReview, type LogEntry, type ReviewLogEntry,
} from './review-log.js';
import { createScheduler, type CardState, type Rating1to4 } from './scheduler.js';

const scheduler = createScheduler();
const T0 = Date.parse('2026-01-01T00:00:00.000Z');
const NOW = '2026-01-01T00:00:00.000Z';

function rng(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const shuffle = <T>(items: T[], rand: () => number): T[] => { const a = [...items]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

let counter = 0;
function review(cardId: string, rating: Rating1to4, atMs: number, id = `r${String(++counter).padStart(5, '0')}`): ReviewLogEntry {
  return { id, cardId, rating, at: new Date(atMs).toISOString(), durationMs: 1000, stateBefore: scheduler.newCardState(NOW) };
}
function history(cardId: string, count: number, rand: () => number): ReviewLogEntry[] {
  const out: ReviewLogEntry[] = []; let t = T0;
  for (let i = 0; i < count; i++) { t += Math.floor(rand() * 5 * 86_400_000) + 60_000; out.push(review(cardId, (1 + Math.floor(rand() * 4)) as Rating1to4, t)); }
  return out;
}
const state = (cardId: string, log: LogEntry[]) => replayCardState(cardId, log, { now: NOW });

describe('replay determinism', () => {
  it('gives an identical state whatever the arrival order, and on two replicas', () => {
    const rand = rng(7);
    const log = history('c1', 60, rand);
    const reference = state('c1', mergeReviewLogs(log, []));
    for (let i = 0; i < 20; i++) {
      const shuffled = shuffle(log, rand);
      const cut = Math.floor(rand() * shuffled.length);
      const replicaA = mergeReviewLogs(shuffled.slice(0, cut + 5), shuffled.slice(cut));
      const replicaB = mergeReviewLogs(shuffled.slice(cut), shuffled.slice(0, cut + 5));
      expect(state('c1', replicaA)).toEqual(reference);
      expect(state('c1', replicaB)).toEqual(reference);
      expect(state('c1', shuffled)).toEqual(reference); // replay itself orders the log
    }
  });
  it('equals the step by step scheduler result and ignores other cards', () => {
    const rand = rng(11);
    const mine = history('c1', 12, rand);
    const other = history('c2', 9, rand);
    let expected = scheduler.newCardState(NOW);
    for (const e of mine) expected = scheduler.review(expected, e.rating, e.at, e.durationMs).state;
    expect(state('c1', [...other, ...mine])).toEqual(expected);
    expect(replayAllCards([...other, ...mine], { now: NOW }).get('c1')).toEqual(expected);
    expect(replayAllCards([...other, ...mine], { now: NOW }).size).toBe(2);
  });
  it('is a new card with no log, and skips entries it cannot read', () => {
    expect(state('c1', [])).toEqual(scheduler.newCardState(NOW));
    const bad = { ...review('c1', 3, T0 + 1000), rating: 9 as Rating1to4 };
    const badDate = { ...review('c1', 3, T0 + 2000), at: 'nope' };
    expect(state('c1', [bad, badDate])).toEqual(scheduler.newCardState(NOW));
  });
  it('breaks a tie in time by id on every replica', () => {
    const a = review('c1', 1, T0 + 1000, 'a'); const b = review('c1', 4, T0 + 1000, 'b');
    expect(state('c1', [a, b])).toEqual(state('c1', [b, a]));
    expect(compareEntries(a, b)).toBeLessThan(0);
  });
});

describe('mergeReviewLogs laws', () => {
  it('is commutative, associative and idempotent over seeded random logs', () => {
    for (let seed = 1; seed <= 40; seed++) {
      const rand = rng(seed);
      const pool = [...history('c1', 8, rand), ...history('c2', 8, rand)];
      const pick = () => pool.filter(() => rand() < 0.6);
      const [a, b, c] = [pick(), pick(), pick()];
      expect(mergeReviewLogs(a, b)).toEqual(mergeReviewLogs(b, a));
      expect(mergeReviewLogs(mergeReviewLogs(a, b), c)).toEqual(mergeReviewLogs(a, mergeReviewLogs(b, c)));
      expect(mergeReviewLogs(a, a)).toEqual(mergeReviewLogs(a, []));
      expect(mergeReviewLogs(mergeReviewLogs(a, b), b)).toEqual(mergeReviewLogs(a, b));
      const merged = mergeReviewLogs(a, b);
      expect(merged.map((e) => e.id)).toEqual([...new Set([...a, ...b].map((e) => e.id))].sort((x, y) => compareEntries(merged.find((e) => e.id === x)!, merged.find((e) => e.id === y)!)));
    }
  });
  it('resolves an id collision with different content the same way in both orders', () => {
    const a = review('c1', 3, T0, 'same'); const b = { ...a, rating: 1 as Rating1to4 };
    expect(mergeReviewLogs([a], [b])).toEqual(mergeReviewLogs([b], [a]));
    expect(mergeReviewLogs([a], [b])).toHaveLength(1);
  });
});

describe('undo is a compensating entry', () => {
  it('cancels the last live review, appends rather than deletes, and is one step at a time', () => {
    const log: LogEntry[] = [review('c1', 3, T0 + 1000), review('c1', 3, T0 + 2000), review('c1', 1, T0 + 3000), review('c2', 4, T0 + 4000)];
    const afterTwo = state('c1', log.slice(0, 2));
    const undone = undoLastReview(log, 'c1', { id: 'u1', at: new Date(T0 + 5000) });
    expect(undone).toHaveLength(log.length + 1);
    expect(undone.filter((e) => e.kind === 'undo')).toEqual([{ id: 'u1', cardId: 'c1', kind: 'undo', targetId: log[2].id, at: new Date(T0 + 5000).toISOString() }]);
    expect(state('c1', undone)).toEqual(afterTwo);
    expect(state('c2', undone)).toEqual(state('c2', log));
    const twice = undoLastReview(undone, 'c1', { id: 'u2', at: new Date(T0 + 6000).toISOString() });
    expect(state('c1', twice)).toEqual(state('c1', log.slice(0, 1)));
    const none = undoLastReview(twice, 'c1', { id: 'u3', at: NOW });
    expect(state('c1', undoLastReview(none, 'c1', { id: 'u4', at: NOW }))).toEqual(scheduler.newCardState(NOW));
    expect(undoLastReview([], 'c1', { id: 'u', at: NOW })).toEqual([]);
    expect(log).toHaveLength(4); // the input is untouched
  });
  it('converges when replicas undo and review concurrently, in any merge order', () => {
    const base: LogEntry[] = [review('c1', 3, T0 + 1000), review('c1', 3, T0 + 2000)];
    const replicaA = undoLastReview(base, 'c1', { id: 'ua', at: new Date(T0 + 3000) }); // undoes base[1]
    const replicaB = mergeReviewLogs(base, [review('c1', 4, T0 + 3500)]); // reviews again, meanwhile
    const replicaC = undoLastReview(base, 'c1', { id: 'uc', at: new Date(T0 + 3200) }); // also undoes base[1]
    const orders = [[replicaA, replicaB, replicaC], [replicaC, replicaB, replicaA], [replicaB, replicaA, replicaC]];
    const results = orders.map((o) => o.reduce((acc, r) => mergeReviewLogs(acc, r), [] as LogEntry[]));
    for (const r of results) expect(r).toEqual(results[0]);
    const expected = scheduler.review(scheduler.review(scheduler.newCardState(NOW), 3, base[0].at).state, 4, new Date(T0 + 3500).toISOString()).state;
    expect(state('c1', results[0])).toEqual(expected);
  });
  it('an undo that arrives before its target still cancels it', () => {
    const target = review('c1', 3, T0 + 1000, 'target');
    const undo: LogEntry = { id: 'u', cardId: 'c1', kind: 'undo', targetId: 'target', at: new Date(T0 + 2000).toISOString() };
    expect(state('c1', [undo])).toEqual(scheduler.newCardState(NOW));
    expect(state('c1', mergeReviewLogs([undo], [target]))).toEqual(scheduler.newCardState(NOW));
  });
});

describe('selectDueCards', () => {
  const make = (cardId: string, over: Partial<CardState>): { cardId: string; state: CardState } => ({ cardId, state: { ...scheduler.newCardState(NOW), ...over } });
  const cards = [
    make('n2', { due: '2026-01-01T00:00:02.000Z' }),
    make('n1', { due: '2026-01-01T00:00:01.000Z' }),
    make('rv-late', { state: 'review', due: '2026-01-04T00:00:00.000Z' }),
    make('rv-old', { state: 'review', due: '2026-01-02T00:00:00.000Z' }),
    make('rv-future', { state: 'review', due: '2026-02-01T00:00:00.000Z' }),
    make('lr', { state: 'learning', due: '2026-01-05T00:00:00.000Z' }),
    make('lr-future', { state: 'relearning', due: '2026-01-06T00:00:00.000Z' }),
  ];
  const now = '2026-01-05T12:00:00.000Z';
  it('orders learning, then due reviews oldest first, then new cards, and counts', () => {
    const { queue, counts } = selectDueCards({ cards, now, newLimit: 20, reviewLimit: 200, reviewedToday: { new: 0, review: 0 } });
    expect(queue.map((c) => c.cardId)).toEqual(['lr', 'rv-old', 'rv-late', 'n1', 'n2']);
    expect(counts).toEqual({ learning: 1, review: 2, new: 2, reviewDeferred: 0, newDeferred: 0 });
  });
  it('applies the daily limits net of what was done today, without limiting learning steps', () => {
    const limited = selectDueCards({ cards, now, newLimit: 3, reviewLimit: 2, reviewedToday: { new: 2, review: 1 } });
    expect(limited.queue.map((c) => c.cardId)).toEqual(['lr', 'rv-old', 'n1']);
    expect(limited.counts).toEqual({ learning: 1, review: 1, new: 1, reviewDeferred: 1, newDeferred: 1 });
    const spent = selectDueCards({ cards, now, newLimit: 0, reviewLimit: 1, reviewedToday: { new: 0, review: 5 } });
    expect(spent.queue.map((c) => c.cardId)).toEqual(['lr']);
  });
  it('is stable under input order', () => {
    const rand = rng(3);
    const reference = selectDueCards({ cards, now, newLimit: 5, reviewLimit: 5, reviewedToday: { new: 0, review: 0 } }).queue.map((c) => c.cardId);
    for (let i = 0; i < 10; i++) expect(selectDueCards({ cards: shuffle(cards, rand), now, newLimit: 5, reviewLimit: 5, reviewedToday: { new: 0, review: 0 } }).queue.map((c) => c.cardId)).toEqual(reference);
  });
});
