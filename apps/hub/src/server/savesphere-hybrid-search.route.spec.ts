import { createHash } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { SaveSphereSearchResponse } from '@dude-devtools/contracts/hub';
import { near, queryEmbedder } from '../savesphere/ai/hybrid/hybrid-fixture.js';
import { REAL_LIBRARY_SKIP_NOTE, TEST_MODEL, openStoreHarness, realLibraryLoads, seededVectors } from '../savesphere/ai/vectors/vectors-fixture.js';
import type { StoreHarness } from '../savesphere/ai/vectors/vectors-fixture.js';
import { B, startStructureHub } from './savesphere-structure-test-helpers.js';
import type { StructureHub } from './savesphere-structure-test-helpers.js';

/**
 * `GET /api/v1/savesphere/search` with the hybrid mode and the result header (32-SS5, Milestone 1029): the contract (the response validates against `SaveSphereSearchResponse`), the `mode` parameter and its refusals,
 * credentials, and the back-compatibility rule (a Hub without the hybrid service, or without a ready index, answers the keyword search as before). Real Hub, real `savesphere.db`, real vector store, crafted vectors.
 */
const S = `${B}/search`;
const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
const [Q] = seededVectors(1, 384, 21) as [Float32Array];
const hubs: StructureHub[] = [];
const stores: StoreHarness[] = [];
afterAll(async () => { for (const h of hubs) await h.close(); for (const s of stores) s.cleanup(); });

function seed(t: StructureHub, store?: StoreHarness['store']): void {
  const stamp = '2026-12-01T00:00:00.000Z';
  const put = (id: string, title: string, text: string, vector: Float32Array | undefined): void => {
    t.sdb.db.prepare('INSERT INTO items(id, type, title, created_at, updated_at) VALUES(?, ?, ?, ?, ?)').run(id, 'note', title, stamp, stamp);
    t.sdb.db.prepare("INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES(?, 0, 'b0', 'paragraph', ?, ?)").run(id, text, sha(text));
    if (store !== undefined && vector !== undefined) store.upsert([{ itemId: id, blockId: 'b0', seq: 0, chunk: 0, kind: 'paragraph', contentHash: sha(text), vector }]);
  };
  put('keyword-hit', 'Starter log', 'Fed the sourdough starter this morning.', near(Q, 0.05, 1));
  put('meaning-hit', 'Baking notes', 'The loaf rose well and the crust crackles.', near(Q, 0.4, 2));
}

async function start(mode: 'ready' | 'no-hybrid' | 'no-model'): Promise<StructureHub> {
  if (mode === 'no-hybrid') { const t = await startStructureHub({}); hubs.push(t); seed(t); return t; }
  const harness = openStoreHarness();
  stores.push(harness);
  harness.store.ensureModel(TEST_MODEL);
  const t = await startStructureHub({ hybrid: { embedder: queryEmbedder({ sourdough: Q }), store: harness.store, engine: () => (mode === 'no-model' ? 'missing' : 'ready') } });
  hubs.push(t);
  seed(t, harness.store);
  return t;
}

const suite = realLibraryLoads ? describe : describe.skip;
if (!realLibraryLoads) console.warn(REAL_LIBRARY_SKIP_NOTE);

describe('credentials', () => {
  it('is owner only: anonymous is 401 and a device token is 403', async () => {
    const t = await start('no-hybrid');
    expect((await t.h.call('GET', `${S}?q=x`, { noOrigin: true })).status).toBe(401);
    expect((await t.h.call('GET', `${S}?q=x`, { bearer: t.device })).status).toBe(403);
  });
});

suite('the hybrid search route', () => {
  it('answers hybrid by default when the index is ready: the response validates against the contract and carries the header', async () => {
    const t = await start('ready');
    const res = await t.call('GET', `${S}?q=sourdough`);
    expect(res.status).toBe(200);
    expect(Value.Check(SaveSphereSearchResponse, res.json), JSON.stringify([...Value.Errors(SaveSphereSearchResponse, res.json)].slice(0, 2))).toBe(true);
    expect(res.json.results.map((r: { item: { id: string } }) => r.item.id)).toEqual(['keyword-hit', 'meaning-hit']);
    expect(res.json.results.map((r: { matchedBy: string }) => r.matchedBy)).toEqual(['both', 'vector']);
    expect(res.json.header).toMatchObject({ mode: 'hybrid', degraded: null, ftsHits: 1, vectorHits: 2, vectorCoverage: 1 });
    expect(Object.keys(res.json.header.timingMs).sort()).toEqual(['embed', 'fts', 'total', 'vector']);
    expect(res.raw.headers['cache-control']).toBe('no-store');
  });

  it('keyword mode excludes the meaning-only hit; semantic mode has no keyword leg', async () => {
    const t = await start('ready');
    const keyword = await t.call('GET', `${S}?q=sourdough&mode=fts`);
    expect(keyword.json.results.map((r: { item: { id: string } }) => r.item.id)).toEqual(['keyword-hit']);
    expect(keyword.json.header).toMatchObject({ mode: 'fts', degraded: null, vectorHits: 0, vectorCoverage: null });
    expect(keyword.json.results[0].matchedBy).toBeUndefined();
    const semantic = await t.call('GET', `${S}?q=sourdough&mode=semantic`);
    expect(semantic.json.header).toMatchObject({ mode: 'semantic', degraded: null, ftsHits: 0 });
    expect(semantic.json.results.map((r: { item: { id: string } }) => r.item.id)).toEqual(['keyword-hit', 'meaning-hit']);
  });

  it('degrades to keyword results with the reason in the header when the engine is not ready, and says so for an explicit hybrid request', async () => {
    const t = await start('no-model');
    for (const q of [`${S}?q=sourdough`, `${S}?q=sourdough&mode=hybrid`, `${S}?q=sourdough&mode=semantic`]) {
      const res = await t.call('GET', q);
      expect(res.status).toBe(200);
      expect(res.json.header).toMatchObject({ mode: 'fts', degraded: 'no-model' });
      expect(res.json.results.map((r: { item: { id: string } }) => r.item.id)).toEqual(['keyword-hit']);
    }
  });

  it('refuses an unknown mode and bad filters with 400, like every other search input', async () => {
    const t = await start('ready');
    expect((await t.call('GET', `${S}?q=x&mode=vector`)).status).toBe(400);
    expect((await t.call('GET', `${S}?q=x&mode=`)).status).toBe(400);
    for (const mode of ['hybrid', 'semantic', 'fts']) expect((await t.call('GET', `${S}?q=x&mode=${mode}&from=nonsense`)).status, mode).toBe(400);
  });

  it('never returns a trashed item or anything the filters exclude, whatever the mode', async () => {
    const t = await start('ready');
    t.sdb.db.prepare("UPDATE items SET trashed_at = '2026-12-02T00:00:00.000Z' WHERE id = 'meaning-hit'").run();
    for (const mode of ['hybrid', 'semantic']) {
      const res = await t.call('GET', `${S}?q=sourdough&mode=${mode}`);
      expect(res.json.results.map((r: { item: { id: string } }) => r.item.id), mode).toEqual(['keyword-hit']);
    }
    const files = await t.call('GET', `${S}?q=sourdough&mode=semantic&type=file`);
    expect(files.json.results).toEqual([]);
  });
});

describe('back-compatibility', () => {
  it('a Hub without the hybrid service answers the keyword search exactly as before: no header, the mode parameter accepted and ignored', async () => {
    const t = await start('no-hybrid');
    const plain = await t.call('GET', `${S}?q=sourdough`);
    expect(plain.status).toBe(200);
    expect(Object.keys(plain.json).sort()).toEqual(['nextOffset', 'results']);
    expect(plain.json.results.map((r: { item: { id: string } }) => r.item.id)).toEqual(['keyword-hit']);
    expect(plain.json.results[0].matchedBy).toBeUndefined();
    const withMode = await t.call('GET', `${S}?q=sourdough&mode=hybrid`);
    expect(withMode.json).toEqual(plain.json);
    expect(Value.Check(SaveSphereSearchResponse, plain.json)).toBe(true);
  });

  it('an omitted mode on a Hub whose engine is missing returns the same results and paging as the explicit keyword mode', async () => {
    const t = await start('no-model');
    const omitted = await t.call('GET', `${S}?q=sourdough&limit=1`);
    const keyword = await t.call('GET', `${S}?q=sourdough&limit=1&mode=fts`);
    expect({ results: omitted.json.results, nextOffset: omitted.json.nextOffset }).toEqual({ results: keyword.json.results, nextOffset: keyword.json.nextOffset });
  });
});
