import { describe, expect, it } from 'vitest';
import { toGraphTableRows } from '@dude-devtools/savesphere';
import {
  CLUSTER_TYPE, DEFAULT_TABLE_SORT, activeFilterCount, aggregationBanner, arrowDirection, ariaSortOf, buildRenderGraph, clusterKey, countsText, emptyFilterState, filterRequest, graphSummary, initialFocus,
  nearestInDirection, nextTableSort, nodeAnnouncement, refusedExpansionNotice, sameServerFilters, sortTableRows, tagFacets, toggled, typeIndex, visibleGraph,
} from './graph-model';
import { edge, node, response, sampleResponse } from './testing/graph-fixtures';

describe('filter state to request', () => {
  it('sends only the filters that are set, trimmed, with orphans hidden by default', () => {
    expect(filterRequest(emptyFilterState())).toEqual({ showOrphans: false });
    expect(filterRequest({ types: ['note', 'task'], tags: ['x'], collectionIds: ['c1'], from: '2026-01-01', to: '2026-12-31', q: '  hello  ', showOrphans: true }, ['c1', 'unfiled'])).toEqual({
      showOrphans: true, types: ['note', 'task'], tags: ['x'], collectionIds: ['c1'], from: '2026-01-01', to: '2026-12-31', q: 'hello', expand: ['c1', 'unfiled'],
    });
  });

  it('counts the narrowing filters (not orphans) and knows when only the title changed', () => {
    expect(activeFilterCount(emptyFilterState())).toBe(0);
    expect(activeFilterCount({ ...emptyFilterState(), types: ['note'], q: 'a', from: '2026-01-01', showOrphans: true })).toBe(3);
    const a = emptyFilterState();
    expect(sameServerFilters(a, { ...a, q: 'x' })).toBe(true);
    expect(sameServerFilters(a, { ...a, showOrphans: true })).toBe(false);
    expect(sameServerFilters(a, { ...a, tags: ['t'] })).toBe(false);
  });

  it('toggles a list member and lists tags sorted, keeping the chosen ones', () => {
    expect(toggled(['a'], 'b')).toEqual(['a', 'b']);
    expect(toggled(['a', 'b'], 'a')).toEqual(['b']);
    expect(tagFacets([{ tags: ['b', 'a'] }, { tags: ['a'] }, {}], ['z'])).toEqual(['a', 'b', 'z']);
  });

  it('filters the title client-side for an ordinary graph and leaves an aggregated one to the Hub', () => {
    const r = sampleResponse();
    expect(visibleGraph(r, { q: 'title b' }).nodes.map((n) => n.id)).toEqual(['b']);
    expect(visibleGraph(r, { q: '' }).nodes).toHaveLength(4);
    expect(visibleGraph({ ...r, aggregated: true }, { q: 'zzz' }).nodes).toHaveLength(4);
  });
});

describe('notices and counts', () => {
  it('words the aggregation banner with the portable sentence only when aggregated', () => {
    expect(aggregationBanner({ aggregated: false, counts: { nodes: 1, edges: 1, orphans: 0 } })).toBeNull();
    expect(aggregationBanner({ aggregated: true, counts: { nodes: 12000, edges: 48000, orphans: 0 } })).toBe(
      'This graph has 12,000 items and 48,000 links, over the 5,000 / 20,000 limit, so items are grouped by collection. Open a collection to see its items.',
    );
  });

  it('says how many collections could not be opened, without naming them', () => {
    expect(refusedExpansionNotice(0)).toBeNull();
    expect(refusedExpansionNotice(1)).toContain('One collection could not be opened');
    expect(refusedExpansionNotice(3)).toContain('3 collections could not be opened');
    expect(refusedExpansionNotice(2)).toContain('5,000 / 20,000');
  });

  it('counts items, collections, links and orphans', () => {
    expect(countsText([{ type: 'note' }, { type: 'task' }], 1, 3, false)).toBe('2 items, 1 link, 3 without links');
    expect(countsText([{ type: CLUSTER_TYPE }, { type: CLUSTER_TYPE }], 5, 9, true)).toBe('2 collections, 0 items, 5 links');
  });

  it('summarizes the canvas for the aria-label and announces a focused node', () => {
    expect(graphSummary([{ type: 'note' }], 0, false)).toContain('list view');
    expect(nodeAnnouncement({ title: 'Plan', type: 'task' }, 2)).toBe('Plan, Task, 2 links. Press Enter to open it.');
    expect(nodeAnnouncement({ title: 'Work', type: CLUSTER_TYPE, cluster: { collectionId: 'c', memberCount: 1 } }, 1)).toBe('Work, collection of 1 item, 1 link. Press Enter to open it.');
    expect(clusterKey({ cluster: { collectionId: 'c1', memberCount: 2 } })).toBe('c1');
    expect(clusterKey({ cluster: { collectionId: null, memberCount: 2, special: 'unfiled' } })).toBe('unfiled');
    expect(clusterKey({})).toBeNull();
  });
});

describe('render arrays', () => {
  it('maps nodes and edges to typed arrays, drops dangling edges and counts degrees (no self loops)', () => {
    const r = sampleResponse();
    const g = buildRenderGraph([...r.nodes, node('e', { type: CLUSTER_TYPE, cluster: { collectionId: 'x', memberCount: 50 } })], [...r.edges, edge('a', 'missing'), edge('a', 'a', { id: 'loop' })]);
    expect(g.n).toBe(5);
    expect(g.m).toBe(3);
    expect([...g.degree]).toEqual([1, 2, 1, 0, 0]);
    expect(g.types[4]).toBe(typeIndex(CLUSTER_TYPE));
    expect(g.radius[4] as number).toBeGreaterThan(g.radius[3] as number);
    expect([...g.kind.slice(0, 2)]).toEqual([0, 4]);
  });
});

describe('keyboard movement between nodes', () => {
  // y grows downward: a b c on the top row, d under b, e far right.
  const positions = Float32Array.from([0, 0, 100, 0, 200, 0, 100, 100, 500, 10]);
  it('moves to the nearest node in the arrow direction', () => {
    expect(nearestInDirection(positions, 5, 0, 'right')).toBe(1);
    expect(nearestInDirection(positions, 5, 1, 'right')).toBe(2);
    expect(nearestInDirection(positions, 5, 1, 'left')).toBe(0);
    expect(nearestInDirection(positions, 5, 1, 'down')).toBe(3);
    expect(nearestInDirection(positions, 5, 3, 'up')).toBe(1);
  });

  it('prefers the node near the axis, falls back to any node in the half plane, and stops at the edge', () => {
    expect(nearestInDirection(positions, 5, 2, 'right')).toBe(4);
    expect(nearestInDirection(positions, 5, 0, 'down')).toBe(3);
    expect(nearestInDirection(positions, 5, 0, 'up')).toBe(-1);
    expect(nearestInDirection(positions, 5, 4, 'right')).toBe(-1);
    expect(nearestInDirection(positions, 5, 9, 'right')).toBe(-1);
  });

  it('skips nodes that are filtered out and reads the arrow keys', () => {
    expect(nearestInDirection(positions, 5, 0, 'right', (i) => i !== 1)).toBe(2);
    expect(arrowDirection('ArrowLeft')).toBe('left');
    expect(arrowDirection('Enter')).toBeNull();
  });

  it('starts on the root, else the most linked node', () => {
    expect(initialFocus([1, 5, 2], 3, -1)).toBe(1);
    expect(initialFocus([1, 5, 2], 3, 2)).toBe(2);
    expect(initialFocus([], 0, -1)).toBe(-1);
  });
});

describe('table sorting', () => {
  const graph = {
    nodes: [node('1', { title: 'Beta', type: 'task' }), node('2', { title: 'alpha', type: 'note' }), node('3', { title: 'Gamma', type: 'bookmark' }), node('4', { title: 'Delta' })],
    edges: [edge('1', '2'), edge('1', '3'), edge('2', '3')],
  };
  const rows = toGraphTableRows(graph);
  const titles = (s: Parameters<typeof sortTableRows>[1]): string[] => sortTableRows(rows, s).map((r) => r.title);

  it('sorts by title (case-insensitive), type and degree in both directions', () => {
    expect(titles(DEFAULT_TABLE_SORT)).toEqual(['alpha', 'Beta', 'Delta', 'Gamma']);
    expect(titles({ key: 'title', descending: true })).toEqual(['Gamma', 'Delta', 'Beta', 'alpha']);
    expect(titles({ key: 'type', descending: false })).toEqual(['Gamma', 'alpha', 'Delta', 'Beta']);
    expect(titles({ key: 'degree', descending: true })).toEqual(['alpha', 'Beta', 'Gamma', 'Delta']);
    expect(titles({ key: 'type', descending: true })).toEqual(['Beta', 'alpha', 'Delta', 'Gamma']);
    expect(titles({ key: 'degree', descending: false })[0]).toBe('Delta');
  });

  it('flips on the same column, starts links descending and reports aria-sort', () => {
    expect(nextTableSort(DEFAULT_TABLE_SORT, 'title')).toEqual({ key: 'title', descending: true });
    expect(nextTableSort(DEFAULT_TABLE_SORT, 'degree')).toEqual({ key: 'degree', descending: true });
    expect(nextTableSort(DEFAULT_TABLE_SORT, 'type')).toEqual({ key: 'type', descending: false });
    expect(ariaSortOf(DEFAULT_TABLE_SORT, 'title')).toBe('ascending');
    expect(ariaSortOf({ key: 'title', descending: true }, 'title')).toBe('descending');
    expect(ariaSortOf(DEFAULT_TABLE_SORT, 'type')).toBe('none');
  });

  it('does not change the input rows', () => {
    const before = rows.map((r) => r.id);
    sortTableRows(rows, { key: 'degree', descending: true });
    expect(rows.map((r) => r.id)).toEqual(before);
    expect(response([], []).nodes).toEqual([]);
  });
});
