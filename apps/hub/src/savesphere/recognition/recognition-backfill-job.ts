import type { JobHandle } from '../../jobs/job-status.js';
import type { OcrCoverage } from './ocr-coverage.js';

/** The `savesphere-recognition-backfill` job ticks every ten minutes (32-SS4, Milestone 986, PD-230, PD-235). */
export const RECOGNITION_BACKFILL_INTERVAL_MS = 10 * 60_000;
/** The first tick waits this long after start so the engines and the start-up catch-up settle first. */
export const RECOGNITION_BACKFILL_INITIAL_DELAY_MS = 4 * 60_000;

type Tick = Awaited<ReturnType<OcrCoverage['backfillTick']>>;

export function recognitionBackfillSummary(tick: Tick): string {
  const { progress } = tick;
  const counts = `${progress.scanned} item${progress.scanned === 1 ? '' : 's'} checked, ${progress.queued} recognition job${progress.queued === 1 ? '' : 's'} queued`;
  switch (tick.state) {
    case 'no-engine': return 'No text recognition engine is available on this Hub, so the backfill has not started.';
    case 'no-queue': return 'The work queue is not available, so the backfill cannot run.';
    case 'done': return `The backfill finished (${counts}).`;
    case 'queued': return `Started the backfill (${counts} so far).`;
    default: return `The backfill is running (${counts} so far).`;
  }
}

/**
 * Ticks `OcrCoverage.backfillTick` every ten minutes (the first after `initialDelayMs`) and reports each tick to the job registry. A tick queues the one-time `recognition.backfill` queue job when an engine is available and
 * the walk is not finished; the QUEUE runs the throttled, resumable walk (`ocr-coverage.ts`), so a restart, a crash or a second tick never duplicates it. A finished backfill or a Hub with no engine is `skipped`. Returns the stop function.
 */
export function startRecognitionBackfill(service: Pick<OcrCoverage, 'backfillTick'>, options: { intervalMs?: number; initialDelayMs?: number; job?: JobHandle; onError?: (error: unknown) => void } = {}): () => void {
  let running = false;
  const run = (): void => {
    if (running) return;
    running = true;
    const work = async (): Promise<void> => {
      try {
        if (options.job) {
          await options.job.track(() => service.backfillTick(), (tick) => ({ outcome: tick.state === 'queued' || tick.state === 'running' ? 'success' : 'skipped', summary: recognitionBackfillSummary(tick) }));
        } else {
          await service.backfillTick();
        }
      } catch (error) {
        options.onError?.(error);
      } finally {
        running = false;
      }
    };
    void work();
  };
  let interval: NodeJS.Timeout | undefined;
  const first = setTimeout(() => {
    run();
    interval = setInterval(run, options.intervalMs ?? RECOGNITION_BACKFILL_INTERVAL_MS);
    interval.unref();
  }, options.initialDelayMs ?? RECOGNITION_BACKFILL_INITIAL_DELAY_MS);
  first.unref();
  return () => { clearTimeout(first); if (interval !== undefined) clearInterval(interval); };
}
