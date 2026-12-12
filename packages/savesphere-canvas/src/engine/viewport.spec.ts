import { describe, expect, it } from 'vitest';
import {
  FLING,
  VelocityTracker,
  applyPinch,
  applyWheel,
  clampZoom,
  fitToContent,
  panBy,
  pinchState,
  screenToWorld,
  startFling,
  stepFling,
  visibleBounds,
  wheelGesture,
  worldToScreen,
  zoomAbout,
  zoomTo,
  type Camera,
} from './viewport.js';

const cam: Camera = { tx: 100, ty: 50, zoom: 2 };

describe('the camera', () => {
  it('clamps the zoom to 10 % to 800 % and replaces nonsense with 100 %', () => {
    expect(clampZoom(0.01)).toBe(0.1);
    expect(clampZoom(99)).toBe(8);
    expect(clampZoom(1.5)).toBe(1.5);
    expect(clampZoom(NaN)).toBe(1);
    expect(clampZoom(-3)).toBe(1);
    expect(clampZoom(Infinity)).toBe(1);
  });

  it('maps world and screen both ways', () => {
    expect(worldToScreen(cam, 10, 20)).toEqual([120, 90]);
    expect(screenToWorld(cam, 120, 90)).toEqual([10, 20]);
    expect(visibleBounds(cam, { width: 400, height: 300 })).toEqual({ x0: -50, y0: -25, x1: 150, y1: 125 });
  });

  it('pans by a screen offset', () => {
    expect(panBy(cam, 5, -7)).toEqual({ tx: 105, ty: 43, zoom: 2 });
  });

  it('zooms about a point: the world point under it does not move', () => {
    const before = screenToWorld(cam, 300, 200);
    const z = zoomAbout(cam, 300, 200, 1.5);
    expect(z.zoom).toBeCloseTo(3);
    const after = screenToWorld(z, 300, 200);
    expect(after[0]).toBeCloseTo(before[0]);
    expect(after[1]).toBeCloseTo(before[1]);
  });

  it('keeps the point fixed at the limits too, and stops at them', () => {
    const top = zoomTo({ tx: 0, ty: 0, zoom: 7 }, 50, 60, 100);
    expect(top.zoom).toBe(8);
    expect(screenToWorld(top, 50, 60)[0]).toBeCloseTo(screenToWorld({ tx: 0, ty: 0, zoom: 7 }, 50, 60)[0]);
    expect(zoomAbout({ tx: 0, ty: 0, zoom: 0.1 }, 0, 0, 0.1).zoom).toBe(0.1);
    expect(zoomAbout(cam, 0, 0, NaN).zoom).toBe(2);
    expect(zoomAbout(cam, 0, 0, -1).zoom).toBe(2);
  });

  it('fits content centred, with padding, never above the max zoom', () => {
    const size = { width: 1000, height: 600 };
    const fit = fitToContent({ x0: 0, y0: 0, x1: 2000, y1: 1000 }, size);
    expect(fit.zoom).toBeCloseTo(Math.min(904 / 2000, 504 / 1000));
    const c = worldToScreen(fit, 1000, 500);
    expect(c[0]).toBeCloseTo(500);
    expect(c[1]).toBeCloseTo(300);
    expect(fitToContent({ x0: 0, y0: 0, x1: 10, y1: 10 }, size).zoom).toBe(1);
    expect(fitToContent({ x0: 0, y0: 0, x1: 10, y1: 10 }, size, { maxZoom: 8 }).zoom).toBe(8);
    expect(fitToContent({ x0: 0, y0: 0, x1: 1e9, y1: 1e9 }, size).zoom).toBe(0.1);
  });

  it('shows the origin at the centre for an empty canvas or an empty view', () => {
    expect(fitToContent(undefined, { width: 800, height: 600 })).toEqual({ tx: 400, ty: 300, zoom: 1 });
    expect(fitToContent({ x0: 0, y0: 0, x1: 5, y1: 5 }, { width: 0, height: 0 })).toEqual({ tx: 0, ty: 0, zoom: 1 });
    const point = fitToContent({ x0: 5, y0: 5, x1: 5, y1: 5 }, { width: 800, height: 600 });
    expect(point.zoom).toBe(1);
    expect(worldToScreen(point, 5, 5)).toEqual([400, 300]);
  });
});

describe('wheel and trackpad', () => {
  const ev = (o: Partial<Parameters<typeof wheelGesture>[0]> = {}) => ({ deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: false, ...o });

  it('pans by the negative of the delta', () => {
    expect(wheelGesture(ev({ deltaX: 10, deltaY: -20 }))).toEqual({ kind: 'pan', dx: -10, dy: 20 });
  });

  it('turns a shifted vertical wheel into a horizontal pan, but not a real horizontal delta', () => {
    expect(wheelGesture(ev({ deltaY: 30, shiftKey: true }))).toEqual({ kind: 'pan', dx: -30, dy: 0 });
    expect(wheelGesture(ev({ deltaX: 5, deltaY: 30, shiftKey: true }))).toEqual({ kind: 'pan', dx: -5, dy: -30 });
  });

  it('scales line and page deltas', () => {
    expect(wheelGesture(ev({ deltaY: 3, deltaMode: 1 }))).toEqual({ kind: 'pan', dx: -0, dy: -48 });
    expect(wheelGesture(ev({ deltaY: 1, deltaMode: 2 }), 600)).toEqual({ kind: 'pan', dx: -0, dy: -600 });
  });

  it('ctrl is a zoom: a scroll up zooms in, a scroll down zooms out, and one event is bounded', () => {
    const up = wheelGesture(ev({ deltaY: -5, ctrlKey: true }));
    const down = wheelGesture(ev({ deltaY: 5, ctrlKey: true }));
    expect(up.kind === 'zoom' && up.factor > 1).toBe(true);
    expect(down.kind === 'zoom' && down.factor < 1).toBe(true);
    const notch = wheelGesture(ev({ deltaY: -100, ctrlKey: true }));
    expect(notch).toEqual({ kind: 'zoom', factor: Math.exp(0.3) });
    expect(wheelGesture(ev({ deltaY: NaN, ctrlKey: true }))).toEqual({ kind: 'zoom', factor: 1 });
  });

  it('applies a wheel gesture to a camera', () => {
    expect(applyWheel(cam, { kind: 'pan', dx: 4, dy: 6 }, 0, 0)).toEqual({ tx: 104, ty: 56, zoom: 2 });
    expect(applyWheel(cam, { kind: 'zoom', factor: 2 }, 100, 50).zoom).toBe(4);
  });
});

describe('pinch', () => {
  it('follows two fingers: the world point under their midpoint stays under it', () => {
    const a0 = pinchState([100, 100], [200, 100]);
    const world = screenToWorld(cam, a0.cx, a0.cy);
    const a1 = pinchState([120, 110], [320, 110]);
    const next = applyPinch(cam, a0, a1);
    expect(next.zoom).toBeCloseTo(4);
    const back = screenToWorld(next, a1.cx, a1.cy);
    expect(back[0]).toBeCloseTo(world[0]);
    expect(back[1]).toBeCloseTo(world[1]);
  });

  it('only pans when the fingers have no distance', () => {
    const same = applyPinch(cam, { distance: 0, cx: 0, cy: 0 }, { distance: 50, cx: 10, cy: 20 });
    expect(same).toEqual({ tx: 110, ty: 70, zoom: 2 });
  });
});

describe('fling', () => {
  it('estimates the release velocity from the last 100 ms', () => {
    const v = new VelocityTracker();
    v.push(0, 0, 0);
    v.push(50, 50, 0);
    v.push(100, 100, 20);
    expect(v.velocity(100)).toEqual({ vx: 1000, vy: 200 });
    expect(v.velocity(400)).toEqual({ vx: 0, vy: 0 });
    v.reset();
    expect(v.velocity(0)).toEqual({ vx: 0, vy: 0 });
  });

  it('starts only above the minimum speed, caps the maximum and can be off', () => {
    expect(startFling({ vx: 10, vy: 10 })).toBeNull();
    expect(startFling({ vx: 1000, vy: 0 })).toEqual({ vx: 1000, vy: 0 });
    const capped = startFling({ vx: 1e6, vy: 0 })!;
    expect(Math.hypot(capped.vx, capped.vy)).toBeCloseTo(FLING.maxSpeed);
    expect(startFling({ vx: 1000, vy: 0 }, { disabled: true })).toBeNull();
    expect(startFling({ vx: NaN, vy: 0 })).toBeNull();
  });

  it('decays exponentially and travels the same distance whatever the frame rate', () => {
    const total = (frames: number, dt: number) => {
      let f: { vx: number; vy: number } | null = { vx: 4000, vy: 0 };
      let x = 0;
      for (let i = 0; i < frames && f; i++) {
        const s = stepFling(f, dt);
        x += s.dx;
        f = s.fling;
      }
      return x;
    };
    expect(total(60, 1000 / 60)).toBeCloseTo(total(120, 1000 / 120), 3);
    expect(total(60, 1000 / 60)).toBeCloseTo((FLING.tauMs / 1000) * 4000 * (1 - Math.exp(-1000 / FLING.tauMs)), 3);
  });

  it('stops below the stop speed', () => {
    let f: { vx: number; vy: number } | null = { vx: 500, vy: 0 };
    let steps = 0;
    while (f && steps < 10_000) {
      f = stepFling(f, 16).fling;
      steps++;
    }
    expect(f).toBeNull();
    expect(steps).toBeLessThan(400);
  });
});
