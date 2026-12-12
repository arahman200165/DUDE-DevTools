import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createWorkerPool } from '../../workers/worker-pool.js';
import type { WorkerPool } from '../../workers/worker-pool.js';
import { openFrameworkFixture } from './framework-fixture.js';
import type { FrameworkFixture } from './framework-fixture.js';
import { OcrEngineError } from './ocr-engine.js';
import type { OcrEngine } from './ocr-engine.js';
import { createOcrRunner } from './ocr-runner.js';
import { RECOGNIZED_TEXT_KIND } from './recognition-artifacts.js';
import { OCR_IMAGE_KIND } from './recognition-framework.js';
import { fakeOcrEngine } from './recognition-fixture.js';
import { createTesseractEngines } from './tesseract-engine.js';
import { buildTestOcrBundle, testOcrCommand } from './test-ocr-bundle.js';
import { declaredSizePng, renderTextPng } from './text-image-fixture.js';

const open: FrameworkFixture[] = [];
const start = (options: Parameters<typeof openFrameworkFixture>[0] = {}): FrameworkFixture => { const h = openFrameworkFixture(options); open.push(h); return h; };
afterEach(() => { while (open.length > 0) open.pop()!.close(); });
const signal = (): AbortSignal => new AbortController().signal;
const tesseract = (over: Partial<OcrEngine> = {}): OcrEngine => fakeOcrEngine({ id: 'tesseract-ocr', kind: 'tesseract', version: '7.0.0', parameters: { core: 'simd-lstm', model: 'tessdata_fast' }, ...over });
const rows = (h: FrameworkFixture, itemId: string) => h.fx.db.prepare('SELECT id, kind, processor, processor_version, params_hash, state, error, source_sha256, output_sha256 FROM derived_artifacts WHERE item_id = ? AND kind = ? ORDER BY created_at, id').all(itemId, RECOGNIZED_TEXT_KIND) as unknown as Array<Record<string, string | null>>;

async function textOf(h: FrameworkFixture, sha: string): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of (await h.fx.blobs.open(sha)) as AsyncIterable<Buffer>) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

describe('the ocr.image job (Milestone 985)', () => {
  it('reads an image file original with the selected engine and records a derived artifact with provenance, one page row and an audit event', async () => {
    const calls: Array<{ bytes: number; page: number; language: string }> = [];
    const h = start({ ocr: [tesseract({ recognize: async (input) => { calls.push({ bytes: input.bytes.length, page: input.page, language: input.language }); return { page: 0, text: 'Meeting notes\nbuy milk', confidence: 0.91, regions: [] }; } })] });
    const bytes = renderTextPng('MEETING').png;
    const { itemId, attachmentId, sha } = await h.file(bytes);
    h.markAwaiting(itemId, sha);
    const result = await h.framework.runJob(OCR_IMAGE_KIND, { itemId, attachmentId }, 1, signal());
    expect(result.data).toMatchObject({ outcome: 'recorded', pages: 1, lowConfidence: 0, empty: 0 });
    expect(calls).toEqual([{ bytes: bytes.length, page: 0, language: 'en' }]);

    const artifact = rows(h, itemId);
    expect(artifact).toHaveLength(1);
    expect(artifact[0]).toMatchObject({ processor: 'ocr.tesseract', processor_version: '7.0.0', state: 'ok', source_sha256: sha, error: null });
    expect(artifact[0]!['params_hash']).toMatch(/^[0-9a-f]{16}$/);
    const file = await textOf(h, artifact[0]!['output_sha256']!);
    expect(file).toContain('processor: "ocr.tesseract"');
    expect(file).toContain('engine: "tesseract-ocr"');
    expect(file).toContain(`sourceSha256: "${sha}"`);
    expect(file).toContain('Meeting notes\nbuy milk');
    const pages = h.fx.db.prepare('SELECT page, state, engine, engine_version, confidence FROM recognition_pages WHERE item_id = ?').all(itemId);
    expect(pages).toEqual([{ page: 0, state: 'recognized', engine: 'tesseract-ocr', engine_version: '7.0.0', confidence: 0.91 }]);
    expect(h.fx.db.prepare("SELECT COUNT(*) AS n FROM derived_artifacts WHERE item_id = ? AND kind = 'awaiting-text-recognition'").get(itemId)).toEqual({ n: 0 });
    const completed = h.auditEvents().filter((e) => e.event === 'savesphere.ocr-completed');
    expect(completed).toHaveLength(1);
    expect(JSON.stringify(completed[0])).not.toContain('Meeting');
  });

  it('is idempotent: the same image with the same engine build is read once, however often the job runs, and a changed threshold changes nothing', async () => {
    let reads = 0;
    const h = start({ ocr: [tesseract({ recognize: async () => { reads += 1; return { page: 0, text: 'once', confidence: 0.9, regions: [] }; } })] });
    const { itemId, attachmentId } = await h.file(renderTextPng('ONCE').png);
    const first = await h.framework.runJob(OCR_IMAGE_KIND, { itemId, attachmentId }, 1, signal());
    h.framework.updateSettings({ confidenceThreshold: 0.8 }, { kind: 'system' });
    const second = await h.framework.runJob(OCR_IMAGE_KIND, { itemId, attachmentId }, 1, signal());
    expect(first.data).toMatchObject({ outcome: 'recorded' });
    expect(second.data).toEqual({ outcome: 'unchanged' });
    expect(reads).toBe(1);
    expect(rows(h, itemId)).toHaveLength(1);
  });

  it('does not replace text from another engine or version by itself: only the owner\'s re-run does', async () => {
    const h = start({ ocr: [tesseract({ version: '7.0.0' })] });
    const { itemId, attachmentId } = await h.file(renderTextPng('OLD').png);
    await h.framework.runJob(OCR_IMAGE_KIND, { itemId, attachmentId }, 1, signal());
    h.ocr.register(tesseract({ version: '7.1.0', recognize: async () => ({ page: 0, text: 'newer text', confidence: 0.9, regions: [] }) }));
    const result = await h.framework.runJob(OCR_IMAGE_KIND, { itemId, attachmentId }, 1, signal());
    expect(result.data).toEqual({ outcome: 'other-engine' });
    expect(rows(h, itemId).map((r) => r['processor_version'])).toEqual(['7.0.0']);
  });

  it('skips a vault item before the engine is asked, writes nothing, and refuses to queue one', async () => {
    let asked = 0;
    const h = start({ ocr: [tesseract({ recognize: async () => { asked += 1; return { page: 0, text: 'x', confidence: 1, regions: [] }; } })] });
    h.vaultItem('vault-img');
    const result = await h.framework.runJob(OCR_IMAGE_KIND, { itemId: 'vault-img', attachmentId: 'any' }, 1, signal());
    expect(result.data).toEqual({ outcome: 'vault-skipped' });
    expect(() => h.framework.enqueueOcrImage('vault-img', 'any')).toThrow(expect.objectContaining({ code: 'vault-type' }));
    expect(asked).toBe(0);
    expect(h.fx.db.prepare('SELECT COUNT(*) AS n FROM derived_artifacts').get()).toEqual({ n: 0 });
    expect(h.auditEvents()).toEqual([]);
  });

  it('reports a trashed or unknown image as gone, without reading it', async () => {
    let asked = 0;
    const h = start({ ocr: [tesseract({ recognize: async () => { asked += 1; return { page: 0, text: 'x', confidence: 1, regions: [] }; } })] });
    const { itemId, attachmentId } = await h.file(renderTextPng('GONE').png);
    expect((await h.framework.runJob(OCR_IMAGE_KIND, { itemId, attachmentId: 'no-such' }, 1, signal())).data).toEqual({ outcome: 'gone' });
    h.fx.db.prepare("UPDATE items SET trashed_at = 't' WHERE id = ?").run(itemId);
    expect((await h.framework.runJob(OCR_IMAGE_KIND, { itemId, attachmentId }, 1, signal())).data).toEqual({ outcome: 'gone' });
    expect(asked).toBe(0);
  });

  it('records a refusal as a failed artifact (once, with the closed code) and does not retry it until the engine version changes', async () => {
    let asked = 0;
    const h = start({ ocr: [tesseract({ recognize: async () => { asked += 1; throw new OcrEngineError('too-many-pixels', false); } })] });
    const { itemId, attachmentId } = await h.file(renderTextPng('BIG').png);
    const result = await h.framework.runJob(OCR_IMAGE_KIND, { itemId, attachmentId }, 1, signal());
    expect(result.data).toEqual({ outcome: 'failed', reason: 'too-many-pixels' });
    expect(rows(h, itemId)).toMatchObject([{ state: 'failed', error: 'too-many-pixels', processor: 'ocr.tesseract' }]);
    const failed = h.auditEvents().filter((e) => e.event === 'savesphere.ocr-failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]!.detail).toMatchObject({ itemId, processor: 'ocr.tesseract', reason: 'too-many-pixels' });
    expect((await h.framework.runJob(OCR_IMAGE_KIND, { itemId, attachmentId }, 1, signal())).data).toEqual({ outcome: 'already-failed' });
    expect(asked).toBe(1);
    // A new build (a new identity) tries again and, on success, replaces nothing but the failed row's place.
    h.ocr.register(tesseract({ version: '7.0.1', recognize: async () => ({ page: 0, text: 'fixed', confidence: 0.9, regions: [] }) }));
    expect((await h.framework.runJob(OCR_IMAGE_KIND, { itemId, attachmentId }, 1, signal())).data).toMatchObject({ outcome: 'recorded' });
  });

  it('refuses an original over the 50 MiB limit from the attachment row, before reading a byte or asking the engine', async () => {
    let asked = 0;
    const h = start({ ocr: [tesseract({ recognize: async () => { asked += 1; return { page: 0, text: 'x', confidence: 1, regions: [] }; } })] });
    const { itemId, attachmentId } = await h.file(renderTextPng('SIZE').png);
    h.fx.db.prepare('UPDATE attachments SET size = ? WHERE id = ?').run(60 * 1024 * 1024, attachmentId);
    expect((await h.framework.runJob(OCR_IMAGE_KIND, { itemId, attachmentId }, 1, signal())).data).toEqual({ outcome: 'failed', reason: 'too-many-bytes' });
    expect(asked).toBe(0);
  });

  it('treats a crashed worker as a failure of the process: the job fails (engine-unavailable) and NOTHING is recorded, so a later run still reads the image', async () => {
    let crash = true;
    const h = start({ ocr: [tesseract({ recognize: async () => { if (crash) throw new OcrEngineError('crashed', true); return { page: 0, text: 'after the crash', confidence: 0.9, regions: [] }; } })] });
    const { itemId, attachmentId } = await h.file(renderTextPng('CRASH').png);
    await expect(h.framework.runJob(OCR_IMAGE_KIND, { itemId, attachmentId }, 1, signal())).rejects.toMatchObject({ code: 'engine-unavailable' });
    expect(rows(h, itemId)).toEqual([]);
    crash = false;
    expect((await h.framework.runJob(OCR_IMAGE_KIND, { itemId, attachmentId }, 1, signal())).data).toMatchObject({ outcome: 'recorded' });
  });

  it('marks a page with no words as empty and one below the owner\'s threshold as low confidence, and both leave the awaiting badge', async () => {
    const h = start({ ocr: [tesseract({ recognize: async () => ({ page: 0, text: 'faint words here', confidence: 0.3, regions: [] }) })] });
    const { itemId, attachmentId } = await h.file(renderTextPng('FAINT').png);
    expect((await h.framework.runJob(OCR_IMAGE_KIND, { itemId, attachmentId }, 1, signal())).data).toMatchObject({ outcome: 'recorded', lowConfidence: 1, empty: 0 });
    const blank = await h.file(renderTextPng('B').png, 'blank.png');
    h.ocr.register(tesseract({ recognize: async () => ({ page: 0, text: '  ', confidence: null, regions: [] }) }));
    h.fx.db.prepare("DELETE FROM derived_artifacts WHERE item_id = ?").run(itemId);
    expect((await h.framework.runJob(OCR_IMAGE_KIND, { itemId: blank.itemId, attachmentId: blank.attachmentId }, 1, signal())).data).toMatchObject({ outcome: 'recorded', empty: 1 });
  });
});

describe('the ocr.image job over the real Tesseract worker', () => {
  let bundle = '';
  let pool: WorkerPool | undefined;
  beforeAll(async () => { bundle = await buildTestOcrBundle(); }, 120_000);
  afterAll(async () => { await pool?.shutdown(); });

  async function realFixture() {
    const base = mkdtempSync(path.join(os.tmpdir(), 'ss-ocr-job-'));
    pool = createWorkerPool({ scratchRoot: path.join(base, 'workers'), command: testOcrCommand(bundle), size: 1 });
    await pool.start();
    const engines = createTesseractEngines({ runner: createOcrRunner({ workers: pool, workDir: path.join(base, 'work') }) });
    return start({ ocr: [engines.ocr], ink: [engines.ink] });
  }

  it('recognizes a real image end to end: the file, the worker, the text in the artifact blob and the engine report', async () => {
    const h = await realFixture();
    const { itemId, attachmentId, sha } = await h.file(renderTextPng('INVOICE 4821\nTOTAL DUE').png, 'invoice.png');
    const result = await h.framework.runJob(OCR_IMAGE_KIND, { itemId, attachmentId }, 1, signal());
    expect(result.data).toMatchObject({ outcome: 'recorded', pages: 1 });
    const [artifact] = rows(h, itemId);
    expect(artifact).toMatchObject({ processor: 'ocr.tesseract', processor_version: '7.0.0', state: 'ok', source_sha256: sha });
    const file = await textOf(h, artifact!['output_sha256']!);
    expect(file.split('---\n').pop()!.replace(/\s+/g, ' ').trim().toUpperCase()).toBe('INVOICE 4821 TOTAL DUE');
    const status = await h.framework.status();
    expect(status.active.ocr).toBe('ocr.tesseract');
    expect(status.engines.find((e) => e.id === 'ocr.tesseract')).toMatchObject({ state: 'ready', active: true, version: '7.0.0' });
  }, 60_000);

  it('refuses a hostile image file from its header: a failed artifact with the closed reason, and no child is started', async () => {
    const h = await realFixture();
    const hostile = await h.file(declaredSizePng(40_000, 40_000), 'bomb.png');
    const result = await h.framework.runJob(OCR_IMAGE_KIND, { itemId: hostile.itemId, attachmentId: hostile.attachmentId }, 1, signal());
    expect(result.data).toEqual({ outcome: 'failed', reason: 'too-wide' });
    expect(rows(h, hostile.itemId)).toMatchObject([{ state: 'failed', error: 'too-wide' }]);
    expect(pool?.activePids()).toEqual([]);
  }, 60_000);

  it('records a file that is not an image as unreadable, not as text', async () => {
    const h = await realFixture();
    const text = await h.file(new TextEncoder().encode('just some plain text, no pixels in sight'), 'notes.png');
    expect((await h.framework.runJob(OCR_IMAGE_KIND, { itemId: text.itemId, attachmentId: text.attachmentId }, 1, signal())).data).toEqual({ outcome: 'failed', reason: 'unreadable' });
  }, 60_000);
});
