import { danglingFree, orphanIds } from './graph-model.js';
import type { Graph } from './graph-model.js';

/**
 * The graph filters of the global view (32-SS5, Milestone 1020, PD-251): by type, tag, collection, a date range, a text filter and "show orphans". Every set filter must hold (AND across kinds); within a list
 * any member matches (OR). `filterGraph` is the portable definition; the Hub applies the same rules in SQL for the cap-sized read and a spec keeps the two equal.
 *
 * - types: the node's item type is one of them. Cluster nodes never match a type filter (they are not items).
 * - tags: the node has one of the tags, compared case-insensitively.
 * - collectionIds: the node is a member of one of the collections (a cluster node matches when its own collection is listed).
 * - from, to: the node's `updatedAt` is not before `from` and not after `to`. A date-only bound (`YYYY-MM-DD`) covers the whole day: compared on the node's date prefix.
 * - q: a case-insensitive substring of the title (trimmed; empty matches everything).
 * - showOrphans: default false; false drops the nodes with no link (`orphan` when set, else no edge in the input graph).
 * Edges survive only between two surviving nodes.
 */
export interface GraphFilter {
  types?: readonly string[];
  tags?: readonly string[];
  collectionIds?: readonly string[];
  from?: string;
  to?: string;
  q?: string;
  showOrphans?: boolean;
}

export const emptyGraphFilter = (): GraphFilter => ({});

/** True when no filter narrows the graph (orphans hidden still counts as a filter, as it is the default). */
export function isGraphFilterEmpty(filter: GraphFilter): boolean {
  return !(filter.types?.length || filter.tags?.length || filter.collectionIds?.length || filter.from || filter.to || (filter.q ?? '').trim() !== '') && filter.showOrphans === true;
}

export function filterGraph(graph: Graph, filter: GraphFilter): Graph {
  const types = filter.types !== undefined && filter.types.length > 0 ? new Set(filter.types) : undefined;
  const tags = filter.tags !== undefined && filter.tags.length > 0 ? new Set(filter.tags.map((tag) => tag.toLowerCase())) : undefined;
  const collections = filter.collectionIds !== undefined && filter.collectionIds.length > 0 ? new Set(filter.collectionIds) : undefined;
  const q = (filter.q ?? '').trim().toLowerCase();
  const { from, to } = filter;
  const hideOrphans = filter.showOrphans !== true;
  let orphans: Set<string> | undefined; // computed only for a node that carries no `orphan` flag

  const nodes = graph.nodes.filter((node) => {
    if (types !== undefined && !types.has(node.type)) return false;
    if (tags !== undefined && !(node.tags ?? []).some((tag) => tags.has(tag.toLowerCase()))) return false;
    if (collections !== undefined) {
      const own = node.cluster?.collectionId;
      if (!(node.collectionIds ?? []).some((id) => collections.has(id)) && !(own !== undefined && own !== null && collections.has(own))) return false;
    }
    if (from !== undefined && from !== '' && node.updatedAt.slice(0, from.length) < from) return false;
    if (to !== undefined && to !== '' && node.updatedAt.slice(0, to.length) > to) return false;
    if (q !== '' && !node.title.toLowerCase().includes(q)) return false;
    if (hideOrphans && (node.orphan === true || (node.orphan === undefined && (orphans ??= orphanIds(graph.nodes, graph.edges)).has(node.id)))) return false;
    return true;
  });
  return { nodes, edges: danglingFree(nodes, graph.edges) };
}
