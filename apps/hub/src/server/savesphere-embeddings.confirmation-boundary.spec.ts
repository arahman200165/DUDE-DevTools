import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SAVESPHERE_EMBEDDINGS_REBUILD_ACTION, SAVESPHERE_EMBEDDINGS_REBUILD_CONSEQUENCE_CLASS } from '@dude-devtools/contracts/hub';
import { embeddablePassagesOf } from '../savesphere/ai/vectors/passages.js';
import { REAL_LIBRARY_SKIP_NOTE, TEST_MODEL, openStoreHarness, realLibraryLoads, seededVectors } from '../savesphere/ai/vectors/vectors-fixture.js';
import type { StoreHarness } from '../savesphere/ai/vectors/vectors-fixture.js';
import { listAudit } from '../security/audit.js';
import { CONFIRMATION_TTL_MS } from '../security/confirmation-store.js';
import { B, reasonOf, startStructureHub } from './savesphere-structure-test-helpers.js';
import type { StructureHub } from './savesphere-structure-test-helpers.js';

/**
 * Destructive-Action Contract for the embeddings rebuild (32-SS5, Milestone 1028, PD-255, PD-263): it discards every vector, which costs hours of CPU to make again (400,000 blocks: 3.3 h at four threads), so it is two-step,
 * consequence classes database-write and filesystem-write. The preview changes and audits NOTHING and issues a single-use, 60-second token bound to the session, the action and the digest of what would be discarded; the
 * confirmation re-plans, spends the token on every attempt and applies only when the digest still matches. Every refusal below leaves the vectors, the model, the pointers, the backfill cursors and the audit trail exactly as they were.
 */
const E = `${B}/ai/embeddings`;
let t: StructureHub;
let h: StoreHarness;
beforeAll(async () => { h = openStoreHarness(); t = await startStructureHub({ ai: true, aiPipeline: true, vectorStore: h.store, blobs: undefined as never }); }, 60_000);
afterAll(async () => { await t.close(); h.cleanup(); });

const preview = (who = t.owner) => t.call('POST', `${E}/rebuild/preview`, undefined, who);
const confirm = (token: string, who = t.owner) => t.call('POST', `${E}/rebuild`, { confirmToken: token }, who);
const auditCount = (): number => listAudit(t.h.hub.hub.db, { limit: 500 }).length;
const snapshot = (): string => JSON.stringify([
  h.store.status().vectors, h.store.modelMeta(), t.rows('SELECT name, state, scanned FROM recognition_backfill ORDER BY name'), t.rows('SELECT id FROM derived_artifacts ORDER BY id'),
  (t.h.hub.hub.db.prepare('SELECT COUNT(*) AS n FROM audit_events').get() as { n: number }).n, t.rows('SELECT COUNT(*) AS n FROM audit_outbox'), auditCount(),
]);

function seedVectors(count = 3): string {
  const item = t.ss.notes.items.create({ type: 'note', title: 'n' }, { kind: 'owner', id: 'owner-1' });
  for (let i = 0; i < count; i += 1) t.sdb.db.prepare("INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES(?, ?, ?, 'paragraph', ?, ?)").run(item.id, i, `b${i}`, `text ${i}`, `hash-${item.id}-${i}`);
  h.store.ensureModel(TEST_MODEL);
  const passages = embeddablePassagesOf(t.sdb.db, item.id);
  const vectors = seededVectors(count, 384, 3 + passages.length);
  h.store.upsert(passages.map((p, i) => ({ itemId: item.id, blockId: p.blockId, seq: p.seq, chunk: 0, kind: p.kind, contentHash: p.hash, vector: vectors[i]! })));
  t.sdb.db.prepare("INSERT INTO recognition_backfill(name, state, cursor_item_id, scanned, queued, started_at, completed_at, updated_at) VALUES('ai-bf:embed:abcd1234', 'done', NULL, 3, 3, 't', 't', 't') ON CONFLICT(name) DO NOTHING").run();
  return item.id;
}

describe.skipIf(!realLibraryLoads)(`embeddings rebuild: confirmation boundary${realLibraryLoads ? '' : ` (${REAL_LIBRARY_SKIP_NOTE})`}`, () => {
  it('is tagged database-write and filesystem-write, and the preview changes and audits nothing', async () => {
    seedVectors();
    expect(SAVESPHERE_EMBEDDINGS_REBUILD_ACTION).toBe('savesphere.embeddings-rebuild');
    expect([...SAVESPHERE_EMBEDDINGS_REBUILD_CONSEQUENCE_CLASS]).toEqual(['database-write', 'filesystem-write']);
    const before = snapshot();
    const res = await preview();
    expect(res.status).toBe(200);
    expect(res.json.consequenceClass).toEqual(['database-write', 'filesystem-write']);
    expect(res.json.confirmToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Date.parse(res.json.expiresAt)).toBe(t.h.clock.t + CONFIRMATION_TTL_MS);
    expect(res.json.summary).toMatchObject({ action: SAVESPHERE_EMBEDDINGS_REBUILD_ACTION, vectors: 3, vectorItems: 1, modelId: TEST_MODEL.modelId });
    expect(snapshot()).toBe(before);
    expect((await preview()).status).toBe(200);
    expect(snapshot()).toBe(before);
  });

  it('nothing is discarded without a valid token: none, malformed, made-up, another session\'s, spent, expired', async () => {
    seedVectors();
    const other = await t.h.signIn();
    const before = snapshot();
    expect((await t.call('POST', `${E}/rebuild`, {})).status).toBe(400);
    expect((await confirm('short')).status).toBe(400);
    const madeUp = await confirm('q'.repeat(43));
    expect([madeUp.status, reasonOf(madeUp)]).toEqual([403, 'confirmation-required']);

    const forSession = (await preview()).json.confirmToken as string;
    expect((await confirm(forSession, other)).status).toBe(403);
    expect((await confirm(forSession)).status).toBe(403); // spent by the wrong-session attempt

    const slow = (await preview()).json.confirmToken as string;
    t.h.clock.t += CONFIRMATION_TTL_MS + 1;
    expect((await confirm(slow)).status).toBe(403);
    expect(snapshot()).toBe(before);
  });

  it('vectors that changed since the preview are 409 stale-plan and change nothing; a fresh preview rebuilds, once', async () => {
    const itemId = seedVectors();
    const token = (await preview()).json.confirmToken as string;
    // A passage is embedded between the steps: the plan the token was issued for is gone.
    t.sdb.db.prepare("INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES(?, 9, 'late', 'paragraph', 'late text', 'late-hash')").run(itemId);
    h.store.upsert([{ itemId, blockId: 'late', seq: 0, chunk: 0, kind: 'paragraph', contentHash: 'late-hash', vector: seededVectors(1, 384, 77)[0]! }]);
    const before = snapshot();
    const stale = await confirm(token);
    expect([stale.status, reasonOf(stale)]).toEqual([409, 'stale-plan']);
    expect(snapshot()).toBe(before);
    expect((await confirm(token)).status).toBe(403); // spent

    const fresh = await preview();
    const vectorsBefore = h.store.status().vectors;
    expect(vectorsBefore).toBeGreaterThan(0);
    const done = await confirm(fresh.json.confirmToken);
    expect(done.status).toBe(200);
    expect(done.json).toMatchObject({ discardedVectors: vectorsBefore, engine: 'missing', queued: 0 });
    // Every vector is gone, the model stays (the next embedding run needs no reconfiguration), the backfill cursor is forgotten so the lazy walk starts again, and one audit event carries counts only.
    expect(h.store.status()).toMatchObject({ initialized: true, vectors: 0, model: TEST_MODEL });
    expect(t.rows("SELECT name FROM recognition_backfill WHERE name LIKE 'ai-bf:embed:%'")).toEqual([]);
    const events = listAudit(t.h.hub.hub.db, { limit: 500 }).filter((r) => r.event === 'savesphere.embeddings-rebuilt' && (r.detail as { scope?: string }).scope === 'rebuild');
    expect(events).toHaveLength(1);
    expect(events[0]!.detail).toMatchObject({ scope: 'rebuild', vectors: vectorsBefore, blocks: expect.any(Number) });
    expect(JSON.stringify(events[0]!.detail)).not.toContain('text');
    expect((await confirm(fresh.json.confirmToken)).status).toBe(403); // spent by its success
  });
});
