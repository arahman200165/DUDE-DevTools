import { LayoutRunner, type LayoutEvent, type LayoutRequest } from './graph-layout-protocol';

/** A channel to a layout engine: a Worker, or the main-thread fallback. Events arrive through the handler set with `onEvent`. */
export interface LayoutTransport {
  readonly kind: 'worker' | 'inline';
  post(request: LayoutRequest): void;
  onEvent(handler: (event: LayoutEvent) => void): void;
  terminate(): void;
}

export type LayoutTransportFactory = () => LayoutTransport;

/** The main-thread fallback budget: slices of 8 ms (so input stays responsive), at most 150 ticks and 2.5 s in all (about half a settle at 5,000 nodes; the rest of a big graph is the Worker's job). */
export const INLINE_LAYOUT_BUDGET = { sliceMs: 8, postEveryMs: 50, maxIterations: 150, maxTotalMs: 2500 } as const;

/** A main-thread transport over the same `LayoutRunner` the Worker uses, driven by `setTimeout` slices. Used when Workers are unavailable (and in specs). */
export function createInlineTransport(options: { now?: () => number; schedule?: (run: () => void) => void } = {}): LayoutTransport {
  let handler: ((event: LayoutEvent) => void) | null = null;
  let timer = false;
  let dead = false;
  const now = options.now ?? (() => (typeof performance === 'undefined' ? Date.now() : performance.now()));
  const schedule = options.schedule ?? ((run: () => void) => void setTimeout(run, 0));
  const runner = new LayoutRunner({ ...INLINE_LAYOUT_BUDGET, now, emit: (event) => handler?.(event) });
  const pump = (): void => {
    timer = false;
    if (dead) return;
    try {
      if (runner.slice()) kick();
    } catch (error) {
      handler?.({ type: 'error', message: error instanceof Error ? error.message : 'layout failed' });
    }
  };
  const kick = (): void => {
    if (timer || dead) return;
    timer = true;
    schedule(pump);
  };
  return {
    kind: 'inline',
    post(request) {
      if (dead) return;
      try {
        runner.handle(request);
        if (runner.working) kick();
      } catch (error) {
        handler?.({ type: 'error', message: error instanceof Error ? error.message : 'layout failed' });
      }
    },
    onEvent(next) {
      handler = next;
    },
    terminate() {
      dead = true;
      handler = null;
    },
  };
}

/** A transport over a real Worker (the layout chunk Angular builds from `graph-layout.worker.ts`); null where a Worker cannot be created. A runtime failure of the Worker arrives as an `error` event. */
export function createWorkerTransport(): LayoutTransport | null {
  if (typeof Worker !== 'function') return null;
  let worker: Worker;
  try {
    worker = new Worker(new URL('./graph-layout.worker', import.meta.url), { type: 'module' });
  } catch {
    return null;
  }
  let handler: ((event: LayoutEvent) => void) | null = null;
  worker.onmessage = (message: MessageEvent<LayoutEvent>) => handler?.(message.data);
  worker.onerror = (event: ErrorEvent) => handler?.({ type: 'error', message: event.message || 'The layout worker failed.' });
  worker.onmessageerror = () => handler?.({ type: 'error', message: 'The layout worker sent a message that could not be read.' });
  return {
    kind: 'worker',
    post: (request) => worker.postMessage(request),
    onEvent: (next) => {
      handler = next;
    },
    terminate: () => {
      handler = null;
      worker.terminate();
    },
  };
}

/** A Worker where there is one, else the main-thread fallback. */
export const createDefaultTransport: LayoutTransportFactory = () => createWorkerTransport() ?? createInlineTransport();
