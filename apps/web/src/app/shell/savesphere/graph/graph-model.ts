import type { SaveSphereGraphResponse } from '@dude-devtools/contracts/hub';
import {
  GRAPH_EDGE_KINDS, GRAPH_LIMITS, ITEM_BASE_KINDS, filterGraph, graphAggregationBanner, toGraphTableRows, type Graph, type GraphEdgeKind, type GraphTableRow,
} from '@dude-devtools/savesphere';
import { nodeRadius } from './graph-canvas-geometry';
import type { GlobalGraphQuery } from './graph.port';

/** Pure view-model helpers of the graph (32-SS5, Milestone 1020; PD-251): filter state to request, notices and counts, the render arrays, keyboard movement between nodes and the table sort. No Angular, no I/O. */

export type GraphNodeDto = SaveSphereGraphResponse['nodes'][number];
export type GraphEdgeDto = SaveSphereGraphResponse['edges'][number];

// ---- Types and labels -------------------------------------------------------------------------------------------------------------------------------

/** The item types a node can have, in the order the legend lists them (a cluster is the last). */
export const GRAPH_TYPES: readonly string[] = [...ITEM_BASE_KINDS];
export const CLUSTER_TYPE = 'cluster';

export const TYPE_LABELS: Readonly<Record<string, string>> = {
  note: 'Note', file: 'File', bookmark: 'Bookmark', canvas: 'Canvas', task: 'Task', journal: 'Journal', flashcard: 'Flashcard', person: 'Person', event: 'Event', [CLUSTER_TYPE]: 'Collection',
};

export const typeLabel = (type: string): string => TYPE_LABELS[type] ?? 'Item';

/** The color slot of a type: its place in `GRAPH_TYPES`, the cluster slot after them, an unknown type the note slot. */
export function typeIndex(type: string): number {
  if (type === CLUSTER_TYPE) return GRAPH_TYPES.length;
  const index = GRAPH_TYPES.indexOf(type);
  return index === -1 ? 0 : index;
}

export const EDGE_KIND_LABELS: Readonly<Record<GraphEdgeKind, string>> = {
  wikilink: 'Wikilink', related: 'Related', source: 'Source', 'conflict-of': 'Conflict copy of', 'derived-from': 'Derived from (suggested)', property: 'Property',
};

export const edgeKindIndex = (kind: GraphEdgeKind): number => Math.max(0, GRAPH_EDGE_KINDS.indexOf(kind));

// ---- Filters ----------------------------------------------------------------------------------------------------------------------------------------

export interface GraphFilterState {
  types: readonly string[];
  tags: readonly string[];
  collectionIds: readonly string[];
  /** `YYYY-MM-DD` or empty. */
  from: string;
  to: string;
  q: string;
  showOrphans: boolean;
}

export const emptyFilterState = (): GraphFilterState => ({ types: [], tags: [], collectionIds: [], from: '', to: '', q: '', showOrphans: false });

/** How many filters narrow the graph (orphans hidden is the default, not a filter; showing them is not narrowing either). */
export function activeFilterCount(state: GraphFilterState): number {
  return (state.types.length > 0 ? 1 : 0) + (state.tags.length > 0 ? 1 : 0) + (state.collectionIds.length > 0 ? 1 : 0) + (state.from !== '' ? 1 : 0) + (state.to !== '' ? 1 : 0) + (state.q.trim() !== '' ? 1 : 0);
}

/** The server request of the global graph: only set filters are sent; `expand` is the cluster keys the owner opened, in the order opened. */
export function filterRequest(state: GraphFilterState, expand: readonly string[] = []): GlobalGraphQuery {
  const query: GlobalGraphQuery = { showOrphans: state.showOrphans };
  if (state.types.length > 0) query.types = [...state.types];
  if (state.tags.length > 0) query.tags = [...state.tags];
  if (state.collectionIds.length > 0) query.collectionIds = [...state.collectionIds];
  if (state.from !== '') query.from = state.from;
  if (state.to !== '') query.to = state.to;
  const q = state.q.trim();
  if (q !== '') query.q = q;
  if (expand.length > 0) query.expand = [...expand];
  return query;
}

/** The part of a request a title edit changes: while typing, the loaded graph is filtered here at once and the Hub is asked again after a pause. */
export const sameServerFilters = (a: GraphFilterState, b: GraphFilterState): boolean => JSON.stringify({ ...a, q: '' }) === JSON.stringify({ ...b, q: '' });

export const toggled = (list: readonly string[], value: string): string[] => (list.includes(value) ? list.filter((entry) => entry !== value) : [...list, value]);

/** The graph the page shows: the Hub's answer, with the title filter applied client-side at once (an aggregated graph holds cluster nodes, which a title filter would only hide, so it waits for the Hub). */
export function visibleGraph(response: Pick<SaveSphereGraphResponse, 'nodes' | 'edges' | 'aggregated'>, state: Pick<GraphFilterState, 'q'>): Graph {
  const graph: Graph = { nodes: response.nodes as Graph['nodes'], edges: response.edges as Graph['edges'] };
  return response.aggregated || state.q.trim() === '' ? graph : filterGraph(graph, { q: state.q, showOrphans: true });
}

/** The tags present in a graph, sorted, with those already chosen kept even when the graph no longer has them. */
export function tagFacets(nodes: readonly Pick<GraphNodeDto, 'tags'>[], chosen: readonly string[]): string[] {
  const set = new Set<string>(chosen);
  for (const node of nodes) for (const tag of node.tags ?? []) set.add(tag);
  return [...set].sort((a, b) => a.localeCompare(b));
}

// ---- Notices and counts -----------------------------------------------------------------------------------------------------------------------------

export const TRUNCATED_NOTICE = 'The Hub stopped reading links at its limit, so this graph may be missing some links.';
export const LOCAL_TRUNCATED_NOTICE = 'This neighborhood is larger than the 5,000-item limit, so only the nearest items are shown.';
export const LOCAL_EMPTY = 'No connections yet. Link this item to another with a [[wikilink]] or from the Links section and it appears here.';
export const GLOBAL_EMPTY = 'Nothing to show for these filters. Try fewer filters, or turn on Show orphans to include items with no links.';

/** The banner above an aggregated graph, or null. The wording is the portable `graphAggregationBanner`. */
export const aggregationBanner = (response: Pick<SaveSphereGraphResponse, 'aggregated' | 'counts'>): string | null =>
  response.aggregated ? graphAggregationBanner(response.counts.nodes, response.counts.edges) : null;

/** The sentence for expansions the Hub refused (the collection names are shown beside it as data, never inside it). */
export const refusedExpansionNotice = (count: number): string | null =>
  count === 0 ? null : `${count === 1 ? 'One collection' : `${count} collections`} could not be opened: showing ${count === 1 ? 'it' : 'them'} would pass the ${GRAPH_LIMITS.maxNodes.toLocaleString('en-US')} / ${GRAPH_LIMITS.maxEdges.toLocaleString('en-US')} limit. Close another collection first.`;

const plural = (n: number, one: string, many: string): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** "120 items, 340 links, 4 without links" for what is on screen. A cluster node counts as a collection, not an item. */
export function countsText(nodes: readonly Pick<GraphNodeDto, 'type'>[], edgeCount: number, orphans: number, aggregated: boolean): string {
  const clusters = nodes.filter((node) => node.type === CLUSTER_TYPE).length;
  const items = nodes.length - clusters;
  const parts = [plural(items, 'item', 'items')];
  if (clusters > 0) parts.unshift(plural(clusters, 'collection', 'collections'));
  parts.push(plural(edgeCount, 'link', 'links'));
  if (!aggregated && orphans > 0) parts.push(`${orphans.toLocaleString('en-US')} without links`);
  return parts.join(', ');
}

/** The `aria-label` of the canvas: what it holds and where the real alternatives are. */
export function graphSummary(nodes: readonly Pick<GraphNodeDto, 'type'>[], edgeCount: number, aggregated: boolean): string {
  const base = `Graph of ${countsText(nodes, edgeCount, 0, aggregated)}.`;
  return `${base} Use the arrow keys to move between items and Enter to open one, or switch to the list view.`;
}

export const GRAPH_HELP = 'Arrow keys move to the nearest item in that direction, Enter opens it (or opens a collection), plus and minus zoom, 0 fits the graph, Escape clears the focus.';

/** What the live region says when the keyboard focus lands on a node. */
export function nodeAnnouncement(node: Pick<GraphNodeDto, 'title' | 'type' | 'cluster'>, degree: number): string {
  const links = plural(degree, 'link', 'links');
  return node.type === CLUSTER_TYPE
    ? `${node.title}, collection of ${plural(node.cluster?.memberCount ?? 0, 'item', 'items')}, ${links}. Press Enter to open it.`
    : `${node.title}, ${typeLabel(node.type)}, ${links}. Press Enter to open it.`;
}

/** The key an `expand` request names for a cluster node: the collection id, `unfiled` or `other`. */
export const clusterKey = (node: Pick<GraphNodeDto, 'cluster'>): string | null => node.cluster?.special ?? node.cluster?.collectionId ?? null;

// ---- The render arrays ------------------------------------------------------------------------------------------------------------------------------

/** The graph as typed arrays, what the canvas and the layout both read; indexes are node order. */
export interface RenderGraph {
  n: number;
  m: number;
  ids: string[];
  labels: string[];
  /** The color slot of each node (`typeIndex`). */
  types: Uint8Array;
  degree: Uint32Array;
  radius: Float32Array;
  /** Edge endpoints as node indexes, edge kind slots. Edges with an unknown endpoint are dropped. */
  src: Int32Array;
  dst: Int32Array;
  kind: Uint8Array;
}

export function buildRenderGraph(nodes: readonly GraphNodeDto[], edges: readonly GraphEdgeDto[]): RenderGraph {
  const index = new Map<string, number>();
  nodes.forEach((node, i) => index.set(node.id, i));
  const pairs: [number, number, number][] = [];
  for (const edge of edges) {
    const s = index.get(edge.source);
    const t = index.get(edge.target);
    if (s !== undefined && t !== undefined) pairs.push([s, t, edgeKindIndex(edge.kind)]);
  }
  const n = nodes.length;
  const degree = new Uint32Array(n);
  const src = new Int32Array(pairs.length);
  const dst = new Int32Array(pairs.length);
  const kind = new Uint8Array(pairs.length);
  pairs.forEach(([s, t, k], e) => {
    src[e] = s; dst[e] = t; kind[e] = k;
    if (s !== t) { degree[s] = (degree[s] as number) + 1; degree[t] = (degree[t] as number) + 1; }
  });
  const radius = new Float32Array(n);
  nodes.forEach((node, i) => { radius[i] = nodeRadius(degree[i] as number, node.cluster?.memberCount ?? 1); });
  return {
    n, m: pairs.length, ids: nodes.map((node) => node.id), labels: nodes.map((node) => node.title === '' ? 'Untitled' : node.title),
    types: Uint8Array.from(nodes, (node) => typeIndex(node.type)), degree, radius, src, dst, kind,
  };
}

// ---- Keyboard movement ------------------------------------------------------------------------------------------------------------------------------

export type Direction = 'left' | 'right' | 'up' | 'down';

/**
 * The node to move to from `from` with an arrow key: the nearest one in that direction, preferring the ones near the axis (within about 63 degrees; if none is, the nearest at all in the half plane). Positions
 * are x, y pairs (y grows downward, as on the canvas). Returns -1 when nothing lies that way. `include` skips nodes (the ones filtered out). Deterministic: ties go to the lower index.
 */
export function nearestInDirection(positions: ArrayLike<number>, n: number, from: number, direction: Direction, include?: (index: number) => boolean): number {
  if (from < 0 || from >= n) return -1;
  const fx = positions[2 * from] as number;
  const fy = positions[2 * from + 1] as number;
  let bestCone = -1; let coneScore = Infinity; let bestAny = -1; let anyScore = Infinity;
  for (let j = 0; j < n; j++) {
    if (j === from || (include !== undefined && !include(j))) continue;
    const dx = (positions[2 * j] as number) - fx;
    const dy = (positions[2 * j + 1] as number) - fy;
    const along = direction === 'right' ? dx : direction === 'left' ? -dx : direction === 'down' ? dy : -dy;
    if (!(along > 1e-6)) continue;
    const across = Math.abs(direction === 'left' || direction === 'right' ? dy : dx);
    const score = along * along + across * across * 3;
    if (across <= along * 2 && score < coneScore) { coneScore = score; bestCone = j; }
    if (score < anyScore) { anyScore = score; bestAny = j; }
  }
  return bestCone !== -1 ? bestCone : bestAny;
}

/** The arrow keys as directions; every other key is null. */
export function arrowDirection(key: string): Direction | null {
  return key === 'ArrowLeft' ? 'left' : key === 'ArrowRight' ? 'right' : key === 'ArrowUp' ? 'up' : key === 'ArrowDown' ? 'down' : null;
}

/** The node the keyboard focus starts on: the root when there is one, else the node with the most links. */
export function initialFocus(degree: ArrayLike<number>, n: number, rootIndex: number): number {
  if (n === 0) return -1;
  if (rootIndex >= 0 && rootIndex < n) return rootIndex;
  let best = 0;
  for (let i = 1; i < n; i++) if ((degree[i] as number) > (degree[best] as number)) best = i;
  return best;
}

// ---- The list alternative ---------------------------------------------------------------------------------------------------------------------------

export type TableSortKey = 'title' | 'type' | 'degree';
export interface TableSort { key: TableSortKey; descending: boolean }
export const DEFAULT_TABLE_SORT: TableSort = { key: 'title', descending: false };

/** Clicking a column heading: the same column flips direction, another starts ascending (links start descending: the most connected first). */
export const nextTableSort = (current: TableSort, key: TableSortKey): TableSort => (current.key === key ? { key, descending: !current.descending } : { key, descending: key === 'degree' });

export function sortTableRows(rows: readonly GraphTableRow[], sort: TableSort): GraphTableRow[] {
  const sign = sort.descending ? -1 : 1;
  const compareTitle = (a: GraphTableRow, b: GraphTableRow): number => {
    const x = a.title.toLowerCase(); const y = b.title.toLowerCase();
    return x < y ? -1 : x > y ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  };
  return [...rows].sort((a, b) => {
    if (sort.key === 'title') return sign * compareTitle(a, b);
    const primary = sort.key === 'degree' ? a.degree - b.degree : typeLabel(a.type).localeCompare(typeLabel(b.type));
    return primary !== 0 ? sign * primary : compareTitle(a, b);
  });
}

export const tableRowsOf = (graph: Graph, sort: TableSort): GraphTableRow[] => sortTableRows(toGraphTableRows(graph), sort);

/** The accessible name of a sort button and what the column header announces. */
export const ariaSortOf = (sort: TableSort, key: TableSortKey): 'ascending' | 'descending' | 'none' => (sort.key !== key ? 'none' : sort.descending ? 'descending' : 'ascending');

/** The most rows the list view draws before "Show more" (the table is the full graph: 5,000 rows are paged, not dropped). */
export const TABLE_PAGE = 200;
