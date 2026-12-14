import Type, { type Static } from 'typebox';
import { HUB_SAVESPHERE_PATH, SAVESPHERE_ID_PATTERN } from './savesphere-notes.schema.js';

/**
 * The SaveSphere graph routes (32-SS5, Milestone 1020, PD-251): the READ model behind the local graph (an item and its neighbors to depth 1 to 3) and the global graph at `/savesphere/graph`. Nodes are items, edges are
 * `links` rows between two items (kinds `wikilink`, `related`, `source`, `conflict-of`, `derived-from` and `property`; `derived-from` is drawn dashed). The vault (its own tables, never in `items`), the trash and every unresolved
 * wikilink (no target item) are never in a graph. There is no write operation in the graph: linking goes through the ordinary link routes.
 *
 * Credential, route by route: OWNER only (owner cookie in the browser, owner bearer on the desktop), no step-up: both are reads. A device token is 403, an ingest token or anything else 401, an anonymous request 401. Neither
 * route is in the gating allowlist. A read writes no audit row (the notes reads wrote none in Milestone 1011 either). The Android local graph reads its own replica; the global graph is a Hub and desktop view (PD-251).
 *
 * - `GET /graph/local/:id`  `?depth=1..3` (default 1) the item and the items within `depth` links in either direction, with every link between them. 404 for an unknown, trashed or vault item. When the walk would pass 5,000
 *                           nodes it stops adding nodes and `truncated` is true. Never aggregated.
 * - `GET /graph/global`     `?types=&tags=&collections=&from=&to=&q=&orphans=&expand=` the whole live graph, filtered. Lists are comma-separated (a tag name never holds a comma). `orphans=true` shows the items with no link
 *                           (default hidden). `from` and `to` bound `updatedAt` (a date-only bound covers its whole day). A graph over 5,000 nodes or 20,000 edges comes back AGGREGATED into one cluster node per collection
 *                           (`aggregated: true`, `clusters` listing them) and `expand` (cluster keys: a collection id, `unfiled` or `other`) re-expands collections one at a time while the node and edge counts stay in the cap;
 *                           an expansion that would not fit is listed in `refusedExpansions`. `truncated` is true when the Hub's bounded read stopped at its link limit.
 *
 * `layoutCacheKey` is the stable hash of the node ids, the edge ids and the layout seed of the answer (`layoutCacheKey` of `@dude-devtools/savesphere`): the same key means the same graph, so a client reuses its cached layout.
 */
export const HUB_SAVESPHERE_GRAPH_PATH = `${HUB_SAVESPHERE_PATH}/graph`;
export const HUB_SAVESPHERE_GRAPH_LOCAL_PATH = `${HUB_SAVESPHERE_GRAPH_PATH}/local`;
export const HUB_SAVESPHERE_GRAPH_GLOBAL_PATH = `${HUB_SAVESPHERE_GRAPH_PATH}/global`;

/** The most nodes and edges an answer holds (the rendering cap of PD-251). */
export const SAVESPHERE_GRAPH_MAX_NODES = 5_000;
export const SAVESPHERE_GRAPH_MAX_EDGES = 20_000;
export const SAVESPHERE_GRAPH_EDGE_KINDS = ['wikilink', 'related', 'source', 'conflict-of', 'derived-from', 'property'] as const;

const Id = Type.String({ pattern: SAVESPHERE_ID_PATTERN });
const Instant = Type.String({ maxLength: 40 });
const EdgeKind = Type.Unsafe<(typeof SAVESPHERE_GRAPH_EDGE_KINDS)[number]>({ type: 'string', enum: [...SAVESPHERE_GRAPH_EDGE_KINDS] });

export const SaveSphereGraphLocalParams = Type.Object({ id: Id }, { additionalProperties: false });
export type SaveSphereGraphLocalParams = Static<typeof SaveSphereGraphLocalParams>;

export const SaveSphereGraphLocalQuery = Type.Object({ depth: Type.Optional(Type.String({ pattern: '^[1-3]$' })) }, { additionalProperties: false });
export type SaveSphereGraphLocalQuery = Static<typeof SaveSphereGraphLocalQuery>;

const List = Type.String({ maxLength: 4096 });
export const SaveSphereGraphGlobalQuery = Type.Object(
  {
    types: Type.Optional(List),
    tags: Type.Optional(List),
    collections: Type.Optional(List),
    from: Type.Optional(Instant),
    to: Type.Optional(Instant),
    q: Type.Optional(Type.String({ maxLength: 256 })),
    orphans: Type.Optional(Type.Unsafe<'true' | 'false'>({ type: 'string', enum: ['true', 'false'] })),
    expand: Type.Optional(List),
  },
  { additionalProperties: false },
);
export type SaveSphereGraphGlobalQuery = Static<typeof SaveSphereGraphGlobalQuery>;

export const SaveSphereGraphNode = Type.Object(
  {
    id: Type.String({ minLength: 1, maxLength: 80 }),
    title: Type.String({ maxLength: 1024 }),
    /** An item base kind, or `cluster` for an aggregated collection node. */
    type: Type.String({ minLength: 1, maxLength: 32 }),
    tags: Type.Optional(Type.Array(Type.String({ maxLength: 128 }), { maxItems: 256 })),
    collectionIds: Type.Optional(Type.Array(Id, { maxItems: 256 })),
    updatedAt: Instant,
    orphan: Type.Optional(Type.Boolean()),
    cluster: Type.Optional(
      Type.Object(
        {
          collectionId: Type.Union([Id, Type.Null()]),
          memberCount: Type.Integer({ minimum: 0 }),
          special: Type.Optional(Type.Unsafe<'unfiled' | 'other'>({ type: 'string', enum: ['unfiled', 'other'] })),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);
export type SaveSphereGraphNode = Static<typeof SaveSphereGraphNode>;

export const SaveSphereGraphEdge = Type.Object(
  {
    id: Type.String({ minLength: 1, maxLength: 160 }),
    source: Type.String({ minLength: 1, maxLength: 80 }),
    target: Type.String({ minLength: 1, maxLength: 80 }),
    kind: EdgeKind,
    dashed: Type.Optional(Type.Boolean()),
    /** An aggregated edge stands for this many links. */
    weight: Type.Optional(Type.Integer({ minimum: 1 })),
  },
  { additionalProperties: false },
);
export type SaveSphereGraphEdge = Static<typeof SaveSphereGraphEdge>;

export const SaveSphereGraphCluster = Type.Object(
  { key: Type.String({ minLength: 1, maxLength: 80 }), title: Type.String({ maxLength: 1024 }), memberCount: Type.Integer({ minimum: 0 }), expanded: Type.Boolean() },
  { additionalProperties: false },
);
export type SaveSphereGraphCluster = Static<typeof SaveSphereGraphCluster>;

export const SaveSphereGraphResponse = Type.Object(
  {
    nodes: Type.Array(SaveSphereGraphNode, { maxItems: SAVESPHERE_GRAPH_MAX_NODES }),
    edges: Type.Array(SaveSphereGraphEdge, { maxItems: SAVESPHERE_GRAPH_MAX_EDGES }),
    /** The graph was over the cap and the nodes are cluster nodes (plus the items of the expanded collections). */
    aggregated: Type.Boolean(),
    /** The read stopped at a bound (the link read limit, or the local walk at 5,000 nodes); the graph is a prefix. */
    truncated: Type.Boolean(),
    /** One entry per collection cluster of an aggregated global graph (largest first); empty otherwise. */
    clusters: Type.Array(SaveSphereGraphCluster, { maxItems: SAVESPHERE_GRAPH_MAX_NODES }),
    /** The requested expansions that did not fit in the cap. */
    refusedExpansions: Type.Array(Type.String({ maxLength: 80 }), { maxItems: 256 }),
    /** The size of the matching graph BEFORE aggregation: items, links and orphans. */
    counts: Type.Object({ nodes: Type.Integer({ minimum: 0 }), edges: Type.Integer({ minimum: 0 }), orphans: Type.Integer({ minimum: 0 }) }, { additionalProperties: false }),
    /** The stable hash of the node ids, edge ids and layout seed of this answer. */
    layoutCacheKey: Type.String({ pattern: '^[0-9a-f]{16}$' }),
    /** The local graph only: the item the neighborhood is around and its depth. */
    rootId: Type.Optional(Id),
    depth: Type.Optional(Type.Integer({ minimum: 1, maximum: 3 })),
  },
  { additionalProperties: false },
);
export type SaveSphereGraphResponse = Static<typeof SaveSphereGraphResponse>;
