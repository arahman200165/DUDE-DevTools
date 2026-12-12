import { describe, expect, it } from 'vitest';
import { GestureTracker, type PointerSample } from './gestures.js';
import type { Camera } from './viewport.js';

const cam: Camera = { tx: 0, ty: 0, zoom: 1 };
let clock = 0;
const s = (type: PointerSample['type'], id: number, kind: PointerSample['kind'], x: number, y: number, o: Partial<PointerSample> = {}): PointerSample => ({
  type,
  id,
  kind,
  x,
  y,
  button: 0,
  buttons: type === 'up' ? 0 : 1,
  time: (clock += 16),
  ...o,
});

describe('mouse', () => {
  it('does not pan with the primary button alone (that is the selection\'s)', () => {
    const g = new GestureTracker();
    expect(g.handle(s('down', 1, 'mouse', 10, 10), cam).consumed).toBe(false);
    expect(g.handle(s('move', 1, 'mouse', 50, 50), cam)).toEqual({ camera: cam, consumed: false });
    expect(g.panning).toBe(false);
  });

  it('pans with the middle button', () => {
    const g = new GestureTracker();
    expect(g.handle(s('down', 1, 'mouse', 10, 10, { button: 1, buttons: 4 }), cam).consumed).toBe(true);
    const out = g.handle(s('move', 1, 'mouse', 30, 25, { buttons: 4 }), cam);
    expect(out.camera).toEqual({ tx: 20, ty: 15, zoom: 1 });
    expect(out.consumed).toBe(true);
  });

  it('pans with the primary button while space is held', () => {
    const g = new GestureTracker();
    g.spaceHeld = true;
    expect(g.handle(s('down', 1, 'mouse', 0, 0), cam).consumed).toBe(true);
    expect(g.handle(s('move', 1, 'mouse', 7, 9), cam).camera).toEqual({ tx: 7, ty: 9, zoom: 1 });
  });

  it('ends a drag when the move says no button is down (released outside the window)', () => {
    const g = new GestureTracker();
    g.handle(s('down', 1, 'mouse', 0, 0, { button: 1, buttons: 4 }), cam);
    expect(g.handle(s('move', 1, 'mouse', 5, 5, { buttons: 0 }), cam).consumed).toBe(false);
    expect(g.panning).toBe(false);
  });

  it('reports the release velocity of a quick drag, and none for a slow one or a pause', () => {
    const g = new GestureTracker();
    clock = 1000;
    g.handle(s('down', 1, 'mouse', 0, 0, { button: 1, buttons: 4, time: 1000 }), cam);
    let c = cam;
    for (let i = 1; i <= 6; i++) c = g.handle(s('move', 1, 'mouse', i * 20, 0, { buttons: 4, time: 1000 + i * 16 }), c).camera;
    const fast = g.handle(s('up', 1, 'mouse', 120, 0, { time: 1000 + 6 * 16 + 1 }), c);
    expect(fast.release!.vx).toBeGreaterThan(1000);
    expect(fast.release!.vy).toBe(0);
    g.handle(s('down', 1, 'mouse', 0, 0, { button: 1, buttons: 4, time: 5000 }), cam);
    g.handle(s('move', 1, 'mouse', 40, 0, { buttons: 4, time: 5016 }), cam);
    const paused = g.handle(s('up', 1, 'mouse', 40, 0, { time: 6000 }), cam);
    expect(paused.release).toEqual({ vx: 0, vy: 0 });
    g.handle(s('down', 1, 'mouse', 0, 0, { button: 1, buttons: 4, time: 7000 }), cam);
    expect(g.handle(s('cancel', 1, 'mouse', 0, 0, { time: 7010 }), cam).release).toBeUndefined();
  });
});

describe('pen', () => {
  it('never pans, however it moves, and a hover is not a gesture', () => {
    const g = new GestureTracker({ oneFingerPan: true });
    g.spaceHeld = true;
    for (const type of ['down', 'move', 'up'] as const) {
      const out = g.handle(s(type, 1, 'pen', 10 * clock, 5, { button: 1, buttons: type === 'move' ? 0 : 1 }), cam);
      expect(out).toEqual({ camera: cam, consumed: false });
    }
    expect(g.panning).toBe(false);
    expect(g.pinching).toBe(false);
  });

  it('does not disturb a two-finger pinch in progress', () => {
    const g = new GestureTracker();
    g.handle(s('down', 1, 'touch', 100, 100), cam);
    g.handle(s('down', 2, 'touch', 200, 100), cam);
    expect(g.handle(s('move', 9, 'pen', 0, 0, { buttons: 0 }), cam).consumed).toBe(false);
    expect(g.pinching).toBe(true);
  });
});

describe('touch', () => {
  it('leaves one finger to the tools by default', () => {
    const g = new GestureTracker();
    expect(g.handle(s('down', 1, 'touch', 10, 10), cam).consumed).toBe(false);
    expect(g.handle(s('move', 1, 'touch', 60, 60), cam).consumed).toBe(false);
  });

  it('asks a function at each touch-down: palm rejection while a pen is near (Milestone 992)', () => {
    let penNear = true;
    const g = new GestureTracker({ oneFingerPan: () => !penNear });
    expect(g.handle(s('down', 1, 'touch', 10, 10), cam).consumed).toBe(false); // a palm beside the pen neither pans nor is taken
    g.handle(s('up', 1, 'touch', 10, 10), cam);
    penNear = false;
    expect(g.handle(s('down', 2, 'touch', 10, 10), cam).consumed).toBe(true);
    g.handle(s('up', 2, 'touch', 10, 10), cam);
    g.setOneFingerPan(true);
    expect(g.handle(s('down', 3, 'touch', 10, 10), cam).consumed).toBe(true);
  });

  it('two fingers still pan and pinch while the one-finger setting says no', () => {
    const g = new GestureTracker({ oneFingerPan: () => false });
    g.handle(s('down', 1, 'touch', 100, 100), cam);
    g.handle(s('down', 2, 'touch', 200, 100), cam);
    expect(g.pinching).toBe(true);
  });

  it('pans with one finger when the host allows it (a read-only canvas)', () => {
    const g = new GestureTracker({ oneFingerPan: true });
    expect(g.handle(s('down', 1, 'touch', 10, 10), cam).consumed).toBe(true);
    expect(g.handle(s('move', 1, 'touch', 25, 40), cam).camera).toEqual({ tx: 15, ty: 30, zoom: 1 });
  });

  it('pinches with two fingers: zoom about the midpoint, and pan with the midpoint', () => {
    const g = new GestureTracker();
    g.handle(s('down', 1, 'touch', 100, 100), cam);
    expect(g.handle(s('down', 2, 'touch', 200, 100), cam).consumed).toBe(true);
    expect(g.pinching).toBe(true);
    g.handle(s('move', 1, 'touch', 50, 100), cam);
    const out = g.handle(s('move', 2, 'touch', 250, 100), cam);
    expect(out.consumed).toBe(true);
    expect(out.camera.zoom).toBeGreaterThan(1);
  });

  it('a second finger cancels a one-finger pan, and lifting one finger does not fling or jump', () => {
    const g = new GestureTracker({ oneFingerPan: true });
    g.handle(s('down', 1, 'touch', 10, 10), cam);
    g.handle(s('down', 2, 'touch', 110, 10), cam);
    expect(g.panning).toBe(false);
    const up = g.handle(s('up', 2, 'touch', 110, 10), cam);
    expect(up.consumed).toBe(true);
    expect(up.release).toBeUndefined();
    expect(g.pinching).toBe(false);
    // the remaining finger carries on panning from where it is
    expect(g.panning).toBe(true);
    expect(g.handle(s('move', 1, 'touch', 14, 10), cam).camera).toEqual({ tx: 4, ty: 0, zoom: 1 });
  });

  it('with one-finger pan off, the remaining finger does not pan', () => {
    const g = new GestureTracker();
    g.handle(s('down', 1, 'touch', 10, 10), cam);
    g.handle(s('down', 2, 'touch', 110, 10), cam);
    g.handle(s('up', 2, 'touch', 110, 10), cam);
    expect(g.panning).toBe(false);
  });

  it('reset forgets everything', () => {
    const g = new GestureTracker({ oneFingerPan: true });
    g.handle(s('down', 1, 'touch', 10, 10), cam);
    g.reset();
    expect(g.panning).toBe(false);
    expect(g.handle(s('move', 1, 'touch', 99, 99), cam).consumed).toBe(false);
  });
});
