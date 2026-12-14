import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  HUB_SAVESPHERE_GRAPH_GLOBAL_PATH, HUB_SAVESPHERE_GRAPH_LOCAL_PATH, SaveSphereErrorEnvelope, SaveSphereGraphGlobalQuery, SaveSphereGraphLocalParams, SaveSphereGraphLocalQuery, SaveSphereGraphResponse,
} from '@dude-devtools/contracts/hub';
import { SaveSphereError } from '../../savesphere/context.js';
import type { GraphGlobalQuery } from '../../savesphere/graph/graph-service.js';
import type { NotesServices } from '../../savesphere/index.js';
import { SAVESPHERE_UNAVAILABLE_MESSAGE, failureOf, saveSphereFail } from './savesphere-route-support.js';

type Preparer = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

export interface SaveSphereItemGraphRouteOptions {
  requireOwner: Preparer;
  /** The notes-core services (they carry the graph read model), supplied by `run` once `savesphere.db` is open; without them every route answers 409. */
  notes: () => NotesServices | undefined;
}

const ERRORS = { 400: SaveSphereErrorEnvelope, 401: SaveSphereErrorEnvelope, 403: SaveSphereErrorEnvelope, 404: SaveSphereErrorEnvelope, 409: SaveSphereErrorEnvelope } as const;
const LIST_MAX = 200;

/** A comma-separated query list: trimmed, empties dropped, at most 200 entries (a tag name never holds a comma). */
const listOf = (raw: string | undefined): string[] | undefined => {
  if (raw === undefined) return undefined;
  return raw.split(',').map((part) => part.trim()).filter((part) => part !== '').slice(0, LIST_MAX);
};

/**
 * The SaveSphere graph routes (32-SS5, Milestone 1020, PD-251; contract `@dude-devtools/contracts/hub` `savesphere-item-graph-routes.schema.ts`, which lists them): the local graph of an item and the filtered global
 * graph. (The Microsoft Graph mail connector keeps `routes/savesphere-graph.ts`; this is the link graph.)
 *
 * Credential type: OWNER on both routes (owner cookie in the browser, owner bearer on the desktop), no step-up: they are reads. A device token is 403, an ingest token or anything else 401, an anonymous request 401, and
 * neither route is in the gating allowlist. A read writes no audit row. The routes only translate: `savesphere/graph/graph-service.ts` owns the rules (the vault, the trash and unresolved links are never in a graph; the
 * 5,000 node and 20,000 edge cap and the aggregation by collection). There is no write route: linking goes through the ordinary link routes.
 */
export function registerSaveSphereItemGraphRoutes(app: FastifyInstance, options: SaveSphereItemGraphRouteOptions): void {
  const typed = app.withTypeProvider<TypeBoxTypeProvider>();
  const preHandler = options.requireOwner;

  const run = (reply: FastifyReply, work: (notes: NotesServices) => FastifyReply): FastifyReply => {
    void reply.header('Cache-Control', 'no-store');
    const notes = options.notes();
    if (notes === undefined) return saveSphereFail(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');
    try {
      return work(notes);
    } catch (error) {
      if (!(error instanceof SaveSphereError)) throw error;
      const failure = failureOf(error.code);
      return saveSphereFail(reply, failure.status, failure.code, error.message, error.code);
    }
  };

  typed.get(`${HUB_SAVESPHERE_GRAPH_LOCAL_PATH}/:id`, { preHandler, schema: { params: SaveSphereGraphLocalParams, querystring: SaveSphereGraphLocalQuery, response: { 200: SaveSphereGraphResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      const { depth } = request.query;
      return reply.code(200).send(notes.graph.local(request.params.id, depth === undefined ? {} : { depth: Number(depth) }));
    }));

  typed.get(HUB_SAVESPHERE_GRAPH_GLOBAL_PATH, { preHandler, schema: { querystring: SaveSphereGraphGlobalQuery, response: { 200: SaveSphereGraphResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      const { types, tags, collections, from, to, q, orphans, expand } = request.query;
      const query: GraphGlobalQuery = { showOrphans: orphans === 'true' };
      const typeList = listOf(types); if (typeList !== undefined) query.types = typeList;
      const tagList = listOf(tags); if (tagList !== undefined) query.tags = tagList;
      const collectionList = listOf(collections); if (collectionList !== undefined) query.collectionIds = collectionList;
      const expandList = listOf(expand); if (expandList !== undefined) query.expand = expandList;
      if (from !== undefined) query.from = from;
      if (to !== undefined) query.to = to;
      if (q !== undefined) query.q = q;
      return reply.code(200).send(notes.graph.global(query));
    }));
}
