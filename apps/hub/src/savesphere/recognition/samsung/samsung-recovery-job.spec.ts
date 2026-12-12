import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { readFeed } from '../../change-feed.js';
import { loadReplicaPassages } from '../../replica-passages.js';
import { DERIVED_ORDINAL_BASE, OCR_PASSAGE_KIND } from '../../processing/derived-passages.js';
import { createExtractTextService, extractTextJob } from '../../processing/extract-text-service.js';
import type { ExtractRecognitionHooks } from '../../processing/extract-text-service.js';
import { extractDocumentText } from '../../processing/document-extract.js';
import type { DocumentExtractor, DocumentRequest } from '../../processing/document-extractor.js';
import { createJobQueue } from '../../../queue/job-queue.js';
import { inkNotePdf, vectorInkNotePdf } from '../../import/importers/samsung-notes/samsung-fixtures.js';
import { fakeEngine, fakeOcrEngine } from '../recognition-fixture.js';
import { openFrameworkFixture } from '../framework-fixture.js';
import type { FrameworkFixture } from '../framework-fixture.js';
import { InkEngineInputError, InkEngineUnavailableError } from '../windows-ink-engine.js';
import type { InkRecognitionEngine } from '../engine.js';
import { renderTextPng } from '../text-image-fixture.js';
import type { PdfPageRenderer, RenderOutcome } from '../pdf-page-renderer.js';
import type { InkPageRecoverer, RecoverRequest } from './ink-recoverer.js';
import { recoverPdfPageInk } from './ink-recovery-page.js';
import { parseRecoveredStrokes } from './ink-recoverer.js';
import { INK_LAYER_MAX_PAGES, RECOVERED_INK_KIND } from './ink-layer.js';
import { samsungVectorPdf } from './samsung-vector-fixtures.js';

/**
 * Milestone 987 (PD-231): the Samsung ink recovery job end to end. A real `savesphere.db`, blob store, queue, extraction service, framework, search and artifact writer; the recovery runs IN-PROCESS (the worker child is covered by
 * `ink-recoverer.spec.ts`), the ink and OCR engines are scripted fakes (the real Windows recognizer needs Windows and is a guided acceptance pass; Tesseract is covered by the Milestone 985 suite).
 */
const open: FrameworkFixture[] = [];
afterEach(() => { while (open.length > 0) open.pop()!.close(); });

const inProcessExtractor = (): DocumentExtractor => async (request: DocumentRequest) => {
  const chunks: Buffer[] = [];
  for await (const chunk of await request.open()) chunks.push(Buffer.from(chunk));
  const result = await extractDocumentText({ kind: request.type.kind, bytes: Buffer.concat(chunks), ...(request.type.kind === 'pdf' ? {} : { encoding: request.type.encoding }) } as Parameters<typeof extractDocumentText>[0]);
  if (!result.ok) return { ok: false, reason: result.reason, retryable: false };
  const { ok: _ok, ...document } = result;
  return { ok: true, document };
};

const inProcessRecoverer = (calls: { n: number }, over: { fail?: 'crash' | 'refuse' } = {}): InkPageRecoverer => ({
  async recover(request: RecoverRequest) {
    calls.n += 1;
    if (over.fail === 'crash') return { ok: false, code: 'crashed', retryable: true };
    const chunks: Buffer[] = [];
    for await (const chunk of await request.open()) chunks.push(Buffer.from(chunk));
    const r = await recoverPdfPageInk({ bytes: Buffer.concat(chunks), page: request.page });
    if (!r.ok) return { ok: false, code: r.reason, retryable: false };
    const wire = parseRecoveredStrokes(JSON.stringify({ v: 1, width: r.width, height: r.height, counts: r.counts, strokes: r.strokes.map((s) => s.flatMap(([x, y]) => [x, y])) }));
    return wire === undefined ? { ok: false, code: 'too-complex', retryable: false } : { ok: true, ...wire };
  },
});

const drawingRenderer = (calls: { n: number }, fail?: 'malformed'): PdfPageRenderer => ({
  async render(): Promise<RenderOutcome> {
    calls.n += 1;
    if (fail !== undefined) return { ok: false, code: fail, retryable: false };
    const image = renderTextPng('PAGE', 3);
    return { ok: true, png: image.png, mode: 'rendered', width: image.width, height: image.height, reducedResolution: false };
  },
});

interface Options { ink?: InkRecognitionEngine[]; ocr?: boolean; recoverer?: 'none' | 'crash'; renderFail?: 'malformed'; budgetMs?: number }

function start(options: Options = {}) {
  const recoverCalls = { n: 0 };
  const renderCalls = { n: 0 };
  const ocrEngine = Object.assign(fakeOcrEngine({ id: 'tesseract', kind: 'tesseract', version: '7.0.0', recognize: async (input) => { (ocrEngine as { calls: number }).calls += 1; return { page: input.page, text: 'quokka ledger harbour', confidence: 0.9, regions: [] }; } }), { calls: 0 });
  const h = openFrameworkFixture({
    ink: options.ink ?? [fakeEngine({ id: 'windows-ink', kind: 'windows-ink', version: '10.0', recognize: async () => ({ lines: [{ text: 'green apple table' }], confidence: 0.9 }) })],
    ...(options.ocr === false ? {} : { ocr: [ocrEngine] }),
    framework: {
      renderer: drawingRenderer(renderCalls, options.renderFail),
      ...(options.recoverer === 'none' ? {} : { inkRecoverer: inProcessRecoverer(recoverCalls, options.recoverer === 'crash' ? { fail: 'crash' } : {}) }),
      coverage: { pauseMs: 0, dwellMs: 0, graceMs: 0 }, ...(options.budgetMs === undefined ? {} : { samsung: { budgetMs: options.budgetMs } }),
    },
  });
  open.push(h);
  const hooks: ExtractRecognitionHooks = {
    ready: async () => (await h.framework.ocr.select()) !== undefined || (await h.framework.ink.select()) !== undefined,
    enqueueImage: (itemId, attachmentId) => { h.framework.enqueueOcrImage(itemId, attachmentId); },
    enqueuePage: (itemId, attachmentId, page) => { h.framework.enqueuePageRecognition(itemId, attachmentId, page); },
  };
  const extract = createExtractTextService(h.fx.ctx, { blobs: h.fx.blobs, extract: inProcessExtractor(), recognition: () => hooks });
  const store = (event: { attachmentId: string }): void => { h.queue.enqueue(extractTextJob(event.attachmentId)); };
  h.fx.attachments.onOriginalStored(store);
  const queue = createJobQueue({ db: h.fx.db, now: h.fx.now });
  async function drain(): Promise<string[]> {
    const ran: string[] = [];
    for (let guard = 0; guard < 100; guard += 1) {
      const job = queue.claim('spec');
      if (job === undefined) break;
      ran.push(job.kind);
      try {
        const payload = job.payload as Record<string, unknown>;
        if (job.kind === 'capture.extract-text') await extract.run({ attachmentId: String(payload['attachmentId']) }, job.attempt);
        else await h.framework.runJob(job.kind as 'ocr.page', payload as never, job.attempt, new AbortController().signal);
        queue.complete(job.id, 'spec');
      } catch (error) {
        queue.fail(job.id, 'spec', error, { retryable: false });
      }
    }
    return ran;
  }
  /** A file item with the PDF as its original, recorded as imported by the Samsung Notes importer unless `samsung` is false. */
  async function note(bytes: Uint8Array, samsung = true) {
    const made = await h.file(bytes, 'note.pdf');
    if (samsung) h.fx.db.prepare("INSERT INTO import_sources(source_kind, source_id, item_id, content_hash, run_id, created_at, updated_at) VALUES('samsung-notes-pdf', ?, ?, ?, 'run', 't', 't')").run(`src-${made.itemId}`, made.itemId, made.sha);
    return made;
  }
  return { h, drain, note, recoverCalls, renderCalls, ocrEngine, extract, queue };
}
type Rig = ReturnType<typeof start>;

const kindsQueued = (r: Rig, kind: string): number => r.h.fx.rows("SELECT 1 FROM jobs WHERE kind = ?", kind).length;
const passages = (r: Rig, itemId: string) => r.h.fx.rows<{ block_id: string; kind: string; text: string }>('SELECT block_id, kind, text FROM doc_blocks WHERE item_id = ? AND ordinal >= ? ORDER BY ordinal', itemId, DERIVED_ORDINAL_BASE);
const found = (r: Rig, q: string): string[] => r.h.fx.search.search({ q }).results.map((x) => x.item.id);
const pageRows = (r: Rig, itemId: string) => r.h.fx.rows<{ page: number; state: string; engine: string }>('SELECT p.page, p.state, p.engine FROM recognition_pages p JOIN derived_artifacts a ON a.id = p.artifact_id WHERE a.item_id = ? ORDER BY p.page', itemId);
const markerState = (r: Rig, itemId: string): Array<{ state: string; error: string | null }> => r.h.fx.rows("SELECT state, error FROM derived_artifacts WHERE item_id = ? AND kind = 'awaiting-text-recognition'", itemId);

describe('Samsung Notes ink recovery (Milestone 987, PD-231)', () => {
  it('a Samsung PDF with no text layer: ONE recovery job, strokes recovered, read by the ink engine, `ocr` passages with page anchors found by search, the badge gone, the layer kept, the original untouched', async () => {
    const r = start();
    const pdf = vectorInkNotePdf('filled-ruled', 3);
    const before = createHash('sha256').update(pdf).digest('hex');
    const { itemId, sha } = await r.note(pdf);
    expect(sha).toBe(before);
    expect(await r.drain()).toEqual(['capture.extract-text', 'samsung.recover-ink']);
    expect(kindsQueued(r, 'ocr.page')).toBe(0);
    expect(r.recoverCalls.n).toBe(3);
    expect(r.renderCalls.n).toBe(0);
    expect(passages(r, itemId)).toMatchObject([{ kind: OCR_PASSAGE_KIND, text: 'green apple table', block_id: expect.stringMatching(/^p1\./) }, { kind: OCR_PASSAGE_KIND, block_id: expect.stringMatching(/^p2\./) }, { kind: OCR_PASSAGE_KIND, block_id: expect.stringMatching(/^p3\./) }]);
    expect(found(r, 'apple')).toEqual([itemId]);
    expect(pageRows(r, itemId)).toEqual([1, 2, 3].map((page) => ({ page, state: 'recognized', engine: 'windows-ink' })));
    expect(r.h.fx.rows("SELECT processor, processor_version FROM derived_artifacts WHERE item_id = ? AND kind = 'recognized-text'", itemId)).toEqual([{ processor: 'ink.windows-ink', processor_version: expect.any(String) }]);
    expect(markerState(r, itemId)).toEqual([]);
    expect(r.h.fx.items.get(itemId)).not.toHaveProperty('awaitingTextRecognition');
    expect(r.h.fx.items.get(itemId)).not.toHaveProperty('notRecognizableReason');
    // The hidden ink layer: one artifact, three pages, strokes equal to the pen paths, never listed or searched.
    const layer = await r.h.framework.inkLayer.read(itemId, sha);
    expect([...layer!.keys()]).toEqual([1, 2, 3]);
    expect(layer!.get(1)!.strokes).toHaveLength(samsungVectorPdf({ variant: 'filled-ruled' }).strokesPerPage);
    expect(r.h.fx.rows("SELECT 1 FROM derived_artifacts WHERE item_id = ? AND kind = ?", itemId, RECOVERED_INK_KIND)).toHaveLength(1);
    expect(found(r, 'recovered')).toEqual([]);
    // The original is only ever read.
    expect(r.h.fx.rows<{ blob_sha256: string }>('SELECT blob_sha256 FROM attachments WHERE item_id = ?', itemId)).toEqual([{ blob_sha256: before }]);
    const stored: Buffer[] = [];
    for await (const c of await r.h.fx.blobs.open(before)) stored.push(Buffer.from(c));
    expect(createHash('sha256').update(Buffer.concat(stored)).digest('hex')).toBe(before);
  }, 120_000);

  it('a recovered page feeds the replica like any scan (Milestone 988, PD-232): passages rows, and an answer with each page anchored to the PDF attachment', async () => {
    const r = start();
    const { itemId, attachmentId } = await r.note(vectorInkNotePdf('filled-ruled', 2));
    await r.drain();
    expect(readFeed(r.h.fx.db, 0, 1000).entries.filter((e) => e.entityKind === 'passages' && e.entityId === itemId).map((e) => e.op)).toEqual(['upsert', 'upsert']);
    const fed = loadReplicaPassages(r.h.fx.db, [itemId]).found[0]!;
    expect(fed.passages.map((p) => [p.kind, p.page, p.attachmentId, p.text])).toEqual([['ocr', 1, attachmentId, 'green apple table'], ['ocr', 2, attachmentId, 'green apple table']]);
  }, 120_000);

  it('the trigger is Samsung-origin: any other PDF with pages and no text still takes the ocr.page path', async () => {
    const r = start();
    const { itemId } = await r.note(vectorInkNotePdf('stroked', 1), false);
    expect(await r.drain()).toEqual(['capture.extract-text', 'ocr.page']);
    expect(r.recoverCalls.n).toBe(0);
    expect(passages(r, itemId)).toMatchObject([{ kind: OCR_PASSAGE_KIND, text: 'quokka ledger harbour' }]);
  }, 60_000);

  it('without a recoverer wired, a Samsung PDF keeps the ordinary path (the rendered image)', async () => {
    const r = start({ recoverer: 'none' });
    await r.note(vectorInkNotePdf('stroked', 1));
    expect(await r.drain()).toEqual(['capture.extract-text', 'ocr.page']);
  }, 60_000);

  it('enqueue is idempotent: many pages and repeats are one job per attachment and source; the sweep and the backfill queue nothing new, and a second run reads nothing twice', async () => {
    const r = start();
    const { itemId, attachmentId } = await r.note(vectorInkNotePdf('filled', 3));
    // Run only the extraction job: it queues the page recognition of every flagged page (three pages, ONE job).
    const extraction = r.queue.claim('spec')!;
    await r.extract.run({ attachmentId: String((extraction.payload as Record<string, unknown>)['attachmentId']) }, extraction.attempt);
    r.queue.complete(extraction.id, 'spec');
    expect(kindsQueued(r, 'samsung.recover-ink')).toBe(1);
    expect(r.h.framework.enqueueSamsungRecovery(itemId, attachmentId)).toMatchObject({ created: false });
    for (const page of [1, 2, 3]) expect(r.h.framework.enqueuePageRecognition(itemId, attachmentId, page).created).toBe(false);
    await r.h.framework.coverage.sweep();
    await r.h.framework.coverage.backfillStep(10);
    expect(kindsQueued(r, 'samsung.recover-ink')).toBe(1);
    expect(await r.drain()).toEqual(['samsung.recover-ink']);
    expect(pageRows(r, itemId)).toHaveLength(3);
    // Running it again (as a retry would) records nothing new: every page is settled, no engine is called.
    const calls = r.recoverCalls.n;
    await r.h.framework.runJob('samsung.recover-ink', { itemId, attachmentId } as never, 1, new AbortController().signal);
    expect(r.recoverCalls.n).toBe(calls);
    expect(pageRows(r, itemId)).toHaveLength(3);
  }, 120_000);

  it('the sweep picks up a Samsung PDF whose extraction ran before recognition existed, once, as a recovery job', async () => {
    const r = start();
    const { itemId } = await r.note(vectorInkNotePdf('filled', 2));
    await r.drain();
    // Simulate a lost job: drop the queued rows and the results, keep the marker.
    r.h.fx.db.prepare('DELETE FROM jobs WHERE kind LIKE ?').run('samsung%');
    r.h.fx.db.prepare("DELETE FROM derived_artifacts WHERE item_id = ? AND kind = 'recognized-text'").run(itemId);
    r.h.fx.db.prepare("INSERT OR IGNORE INTO derived_artifacts(id, item_id, kind, source_sha256, processor, processor_version, params_hash, state, created_at) SELECT 'm2', item_id, 'awaiting-text-recognition', source_sha256, 'text-extract-pending', '1', '', 'ok', 't' FROM derived_artifacts WHERE item_id = ? AND kind = 'extracted-text' AND NOT EXISTS (SELECT 1 FROM derived_artifacts WHERE item_id = ? AND kind = 'awaiting-text-recognition')").run(itemId, itemId);
    await r.h.framework.coverage.sweep();
    await r.h.framework.coverage.sweep();
    expect(kindsQueued(r, 'samsung.recover-ink')).toBe(1);
    expect(kindsQueued(r, 'ocr.page')).toBe(0);
  }, 120_000);

  describe('the three badge outcomes (every handwritten page leaves "awaiting" in exactly one)', () => {
    it('recognized: the badge is gone and no low-confidence flag', async () => {
      const r = start();
      const { itemId } = await r.note(vectorInkNotePdf('stroked', 2));
      await r.drain();
      const view = r.h.fx.items.get(itemId);
      expect(view).not.toHaveProperty('awaitingTextRecognition');
      expect(view).not.toHaveProperty('lowConfidenceRecognition');
      expect(view).not.toHaveProperty('notRecognizableReason');
    }, 60_000);

    it('recognized with low confidence: the badge is gone and the low-confidence flag shows', async () => {
      const r = start({ ink: [fakeEngine({ id: 'windows-ink', kind: 'windows-ink', recognize: async () => ({ lines: [{ text: 'green apple' }], confidence: 0.2 }) })] });
      const { itemId } = await r.note(vectorInkNotePdf('stroked', 2));
      await r.drain();
      expect(r.h.fx.items.get(itemId)).toMatchObject({ lowConfidenceRecognition: true });
      expect(r.h.fx.items.get(itemId)).not.toHaveProperty('awaitingTextRecognition');
      expect(found(r, 'apple')).toEqual([itemId]);
    }, 60_000);

    it('not recognizable (nothing read): the badge becomes "not recognizable" with the reason, never awaiting, never queued again', async () => {
      const r = start({ ink: [fakeEngine({ id: 'windows-ink', kind: 'windows-ink', recognize: async () => ({ lines: [{ text: '' }], confidence: 0.1 }) })] });
      const { itemId, attachmentId } = await r.note(vectorInkNotePdf('stroked', 2));
      await r.drain();
      expect(r.h.fx.items.get(itemId)).toMatchObject({ notRecognizableReason: 'nothing-recognized' });
      expect(r.h.fx.items.get(itemId)).not.toHaveProperty('awaitingTextRecognition');
      expect(markerState(r, itemId)).toEqual([{ state: 'failed', error: 'nothing-recognized' }]);
      expect(passages(r, itemId)).toEqual([]);
      await r.h.framework.coverage.sweep();
      // A new run (the key is free after the job) settles nothing and reads nothing.
      await r.h.framework.runJob('samsung.recover-ink', { itemId, attachmentId } as never, 1, new AbortController().signal);
      expect(r.recoverCalls.n).toBe(2);
      expect(markerState(r, itemId)).toEqual([{ state: 'failed', error: 'nothing-recognized' }]);
    }, 60_000);

    it('not recognizable (not readable): a page that could neither be recovered nor rendered says so', async () => {
      const r = start({ renderFail: 'malformed' });
      const { itemId } = await r.note(inkNotePdf());
      await r.drain();
      expect(r.h.fx.items.get(itemId)).toMatchObject({ notRecognizableReason: 'not-readable' });
      expect(r.h.fx.items.get(itemId)).not.toHaveProperty('awaitingTextRecognition');
    }, 60_000);
  });

  it('engine fallbacks: an unavailable windows-ink goes to the next engine on the same strokes; an input refusal and a raster page go to the rendered image', async () => {
    let tesseractSawStrokes = 0;
    let left = false; // the real engine goes into a cooldown after "unavailable", so the registry's next pick is the fallback
    const gone = fakeEngine({ id: 'windows-ink', kind: 'windows-ink', available: async () => (left ? 'unavailable' : 'ready'), recognize: async () => { left = true; throw new InkEngineUnavailableError('helper-exit', 'recognizer left'); } });
    const tess = fakeEngine({ id: 'tesseract', kind: 'tesseract', recognize: async (set) => { tesseractSawStrokes += set.strokes.length; return { lines: [{ text: 'green apple' }], confidence: 0.8 }; } });
    const a = start({ ink: [gone, tess] });
    const first = await a.note(vectorInkNotePdf('filled', 1));
    await a.drain();
    expect(tesseractSawStrokes).toBe(samsungVectorPdf({ variant: 'filled' }).strokesPerPage);
    expect(pageRows(a, first.itemId)).toEqual([{ page: 1, state: 'recognized', engine: 'tesseract' }]);

    const refused = fakeEngine({ id: 'windows-ink', kind: 'windows-ink', recognize: async () => { throw new InkEngineInputError('too many strokes'); } });
    const b = start({ ink: [refused] });
    const second = await b.note(vectorInkNotePdf('filled', 1));
    await b.drain();
    expect(b.ocrEngine.calls).toBe(1);
    expect(passages(b, second.itemId)).toMatchObject([{ kind: OCR_PASSAGE_KIND, text: 'quokka ledger harbour' }]);

    const c = start();
    const third = await c.note(inkNotePdf()); // raster: recovery finds no pen path
    await c.drain();
    expect(c.ocrEngine.calls).toBe(3);
    expect(c.renderCalls.n).toBe(3);
    expect(passages(c, third.itemId)).toHaveLength(3);
    expect(c.h.fx.rows("SELECT 1 FROM derived_artifacts WHERE item_id = ? AND kind = ?", third.itemId, RECOVERED_INK_KIND)).toEqual([]);
    expect(markerState(c, third.itemId)).toEqual([]);
  }, 180_000);

  it('a crash of the recovery child records nothing and fails the job for a later retry; the marker stays', async () => {
    const r = start({ recoverer: 'crash' });
    const { itemId } = await r.note(vectorInkNotePdf('stroked', 1));
    await r.drain();
    expect(pageRows(r, itemId)).toEqual([]);
    expect(markerState(r, itemId)).toEqual([{ state: 'ok', error: null }]);
    expect(r.h.fx.rows<{ state: string }>("SELECT state FROM jobs WHERE kind = 'samsung.recover-ink'")).toEqual([{ state: 'failed' }]);
  }, 60_000);

  it('a run budget pauses the job with pages still waiting (the sweep takes the rest)', async () => {
    const r = start({ budgetMs: 0 });
    const { itemId } = await r.note(vectorInkNotePdf('stroked', 2));
    await r.drain();
    expect(pageRows(r, itemId)).toEqual([]);
    expect(markerState(r, itemId)).toEqual([{ state: 'ok', error: null }]);
  }, 60_000);

  it('the vault is never recovered, recognized or layered: refused by id before anything is read', async () => {
    const r = start();
    r.h.vaultItem('vault-1');
    expect(() => r.h.framework.enqueueSamsungRecovery('vault-1', 'a1')).toThrow();
    expect(() => r.h.framework.enqueuePageRecognition('vault-1', 'a1', 1)).toThrow();
    await expect(r.h.framework.inkLayer.put('vault-1', 'a'.repeat(64), 1, { width: 1, height: 1, strokes: [[[0, 0], [1, 1]]] })).rejects.toThrow();
    expect(await r.h.framework.inkLayer.read('vault-1', 'a'.repeat(64))).toBeUndefined();
    const out = await r.h.framework.runJob('samsung.recover-ink', { itemId: 'vault-1', attachmentId: 'a1' } as never, 1, new AbortController().signal);
    expect(out).toMatchObject({ data: { outcome: 'vault-skipped' } });
    expect(r.recoverCalls.n).toBe(0);
  });

  it('the ink layer is bounded: a page over the stroke or point ceiling, or past the page cap, is not kept and recognition is unaffected', async () => {
    const r = start();
    const { itemId, sha } = await r.note(vectorInkNotePdf('stroked', 1));
    await r.drain();
    const many = Array.from({ length: 4001 }, () => [[0, 0], [1, 1]] as Array<[number, number]>);
    expect(await r.h.framework.inkLayer.put(itemId, sha, 9, { width: 612, height: 792, strokes: many })).toBe('layer-full');
    const long = [Array.from({ length: 150_001 }, (_, i) => [i % 600, i % 700] as [number, number])];
    expect(await r.h.framework.inkLayer.put(itemId, sha, 9, { width: 612, height: 792, strokes: long })).toBe('layer-full');
    expect(INK_LAYER_MAX_PAGES).toBeGreaterThan(100);
    const kept = [[[1, 1], [2.3, 4.5], [10, 10]] as Array<[number, number]>];
    expect(await r.h.framework.inkLayer.put(itemId, sha, 7, { width: 612, height: 792, strokes: kept })).toBe('stored');
    expect(await r.h.framework.inkLayer.put(itemId, sha, 7, { width: 612, height: 792, strokes: kept })).toBe('unchanged');
    expect((await r.h.framework.inkLayer.read(itemId, sha))!.get(7)!.strokes).toEqual([[[1, 1], [2.3, 4.5], [10, 10]]]);
  }, 60_000);
});
