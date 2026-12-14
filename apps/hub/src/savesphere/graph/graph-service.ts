import { GRAPH_EDGE_KINDS, GRAPH_LIMITS, ITEM_BASE_KINDS, aggregateGraph, clampDepth, filterGraph, isDashedEdgeKind, layoutCacheKey, normalizeTagName } from '@dude-devtools/savesphere';
import type { AggregatedGraph, Graph, GraphClusterSummary, GraphEdge, GraphEdgeKind, GraphNode } from '@dude-devtools/savesphere';
import { SaveSphereError } from '../context.js';
import type { SaveSphereContext } from '../context.js';

/**
 * The graph read model (32-SS5, Milestone 1020, PD-251): nodes are live items, edges are `links` rows between two live items. A READ: it writes no feed row and no audit row, and nothing in the graph writes anything.
 *
 * What is never in a graph. The VAULT: vault items live in their own tables (`vault_items`, migration 0012), never in `items`, so no query here can reach one; every item read is also restricted to the base kinds
 * (`ITEM_BASE_KINDS`, the same list search uses) so a vault type could not pass even if a row existed. A TRASHED item (and every link that names one). An UNRESOLVED wikilink (no `to_item_id`: nothing to draw).
 * The `property` kind is a link between two items written from a relation value (its `target_text` is the property id and is not read here); `derived-from` is drawn dashed.
 *
 * Bounded reads. `local` walks the links of a frontier through `idx_links_from` and `idx_links_backlinks` one hop at a time (at most `GRAPH_LIMITS.depthMax` statements), adds at most 5,000 nodes and reports `truncated`.
 * `global` reads the live items with the type, date, tag and collection filters in SQL, the live links in one statement capped at `GRAPH_EDGE_READ_LIMIT` rows (`truncated` when it stops there), then applies the portable
 * `filterGraph` (the text filter and the orphans rule, so the Hub and a client share ONE definition) and, over the 5,000 / 20,000 cap, the portable `aggregateGraph`. Orphans are items with no live link, whatever the
 * other filters say. The answer carries `layoutCacheKey`, the stable hash of its node ids, edge ids and the default layout seed, so a client reuses a cached layout for an unchanged graph.
 */
export const GRAPH_EDGE_READ_LIMIT = 250_000;
/** The seed the layout cache key assumes (the client lays out with the same one). */
export const GRAPH_LAYOUT_SEED = 1;
const LIST_MAX = 200;
/** Above this many candidate items the tag and membership rows are read whole (one scan) instead of through an id list. */
const DECORATE_SCAN_ABOVE = 2_000;

const KIND_LIST = GRAPH_EDGE_KINDS.map((kind) => `'${kind}'`).join(', ');
const TYPE_LIST = ITEM_BASE_KINDS.map((type) => `'${type}'`).join(', ');

export interface GraphGlobalQuery {
  /** Item base kinds; unknown kinds match nothing. */
  types?: readonly string[];
  tags?: readonly string[];
  collectionIds?: readonly string[];
  from?: string;
  to?: string;
  q?: string;
  /** Default false: the items with no link are hidden. */
  showOrphans?: boolean;
  /** Cluster keys (a collection id, `unfiled`, `other`) to show as their items, in order. */
  expand?: readonly string[];
}

export interface GraphResult {
  nodes: GraphNode[];
  edges: GraphEdge[];
  aggregated: boolean;
  truncated: boolean;
  clusters: GraphClusterSummary[];
  refusedExpansions: string[];
  /** The matching graph before aggregation. */
  counts: { nodes: number; edges: number; orphans: number };
  layoutCacheKey: string;
  rootId?: string;
  depth?: number;
}

export interface GraphService {
  /** The item and its neighbors to `depth` (1 to 3, default 1) in either direction. `not-found` for an unknown, trashed or vault id. */
  local(itemId: string, options?: { depth?: number }): GraphResult;
  /** The filtered live graph, aggregated by collection over the cap. */
  global(query?: GraphGlobalQuery): GraphResult;
}

interface ItemRow { id: string; title: string; type: string; updated_at: string }
interface LinkRow { id: string; from_item_id: string; to_item_id: string; kind: string }

const toEdge = (row: LinkRow): GraphEdge => {
  const kind = row.kind as GraphEdgeKind;
  const edge: GraphEdge = { id: row.id, source: row.from_item_id, target: row.to_item_id, kind };
  if (isDashedEdgeKind(kind)) edge.dashed = true;
  return edge;
};

const byId = <T extends { id: string }>(a: T, b: T): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function createGraphService(ctx: SaveSphereContext): GraphService {
  const { db } = ctx;

  /** Tag names and collection ids of the given items (trashed collections excluded), one statement each over the id list. */
  function decorate(rows: readonly ItemRow[], wanted?: ReadonlySet<string>, orphanOf?: (id: string) => boolean): GraphNode[] {
    const tags = new Map<string, string[]>();
    const collections = new Map<string, string[]>();
    const ids = wanted === undefined ? undefined : JSON.stringify([...wanted]);
    const tagRows = (ids === undefined
      ? db.prepare('SELECT it.item_id AS item_id, t.name AS name FROM item_tags it JOIN tags t ON t.id = it.tag_id ORDER BY t.name').all()
      : db.prepare('SELECT it.item_id AS item_id, t.name AS name FROM item_tags it JOIN tags t ON t.id = it.tag_id WHERE it.item_id IN (SELECT value FROM json_each(?)) ORDER BY t.name').all(ids)) as unknown as Array<{ item_id: string; name: string }>;
    for (const row of tagRows) { const list = tags.get(row.item_id); if (list === undefined) tags.set(row.item_id, [row.name]); else list.push(row.name); }
    const memberSql = 'SELECT cm.item_id AS item_id, cm.collection_id AS collection_id FROM collection_members cm JOIN collections c ON c.id = cm.collection_id AND c.trashed_at IS NULL';
    const memberRows = (ids === undefined
      ? db.prepare(`${memberSql} ORDER BY cm.collection_id`).all()
      : db.prepare(`${memberSql} WHERE cm.item_id IN (SELECT value FROM json_each(?)) ORDER BY cm.collection_id`).all(ids)) as unknown as Array<{ item_id: string; collection_id: string }>;
    for (const row of memberRows) { const list = collections.get(row.item_id); if (list === undefined) collections.set(row.item_id, [row.collection_id]); else list.push(row.collection_id); }
    return rows.map((row) => {
      const node: GraphNode = { id: row.id, title: row.title, type: row.type, updatedAt: row.updated_at };
      const itemTags = tags.get(row.id);
      if (itemTags !== undefined) node.tags = itemTags;
      const itemCollections = collections.get(row.id);
      if (itemCollections !== undefined) node.collectionIds = itemCollections;
      if (orphanOf !== undefined) node.orphan = orphanOf(row.id);
      return node;
    });
  }

  const result = (graph: Graph, extra: Partial<GraphResult> & { counts: GraphResult['counts']; truncated: boolean }): GraphResult => ({
    nodes: graph.nodes, edges: graph.edges, aggregated: false, clusters: [], refusedExpansions: [], layoutCacheKey: layoutCacheKey(graph, GRAPH_LAYOUT_SEED), ...extra,
  });

  return {
    local(itemId, options = {}) {
      const depth = clampDepth(options.depth);
      const root = db.prepare(`SELECT id, title, type, updated_at FROM items WHERE id = ? AND trashed_at IS NULL AND type IN (${TYPE_LIST})`).get(itemId) as ItemRow | undefined;
      if (root === undefined) throw new SaveSphereError('not-found', 'That item does not exist.');
      const rows = new Map<string, ItemRow>([[root.id, root]]);
      const neighbors = db.prepare(
        `SELECT l.from_item_id AS from_item_id, l.to_item_id AS to_item_id FROM links l WHERE l.to_item_id IS NOT NULL AND l.kind IN (${KIND_LIST})
           AND (l.from_item_id IN (SELECT value FROM json_each(?)) OR l.to_item_id IN (SELECT value FROM json_each(?)))`,
      );
      const live = db.prepare(`SELECT id, title, type, updated_at FROM items WHERE id IN (SELECT value FROM json_each(?)) AND trashed_at IS NULL AND type IN (${TYPE_LIST})`);
      let frontier = [root.id];
      let truncated = false;
      for (let hop = 1; hop <= depth && frontier.length > 0; hop++) {
        const ids = JSON.stringify(frontier);
        const seen = new Set<string>();
        for (const row of neighbors.all(ids, ids) as unknown as Array<{ from_item_id: string; to_item_id: string }>) {
          for (const id of [row.from_item_id, row.to_item_id]) if (!rows.has(id)) seen.add(id);
        }
        const next: string[] = [];
        for (const row of live.all(JSON.stringify([...seen].sort())) as unknown as ItemRow[]) {
          if (rows.size >= GRAPH_LIMITS.maxNodes) { truncated = true; break; }
          rows.set(row.id, row);
          next.push(row.id);
        }
        frontier = next;
      }
      // Every link between two reached nodes (the last hop's own links among themselves included).
      const reached = new Set(rows.keys());
      const edges: GraphEdge[] = [];
      for (const row of db.prepare(
        `SELECT l.id AS id, l.from_item_id AS from_item_id, l.to_item_id AS to_item_id, l.kind AS kind FROM links l
           WHERE l.from_item_id IN (SELECT value FROM json_each(?)) AND l.to_item_id IS NOT NULL AND l.kind IN (${KIND_LIST})`,
      ).all(JSON.stringify([...reached])) as unknown as LinkRow[]) {
        if (reached.has(row.to_item_id)) edges.push(toEdge(row));
      }
      edges.sort(byId);
      const nodes = decorate([...rows.values()].sort(byId), reached).map((node) => ({ ...node, orphan: node.id === root.id ? edges.every((edge) => edge.source === edge.target) : false }));
      const graph: Graph = { nodes, edges };
      return result(graph, {
        truncated, rootId: root.id, depth,
        counts: { nodes: nodes.length, edges: edges.length, orphans: nodes.filter((node) => node.orphan === true).length },
      });
    },

    global(query = {}) {
      const where: string[] = [`i.trashed_at IS NULL`, `i.type IN (${TYPE_LIST})`];
      const params: Array<string | number> = [];
      const empty = (): GraphResult => result({ nodes: [], edges: [] }, { truncated: false, counts: { nodes: 0, edges: 0, orphans: 0 } });
      if (query.types !== undefined && query.types.length > 0) {
        const known = [...new Set(query.types.slice(0, LIST_MAX))].filter((type) => (ITEM_BASE_KINDS as readonly string[]).includes(type));
        if (known.length === 0) return empty();
        where.push(`i.type IN (${known.map(() => '?').join(', ')})`);
        params.push(...known);
      }
      if (query.tags !== undefined && query.tags.length > 0) {
        const names = [...new Set(query.tags.slice(0, LIST_MAX).map((tag) => normalizeTagName(tag)).filter((name): name is string => name !== null))];
        if (names.length === 0) return empty();
        where.push(`EXISTS (SELECT 1 FROM item_tags it JOIN tags t ON t.id = it.tag_id WHERE it.item_id = i.id AND t.name IN (${names.map(() => '?').join(', ')}))`);
        params.push(...names);
      }
      if (query.collectionIds !== undefined && query.collectionIds.length > 0) {
        const ids = [...new Set(query.collectionIds.slice(0, LIST_MAX))];
        where.push(`EXISTS (SELECT 1 FROM collection_members cm WHERE cm.item_id = i.id AND cm.collection_id IN (${ids.map(() => '?').join(', ')}))`);
        params.push(...ids);
      }
      if (query.from !== undefined && query.from !== '') { where.push('i.updated_at >= ?'); params.push(query.from); }
      if (query.to !== undefined && query.to !== '') { where.push('substr(i.updated_at, 1, ?) <= ?'); params.push(query.to.length, query.to); }

      const itemRows = db.prepare(`SELECT i.id AS id, i.title AS title, i.type AS type, i.updated_at AS updated_at FROM items i WHERE ${where.join(' AND ')} ORDER BY i.id`).all(...params) as unknown as ItemRow[];
      // The live links: one sequential scan (`NOT INDEXED`: the partial backlinks index would send every row to a random table lookup, 5 to 10 times slower at 150,000 links) capped at the read limit, then the
      // trashed endpoints (a small set, `idx_items_trashed`) are removed here. Every `items` row is a base kind and the vault is not in this table, so no join on the item types is needed.
      const trashed = new Set((db.prepare('SELECT id FROM items WHERE trashed_at IS NOT NULL').all() as unknown as Array<{ id: string }>).map((row) => row.id));
      const rawLinks = db.prepare(
        `SELECT l.id AS id, l.from_item_id AS from_item_id, l.to_item_id AS to_item_id, l.kind AS kind FROM links l NOT INDEXED WHERE l.to_item_id IS NOT NULL AND l.kind IN (${KIND_LIST}) LIMIT ?`,
      ).all(GRAPH_EDGE_READ_LIMIT + 1) as unknown as LinkRow[];
      const linkRows = trashed.size === 0 ? rawLinks : rawLinks.filter((row) => !trashed.has(row.from_item_id) && !trashed.has(row.to_item_id));
      const truncated = rawLinks.length > GRAPH_EDGE_READ_LIMIT;
      if (truncated) linkRows.length = Math.min(linkRows.length, GRAPH_EDGE_READ_LIMIT);

      // Orphans are items with no live link at all, whatever the other filters keep.
      const connected = new Set<string>();
      for (const row of linkRows) if (row.from_item_id !== row.to_item_id) { connected.add(row.from_item_id); connected.add(row.to_item_id); }
      const candidate = new Set(itemRows.map((row) => row.id));
      const nodes = decorate(itemRows, candidate.size > DECORATE_SCAN_ABOVE ? undefined : candidate, (id) => !connected.has(id));
      const edges = linkRows.filter((row) => candidate.has(row.from_item_id) && candidate.has(row.to_item_id)).map(toEdge);
      const filtered = filterGraph({ nodes, edges }, { ...(query.q === undefined ? {} : { q: query.q }), showOrphans: query.showOrphans === true });
      const counts = { nodes: filtered.nodes.length, edges: filtered.edges.length, orphans: filtered.nodes.filter((node) => node.orphan === true).length };

      let shown: AggregatedGraph = { ...filtered, aggregated: false, clusters: [], refusedExpansions: [], inputNodes: counts.nodes, inputEdges: counts.edges };
      if (counts.nodes > GRAPH_LIMITS.maxNodes || counts.edges > GRAPH_LIMITS.maxEdges) {
        const names = new Map<string, string>();
        for (const row of db.prepare('SELECT id, name FROM collections WHERE trashed_at IS NULL').all() as unknown as Array<{ id: string; name: string }>) names.set(row.id, row.name);
        shown = aggregateGraph(filtered, { expanded: (query.expand ?? []).slice(0, LIST_MAX), collectionNames: names });
      }
      return result({ nodes: shown.nodes, edges: [...shown.edges].sort(byId) }, { truncated, counts, aggregated: shown.aggregated, clusters: shown.clusters, refusedExpansions: shown.refusedExpansions });
    },
  };
}
