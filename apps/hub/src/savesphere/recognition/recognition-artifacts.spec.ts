import { afterEach, describe, expect, it } from 'vitest';
import { SaveSphereError } from '../context.js';
import { OWNER } from '../notes-fixture.js';
import { openFrameworkFixture } from './framework-fixture.js';
import type { FrameworkFixture } from './framework-fixture.js';
import { RECOGNIZED_TEXT_KIND, recognizedTextFile } from './recognition-artifacts.js';
import { RECOGNITION_PIPELINE_VERSION, recognitionParamsHash } from './processors.js';
import type { PageRecognition, RecognitionProvenance } from './processors.js';

const open: FrameworkFixture[] = [];
const start = (): FrameworkFixture => { const h = openFrameworkFixture(); open.push(h); return h; };
afterEach(() => { while (open.length > 0) open.pop()!.close(); });

const page = (n: number, text: string, confidence: number | null): PageRecognition => ({ page: n, text, confidence, regions: [] });
const provenance = (sourceSha256: string, over: Partial<RecognitionProvenance> = {}): RecognitionProvenance => ({
  processor: 'ocr.tesseract', processorVersion: '7.0.0', engine: 'tesseract', paramsHash: recognitionParamsHash({ language: 'en', threshold: 0.6, pipeline: RECOGNITION_PIPELINE_VERSION }),
  sourceSha256, at: '2026-12-12T00:00:00.000Z', ...over,
});
const artifactsOf = (h: FrameworkFixture, itemId: string) => h.fx.rows<{ id: string; kind: string; state: string; processor: string; processor_version: string; params_hash: string; source_sha256: string; error: string | null; output_sha256: string | null }>(
  'SELECT * FROM derived_artifacts WHERE item_id = ? ORDER BY created_at, rowid', itemId);
const pagesOf = (h: FrameworkFixture, itemId: string) => h.fx.rows<{ page: number; state: string; engine: string; engine_version: string; confidence: number | null; reason: string | null }>(
  'SELECT page, state, engine, engine_version, confidence, reason FROM recognition_pages WHERE item_id = ? ORDER BY page', itemId);

describe('recognition results are derived artifacts with provenance (Milestone 983)', () => {
  it('records one artifact with the processor, version, parameter hash, source hash and time, plus one row per page with its state', async () => {
    const h = start();
    const { itemId, sha } = await h.file(new Uint8Array([1, 2, 3]));
    const prov = provenance(sha);
    const outcome = await h.framework.artifacts.record({ itemId, provenance: prov, pages: [page(1, 'First page words', 0.92), page(2, 'blurry', 0.31), page(3, '  ', 0.9)], threshold: 0.6, family: 'ocr', actor: OWNER });
    expect(outcome).toMatchObject({ state: 'recorded', pages: 3, lowConfidence: 1, empty: 1, replaced: 0 });
    const [artifact] = artifactsOf(h, itemId);
    expect(artifact).toMatchObject({ kind: RECOGNIZED_TEXT_KIND, state: 'ok', processor: 'ocr.tesseract', processor_version: '7.0.0', params_hash: prov.paramsHash, source_sha256: sha });
    expect(artifact!.output_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(pagesOf(h, itemId)).toEqual([
      { page: 1, state: 'recognized', engine: 'tesseract', engine_version: '7.0.0', confidence: 0.92, reason: null },
      { page: 2, state: 'low-confidence', engine: 'tesseract', engine_version: '7.0.0', confidence: 0.31, reason: null },
      { page: 3, state: 'empty', engine: 'tesseract', engine_version: '7.0.0', confidence: 0.9, reason: 'nothing-recognized' },
    ]);
  });

  it('writes the provenance into the stored text file and keeps the owner text after the front matter', async () => {
    const h = start();
    const { itemId, sha } = await h.file(new Uint8Array([4, 5, 6]));
    await h.framework.artifacts.record({ itemId, provenance: provenance(sha), pages: [page(0, 'Receipt total 42', 0.88)], threshold: 0.6, family: 'ocr', actor: OWNER });
    const file = recognizedTextFile(provenance(sha), [{ page: 0, text: 'Receipt total 42', state: 'recognized', confidence: 0.88 }]);
    expect(file).toContain('processor: "ocr.tesseract"');
    expect(file).toContain('engine: "tesseract"');
    expect(file).toContain(`sourceSha256: "${sha}"`);
    expect(file).toContain('page: "0:recognized:0.880"');
    expect(file.endsWith('Receipt total 42')).toBe(true);
    expect(recognizedTextFile(provenance(sha, { processor: 'ocr.<x>' }), []).split('\n').slice(0, 8).join('\n')).not.toContain('<');
  });

  it('is idempotent on (item, source, processor, version): the same engine build never runs twice on the same bytes', async () => {
    const h = start();
    const { itemId, sha } = await h.file(new Uint8Array([7, 7, 7]));
    const first = await h.framework.artifacts.record({ itemId, provenance: provenance(sha), pages: [page(0, 'hello world', 0.9)], threshold: 0.6, family: 'ocr', actor: OWNER });
    const again = await h.framework.artifacts.record({ itemId, provenance: provenance(sha), pages: [page(0, 'different text', 0.9)], threshold: 0.6, family: 'ocr', actor: OWNER });
    expect(first.state).toBe('recorded');
    expect(again).toMatchObject({ state: 'unchanged', artifactId: (first as { artifactId: string }).artifactId });
    expect(artifactsOf(h, itemId)).toHaveLength(1);
  });

  it('a new engine version is a new identity and replaces the old text only when it is recorded (the owner re-run), with the old blob reference released', async () => {
    const h = start();
    const { itemId, sha } = await h.file(new Uint8Array([8, 8, 8]));
    const v1 = await h.framework.artifacts.record({ itemId, provenance: provenance(sha), pages: [page(0, 'old words here', 0.9)], threshold: 0.6, family: 'ocr', actor: OWNER });
    const oldOutput = artifactsOf(h, itemId)[0]!.output_sha256!;
    // Nothing replaces it by itself: a lookup of the stored result still shows the old version.
    expect(artifactsOf(h, itemId).map((a) => a.processor_version)).toEqual(['7.0.0']);
    const v2 = await h.framework.artifacts.record({ itemId, provenance: provenance(sha, { processorVersion: '7.1.0' }), pages: [page(0, 'new words here', 0.95)], threshold: 0.6, family: 'ocr', actor: OWNER });
    expect(v2).toMatchObject({ state: 'recorded', replaced: 1 });
    expect(artifactsOf(h, itemId).map((a) => a.processor_version)).toEqual(['7.1.0']);
    expect(pagesOf(h, itemId)).toHaveLength(1);
    expect(h.fx.rows('SELECT 1 FROM blob_refs WHERE blob_sha256 = ? AND owner_kind = ?', oldOutput, 'derived-artifact')).toEqual([]);
    expect((v1 as { artifactId: string }).artifactId).not.toBe((v2 as { artifactId: string }).artifactId);
  });

  it('a recorded result removes the awaiting-text-recognition marker of that source, and a result for another source leaves it', async () => {
    const h = start();
    const { itemId, sha } = await h.file(new Uint8Array([9, 9, 9]));
    h.markAwaiting(itemId, sha);
    await h.framework.artifacts.record({ itemId, provenance: provenance('f'.repeat(64)), pages: [page(1, 'other source', 0.9)], threshold: 0.6, family: 'ocr', actor: OWNER });
    expect(artifactsOf(h, itemId).filter((a) => a.kind === 'awaiting-text-recognition')).toHaveLength(1);
    await h.framework.artifacts.record({ itemId, provenance: provenance(sha), pages: [page(1, 'the real source', 0.9)], threshold: 0.6, family: 'ocr', actor: OWNER });
    expect(artifactsOf(h, itemId).filter((a) => a.kind === 'awaiting-text-recognition')).toEqual([]);
  });

  it('records a failure once with a closed code, so it is not retried until the version changes, and audits ocr-failed with ids and the code only', async () => {
    const h = start();
    const { itemId, sha } = await h.file(new Uint8Array([3, 3, 3]));
    expect(h.framework.artifacts.recordFailure({ itemId, provenance: provenance(sha), code: 'engine-failed', family: 'ocr', actor: OWNER })).toEqual({ state: 'recorded' });
    expect(h.framework.artifacts.recordFailure({ itemId, provenance: provenance(sha), code: 'engine-failed', family: 'ocr', actor: OWNER })).toEqual({ state: 'unchanged' });
    expect(artifactsOf(h, itemId)).toMatchObject([{ state: 'failed', error: 'engine-failed', output_sha256: null }]);
    const failed = h.auditEvents().filter((e) => e.event === 'savesphere.ocr-failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]!.detail).toEqual({ itemId, processor: 'ocr.tesseract', version: '7.0.0', reason: 'engine-failed' });
    // The same engine version, run again after the cause was fixed, replaces the failed row.
    const retry = await h.framework.artifacts.record({ itemId, provenance: provenance(sha), pages: [page(0, 'now it reads', 0.9)], threshold: 0.6, family: 'ocr', actor: OWNER });
    expect(retry.state).toBe('recorded');
    expect(artifactsOf(h, itemId)).toMatchObject([{ state: 'ok' }]);
  });

  it('audits ocr-completed with ids, counts and the mean confidence, never the text', async () => {
    const h = start();
    const { itemId, sha } = await h.file(new Uint8Array([2, 4, 6]));
    await h.framework.artifacts.record({ itemId, provenance: provenance(sha), pages: [page(1, 'secret words on a page', 0.8), page(2, 'more secret words', 0.6)], threshold: 0.6, family: 'ocr', actor: OWNER });
    const done = h.auditEvents().filter((e) => e.event === 'savesphere.ocr-completed');
    expect(done).toHaveLength(1);
    expect(done[0]!.detail).toMatchObject({ itemId, processor: 'ocr.tesseract', version: '7.0.0', pages: 2, lowConfidence: 0, empty: 0, confidence: 0.7 });
    expect(JSON.stringify(h.auditEvents())).not.toContain('secret');
  });

  it('refuses a vault item before reading or writing anything, and says gone for a missing or trashed item', async () => {
    const h = start();
    h.vaultItem('vault-art');
    await expect(h.framework.artifacts.record({ itemId: 'vault-art', provenance: provenance('a'.repeat(64)), pages: [page(0, 'x y z', 0.9)], threshold: 0.6, family: 'ocr', actor: OWNER })).rejects.toBeInstanceOf(SaveSphereError);
    expect(() => h.framework.artifacts.recordFailure({ itemId: 'vault-art', provenance: provenance('a'.repeat(64)), code: 'x', family: 'ocr', actor: OWNER })).toThrow(SaveSphereError);
    expect(h.fx.rows('SELECT 1 FROM derived_artifacts WHERE item_id = ?', 'vault-art')).toEqual([]);
    expect(await h.framework.artifacts.record({ itemId: 'no-such', provenance: provenance('b'.repeat(64)), pages: [page(0, 'x y z', 0.9)], threshold: 0.6, family: 'ocr', actor: OWNER })).toEqual({ state: 'gone' });
    const { itemId, sha } = await h.file(new Uint8Array([5, 5, 5]));
    h.fx.db.prepare("UPDATE items SET trashed_at = 't' WHERE id = ?").run(itemId);
    expect(await h.framework.artifacts.record({ itemId, provenance: provenance(sha), pages: [page(0, 'x y z', 0.9)], threshold: 0.6, family: 'ocr', actor: OWNER })).toEqual({ state: 'gone' });
  });

  it('ink-family results write no ocr audit row (the ink service audits its own)', async () => {
    const h = start();
    const { itemId, sha } = await h.file(new Uint8Array([6, 6, 1]));
    await h.framework.artifacts.record({ itemId, provenance: provenance(sha, { processor: 'ink.tesseract' }), pages: [page(1, 'scribble text', 0.7)], threshold: 0.6, family: 'ink', actor: OWNER });
    expect(h.auditEvents().filter((e) => e.event === 'savesphere.ocr-completed')).toEqual([]);
  });
});
