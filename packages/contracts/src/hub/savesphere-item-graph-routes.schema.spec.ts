import { describe, expect, it } from 'vitest';
import type { TSchema } from 'typebox';
import { Value } from 'typebox/value';
import {
  HUB_SAVESPHERE_GRAPH_GLOBAL_PATH, HUB_SAVESPHERE_GRAPH_LOCAL_PATH, SAVESPHERE_GRAPH_MAX_EDGES, SAVESPHERE_GRAPH_MAX_NODES, SaveSphereGraphGlobalQuery, SaveSphereGraphLocalParams, SaveSphereGraphLocalQuery,
  SaveSphereGraphResponse,
} from './savesphere-item-graph-routes.schema.js';

const ID = '01a271d9-5c00-754e-a388-0960b1170221';
const ok = (schema: TSchema, value: unknown): boolean => Value.Check(schema, value);
const answer = { nodes: [], edges: [], aggregated: false, truncated: false, clusters: [], refusedExpansions: [], counts: { nodes: 0, edges: 0, orphans: 0 }, layoutCacheKey: '0123456789abcdef' };

describe('SaveSphere graph routes contract (Milestone 1020)', () => {
  it('builds the paths and holds the rendering cap', () => {
    expect(HUB_SAVESPHERE_GRAPH_LOCAL_PATH).toBe('/api/v1/savesphere/graph/local');
    expect(HUB_SAVESPHERE_GRAPH_GLOBAL_PATH).toBe('/api/v1/savesphere/graph/global');
    expect([SAVESPHERE_GRAPH_MAX_NODES, SAVESPHERE_GRAPH_MAX_EDGES]).toEqual([5000, 20000]);
  });

  it('validates the requests: an id, a depth of 1 to 3, closed query keys', () => {
    expect(ok(SaveSphereGraphLocalParams, { id: ID })).toBe(true);
    expect(ok(SaveSphereGraphLocalParams, { id: 'a/b' })).toBe(false);
    expect([ok(SaveSphereGraphLocalQuery, {}), ok(SaveSphereGraphLocalQuery, { depth: '3' }), ok(SaveSphereGraphLocalQuery, { depth: '4' }), ok(SaveSphereGraphLocalQuery, { depth: '0' })]).toEqual([true, true, false, false]);
    expect(ok(SaveSphereGraphGlobalQuery, { types: 'note,task', tags: 'a', collections: ID, from: '2026-01-01', to: '2026-12-31', q: 'x', orphans: 'true', expand: ID })).toBe(true);
    expect(ok(SaveSphereGraphGlobalQuery, { orphans: 'yes' })).toBe(false);
    expect(ok(SaveSphereGraphGlobalQuery, { limit: '5' })).toBe(false);
  });

  it('validates the answer: edge kinds are closed and the arrays are capped', () => {
    expect(ok(SaveSphereGraphResponse, answer)).toBe(true);
    const node = { id: ID, title: 'T', type: 'note', updatedAt: '2026-01-01T00:00:00.000Z', tags: ['a'], collectionIds: [ID], orphan: false };
    const edge = { id: 'l1', source: ID, target: 'x', kind: 'derived-from', dashed: true };
    expect(ok(SaveSphereGraphResponse, { ...answer, nodes: [node], edges: [edge], rootId: ID, depth: 2 })).toBe(true);
    expect(ok(SaveSphereGraphResponse, { ...answer, edges: [{ ...edge, kind: 'link' }] })).toBe(false);
    expect(ok(SaveSphereGraphResponse, { ...answer, nodes: [{ ...node, cluster: { collectionId: null, memberCount: 3, special: 'unfiled' } }] })).toBe(true);
    expect(ok(SaveSphereGraphResponse, { ...answer, nodes: Array.from({ length: 5001 }, () => node) })).toBe(false);
    expect(ok(SaveSphereGraphResponse, { ...answer, layoutCacheKey: 'short' })).toBe(false);
    expect(ok(SaveSphereGraphResponse, { ...answer, depth: 4 })).toBe(false);
  });
});
