import { describe, expect, it } from 'vitest';
import { GRAPH_LIMITS } from './graph-model.js';
import type { Graph } from './graph-model.js';
import { OTHER_CLUSTER, UNFILED_CLUSTER, aggregateGraph, clusterNodeId, exceedsGraphCap, graphAggregationBanner } from './aggregate.js';
import { generateTestGraph } from './graph-testing.js';

const names = (count: number): Map<string, string> => new Map(Array.from({ length: count }, (_, i) => [`c${i}`, `Collection ${i}`]));

describe('aggregateGraph', () => {
  it('returns a graph under the cap unchanged', () => {
    const g = generateTestGraph({ nodes: 5000, edges: 20000, collections: 40 });
    const out = aggregateGraph(g);
    expect(out.aggregated).toBe(false);
    expect(out.nodes).toBe(g.nodes);
    expect(out.edges).toBe(g.edges);
    expect(out.clusters).toEqual([]);
    expect(exceedsGraphCap(5000, 20000)).toBe(false);
    expect(exceedsGraphCap(5001, 0)).toBe(true);
    expect(exceedsGraphCap(0, 20001)).toBe(true);
  });

  it('collapses 12,000 nodes and 48,000 edges into one cluster per collection, with every item represented once and the edges deduplicated', () => {
    const g = generateTestGraph({ nodes: 12000, edges: 48000, collections: 80, seed: 1006 });
    const out = aggregateGraph(g, { collectionNames: names(80) });
    expect(out.aggregated).toBe(true);
    expect(out.nodes.length).toBe(80);
    expect(out.nodes.length).toBeLessThanOrEqual(GRAPH_LIMITS.maxNodes);
    expect(out.edges.length).toBeLessThanOrEqual(GRAPH_LIMITS.maxEdges);
    expect(out.edges.length).toBeLessThanOrEqual((80 * 79) / 2);
    expect(out.nodes.every((node) => node.type === 'cluster' && node.cluster !== undefined)).toBe(true);
    expect(out.nodes.reduce((sum, node) => sum + (node.cluster?.memberCount ?? 0), 0)).toBe(12000);
    expect(new Set(out.edges.map((edge) => edge.id)).size).toBe(out.edges.length);
    const pairs = new Set(out.edges.map((edge) => [edge.source, edge.target].sort().join('|')));
    expect(pairs.size).toBe(out.edges.length);
    expect(out.edges.every((edge) => edge.source !== edge.target)).toBe(true);
    const nodeIds = new Set(out.nodes.map((node) => node.id));
    expect(out.edges.every((edge) => nodeIds.has(edge.source) && nodeIds.has(edge.target))).toBe(true);
    // Weights count the links between clusters: nothing is lost except the links inside a cluster.
    const inside = g.edges.filter((edge) => g.collectionOf[Number(edge.source.slice(1))] === g.collectionOf[Number(edge.target.slice(1))]).length;
    expect(out.edges.reduce((sum, edge) => sum + (edge.weight ?? 0), 0)).toBe(48000 - inside);
    expect(out.clusters[0]?.title).toMatch(/^Collection /);
    expect(graphAggregationBanner(out.inputNodes, out.inputEdges)).toBe('This graph has 12,000 items and 48,000 links, over the 5,000 / 20,000 limit, so items are grouped by collection. Open a collection to see its items.');
  });

  it('is deterministic and independent of the order of the nodes and edges in its membership decisions', () => {
    const g = generateTestGraph({ nodes: 6000, edges: 12000, collections: 20, seed: 3 });
    const a = aggregateGraph(g);
    const b = aggregateGraph({ nodes: [...g.nodes].reverse(), edges: [...g.edges].reverse() });
    expect(a.nodes.map((node) => node.id)).toEqual(b.nodes.map((node) => node.id));
    expect(a.nodes.map((node) => node.cluster?.memberCount)).toEqual(b.nodes.map((node) => node.cluster?.memberCount));
    const key = (edge: { id: string; kind: string; weight?: number; dashed?: boolean }): string => `${edge.id}:${edge.kind}:${edge.weight}:${edge.dashed}`;
    expect(a.edges.map(key).sort()).toEqual(b.edges.map(key).sort());
    expect(aggregateGraph(g)).toEqual(a);
  });

  it('puts an item in its smallest collection id, and items with no collection in the Unfiled cluster', () => {
    const nodes = Array.from({ length: 5002 }, (_, i) => ({ id: `n${i}`, title: `T${i}`, type: 'note', updatedAt: '2026-01-01T00:00:00.000Z', collectionIds: i < 2 ? ['zz', 'aa'] : i < 4 ? ['bb'] : [] }));
    const out = aggregateGraph({ nodes, edges: [] });
    const byKey = new Map(out.clusters.map((cluster) => [cluster.key, cluster.memberCount]));
    expect(byKey.get('aa')).toBe(2);
    expect(byKey.get('zz')).toBeUndefined();
    expect(byKey.get('bb')).toBe(2);
    expect(byKey.get(UNFILED_CLUSTER)).toBe(4998);
    expect(out.nodes.find((node) => node.id === clusterNodeId(UNFILED_CLUSTER))).toMatchObject({ title: 'Unfiled', cluster: { collectionId: null, special: 'unfiled', memberCount: 4998 } });
  });

  it('re-expands collections one at a time while the rendered nodes stay at or under 5,000, refusing the rest', () => {
    const g = generateTestGraph({ nodes: 12000, edges: 30000, collections: 80, seed: 1006 });
    const base = aggregateGraph(g);
    const sizes = new Map(base.clusters.map((cluster) => [cluster.key, cluster.memberCount]));
    const keys = base.clusters.map((cluster) => cluster.key);
    const one = aggregateGraph(g, { expanded: [keys[0] as string] });
    expect(one.aggregated).toBe(true);
    expect(one.nodes.length).toBe(79 + (sizes.get(keys[0] as string) as number));
    expect(one.refusedExpansions).toEqual([]);
    expect(one.nodes.filter((node) => node.type !== 'cluster').every((node) => node.collectionIds?.includes(keys[0] as string))).toBe(true);
    // Every item is still represented once: members of an open collection as themselves, the others inside a cluster.
    expect(one.nodes.reduce((sum, node) => sum + (node.cluster?.memberCount ?? 1), 0)).toBe(12000);
    const many = aggregateGraph(g, { expanded: keys });
    expect(many.nodes.length).toBeLessThanOrEqual(GRAPH_LIMITS.maxNodes);
    expect(many.edges.length).toBeLessThanOrEqual(GRAPH_LIMITS.maxEdges);
    expect(many.refusedExpansions.length).toBeGreaterThan(0);
    expect(many.nodes.reduce((sum, node) => sum + (node.cluster?.memberCount ?? 1), 0)).toBe(12000);
    expect(new Set(many.edges.map((edge) => edge.id)).size).toBe(many.edges.length);
    expect(aggregateGraph(g, { expanded: ['nope', keys[0] as string, keys[0] as string] }).refusedExpansions).toEqual([]);
  });

  it('refuses an expansion that would push the edges over the cap, keeping the individual edge once', () => {
    // Two collections of 3,000 items each: a dense inside of 21,000 edges makes expanding either one exceed the edge cap.
    const nodes = Array.from({ length: 6000 }, (_, i) => ({ id: `n${i}`, title: `T${i}`, type: 'note', updatedAt: '2026-01-01T00:00:00.000Z', collectionIds: [i < 3000 ? 'a' : 'b'] }));
    const edges = Array.from({ length: 21000 }, (_, i) => ({ id: `e${i}`, source: `n${i % 3000}`, target: `n${(i * 7 + 1) % 3000 === i % 3000 ? (i + 1) % 3000 : (i * 7 + 1) % 3000}`, kind: 'wikilink' as const }));
    const out = aggregateGraph({ nodes, edges }, { expanded: ['a'] });
    expect(out.aggregated).toBe(true);
    expect(out.refusedExpansions).toEqual(['a']);
    expect(out.nodes.length).toBe(2);
  });

  it('folds the smallest collections into one Other cluster when there are more collections than the node cap', () => {
    const nodes = Array.from({ length: 5100 }, (_, i) => ({ id: `n${i}`, title: `T${i}`, type: 'note', updatedAt: '2026-01-01T00:00:00.000Z', collectionIds: [`c${String(i).padStart(5, '0')}`] }));
    const out = aggregateGraph({ nodes, edges: [] }, { maxNodes: 50 });
    expect(out.nodes.length).toBe(50);
    expect(out.nodes.find((node) => node.id === clusterNodeId(OTHER_CLUSTER))?.cluster?.memberCount).toBe(5100 - 49);
  });

  it('marks an aggregated edge dashed only when every link in it is dashed', () => {
    const nodes = Array.from({ length: 5001 }, (_, i) => ({ id: `n${i}`, title: `T${i}`, type: 'note', updatedAt: '2026-01-01T00:00:00.000Z', collectionIds: [i < 2500 ? 'a' : 'b'] }));
    const edges: Graph['edges'] = [
      { id: 'd1', source: 'n0', target: 'n3000', kind: 'derived-from', dashed: true },
      { id: 'd2', source: 'n1', target: 'n3001', kind: 'derived-from', dashed: true },
      { id: 'w1', source: 'n2', target: 'n3002', kind: 'wikilink' },
      { id: 'x1', source: 'n10', target: 'n4000', kind: 'derived-from', dashed: true },
    ];
    expect(aggregateGraph({ nodes, edges }).edges).toEqual([{ id: 'agg:cluster:a|cluster:b', source: 'cluster:a', target: 'cluster:b', kind: 'wikilink', weight: 4 }]); // the first kind of the closed order among its links
    expect(aggregateGraph({ nodes, edges: edges.filter((edge) => edge.id !== 'w1') }).edges[0]).toMatchObject({ weight: 3, dashed: true });
  });
});
