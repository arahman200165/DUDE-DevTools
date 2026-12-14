import type { Graph, GraphEdgeKind } from './graph-model.js';

/**
 * The accessible list alternative of the graph (32-SS5, Milestone 1020, PD-251): a plain projection of the same nodes and edges, no layout needed, that a screen reader and the keyboard walk as a table. Rows are
 * sorted by title (case-insensitive, then id), the neighbors of a row by title then id, so the order is the same on every call and every device.
 */
export interface GraphTableNeighbor {
  id: string;
  title: string;
  /** Every kind of link between the two nodes, in the closed kind order. */
  kinds: GraphEdgeKind[];
}

export interface GraphTableRow {
  id: string;
  title: string;
  type: string;
  /** The number of distinct neighbors (a self-loop and repeated links to one neighbor count once or not at all). */
  degree: number;
  neighbors: GraphTableNeighbor[];
}

const KIND_ORDER: readonly GraphEdgeKind[] = ['wikilink', 'related', 'source', 'conflict-of', 'derived-from', 'property'];

const compare = (aTitle: string, aId: string, bTitle: string, bId: string): number => {
  const a = aTitle.toLowerCase();
  const b = bTitle.toLowerCase();
  if (a !== b) return a < b ? -1 : 1;
  return aId < bId ? -1 : aId > bId ? 1 : 0;
};

export function toGraphTableRows(graph: Graph): GraphTableRow[] {
  const titleOf = new Map<string, string>();
  for (const node of graph.nodes) titleOf.set(node.id, node.title);
  const links = new Map<string, Map<string, Set<GraphEdgeKind>>>();
  const add = (from: string, to: string, kind: GraphEdgeKind): void => {
    let row = links.get(from);
    if (row === undefined) { row = new Map(); links.set(from, row); }
    let kinds = row.get(to);
    if (kinds === undefined) { kinds = new Set(); row.set(to, kinds); }
    kinds.add(kind);
  };
  for (const edge of graph.edges) {
    if (edge.source === edge.target || !titleOf.has(edge.source) || !titleOf.has(edge.target)) continue;
    add(edge.source, edge.target, edge.kind);
    add(edge.target, edge.source, edge.kind);
  }
  const rows: GraphTableRow[] = graph.nodes.map((node) => {
    const neighbors: GraphTableNeighbor[] = [];
    for (const [id, kinds] of links.get(node.id) ?? []) neighbors.push({ id, title: titleOf.get(id) as string, kinds: KIND_ORDER.filter((kind) => kinds.has(kind)) });
    neighbors.sort((a, b) => compare(a.title, a.id, b.title, b.id));
    return { id: node.id, title: node.title, type: node.type, degree: neighbors.length, neighbors };
  });
  return rows.sort((a, b) => compare(a.title, a.id, b.title, b.id));
}
