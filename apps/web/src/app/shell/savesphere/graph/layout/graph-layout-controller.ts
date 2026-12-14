import { mergeCachedPositions, positionsToCache } from '@dude-devtools/savesphere';
import type { GraphLayoutCache } from './graph-layout-cache';
import { createInlineTransport, type LayoutTransport, type LayoutTransportFactory } from './graph-layout-client';
import type { LayoutEvent } from './graph-layout-protocol';

export interface LayoutInput {
  nodes: { id: string }[];
  edges: { source: string; target: string }[];
  /** The `layoutCacheKey` of the graph (from the Hub): the same key means the same graph. */
  key: string;
  /** `global` or `local:<itemId>`: where the latest settled layout of this view is kept for incremental updates. */
  scope: string;
  seed?: number;
}

export type LayoutStatus = 'idle' | 'laying-out' | 'settled' | 'error';

export interface LayoutHandlers {
  /** New positions (x, y pairs in node order). `settled` is true for the final set of a run. */
  onPositions(positions: Float32Array, settled: boolean): void;
  onStatus(status: LayoutStatus, detail: { source: 'cache' | 'cold' | 'incremental'; converged: boolean }): void;
}

export interface LayoutControllerDeps {
  cache: GraphLayoutCache;
  createTransport: LayoutTransportFactory;
  /** Reduced motion: no animated settle, only the final positions are delivered. */
  reducedMotion(): boolean;
}

const toFloat32 = (positions: ArrayLike<number>): Float32Array => Float32Array.from(positions as ArrayLike<number>);

/**
 * Lays a graph out off the main thread and reuses what it knows (32-SS5, Milestone 1020; PD-251 as amended by spike 1005). `start` decides in this order: an EXACT cache hit (same `layoutCacheKey`, every node
 * known) delivers the cached positions at once and creates no transport; otherwise a layout starts from the cached positions of the same scope when there are some (an INCREMENTAL update: known nodes keep their
 * place, new ones start at their neighbors' centroid, and the layout reheats at `REHEAT_ALPHA`, or 0.3 when over a quarter of the nodes are new); otherwise a cold layout from the seeded placement. A Worker
 * that fails at run time is replaced once by the main-thread fallback. Only converged layouts are cached. Under reduced motion no intermediate frame is delivered: the graph jumps to its settled positions.
 */
export class GraphLayoutController {
  private transport: LayoutTransport | null = null;
  private generation = 0;
  private input: LayoutInput | null = null;
  private handlers: LayoutHandlers | null = null;
  private source: 'cache' | 'cold' | 'incremental' = 'cold';
  private lastStatus: LayoutStatus = 'idle';

  constructor(private readonly deps: LayoutControllerDeps) {}

  get status(): LayoutStatus {
    return this.lastStatus;
  }

  /** Starts (or restarts) a layout; whatever ran before is dropped. */
  start(input: LayoutInput, handlers: LayoutHandlers): void {
    this.stop();
    const generation = ++this.generation;
    this.input = input;
    this.handlers = handlers;
    const seed = input.seed ?? 1;
    const n = input.nodes.length;
    if (n === 0) {
      this.setStatus('settled', true);
      handlers.onPositions(new Float32Array(0), true);
      return;
    }
    const exact = this.deps.cache.get(input.key);
    const known = exact ?? this.deps.cache.latest(input.scope);
    const merged = mergeCachedPositions(input, known ?? new Map(), seed);
    if (exact !== undefined && merged.newCount === 0) {
      this.source = 'cache';
      this.setStatus('settled', true);
      handlers.onPositions(toFloat32(merged.positions), true);
      return;
    }
    const incremental = known !== undefined && merged.cachedCount > 0;
    this.source = incremental ? 'incremental' : 'cold';
    this.setStatus('laying-out', false);
    if (incremental) handlers.onPositions(toFloat32(merged.positions), false);
    this.run(generation, this.deps.createTransport(), incremental ? { positions: merged.positions, alpha: merged.alpha } : {});
  }

  private run(generation: number, transport: LayoutTransport, start: { positions?: ArrayLike<number>; alpha?: number }): void {
    const input = this.input as LayoutInput;
    this.transport = transport;
    transport.onEvent((event) => this.receive(generation, transport, event));
    transport.post({ type: 'init', nodes: input.nodes, edges: input.edges, seed: input.seed ?? 1, positions: start.positions, alpha: start.alpha, frames: !this.deps.reducedMotion() });
  }

  private receive(generation: number, transport: LayoutTransport, event: LayoutEvent): void {
    if (generation !== this.generation || transport !== this.transport) return;
    const input = this.input as LayoutInput;
    const handlers = this.handlers as LayoutHandlers;
    switch (event.type) {
      case 'positions':
        handlers.onPositions(event.positions, false);
        return;
      case 'settled':
        if (event.converged) this.deps.cache.set(input.key, input.scope, positionsToCache(input.nodes, event.positions));
        this.setStatus('settled', event.converged);
        handlers.onPositions(event.positions, true);
        return;
      case 'error':
        if (transport.kind === 'worker') {
          // A Worker that cannot run (blocked, failed to load): fall back to the main-thread budget, once.
          transport.terminate();
          this.run(generation, createInlineTransport(), {});
          return;
        }
        this.setStatus('error', false);
        return;
    }
  }

  /** Reheats the settled layout at `alpha` (default `REHEAT_ALPHA`): used after a node is pinned or the owner asks for a re-layout. */
  reheat(alpha?: number): void {
    if (this.transport === null) return;
    this.setStatus('laying-out', false);
    this.transport.post({ type: 'reheat', alpha });
  }

  pin(index: number, x: number, y: number): void {
    this.transport?.post({ type: 'pin', index, x, y });
  }

  unpin(index: number): void {
    this.transport?.post({ type: 'unpin', index });
  }

  /** Stops the running layout and releases the transport. */
  stop(): void {
    this.generation++;
    this.transport?.post({ type: 'dispose' });
    this.transport?.terminate();
    this.transport = null;
  }

  dispose(): void {
    this.stop();
    this.handlers = null;
    this.input = null;
  }

  private setStatus(status: LayoutStatus, converged: boolean): void {
    this.lastStatus = status;
    this.handlers?.onStatus(status, { source: this.source, converged });
  }
}
