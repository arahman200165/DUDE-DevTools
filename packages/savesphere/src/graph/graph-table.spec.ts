import { describe, expect, it } from 'vitest';
import { toGraphTableRows } from './graph-table.js';
import type { Graph } from './graph-model.js';

const n = (id: string, title: string, type = 'note'): Graph['nodes'][number] => ({ id, title, type, updatedAt: '2026-01-01T00:00:00.000Z' });

describe('toGraphTableRows', () => {
  const graph: Graph = {
    nodes: [n('3', 'beta'), n('1', 'Alpha'), n('2', 'alpha', 'task'), n('4', 'Gamma'), n('5', 'Solo')],
    edges: [
      { id: 'e1', source: '1', target: '3', kind: 'wikilink' },
      { id: 'e2', source: '3', target: '1', kind: 'related' },
      { id: 'e3', source: '2', target: '3', kind: 'property' },
      { id: 'e4', source: '4', target: '3', kind: 'source' },
      { id: 'e5', source: '4', target: '4', kind: 'wikilink' },
      { id: 'e6', source: '4', target: 'missing', kind: 'wikilink' },
    ],
  };

  it('lists every node sorted by title then id, with the distinct neighbors sorted the same way and the kinds merged in kind order', () => {
    const rows = toGraphTableRows(graph);
    expect(rows.map((row) => row.id)).toEqual(['1', '2', '3', '4', '5']);
    const beta = rows.find((row) => row.id === '3');
    expect(beta).toMatchObject({ title: 'beta', degree: 3 });
    expect(beta?.neighbors).toEqual([
      { id: '1', title: 'Alpha', kinds: ['wikilink', 'related'] },
      { id: '2', title: 'alpha', kinds: ['property'] },
      { id: '4', title: 'Gamma', kinds: ['source'] },
    ]);
  });

  it('ignores self-loops and dangling edges, gives an unlinked node degree 0, and carries the type', () => {
    const rows = toGraphTableRows(graph);
    expect(rows.find((row) => row.id === '4')?.degree).toBe(1);
    expect(rows.find((row) => row.id === '5')).toMatchObject({ degree: 0, neighbors: [], type: 'note' });
    expect(rows.find((row) => row.id === '2')?.type).toBe('task');
  });

  it('is the same for any input order', () => {
    const shuffled: Graph = { nodes: [...graph.nodes].reverse(), edges: [...graph.edges].reverse() };
    expect(toGraphTableRows(shuffled)).toEqual(toGraphTableRows(graph));
  });
});
