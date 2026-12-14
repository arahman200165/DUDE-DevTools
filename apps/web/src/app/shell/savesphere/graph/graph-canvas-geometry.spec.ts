import { describe, expect, it } from 'vitest';
import { LOD } from '@dude-devtools/savesphere';
import {
  FIT_ZOOM_MAX, effectiveLabelZoom, extentOf, fitView, hitTestNode, lodPlan, nextEdgePxEstimate, nodeRadius, panView, pinchStep, revealPoint, toScreen, toWorld, wheelFactor, zoomAt,
} from './graph-canvas-geometry';

describe('camera', () => {
  it('fits the extent centered inside the canvas and never zooms a single node past the fit cap', () => {
    const view = fitView({ x0: 0, y0: 0, x1: 200, y1: 100 }, 400, 300, 1);
    expect(view.k).toBe(2);
    expect(toScreen(view, 100, 50)).toEqual({ x: 200, y: 150 });
    expect(fitView({ x0: 5, y0: 5, x1: 5, y1: 5 }, 400, 300).k).toBe(FIT_ZOOM_MAX);
    expect(fitView(null, 400, 300)).toEqual({ k: 1, tx: 200, ty: 150 });
    expect(extentOf(Float32Array.from([1, 2, -3, 4]), 2)).toEqual({ x0: -3, y0: 2, x1: 1, y1: 4 });
    expect(extentOf([], 0)).toBeNull();
  });

  it('zooms around the pointer, keeps the point under it fixed and clamps', () => {
    const start = { k: 1, tx: 10, ty: 20 };
    const next = zoomAt(start, 100, 100, 2);
    expect(toWorld(next, 100, 100)).toEqual(toWorld(start, 100, 100));
    expect(zoomAt(start, 0, 0, 1e6).k).toBe(12);
    expect(zoomAt(start, 0, 0, 1e-9).k).toBe(0.02);
    expect(panView(start, 5, -5)).toEqual({ k: 1, tx: 15, ty: 15 });
  });

  it('pans only when a point is off screen', () => {
    const v = { k: 1, tx: 0, ty: 0 };
    expect(revealPoint(v, 100, 100, 400, 300)).toBe(v);
    expect(revealPoint(v, 500, 100, 400, 300, 50)).toEqual({ k: 1, tx: -150, ty: 0 });
    expect(revealPoint(v, 10, 10, 400, 300, 50)).toEqual({ k: 1, tx: 40, ty: 40 });
  });

  it('turns a pinch into a zoom factor and a pan, and a wheel into a factor', () => {
    const step = pinchStep([{ x: 0, y: 0 }, { x: 100, y: 0 }], [{ x: 0, y: 10 }, { x: 200, y: 10 }]);
    expect(step.factor).toBe(2);
    expect(step).toMatchObject({ cx: 100, cy: 10, dx: 50, dy: 10 });
    expect(pinchStep([{ x: 1, y: 1 }, { x: 1, y: 1 }], [{ x: 2, y: 2 }, { x: 5, y: 5 }]).factor).toBe(1);
    expect(wheelFactor(-100, 0, false)).toBeGreaterThan(1);
    expect(wheelFactor(100, 0, false)).toBeLessThan(1);
    expect(wheelFactor(100, 1, false)).toBeLessThan(wheelFactor(100, 0, false));
  });
});

describe('hit-testing', () => {
  const positions = Float32Array.from([0, 0, 100, 0, 102, 0]);
  const radii = [3, 3, 3];
  const view = { k: 1, tx: 0, ty: 0 };

  it('finds the nearest node within its radius plus the slop and nothing else', () => {
    expect(hitTestNode(positions, radii, 3, view, 1, 1)).toBe(0);
    expect(hitTestNode(positions, radii, 3, view, 50, 0)).toBe(-1);
    expect(hitTestNode(positions, radii, 3, view, 8, 0)).toBe(0);
    expect(hitTestNode(positions, radii, 3, view, 103, 0)).toBe(2);
    expect(hitTestNode(positions, radii, 3, view, 100, 5)).toBe(1);
  });

  it('keeps a tiny node hittable when zoomed far out and follows the view', () => {
    const far = { k: 0.02, tx: 0, ty: 0 };
    expect(hitTestNode(positions, radii, 3, far, 2, 0, 4)).toBe(1);
    expect(hitTestNode(positions, radii, 3, { k: 2, tx: 10, ty: 0 }, 210, 0)).toBe(1);
    expect(hitTestNode(positions, radii, 0, view, 0, 0)).toBe(-1);
  });

  it('grows the radius with links and members', () => {
    expect(nodeRadius(0)).toBe(2);
    expect(nodeRadius(4)).toBeGreaterThan(nodeRadius(1));
    expect(nodeRadius(0, 101)).toBeGreaterThan(nodeRadius(0, 2));
  });
});

describe('level of detail', () => {
  it('draws every edge at rest and samples while the view changes, by the edge length drawn', () => {
    expect(lodPlan({ edgePxEstimate: 5_000_000, gesturing: false, zoom: 1, nodeCount: 5000 }).stride).toBe(1);
    expect(lodPlan({ edgePxEstimate: 1_000_000, gesturing: true, zoom: 1, nodeCount: 5000 }).stride).toBe(1);
    expect(lodPlan({ edgePxEstimate: 2_400_000, gesturing: true, zoom: 1, nodeCount: 5000 }).stride).toBe(2);
    expect(lodPlan({ edgePxEstimate: 8_300_000, gesturing: true, zoom: 1.6, nodeCount: 5000 }).stride).toBe(7);
    expect(lodPlan({ edgePxEstimate: 4_800_000, gesturing: true, zoom: 0.5, nodeCount: 5000 }).stride).toBe(4);
  });

  it('is non-decreasing in the length', () => {
    let last = 1;
    for (let px = 0; px <= 10_000_000; px += 250_000) {
      const stride = lodPlan({ edgePxEstimate: px, gesturing: true, zoom: 1, nodeCount: 5000 }).stride;
      expect(stride).toBeGreaterThanOrEqual(last);
      last = stride;
    }
  });

  it('shows labels from zoom 1.2 (at most 120) and none while a gesture runs', () => {
    expect(lodPlan({ edgePxEstimate: 0, gesturing: false, zoom: 1.19, nodeCount: 5000 }).labels).toBe(0);
    expect(lodPlan({ edgePxEstimate: 0, gesturing: false, zoom: 1.2, nodeCount: 5000 }).labels).toBe(LOD.labelCap);
    expect(lodPlan({ edgePxEstimate: 0, gesturing: true, zoom: 4, nodeCount: 5000 }).labels).toBe(0);
  });

  it('labels a graph of at most 120 nodes at any zoom at rest', () => {
    expect(effectiveLabelZoom(120, 0.3)).toBe(LOD.labelZoom);
    expect(effectiveLabelZoom(121, 0.3)).toBe(0.3);
    expect(lodPlan({ edgePxEstimate: 0, gesturing: false, zoom: 0.3, nodeCount: 12 }).labels).toBe(LOD.labelCap);
    expect(lodPlan({ edgePxEstimate: 0, gesturing: true, zoom: 0.3, nodeCount: 12 }).labels).toBe(0);
  });

  it('scales the drawn length back up by the stride it was drawn with', () => {
    expect(nextEdgePxEstimate(600_000, 4)).toBe(2_400_000);
  });
});
