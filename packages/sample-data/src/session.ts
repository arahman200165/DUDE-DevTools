import type { SampleDataset, SampleProgress, SampleRecipe, SampleRunReport } from './contracts.js';
import { createSampleDatasetBuilder } from './generate.js';
import { validateSampleRecipe } from './recipe.js';

/** The part of `AbortSignal` the runner needs, so the package names no host type. */
export interface SampleAbortSignal {
  readonly aborted: boolean;
  addEventListener(type: 'abort', listener: () => void, options?: { once?: boolean }): void;
  removeEventListener(type: 'abort', listener: () => void): void;
}

export type SampleGenerationState = 'idle' | 'running' | 'completed' | 'cancelled' | 'failed';

export interface SampleGenerationOptions {
  readonly onProgress?: (progress: SampleProgress) => void;
  readonly signal?: SampleAbortSignal;
  /** Records generated between yields to the event loop. Defaults to 250. */
  readonly batchSize?: number;
  /** Override how control is yielded between batches (the default is a zero-delay timer, or a microtask where none exists). */
  readonly yieldControl?: () => Promise<void>;
  /** Injected clock; when given, `report.durationMs` is set. */
  readonly now?: () => number;
}

export interface SampleGenerationResult {
  readonly dataset: SampleDataset;
  readonly report: SampleRunReport;
}

export interface SampleGenerationSession {
  readonly state: SampleGenerationState;
  /** Generate the dataset. Calling it again returns the same promise. Rejects with `SampleCancelledError` when cancelled. */
  run(): Promise<SampleGenerationResult>;
  cancel(): void;
}

export class SampleCancelledError extends Error {
  override readonly name = 'SampleCancelledError';
  constructor() {
    super('Sample generation was cancelled.');
  }
}

export const SAMPLE_DEFAULT_BATCH_SIZE = 250;

function defaultYield(): Promise<void> {
  const timer = (globalThis as { setTimeout?: (callback: () => void, delay?: number) => unknown }).setTimeout;
  return typeof timer === 'function' ? new Promise((resolve) => { timer(resolve, 0); }) : Promise.resolve();
}

/** A cancellable runner that generates in bounded batches and yields between them so a host stays responsive. */
export function createSampleSession(recipe: SampleRecipe, options: SampleGenerationOptions = {}): SampleGenerationSession {
  let state: SampleGenerationState = 'idle';
  let cancelled = false;
  let started: Promise<SampleGenerationResult> | undefined;
  const batchSize = Math.max(1, Math.floor(options.batchSize ?? SAMPLE_DEFAULT_BATCH_SIZE));
  const yieldControl = options.yieldControl ?? defaultYield;
  const signal = options.signal;
  const onAbort = (): void => { cancelled = true; };

  const execute = async (): Promise<SampleGenerationResult> => {
    const startedAt = options.now?.();
    const validation = validateSampleRecipe(recipe);
    if (!validation.valid) throw new Error(validation.errors.join(' '));
    const builder = createSampleDatasetBuilder(recipe);
    const total = builder.total;
    let completed = 0;
    const report = (phase: SampleProgress['phase'], group?: SampleProgress['group']): void => {
      options.onProgress?.({ phase, completed, total, ...(group ? { group } : {}) });
    };
    const checkCancelled = (): void => {
      if (cancelled || signal?.aborted) throw new SampleCancelledError();
    };

    checkCancelled();
    report('generating');
    for (;;) {
      checkCancelled();
      const step = builder.step(batchSize);
      if (!step) break;
      completed = step.produced;
      report('generating', step.group);
      await yieldControl();
    }
    checkCancelled();
    report('materializing');
    await yieldControl();
    checkCancelled();
    const dataset = builder.finalize();
    report('verifying');
    const durationMs = startedAt === undefined ? undefined : Math.max(0, (options.now?.() ?? startedAt) - startedAt);
    const finished: SampleRunReport = durationMs === undefined ? dataset.report : { ...dataset.report, durationMs };
    return { dataset: durationMs === undefined ? dataset : { ...dataset, report: finished }, report: finished };
  };

  return {
    get state() { return state; },
    run() {
      if (started) return started;
      state = 'running';
      if (signal?.aborted) cancelled = true;
      signal?.addEventListener('abort', onAbort, { once: true });
      started = execute().then(
        (result) => { state = 'completed'; return result; },
        (error: unknown) => {
          state = error instanceof SampleCancelledError ? 'cancelled' : 'failed';
          throw error;
        },
      ).finally(() => signal?.removeEventListener('abort', onAbort));
      return started;
    },
    cancel() {
      cancelled = true;
    },
  };
}
