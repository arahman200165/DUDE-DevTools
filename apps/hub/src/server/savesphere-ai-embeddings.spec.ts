import { existsSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Value } from 'typebox/value';
import {
  HUB_AUDIT_EVENTS, SaveSphereEmbeddingModelStatus, SaveSphereEmbeddingsDriftReport, SaveSphereEmbeddingsRebuildPreview, SaveSphereEmbeddingsRebuildResponse, SaveSphereEmbeddingsStatus,
} from '@dude-devtools/contracts/hub';
import { embeddablePassagesOf } from '../savesphere/ai/vectors/passages.js';
import { REAL_LIBRARY_SKIP_NOTE, TEST_MODEL, openStoreHarness, realLibraryLoads, seededVectors } from '../savesphere/ai/vectors/vectors-fixture.js';
import type { StoreHarness } from '../savesphere/ai/vectors/vectors-fixture.js';
import { STEP_UP_WINDOW_MS } from '../auth/sessions.js';
import type { EmbeddingModelFile } from '../savesphere/ai/embeddings/embed-constants.js';
import { createFakeEmbedder } from '../savesphere/ai/embeddings/embedder-fixture.js';
import { createModelAssets } from '../savesphere/ai/embeddings/model-assets.js';
import { listAudit } from '../security/audit.js';
import { B, startStructureHub } from './savesphere-structure-test-helpers.js';
import type { StructureHub } from './savesphere-structure-test-helpers.js';

/**
 * The embeddings routes (32-SS5, Milestone 1028) against the real Hub over a real savesphere.db: credentials, the contract, a Hub with no vector library or no service (409 `unavailable`, no `vectors.db` created),
 * the status counts, the drift check and its repair. The rebuild's two-step boundary is in `savesphere-embeddings.confirmation-boundary.spec.ts`.
 */
const E = `${B}/ai/embeddings`;
const hubs: StructureHub[] = [];
const stores: StoreHarness[] = [];
afterAll(async () => { for (const h of hubs) await h.close(); for (const s of stores) s.cleanup(); });
async function start(options: Parameters<typeof openStoreHarness>[0] | 'none' = {}): Promise<{ t: StructureHub; h: StoreHarness | undefined }> {
  if (options === 'none') { const t = await startStructureHub({ ai: true, aiPipeline: true }); hubs.push(t); return { t, h: undefined }; }
  const h = openStoreHarness(options);
  stores.push(h);
  const t = await startStructureHub({ ai: true, aiPipeline: true, vectorStore: h.store });
  hubs.push(t);
  return { t, h };
}
const noteWithText = (t: StructureHub, paragraphs: string[]): string => {
  const item = t.ss.notes.items.create({ type: 'note', title: 'n' }, { kind: 'owner', id: 'owner-1' });
  paragraphs.forEach((text, i) => t.sdb.db.prepare("INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES(?, ?, ?, 'paragraph', ?, ?)").run(item.id, i, `b${i}`, text, `h-${item.id}-${i}`));
  return item.id;
};

describe('credentials', () => {
  it('refuses anonymous (401), a cookie without CSRF on writes (403) and a device token (403) on every route', async () => {
    const { t } = await start('none');
    const probes: Array<[string, string, unknown?]> = [['GET', E], ['GET', `${E}/model`], ['POST', `${E}/model/install`], ['POST', `${E}/drift-check`, {}], ['POST', `${E}/rebuild/preview`], ['POST', `${E}/rebuild`, { confirmToken: 'q'.repeat(43) }]];
    for (const [method, path, body] of probes) {
      const extra = body === undefined ? {} : { body };
      expect((await t.h.call(method, path, { noOrigin: true, ...extra })).status, `anonymous ${method} ${path}`).toBe(401);
      if (method !== 'GET') expect((await t.h.call(method, path, { cookie: t.owner.cookie, ...extra })).status, `no csrf ${method} ${path}`).toBe(403);
      expect((await t.h.call(method, path, { bearer: t.device, noOrigin: true, ...extra })).status, `device ${method} ${path}`).toBe(403);
    }
  });
});

describe('a Hub without the embeddings service answers 409 unavailable on every route', () => {
  it('has no service wired (no pipeline store)', async () => {
    const { t } = await start('none');
    for (const [method, path, body] of [['GET', E], ['GET', `${E}/model`, undefined], ['POST', `${E}/model/install`, undefined], ['POST', `${E}/drift-check`, {}], ['POST', `${E}/rebuild/preview`, undefined], ['POST', `${E}/rebuild`, { confirmToken: 'q'.repeat(43) }]] as Array<[string, string, unknown]>) {
      const res = await t.call(method, path, body);
      expect([res.status, (res.json as { error?: { reason?: string } }).error?.reason], `${method} ${path}`).toEqual([409, 'unavailable']);
    }
  });
});

describe('a Hub whose sqlite-vec library is absent (injected): reports it by a closed code, never creates vectors.db', () => {
  it('serves the status, a drift check with nothing to compare, and refuses a rebuild preview', async () => {
    const { t, h } = await start({ loadLibrary: () => ({ available: false, reason: 'vec0.so not found at /opt/dude-devtools-hub/vec0.so' }) });
    const status = await t.ok('GET', E);
    expect(Value.Check(SaveSphereEmbeddingsStatus, status)).toBe(true);
    expect(status).toMatchObject({ available: false, unavailableCode: 'library-missing', initialized: false, model: null, vectors: 0, quantization: 'int8', quantizationSetting: 'int8', engine: 'missing' });
    expect(JSON.stringify(status)).not.toContain('/opt/');
    const drift = await t.ok('POST', `${E}/drift-check`, {});
    expect(Value.Check(SaveSphereEmbeddingsDriftReport, drift)).toBe(true);
    expect(drift).toMatchObject({ comparable: false, missing: 0 });
    const preview = await t.call('POST', `${E}/rebuild/preview`);
    expect([preview.status, (preview.json as { error?: { reason?: string } }).error?.reason]).toEqual([409, 'unavailable']);
    expect(existsSync(h!.file)).toBe(false);
  });
});

describe.skipIf(!realLibraryLoads)(`over the real library${realLibraryLoads ? '' : ` (${REAL_LIBRARY_SKIP_NOTE})`}`, () => {
  it('serves a status that matches the contract and counts the embeddable passages and the vectors', async () => {
    const { t, h } = await start();
    const id = noteWithText(t, ['one', 'two']);
    const before = await t.ok('GET', E);
    expect(Value.Check(SaveSphereEmbeddingsStatus, before)).toBe(true);
    expect(before).toMatchObject({ available: true, unavailableCode: null, initialized: false, model: null, vectors: 0, passages: 2, drift: null, engine: 'missing' });
    expect(existsSync(h!.file)).toBe(false); // the status never creates the file
    h!.store.ensureModel(TEST_MODEL);
    const passages = embeddablePassagesOf(t.sdb.db, id);
    h!.store.upsert(passages.map((p, i) => ({ itemId: id, blockId: p.blockId, seq: p.seq, chunk: 0, kind: p.kind, contentHash: p.hash, vector: seededVectors(2)[i]! })));
    expect(await t.ok('GET', E)).toMatchObject({ initialized: true, model: { modelId: TEST_MODEL.modelId, dimension: 384, quantization: 'int8' }, vectors: 2, vectorItems: 1, passages: 2 });
  });

  it('a drift check reports the counts and the status then carries the summary; a repair audits counts only', async () => {
    const { t, h } = await start();
    h!.store.ensureModel(TEST_MODEL);
    noteWithText(t, ['only text']);
    const drift = await t.ok('POST', `${E}/drift-check`, {});
    expect(Value.Check(SaveSphereEmbeddingsDriftReport, drift)).toBe(true);
    expect(drift).toMatchObject({ comparable: true, passages: 1, missing: 1, stale: 0, orphaned: 0, itemsToEmbed: 1 });
    expect(drift.repair).toBeUndefined();
    expect((await t.ok('GET', E)).drift).toMatchObject({ missing: 1, itemsToEmbed: 1, modelMismatch: false });
    expect(listAudit(t.h.hub.hub.db, { limit: 200 }).some((r) => r.event === 'savesphere.embeddings-rebuilt')).toBe(false);
    // The embedding engine is a fail-closed stub in this milestone's pipeline until chunk B registers it: the repair skips the item rather than queueing work that cannot run.
    const repaired = await t.ok('POST', `${E}/drift-check`, { repair: true });
    expect(repaired.repair).toEqual({ enqueuedItems: 0, skippedItems: 1, orphansDeleted: 0 });
    const events = listAudit(t.h.hub.hub.db, { limit: 200 }).filter((r) => r.event === 'savesphere.embeddings-rebuilt');
    expect(events).toHaveLength(1);
    expect(events[0]!.detail).toMatchObject({ scope: 'repair', items: 0, vectors: 0, blocks: 1 });
    expect(JSON.stringify(events[0]!.detail)).not.toContain('only text');
  });

  it('rejects a malformed body (400) and an unknown field', async () => {
    const { t } = await start();
    expect((await t.call('POST', `${E}/drift-check`, { repair: 'yes' })).status).toBe(400);
    expect((await t.call('POST', `${E}/drift-check`, { repair: true, extra: 1 })).status).toBe(400);
    expect((await t.call('POST', `${E}/rebuild`, { confirmToken: 'short' })).status).toBe(400);
  });

  it('the preview answers the contract shape', async () => {
    const { t, h } = await start();
    h!.store.ensureModel(TEST_MODEL);
    const preview = await t.ok('POST', `${E}/rebuild/preview`);
    expect(Value.Check(SaveSphereEmbeddingsRebuildPreview, preview)).toBe(true);
    expect(Value.Check(SaveSphereEmbeddingsRebuildResponse, { discardedVectors: 0, passages: 0, engine: 'missing', queued: 0 })).toBe(true);
  });
});

describe('the closed audit list', () => {
  it('names the two embedding events of PD-263', () => {
    expect(HUB_AUDIT_EVENTS).toEqual(expect.arrayContaining(['savesphere.embedding-model-set', 'savesphere.embeddings-rebuilt']));
  });
});

const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
const MODEL_BYTES = Buffer.from('pretend model '.repeat(30));
const TOKENIZER_BYTES = Buffer.from('{"t":1}');
const FILES: EmbeddingModelFile[] = [
  { name: 'model_quantized.onnx', url: 'https://huggingface.co/x/resolve/r/model_quantized.onnx', sha256: sha(MODEL_BYTES), bytes: MODEL_BYTES.length },
  { name: 'tokenizer.json', url: 'https://huggingface.co/x/resolve/r/tokenizer.json', sha256: sha(TOKENIZER_BYTES), bytes: TOKENIZER_BYTES.length },
];
/** Serves the pinned files straight (the redirect hop is covered in `model-assets.spec.ts`); `corrupt` flips the last byte. */
const modelFetch = (corrupt = false) => async (url: string): Promise<Response> => {
  const bytes = url.endsWith('tokenizer.json') ? TOKENIZER_BYTES : MODEL_BYTES;
  return new Response((corrupt ? Buffer.concat([bytes.subarray(0, bytes.length - 1), Buffer.from('!')]) : bytes) as BodyInit, { status: 200 });
};

describe.skipIf(!realLibraryLoads)(`the embedding model routes${realLibraryLoads ? '' : ` (${REAL_LIBRARY_SKIP_NOTE})`}`, () => {
  async function startModel(corrupt = false) {
    const h = openStoreHarness();
    stores.push(h);
    const dir = mkdtempSync(path.join(os.tmpdir(), 'dude-model-route-'));
    const assets = createModelAssets({ dir, fetch: modelFetch(corrupt), files: FILES });
    const t = await startStructureHub({ ai: true, aiPipeline: true, vectorStore: h.store, embedModel: { assets, embedder: createFakeEmbedder() } });
    hubs.push(t);
    return { t, h, dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
  }
  const events = (t: StructureHub) => listAudit(t.h.hub.hub.db, { limit: 300 }).filter((r) => r.event === 'savesphere.embedding-model-set');

  it('reports not-installed with the engine missing, a fixed notice and no path or URL', async () => {
    const { t, cleanup } = await startModel();
    const model = await t.ok('GET', `${E}/model`);
    expect(Value.Check(SaveSphereEmbeddingModelStatus, model)).toBe(true);
    expect(model).toMatchObject({ state: 'not-installed', engine: 'missing', runtime: 'present', vectors: 'available', lastError: null });
    expect(model.notice).toMatch(/no passage is sent to any provider/);
    expect(model.notice).toMatch(/not yet verified/);
    expect(JSON.stringify(model)).not.toMatch(/dude-model-route|huggingface|[\\/]tmp/);
    // Until the model is installed the engine is the fail-closed stub and the embeddings status says so.
    expect(t.pipeline!.processors.get('ai.embed')).toMatchObject({ stub: true });
    expect((await t.ok('GET', E)).engine).toBe('missing');
    cleanup();
  });

  it('needs a recent step-up to install, and a refused install changes and audits nothing', async () => {
    const { t, dir, cleanup } = await startModel();
    t.h.clock.t += STEP_UP_WINDOW_MS + 1;
    const res = await t.call('POST', `${E}/model/install`);
    expect([res.status, res.json.error.code]).toEqual([403, 'step-up-required']);
    expect(readdirSync(dir)).toEqual([]);
    expect(events(t)).toEqual([]);
    expect((await t.ok('GET', `${E}/model`)).state).toBe('not-installed');
    cleanup();
  });

  it('installs in the background, audits once, registers the real processor, and is idempotent when ready', async () => {
    const { t, h, cleanup } = await startModel();
    const started = await t.ok('POST', `${E}/model/install`);
    expect(Value.Check(SaveSphereEmbeddingModelStatus, started)).toBe(true);
    expect(started.state).toBe('downloading');
    await t.embedEngine!.whenIdle();
    const ready = await t.ok('GET', `${E}/model`);
    expect(ready).toMatchObject({ state: 'ready', engine: 'ready', lastError: null, files: [{ verified: true }, { verified: true }] });
    expect(t.pipeline!.processors.get('ai.embed')?.stub).not.toBe(true);
    expect((await t.ok('GET', E)).engine).toBe('ready');
    expect(h.store.modelMeta()).toMatchObject({ dimension: 384, quantization: 'int8' });
    const rows = events(t);
    expect(rows.map((r) => (r.detail as Record<string, unknown>)['action'])).toEqual(expect.arrayContaining(['installed']));
    expect(JSON.stringify(rows)).not.toMatch(/huggingface|[\\/]tmp/);
    // A second install request with the model ready downloads and audits nothing more.
    const before = events(t).length;
    expect((await t.ok('POST', `${E}/model/install`)).state).toBe('ready');
    expect(events(t)).toHaveLength(before);
    cleanup();
  });

  it('a download that fails its hash leaves nothing installed, records the closed code and keeps the engine missing', async () => {
    const { t, dir, cleanup } = await startModel(true);
    await t.ok('POST', `${E}/model/install`);
    await t.embedEngine!.whenIdle();
    expect(await t.ok('GET', `${E}/model`)).toMatchObject({ state: 'not-installed', lastError: 'hash-mismatch', engine: 'missing' });
    expect(readdirSync(dir)).toEqual([]);
    expect(events(t)).toEqual([]);
    expect(t.pipeline!.processors.get('ai.embed')).toMatchObject({ stub: true });
    cleanup();
  });
});
