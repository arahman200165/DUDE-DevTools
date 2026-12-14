import { describe, expect, it } from 'vitest';
import { LOD, edgeStride, estimateEdgeLengthPx, labelBudget, totalEdgeLength } from './lod.js';

describe('edgeStride', () => {
  it('draws every edge at rest and within the budget', () => {
    expect(edgeStride({ totalEdgeLengthPx: 50e6, gesturing: false })).toBe(1);
    expect(edgeStride({ totalEdgeLengthPx: 1.2e6, gesturing: true })).toBe(1);
    expect(edgeStride({ totalEdgeLengthPx: 0, gesturing: true })).toBe(1);
  });

  it('reproduces the spike strides: 2 at the fit zoom (1.41 M px), 4 at mid zoom (4.2 M px), 7 at the label zoom (8.3 M px)', () => {
    expect(edgeStride({ totalEdgeLengthPx: 1.41e6, gesturing: true })).toBe(2);
    expect(edgeStride({ totalEdgeLengthPx: 4.2e6, gesturing: true })).toBe(4);
    expect(edgeStride({ totalEdgeLengthPx: 8.3e6, gesturing: true })).toBe(7);
  });

  it('is non-decreasing in the total length and non-increasing in the budget, and keeps the drawn length near the budget', () => {
    let last = 0;
    for (let total = 0; total <= 30e6; total += 250_000) {
      const stride = edgeStride({ totalEdgeLengthPx: total, gesturing: true });
      expect(stride).toBeGreaterThanOrEqual(last);
      expect(total / stride).toBeLessThanOrEqual(Math.max(total, LOD.edgePxBudget) + 1e-6);
      if (total > LOD.edgePxBudget) expect(total / stride).toBeLessThanOrEqual(LOD.edgePxBudget + 1e-6);
      last = stride;
    }
    let previous = Infinity;
    for (const budget of [0.3e6, 0.6e6, 1.2e6, 2.4e6, 9e6]) {
      const stride = edgeStride({ totalEdgeLengthPx: 8e6, budgetPx: budget, gesturing: true });
      expect(stride).toBeLessThanOrEqual(previous);
      previous = stride;
    }
  });

  it('treats a bad input as full detail, never a stride of 0 or NaN', () => {
    expect(edgeStride({ totalEdgeLengthPx: Number.NaN, gesturing: true })).toBe(1);
    expect(edgeStride({ totalEdgeLengthPx: 5e6, budgetPx: 0, gesturing: true })).toBe(1);
  });
});

describe('labelBudget, estimateEdgeLengthPx and totalEdgeLength', () => {
  it('labels only from zoom 1.2, at most 120, none while a gesture runs', () => {
    expect(labelBudget({ zoom: 1.19, gesturing: false })).toBe(0);
    expect(labelBudget({ zoom: 1.2, gesturing: false })).toBe(120);
    expect(labelBudget({ zoom: 4, gesturing: true })).toBe(0);
  });

  it('measures the world length and scales it with the zoom', () => {
    const positions = [0, 0, 3, 4, 3, 4, 3, 10];
    const total = totalEdgeLength(positions, [0, 2], [1, 3]);
    expect(total).toBe(5 + 6);
    expect(estimateEdgeLengthPx(total, 2)).toBe(22);
  });
});
