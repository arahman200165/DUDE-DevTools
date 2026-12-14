import { LINK_KINDS } from '../item.js';
import type { LinkKind } from '../item.js';

/**
 * The graph model (32-SS5, Milestone 1020, PD-251, amended by the 1005 spike): nodes are items, edges are `links` rows between two items. The model is plain data with no host dependency, so the Hub builds it from SQL,
 * a replica could build it from its own store, and the web layout and renderer consume it. The vault never appears in a graph (the Hub never selects it); nothing in the graph writes anything.
 */

/** The edge kinds drawn: the closed link kinds of PD-128 and PD-244. The `derived-from` kind is drawn dashed (PD-257: a derived link is never solid and never accepted automatically). */
export const GRAPH_EDGE_KINDS = LINK_KINDS;
export type GraphEdgeKind = LinkKind;

/** The kind of an aggregated cluster node (`GraphNode.type`); it is never an item type. */
export const GRAPH_CLUSTER_TYPE = 'cluster';

/**
 * The rendering budget. 5,000 nodes and 20,000 edges is a HARD cap set by layout time, not drawing (the spike settled 5,000/20,000 in 1.9 s and 12,000/48,000 in 5.3 s on the Worker): above it a graph is
 * aggregated into cluster nodes by collection (`aggregateGraph`). The local graph depth is 1 to 3.
 */
export const GRAPH_LIMITS = {
  maxNodes: 5_000,
  maxEdges: 20_000,
  depthMin: 1,
  depthMax: 3,
  /** The default depth of the local graph panel. */
  depthDefault: 1,
} as const;

export interface GraphClusterInfo {
  /** The collection the cluster stands for, or null for "Unfiled" (items in no collection) and "Other" (collections folded because there were more than the node cap). */
  collectionId: string | null;
  /** How many items the cluster holds. */
  memberCount: number;
  /** `unfiled`, `other`, or absent for a collection. */
  special?: 'unfiled' | 'other';
}

export interface GraphNode {
  id: string;
  title: string;
  /** The item base kind (`note`, `task`, ...) or `cluster`. */
  type: string;
  /** Tag names in their stored case. */
  tags?: string[];
  collectionIds?: string[];
  /** ISO-8601 instant. */
  updatedAt: string;
  /** True when the item has no link to or from another live item. */
  orphan?: boolean;
  /** Present on an aggregated cluster node only. */
  cluster?: GraphClusterInfo;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  kind: GraphEdgeKind;
  /** Drawn dashed (a derived link). */
  dashed?: boolean;
  /** An aggregated edge stands for this many links. */
  weight?: number;
}

export interface Graph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/** Whether the kind is drawn dashed. */
export const isDashedEdgeKind = (kind: GraphEdgeKind): boolean => kind === 'derived-from';

/** Clamps a requested local-graph depth to 1..3 (a non-integer or non-finite value becomes the default). */
export function clampDepth(depth: unknown): number {
  if (typeof depth !== 'number' || !Number.isFinite(depth)) return GRAPH_LIMITS.depthDefault;
  return Math.min(GRAPH_LIMITS.depthMax, Math.max(GRAPH_LIMITS.depthMin, Math.trunc(depth)));
}

/** An adjacency list: the edges touching each node id, in input order (an edge appears under both endpoints; a self-loop once). */
export type Adjacency = Map<string, GraphEdge[]>;

export function buildAdjacency(edges: readonly GraphEdge[]): Adjacency {
  const adjacency: Adjacency = new Map();
  const push = (id: string, edge: GraphEdge): void => {
    const list = adjacency.get(id);
    if (list === undefined) adjacency.set(id, [edge]);
    else list.push(edge);
  };
  for (const edge of edges) {
    push(edge.source, edge);
    if (edge.target !== edge.source) push(edge.target, edge);
  }
  return adjacency;
}

export const otherEnd = (edge: GraphEdge, id: string): string => (edge.source === id ? edge.target : edge.source);

export interface Neighborhood {
  /** Node id to its hop distance from the root (the root is 0). Insertion order is breadth-first, ties in input order. */
  distance: Map<string, number>;
  /** True when the walk stopped adding nodes at `maxNodes`. */
  truncated: boolean;
}

/** Breadth-first neighbors of `rootId` to `depth` hops (clamped to 1..3) over an adjacency list, adding at most `maxNodes` nodes (the cap is on the rendered node count). Edges are followed in both directions. */
export function neighborhood(adjacency: Adjacency, rootId: string, depth: number, maxNodes: number = GRAPH_LIMITS.maxNodes): Neighborhood {
  const limit = clampDepth(depth);
  const distance = new Map<string, number>([[rootId, 0]]);
  let frontier = [rootId];
  let truncated = false;
  for (let hop = 1; hop <= limit && frontier.length > 0; hop++) {
    const next: string[] = [];
    for (const id of frontier) {
      for (const edge of adjacency.get(id) ?? []) {
        const other = otherEnd(edge, id);
        if (distance.has(other)) continue;
        if (distance.size >= maxNodes) { truncated = true; continue; }
        distance.set(other, hop);
        next.push(other);
      }
    }
    frontier = next;
  }
  return { distance, truncated };
}

/** The local graph of `rootId`: the nodes within `depth` hops and every edge between two of them. A root that is not in the graph gives an empty graph. */
export function buildLocalGraph(graph: Graph, rootId: string, depth: number, maxNodes: number = GRAPH_LIMITS.maxNodes): Graph & { truncated: boolean; distance: Map<string, number> } {
  if (!graph.nodes.some((node) => node.id === rootId)) return { nodes: [], edges: [], truncated: false, distance: new Map() };
  const { distance, truncated } = neighborhood(buildAdjacency(graph.edges), rootId, depth, maxNodes);
  return {
    nodes: graph.nodes.filter((node) => distance.has(node.id)),
    edges: graph.edges.filter((edge) => distance.has(edge.source) && distance.has(edge.target)),
    truncated,
    distance,
  };
}

/** The ids of the nodes no edge touches (a self-loop does not count: it links nothing else). */
export function orphanIds(nodes: readonly { id: string }[], edges: readonly GraphEdge[]): Set<string> {
  const connected = new Set<string>();
  for (const edge of edges) {
    if (edge.source === edge.target) continue;
    connected.add(edge.source);
    connected.add(edge.target);
  }
  const orphans = new Set<string>();
  for (const node of nodes) if (!connected.has(node.id)) orphans.add(node.id);
  return orphans;
}

/** Drops edges whose endpoints are not both in `nodes`, edges with a repeated id, and keeps the rest in order. */
export function danglingFree(nodes: readonly { id: string }[], edges: readonly GraphEdge[]): GraphEdge[] {
  const ids = new Set(nodes.map((node) => node.id));
  const seen = new Set<string>();
  const out: GraphEdge[] = [];
  for (const edge of edges) {
    if (!ids.has(edge.source) || !ids.has(edge.target) || seen.has(edge.id)) continue;
    seen.add(edge.id);
    out.push(edge);
  }
  return out;
}
