import { REHEAT_ALPHA, createLayout, type Layout } from '@dude-devtools/savesphere/graph/layout';

/**
 * The layout worker protocol (32-SS5, Milestone 1020; PD-251 as amended by spike 1005) as a pure state machine with no DOM, no Worker and no timer: the same `LayoutRunner` is driven by the Worker (a
 * MessageChannel yield between slices) and by the main-thread fallback (a `setTimeout` between slices, with an iteration and wall-clock budget). A slice runs the force layout for a few milliseconds and, at most
 * every `postEveryMs`, emits the positions so a canvas can follow the settle; when the layout settles (or the budget ends) it emits `settled` with the final positions.
 *
 * Requests: `init` (nodes, edges, seed, optional starting positions and alpha from the cache, `settled` to skip the layout entirely, `frames: false` for reduced motion: no intermediate frames), `reheat`, `pin`,
 * `unpin` and `dispose`. Events: `positions` (a Float32Array of x, y pairs in node order, transferred), `settled` and `error`.
 */
export interface LayoutInitRequest {
  type: 'init';
  nodes: { id: string }[];
  edges: { source: string; target: string }[];
  seed: number;
  /** Starting x, y pairs in node order (a cache hit or `mergeCachedPositions`). */
  positions?: ArrayLike<number>;
  /** The starting alpha: 1 for a fresh layout, a low reheat alpha for cached positions. */
  alpha?: number;
  /** The positions are already a settled layout: answer `settled` at once and run nothing. */
  settled?: boolean;
  /** False emits only the final `settled` (reduced motion: no animated settle). Default true. */
  frames?: boolean;
}

export type LayoutRequest =
  | LayoutInitRequest
  | { type: 'reheat'; alpha?: number }
  | { type: 'pin'; index: number; x: number; y: number }
  | { type: 'unpin'; index: number }
  | { type: 'dispose' };

export type LayoutEvent =
  | { type: 'positions'; positions: Float32Array; alpha: number }
  | { type: 'settled'; positions: Float32Array; iterations: number; converged: boolean }
  | { type: 'error'; message: string };

export interface LayoutRunnerOptions {
  /** The wall-clock budget of one slice (a Worker can yield often; the main thread keeps this small). */
  sliceMs: number;
  /** The least time between two `positions` frames. */
  postEveryMs: number;
  /** A cap on the ticks of one run (a layout normally settles in about 300; a reheat in far fewer). */
  maxIterations: number;
  /** A cap on the wall-clock time of one run (the main-thread fallback). Default no limit. */
  maxTotalMs?: number;
  now(): number;
  emit(event: LayoutEvent): void;
}

const TICKS_PER_SLICE = 40;

export class LayoutRunner {
  private layout: Layout | null = null;
  private pending = false;
  private iterations = 0;
  private startedAt = 0;
  private lastPost = Number.NEGATIVE_INFINITY;
  private frames = true;

  constructor(private readonly options: LayoutRunnerOptions) {}

  /** True while a run has work left (the host keeps calling `slice`). */
  get working(): boolean {
    return this.pending;
  }

  handle(request: LayoutRequest): void {
    const { options } = this;
    switch (request.type) {
      case 'init': {
        this.layout = createLayout({ nodes: request.nodes, edges: request.edges }, { seed: request.seed, positions: request.positions, alpha: request.alpha, now: options.now });
        this.frames = request.frames !== false;
        this.lastPost = Number.NEGATIVE_INFINITY;
        if (request.settled === true) {
          this.pending = false;
          options.emit({ type: 'settled', positions: this.layout.positions(), iterations: 0, converged: true });
        } else {
          this.begin();
        }
        return;
      }
      case 'reheat':
        if (this.layout === null) return;
        this.layout.reheat(request.alpha ?? REHEAT_ALPHA);
        this.begin();
        return;
      case 'pin':
        if (this.layout === null || !(request.index >= 0 && request.index < this.layout.n)) return;
        this.layout.pin(request.index, request.x, request.y);
        if (!this.pending) {
          this.layout.reheat(REHEAT_ALPHA);
          this.begin();
        }
        return;
      case 'unpin':
        if (this.layout === null || !(request.index >= 0 && request.index < this.layout.n)) return;
        this.layout.unpin(request.index);
        return;
      case 'dispose':
        this.layout = null;
        this.pending = false;
        return;
    }
  }

  private begin(): void {
    this.pending = true;
    this.iterations = 0;
    this.startedAt = this.options.now();
  }

  /** Runs one slice; returns true when more work remains. A slice that finishes the run emits `settled`. */
  slice(): boolean {
    const { options, layout } = this;
    if (layout === null || !this.pending) return false;
    const room = options.maxIterations - this.iterations;
    const result = layout.run({ maxIterations: Math.max(0, Math.min(TICKS_PER_SLICE, room)), maxMs: options.sliceMs });
    this.iterations += result.iterations;
    const now = options.now();
    const overTime = options.maxTotalMs !== undefined && now - this.startedAt >= options.maxTotalMs;
    if (result.settled || this.iterations >= options.maxIterations || overTime) {
      this.pending = false;
      options.emit({ type: 'settled', positions: layout.positions(), iterations: this.iterations, converged: result.settled });
      return false;
    }
    if (this.frames && now - this.lastPost >= options.postEveryMs) {
      this.lastPost = now;
      options.emit({ type: 'positions', positions: layout.positions(), alpha: layout.alpha() });
    }
    return true;
  }
}
