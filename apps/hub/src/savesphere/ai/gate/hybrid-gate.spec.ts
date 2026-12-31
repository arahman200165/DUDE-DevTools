import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { REAL_LIBRARY_SKIP_NOTE, TEST_MODEL, openStoreHarness, realLibraryLoads, seededVectors } from '../vectors/vectors-fixture.js';
import type { StoreHarness } from '../vectors/vectors-fixture.js';
import { openHybridFixture, near, queryEmbedder } from '../hybrid/hybrid-fixture.js';
import type { HybridFixture } from '../hybrid/hybrid-fixture.js';
import { LINK_BOOST_FRACTION, LINK_BOOST_TOP_N, RRF_K, applyLinkBoost, fuseRanks, topHitIds } from '../hybrid/rrf.js';
import type { SearchDegraded } from '../hybrid/hybrid-search.js';
import { randomBytes } from 'node:crypto';
import { uuidv7 } from '@dude-devtools/savesphere';
import { createNearDuplicateFinder } from '../organize/near-duplicates.js';

/**
 * The Track C hybrid-search gate (Milestone 1034, PD-255, PD-264, PD-265): complements `hybrid/hybrid-search.spec.ts` and `hybrid/rrf.spec.ts` with (1) seeded property checks of the fusion and the bounded link boost,
 * (2) the keyword fallback of every degraded reason in every mode, over a corpus that holds a vault item and a trash item, (3) the vault-leak half of PD-264 for the NEW search paths: vault, trashed and unreadable
 * items are never returned (and never named in the response) even when their vectors sit in `vectors.db` as the NEAREST hits on purpose, and (4) the result header and `matchedBy` correctness. The 50,000-item benchmark
 * is `hybrid/hybrid-search.perf.spec.ts`; the last test only proves the perf project still includes it.
 */
const suite = realLibraryLoads ? describe : describe.skip;
if (!realLibraryLoads) console.warn(REAL_LIBRARY_SKIP_NOTE);
const ROOT = path.resolve(__dirname, '../../../../../..');

const [Q, FAR] = seededVectors(2, 384, 21) as [Float32Array, Float32Array];
const QUERY = 'sourdough';
const VAULT_SENTINEL = 'VAULTSENTINEL-80211';
const TRASH_SENTINEL = 'TRASHSENTINEL-90210';

// ---- seeded property checks (pure) --------------------------------------------------------------------------------------------------------------------------------
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const shuffle = <T>(items: T[], r: () => number): T[] => { const out = [...items]; for (let i = out.length - 1; i > 0; i -= 1) { const j = Math.floor(r() * (i + 1)); [out[i], out[j]] = [out[j] as T, out[i] as T]; } return out; };

describe('fusion and the link boost, property checks over 400 seeded cases', () => {
  const cases = Array.from({ length: 400 }, (_, i) => {
    const r = rng(1000 + i);
    const universe = Array.from({ length: 5 + Math.floor(r() * 40) }, (_, n) => `i${n}`);
    const fts = shuffle(universe, r).slice(0, Math.floor(r() * universe.length));
    const vector = shuffle(universe, r).slice(0, Math.floor(r() * universe.length));
    const links = Array.from({ length: Math.floor(r() * 30) }, () => [universe[Math.floor(r() * universe.length)] as string, universe[Math.floor(r() * universe.length)] as string] as const);
    return { universe, fts, vector, links, r };
  });

  it('is deterministic, scores by the RRF formula and puts an item BOTH legs found above a one-leg item of the same rank', () => {
    for (const c of cases) {
      const fused = fuseRanks({ fts: c.fts, vector: c.vector });
      expect(fuseRanks({ fts: c.fts, vector: c.vector })).toEqual(fused);
      expect(new Set(fused.map((e) => e.id))).toEqual(new Set([...c.fts, ...c.vector]));
      for (const e of fused) {
        const expected = (e.ftsRank === null ? 0 : 1 / (RRF_K + e.ftsRank)) + (e.vectorRank === null ? 0 : 1 / (RRF_K + e.vectorRank));
        expect(e.rrf).toBeCloseTo(expected, 12);
        expect(e.boost).toBe(0);
      }
      for (let i = 1; i < fused.length; i += 1) expect(fused[i - 1]!.score).toBeGreaterThanOrEqual(fused[i]!.score);
    }
    const both = fuseRanks({ fts: ['x', 'y'], vector: ['x', 'z'] });
    expect(both[0]!.id).toBe('x');
    // The same rank in one leg only loses to the same rank in both.
    expect(fuseRanks({ fts: ['a', 'b'], vector: ['b', 'a'] })[0]!.rrf).toBeCloseTo(1 / 61 + 1 / 62, 12);
  });

  it('ignores the order the input lists are built in for ties: equal scores break by keyword rank, vector rank, then id', () => {
    const tied = fuseRanks({ fts: ['b', 'a'], vector: ['a', 'b'] });
    expect(tied.map((e) => e.id)).toEqual(['b', 'a']); // equal scores; the better keyword rank wins
    // One list each, identical rank: the id decides after the keyword rank (a has no keyword rank, so b with one wins first).
    expect(fuseRanks({ fts: ['m'], vector: ['a'] }).map((e) => e.id)).toEqual(['m', 'a']);
  });

  it('bounds the link boost: at most 5 percent of the item\'s own score, never a new item, nothing for an unlinked or lower-hit-linked item, and the pool is a permutation', () => {
    for (const c of cases) {
      const fused = fuseRanks({ fts: c.fts, vector: c.vector });
      const boosted = applyLinkBoost(fused, c.links);
      expect(boosted).toHaveLength(fused.length);
      expect(new Set(boosted.map((e) => e.id))).toEqual(new Set(fused.map((e) => e.id)));
      const top = new Set(topHitIds(fused, LINK_BOOST_TOP_N));
      const linkedToTop = new Set<string>();
      for (const [a, b] of c.links) { if (a !== b && top.has(a)) linkedToTop.add(b); if (a !== b && top.has(b)) linkedToTop.add(a); }
      for (const e of boosted) {
        expect(e.boost).toBeLessThanOrEqual(LINK_BOOST_FRACTION * e.rrf + 1e-15);
        expect(e.score).toBeCloseTo(e.rrf + e.boost, 12);
        if (!linkedToTop.has(e.id)) expect(e.boost).toBe(0);
      }
      expect(applyLinkBoost(fused, [])).toEqual(fused);
      expect(applyLinkBoost(fused, c.links)).toEqual(boosted); // deterministic, and `fused` was not mutated
      // A link to an item OUTSIDE the pool adds nothing.
      expect(applyLinkBoost(fused, [[topHitIds(fused)[0] ?? 'none', 'not-in-pool']]).map((e) => e.id)).toEqual(fused.map((e) => e.id));
    }
  });

  it('never lets the boost carry an item from rank 5 or lower to the top of a single list', () => {
    for (const c of cases) {
      const single = fuseRanks({ fts: c.vector, vector: [] });
      if (single.length < 6) continue;
      const everyLink = single.slice(1).map((e) => [single[0]!.id, e.id] as const); // the top hit links to EVERYTHING
      expect(applyLinkBoost(single, everyLink)[0]!.id).not.toBe(single[5]!.id);
    }
  });
});

// ---- the corpus -----------------------------------------------------------------------------------------------------------------------------------------------------
let fx: HybridFixture | undefined;
let extra: StoreHarness | undefined;
afterEach(() => { fx?.close(); fx = undefined; extra?.cleanup(); extra = undefined; });
const open = (options: Parameters<typeof openHybridFixture>[0] = {}): HybridFixture => (fx = openHybridFixture({ embedder: queryEmbedder({ [QUERY]: Q }), ...options }));
const ids = (page: { results: Array<{ item: { id: string } }> }): string[] => page.results.map((r) => r.item.id);
const OWNER = { kind: 'owner', id: 'owner-1' } as const;

/** A readable corpus, a trashed item and a vault item, ALL with the keyword in their text and the vector nearest to the query. Returns the vault id. */
function seedCorpus(f: HybridFixture): { vaultId: string } {
  f.addItem('item-a', { title: 'Starter log', blocks: [{ blockId: 'a1', text: 'Fed the sourdough starter with flour and water.', vector: near(Q, 0.05, 1) }] });
  f.addItem('item-b', { title: 'Baking notes', blocks: [{ blockId: 'b1', text: 'The loaf rose well and the crumb is open.', vector: near(Q, 0.4, 2) }] });
  f.addItem('item-c', { title: 'Taxes', blocks: [{ blockId: 'c1', text: 'Invoice deductions for the quarter.', vector: FAR }] });
  f.addItem('item-trash', { title: `Old ${TRASH_SENTINEL}`, trashed: true, blocks: [{ blockId: 't1', text: `sourdough ${TRASH_SENTINEL}`, vector: near(Q, 0.001, 3) }] });
  f.vault.vault.create(f.vault.caller());
  const secret = f.vault.vault.createItem(OWNER, { type: 'secure-note', title: `${VAULT_SENTINEL} sourdough`, fields: { body: `sourdough ${VAULT_SENTINEL}` } });
  f.store.upsert([{ itemId: secret.id, blockId: 'v1', seq: 0, chunk: 0, kind: 'paragraph', contentHash: 'v', vector: Q }]); // the single nearest vector of all
  return { vaultId: secret.id };
}

suite('a search never returns the vault, the trash or an unreadable block, in any mode or filter, even with their vectors present', () => {
  it('holds for every mode and filter combination, and no response names a sentinel or the vault id', async () => {
    const f = open();
    const { vaultId } = seedCorpus(f);
    expect(f.store.knn(Q, 1)[0]!.itemId).toBe(vaultId); // the planted vector really is the nearest hit
    const filters: Array<Record<string, unknown>> = [{}, { type: 'note' }, { tag: 'none' }, { from: '2000-01-01T00:00:00Z' }, { limit: 1 }, { limit: 50, offset: 0 }];
    for (const mode of ['hybrid', 'semantic', 'fts'] as const) {
      for (const filter of filters) {
        const page = await f.hybrid.search({ q: QUERY, mode, limit: 50, ...filter });
        const text = JSON.stringify(page);
        expect(ids(page), `${mode} ${JSON.stringify(filter)}`).not.toContain(vaultId);
        expect(ids(page)).not.toContain('item-trash');
        expect(text).not.toContain(VAULT_SENTINEL);
        expect(text).not.toContain(TRASH_SENTINEL);
        expect(text).not.toContain(vaultId);
      }
    }
    // The trash view returns the trashed ITEM only, never the vault.
    const trash = await f.hybrid.search({ q: QUERY, mode: 'hybrid', trashed: true });
    expect(ids(trash)).toEqual(['item-trash']);
    expect(JSON.stringify(trash)).not.toContain(VAULT_SENTINEL);
    // Positive control: the same query does find the readable items.
    expect(ids(await f.hybrid.search({ q: QUERY, mode: 'hybrid' }))).toEqual(expect.arrayContaining(['item-a', 'item-b']));
  });

  it('drops vectors of unreadable blocks: a deleted block, an edited block, a ghost block id, a deleted item, a block moved to another item', async () => {
    const f = open();
    seedCorpus(f);
    f.addItem('item-edit', { title: 'Edited', blocks: [{ blockId: 'e1', text: 'before the edit', vector: near(Q, 0.01, 4) }] });
    f.addItem('item-del', { title: 'Deleted block', blocks: [{ blockId: 'd1', text: 'will vanish', vector: near(Q, 0.01, 5) }] });
    f.addItem('item-ghost', { title: 'Ghost', blocks: [{ blockId: 'g1', text: 'present only' }] });
    f.addItem('item-gone', { title: 'Gone', blocks: [{ blockId: 'x1', text: 'doomed', vector: near(Q, 0.01, 6) }] });
    f.addItem('item-owner', { title: 'Owner of block', blocks: [{ blockId: 'o1', text: 'plain' }] });
    f.store.upsert([
      { itemId: 'item-ghost', blockId: 'no-such-block', seq: 0, chunk: 0, kind: 'paragraph', contentHash: 'h', vector: near(Q, 0.005, 7) },
      // A vector claiming item-owner but a block id that belongs to ANOTHER item: it must not borrow that item's text.
      { itemId: 'item-owner', blockId: 'a1', seq: 0, chunk: 0, kind: 'paragraph', contentHash: 'h', vector: near(Q, 0.004, 8) },
    ]);
    f.db.prepare("UPDATE doc_blocks SET text = 'after the edit', hash = 'moved-on' WHERE item_id = 'item-edit'").run();
    f.db.prepare("DELETE FROM doc_blocks WHERE item_id = 'item-del'").run();
    f.db.prepare("DELETE FROM items WHERE id = 'item-gone'").run();
    for (const mode of ['hybrid', 'semantic'] as const) {
      const page = await f.hybrid.search({ q: QUERY, mode, limit: 50 });
      for (const bad of ['item-edit', 'item-del', 'item-ghost', 'item-gone', 'item-owner']) expect(ids(page), `${mode} ${bad}`).not.toContain(bad);
      for (const hit of page.results) {
        // Every snippet block exists NOW, in the hit's own item, and its text is what the owner can read today.
        const row = f.db.prepare('SELECT text FROM doc_blocks WHERE item_id = ? AND block_id = ?').get(hit.item.id, hit.snippet?.blockId ?? '') as { text: string } | undefined;
        expect(row, `${hit.item.id} snippet block`).toBeDefined();
        expect(JSON.stringify(page)).not.toContain('before the edit');
      }
    }
  });

  it('near-duplicate suggestions read vectors too: a vault item or a trashed item with a vector next to the subject is never suggested', async () => {
    const f = open();
    const { vaultId } = seedCorpus(f);
    const subject = uuidv7(() => 1_700_000_000_000, (n) => randomBytes(n));
    const twin = uuidv7(() => 1_700_000_000_001, (n) => randomBytes(n));
    f.addItem(subject, { title: 'Subject', blocks: [{ blockId: 's1', text: 'subject text', vector: Q }] });
    f.addItem(twin, { title: 'Twin', blocks: [{ blockId: 'w1', text: 'twin text', vector: near(Q, 0.001, 9) }] });
    const finder = createNearDuplicateFinder({ db: f.db, store: f.store, tagsOf: () => [] });
    const ids2 = (await finder.find(subject)).duplicates.map((d) => d.itemId);
    expect(ids2).toContain(twin);
    expect(ids2).not.toContain(vaultId);
    expect(ids2).not.toContain('item-trash');
    expect(JSON.stringify(await finder.find(subject))).not.toContain(VAULT_SENTINEL);
    // A vault id asked about directly yields nothing (it has no items row to read).
    expect((await finder.find(vaultId)).duplicates).toEqual([]);
  });
});

suite('every degraded reason falls back to the plain keyword answer, in every mode, never throwing and never leaking', () => {
  const reasons: Array<{ reason: SearchDegraded; build: () => HybridFixture }> = [
    { reason: 'no-model', build: () => open({ engine: () => 'missing' }) },
    { reason: 'vectors-unavailable', build: () => { extra = openStoreHarness({ loadLibrary: () => ({ available: false, reason: 'no library' }) }); return open({ harness: extra, initStore: false }); } },
    { reason: 'vectors-empty', build: () => open() },
    { reason: 'backfill-running', build: () => open({ backfillRunning: true }) },
    { reason: 'query-embed-failed', build: () => open({ embedder: { embed: async () => { throw new Error('model crashed'); } } }) },
  ];
  for (const { reason, build } of reasons) {
    it(`${reason}: results equal the keyword search, the header names the reason, no vault or trash`, async () => {
      const f = build();
      // The reasons with an empty index have no vectors; the others do. Both hold a trash item and a vault item with the keyword.
      f.addItem('item-a', { title: 'Starter log', blocks: [{ blockId: 'a1', text: 'Fed the sourdough starter.', ...(reason === 'vectors-empty' || reason === 'backfill-running' || reason === 'vectors-unavailable' ? {} : { vector: near(Q, 0.05, 1) }) }] });
      f.addItem('item-trash', { title: 'Old', trashed: true, blocks: [{ blockId: 't1', text: `sourdough ${TRASH_SENTINEL}` }] });
      f.vault.vault.create(f.vault.caller());
      f.vault.vault.createItem(OWNER, { type: 'secure-note', title: `${VAULT_SENTINEL} sourdough`, fields: { body: `sourdough ${VAULT_SENTINEL}` } });
      for (const mode of [undefined, 'hybrid', 'semantic'] as const) {
        const query = { q: QUERY, ...(mode === undefined ? {} : { mode }) };
        const page = await f.hybrid.search(query);
        const plain = f.notes.search.search({ q: QUERY });
        expect({ results: page.results, nextOffset: page.nextOffset }).toEqual(plain);
        expect(page.header).toMatchObject({ mode: 'fts', degraded: reason, vectorHits: 0 });
        expect(ids(page)).toEqual(['item-a']);
        expect(JSON.stringify(page)).not.toContain(VAULT_SENTINEL);
        expect(JSON.stringify(page)).not.toContain(TRASH_SENTINEL);
      }
    });
  }
});

suite('the result header and matchedBy are correct', () => {
  it('names each result by the legs that found it and counts each leg; semantic mode has no keyword hits; results are in a stable order', async () => {
    const f = open({ deps: { tuning: { statusTtlMs: 0, k: 2 } } }); // only the two nearest vectors are read, so `kw` (far away) is found by the keyword leg alone
    f.addItem('kw', { title: 'Keyword only', blocks: [{ blockId: 'k1', text: 'sourdough but far away in meaning', vector: FAR }] });
    f.addItem('both', { title: 'Both', blocks: [{ blockId: 'b1', text: 'a sourdough starter near the query', vector: near(Q, 0.02, 31) }] });
    f.addItem('vec', { title: 'Vector only', blocks: [{ blockId: 'v1', text: 'the loaf crumb and crust', vector: near(Q, 0.2, 32) }] });
    const page = await f.hybrid.search({ q: QUERY, mode: 'hybrid', limit: 50 });
    const by = Object.fromEntries(page.results.map((r) => [r.item.id, r.matchedBy]));
    expect(by).toEqual({ kw: 'fts', both: 'both', vec: 'vector' });
    expect(ids(page)[0]).toBe('both');
    expect(page.header).toMatchObject({ mode: 'hybrid', degraded: null, ftsHits: 2, vectorHits: 2, vectorCoverage: 1 });
    const again = await f.hybrid.search({ q: QUERY, mode: 'hybrid', limit: 50 });
    expect(again.results).toEqual(page.results);
    const semantic = await f.hybrid.search({ q: QUERY, mode: 'semantic', limit: 50 });
    expect(semantic.header).toMatchObject({ mode: 'semantic', ftsHits: 0, degraded: null });
    expect(semantic.results.every((r) => r.matchedBy === 'vector')).toBe(true);
    // The score is the negated fused score: every match is negative and the order is ascending.
    for (let i = 0; i < page.results.length; i += 1) { expect(page.results[i]!.score).toBeLessThan(0); if (i > 0) expect(page.results[i]!.score).toBeGreaterThanOrEqual(page.results[i - 1]!.score); }
  });

  it('a result snippet is always a passage of the hit\'s own item and is bounded (a vector-only excerpt has no highlight ranges and at most 201 characters)', async () => {
    const f = open();
    f.addItem('long', { title: 'Long', blocks: [{ blockId: 'l1', text: `${'meaning '.repeat(100)}end`, vector: near(Q, 0.01, 41) }] });
    f.addItem('other', { title: 'Other', blocks: [{ blockId: 'o1', text: 'something else entirely', vector: near(Q, 0.3, 42) }] });
    const page = await f.hybrid.search({ q: QUERY, mode: 'semantic', limit: 50 });
    for (const hit of page.results) {
      expect(hit.snippet!.ranges).toEqual([]);
      expect(hit.snippet!.text.length).toBeLessThanOrEqual(201);
      const row = f.db.prepare('SELECT 1 AS ok FROM doc_blocks WHERE item_id = ? AND block_id = ?').get(hit.item.id, hit.snippet!.blockId);
      expect(row).toBeDefined();
    }
  });

  it('a model change that left the store empty degrades rather than returning stale vectors (the reset store has no model and no rows)', async () => {
    extra = openStoreHarness();
    const f = open({ harness: extra, deps: { tuning: { statusTtlMs: 0 } } });
    f.addItem('item-a', { title: 'A', blocks: [{ blockId: 'a1', text: 'sourdough bread', vector: near(Q, 0.05, 51) }] });
    expect((await f.hybrid.search({ q: QUERY })).header.degraded).toBeNull();
    f.store.ensureModel({ ...TEST_MODEL, modelId: 'another-model', tokenizerHash: 'tok-b' }); // a different model: the store resets
    const page = await f.hybrid.search({ q: QUERY });
    expect(page.header.degraded).not.toBeNull();
    expect(page.header.mode).toBe('fts');
    expect(ids(page)).toEqual(['item-a']);
  });
});

describe('the 50,000-item benchmark stays in the perf project', () => {
  it('hybrid-search.perf.spec.ts exists and the perf config includes every apps/hub *.perf.spec.ts', () => {
    expect(existsSync(path.join(ROOT, 'apps/hub/src/savesphere/ai/hybrid/hybrid-search.perf.spec.ts'))).toBe(true);
    expect(readFileSync(path.join(ROOT, 'vitest.perf.config.mts'), 'utf8')).toContain("'apps/hub/**/*.perf.spec.ts'");
    // The normal Hub suite must not run it (wall-clock assertions stay out of the fast suite).
    expect(readFileSync(path.join(ROOT, 'vitest.hub.config.mts'), 'utf8')).toMatch(/perf/);
  });
});
