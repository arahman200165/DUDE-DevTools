import { aggregateGraph } from './aggregate.js';
import type { GraphClusterSummary } from './aggregate.js';
import { filterGraph } from './filters.js';
import { GRAPH_EDGE_KINDS, GRAPH_LIMITS, buildLocalGraph, clampDepth, isDashedEdgeKind, orphanIds } from './graph-model.js';
import type { Graph, GraphEdge, GraphEdgeKind, GraphNode } from './graph-model.js';
import { layoutCacheKey } from './layout.js';

/**
 * The graph read model over rows already in memory (32-SS6, Milestone 1103, PD-289): what the Hub's graph service answers from SQL, for a client that holds the rows itself (the desktop replica; no Hub needed). Same
 * rules: only links between two live items, orphans are items with no link at all, the global view aggregates by collection over the cap, and `layoutCacheKey` is the stable hash of the answer. The caller passes LIVE,
 * non-vault items only.
 */
export interface GraphSourceItem {
  id: string;
  title: string;
  type: string;
  updatedAt: string;
  tags?: string[];
  /** Live (not trashed) collections only. */
  collectionIds?: string[];
}

export interface GraphSourceLink {
  id: string;
  from: string;
  to: string;
  kind: string;
}

export interface GraphSource {
  items: readonly GraphSourceItem[];
  links: readonly GraphSourceLink[];
  /** Collection id to name, for the cluster titles. */
  collectionNames?: ReadonlyMap<string, string>;
}

export interface GraphReadQuery {
  types?: readonly string[];
  tags?: readonly string[];
  collectionIds?: readonly string[];
  from?: string;
  to?: string;
  q?: string;
  showOrphans?: boolean;
  expand?: readonly string[];
}

export interface GraphReadResult {
  nodes: GraphNode[];
  edges: GraphEdge[];
  aggregated: boolean;
  truncated: boolean;
  clusters: GraphClusterSummary[];
  refusedExpansions: string[];
  counts: { nodes: number; edges: number; orphans: number };
  layoutCacheKey: string;
  rootId?: string;
  depth?: number;
}

const byId = <T extends { id: string }>(a: T, b: T): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The nodes (with their orphan flag) and every drawable edge between two of them. */
function wholeGraph(source: GraphSource): Graph {
  const live = new Set(source.items.map((item) => item.id));
  const edges: GraphEdge[] = [];
  for (const link of source.links) {
    if (!(GRAPH_EDGE_KINDS as readonly string[]).includes(link.kind) || !live.has(link.from) || !live.has(link.to)) continue;
    const kind = link.kind as GraphEdgeKind;
    edges.push({ id: link.id, source: link.from, target: link.to, kind, ...(isDashedEdgeKind(kind) ? { dashed: true } : {}) });
  }
  edges.sort(byId);
  const orphans = orphanIds(source.items, edges);
  return { nodes: source.items.map((item) => ({ ...item, orphan: orphans.has(item.id) })).sort(byId), edges };
}

const answer = (graph: Graph, extra: Pick<GraphReadResult, 'counts'> & Partial<GraphReadResult>): GraphReadResult => ({
  nodes: graph.nodes, edges: graph.edges, aggregated: false, truncated: false, clusters: [], refusedExpansions: [], layoutCacheKey: layoutCacheKey(graph), ...extra,
});

/** The item and its neighbors to `depth` links in either direction; null when the item is not among the live items. */
export function readLocalGraph(source: GraphSource, itemId: string, depth?: number): GraphReadResult | null {
  const all = wholeGraph(source);
  if (!all.nodes.some((node) => node.id === itemId)) return null;
  const hops = clampDepth(depth);
  const local = buildLocalGraph(all, itemId, hops);
  const graph: Graph = { nodes: local.nodes, edges: local.edges };
  return answer(graph, {
    truncated: local.truncated, rootId: itemId, depth: hops,
    counts: { nodes: graph.nodes.length, edges: graph.edges.length, orphans: graph.nodes.filter((node) => node.orphan === true).length },
  });
}

/** The filtered live graph, aggregated by collection over the cap. */
export function readGlobalGraph(source: GraphSource, query: GraphReadQuery = {}): GraphReadResult {
  const { expand, ...filter } = query;
  const filtered = filterGraph(wholeGraph(source), filter);
  const counts = { nodes: filtered.nodes.length, edges: filtered.edges.length, orphans: filtered.nodes.filter((node) => node.orphan === true).length };
  if (counts.nodes <= GRAPH_LIMITS.maxNodes && counts.edges <= GRAPH_LIMITS.maxEdges) return answer(filtered, { counts });
  const shown = aggregateGraph(filtered, { expanded: expand ?? [], collectionNames: source.collectionNames });
  return answer({ nodes: shown.nodes, edges: [...shown.edges].sort(byId) }, { counts, aggregated: shown.aggregated, clusters: shown.clusters, refusedExpansions: shown.refusedExpansions });
}
