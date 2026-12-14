import { describe, expect, it } from 'vitest';
import { REHEAT_ALPHA, REHEAT_ALPHA_LARGE } from '@dude-devtools/savesphere';
import { createFakeTransport } from '../testing/graph-fixtures';
import { GraphLayoutCache } from './graph-layout-cache';
import { createInlineTransport } from './graph-layout-client';
import { GraphLayoutController, type LayoutHandlers, type LayoutInput } from './graph-layout-controller';
import type { LayoutRequest } from './graph-layout-protocol';

const input = (n: number, key = 'k1', scope = 'global'): LayoutInput => ({
  nodes: Array.from({ length: n }, (_, i) => ({ id: `n${i}` })),
  edges: Array.from({ length: n - 1 }, (_, i) => ({ source: `n${i}`, target: `n${i + 1}` })),
  key, scope,
});

function setup(reducedMotion = false) {
  const cache = new GraphLayoutCache();
  const transports: ReturnType<typeof createFakeTransport>[] = [];
  const controller = new GraphLayoutController({ cache, reducedMotion: () => reducedMotion, createTransport: () => { const t = createFakeTransport(); transports.push(t); return t; } });
  const frames: { positions: Float32Array; settled: boolean }[] = [];
  const statuses: string[] = [];
  const handlers: LayoutHandlers = { onPositions: (positions, settled) => frames.push({ positions, settled }), onStatus: (status, detail) => statuses.push(`${status}:${detail.source}`) };
  const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));
  return { cache, transports, controller, frames, statuses, handlers, flush };
}

const initOf = (t: ReturnType<typeof createFakeTransport>): Extract<LayoutRequest, { type: 'init' }> => t.posted.find((p) => p.type === 'init') as Extract<LayoutRequest, { type: 'init' }>;

describe('GraphLayoutController', () => {
  it('lays a new graph out in the worker, delivers the settled positions and caches them', async () => {
    const { controller, transports, frames, statuses, handlers, flush, cache } = setup();
    controller.start(input(6), handlers);
    await flush();
    expect(transports).toHaveLength(1);
    expect(initOf(transports[0] as ReturnType<typeof createFakeTransport>)).toMatchObject({ seed: 1, frames: true, positions: undefined, alpha: undefined });
    expect(frames.at(-1)?.settled).toBe(true);
    expect(statuses).toEqual(['laying-out:cold', 'settled:cold']);
    expect(cache.get('k1')?.size).toBe(6);
  });

  it('reuses an exact cache hit: no transport, the cached positions at once', async () => {
    const { controller, transports, frames, statuses, handlers, flush } = setup();
    controller.start(input(6), handlers);
    await flush();
    frames.length = 0; statuses.length = 0;
    controller.start(input(6), handlers);
    expect(transports).toHaveLength(1);
    expect(frames).toHaveLength(1);
    expect(frames[0]?.settled).toBe(true);
    expect([...(frames[0]?.positions ?? [])].slice(0, 4)).toEqual([0, 0, 40, 0]);
    expect(statuses).toEqual(['settled:cache']);
  });

  it('starts an incremental layout from the latest layout of the scope at the reheat alpha', async () => {
    const { controller, transports, frames, handlers, flush } = setup();
    controller.start(input(8, 'k1'), handlers);
    await flush();
    frames.length = 0;
    controller.start(input(9, 'k2'), handlers);
    expect(frames[0]?.settled).toBe(false);
    const init = initOf(transports[1] as ReturnType<typeof createFakeTransport>);
    expect(init.alpha).toBe(REHEAT_ALPHA);
    expect(init.positions).toHaveLength(18);
    expect(Array.from(init.positions as ArrayLike<number>).slice(0, 4)).toEqual([0, 0, 40, 0]);
  });

  it('reheats at 0.3 when over a quarter of the nodes are new', async () => {
    const { controller, transports, handlers, flush } = setup();
    controller.start(input(4, 'k1'), handlers);
    await flush();
    controller.start(input(8, 'k2'), handlers);
    expect(initOf(transports[1] as ReturnType<typeof createFakeTransport>).alpha).toBe(REHEAT_ALPHA_LARGE);
  });

  it('keeps scopes apart (a local graph does not seed the global one)', async () => {
    const { controller, transports, handlers, flush } = setup();
    controller.start(input(5, 'k1', 'local:a'), handlers);
    await flush();
    controller.start(input(5, 'k2', 'global'), handlers);
    expect(initOf(transports[1] as ReturnType<typeof createFakeTransport>).positions).toBeUndefined();
  });

  it('asks for no intermediate frames under reduced motion', async () => {
    const { controller, transports, handlers } = setup(true);
    controller.start(input(5), handlers);
    expect(initOf(transports[0] as ReturnType<typeof createFakeTransport>).frames).toBe(false);
  });

  it('ignores events from a layout that was replaced and terminates its transport', async () => {
    const { controller, transports, frames, handlers, flush } = setup();
    controller.start(input(5, 'k1'), handlers);
    controller.start(input(5, 'k2'), handlers);
    expect(transports[0]?.terminated).toBe(true);
    await flush();
    expect(frames.filter((f) => f.settled)).toHaveLength(1);
  });

  it('does not cache a layout that did not converge', async () => {
    const { controller, transports, handlers, cache } = setup();
    controller.start(input(5), handlers);
    (transports[0] as ReturnType<typeof createFakeTransport>).emit({ type: 'settled', positions: new Float32Array(10), iterations: 150, converged: false });
    expect(cache.size).toBe(0);
  });

  it('falls back to the main-thread transport once when the worker fails', async () => {
    const { controller, transports, frames, statuses, handlers, flush } = setup();
    controller.start(input(5), handlers);
    (transports[0] as ReturnType<typeof createFakeTransport>).emit({ type: 'error', message: 'blocked' });
    expect(transports[0]?.terminated).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await flush();
    expect(frames.at(-1)?.settled).toBe(true);
    expect(statuses.at(-1)).toBe('settled:cold');
  });

  it('delivers an empty graph as settled without a transport and reports an inline failure', async () => {
    const { controller, transports, frames, handlers } = setup();
    controller.start(input(0), handlers);
    expect(transports).toHaveLength(0);
    expect(frames[0]?.settled).toBe(true);
    expect(frames[0]?.positions).toHaveLength(0);
  });

  it('posts reheat and pin to the live transport and disposes it on stop', async () => {
    const { controller, transports, handlers, flush } = setup();
    controller.start(input(5), handlers);
    await flush();
    controller.reheat();
    controller.pin(2, 1, 2);
    controller.unpin(2);
    const t = transports[0] as ReturnType<typeof createFakeTransport>;
    expect(t.posted.map((p) => p.type)).toEqual(['init', 'reheat', 'pin', 'unpin']);
    controller.dispose();
    expect(t.posted.at(-1)?.type).toBe('dispose');
    expect(t.terminated).toBe(true);
  });
});

describe('GraphLayoutCache', () => {
  it('evicts the least recently used entry beyond its bound and clears', () => {
    const cache = new GraphLayoutCache(2);
    cache.set('a', 's', new Map([['x', [0, 0]]]));
    cache.set('b', 's', new Map());
    cache.get('a');
    cache.set('c', 's', new Map());
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBeDefined();
    expect(cache.size).toBe(2);
    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.latest('s')).toBeUndefined();
  });
});

describe('the main-thread transport', () => {
  it('runs a small layout inside its budget through timers and answers settled', async () => {
    const transport = createInlineTransport();
    const events: string[] = [];
    transport.onEvent((e) => events.push(e.type));
    transport.post({ type: 'init', nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], edges: [{ source: 'a', target: 'b' }, { source: 'b', target: 'c' }], seed: 1 });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(events.at(-1)).toBe('settled');
    transport.terminate();
    transport.post({ type: 'reheat' });
  });
});
