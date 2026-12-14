import { describe, expect, it } from 'vitest';
import { REHEAT_ALPHA } from '@dude-devtools/savesphere';
import { LayoutRunner, type LayoutEvent, type LayoutInitRequest } from './graph-layout-protocol';

const ring = (n: number): Pick<LayoutInitRequest, 'nodes' | 'edges'> => ({
  nodes: Array.from({ length: n }, (_, i) => ({ id: `n${i}` })),
  edges: Array.from({ length: n }, (_, i) => ({ source: `n${i}`, target: `n${(i + 1) % n}` })),
});

function setup(options: Partial<ConstructorParameters<typeof LayoutRunner>[0]> = {}) {
  const events: LayoutEvent[] = [];
  let clock = 0;
  const runner = new LayoutRunner({ sliceMs: 1000, postEveryMs: 0, maxIterations: 1000, now: () => (clock += 1), emit: (e) => events.push(e), ...options });
  const drain = (limit = 1000): number => { let slices = 0; while (runner.slice() && slices < limit) slices++; return slices; };
  return { runner, events, drain };
}

describe('LayoutRunner', () => {
  it('runs a fresh layout in slices, emitting frames and then settled with the final positions', () => {
    const { runner, events, drain } = setup();
    runner.handle({ type: 'init', ...ring(12), seed: 1 });
    expect(runner.working).toBe(true);
    expect(events).toEqual([]);
    drain();
    expect(runner.working).toBe(false);
    const kinds = events.map((e) => e.type);
    expect(kinds.at(-1)).toBe('settled');
    expect(kinds.filter((k) => k === 'settled')).toHaveLength(1);
    expect(kinds).toContain('positions');
    const settled = events.at(-1) as Extract<LayoutEvent, { type: 'settled' }>;
    expect(settled.converged).toBe(true);
    expect(settled.positions).toHaveLength(24);
    expect(settled.positions.every(Number.isFinite)).toBe(true);
    expect(settled.iterations).toBeGreaterThan(50);
  });

  it('is deterministic for the same seed', () => {
    const run = (): Float32Array => { const s = setup(); s.runner.handle({ type: 'init', ...ring(10), seed: 7 }); s.drain(); return (s.events.at(-1) as Extract<LayoutEvent, { type: 'settled' }>).positions; };
    expect([...run()]).toEqual([...run()]);
  });

  it('emits no intermediate frames when frames is false (reduced motion): only the settled positions', () => {
    const { runner, events, drain } = setup();
    runner.handle({ type: 'init', ...ring(12), seed: 1, frames: false });
    drain();
    expect(events.map((e) => e.type)).toEqual(['settled']);
  });

  it('throttles the frames to one per postEveryMs', () => {
    const { runner, events, drain } = setup({ postEveryMs: 1_000_000 });
    runner.handle({ type: 'init', ...ring(12), seed: 1 });
    drain();
    expect(events.filter((e) => e.type === 'positions')).toHaveLength(1);
  });

  it('answers settled at once, running nothing, for positions that are already a settled layout', () => {
    const { runner, events } = setup();
    const positions = Float64Array.from({ length: 8 }, (_, i) => i * 10);
    runner.handle({ type: 'init', ...ring(4), seed: 1, positions, settled: true });
    expect(runner.working).toBe(false);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'settled', iterations: 0, converged: true });
    expect([...(events[0] as { positions: Float32Array }).positions]).toEqual([...positions]);
  });

  it('starts an incremental layout from cached positions at a low alpha and moves them little', () => {
    const cold = setup();
    cold.runner.handle({ type: 'init', ...ring(12), seed: 1 });
    cold.drain();
    const settled = (cold.events.at(-1) as Extract<LayoutEvent, { type: 'settled' }>).positions;
    const warm = setup();
    warm.runner.handle({ type: 'init', ...ring(12), seed: 1, positions: settled, alpha: REHEAT_ALPHA });
    const frames = warm.drain();
    const after = (warm.events.at(-1) as Extract<LayoutEvent, { type: 'settled' }>);
    expect(after.iterations).toBeLessThan((cold.events.at(-1) as Extract<LayoutEvent, { type: 'settled' }>).iterations);
    expect(frames).toBeGreaterThanOrEqual(0);
    let moved = 0;
    for (let i = 0; i < settled.length; i++) moved = Math.max(moved, Math.abs((settled[i] as number) - (after.positions[i] as number)));
    expect(moved).toBeLessThan(60);
  });

  it('stops at the iteration budget with converged false', () => {
    const { runner, events, drain } = setup({ maxIterations: 5 });
    runner.handle({ type: 'init', ...ring(12), seed: 1 });
    drain();
    expect(events.at(-1)).toMatchObject({ type: 'settled', iterations: 5, converged: false });
  });

  it('stops at the wall-clock budget with converged false', () => {
    let t = 0;
    const { runner, events, drain } = setup({ now: () => (t += 10), maxTotalMs: 25, sliceMs: 1 });
    runner.handle({ type: 'init', ...ring(12), seed: 1 });
    drain();
    expect(events.at(-1)).toMatchObject({ type: 'settled', converged: false });
  });

  it('reheats a settled layout and settles again; a reheat before init is ignored', () => {
    const { runner, events, drain } = setup();
    runner.handle({ type: 'reheat' });
    expect(runner.working).toBe(false);
    runner.handle({ type: 'init', ...ring(8), seed: 1 });
    drain();
    const first = events.filter((e) => e.type === 'settled').length;
    runner.handle({ type: 'reheat', alpha: 0.05 });
    expect(runner.working).toBe(true);
    drain();
    expect(events.filter((e) => e.type === 'settled').length).toBe(first + 1);
  });

  it('pins a node and reheats a settled layout so its neighbors follow; unpin and bad indexes are harmless', () => {
    const { runner, events, drain } = setup();
    runner.handle({ type: 'init', ...ring(8), seed: 1 });
    drain();
    runner.handle({ type: 'pin', index: 99, x: 0, y: 0 });
    expect(runner.working).toBe(false);
    runner.handle({ type: 'pin', index: 0, x: 500, y: 500 });
    expect(runner.working).toBe(true);
    drain();
    const positions = (events.at(-1) as Extract<LayoutEvent, { type: 'settled' }>).positions;
    expect([positions[0], positions[1]]).toEqual([500, 500]);
    runner.handle({ type: 'unpin', index: 0 });
    runner.handle({ type: 'unpin', index: -1 });
  });

  it('dispose ends the run and later slices do nothing', () => {
    const { runner, events } = setup();
    runner.handle({ type: 'init', ...ring(8), seed: 1 });
    runner.handle({ type: 'dispose' });
    expect(runner.slice()).toBe(false);
    expect(events).toEqual([]);
  });
});
