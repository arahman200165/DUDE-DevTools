import { describe, expect, it } from 'vitest';
import type { Graph } from './graph-model.js';
import { filterGraph, isGraphFilterEmpty } from './filters.js';

const node = (id: string, extra: Partial<Graph['nodes'][number]> = {}): Graph['nodes'][number] => ({ id, title: `Title ${id}`, type: 'note', updatedAt: '2026-06-15T12:00:00.000Z', ...extra });
const graph: Graph = {
  nodes: [
    node('a', { title: 'Garden plan', type: 'note', tags: ['Home', 'garden'], collectionIds: ['c1'], updatedAt: '2026-03-01T00:00:00.000Z' }),
    node('b', { title: 'Buy seeds', type: 'task', tags: ['home'], collectionIds: ['c2'], updatedAt: '2026-06-10T00:00:00.000Z' }),
    node('c', { title: 'Alice', type: 'person', collectionIds: ['c1', 'c2'], updatedAt: '2026-06-30T23:59:59.000Z' }),
    node('d', { title: 'Lonely', type: 'note', updatedAt: '2026-09-01T00:00:00.000Z' }),
    node('e', { title: 'Flagged orphan', type: 'note', orphan: true }),
  ],
  edges: [
    { id: 'e1', source: 'a', target: 'b', kind: 'wikilink' },
    { id: 'e2', source: 'b', target: 'c', kind: 'related' },
    { id: 'e3', source: 'a', target: 'c', kind: 'property' },
  ],
};
const ids = (g: Graph): string[] => g.nodes.map((n) => n.id);
const show = { showOrphans: true };

describe('filterGraph', () => {
  it('hides orphans by default (the flag, else no edge) and shows them on request', () => {
    expect(ids(filterGraph(graph, {}))).toEqual(['a', 'b', 'c']);
    expect(ids(filterGraph(graph, show))).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('filters by type, with any listed type matching', () => {
    expect(ids(filterGraph(graph, { ...show, types: ['task', 'person'] }))).toEqual(['b', 'c']);
  });

  it('filters by tag case-insensitively', () => {
    expect(ids(filterGraph(graph, { ...show, tags: ['HOME'] }))).toEqual(['a', 'b']);
    expect(ids(filterGraph(graph, { ...show, tags: ['garden'] }))).toEqual(['a']);
  });

  it('filters by collection, matching any membership', () => {
    expect(ids(filterGraph(graph, { ...show, collectionIds: ['c2'] }))).toEqual(['b', 'c']);
    expect(ids(filterGraph(graph, { ...show, collectionIds: ['c1', 'c2'] }))).toEqual(['a', 'b', 'c']);
  });

  it('filters by an inclusive date range, a date-only bound covering the whole day', () => {
    expect(ids(filterGraph(graph, { ...show, from: '2026-06-10', to: '2026-06-30' }))).toEqual(['b', 'c', 'e']);
    expect(ids(filterGraph(graph, { ...show, from: '2026-06-10T00:00:00.001Z' }))).toEqual(['c', 'd', 'e']);
    expect(ids(filterGraph(graph, { ...show, to: '2026-03-01' }))).toEqual(['a']);
  });

  it('filters by a case-insensitive trimmed title substring', () => {
    expect(ids(filterGraph(graph, { ...show, q: '  SEEDS ' }))).toEqual(['b']);
    expect(ids(filterGraph(graph, { ...show, q: '' }))).toHaveLength(5);
  });

  it('combines the filters with AND and keeps only the edges between surviving nodes', () => {
    const out = filterGraph(graph, { types: ['note', 'person'], collectionIds: ['c1'] });
    expect(ids(out)).toEqual(['a', 'c']);
    expect(out.edges.map((edge) => edge.id)).toEqual(['e3']);
    expect(filterGraph(graph, { ...show, types: ['task'], q: 'garden' }).nodes).toEqual([]);
  });

  it('matches a cluster node by its own collection and never by item type', () => {
    const clustered: Graph = { nodes: [{ id: 'cluster:c1', title: 'C1', type: 'cluster', updatedAt: '', orphan: false, cluster: { collectionId: 'c1', memberCount: 9 } }], edges: [] };
    expect(ids(filterGraph(clustered, { collectionIds: ['c1'] }))).toEqual(['cluster:c1']);
    expect(ids(filterGraph(clustered, { types: ['note'] }))).toEqual([]);
  });

  it('knows when a filter is empty', () => {
    expect(isGraphFilterEmpty({ showOrphans: true })).toBe(true);
    expect(isGraphFilterEmpty({})).toBe(false);
    expect(isGraphFilterEmpty({ showOrphans: true, q: 'x' })).toBe(false);
  });
});
