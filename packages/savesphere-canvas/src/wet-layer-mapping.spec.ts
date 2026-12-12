import { describe, expect, it } from 'vitest';
import {
  MAX_CANVAS_BRUSH,
  MIN_CANVAS_BRUSH,
  canvasBrushSizeForZoom,
  canvasBrushSizeFromWet,
  canvasToWetPoint,
  canvasWetLayerMapping,
  pageToCanvasPoint,
  quantizeCanvasUnit,
  sameWetMapping,
  wetBrushSizeFromCanvas,
  wetColumnsToCanvas,
  wetToCanvasPoint,
} from './wet-layer-mapping.js';

const rect = { left: 10, top: 20, width: 300, height: 200 };

describe('canvasWetLayerMapping', () => {
  it('maps canvas units to wet pixels through the camera and the pixel ratio', () => {
    const m = canvasWetLayerMapping(rect, { tx: 5, ty: 7, zoom: 2 }, 2)!;
    expect(m.rect).toEqual({ x: 20, y: 40, width: 600, height: 400 });
    expect(m.scale).toBe(4);
    expect(m.canvasToWet).toEqual([4, 0, 0, 4, 10, 14]);
    expect(canvasToWetPoint(m, 1, 1)).toEqual([14, 18]);
    // a canvas point under the camera is where the view draws it: (1*2+5, 1*2+7) css px in the view, plus the rect, times the ratio, minus the wet origin
    expect(canvasToWetPoint(m, 1, 1)[0]).toBe((1 * 2 + 5) * 2);
  });

  it('round trips a wet point through the inverse', () => {
    const m = canvasWetLayerMapping({ left: 3.25, top: 11.5, width: 411.5, height: 300.25 }, { tx: -120.5, ty: 33, zoom: 1.7 }, 2.625)!;
    for (const [cx, cy] of [[0, 0], [100, -50], [-731.25, 4096.5], [12.03125, 0.96875]] as const) {
      const [wx, wy] = canvasToWetPoint(m, cx, cy);
      const [bx, by] = wetToCanvasPoint(m, wx, wy);
      expect(bx).toBeCloseTo(cx, 1);
      expect(by).toBeCloseTo(cy, 1);
      expect(Math.abs(bx - quantizeCanvasUnit(cx))).toBeLessThan(1e-9); // and it lands on the codec's grid
    }
  });

  it('rounds the wet rect outward to whole device pixels, so it covers the css rect', () => {
    const m = canvasWetLayerMapping({ left: 10.3, top: 20.7, width: 100.2, height: 50.1 }, { tx: 0, ty: 0, zoom: 1 }, 2)!;
    expect(m.rect.x).toBe(20); // floor(20.6)
    expect(m.rect.y).toBe(41); // floor(41.4)
    expect(m.rect.x + m.rect.width).toBe(Math.ceil((10.3 + 100.2) * 2));
    expect(m.rect.y + m.rect.height).toBe(Math.ceil((20.7 + 50.1) * 2));
    expect(Number.isInteger(m.rect.width) && Number.isInteger(m.rect.height)).toBe(true);
    // the sub-pixel the rounding cut off is in the translation, so the wet stroke lands where the dry canvas draws it
    expect(m.canvasToWet[4]).toBeCloseTo(0.6, 1);
    expect(m.canvasToWet[5]).toBeCloseTo(0.4, 1);
  });

  it('keeps the translation to 1/64 of a device pixel so a repeated camera is the same mapping', () => {
    const a = canvasWetLayerMapping(rect, { tx: 100.001, ty: 5, zoom: 1 }, 1)!;
    const b = canvasWetLayerMapping(rect, { tx: 100.002, ty: 5, zoom: 1 }, 1)!;
    expect(sameWetMapping(a, b)).toBe(true);
    const c = canvasWetLayerMapping(rect, { tx: 101, ty: 5, zoom: 1 }, 1)!;
    expect(sameWetMapping(a, c)).toBe(false);
    expect(sameWetMapping(null, null)).toBe(true);
    expect(sameWetMapping(a, null)).toBe(false);
  });

  it('clamps the zoom to the canvas range and refuses bad input', () => {
    expect(canvasWetLayerMapping(rect, { tx: 0, ty: 0, zoom: 100 }, 1)!.zoom).toBe(8);
    expect(canvasWetLayerMapping(rect, { tx: 0, ty: 0, zoom: 0.001 }, 1)!.zoom).toBe(0.1);
    expect(canvasWetLayerMapping(rect, { tx: 0, ty: 0, zoom: 0 }, 1)).toBeNull();
    expect(canvasWetLayerMapping(rect, { tx: NaN, ty: 0, zoom: 1 }, 1)).toBeNull();
    expect(canvasWetLayerMapping(rect, { tx: 0, ty: 0, zoom: 1 }, 0)).toBeNull();
    expect(canvasWetLayerMapping(rect, { tx: 0, ty: 0, zoom: 1 }, 9)).toBeNull();
    expect(canvasWetLayerMapping({ ...rect, width: 0 }, { tx: 0, ty: 0, zoom: 1 }, 1)).toBeNull();
    expect(canvasWetLayerMapping({ ...rect, left: Infinity }, { tx: 0, ty: 0, zoom: 1 }, 1)).toBeNull();
  });

  it('converts a finished wet stroke (columns) to canvas units on the codec grid', () => {
    const m = canvasWetLayerMapping(rect, { tx: 0, ty: 0, zoom: 2 }, 1)!;
    const { x, y } = wetColumnsToCanvas(m, [0, 10, 21], [4, 8, 9, 99]);
    expect(x).toHaveLength(3);
    expect(y).toHaveLength(3);
    expect(x).toEqual([0, 5, 10.5]);
    expect(y).toEqual([2, 4, 4.5]);
  });

  it('quantises to 1/32 and never produces negative zero', () => {
    expect(quantizeCanvasUnit(0.01)).toBe(0);
    expect(Object.is(quantizeCanvasUnit(-0.001), 0)).toBe(true);
    expect(quantizeCanvasUnit(1 / 32 + 0.001)).toBe(1 / 32);
    expect(quantizeCanvasUnit(100.49)).toBe(100.5);
  });

  it('maps a pointer in the page to canvas units without a wet matrix (the web path)', () => {
    expect(pageToCanvasPoint(rect, { tx: 5, ty: 7, zoom: 2 }, 10 + 5 + 40, 20 + 7 + 20)).toEqual([20, 10]);
    expect(pageToCanvasPoint(rect, { tx: 0, ty: 0, zoom: 0 }, 1, 1)).toBeNull();
    expect(pageToCanvasPoint(rect, { tx: 0, ty: 0, zoom: 1 }, NaN, 1)).toBeNull();
  });

  it('converts a brush size both ways and by zoom, rounded and clamped', () => {
    const m = canvasWetLayerMapping(rect, { tx: 0, ty: 0, zoom: 2 }, 2)!;
    expect(wetBrushSizeFromCanvas(m, 3)).toBe(12);
    expect(canvasBrushSizeFromWet(m, 12)).toBe(3);
    expect(canvasBrushSizeFromWet(m, 0)).toBe(MIN_CANVAS_BRUSH);
    expect(canvasBrushSizeFromWet(m, 1e9)).toBe(MAX_CANVAS_BRUSH);
    expect(wetBrushSizeFromCanvas(m, -1)).toBe(0);
    expect(canvasBrushSizeForZoom(4, 2)).toBe(2);
    expect(canvasBrushSizeForZoom(4, 0.5)).toBe(8);
    expect(canvasBrushSizeForZoom(3, 7)).toBeCloseTo(3 / 7, 3);
    expect(canvasBrushSizeForZoom(4, 50)).toBe(0.5); // zoom clamps to 8
    expect(canvasBrushSizeForZoom(NaN, 1)).toBe(MIN_CANVAS_BRUSH);
  });
});
