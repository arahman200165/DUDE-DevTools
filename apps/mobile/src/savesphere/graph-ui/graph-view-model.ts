import type { GraphEdge, GraphNode } from '@dude-devtools/savesphere/graph/graph-model';
import type { GraphReadResult } from '@dude-devtools/savesphere/graph/graph-read';

/**
 * The pure rules of the phone's graph (32-SS6, Milestone 1111, PD-290): the view transform, hit testing, the SVG path text (one path per kind of mark, never one element per node) and the words. No React, no host.
 */
export const GRAPH_ROUTE = '/savesphere/graph';
export const GRAPH_ENTRY = { testID: 'graph-entry', title: 'Graph', hint: 'Every item and the links between them', route: GRAPH_ROUTE } as const;

export const GRAPH_EMPTY_TEXT = 'No linked items match. Items with no link are shown by "Show orphans".';
export const GRAPH_LOAD_ERROR = 'The graph could not be read from this device.';
export const LIST_STEP = 50;
/** Up to this many nodes every node is labelled; above it only clusters and the selected node are. */
export const LABEL_ALL_LIMIT = 40;

export const NODE_RADIUS = 5;
export const CLUSTER_RADIUS = 11;
export const HIT_RADIUS = 24;
export const MIN_SCALE = 0.02;
export const MAX_SCALE = 8;

/** Screen = world * scale + (x, y). */
export interface GraphView { readonly x: number; readonly y: number; readonly scale: number }

const clampScale = (scale: number): number => Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));

/** The view that shows every node inside `width` x `height` with a margin. */
export function fitView(positions: ArrayLike<number>, width: number, height: number, margin = 24): GraphView {
  if (positions.length < 2) return { x: width / 2, y: height / 2, scale: 1 };
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (let i = 0; i + 1 < positions.length; i += 2) {
    const x = positions[i] as number; const y = positions[i + 1] as number;
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  const scale = clampScale(Math.min((width - 2 * margin) / Math.max(x1 - x0, 1), (height - 2 * margin) / Math.max(y1 - y0, 1), 2));
  return { scale, x: width / 2 - ((x0 + x1) / 2) * scale, y: height / 2 - ((y0 + y1) / 2) * scale };
}

/** Zooms by `factor` keeping the screen point (px, py) where it is. */
export function zoomAt(view: GraphView, factor: number, px: number, py: number): GraphView {
  const scale = clampScale(view.scale * factor);
  const ratio = scale / view.scale;
  return { scale, x: px - (px - view.x) * ratio, y: py - (py - view.y) * ratio };
}

/** The index of the node nearest the screen point within `HIT_RADIUS`, or -1. */
export function hitNode(positions: ArrayLike<number>, view: GraphView, px: number, py: number): number {
  let best = -1;
  let distance = HIT_RADIUS * HIT_RADIUS;
  for (let i = 0; 2 * i + 1 < positions.length; i++) {
    const dx = (positions[2 * i] as number) * view.scale + view.x - px;
    const dy = (positions[2 * i + 1] as number) * view.scale + view.y - py;
    const d = dx * dx + dy * dy;
    if (d <= distance) { best = i; distance = d; }
  }
  return best;
}

const round = (value: number): number => Math.round(value * 100) / 100;

/** The path of the solid (or the dashed) edges, in world coordinates. */
export function edgePath(nodes: readonly { id: string }[], edges: readonly GraphEdge[], positions: ArrayLike<number>, dashed: boolean): string {
  const index = new Map(nodes.map((node, i) => [node.id, i]));
  const parts: string[] = [];
  for (const edge of edges) {
    if ((edge.dashed === true) !== dashed) continue;
    const a = index.get(edge.source); const b = index.get(edge.target);
    if (a === undefined || b === undefined || 2 * Math.max(a, b) + 1 >= positions.length) continue;
    parts.push(`M${round(positions[2 * a] as number)} ${round(positions[2 * a + 1] as number)}L${round(positions[2 * b] as number)} ${round(positions[2 * b + 1] as number)}`);
  }
  return parts.join('');
}

/** One circle per chosen node, as one path. `radius` is in screen units, so the circles keep their size while zooming. */
export function nodePath(nodes: readonly GraphNode[], positions: ArrayLike<number>, scale: number, radius: number, pick: (node: GraphNode) => boolean): string {
  const r = round(radius / scale * 100) / 100 || radius / scale;
  const parts: string[] = [];
  nodes.forEach((node, i) => {
    if (2 * i + 1 >= positions.length || !pick(node)) return;
    parts.push(`M${round((positions[2 * i] as number) - r)} ${round(positions[2 * i + 1] as number)}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`);
  });
  return parts.join('');
}

export const nodeTitle = (node: GraphNode): string => (node.title.trim() === '' ? 'Untitled' : node.title);

export function nodeDetail(node: GraphNode): string {
  if (node.cluster !== undefined) return `Collection, ${node.cluster.memberCount} ${node.cluster.memberCount === 1 ? 'item' : 'items'}`;
  return `${node.type.charAt(0).toUpperCase()}${node.type.slice(1)}${node.orphan === true ? ', no links' : ''}`;
}

export function countsLine(result: GraphReadResult): string {
  const items = `${result.counts.nodes} ${result.counts.nodes === 1 ? 'item' : 'items'}, ${result.counts.edges} ${result.counts.edges === 1 ? 'link' : 'links'}`;
  return result.aggregated ? `${items}, shown as ${result.nodes.length} nodes by collection` : items;
}

export const refusedLine = (result: GraphReadResult): string => (result.refusedExpansions.length === 0 ? '' : 'That collection is too large to open on top of what is shown.');
