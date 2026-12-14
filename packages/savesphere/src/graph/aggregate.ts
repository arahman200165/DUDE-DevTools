import { GRAPH_CLUSTER_TYPE, GRAPH_EDGE_KINDS, GRAPH_LIMITS } from './graph-model.js';
import type { Graph, GraphEdge, GraphNode } from './graph-model.js';

/**
 * Aggregation above the cap (32-SS5, Milestone 1020, PD-251 as amended by spike 1005). A graph over 5,000 nodes or 20,000 edges is NOT laid out as it is (layout time is what the cap protects): every item collapses into
 * ONE cluster node per collection (size = member count) and the links between clusters collapse into one weighted edge per pair. The owner re-expands collections one at a time (`expanded`); an expansion is admitted
 * only while the rendered node count AND edge count stay within the cap, otherwise it is listed in `refusedExpansions`. A graph under the cap comes back unchanged.
 *
 * Deterministic: an item belongs to its PRIMARY collection (the smallest collection id of its `collectionIds`), an item in no collection to the `unfiled` cluster. Every item is represented exactly once, either as itself
 * (its collection is expanded) or inside exactly one cluster; no edge is duplicated (a cluster pair is one edge, an expanded pair keeps its original edge once). If there are more collections than the node cap the
 * smallest ones fold into one `other` cluster so the result always fits.
 */
export const UNFILED_CLUSTER = 'unfiled';
export const OTHER_CLUSTER = 'other';
export const clusterNodeId = (key: string): string => `cluster:${key}`;

export interface AggregateOptions {
  maxNodes?: number;
  maxEdges?: number;
  /** Cluster keys (a collection id, `unfiled` or `other`) shown as their individual items, in the order the owner opened them. */
  expanded?: readonly string[];
  /** Collection id to name, for the cluster titles. */
  collectionNames?: ReadonlyMap<string, string>;
}

export interface GraphClusterSummary {
  /** The collection id, `unfiled` or `other`. */
  key: string;
  title: string;
  memberCount: number;
  expanded: boolean;
}

export interface AggregatedGraph extends Graph {
  /** True when the input was over the cap and the result holds cluster nodes. */
  aggregated: boolean;
  /** One entry per cluster of the input (empty when not aggregated), largest first; the UI offers each as an expansion. */
  clusters: GraphClusterSummary[];
  /** Requested expansions that were not admitted because they would exceed the node or edge cap. */
  refusedExpansions: string[];
  /** The input size, for the banner. */
  inputNodes: number;
  inputEdges: number;
}

/** The sentence the banner shows above an aggregated graph. */
export function graphAggregationBanner(inputNodes: number, inputEdges: number, maxNodes: number = GRAPH_LIMITS.maxNodes, maxEdges: number = GRAPH_LIMITS.maxEdges): string {
  const format = (value: number): string => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `This graph has ${format(inputNodes)} items and ${format(inputEdges)} links, over the ${format(maxNodes)} / ${format(maxEdges)} limit, so items are grouped by collection. Open a collection to see its items.`;
}

/** Whether a graph of this size must be aggregated. */
export const exceedsGraphCap = (nodes: number, edges: number, maxNodes: number = GRAPH_LIMITS.maxNodes, maxEdges: number = GRAPH_LIMITS.maxEdges): boolean => nodes > maxNodes || edges > maxEdges;

const primaryCollection = (node: GraphNode): string => {
  const ids = node.collectionIds;
  if (ids === undefined || ids.length === 0) return UNFILED_CLUSTER;
  let best = ids[0] as string;
  for (const id of ids) if (id < best) best = id;
  return best;
};

export function aggregateGraph(graph: Graph, options: AggregateOptions = {}): AggregatedGraph {
  const maxNodes = options.maxNodes ?? GRAPH_LIMITS.maxNodes;
  const maxEdges = options.maxEdges ?? GRAPH_LIMITS.maxEdges;
  const inputNodes = graph.nodes.length;
  const inputEdges = graph.edges.length;
  if (!exceedsGraphCap(inputNodes, inputEdges, maxNodes, maxEdges)) {
    return { nodes: graph.nodes, edges: graph.edges, aggregated: false, clusters: [], refusedExpansions: [], inputNodes, inputEdges };
  }

  // 1. Each item's cluster key, then the cluster sizes (largest first, ties by key) and the fold into `other`.
  const sizes = new Map<string, number>();
  const keyOfItem = new Map<string, string>();
  for (const node of graph.nodes) {
    const key = primaryCollection(node);
    keyOfItem.set(node.id, key);
    sizes.set(key, (sizes.get(key) ?? 0) + 1);
  }
  const ordered = [...sizes.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const folded = new Set<string>();
  if (ordered.length > maxNodes) for (const [key] of ordered.slice(maxNodes - 1)) folded.add(key);
  const resolveKey = (key: string): string => (folded.has(key) ? OTHER_CLUSTER : key);
  const clusterSizes = new Map<string, number>();
  for (const [key, size] of ordered) clusterSizes.set(resolveKey(key), (clusterSizes.get(resolveKey(key)) ?? 0) + size);
  const itemCluster = new Map<string, string>();
  for (const [id, key] of keyOfItem) itemCluster.set(id, resolveKey(key));

  // 2. Admit expansions in order while the node and edge counts stay within the cap.
  const refused: string[] = [];
  const open = new Set<string>();
  const seenRequest = new Set<string>();
  for (const key of options.expanded ?? []) {
    if (seenRequest.has(key)) continue;
    seenRequest.add(key);
    const size = clusterSizes.get(key);
    if (size === undefined) continue; // not a cluster of this graph: nothing to expand, nothing refused
    const nodeCount = clusterSizes.size - open.size - 1 + countOpenMembers(open, clusterSizes) + size;
    if (nodeCount > maxNodes) { refused.push(key); continue; }
    const trial = new Set(open).add(key);
    if (buildEdges(graph, itemCluster, trial).length > maxEdges) { refused.push(key); continue; }
    open.add(key);
  }
  const edges = buildEdges(graph, itemCluster, open);

  // 3. The nodes: one per closed cluster, one per item of an open cluster (input order).
  const latest = new Map<string, string>();
  for (const node of graph.nodes) {
    const key = itemCluster.get(node.id) as string;
    if (open.has(key)) continue;
    if ((latest.get(key) ?? '') < node.updatedAt) latest.set(key, node.updatedAt);
  }
  const nameOf = (key: string): string => (key === UNFILED_CLUSTER ? 'Unfiled' : key === OTHER_CLUSTER ? 'Other collections' : options.collectionNames?.get(key) ?? 'Collection');
  const nodes: GraphNode[] = [];
  const clusterKeys = [...clusterSizes.keys()].sort((a, b) => (clusterSizes.get(b) as number) - (clusterSizes.get(a) as number) || (a < b ? -1 : 1));
  for (const key of clusterKeys) {
    if (open.has(key)) continue;
    nodes.push({
      id: clusterNodeId(key),
      title: nameOf(key),
      type: GRAPH_CLUSTER_TYPE,
      updatedAt: latest.get(key) ?? '',
      orphan: false,
      cluster: { collectionId: key === UNFILED_CLUSTER || key === OTHER_CLUSTER ? null : key, memberCount: clusterSizes.get(key) as number, ...(key === UNFILED_CLUSTER ? { special: 'unfiled' as const } : key === OTHER_CLUSTER ? { special: 'other' as const } : {}) },
    });
  }
  for (const node of graph.nodes) if (open.has(itemCluster.get(node.id) as string)) nodes.push(node);

  const clusters: GraphClusterSummary[] = clusterKeys.map((key) => ({ key, title: nameOf(key), memberCount: clusterSizes.get(key) as number, expanded: open.has(key) }));
  return { nodes, edges, aggregated: true, clusters, refusedExpansions: refused, inputNodes, inputEdges };
}

/** The members already shown individually (their count replaces their cluster node: the caller subtracts the cluster nodes themselves). */
function countOpenMembers(open: ReadonlySet<string>, sizes: ReadonlyMap<string, number>): number {
  let total = 0;
  for (const key of open) total += sizes.get(key) ?? 0;
  return total;
}

const KIND_RANK: ReadonlyMap<string, number> = new Map(GRAPH_EDGE_KINDS.map((kind, rank) => [kind, rank]));

interface PendingEdge { source: string; target: string; kind: GraphEdge['kind']; weight: number; dashed: boolean }

/** Counts one more link into a weighted edge; its kind is the first in the closed kind order, so the result does not depend on the order of the links. */
function tally(pending: PendingEdge, edge: GraphEdge): void {
  pending.weight += 1;
  pending.dashed = pending.dashed && edge.dashed === true;
  if ((KIND_RANK.get(edge.kind) as number) < (KIND_RANK.get(pending.kind) as number)) pending.kind = edge.kind;
}

/** The rendered edges for a set of open clusters: an edge between two items of open clusters stays as it is (once per id); any edge touching a closed cluster joins the one weighted edge of that endpoint pair. */
function buildEdges(graph: Graph, itemCluster: ReadonlyMap<string, string>, open: ReadonlySet<string>): GraphEdge[] {
  const individual: GraphEdge[] = [];
  const seen = new Set<string>();
  // Between two closed clusters (the common case at scale) the pair is keyed by a number over small cluster indexes; a pair with an item in it is keyed by its two node ids.
  const clusterIndex = new Map<string, number>();
  const indexOf = (key: string): number => {
    let index = clusterIndex.get(key);
    if (index === undefined) { index = clusterIndex.size; clusterIndex.set(key, index); }
    return index;
  };
  const betweenClusters = new Map<number, PendingEdge>();
  const withItems = new Map<string, PendingEdge>();
  for (const edge of graph.edges) {
    const sourceKey = itemCluster.get(edge.source);
    const targetKey = itemCluster.get(edge.target);
    if (sourceKey === undefined || targetKey === undefined) continue;
    const sourceClosed = !open.has(sourceKey);
    const targetClosed = !open.has(targetKey);
    if (!sourceClosed && !targetClosed) {
      if (!seen.has(edge.id)) { seen.add(edge.id); individual.push(edge); }
      continue;
    }
    if (sourceClosed && targetClosed) {
      if (sourceKey === targetKey) continue;
      const a = indexOf(sourceKey);
      const b = indexOf(targetKey);
      const key = Math.min(a, b) * 1_000_003 + Math.max(a, b);
      const existing = betweenClusters.get(key);
      if (existing !== undefined) { tally(existing, edge); continue; }
      const sourceId = clusterNodeId(sourceKey);
      const targetId = clusterNodeId(targetKey);
      const [low, high] = sourceId < targetId ? [sourceId, targetId] : [targetId, sourceId];
      betweenClusters.set(key, { source: low, target: high, kind: edge.kind, weight: 1, dashed: edge.dashed === true });
      continue;
    }
    const a = sourceClosed ? clusterNodeId(sourceKey) : edge.source;
    const b = targetClosed ? clusterNodeId(targetKey) : edge.target;
    const [low, high] = a < b ? [a, b] : [b, a];
    const key = `${low}|${high}`;
    const existing = withItems.get(key);
    if (existing !== undefined) tally(existing, edge);
    else withItems.set(key, { source: low, target: high, kind: edge.kind, weight: 1, dashed: edge.dashed === true });
  }
  const out = individual;
  for (const pending of [...betweenClusters.values(), ...withItems.values()]) {
    out.push({ id: `agg:${pending.source}|${pending.target}`, source: pending.source, target: pending.target, kind: pending.kind, weight: pending.weight, ...(pending.dashed ? { dashed: true } : {}) });
  }
  return out;
}
