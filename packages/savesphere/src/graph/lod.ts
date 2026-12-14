/**
 * The edge-length level of detail (32-SS5, Milestone 1020, PD-251 as amended by spike 1005). In a software raster the cost of drawing edges follows the TOTAL LENGTH of the drawn lines, not their number: at the
 * fit zoom the 20,000 edges of a full graph are 1.4 M px of line (14.5 ms), at zoom 1.6 they are 8.3 M px (111 to 147 ms). While the view is changing the renderer therefore draws every n-th edge so that the drawn
 * line length stays under about 1.2 M px (stride 2 at the fit zoom, 4 at mid zoom, 7 at the label zoom), and draws every edge at rest. Labels appear from zoom 1.2, at most 120, none while a gesture runs.
 *
 * These are pure functions of numbers the renderer measures (the sum of the on-screen segment lengths of the previous frame, or `estimateEdgeLengthPx` for the first one).
 */
export const LOD = {
  /** The drawn edge length, in screen px, a changing view may spend. */
  edgePxBudget: 1_200_000,
  /** The zoom from which labels are drawn. */
  labelZoom: 1.2,
  /** The most labels drawn at once. */
  labelCap: 120,
} as const;

export interface EdgeStrideInput {
  /** The sum of the on-screen lengths of the edges that would be drawn at full detail, in px. */
  totalEdgeLengthPx: number;
  /** Default `LOD.edgePxBudget`. */
  budgetPx?: number;
  /** True while a pan, zoom or drag is in progress. */
  gesturing: boolean;
}

/** Draw every n-th edge: 1 at rest or within the budget, else the smallest stride that brings the drawn length under the budget. Non-decreasing in the total length, non-increasing in the budget. */
export function edgeStride(input: EdgeStrideInput): number {
  if (!input.gesturing) return 1;
  const budget = input.budgetPx ?? LOD.edgePxBudget;
  if (!(budget > 0)) return 1;
  const total = input.totalEdgeLengthPx;
  if (!Number.isFinite(total) || total <= budget) return 1;
  return Math.max(1, Math.ceil(total / budget));
}

/** The on-screen edge length at a zoom from the world-space length (the first frame, before a frame has been measured). */
export const estimateEdgeLengthPx = (worldEdgeLength: number, zoom: number): number => worldEdgeLength * zoom;

/** The sum of the world-space lengths of the edges, given positions as x, y pairs and edge endpoints as node indexes. */
export function totalEdgeLength(positions: ArrayLike<number>, sources: ArrayLike<number>, targets: ArrayLike<number>): number {
  let total = 0;
  for (let e = 0; e < sources.length; e++) {
    const s = sources[e] as number;
    const t = targets[e] as number;
    total += Math.hypot((positions[2 * s] as number) - (positions[2 * t] as number), (positions[2 * s + 1] as number) - (positions[2 * t + 1] as number));
  }
  return total;
}

/** How many labels to draw: none below the label zoom or while a gesture runs, else at most 120. */
export function labelBudget(input: { zoom: number; gesturing: boolean }): number {
  if (input.gesturing || !(input.zoom >= LOD.labelZoom)) return 0;
  return LOD.labelCap;
}
