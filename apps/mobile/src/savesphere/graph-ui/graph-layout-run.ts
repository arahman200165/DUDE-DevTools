import { createLayout, mergeCachedPositions, type LayoutGraph, type PositionCache } from '@dude-devtools/savesphere/graph/layout';

/**
 * The force layout in slices on the JavaScript thread (32-SS6, Milestone 1111): the in-house portable layout, yielding between slices so touches are still answered, with a wall-clock budget for a large graph. Cached
 * positions (the last settled ones of this screen) keep the graph still when the replica changes.
 */
export const SLICE_MS = 24;
export const FRAME_EVERY_MS = 300;
export const TOTAL_MS = 10_000;

export interface LayoutRunHost {
  readonly schedule: (step: () => void) => () => void;
  readonly now: () => number;
}

const timerHost: LayoutRunHost = {
  schedule: step => { const timer = setTimeout(step, 0); return () => clearTimeout(timer); },
  now: () => Date.now(),
};

/** Lays the graph out, calling `frame` now and then and once more, with `done`, at the end. Returns the cancel function. */
export function runLayout(graph: LayoutGraph, cache: PositionCache, frame: (positions: Float32Array, done: boolean) => void, host: LayoutRunHost = timerHost): () => void {
  const seeded = mergeCachedPositions(graph, cache);
  const layout = createLayout(graph, { positions: seeded.positions, alpha: seeded.alpha, now: host.now });
  const started = host.now();
  let shown = started;
  let stopped = false;
  let cancel = (): void => undefined;
  const step = (): void => {
    if (stopped) return;
    const result = layout.run({ maxMs: SLICE_MS });
    const now = host.now();
    const done = result.settled || layout.n === 0 || now - started >= TOTAL_MS;
    if (done || now - shown >= FRAME_EVERY_MS) { shown = now; frame(layout.positions(), done); }
    if (!done) cancel = host.schedule(step);
  };
  frame(layout.positions(), false);
  cancel = host.schedule(step);
  return () => { stopped = true; cancel(); };
}
