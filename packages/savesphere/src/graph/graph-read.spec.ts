import { describe, expect, it } from 'vitest';
import { readGlobalGraph, readLocalGraph } from './graph-read.js';
import type { GraphSource } from './graph-read.js';
import { GRAPH_LIMITS } from './graph-model.js';

const item = (id: string, extra: Partial<GraphSource['items'][number]> = {}): GraphSource['items'][number] => ({ id, title: id.toUpperCase(), type: 'note', updatedAt: '2026-12-01T00:00:00.000Z', ...extra });

const source: GraphSource = {
  items: [item('a', { tags: ['Work'] }), item('b'), item('c', { type: 'task' }), item('d')],
  links: [
    { id: 'l1', from: 'a', to: 'b', kind: 'wikilink' },
    { id: 'l2', from: 'b', to: 'c', kind: 'derived-from' },
    // dropped: the other end is not a live item (trashed, vault or not on this device), and an unknown kind
    { id: 'l3', from: 'a', to: 'gone', kind: 'related' },
    { id: 'l4', from: 'a', to: 'd', kind: 'nope' },
  ],
};

describe('readGlobalGraph', () => {
  it('links only live items, hides orphans unless asked and marks derived links dashed', () => {
    const result = readGlobalGraph(source);
    expect(result.nodes.map((n) => n.id)).toEqual(['a', 'b', 'c']);
    expect(result.edges.map((e) => [e.id, e.dashed === true])).toEqual([['l1', false], ['l2', true]]);
    expect(result.counts).toEqual({ nodes: 3, edges: 2, orphans: 0 });
    expect(readGlobalGraph(source, { showOrphans: true }).counts).toEqual({ nodes: 4, edges: 2, orphans: 1 });
    expect(result.layoutCacheKey).toMatch(/^[0-9a-f]{16}$/);
  });

  it('applies the filters and keeps the orphan rule over all links', () => {
    expect(readGlobalGraph(source, { types: ['task'] }).nodes.map((n) => n.id)).toEqual(['c']);
    expect(readGlobalGraph(source, { tags: ['work'] }).nodes.map((n) => n.id)).toEqual(['a']);
    expect(readGlobalGraph(source, { types: ['nothing'] }).nodes).toEqual([]);
  });

  it('aggregates by collection over the cap and expands one', () => {
    const items = Array.from({ length: GRAPH_LIMITS.maxNodes + 1 }, (_, i) => item(`n${i}`, { collectionIds: [i < 3 ? 'small' : 'big'] }));
    const over: GraphSource = { items, links: [], collectionNames: new Map([['small', 'Small']]) };
    const result = readGlobalGraph(over, { showOrphans: true });
    expect(result.aggregated).toBe(true);
    expect(result.nodes).toHaveLength(2);
    expect(result.clusters.find((c) => c.key === 'small')?.title).toBe('Small');
    expect(readGlobalGraph(over, { showOrphans: true, expand: ['small', 'big'] })).toMatchObject({ refusedExpansions: ['big'] });
  });
});

describe('readLocalGraph', () => {
  it('walks both directions to the depth', () => {
    expect(readLocalGraph(source, 'c', 1)?.nodes.map((n) => n.id)).toEqual(['b', 'c']);
    expect(readLocalGraph(source, 'c', 2)).toMatchObject({ rootId: 'c', depth: 2, counts: { nodes: 3, edges: 2, orphans: 0 } });
    expect(readLocalGraph(source, 'd')).toMatchObject({ nodes: [{ id: 'd', orphan: true }], edges: [] });
  });

  it('answers null for an item that is not live', () => {
    expect(readLocalGraph(source, 'gone')).toBeNull();
  });
});
