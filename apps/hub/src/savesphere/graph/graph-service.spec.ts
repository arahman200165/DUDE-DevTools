import { afterEach, describe, expect, it } from 'vitest';
import { filterGraph } from '@dude-devtools/savesphere';
import type { Graph, GraphEdgeKind } from '@dude-devtools/savesphere';
import { openNotesFixture } from '../notes-fixture.js';
import { SaveSphereError } from '../context.js';
import { GRAPH_LAYOUT_SEED } from './graph-service.js';

/**
 * The graph read model (32-SS5, Milestone 1020, PD-251) over a real savesphere.db: the neighborhood walk, the global filters (the same answer as the portable `filterGraph`), the vault, the trash and the
 * unresolved links never appear, the cap and the aggregation, the cache key, and that a read writes nothing.
 */
let fx: ReturnType<typeof openNotesFixture>;
afterEach(() => fx?.close());

const owner = { kind: 'owner', id: 'owner-1' } as const;
const STAMP = '2026-06-15T12:00:00.000Z';
let linkCounter = 0;
const link = (from: string, to: string, kind: GraphEdgeKind = 'related', id?: string): string => {
  const linkId = id ?? `link-${++linkCounter}`;
  if (kind === 'wikilink') fx.db.prepare("INSERT INTO links(id, from_item_id, to_item_id, target_text, kind, source, created_at) VALUES(?, ?, ?, 'x', 'wikilink', 'wikilink', ?)").run(linkId, from, to, STAMP);
  else if (kind === 'property') fx.db.prepare("INSERT INTO links(id, from_item_id, to_item_id, target_text, kind, source, created_at) VALUES(?, ?, ?, 'prop-1', 'property', 'manual', ?)").run(linkId, from, to, STAMP);
  else fx.db.prepare("INSERT INTO links(id, from_item_id, to_item_id, kind, source, created_at) VALUES(?, ?, ?, ?, 'manual', ?)").run(linkId, from, to, kind, STAMP);
  return linkId;
};
const item = (title: string, extra: { type?: string; tags?: string[]; collectionIds?: string[] } = {}) => fx.items.create({ type: extra.type ?? 'note', title, ...(extra.tags === undefined ? {} : { tags: extra.tags }), ...(extra.collectionIds === undefined ? {} : { collectionIds: extra.collectionIds }) }, owner);
const bulkItems = (count: number, prefix: string, collection?: string): string[] => {
  const ids: string[] = [];
  fx.db.exec('BEGIN');
  const insert = fx.db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES(?, 'note', ?, ?, ?)");
  const member = fx.db.prepare('INSERT INTO collection_members(item_id, collection_id, added_at) VALUES(?, ?, ?)');
  for (let i = 0; i < count; i++) {
    const id = `${prefix}-${String(i).padStart(6, '0')}`;
    insert.run(id, `${prefix} ${i}`, STAMP, STAMP);
    if (collection !== undefined) member.run(id, collection, STAMP);
    ids.push(id);
  }
  fx.db.exec('COMMIT');
  return ids;
};
const count = (table: string): number => (fx.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
const fail = (fn: () => unknown): SaveSphereError => { try { fn(); } catch (error) { if (error instanceof SaveSphereError) return error; throw error; } throw new Error('expected a SaveSphereError'); };
const titles = (graph: { nodes: Array<{ title: string }> }): string[] => graph.nodes.map((node) => node.title).sort();

describe('local graph', () => {
  it('walks both directions to the depth, includes every kind (dashed for derived-from) and the links among the reached nodes', () => {
    fx = openNotesFixture();
    const [a, b, c, d, e, x] = ['a', 'b', 'c', 'd', 'e', 'x'].map((t) => item(t));
    link(a!.id, b!.id, 'wikilink', 'l-ab'); link(b!.id, c!.id, 'related', 'l-bc'); link(c!.id, d!.id, 'source', 'l-cd'); link(d!.id, e!.id, 'property', 'l-de');
    link(x!.id, b!.id, 'derived-from', 'l-xb'); link(a!.id, c!.id, 'conflict-of', 'l-ac');
    const one = fx.graph.local(b!.id);
    expect(one).toMatchObject({ rootId: b!.id, depth: 1, aggregated: false, truncated: false, clusters: [], refusedExpansions: [] });
    expect(titles(one)).toEqual(['a', 'b', 'c', 'x']);
    expect(one.edges.map((edge) => edge.id)).toEqual(['l-ab', 'l-ac', 'l-bc', 'l-xb']); // the a-c link is between two reached nodes
    expect(one.edges.find((edge) => edge.id === 'l-xb')).toMatchObject({ kind: 'derived-from', dashed: true });
    expect(one.edges.find((edge) => edge.id === 'l-ab')).toEqual({ id: 'l-ab', source: a!.id, target: b!.id, kind: 'wikilink' });
    expect(titles(fx.graph.local(b!.id, { depth: 2 }))).toEqual(['a', 'b', 'c', 'd', 'x']);
    const three = fx.graph.local(b!.id, { depth: 3 });
    expect(titles(three)).toEqual(['a', 'b', 'c', 'd', 'e', 'x']);
    expect(three.edges.map((edge) => edge.kind)).toContain('property');
    expect(titles(fx.graph.local(b!.id, { depth: 99 }))).toEqual(titles(three)); // clamped to 3
    expect(fx.graph.local(b!.id, { depth: 3 }).counts).toEqual({ nodes: 6, edges: 6, orphans: 0 });
  });

  it('carries tags, collections and the orphan flag, and a root with no links is an orphan of one node', () => {
    fx = openNotesFixture();
    const col = fx.collections.create({ name: 'Garden' }, owner);
    const a = item('a', { tags: ['Home'], collectionIds: [col.id] });
    const lone = item('lone');
    expect(fx.graph.local(lone.id)).toMatchObject({ nodes: [{ id: lone.id, orphan: true }], edges: [], counts: { nodes: 1, edges: 0, orphans: 1 } });
    const b = item('b');
    link(a.id, b.id, 'related');
    const node = fx.graph.local(a.id).nodes.find((n) => n.id === a.id);
    expect(node).toMatchObject({ title: 'a', type: 'note', tags: ['home'], collectionIds: [col.id], orphan: false });
  });

  it('never includes the trash, an unresolved wikilink or the vault, and refuses an unknown, trashed or vault id as not found', () => {
    fx = openNotesFixture();
    const a = item('a'); const live = item('live'); const gone = item('gone');
    link(a.id, live.id, 'related'); link(a.id, gone.id, 'related');
    fx.db.prepare("INSERT INTO links(id, from_item_id, target_text, kind, source, created_at) VALUES('dangling', ?, 'Nobody', 'wikilink', 'wikilink', ?)").run(a.id, STAMP);
    fx.items.trash(gone.id, owner);
    fx.db.prepare("INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES('vault-1', 'credential', 1, zeroblob(24), zeroblob(16), zeroblob(24), zeroblob(16), ?, ?)").run(STAMP, STAMP);
    const graph = fx.graph.local(a.id, { depth: 3 });
    expect(titles(graph)).toEqual(['a', 'live']);
    expect(graph.edges).toHaveLength(1);
    expect(fail(() => fx.graph.local(gone.id)).code).toBe('not-found');
    expect(fail(() => fx.graph.local('vault-1')).code).toBe('not-found');
    expect(fail(() => fx.graph.local('nope')).code).toBe('not-found');
    const everything = JSON.stringify(fx.graph.global({ showOrphans: true }));
    expect(everything).not.toContain('vault-1');
  });

  it('stops adding nodes at 5,000 and says so', () => {
    fx = openNotesFixture();
    const hub = item('hub');
    const leaves = bulkItems(5100, 'leaf');
    fx.db.exec('BEGIN');
    const insert = fx.db.prepare("INSERT INTO links(id, from_item_id, to_item_id, kind, source, created_at) VALUES(?, ?, ?, 'related', 'manual', ?)");
    leaves.forEach((leaf, i) => insert.run(`star-${i}`, hub.id, leaf, STAMP));
    fx.db.exec('COMMIT');
    const graph = fx.graph.local(hub.id);
    expect(graph.nodes).toHaveLength(5000);
    expect(graph.truncated).toBe(true);
    expect(graph.edges.length).toBeLessThanOrEqual(4999);
  });
});

describe('global graph', () => {
  function seed() {
    fx = openNotesFixture();
    const c1 = fx.collections.create({ name: 'One' }, owner); const c2 = fx.collections.create({ name: 'Two' }, owner);
    const a = item('Garden plan', { tags: ['Home', 'garden'], collectionIds: [c1.id] });
    const b = item('Buy seeds', { type: 'task', tags: ['home'], collectionIds: [c2.id] });
    const c = item('Alice', { type: 'person', collectionIds: [c1.id, c2.id] });
    const d = item('Lonely');
    const e = item('Tool shed', { type: 'note', tags: ['garden'] });
    link(a.id, b.id, 'wikilink'); link(b.id, c.id, 'related'); link(a.id, c.id, 'property'); link(e.id, a.id, 'source');
    fx.db.prepare('UPDATE items SET updated_at = ? WHERE id = ?').run('2026-03-01T00:00:00.000Z', a.id);
    fx.db.prepare('UPDATE items SET updated_at = ? WHERE id = ?').run('2026-06-10T00:00:00.000Z', b.id);
    fx.db.prepare('UPDATE items SET updated_at = ? WHERE id = ?').run('2026-06-30T23:59:59.000Z', c.id);
    fx.db.prepare('UPDATE items SET updated_at = ? WHERE id = ?').run('2026-09-01T00:00:00.000Z', d.id);
    return { c1, c2, a, b, c, d, e };
  }

  it('hides orphans by default and shows them on request, with the counts of the matching graph', () => {
    const s = seed();
    const shown = fx.graph.global();
    expect(titles(shown)).toEqual(['Alice', 'Buy seeds', 'Garden plan', 'Tool shed']);
    expect(shown.counts).toEqual({ nodes: 4, edges: 4, orphans: 0 });
    const all = fx.graph.global({ showOrphans: true });
    expect(titles(all)).toEqual(['Alice', 'Buy seeds', 'Garden plan', 'Lonely', 'Tool shed']);
    expect(all.counts).toEqual({ nodes: 5, edges: 4, orphans: 1 });
    expect(all.nodes.find((n) => n.id === s.d.id)?.orphan).toBe(true);
    expect(all.aggregated).toBe(false);
    expect(all.layoutCacheKey).toMatch(/^[0-9a-f]{16}$/);
  });

  it('answers every filter exactly as the portable filterGraph does over the whole graph', () => {
    const s = seed();
    const whole = fx.graph.global({ showOrphans: true });
    const full: Graph = { nodes: whole.nodes, edges: whole.edges };
    const queries = [
      { types: ['task', 'person'] }, { tags: ['HOME'] }, { tags: ['garden'] }, { collectionIds: [s.c2.id] }, { collectionIds: [s.c1.id, s.c2.id] },
      { from: '2026-06-10', to: '2026-06-30' }, { from: '2026-06-10T00:00:00.001Z' }, { to: '2026-03-01' }, { q: '  SEEDS ' }, { q: 'garden', types: ['note'] }, { types: ['task'], q: 'garden' }, {},
    ];
    for (const q of queries) {
      for (const showOrphans of [true, false]) {
        const got = fx.graph.global({ ...q, showOrphans });
        const expected = filterGraph(full, { ...q, showOrphans });
        expect(got.nodes.map((n) => n.id).sort(), JSON.stringify({ q, showOrphans })).toEqual(expected.nodes.map((n) => n.id).sort());
        expect(got.edges.map((edge) => edge.id).sort(), JSON.stringify({ q, showOrphans })).toEqual(expected.edges.map((edge) => edge.id).sort());
      }
    }
    expect(fx.graph.global({ types: ['vault'], showOrphans: true }).nodes).toEqual([]);
    expect(fx.graph.global({ tags: [','], showOrphans: true }).nodes).toEqual([]);
  });

  it('keeps the orphan rule independent of the other filters and skips trashed items and the links to them', () => {
    const s = seed();
    // `d` has no link anywhere; `e` is linked only to `a`: filtering to tool-shed-only items must not turn `e` into an orphan.
    expect(titles(fx.graph.global({ q: 'shed' }))).toEqual(['Tool shed']);
    fx.items.trash(s.a.id, owner);
    const after = fx.graph.global();
    expect(titles(after)).toEqual(['Alice', 'Buy seeds']);
    expect(after.edges).toHaveLength(1);
    expect(titles(fx.graph.global({ showOrphans: true }))).toEqual(['Alice', 'Buy seeds', 'Lonely', 'Tool shed']);
  });

  it('has a stable layout cache key for an unchanged graph and a new one when an item or a link changes', () => {
    seed();
    const first = fx.graph.global().layoutCacheKey;
    expect(fx.graph.global().layoutCacheKey).toBe(first);
    expect(fx.graph.global({ showOrphans: true }).layoutCacheKey).not.toBe(first);
    link(item('x').id, item('y').id, 'related');
    expect(fx.graph.global().layoutCacheKey).not.toBe(first);
    expect(GRAPH_LAYOUT_SEED).toBe(1);
  });

  it('aggregates over the cap into one cluster per collection, re-expands one at a time and refuses what does not fit', () => {
    fx = openNotesFixture();
    const cols = ['Big', 'Medium', 'Small'].map((name) => fx.collections.create({ name }, owner));
    const big = bulkItems(3200, 'big', cols[0]!.id);
    const medium = bulkItems(1800, 'med', cols[1]!.id);
    const small = bulkItems(200, 'sml', cols[2]!.id);
    const unfiled = bulkItems(100, 'unf');
    const everyone = [...big, ...medium, ...small, ...unfiled];
    fx.db.exec('BEGIN');
    const insert = fx.db.prepare("INSERT INTO links(id, from_item_id, to_item_id, kind, source, created_at) VALUES(?, ?, ?, 'related', 'manual', ?)");
    for (let i = 0; i < everyone.length; i++) insert.run(`ring-${i}`, everyone[i], everyone[(i * 7 + 1) % everyone.length], STAMP);
    fx.db.exec('COMMIT');
    const graph = fx.graph.global({ showOrphans: true });
    expect(graph.counts.nodes).toBe(5300);
    expect(graph.aggregated).toBe(true);
    expect(graph.nodes).toHaveLength(4);
    expect(graph.nodes.every((node) => node.type === 'cluster')).toBe(true);
    expect(graph.nodes.reduce((sum, node) => sum + (node.cluster?.memberCount ?? 0), 0)).toBe(5300);
    expect(graph.clusters.map((cluster) => [cluster.title, cluster.memberCount])).toEqual([['Big', 3200], ['Medium', 1800], ['Small', 200], ['Unfiled', 100]]);
    expect(graph.edges.length).toBeLessThanOrEqual(6);
    expect(new Set(graph.edges.map((edge) => edge.id)).size).toBe(graph.edges.length);
    expect(graph.edges.reduce((sum, edge) => sum + (edge.weight ?? 1), 0)).toBeLessThanOrEqual(5300);
    // Expanding the medium collection shows its items; the big one on top of it would pass 5,000 nodes.
    const expanded = fx.graph.global({ showOrphans: true, expand: [cols[1]!.id] });
    expect(expanded.nodes).toHaveLength(3 + 1800);
    expect(expanded.refusedExpansions).toEqual([]);
    const both = fx.graph.global({ showOrphans: true, expand: [cols[1]!.id, cols[0]!.id] });
    expect(both.refusedExpansions).toEqual([cols[0]!.id]);
    expect(both.nodes.length).toBeLessThanOrEqual(5000);
    expect(both.edges.length).toBeLessThanOrEqual(20000);
    // A different expansion is a different graph with a different cache key.
    expect(both.layoutCacheKey).not.toBe(graph.layoutCacheKey);
  });
});

describe('reads', () => {
  it('write no change-feed row, tombstone, revision or audit row', () => {
    fx = openNotesFixture();
    const a = item('a'); const b = item('b');
    link(a.id, b.id, 'related');
    const before = [count('change_feed'), count('tombstones'), count('audit_outbox'), count('items'), count('links')];
    fx.graph.local(a.id, { depth: 3 });
    fx.graph.global({ showOrphans: true });
    expect([count('change_feed'), count('tombstones'), count('audit_outbox'), count('items'), count('links')]).toEqual(before);
  });
});
