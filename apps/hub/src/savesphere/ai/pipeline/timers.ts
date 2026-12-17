import type { AiPipeline } from './pipeline.js';

/** The pipeline's maintenance tick: the lazy backfill and the sweep, every ten minutes (the first after a short delay so the start-up work settles). */
export const AI_MAINTENANCE_INTERVAL_MS = 10 * 60_000;
export const AI_MAINTENANCE_INITIAL_DELAY_MS = 5 * 60_000;

/**
 * Starts the timer (32-SS5, Milestone 1027). Each tick runs the sweep and one bounded backfill step per kind; both are cheap and only enqueue or remove, so they run in the Hub process directly (the queue runs the
 * real work). A tick that throws reports through `onError` and the next one runs as scheduled; a tick never overlaps another. Returns the stop function. It is deliberately NOT a registered Hub job id (the job
 * registry's list is closed and shared with the web and the desktop): the Processing panel shows its progress.
 */
export function startAiMaintenance(pipeline: Pick<AiPipeline, 'backfillTick' | 'sweep'>, options: { intervalMs?: number; initialDelayMs?: number; onError?: (error: unknown) => void; /** More cheap, bounded upkeep to run on every tick before the sweep (the vector store's orphan sweep, Milestone 1028). */ extra?: () => void } = {}): () => void {
  let running = false;
  const tick = (): void => {
    if (running) return;
    running = true;
    void (async (): Promise<void> => {
      try {
        try { options.extra?.(); } catch (error) { options.onError?.(error); }
        pipeline.sweep();
        await pipeline.backfillTick();
      } catch (error) {
        options.onError?.(error);
      } finally {
        running = false;
      }
    })();
  };
  let interval: NodeJS.Timeout | undefined;
  const first = setTimeout(() => {
    tick();
    interval = setInterval(tick, options.intervalMs ?? AI_MAINTENANCE_INTERVAL_MS);
    interval.unref();
  }, options.initialDelayMs ?? AI_MAINTENANCE_INITIAL_DELAY_MS);
  first.unref();
  return () => { clearTimeout(first); if (interval !== undefined) clearInterval(interval); };
}
