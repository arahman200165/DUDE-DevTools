import { afterEach, describe, expect, it } from 'vitest';
import { SaveSphereError } from '../../context.js';
import { openStoreHarness, realLibraryLoads, REAL_LIBRARY_SKIP_NOTE, seededVectors } from '../vectors/vectors-fixture.js';
import { openHybridFixture, near, queryEmbedder } from './hybrid-fixture.js';
import type { HybridFixture } from './hybrid-fixture.js';
import { passageExcerpt } from './hybrid-search.js';

/**
 * Milestone 1029 (PD-255, PD-264): the hybrid search over a real `savesphere.db`, the pinned sqlite-vec library and crafted vectors. A query vector `Q` is placed first; each item's passage vector is `Q` plus a
 * controlled amount of noise, so "nearer" is exactly what the spec says it is, and there is no model.
 */
const suite = realLibraryLoads ? describe : describe.skip;
if (!realLibraryLoads) console.warn(REAL_LIBRARY_SKIP_NOTE);

const [Q, FAR1] = seededVectors(2, 384, 11) as [Float32Array, Float32Array];
const QUERY = 'sourdough';

let fx: HybridFixture | undefined;
afterEach(() => { fx?.close(); fx = undefined; });
const open = (options: Parameters<typeof openHybridFixture>[0] = {}): HybridFixture => (fx = openHybridFixture({ embedder: queryEmbedder({ [QUERY]: Q }), ...options }));
const ids = (page: { results: Array<{ item: { id: string } }> }): string[] => page.results.map((r) => r.item.id);

function seedBread(f: HybridFixture): void {
  // A: the keyword hit (the word is in the text) and near the query. B: only the meaning (no shared word), nearer than C. C: unrelated.
  f.addItem('item-a', { title: 'Starter log', blocks: [{ blockId: 'a1', text: 'Fed the sourdough starter with flour and water this morning.', vector: near(Q, 0.05, 1) }] });
  f.addItem('item-b', { title: 'Baking notes', blocks: [{ blockId: 'b1', text: 'The loaf rose well, the crumb is open and the crust crackles.', vector: near(Q, 0.4, 2) }] });
  f.addItem('item-c', { title: 'Taxes', blocks: [{ blockId: 'c1', text: 'Invoice deductions for the quarter.', vector: FAR1 }] });
}

suite('hybrid search', () => {
  it('finds a semantic hit that the keyword search misses: it appears in hybrid and semantic mode and not in keyword mode', async () => {
    const f = open();
    seedBread(f);
    const keyword = await f.hybrid.search({ q: QUERY, mode: 'fts' });
    expect(ids(keyword)).toEqual(['item-a']);
    const hybrid = await f.hybrid.search({ q: QUERY, mode: 'hybrid' });
    expect(hybrid.header.mode).toBe('hybrid');
    expect(hybrid.header.degraded).toBeNull();
    expect(ids(hybrid)).toContain('item-b');
    // A was found by BOTH legs, so it ranks first; B only by meaning.
    expect(ids(hybrid)[0]).toBe('item-a');
    expect(hybrid.results.find((r) => r.item.id === 'item-a')!.matchedBy).toBe('both');
    expect(hybrid.results.find((r) => r.item.id === 'item-b')!.matchedBy).toBe('vector');
    const semantic = await f.hybrid.search({ q: QUERY, mode: 'semantic' });
    expect(semantic.header.mode).toBe('semantic');
    expect(ids(semantic).slice(0, 2)).toEqual(['item-a', 'item-b']);
    expect(semantic.header.ftsHits).toBe(0);
  });

  it('lists nothing for a word nobody wrote (the relevance floor), instead of the nearest passages', async () => {
    const f = open({ embedder: queryEmbedder({}, seededVectors(1, 384, 4321)[0]) });
    seedBread(f);
    const page = await f.hybrid.search({ q: 'zzyzx' });
    expect(page.header).toMatchObject({ mode: 'hybrid', degraded: null, vectorHits: 0 });
    expect(page.results).toEqual([]);
  });

  it('pages past the first hundred results without repeating one', async () => {
    const f = open();
    for (let i = 0; i < 130; i += 1) f.addItem(`d${String(i).padStart(3, '0')}`, { title: `D${i}`, blocks: [{ blockId: 'b', text: `deep passage ${i}`, vector: near(Q, 0.1 + i * 0.001, 500 + i) }] });
    const seen: string[] = [];
    for (let offset: number | null = 0; offset !== null; ) {
      const page: Awaited<ReturnType<HybridFixture['hybrid']['search']>> = await f.hybrid.search({ q: QUERY, mode: 'semantic', limit: 50, offset });
      seen.push(...ids(page));
      offset = page.nextOffset;
    }
    expect(seen).toHaveLength(130);
    expect(new Set(seen).size).toBe(130);
  });

  it('keeps the highlighted snippet of the existing builder for a keyword hit, and a plain excerpt (no highlight ranges) for a vector-only hit', async () => {
    const f = open();
    seedBread(f);
    const page = await f.hybrid.search({ q: QUERY });
    const a = page.results.find((r) => r.item.id === 'item-a')!;
    expect(a.snippet!.ranges.length).toBeGreaterThan(0);
    expect(a.snippet!.text.slice(a.snippet!.ranges[0]!.start, a.snippet!.ranges[0]!.end).toLowerCase()).toContain('sourdough');
    const b = page.results.find((r) => r.item.id === 'item-b')!;
    expect(b.snippet).toEqual({ blockId: 'b1', kind: 'paragraph', text: 'The loaf rose well, the crumb is open and the crust crackles.', ranges: [] });
    expect(b.titleRanges).toEqual([]);
    // The score is the negated fused score: lower is better and a match is negative.
    expect(a.score).toBeLessThan(b.score);
    expect(b.score).toBeLessThan(0);
  });

  it('keeps one result per item with its BEST passage and kind', async () => {
    const f = open();
    f.addItem('item-m', { title: 'Many', blocks: [
      { blockId: 'm1', text: 'unrelated heading words', kind: 'heading', vector: FAR1 },
      { blockId: 'm2', text: 'the best matching passage lives here', kind: 'code', vector: near(Q, 0.05, 3) },
      { blockId: 'm3', text: 'another middling passage', vector: near(Q, 0.5, 4) },
    ] });
    const page = await f.hybrid.search({ q: QUERY, mode: 'semantic' });
    expect(ids(page)).toEqual(['item-m']);
    expect(page.results[0]!.snippet).toMatchObject({ blockId: 'm2', kind: 'code' });
  });

  it('NEVER returns the vault, even when its vector is in vectors.db and is the nearest of all', async () => {
    const f = open();
    seedBread(f);
    f.vault.vault.create(f.vault.caller());
    const secret = f.vault.vault.createItem({ kind: 'owner', id: 'owner-1' }, { type: 'secure-note', title: 'Wifi codes', fields: { body: 'router password tulip' } });
    f.store.upsert([{ itemId: secret.id, blockId: 'v1', seq: 0, chunk: 0, kind: 'paragraph', contentHash: 'x', vector: Q }]);
    expect(f.store.knn(Q, 1)[0]!.itemId).toBe(secret.id);
    for (const mode of ['hybrid', 'semantic'] as const) {
      const page = await f.hybrid.search({ q: QUERY, mode, limit: 50 });
      expect(ids(page)).not.toContain(secret.id);
      expect(JSON.stringify(page)).not.toContain('Wifi codes');
    }
    expect(f.notes.search.allowedItemIds({ q: 'x' }, [secret.id, 'item-a']).has(secret.id)).toBe(false);
  });

  it('drops a trashed item (unless the trash is what was asked for) and an item the filters exclude', async () => {
    const f = open();
    seedBread(f);
    f.addItem('item-t', { title: 'Trashed', trashed: true, blocks: [{ blockId: 't1', text: 'sourdough crumb', vector: near(Q, 0.01, 5) }] });
    f.addItem('item-f', { title: 'A file', type: 'file', tags: ['baking'], blocks: [{ blockId: 'f1', text: 'bread scan', vector: near(Q, 0.02, 6) }] });
    const all = await f.hybrid.search({ q: QUERY, mode: 'semantic', limit: 50 });
    expect(ids(all)).not.toContain('item-t');
    expect(ids(all)).toContain('item-f');
    // A type filter drops the nearer file; the notes remain.
    expect(ids(await f.hybrid.search({ q: QUERY, mode: 'semantic', type: 'note', limit: 50 }))).not.toContain('item-f');
    // A tag filter keeps only the tagged item.
    expect(ids(await f.hybrid.search({ q: QUERY, mode: 'semantic', tag: 'Baking' }))).toEqual(['item-f']);
    // The trash view returns the trashed item and nothing else.
    expect(ids(await f.hybrid.search({ q: QUERY, mode: 'semantic', trashed: true }))).toEqual(['item-t']);
    // A date range that excludes everything leaves nothing.
    expect(ids(await f.hybrid.search({ q: QUERY, mode: 'semantic', from: '2030-01-01T00:00:00Z' }))).toEqual([]);
    // A collection filter.
    const folder = f.notes.collections.create({ name: 'Bread' }, { kind: 'owner', id: 'owner-1' });
    f.db.prepare('INSERT INTO collection_members(item_id, collection_id, added_at) VALUES(?, ?, ?)').run('item-b', folder.id, '2026-12-01T00:00:00.000Z');
    expect(ids(await f.hybrid.search({ q: QUERY, mode: 'semantic', collectionId: folder.id }))).toEqual(['item-b']);
  });

  it('with a narrowing filter, looks past the nearest passages of other items (the filter runs after the scan)', async () => {
    const f = open({ deps: { tuning: { k: 3, kFiltered: 60 } } });
    for (let i = 0; i < 20; i += 1) f.addItem(`near-${i}`, { title: `Near ${i}`, blocks: [{ blockId: 'n', text: `nearby passage ${i}`, vector: near(Q, 0.02 + i * 0.001, 100 + i) }] });
    f.addItem('wanted', { title: 'Wanted', type: 'file', blocks: [{ blockId: 'w', text: 'the file we want', vector: near(Q, 0.9, 7) }] });
    expect(ids(await f.hybrid.search({ q: QUERY, mode: 'semantic' }))).toHaveLength(3);
    expect(ids(await f.hybrid.search({ q: QUERY, mode: 'semantic', type: 'file' }))).toEqual(['wanted']);
  });

  it('never returns a block the caller could not read: a vector of a deleted block, an edited block or a block that never existed is dropped', async () => {
    const f = open();
    seedBread(f);
    f.addItem('item-stale', { title: 'Stale', blocks: [{ blockId: 's1', text: 'the original text', vector: near(Q, 0.01, 8) }, { blockId: 's2', text: 'a block that will go', vector: near(Q, 0.02, 9) }] });
    f.addItem('item-ghost', { title: 'Ghost', blocks: [{ blockId: 'g1', text: 'present' }] });
    f.store.upsert([{ itemId: 'item-ghost', blockId: 'gone', seq: 0, chunk: 0, kind: 'paragraph', contentHash: 'h', vector: near(Q, 0.005, 10) }]);
    // The block was edited after it was embedded (its hash moved) and another block was removed.
    f.db.prepare("UPDATE doc_blocks SET text = 'the edited text', hash = 'new-hash' WHERE item_id = 'item-stale' AND block_id = 's1'").run();
    f.db.prepare("DELETE FROM doc_blocks WHERE item_id = 'item-stale' AND block_id = 's2'").run();
    const page = await f.hybrid.search({ q: QUERY, mode: 'semantic', limit: 50 });
    expect(ids(page)).not.toContain('item-stale');
    expect(ids(page)).not.toContain('item-ghost');
    expect(ids(page)).toContain('item-a');
    // An item deleted outright (its vector remains in vectors.db) is dropped too.
    f.addItem('item-gone', { title: 'Gone', blocks: [{ blockId: 'x', text: 'doomed', vector: near(Q, 0.003, 12) }] });
    f.db.prepare("DELETE FROM items WHERE id = 'item-gone'").run();
    expect(ids(await f.hybrid.search({ q: QUERY, mode: 'semantic', limit: 50 }))).not.toContain('item-gone');
  });

  it('promotes an item linked from a top hit by the bounded link boost, and not one linked from a lower hit', async () => {
    const f = open();
    for (let i = 1; i <= 8; i += 1) f.addItem(`r${i}`, { title: `R${i}`, blocks: [{ blockId: 'b', text: `passage number ${i}`, vector: near(Q, 0.1 * i, 200 + i) }] });
    const plain = await f.hybrid.search({ q: QUERY, mode: 'semantic', limit: 50 });
    expect(ids(plain)).toEqual(['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8']);
    f.link('r1', 'r7'); // from the top hit: r7 is promoted
    f.link('r7', 'r8'); // from a lower hit: r8 earns nothing
    const boosted = await f.hybrid.search({ q: QUERY, mode: 'semantic', limit: 50 });
    expect(ids(boosted)).toEqual(['r1', 'r2', 'r3', 'r7', 'r4', 'r5', 'r6', 'r8']);
    // The boost is at most 5 percent of the item's own RRF score: r7's fused score is 1.05 / 67.
    expect(-boosted.results[3]!.score).toBeCloseTo(1.05 / 67, 10);
    // A trashed link partner is not boosted (the trash is excluded from the link read).
    f.db.prepare("UPDATE items SET trashed_at = '2026-12-01T00:00:00.000Z' WHERE id = 'r1'").run();
    const afterTrash = await f.hybrid.search({ q: QUERY, mode: 'semantic', limit: 50 });
    expect(afterTrash.results.every((r) => r.item.id !== 'r1')).toBe(true);
    expect(ids(afterTrash)).toEqual(['r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8']);
  });

  it('carries the result header: mode, degraded, the hit counts of each leg, the coverage and the timings', async () => {
    const f = open({ deps: { tuning: { statusTtlMs: 0 } } });
    seedBread(f);
    const page = await f.hybrid.search({ q: QUERY });
    expect(page.header.mode).toBe('hybrid');
    expect(page.header.degraded).toBeNull();
    expect(page.header.ftsHits).toBe(1);
    expect(page.header.vectorHits).toBe(2); // C is unrelated: under the relevance floor
    expect(page.header.vectorCoverage).toBe(1);
    const t = page.header.timingMs;
    for (const value of Object.values(t)) expect(value).toBeGreaterThanOrEqual(0);
    expect(t.total).toBeGreaterThanOrEqual(t.fts);
    expect(Object.keys(t).sort()).toEqual(['embed', 'fts', 'total', 'vector']);
    // Partial coverage: one passage has no vector yet.
    f.addItem('item-d', { title: 'Late', blocks: [{ blockId: 'd1', text: 'not embedded yet' }] });
    const later = await f.hybrid.search({ q: QUERY });
    expect(later.header.vectorCoverage).toBeCloseTo(3 / 4, 5);
  });

  it('pages over the fused pool and is deterministic', async () => {
    const f = open();
    for (let i = 1; i <= 8; i += 1) f.addItem(`p${i}`, { title: `P${i}`, blocks: [{ blockId: 'b', text: `passage ${i}`, vector: near(Q, 0.1 * i, 300 + i) }] });
    const first = await f.hybrid.search({ q: QUERY, mode: 'semantic', limit: 3 });
    expect(ids(first)).toEqual(['p1', 'p2', 'p3']);
    expect(first.nextOffset).toBe(3);
    const second = await f.hybrid.search({ q: QUERY, mode: 'semantic', limit: 3, offset: 3 });
    expect(ids(second)).toEqual(['p4', 'p5', 'p6']);
    const last = await f.hybrid.search({ q: QUERY, mode: 'semantic', limit: 3, offset: 6 });
    expect(ids(last)).toEqual(['p7', 'p8']);
    expect(last.nextOffset).toBeNull();
  });

  it('refuses bad input like the keyword search does, in every mode', async () => {
    const f = open();
    seedBread(f);
    for (const mode of ['hybrid', 'semantic', 'fts'] as const) {
      await expect(f.hybrid.search({ q: 'x'.repeat(257), mode })).rejects.toBeInstanceOf(SaveSphereError);
      await expect(f.hybrid.search({ q: 'x', mode, offset: 501 })).rejects.toMatchObject({ code: 'invalid' });
      await expect(f.hybrid.search({ q: 'x', mode, from: 'not a date' })).rejects.toMatchObject({ code: 'invalid' });
    }
    expect(await f.hybrid.search({ q: '   ' })).toMatchObject({ results: [], nextOffset: null });
  });

  it('remembers an embedded query, so the same search embeds nothing twice', async () => {
    const embedder = queryEmbedder({ [QUERY]: Q });
    const f = open({ embedder });
    seedBread(f);
    await f.hybrid.search({ q: QUERY });
    await f.hybrid.search({ q: ` ${QUERY} ` });
    await f.hybrid.search({ q: QUERY, mode: 'semantic' });
    expect(embedder.calls).toEqual([QUERY]);
  });

  it('puts the model\'s retrieval instruction in front of the query by default', async () => {
    const embedder = queryEmbedder({});
    const f = open({ embedder, deps: { queryPrefix: 'Represent this sentence for searching relevant passages: ' } });
    seedBread(f);
    await f.hybrid.search({ q: QUERY });
    expect(embedder.calls).toEqual([`Represent this sentence for searching relevant passages: ${QUERY}`]);
  });
});

suite('the keyword fallback and the mode parameter', () => {
  const same = async (f: HybridFixture, query: { q: string; limit?: number }): Promise<void> => {
    const plain = f.notes.search.search(query);
    const page = await f.hybrid.search(query);
    expect({ results: page.results, nextOffset: page.nextOffset }).toEqual(plain);
    expect(page.header.mode).toBe('fts');
  };

  it('keyword mode is the plain keyword search, reads nothing of the vector component and reports no degradation', async () => {
    const f = open();
    seedBread(f);
    const page = await f.hybrid.search({ q: QUERY, mode: 'fts' });
    expect({ results: page.results, nextOffset: page.nextOffset }).toEqual(f.notes.search.search({ q: QUERY }));
    expect(page.header).toMatchObject({ mode: 'fts', degraded: null, ftsHits: 1, vectorHits: 0, vectorCoverage: null });
    expect(page.results.every((r) => r.matchedBy === undefined)).toBe(true);
  });

  it('degrades to keyword results with "no-model" when the embedding engine is not ready', async () => {
    const f = open({ engine: () => 'missing' });
    seedBread(f);
    await same(f, { q: QUERY });
    expect((await f.hybrid.search({ q: QUERY })).header.degraded).toBe('no-model');
    expect((await f.hybrid.search({ q: QUERY, mode: 'semantic' })).header.degraded).toBe('no-model');
  });

  it('degrades with "vectors-unavailable" when the vector library cannot load', async () => {
    const harness = openStoreHarness({ loadLibrary: () => ({ available: false, reason: 'no library on this host' }) });
    const f = open({ harness, initStore: false });
    seedBreadKeywordOnly(f);
    await same(f, { q: QUERY });
    expect((await f.hybrid.search({ q: QUERY })).header.degraded).toBe('vectors-unavailable');
  });

  it('degrades with "vectors-empty", or "backfill-running" while the backfill is still filling an empty index', async () => {
    const f = open();
    f.addItem('item-a', { title: 'Starter log', blocks: [{ blockId: 'a1', text: 'Fed the sourdough starter.' }] });
    await same(f, { q: QUERY });
    expect((await f.hybrid.search({ q: QUERY })).header.degraded).toBe('vectors-empty');
    f.close();
    const g = open({ backfillRunning: true });
    g.addItem('item-a', { title: 'Starter log', blocks: [{ blockId: 'a1', text: 'Fed the sourdough starter.' }] });
    await same(g, { q: QUERY });
    expect((await g.hybrid.search({ q: QUERY })).header.degraded).toBe('backfill-running');
  });

  it('degrades with "query-embed-failed" when the query cannot be embedded, whether it throws or takes too long', async () => {
    const throwing = open({ embedder: { embed: async () => { throw new Error('model crashed'); } } });
    seedBread(throwing);
    await same(throwing, { q: QUERY });
    expect((await throwing.hybrid.search({ q: QUERY })).header.degraded).toBe('query-embed-failed');
    throwing.close();
    const slow = open({ embedder: { embed: () => new Promise(() => undefined) }, deps: { queryTimeoutMs: 30 } });
    seedBread(slow);
    const started = performance.now();
    const page = await slow.hybrid.search({ q: QUERY });
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(page.header).toMatchObject({ mode: 'fts', degraded: 'query-embed-failed' });
    expect(ids(page)).toEqual(['item-a']);
  });

  it('a vector store that fails mid-search also degrades to keyword results instead of throwing', async () => {
    const f = open();
    seedBread(f);
    f.store.knnBatch = async () => { throw new Error('boom'); };
    const page = await f.hybrid.search({ q: QUERY });
    expect(page.header).toMatchObject({ mode: 'fts', degraded: 'vectors-unavailable' });
    expect(ids(page)).toEqual(['item-a']);
  });

  it('omitting the mode on a Hub without a ready index behaves exactly as the keyword search did; with a ready index it is hybrid', async () => {
    const f = open({ engine: () => 'missing' });
    seedBread(f);
    const page = await f.hybrid.search({ q: QUERY, limit: 5 });
    expect({ results: page.results, nextOffset: page.nextOffset }).toEqual(f.notes.search.search({ q: QUERY, limit: 5 }));
    f.close();
    const ready = open();
    seedBread(ready);
    expect((await ready.hybrid.search({ q: QUERY })).header.mode).toBe('hybrid');
  });
});

suite('the vector leg\'s excerpt', () => {
  it('is whitespace-collapsed, cut at a word boundary and never splits a surrogate pair', () => {
    expect(passageExcerpt('  short   text\nwith\tgaps ')).toBe('short text with gaps');
    const long = `${'word '.repeat(80)}end`;
    const cut = passageExcerpt(long);
    expect(cut.endsWith('…')).toBe(true);
    expect(cut.length).toBeLessThanOrEqual(201);
    expect(cut.slice(0, -1).endsWith('word')).toBe(true);
    const emoji = passageExcerpt('x'.repeat(199) + '😀' + 'y'.repeat(50));
    expect(/[\ud800-\udbff]…$/.test(emoji)).toBe(false);
  });
});

function seedBreadKeywordOnly(f: HybridFixture): void {
  f.addItem('item-a', { title: 'Starter log', blocks: [{ blockId: 'a1', text: 'Fed the sourdough starter with flour and water this morning.' }] });
}
