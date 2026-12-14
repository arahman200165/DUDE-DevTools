/**
 * The FSRS scheduler wrapper (32-SS5, Milestone 1018, PD-250).
 *
 * Library: `ts-fsrs` 6.0.1 (pinned exactly in package.json), licence MIT, 847,585 bytes unpacked on npm (about 220 KB of ESM `.mjs`
 * that this package reaches: `index.mjs` 43 KB, `middlewares` 32 KB, `models/fsrs-6` and its shared parts about 25 KB). One runtime
 * dependency of its own, `@open-spaced-repetition/srs-kit` 1.0.1.
 *
 * Model and parameters. The model is FSRS-6 with the library's default weights, a desired retention of 0.9, learning steps
 * `1m, 10m`, relearning steps `10m`, a 36,500 day maximum interval and `enableFuzz: false`. FSRS-6 is the model Anki exports and
 * imports (Milestone 1019 replays an imported revlog through it); the library's newer FSRS-7 default (fractional days, a fast
 * stability trace) is deliberately NOT used so that a library upgrade cannot change a stored card's schedule. The scheduler is
 * assembled with `defineScheduler` and the same middleware list `DefaultScheduler({ version: 'FSRS-6' })` uses (that function is
 * asynchronous because it loads the model with `import()`; this wrapper is synchronous so a replay loop needs no `await`). A spec
 * compares the two on a long review sequence so a drift is caught, and a snapshot spec pins the first four ratings' due dates.
 *
 * Determinism. Fuzzing is OFF: two replicas replaying the same log must reach an identical `CardState` (PD-250), and the library's
 * fuzz would draw from a per-card random source. The wrapper holds no clock (every call takes the time as an argument) and no
 * random source (the library's own card ID is replaced by the caller's).
 */
import {
  Rating,
  State,
  dateChrono,
  defineScheduler,
  schedulerDesiredRetentionMiddleware,
  schedulerFuzzingMiddleware,
  schedulerLearningStepsMiddleware,
  schedulerMaximumIntervalMiddleware,
  schedulerMonotonicIntervalMiddleware,
  schedulerScheduledDaysMiddleware,
  schedulerStatsMiddleware,
} from 'ts-fsrs';
import { FSRS6Model, migrateFSRS6Parameters } from 'ts-fsrs/models/fsrs-6';

export type CardStateName = 'new' | 'learning' | 'review' | 'relearning';
export type Rating1to4 = 1 | 2 | 3 | 4;

/** The scheduling state of one card: plain JSON, dates as ISO 8601 UTC strings. It is derived from the review log and never synced on its own. */
export interface CardState {
  due: string;
  stability: number;
  difficulty: number;
  /** Whole days between the previous review and the last one (0 for a new card). */
  elapsedDays: number;
  /** The interval, in whole days, the last review scheduled (0 while the card is in a learning step). */
  scheduledDays: number;
  /** The index of the (re)learning step the card is on; part of the state so a replay is exact. */
  learningStep: number;
  reps: number;
  lapses: number;
  state: CardStateName;
  lastReview?: string;
}

/** What `review` records about one rating; `review-log.ts` adds the entry identity (`id`, `cardId`). */
export interface ReviewLogCore {
  rating: Rating1to4;
  at: string;
  durationMs: number;
  stateBefore: CardState;
}

export interface IntervalPreview {
  rating: Rating1to4;
  /** ISO due time the rating would produce. */
  due: string;
  /** A compact button label: `<1m`, `10m`, `3h`, `1d`, `8d`, `2.5mo`, `1.2y`. */
  label: string;
}

export interface Scheduler {
  newCardState(now?: Date | string): CardState;
  review(state: CardState, rating: Rating1to4, at: Date | string, durationMs?: number): { state: CardState; logEntry: ReviewLogCore };
  previewIntervals(state: CardState, at: Date | string): IntervalPreview[];
  isDue(state: CardState, now: Date | string): boolean;
}

export const SCHEDULER_MODEL = 'FSRS-6';
export const DEFAULT_RETENTION = 0.9;
export const MAXIMUM_INTERVAL_DAYS = 36_500;

const STATE_NAMES: readonly CardStateName[] = ['new', 'learning', 'review', 'relearning'];
const DAY_MS = 86_400_000;
const FIXED_CARD_ID = 'card';

type LibCard = ReturnType<LibScheduler['newCard']>;
type LibScheduler = ReturnType<typeof buildScheduler>;

function buildScheduler() {
  const learningSteps = ['1m', '10m'] as const;
  const relearningSteps = ['10m'] as const;
  const definition = defineScheduler({ model: FSRS6Model, chrono: dateChrono }).use(
    schedulerDesiredRetentionMiddleware,
    schedulerFuzzingMiddleware,
    schedulerStatsMiddleware,
    schedulerScheduledDaysMiddleware,
    schedulerLearningStepsMiddleware,
    schedulerMaximumIntervalMiddleware,
    schedulerMonotonicIntervalMiddleware,
  );
  return definition.create({
    config: {
      fractionalDays: false,
      weights: migrateFSRS6Parameters(undefined),
      enableShortTerm: true,
      numRelearningSteps: relearningSteps.length,
      desiredRetention: DEFAULT_RETENTION,
      learningSteps: [...learningSteps],
      relearningSteps: [...relearningSteps],
      graduatingInterval: undefined,
      allowModelOverride: false,
      enableFuzz: false,
      maximumInterval: MAXIMUM_INTERVAL_DAYS,
      clearStatsOnForget: undefined,
    },
  });
}

function toDate(value: Date | string): Date {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new RangeError('Invalid date');
  return date;
}

function toLib(state: CardState): LibCard {
  const base = {
    stability: state.stability,
    difficulty: state.difficulty,
    state: STATE_NAMES.indexOf(state.state) as State,
    scheduleStatus: state.state === 'relearning' ? 'learning' : state.state, // the library's status has no 'relearning' (its State enum does)
    dueAt: new Date(state.due),
    lastReviewAt: state.lastReview ? new Date(state.lastReview) : null,
    cardId: FIXED_CARD_ID,
    reps: state.reps,
    lapses: state.lapses,
    scheduledDays: state.scheduledDays,
    learningStep: state.learningStep,
  };
  return base as unknown as LibCard;
}

function fromLib(card: LibCard, elapsedDays: number): CardState {
  const c = card as unknown as {
    stability: number; difficulty: number; state: number; dueAt: Date; lastReviewAt: Date | null;
    reps: number; lapses: number; scheduledDays: number; learningStep: number;
  };
  const out: CardState = {
    due: c.dueAt.toISOString(),
    stability: c.stability,
    difficulty: c.difficulty,
    elapsedDays,
    scheduledDays: c.scheduledDays,
    learningStep: c.learningStep,
    reps: c.reps,
    lapses: c.lapses,
    state: STATE_NAMES[c.state] ?? 'new',
  };
  if (c.lastReviewAt) out.lastReview = c.lastReviewAt.toISOString();
  return out;
}

/** The compact label of a delay in milliseconds. */
export function formatInterval(ms: number): string {
  if (ms < 60_000) return '<1m';
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(ms / 3_600_000);
  if (hours < 24) return `${hours}h`;
  const days = ms / DAY_MS;
  if (days < 30) return `${Math.round(days)}d`;
  if (days < 365) return `${Math.round((days / 30.4375) * 10) / 10}mo`;
  return `${Math.round((days / 365.25) * 10) / 10}y`;
}

function isRating(value: number): value is Rating1to4 {
  return value === 1 || value === 2 || value === 3 || value === 4;
}

/**
 * Creates the scheduler. `now` (a default time for `newCardState`) is the only clock the wrapper accepts; every other call takes its time as an argument.
 * `review` and `previewIntervals` throw a `RangeError` for a rating outside 1 to 4 or an unparseable date: hosts validate input at their boundary
 * (the Hub's TypeBox schemas), so this is a programming error and not a runtime condition.
 */
export function createScheduler(options: { now?: Date | string } = {}): Scheduler {
  const lib = buildScheduler();
  const defaultNow = options.now;
  const newLib = (now: Date) => lib.newCard({ now, cardId: FIXED_CARD_ID } as never) as LibCard;
  return {
    newCardState(now) {
      const at = now ?? defaultNow;
      if (at === undefined) throw new RangeError('newCardState needs a time: pass one or create the scheduler with `now`');
      return fromLib(newLib(toDate(at)), 0);
    },
    review(state, rating, at, durationMs = 0) {
      if (!isRating(rating)) throw new RangeError('Rating must be 1, 2, 3 or 4');
      const now = toDate(at);
      const elapsedDays = state.lastReview ? Math.max(0, Math.floor((now.getTime() - new Date(state.lastReview).getTime()) / DAY_MS)) : 0;
      const result = lib.review({ card: toLib(state), grade: rating as never, now } as never) as { card: LibCard };
      return {
        state: fromLib(result.card, elapsedDays),
        logEntry: { rating, at: now.toISOString(), durationMs: Math.max(0, Math.round(durationMs)), stateBefore: state },
      };
    },
    previewIntervals(state, at) {
      const now = toDate(at);
      const out: IntervalPreview[] = [];
      for (const rating of [Rating.Again, Rating.Hard, Rating.Good, Rating.Easy] as const) {
        const result = lib.review({ card: toLib(state), grade: rating as never, now } as never) as { card: LibCard };
        const due = (result.card as unknown as { dueAt: Date }).dueAt;
        out.push({ rating: rating as Rating1to4, due: due.toISOString(), label: formatInterval(due.getTime() - now.getTime()) });
      }
      return out;
    },
    isDue(state, now) {
      return new Date(state.due).getTime() <= toDate(now).getTime();
    },
  };
}
