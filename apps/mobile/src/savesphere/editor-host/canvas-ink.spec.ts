import { describe, expect, it } from 'vitest';
import { BRIDGE_CANVAS_BRUSH_MAX, BRIDGE_CANVAS_BRUSH_MIN, parseToEditor, type ToNativeMessage } from '@dude-devtools/savesphere/bridge/index';
import { canvasBrushSizeForZoom, canvasInkViewOf, canvasStrokeMessage, sameCanvasInkView, snapshotOfEvent, wetWidthFor, type CanvasInkView } from './canvas-ink';
import { strokeColumnsMessage, type NativeStrokeEvent } from './controller';

type Rect = Extract<ToNativeMessage, { type: 'canvas-ink-rect' }>;
const rect = (over: Partial<Rect> = {}): Rect => ({ type: 'canvas-ink-rect', visible: true, x: 0, y: 56, width: 400, height: 700, scale: 2.625, tx: -120.5, ty: 40, zoom: 1.5, ...over });
const view: CanvasInkView = { rect: { x: 0, y: 56, width: 400, height: 700 }, scale: 2.625, camera: { tx: -120.5, ty: 40, zoom: 1.5 } };
const event = (over: Record<string, unknown> = {}): NativeStrokeEvent => ({
  strokeId: 's1', tool: 'pen', brush: 'pressure-pen', size: 1.6, colour: undefined, startTime: 1_765_000_000_000, count: 2, x: [1, 2], y: [3, 4], t: [0, 5], pressure: [0.5, 0.6], tilt: [0, 0], orientation: [0, 0],
  viewLeft: 0, viewTop: 56, viewWidth: 400, viewHeight: 700, pixelRatio: 2.625, tx: -120.5, ty: 40, zoom: 1.5, ...over,
});
const columns = (e: NativeStrokeEvent) => strokeColumnsMessage('canvas', 's1', e, undefined, null);

describe('canvasInkViewOf', () => {
  it('takes a usable report and hides on visible false', () => {
    expect(canvasInkViewOf(rect())).toEqual(view);
    expect(canvasInkViewOf(rect({ visible: false }))).toBeNull();
  });

  it('refuses NaN, infinite, negative, zero and out-of-range numbers', () => {
    const bad: Array<Partial<Rect>> = [
      { zoom: Number.NaN }, { zoom: Number.POSITIVE_INFINITY }, { zoom: 0 }, { zoom: 0.0999 }, { zoom: 8.0001 }, { zoom: 1e9 }, { zoom: -1 },
      { width: -1 }, { height: 0 }, { width: 1e7 }, { x: Number.NaN }, { y: 1e7 }, { scale: 0 }, { scale: -2 }, { scale: 8.01 }, { scale: Number.NaN }, { tx: 1e8 }, { ty: Number.NEGATIVE_INFINITY },
    ];
    for (const over of bad) expect(canvasInkViewOf(rect(over)), JSON.stringify(over)).toBeNull();
    for (const zoom of [0.1, 8]) expect(canvasInkViewOf(rect({ zoom }))).not.toBeNull();
  });
});

describe('canvasBrushSizeForZoom', () => {
  it('is the screen width divided by the clamped zoom, rounded to 1/1024 and kept in range', () => {
    expect(canvasBrushSizeForZoom(2.4, 1)).toBe(Math.round(2.4 * 1024) / 1024);
    expect(canvasBrushSizeForZoom(2.4, 1.5)).toBe(Math.round(1.6 * 1024) / 1024);
    expect(canvasBrushSizeForZoom(2.4, 8)).toBe(Math.round(0.3 * 1024) / 1024);
    expect(canvasBrushSizeForZoom(2.4, 80)).toBe(Math.round(0.3 * 1024) / 1024);
    expect(canvasBrushSizeForZoom(24, 0.1)).toBe(240);
    expect(canvasBrushSizeForZoom(2.4, 0.001)).toBe(24);
    expect(canvasBrushSizeForZoom(0.001, 8)).toBe(BRIDGE_CANVAS_BRUSH_MIN);
    expect(canvasBrushSizeForZoom(10_000, 0.1)).toBe(BRIDGE_CANVAS_BRUSH_MAX);
    for (const bad of [Number.NaN, 0, -1, Number.POSITIVE_INFINITY]) {
      expect(canvasBrushSizeForZoom(bad, 1)).toBe(BRIDGE_CANVAS_BRUSH_MIN);
      expect(canvasBrushSizeForZoom(2, bad)).toBe(BRIDGE_CANVAS_BRUSH_MIN);
    }
  });

  it('keeps the wet width equal to the chosen screen width (what native draws: size times zoom)', () => {
    for (const zoom of [0.25, 1, 1.5, 3, 8]) expect(wetWidthFor(canvasBrushSizeForZoom(4, zoom), zoom)).toBeCloseTo(4, 2);
  });
});

describe('snapshots', () => {
  it('reads the snapshot of an event and compares exactly', () => {
    expect(snapshotOfEvent(event())).toEqual(view);
    expect(snapshotOfEvent(event({ tx: undefined }))).toBeNull();
    expect(snapshotOfEvent(event({ zoom: '1' }))).toBeNull();
    expect(sameCanvasInkView(view, view)).toBe(true);
    expect(sameCanvasInkView(view, { ...view, camera: { ...view.camera, tx: -120.4999 } })).toBe(false);
    expect(sameCanvasInkView(view, { ...view, scale: 3 })).toBe(false);
  });
});

describe('canvasStrokeMessage', () => {
  it('builds a canvas-ink-stroke the bridge accepts, with the canvas-unit size and the snapshot', () => {
    const message = canvasStrokeMessage(event({ size: 0.3 }), view, columns);
    expect(message).toMatchObject({ type: 'canvas-ink-stroke', strokeId: 's1', size: 0.3, viewWidth: 400, zoom: 1.5, tx: -120.5 });
    expect(message).not.toHaveProperty('blockId');
    expect(parseToEditor(JSON.stringify({ v: 2, ...message })).ok).toBe(true);
    // a canvas size a note stroke would refuse (over 256)
    expect(canvasStrokeMessage(event({ size: 600 }), view, columns)).toMatchObject({ size: 600 });
  });

  it('refuses a snapshot that is not the current view, a missing snapshot and a size outside the canvas range', () => {
    expect(canvasStrokeMessage(event({ zoom: 2 }), view, columns)).toBeNull();
    expect(canvasStrokeMessage(event({ viewLeft: 1 }), view, columns)).toBeNull();
    expect(canvasStrokeMessage(event({ tx: undefined }), view, columns)).toBeNull();
    for (const size of [0.04, 641, Number.NaN, '2', undefined]) expect(canvasStrokeMessage(event({ size }), view, columns), String(size)).toBeNull();
  });

  it('refuses oversize point arrays and unequal columns', () => {
    const n = 12_001;
    const col = (v: number): number[] => Array.from({ length: n }, () => v);
    expect(canvasStrokeMessage(event({ count: n, x: col(1), y: col(1), t: col(0), pressure: col(0.5), tilt: col(0), orientation: col(0) }), view, columns)).toBeNull();
    expect(canvasStrokeMessage(event({ x: [1] }), view, columns)).toBeNull();
    expect(canvasStrokeMessage(event({ x: [Number.NaN, 2] }), view, columns)).toBeNull();
  });
});
