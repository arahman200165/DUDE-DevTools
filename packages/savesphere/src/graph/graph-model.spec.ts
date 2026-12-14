import { describe, expect, it } from 'vitest';
import { GRAPH_LIMITS, buildAdjacency, buildLocalGraph, clampDepth, danglingFree, isDashedEdgeKind, neighborhood, orphanIds } from './graph-model.js';
import type { Graph } from './graph-model.js';

const n = (id: string): Graph['nodes'][number] => ({ id, title: id, type: 'note', updatedAt: '2026-01-01T00:00:00.000Z' });
// a - b - c - d - e (a chain), plus b <- x (an incoming link) and a lone node z.
const chain: Graph = {
  nodes: ['a', 'b', 'c', 'd', 'e', 'x', 'z'].map(n),
  edges: [
    { id: '1', source: 'a', target: 'b', kind: 'wikilink' }, { id: '2', source: 'b', target: 'c', kind: 'related' }, { id: '3', source: 'c', target: 'd', kind: 'source' },
    { id: '4', source: 'd', target: 'e', kind: 'property' }, { id: '5', source: 'x', target: 'b', kind: 'wikilink' },
  ],
};

describe('graph limits and depth', () => {
  it('states the hard cap and the depth range', () => {
    expect(GRAPH_LIMITS).toMatchObject({ maxNodes: 5000, maxEdges: 20000, depthMin: 1, depthMax: 3 });
    expect([clampDepth(0), clampDepth(1), clampDepth(2.9), clampDepth(3), clampDepth(9), clampDepth(Number.NaN), clampDepth('2')]).toEqual([1, 1, 2, 3, 3, 1, 1]);
    expect(isDashedEdgeKind('derived-from')).toBe(true);
    expect(isDashedEdgeKind('wikilink')).toBe(false);
  });
});

describe('local graph', () => {
  it('walks both link directions to the depth, with hop distances', () => {
    const { distance } = neighborhood(buildAdjacency(chain.edges), 'b', 1);
    expect(Object.fromEntries(distance)).toEqual({ b: 0, a: 1, c: 1, x: 1 });
    expect(Object.fromEntries(neighborhood(buildAdjacency(chain.edges), 'b', 2).distance)).toEqual({ b: 0, a: 1, c: 1, x: 1, d: 2 });
    expect([...neighborhood(buildAdjacency(chain.edges), 'b', 3).distance.keys()]).toEqual(['b', 'a', 'c', 'x', 'd', 'e']);
    expect(neighborhood(buildAdjacency(chain.edges), 'b', 99).distance.has('e')).toBe(true); // clamped to 3, e is at 3
  });

  it('builds the induced subgraph of the reached nodes and reports a cap truncation', () => {
    const local = buildLocalGraph(chain, 'c', 1);
    expect(local.nodes.map((node) => node.id)).toEqual(['b', 'c', 'd']);
    expect(local.edges.map((edge) => edge.id)).toEqual(['2', '3']);
    expect(local.truncated).toBe(false);
    const capped = buildLocalGraph(chain, 'b', 3, 3);
    expect(capped.nodes).toHaveLength(3);
    expect(capped.truncated).toBe(true);
    expect(buildLocalGraph(chain, 'missing', 2)).toMatchObject({ nodes: [], edges: [] });
  });

  it('counts a lone node and a self-loop as orphans and drops dangling or repeated edges', () => {
    expect([...orphanIds(chain.nodes, chain.edges)]).toEqual(['z']);
    expect([...orphanIds([n('s')], [{ id: 'l', source: 's', target: 's', kind: 'related' }])]).toEqual(['s']);
    const edges = [...chain.edges, { id: '1', source: 'a', target: 'b', kind: 'wikilink' as const }, { id: '9', source: 'a', target: 'nope', kind: 'wikilink' as const }];
    expect(danglingFree(chain.nodes, edges).map((edge) => edge.id)).toEqual(['1', '2', '3', '4', '5']);
  });
});
