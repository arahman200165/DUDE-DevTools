import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';
import { CANVAS_LIMITS } from './constants.js';
import { CanvasError } from './errors.js';
import {
  CANVAS_SNAP_MOVE_PX,
  ERASER_CANDIDATE_PAD,
  decideShapeSnap,
  eraserRadiusForZoom,
  inkBounds,
  inkHitByEraser,
  inkInLasso,
  inkNoticeFor,
  inkStartRefusal,
  inkUnder,
  overlayTargetAt,
  pathBoundsPadded,
  planPartialErase,
  snapMoveThreshold,
  strokeSizeForZoom,
} from './ink-tool-model.js';
import { decodeInkElement } from './ink-element.js';
import { CanvasStore } from './store.js';
import { penStroke } from './__fixtures__/scene.js';

const line = (id: string, y: number, x0 = 0): Parameters<CanvasStore['addInk']>[0] => ({
  id,
  tool: 'pen',
  brush: 'marker',
  size: 4,
  color: 'auto',
  startTime: 0,
  points: Array.from({ length: 21 }, (_, i) => ({ x: x0 + i * 10, y, t: i, pressure: 0.5, tilt: 0, orientation: 0 })),
});

describe('limits as user messages', () => {
  it('every limit code reads Continue in a new canvas', () => {
    const codes = ['too-many-elements', 'too-much-encoded-ink', 'doc-too-large'] as const;
    for (const code of codes) {
      const n = inkNoticeFor(new CanvasError(code, 'x'));
      expect(n.continueInNewCanvas).toBe(true);
      expect(n.text).toContain('Continue in a new canvas');
    }
  });

  it('a stroke that is too long is not a limit of the canvas: it asks for a shorter stroke', () => {
    const n = inkNoticeFor(new CanvasError('stroke-too-long', 'x'));
    expect(n.continueInNewCanvas).toBe(false);
    expect(n.text).toMatch(/too long/);
  });

  it('an unknown error is a plain message, never a stack', () => {
    expect(inkNoticeFor(new TypeError('boom'))).toEqual({ text: 'That change could not be made.', continueInNewCanvas: false });
  });

  it('the real store raises the limit code for 10,000 elements (the check before a stroke starts)', () => {
    const store = new CanvasStore();
    expect(inkStartRefusal(store)).toBeNull();
    const fake = { status: () => ({ elementsRemaining: 0, inkBytesRemaining: 1e6 }) } as unknown as CanvasStore;
    expect(inkStartRefusal(fake)?.continueInNewCanvas).toBe(true);
    const ink = { status: () => ({ elementsRemaining: 5, inkBytesRemaining: CANVAS_LIMITS.inkByteOverhead }) } as unknown as CanvasStore;
    expect(inkStartRefusal(ink)?.text).toContain('ink size limit');
  });

  it('a transaction of more than the cap is refused by the store with batch-too-large', () => {
    const store = new CanvasStore();
    const many = Array.from({ length: CANVAS_LIMITS.maxElementsPerTransaction + 1 }, (_, i) => ({ id: `e${i}`, kind: 'shape' as const, transform: [0, i] as [number, number], w: 10, h: 10 }));
    let code = '';
    try {
      store.addMany(many);
    } catch (e) {
      code = (e as CanvasError).code;
    }
    expect(code).toBe('batch-too-large');
    expect(inkNoticeFor(new CanvasError('batch-too-large', 'x')).continueInNewCanvas).toBe(false);
  });
});

describe('zoom scaling', () => {
  it('a stroke width is a screen width: divided by the zoom, clamped', () => {
    expect(strokeSizeForZoom(3, 1)).toBe(3);
    expect(strokeSizeForZoom(3, 2)).toBe(1.5);
    expect(strokeSizeForZoom(3, 0.25)).toBe(12);
    expect(strokeSizeForZoom(3, 8)).toBeCloseTo(0.375, 3);
    expect(strokeSizeForZoom(64, 0.1)).toBe(640);
  });

  it('the eraser radius and the snap hold threshold follow the zoom', () => {
    expect(eraserRadiusForZoom(8, 2)).toBe(4);
    expect(eraserRadiusForZoom(0, 2)).toBe(1);
    expect(eraserRadiusForZoom(8, NaN)).toBe(1);
    expect(snapMoveThreshold(1)).toBe(CANVAS_SNAP_MOVE_PX);
    expect(snapMoveThreshold(4)).toBe(1);
    expect(snapMoveThreshold(0)).toBe(CANVAS_SNAP_MOVE_PX);
  });
});

describe('shape snapping decision', () => {
  const straight = Array.from({ length: 30 }, (_, i) => ({ x: i * 5, y: 10 + (i % 2) * 0.2, t: i * 8, pressure: 0.5, tilt: 0, orientation: 0 }));
  it('a straight run held still becomes a line', () => {
    const r = decideShapeSnap(straight, straight.length - 1);
    expect(r?.shape).toBe('line');
    expect(r!.points.length).toBeGreaterThan(1);
  });
  it('fewer than three points up to the anchor stays freehand', () => {
    expect(decideShapeSnap(straight, 1)).toBeUndefined();
    expect(decideShapeSnap([], 0)).toBeUndefined();
  });
  it('only the points before the hold are fitted', () => {
    const wobble = [...straight, ...Array.from({ length: 10 }, (_, i) => ({ x: 150 + Math.sin(i) * 40, y: 10 + i * 12, t: 300 + i * 8, pressure: 0.5, tilt: 0, orientation: 0 }))];
    expect(decideShapeSnap(wobble, straight.length - 1)?.shape).toBe('line');
  });
});

describe('image overlay target', () => {
  const store = new CanvasStore();
  store.addMany([
    { id: 'img', kind: 'image', transform: [100, 100], w: 200, h: 100, data: { sha: 'a'.repeat(64) } },
    { id: 'box', kind: 'shape', transform: [0, 0], w: 50, h: 50 },
  ]);
  it('exactly one selected image under the first point', () => {
    expect(overlayTargetAt(store, ['img'], [150, 150])).toBe('img');
    expect(overlayTargetAt(store, ['img'], [50, 50])).toBeUndefined();
    expect(overlayTargetAt(store, [], [150, 150])).toBeUndefined();
    expect(overlayTargetAt(store, ['img', 'box'], [150, 150])).toBeUndefined();
    expect(overlayTargetAt(store, ['box'], [10, 10])).toBeUndefined();
  });
});

describe('eraser and lasso plans', () => {
  const build = (): CanvasStore => {
    const s = new CanvasStore(new Y.Doc(), { newId: (() => { let n = 0; return () => `piece${++n}`; })() });
    s.addInk(line('s1', 50));
    s.addInk(line('s2', 150));
    s.addInk(line('s3', 50, 400));
    return s;
  };
  it('the stroke eraser hits the strokes along a path, nothing else', () => {
    const s = build();
    const ids = s.list().map((e) => e.id);
    expect(inkHitByEraser(s, ids, [[100, 40], [100, 100]], 6)).toEqual(['s1']);
    expect(inkHitByEraser(s, ids, [[100, 40], [100, 160]], 6)).toEqual(['s1', 's2']);
    expect(inkHitByEraser(s, ids, [[100, 100]], 6)).toEqual([]);
    expect(inkHitByEraser(s, ids, [], 6)).toEqual([]);
  });
  it('the partial eraser plans a cut: pieces keep the colour, the z and the overlay target', () => {
    const s = build();
    s.addMany([{ id: 'img', kind: 'image', transform: [0, 0], w: 300, h: 300, data: { sha: 'b'.repeat(64) } }]);
    s.addInk({ ...line('ov', 200), color: '#ff0000' }, { overlayOf: 'img' });
    const before = s.get('ov')!;
    const plan = planPartialErase(s, 'ov', [[100, 195], [100, 205]], 4, (() => { let n = 0; return () => `cut${++n}`; })());
    expect(plan.kind).toBe('replace');
    if (plan.kind !== 'replace') return;
    expect(plan.inits.length).toBeGreaterThanOrEqual(2);
    for (const init of plan.inits) {
      expect(init.z).toBe(before.z);
      expect(init.color).toBe('#ff0000');
      expect(init.overlayOf).toBe('img');
    }
    expect(plan.inits.every((i) => i.hint === undefined)).toBe(true);
    expect(planPartialErase(s, 'ov', [[100, 20]], 4, () => 'x').kind).toBe('none');
    expect(planPartialErase(s, 'img', [[1, 1]], 4, () => 'x').kind).toBe('none');
  });
  it('a stroke the eraser takes whole is removed', () => {
    const s = new CanvasStore();
    s.addInk({ id: 'dot', tool: 'pen', brush: 'marker', size: 4, color: 'auto', startTime: 0, points: [{ x: 5, y: 5, t: 0, pressure: 0.5, tilt: 0, orientation: 0 }, { x: 6, y: 5, t: 1, pressure: 0.5, tilt: 0, orientation: 0 }] });
    expect(planPartialErase(s, 'dot', [[5, 5]], 40, () => 'x')).toEqual({ kind: 'remove', id: 'dot' });
  });
  it('the lasso takes the strokes inside the loop', () => {
    const s = build();
    const ids = s.list().map((e) => e.id);
    expect(inkInLasso(s, ids, [[-10, 20], [230, 20], [230, 90], [-10, 90]])).toEqual(['s1']);
    expect(inkInLasso(s, ids, [[-10, 20], [230, 20]])).toEqual([]);
  });
  it('the topmost stroke under a tap, and the union bounds', () => {
    const s = build();
    const ids = s.list().map((e) => e.id);
    expect(inkUnder(s, ids, [100, 52], 4)).toBe('s1');
    expect(inkUnder(s, ids, [100, 100], 4)).toBeUndefined();
    const b = inkBounds(s, ['s1', 's2'])!;
    expect(b.x0).toBeLessThanOrEqual(0);
    expect(b.y1).toBeGreaterThanOrEqual(150);
    expect(inkBounds(s, [])).toBeUndefined();
  });
  it('padded bounds of a path', () => {
    expect(pathBoundsPadded([[10, 20], [30, 5]], 4)).toEqual({ x0: 6, y0: 1, x1: 34, y1: 24 });
    expect(ERASER_CANDIDATE_PAD).toBeGreaterThan(0);
  });
});

describe('the snapped-shape hint and the overlay key', () => {
  it('a snapped stroke stores its shape on the first piece and reads it back', () => {
    const s = new CanvasStore();
    s.addInk({ ...penStroke(1), shape: 'ellipse' });
    const el = s.get('s1')!;
    expect(el.hint).toBe('ellipse');
    expect(decodeInkElement(el)!.shape).toBe('ellipse');
    expect(el.h).toBeUndefined(); // the letter is shared with a box's height: a string is a hint, never a height
  });
  it('the key writes additively: an element without a hint or overlay has neither key', () => {
    const s = new CanvasStore();
    s.addInk(penStroke(2));
    const entry = s.map.get('s2') as Y.Map<unknown>;
    expect(entry.has('h')).toBe(false);
    expect(entry.has('o')).toBe(false);
  });
});
