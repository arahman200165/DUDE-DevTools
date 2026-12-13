import type { DocStore } from './doc-store.js';

/** How often the idle-snapshot sweep (PD-166) and the materializer catch-up run. */
export const DOC_SWEEP_INTERVAL_MS = 60_000;

/**
 * Runs the document store's periodic work: a pass that finishes materialization a crash or a failed pass left behind (the first run is
 * the start-up catch-up), then the idle snapshot sweep. Returns the stop function. A failing pass is reported by id-free message and
 * never stops the timer.
 */
export function startDocSweeps(store: DocStore, options: { intervalMs?: number; onError?: (error: unknown) => void } = {}): () => void {
  const pass = (): void => {
    try {
      store.materializer.catchUp();
      store.annotations.catchUp();
      store.canvasCards.catchUp();
      store.snapshotIfIdle();
    } catch (error) {
      options.onError?.(error);
    }
  };
  pass();
  const timer = setInterval(pass, options.intervalMs ?? DOC_SWEEP_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
