import { afterEach, describe, expect, it } from 'vitest';
import { makeReplica } from './replica-fixtures.js';

const closers: Array<() => void> = [];
afterEach(() => { while (closers.length > 0) closers.pop()?.(); });

function setup() {
  const made = makeReplica();
  closers.push(made.close);
  made.replica.markEnabled();
  made.replica.markConfirmed();
  return made.replica;
}

describe('the graph over the replica', () => {
  it('draws live items and their links offline, with no trashed item', () => {
    const replica = setup();
    const collection = replica.ownerEdits.createCollection({ name: 'Box', parentId: null });
    const [a, b, c] = ['A', 'B', 'C'].map((title) => replica.createItem({ type: 'note', title, tags: title === 'A' ? ['work'] : [], collectionIds: title === 'A' ? [collection.id] : [] }));
    replica.ownerEdits.createLink({ fromItemId: a!.id, toItemId: b!.id, kind: 'related', label: null });
    replica.ownerEdits.createLink({ fromItemId: b!.id, toItemId: c!.id, kind: 'source', label: null });

    const global = replica.globalGraph({});
    expect(global.counts).toEqual({ nodes: 3, edges: 2, orphans: 0 });
    expect(global.nodes.find((n) => n.id === a!.id)).toMatchObject({ title: 'A', type: 'note', tags: ['work'], collectionIds: [collection.id] });
    expect(replica.localGraph(a!.id, 1).nodes.map((n) => n.title).sort()).toEqual(['A', 'B']);

    replica.trashItem(c!.id);
    expect(replica.globalGraph({}).counts).toEqual({ nodes: 2, edges: 1, orphans: 0 });
    expect(() => replica.localGraph(c!.id, 1)).toThrow('That item does not exist.');
  });
});
