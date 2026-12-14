import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openNotesFixture } from '../notes-fixture.js';

/**
 * The Hub graph budget (32-SS5, Milestone 1020, PD-251): over 50,000 items, 150,000 links, 60 collections and tags, the global graph (aggregated by collection, because it is far over the cap) has a p95 target
 * of 1.5 s on the Node test host. The timings are LOGGED; the assertions are deliberately generous (6 s) so a loaded CI machine never flakes while a regression to a per-item or per-link statement still fails.
 * The local graph (depth 3 around the busiest item) and a filtered global graph under the cap are timed and logged too.
 */
const ITEMS = 50_000;
const LINKS = 150_000;
const RUNS = 9;
const STAMP = '2026-06-15T12:00:00.000Z';
let fx: ReturnType<typeof openNotesFixture>;
let hubId: string;
const owner = { kind: 'owner', id: 'owner-1' } as const;

const p95 = (samples: number[]): number => [...samples].sort((a, b) => a - b)[Math.min(samples.length - 1, Math.ceil(samples.length * 0.95) - 1)] as number;
const time = (fn: () => unknown): number => { const start = performance.now(); fn(); return performance.now() - start; };
const id = (i: number): string => `budget-${String(i).padStart(6, '0')}`;

beforeAll(() => {
  fx = openNotesFixture();
  const collections = Array.from({ length: 60 }, (_, i) => fx.collections.create({ name: `Collection ${i}` }, owner).id);
  const tagIds: string[] = [];
  for (let i = 0; i < 40; i++) { fx.tags.ensure(`tag${i}`, owner); }
  for (const row of fx.db.prepare('SELECT id FROM tags ORDER BY name').all() as unknown as Array<{ id: string }>) tagIds.push(row.id);
  const started = performance.now();
  fx.db.exec('BEGIN');
  const item = fx.db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES(?, ?, ?, ?, ?)");
  const member = fx.db.prepare('INSERT INTO collection_members(item_id, collection_id, added_at) VALUES(?, ?, ?)');
  const tagged = fx.db.prepare('INSERT INTO item_tags(item_id, tag_id, added_at) VALUES(?, ?, ?)');
  const types = ['note', 'note', 'note', 'task', 'bookmark', 'person'];
  for (let i = 0; i < ITEMS; i++) {
    item.run(id(i), types[i % types.length], `Item ${i}`, STAMP, STAMP);
    if (i % 10 !== 0) member.run(id(i), collections[(i + (i >> 5) * 7) % 60], STAMP);
    if (i % 4 === 0) tagged.run(id(i), tagIds[i % 40], STAMP);
  }
  const link = fx.db.prepare("INSERT INTO links(id, from_item_id, to_item_id, kind, source, created_at) VALUES(?, ?, ?, 'related', 'manual', ?)");
  const kinds = ['wikilink', 'related', 'source', 'property'];
  const wiki = fx.db.prepare("INSERT INTO links(id, from_item_id, to_item_id, target_text, kind, source, created_at) VALUES(?, ?, ?, 'x', 'wikilink', 'wikilink', ?)");
  for (let e = 0; e < LINKS; e++) {
    const from = (e * 7919) % ITEMS;
    // A hub-heavy shape: a third of the links point at the first 500 items.
    const to = e % 3 === 0 ? (e * 31) % 500 : (from + 1 + ((e * 104729) % 4000)) % ITEMS;
    if (from === to) continue;
    if (kinds[e % 4] === 'wikilink') wiki.run(`l-${e}`, id(from), id(to), STAMP); else link.run(`l-${e}`, id(from), id(to), STAMP);
  }
  fx.db.exec('COMMIT');
  hubId = id(0);
  console.log(`[graph-budget] seeded ${ITEMS} items, ${LINKS} links, 60 collections in ${Math.round(performance.now() - started)} ms`);
}, 600_000);

afterAll(() => fx?.close());

describe('graph budget over 50,000 items', { timeout: 600_000 }, () => {
  it('serves the aggregated global graph with a p95 well inside the budget', () => {
    const samples: number[] = [];
    let last!: ReturnType<typeof fx.graph.global>;
    for (let i = 0; i < RUNS; i++) samples.push(time(() => { last = fx.graph.global(); }));
    expect(last.aggregated).toBe(true);
    expect(last.nodes.length).toBeLessThanOrEqual(5000);
    expect(last.edges.length).toBeLessThanOrEqual(20000);
    expect(last.counts.nodes).toBeGreaterThan(40_000);
    console.log(`[graph-budget] global graph, orphans hidden, aggregated to ${last.nodes.length} nodes / ${last.edges.length} edges from ${last.counts.nodes} / ${last.counts.edges}: p95 ${p95(samples).toFixed(0)} ms, median ${[...samples].sort((a, b) => a - b)[RUNS >> 1]!.toFixed(0)} ms (target 1500)`);
    expect(p95(samples)).toBeLessThan(6000);
  });

  it('serves the global graph with orphans shown and one collection expanded', () => {
    const first = fx.graph.global({ showOrphans: true });
    const key = first.clusters.find((cluster) => cluster.key !== 'unfiled')!.key;
    const samples: number[] = [];
    let last!: ReturnType<typeof fx.graph.global>;
    for (let i = 0; i < RUNS; i++) samples.push(time(() => { last = fx.graph.global({ showOrphans: true, expand: [key] }); }));
    expect(last.nodes.length).toBeGreaterThan(first.nodes.length);
    expect(last.nodes.length).toBeLessThanOrEqual(5000);
    console.log(`[graph-budget] global graph with orphans and one collection expanded (${last.nodes.length} nodes): p95 ${p95(samples).toFixed(0)} ms`);
    expect(p95(samples)).toBeLessThan(6000);
  });

  it('serves a filtered global graph that fits under the cap', () => {
    const samples: number[] = [];
    let last!: ReturnType<typeof fx.graph.global>;
    for (let i = 0; i < RUNS; i++) samples.push(time(() => { last = fx.graph.global({ types: ['person'], tags: ['tag0', 'tag4', 'tag8'], showOrphans: true }); }));
    console.log(`[graph-budget] filtered global graph (${last.nodes.length} nodes, ${last.edges.length} edges, aggregated ${last.aggregated}): p95 ${p95(samples).toFixed(0)} ms`);
    expect(p95(samples)).toBeLessThan(6000);
  });

  it('serves the local graph of a hub at depth 3 within the 5,000-node cap', () => {
    const samples: number[] = [];
    let last!: ReturnType<typeof fx.graph.local>;
    for (let i = 0; i < RUNS; i++) samples.push(time(() => { last = fx.graph.local(hubId, { depth: 3 }); }));
    expect(last.nodes.length).toBeLessThanOrEqual(5000);
    console.log(`[graph-budget] local graph depth 3 around the first item: ${last.nodes.length} nodes, ${last.edges.length} edges, truncated ${last.truncated}: p95 ${p95(samples).toFixed(0)} ms`);
    expect(p95(samples)).toBeLessThan(6000);
  });
});
