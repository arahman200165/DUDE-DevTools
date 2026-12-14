import { describe, expect, it } from 'vitest';
import { DefaultScheduler } from 'ts-fsrs';
import { createScheduler, formatInterval, type CardState, type Rating1to4 } from './scheduler.js';

const T0 = '2026-01-01T00:00:00.000Z';
const scheduler = createScheduler();

describe('default parameters (a ts-fsrs upgrade must not change scheduling silently)', () => {
  it('pins the due dates of the first four ratings of a new card', () => {
    const preview = scheduler.previewIntervals(scheduler.newCardState(T0), T0);
    expect(preview).toEqual([
      { rating: 1, due: '2026-01-01T00:01:00.000Z', label: '1m' },
      { rating: 2, due: '2026-01-01T00:05:30.000Z', label: '6m' },
      { rating: 3, due: '2026-01-01T00:10:00.000Z', label: '10m' },
      { rating: 4, due: '2026-01-09T00:00:00.000Z', label: '8d' },
    ]);
  });

  it('pins the state after the first four ratings', () => {
    const fresh = scheduler.newCardState(T0);
    const after = ([1, 2, 3, 4] as Rating1to4[]).map((r) => scheduler.review(fresh, r, T0).state);
    expect(after).toEqual([
      { due: '2026-01-01T00:01:00.000Z', stability: 0.212, difficulty: 6.4133, elapsedDays: 0, scheduledDays: 0, learningStep: 0, reps: 1, lapses: 0, state: 'learning', lastReview: T0 },
      { due: '2026-01-01T00:05:30.000Z', stability: 1.2931, difficulty: 5.11217071, elapsedDays: 0, scheduledDays: 0, learningStep: 0, reps: 1, lapses: 0, state: 'learning', lastReview: T0 },
      { due: '2026-01-01T00:10:00.000Z', stability: 2.3065, difficulty: 2.11810397, elapsedDays: 0, scheduledDays: 0, learningStep: 1, reps: 1, lapses: 0, state: 'learning', lastReview: T0 },
      { due: '2026-01-09T00:00:00.000Z', stability: 8.2956, difficulty: 1, elapsedDays: 0, scheduledDays: 8, learningStep: 0, reps: 1, lapses: 0, state: 'review', lastReview: T0 },
    ]);
  });

  it('pins a good-only path to a year and a lapse', () => {
    let state = scheduler.newCardState(T0);
    const dues: string[] = [];
    for (let i = 0; i < 6; i++) { state = scheduler.review(state, 3, i === 0 ? T0 : state.due).state; dues.push(state.due); }
    expect(dues).toEqual([
      '2026-01-01T00:10:00.000Z', '2026-01-03T00:10:00.000Z', '2026-01-14T00:10:00.000Z',
      '2026-03-01T00:10:00.000Z', '2026-08-11T00:10:00.000Z', '2027-12-22T00:10:00.000Z',
    ]);
    const lapsed = scheduler.review(state, 1, state.due).state;
    expect(lapsed).toMatchObject({ state: 'relearning', lapses: 1, due: '2027-12-22T00:20:00.000Z' });
  });

  it('agrees with the library DefaultScheduler preset for FSRS-6 over a long sequence', async () => {
    const lib = await DefaultScheduler({ version: 'FSRS-6', enableFuzz: false });
    const ratings: Rating1to4[] = [3, 3, 2, 4, 1, 3, 3, 3, 1, 2, 3, 4, 3];
    let libCard = lib.newCard({ now: new Date(T0) });
    let ours = scheduler.newCardState(T0);
    let at = new Date(T0);
    for (const rating of ratings) {
      libCard = lib.review({ card: libCard, grade: rating, now: at }).card;
      ours = scheduler.review(ours, rating, at).state;
      expect(ours.due).toBe(libCard.dueAt.toISOString());
      expect(ours.stability).toBe(libCard.stability);
      expect(ours.difficulty).toBe(libCard.difficulty);
      expect(ours.reps).toBe(libCard.reps);
      expect(ours.lapses).toBe(libCard.lapses);
      expect(ours.scheduledDays).toBe(libCard.scheduledDays);
      at = new Date(libCard.dueAt);
    }
  });
});

describe('scheduler behaviour', () => {
  it('is JSON serializable and never mutates its input', () => {
    const fresh = scheduler.newCardState(T0);
    const snapshot = JSON.stringify(fresh);
    const { state, logEntry } = scheduler.review(fresh, 3, T0, 1234);
    expect(JSON.stringify(fresh)).toBe(snapshot);
    expect(JSON.parse(JSON.stringify(state))).toEqual(state);
    expect(logEntry).toEqual({ rating: 3, at: T0, durationMs: 1234, stateBefore: fresh });
  });

  it('has no fuzz: the same review gives the same result every time', () => {
    let state = scheduler.newCardState(T0);
    for (let i = 0; i < 8; i++) state = scheduler.review(state, 3, i === 0 ? T0 : state.due).state;
    const results = new Set(Array.from({ length: 20 }, () => JSON.stringify(createScheduler().review(state, 4, state.due).state)));
    expect(results.size).toBe(1);
  });

  it('gives monotonic intervals: again <= hard <= good <= easy, at every stage', () => {
    let state = scheduler.newCardState(T0);
    let at = T0;
    for (const rating of [3, 3, 3, 2, 3, 1, 3, 3, 4, 3] as Rating1to4[]) {
      const dues = scheduler.previewIntervals(state, at).map((p) => Date.parse(p.due));
      for (let i = 1; i < dues.length; i++) expect(dues[i]).toBeGreaterThanOrEqual(dues[i - 1]);
      state = scheduler.review(state, rating, at).state;
      at = state.due;
    }
  });

  it('answers isDue and tracks elapsed days', () => {
    const state = scheduler.review(scheduler.newCardState(T0), 4, T0).state;
    expect(scheduler.isDue(state, '2026-01-08T23:59:59.000Z')).toBe(false);
    expect(scheduler.isDue(state, '2026-01-09T00:00:00.000Z')).toBe(true);
    expect(scheduler.isDue(scheduler.newCardState(T0), T0)).toBe(true);
    expect(scheduler.review(state, 3, '2026-01-12T05:00:00.000Z').state.elapsedDays).toBe(11);
  });

  it('formats interval labels', () => {
    expect(formatInterval(30_000)).toBe('<1m');
    expect(formatInterval(600_000)).toBe('10m');
    expect(formatInterval(3 * 3_600_000)).toBe('3h');
    expect(formatInterval(86_400_000)).toBe('1d');
    expect(formatInterval(75 * 86_400_000)).toBe('2.5mo');
    expect(formatInterval(500 * 86_400_000)).toBe('1.4y');
  });

  it('rejects a bad rating or date with a RangeError and needs a time for a new card', () => {
    const state: CardState = scheduler.newCardState(T0);
    expect(() => scheduler.review(state, 0 as Rating1to4, T0)).toThrow(RangeError);
    expect(() => scheduler.review(state, 3, 'not a date')).toThrow(RangeError);
    expect(() => scheduler.newCardState()).toThrow(RangeError);
    expect(createScheduler({ now: T0 }).newCardState().due).toBe(T0);
  });
});
