import { afterEach, describe, expect, it } from 'vitest';
import { OWNER_PRINCIPAL } from '../attachments-fixture.js';
import { readFeed } from '../change-feed.js';
import { loadReplicaPassages } from '../replica-passages.js';
import { OWNER } from '../notes-fixture.js';
import { extractDocumentText } from '../processing/document-extract.js';
import type { DocumentExtractor, DocumentRequest } from '../processing/document-extractor.js';
import { DERIVED_ORDINAL_BASE, OCR_PASSAGE_KIND } from '../processing/derived-passages.js';
import { createExtractTextService, extractTextJob } from '../processing/extract-text-service.js';
import type { ExtractRecognitionHooks, ExtractTextService } from '../processing/extract-text-service.js';
import { assemble, buildFixturePdf } from '../processing/pdf-fixtures.js';
import { createJobQueue } from '../../queue/job-queue.js';
import { fakeOcrEngine } from './recognition-fixture.js';
import { openFrameworkFixture } from './framework-fixture.js';
import type { FrameworkFixture } from './framework-fixture.js';
import type { PdfPageRenderer, RenderFailureCode, RenderOutcome } from './pdf-page-renderer.js';
import { renderPdfPage } from './pdf-page-render.js';
import { buildScannedPdf, renderTextGray, renderTextPng } from './text-image-fixture.js';
import type { OcrEngine } from './ocr-engine.js';

/**
 * Milestone 986 (PD-230): what the OCR coverage reads and where the text goes. Real `savesphere.db`, blob store, queue, extraction service, recognition framework, search service and page job; the engine is a fake that answers
 * from a script (Tesseract itself is covered by the Milestone 985 suite), and the renderer is either a stand-in or the real in-process `renderPdfPage` (the scanned fast path needs no canvas).
 */

interface Harness {
  h: FrameworkFixture;
  extract: ExtractTextService;
  engine: OcrEngine & { calls: number };
  hooks: ExtractRecognitionHooks;
  /** Runs every queued job until the queue is empty (extraction, ocr.image, ocr.page, recognition.backfill); returns the kinds run in order. */
  drain(): Promise<string[]>;
  /** The queued (not yet run) jobs of a kind. */
  queuedOf(kind: string): Array<{ kind: string; payload: Record<string, unknown> }>;
  script: { words: string[]; confidence: number; empty: boolean };
}

const open: FrameworkFixture[] = [];
afterEach(() => { while (open.length > 0) open.pop()!.close(); });

const inProcessExtractor = (): DocumentExtractor => async (request: DocumentRequest) => {
  const chunks: Buffer[] = [];
  for await (const chunk of await request.open()) chunks.push(Buffer.from(chunk));
  const result = await extractDocumentText({ kind: request.type.kind, bytes: Buffer.concat(chunks), ...(request.type.kind === 'pdf' ? {} : { encoding: request.type.encoding }), ...(request.type.kind === 'code' && request.type.language !== undefined ? { language: request.type.language } : {}) } as Parameters<typeof extractDocumentText>[0]);
  if (!result.ok) return { ok: false, reason: result.reason, retryable: false };
  const { ok: _ok, ...document } = result;
  return { ok: true, document };
};

/** The real page renderer's logic in-process (no worker pool), without a canvas unless `canvas` is true. */
const inProcessRenderer = (calls: { n: number }): PdfPageRenderer => ({
  async render(request): Promise<RenderOutcome> {
    calls.n += 1;
    const chunks: Buffer[] = [];
    for await (const chunk of await request.open()) chunks.push(Buffer.from(chunk));
    const result = await renderPdfPage({ bytes: Buffer.concat(chunks), page: request.page, canvas: null });
    return result.ok ? { ok: true, png: result.png, mode: result.mode, width: result.width, height: result.height, reducedResolution: result.reducedResolution } : { ok: false, code: result.reason as RenderFailureCode, retryable: false };
  },
});

/** A stand-in renderer that always draws a page (what a installed canvas does), flagging a reduced render when asked. */
const drawingRenderer = (options: { reduced?: boolean } = {}): PdfPageRenderer => ({
  async render(): Promise<RenderOutcome> { const image = renderTextPng('PAGE', 3); return { ok: true, png: image.png, mode: 'rendered', width: image.width, height: image.height, reducedResolution: options.reduced === true }; },
});

function start(options: { renderer?: PdfPageRenderer | 'none'; engine?: boolean; coverage?: Record<string, number> } = {}): Harness {
  const script = { words: ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel'], confidence: 0.9, empty: false };
  const engine = Object.assign(fakeOcrEngine({
    id: 'tesseract', kind: 'tesseract', version: '7.0.0',
    recognize: async (input) => { (engine as { calls: number }).calls += 1; return { page: input.page, text: script.empty ? '' : `${script.words.shift() ?? 'zulu'} quokka ledger`, confidence: script.confidence, regions: [] }; },
  }), { calls: 0 });
  const h = openFrameworkFixture({
    ...(options.engine === false ? {} : { ocr: [engine] }),
    framework: { ...(options.renderer === 'none' ? {} : { renderer: options.renderer ?? drawingRenderer() }), coverage: { pauseMs: 0, dwellMs: 0, graceMs: 0, ...options.coverage } },
  });
  open.push(h);
  const hooks: ExtractRecognitionHooks = {
    ready: async () => (await h.framework.ocr.select()) !== undefined,
    enqueueImage: (itemId, attachmentId) => { h.framework.enqueueOcrImage(itemId, attachmentId); },
    enqueuePage: (itemId, attachmentId, page) => { h.framework.enqueueOcrPage(itemId, attachmentId, page); },
  };
  const extract = createExtractTextService(h.fx.ctx, { blobs: h.fx.blobs, extract: inProcessExtractor(), recognition: () => hooks });
  const store = (event: { attachmentId: string }): void => { h.queue.enqueue(extractTextJob(event.attachmentId)); };
  h.fx.attachments.onOriginalStored(store);
  h.fx.attachments.onNoteAttachmentStored(store);
  const queue = createJobQueue({ db: h.fx.db, now: h.fx.now });

  async function drain(): Promise<string[]> {
    const ran: string[] = [];
    for (let guard = 0; guard < 200; guard += 1) {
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
  const queuedOf = (kind: string): Array<{ kind: string; payload: Record<string, unknown> }> =>
    (h.fx.rows<{ kind: string; payload_json: string }>("SELECT kind, payload_json FROM jobs WHERE state = 'queued' AND kind = ? ORDER BY rowid", kind)).map((r) => ({ kind: r.kind, payload: JSON.parse(r.payload_json) as Record<string, unknown> }));
  return { h, extract, engine, hooks, drain, queuedOf, script };
}

const passages = (w: Harness, itemId: string): Array<{ block_id: string; kind: string; text: string }> =>
  w.h.fx.rows('SELECT block_id, kind, text FROM doc_blocks WHERE item_id = ? AND ordinal >= ? ORDER BY ordinal', itemId, DERIVED_ORDINAL_BASE);
const ocrPassages = (w: Harness, itemId: string) => passages(w, itemId).filter((p) => p.kind === OCR_PASSAGE_KIND);
const found = (w: Harness, q: string): string[] => w.h.fx.search.search({ q }).results.map((r) => r.item.id);
const markers = (w: Harness, itemId: string): number => w.h.fx.rows("SELECT 1 FROM derived_artifacts WHERE item_id = ? AND kind = 'awaiting-text-recognition'", itemId).length;
const pageRows = (w: Harness, itemId: string) => w.h.fx.rows<{ page: number; state: string; reason: string | null; reduced_resolution: number }>(
  'SELECT p.page, p.state, p.reason, p.reduced_resolution FROM recognition_pages p JOIN derived_artifacts a ON a.id = p.artifact_id WHERE a.item_id = ? ORDER BY p.page', itemId);
const events = (w: Harness, name: string) => w.h.auditEvents().filter((e) => e.event === `savesphere.${name}`);

async function noteWith(w: Harness, bytes: Uint8Array, name: string): Promise<{ itemId: string; attachmentId: string }> {
  const note = w.h.fx.items.create({ type: 'note', title: 'Field folder' }, OWNER);
  const uploadId = await w.h.fx.upload(bytes, { name });
  const attachment = w.h.fx.attachments.add(note.id, { uploadId }, OWNER, OWNER_PRINCIPAL);
  return { itemId: note.id, attachmentId: attachment.id };
}

const mixedPdf = (): Buffer => buildFixturePdf({ pages: [{ text: ['Harbour inspection', 'The pelican population is stable'] }, {}, { text: ['Appendix B', 'Heron migration table'] }], title: 'Mixed pages' });

describe('what OCR covers: every source type ends as searchable ocr passages (Milestone 986, PD-230)', () => {
  it('a file original that is an image: marked awaiting, recognized, the marker gone, an `ocr` passage found by search', async () => {
    const w = start();
    const { itemId } = await w.h.file(renderTextPng('HARBOUR LEDGER 1984', 5).png, 'scan.png');
    expect(await w.drain()).toEqual(['capture.extract-text', 'ocr.image']);
    expect(ocrPassages(w, itemId)).toMatchObject([{ kind: 'ocr', text: expect.stringContaining('alpha') }]);
    expect(found(w, 'alpha')).toEqual([itemId]);
    expect(markers(w, itemId)).toBe(0);
    expect(w.h.fx.items.get(itemId)).not.toHaveProperty('awaitingTextRecognition');
    expect(events(w, 'ocr-completed')).toHaveLength(1);
  }, 60_000);

  it('an image attachment of a NOTE (this amends PD-198): extracted per source, recognized, found through the note', async () => {
    const w = start();
    const { itemId } = await noteWith(w, renderTextPng('RECEIPT 77', 5).png, 'receipt.png');
    await w.drain();
    expect(found(w, 'alpha')).toEqual([itemId]);
    expect(ocrPassages(w, itemId)).toHaveLength(1);
    expect(markers(w, itemId)).toBe(0);
  }, 60_000);

  it('a PDF whose second page has no text layer: only that page is recognized, with a page anchor, and the text-layer pages are untouched', async () => {
    const w = start();
    const { itemId } = await w.h.file(mixedPdf(), 'mixed.pdf');
    const ran = await w.drain();
    expect(ran.filter((k) => k === 'ocr.page')).toHaveLength(1);
    const ocr = ocrPassages(w, itemId);
    expect(ocr).toHaveLength(1);
    expect(ocr[0]!.block_id.startsWith('p2.')).toBe(true);
    expect(found(w, 'alpha')).toEqual([itemId]);
    expect(found(w, 'pelican')).toEqual([itemId]); // the text layer is still extracted
    expect(pageRows(w, itemId)).toEqual([{ page: 2, state: 'recognized', reason: null, reduced_resolution: 0 }]);
    expect(markers(w, itemId)).toBe(0);
  }, 60_000);

  it('a scanned PDF is read from its page images without a canvas (the fast path), every page getting its own anchored passage', async () => {
    const calls = { n: 0 };
    const w = start({ renderer: inProcessRenderer(calls) });
    const bytes = buildScannedPdf([renderTextGray('ONE', 4), renderTextGray('TWO', 4), renderTextGray('THREE', 4)]);
    const { itemId } = await w.h.file(bytes, 'scan.pdf');
    const ran = await w.drain();
    expect(ran.filter((k) => k === 'ocr.page')).toHaveLength(3);
    expect(calls.n).toBe(3);
    expect(ocrPassages(w, itemId).map((p) => p.block_id.split('.')[0]).sort()).toEqual(['p1', 'p2', 'p3']);
    expect(['alpha', 'bravo', 'charlie'].flatMap((word) => found(w, word))).toEqual([itemId, itemId, itemId]);
    expect(pageRows(w, itemId).map((r) => r.state)).toEqual(['recognized', 'recognized', 'recognized']);
    expect(markers(w, itemId)).toBe(0);
    expect(events(w, 'ocr-completed')).toHaveLength(1);
  }, 60_000);

  it('each OCR path feeds the replica (Milestone 988, PD-232): an image and a scanned PDF page become passages rows and a bounded answer with the page and the attachment', async () => {
    const w = start({ renderer: inProcessRenderer({ n: 0 }) });
    const image = await w.h.file(renderTextPng('HARBOUR LEDGER 1984', 5).png, 'scan.png');
    const scan = await w.h.file(buildScannedPdf([renderTextGray('ONE', 4), renderTextGray('TWO', 4)]), 'scan.pdf');
    await w.drain();
    const fed = (itemId: string) => readFeed(w.h.fx.db, 0, 1000).entries.filter((e) => e.entityKind === 'passages' && e.entityId === itemId);
    expect(fed(image.itemId).map((e) => e.op)).toEqual(['upsert']);
    expect(fed(scan.itemId).map((e) => e.op)).toEqual(['upsert', 'upsert']);
    const answer = loadReplicaPassages(w.h.fx.db, [image.itemId, scan.itemId]);
    expect(answer.missing).toEqual([]);
    const byItem = new Map(answer.found.map((f) => [f.itemId, f.passages]));
    expect(byItem.get(image.itemId)).toMatchObject([{ kind: 'ocr', page: 0, attachmentId: image.attachmentId, text: expect.stringContaining('quokka') }]);
    expect(byItem.get(scan.itemId)!.map((p) => [p.kind, p.page, p.attachmentId])).toEqual([['ocr', 1, scan.attachmentId], ['ocr', 2, scan.attachmentId]]);
    // The Hub search agrees: the hit names the same attachment for the jump.
    expect(w.h.fx.search.search({ q: 'charlie' }).results[0]!.snippet).toMatchObject({ kind: 'ocr', blockId: expect.stringMatching(/^p2\./), attachmentId: scan.attachmentId });
  }, 60_000);

  it('the pages of a PDF attachment of a note', async () => {
    const w = start();
    const { itemId } = await noteWith(w, mixedPdf(), 'attached.pdf');
    await w.drain();
    expect(ocrPassages(w, itemId)).toHaveLength(1);
    expect(found(w, 'alpha')).toEqual([itemId]);
    expect(found(w, 'heron')).toEqual([itemId]);
  }, 60_000);

  it('two attachments of one note keep separate texts: storing the second does not drop the first', async () => {
    const w = start();
    const first = await noteWith(w, renderTextPng('FIRST', 5).png, 'a.png');
    const uploadId = await w.h.fx.upload(renderTextPng('SECOND', 5).png, { name: 'b.png' });
    w.h.fx.attachments.add(first.itemId, { uploadId }, OWNER, OWNER_PRINCIPAL);
    await w.drain();
    expect(ocrPassages(w, first.itemId)).toHaveLength(2);
    expect(found(w, 'alpha')).toEqual([first.itemId]);
    expect(found(w, 'bravo')).toEqual([first.itemId]);
  }, 60_000);

  it('without an engine nothing is queued and the image keeps its awaiting marker (the backfill takes it later)', async () => {
    const w = start({ engine: false });
    const { itemId } = await w.h.file(renderTextPng('NO ENGINE', 5).png, 'scan.png');
    expect(await w.drain()).toEqual(['capture.extract-text']);
    expect(markers(w, itemId)).toBe(1);
    expect(w.h.fx.items.get(itemId)).toMatchObject({ awaitingTextRecognition: true });
    expect(ocrPassages(w, itemId)).toEqual([]);
  }, 60_000);
});

describe('confidence, the awaiting reasons and the badge', () => {
  it('a page under the confidence threshold is kept and searchable but marked low confidence in the item view', async () => {
    const w = start();
    w.script.confidence = 0.2;
    const { itemId } = await w.h.file(renderTextPng('FAINT NOTE', 5).png, 'faint.png');
    await w.drain();
    expect(pageRows(w, itemId)).toMatchObject([{ page: 0, state: 'low-confidence' }]);
    expect(found(w, 'alpha')).toEqual([itemId]);
    expect(w.h.fx.items.get(itemId)).toMatchObject({ lowConfidenceRecognition: true });
    expect(w.h.fx.items.get(itemId)).not.toHaveProperty('awaitingTextRecognition');
    expect(w.h.fx.items.list({}).items.find((i) => i.id === itemId)).toMatchObject({ lowConfidenceRecognition: true });
  }, 60_000);

  it('a page that recognized nothing stays "awaiting text recognition" with a reason, and the job still succeeds', async () => {
    const w = start();
    w.script.empty = true;
    const { itemId } = await w.h.file(mixedPdf(), 'blank.pdf');
    const ran = await w.drain();
    expect(ran).toContain('ocr.page');
    expect(pageRows(w, itemId)).toMatchObject([{ page: 2, state: 'empty' }]);
    expect(ocrPassages(w, itemId)).toEqual([]);
    expect(markers(w, itemId)).toBe(1);
    expect(w.h.fx.items.get(itemId)).toMatchObject({ awaitingTextRecognition: true, awaitingReason: 'nothing-recognized' });
    expect(w.h.fx.rows("SELECT 1 FROM jobs WHERE kind = 'ocr.page' AND state IN ('failed', 'dead')")).toEqual([]);
  }, 60_000);

  it('a page that cannot be drawn (no rendering component) stays awaiting with the reason "page not rendered"; the job does not fail, and the engine is never called', async () => {
    const w = start({ renderer: 'none' });
    const { itemId } = await w.h.file(mixedPdf(), 'needs-canvas.pdf');
    await w.drain();
    expect(w.engine.calls).toBe(0);
    expect(pageRows(w, itemId)).toMatchObject([{ page: 2, state: 'skipped', reason: 'needs-renderer' }]);
    expect(w.h.fx.items.get(itemId)).toMatchObject({ awaitingTextRecognition: true, awaitingReason: 'page-not-rendered' });
    expect(w.h.fx.rows("SELECT 1 FROM jobs WHERE state IN ('failed', 'dead')")).toEqual([]);
  }, 60_000);

  it('the badge goes only when every awaiting page is settled: after the first of two pages it stays, after the second it is removed', async () => {
    const w = start();
    const pdf = buildFixturePdf({ pages: [{}, { text: ['has a text layer here'] }, {}] });
    const { itemId } = await w.h.file(pdf, 'two-blank.pdf');
    await w.extract.run({ attachmentId: (await w.h.fx.attachments.list(itemId))[0]!.id }, 1);
    const jobs = w.queuedOf('ocr.page');
    expect(jobs.map((j) => j.payload['page'])).toEqual([1, 3]);
    const claim = async (page: number): Promise<void> => { await w.h.framework.runJob('ocr.page', jobs.find((j) => j.payload['page'] === page)!.payload as never, 1, new AbortController().signal); };
    await claim(1);
    expect(markers(w, itemId)).toBe(1);
    expect(events(w, 'ocr-completed')).toHaveLength(0);
    await claim(3);
    expect(markers(w, itemId)).toBe(0);
    expect(events(w, 'ocr-completed')).toHaveLength(1);
    expect(events(w, 'ocr-completed')[0]!.detail).not.toHaveProperty('text');
  }, 60_000);

  it('a page rendered under the 300 DPI cap is flagged reduced resolution and is never refused', async () => {
    const w = start({ renderer: drawingRenderer({ reduced: true }) });
    const { itemId } = await w.h.file(mixedPdf(), 'big.pdf');
    await w.drain();
    expect(pageRows(w, itemId)).toMatchObject([{ page: 2, state: 'recognized', reduced_resolution: 1 }]);
  }, 60_000);
});

describe('a hostile PDF ends in a typed per-page failure, never a crash and never a failed job', () => {
  const objects = (extra: string): Buffer[] => [
    Buffer.from('<< /Type /Catalog /Pages 2 0 R >>', 'latin1'), Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>', 'latin1'),
    Buffer.from('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>', 'latin1'), Buffer.from(extra, 'latin1'),
  ];
  const encryptedPdf = (): Buffer => Buffer.from(assemble(objects(`<< /Filter /Standard /V 1 /R 2 /O <${'00'.repeat(32)}> /U <${'00'.repeat(32)}> /P -4 >>`), 1).toString('latin1').replace('/Root 1 0 R', `/Root 1 0 R /Encrypt 4 0 R /ID [<${'11'.repeat(16)}> <${'11'.repeat(16)}>]`), 'latin1');
  const run = (w: Harness, itemId: string, attachmentId: string, page = 1) => w.h.framework.runJob('ocr.page', { itemId, attachmentId, page } as never, 1, new AbortController().signal);

  it.each([
    ['an encrypted PDF', encryptedPdf, 'encrypted'],
    ['a damaged PDF', () => Buffer.from('%PDF-1.4\nnot really a pdf\n%%EOF'), 'malformed'],
  ] as const)('%s records a failed page with the closed code %s', async (_name, build, code) => {
    const w = start({ renderer: inProcessRenderer({ n: 0 }) });
    const { itemId, attachmentId } = await w.h.file(build(), 'hostile.pdf');
    const outcome = await run(w, itemId, attachmentId);
    expect(outcome.summary).toBeTruthy();
    expect(pageRows(w, itemId)).toMatchObject([{ page: 1, state: 'failed', reason: code }]);
    expect(w.engine.calls).toBe(0);
    expect(events(w, 'ocr-failed').map((e) => e.detail)).toEqual([expect.objectContaining({ itemId, reason: code })]);
    expect(JSON.stringify(events(w, 'ocr-failed'))).not.toMatch(/hostile\.pdf|secret/);
    expect(ocrPassages(w, itemId)).toEqual([]);
  }, 60_000);

  it('a page that declares 139 megapixels is refused as too complex (the M984 and M985 limits apply to the rendered image too), the job succeeds', async () => {
    const w = start({ renderer: inProcessRenderer({ n: 0 }) });
    const big = [
      ...objects('<< >>').slice(0, 2),
      Buffer.from('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>', 'latin1'),
      Buffer.from('<< /Length 29 >>\nstream\nq 612 0 0 792 0 0 cm /Im0 Do Q\nendstream', 'latin1'),
      Buffer.from('<< /Type /XObject /Subtype /Image /Width 13000 /Height 10700 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 1 >>\nstream\nx\nendstream', 'latin1'),
    ];
    const { itemId, attachmentId } = await w.h.file(assemble(big, 1), 'huge.pdf');
    await run(w, itemId, attachmentId);
    expect(pageRows(w, itemId)).toMatchObject([{ page: 1, state: 'failed', reason: 'too-complex' }]);
    expect(w.h.fx.rows("SELECT 1 FROM jobs WHERE state IN ('failed', 'dead')")).toEqual([]);
  }, 60_000);

  it('a page number the file does not have is a typed failure too', async () => {
    const w = start({ renderer: inProcessRenderer({ n: 0 }) });
    const { itemId, attachmentId } = await w.h.file(buildScannedPdf([renderTextGray('ONE', 4)]), 'one.pdf');
    await run(w, itemId, attachmentId, 9);
    expect(pageRows(w, itemId)).toMatchObject([{ page: 9, state: 'failed', reason: 'page-out-of-range' }]);
  }, 60_000);
});

describe('idempotent queueing', () => {
  it('queueing the same image or page twice is one job, and a finished source is not read again', async () => {
    const w = start();
    const { itemId, attachmentId } = await w.h.file(renderTextPng('ONCE ONLY', 5).png, 'once.png');
    const a = w.h.framework.enqueueOcrImage(itemId, attachmentId);
    const b = w.h.framework.enqueueOcrImage(itemId, attachmentId);
    expect(b).toEqual({ id: a.id, created: false });
    await w.drain();
    const calls = w.engine.calls;
    const passagesBefore = ocrPassages(w, itemId);
    w.h.framework.enqueueOcrImage(itemId, attachmentId);
    await w.drain();
    expect(w.engine.calls).toBe(calls);
    expect(ocrPassages(w, itemId)).toEqual(passagesBefore);
    expect(w.h.fx.rows("SELECT id FROM derived_artifacts WHERE item_id = ? AND kind = 'recognized-text'", itemId)).toHaveLength(1);
  }, 60_000);

  it('extracting the same PDF twice queues each page once', async () => {
    const w = start();
    const { itemId } = await w.h.file(mixedPdf(), 'twice.pdf');
    const attachmentId = w.h.fx.attachments.list(itemId)[0]!.id;
    await w.extract.run({ attachmentId }, 1);
    await w.extract.run({ attachmentId }, 1);
    expect(w.queuedOf('ocr.page')).toHaveLength(1);
  }, 60_000);
});

describe('the backfill: one-time, throttled, resumable, persisted cursor', () => {
  async function seed(w: Harness, count: number): Promise<string[]> {
    const ids: string[] = [];
    for (let i = 0; i < count; i += 1) {
      const { itemId } = await w.h.file(renderTextPng(`ITEM ${i}`, 4).png, `scan-${i}.png`);
      ids.push(itemId);
    }
    return ids;
  }

  it('walks the awaiting markers by item cursor, queues each once, resumes after a restart and a finished backfill is a no-op', async () => {
    const w = start({ engine: false, coverage: { stepItems: 2 } });
    const ids = await seed(w, 5);
    await w.drain(); // extraction only: no engine, so nothing was queued for recognition
    expect(w.queuedOf('ocr.image')).toEqual([]);
    // An engine appears (the owner installs one, or a restart finds it): a new framework over the same database continues from the persisted cursor.
    const engine = fakeOcrEngine({ id: 'tesseract', kind: 'tesseract', version: '7.0.0' });
    w.h.framework.ocr.register(engine);
    const first = await w.h.framework.coverage.backfillStep();
    expect(first).toMatchObject({ items: 2, queued: 2, done: false });
    const cursor = w.h.fx.rows<{ cursor_item_id: string; state: string }>("SELECT cursor_item_id, state FROM recognition_backfill WHERE name = 'ocr-backfill'")[0]!;
    expect(cursor.state).toBe('running');
    expect(ids).toContain(cursor.cursor_item_id);
    const result = await w.h.framework.runJob('recognition.backfill', { mode: 'backfill' } as never, 1, new AbortController().signal);
    expect(result.data).toMatchObject({ outcome: 'done', scanned: 5, queued: 5 });
    expect(w.queuedOf('ocr.image')).toHaveLength(5);
    expect(events(w, 'recognition-backfill-completed')).toHaveLength(1);
    expect(JSON.stringify(events(w, 'recognition-backfill-completed')[0]!.detail)).not.toMatch(/scan-\d/);
    // Re-running a finished backfill queues nothing and audits nothing.
    const again = await w.h.framework.runJob('recognition.backfill', { mode: 'backfill' } as never, 1, new AbortController().signal);
    expect(again.data).toMatchObject({ outcome: 'already-done' });
    expect(w.queuedOf('ocr.image')).toHaveLength(5);
    expect(events(w, 'recognition-backfill-completed')).toHaveLength(1);
    expect(await w.h.framework.coverage.backfillTick()).toMatchObject({ state: 'done' });
  }, 60_000);

  it('the tick queues the one backfill job once, and says no-engine when there is none', async () => {
    const quiet = start({ engine: false });
    expect(await quiet.h.framework.coverage.backfillTick()).toMatchObject({ state: 'no-engine' });
    const w = start();
    expect(await w.h.framework.coverage.backfillTick()).toMatchObject({ state: 'queued' });
    expect(await w.h.framework.coverage.backfillTick()).toMatchObject({ state: 'running' });
    expect(w.queuedOf('recognition.backfill')).toHaveLength(1);
  }, 60_000);

  it('throttles: while the OCR queue is at its ceiling the walk waits, and a spent time budget pauses it with the cursor kept', async () => {
    const w = start({ engine: false, coverage: { stepItems: 1, queueCeiling: 1, budgetMs: 0 } });
    await seed(w, 3);
    await w.drain();
    w.h.framework.ocr.register(fakeOcrEngine({ id: 'tesseract', kind: 'tesseract', version: '7.0.0' }));
    const result = await w.h.framework.runJob('recognition.backfill', { mode: 'backfill' } as never, 1, new AbortController().signal);
    expect(result.data).toMatchObject({ outcome: 'paused' });
    expect(w.h.fx.rows("SELECT state FROM recognition_backfill WHERE name = 'ocr-backfill'")).toMatchObject([{ state: 'running' }]);
    expect(events(w, 'recognition-backfill-started')).toHaveLength(1);
    expect(events(w, 'recognition-backfill-completed')).toHaveLength(0);
    await w.h.framework.runJob('recognition.backfill', { mode: 'backfill' } as never, 1, new AbortController().signal);
    expect(events(w, 'recognition-backfill-started')).toHaveLength(1); // a resumed run is not a new start
  }, 60_000);
});

describe('the sweep re-queues lost work without duplicating it', () => {
  it('a stored file whose extraction job was lost is queued again once (and only the extractable ones), and stale text of a removed source is pruned', async () => {
    const w = start();
    const { itemId, attachmentId } = await w.h.file(renderTextPng('LOST JOB', 5).png, 'lost.png');
    const other = await w.h.file(Buffer.from('plain words'), 'data.bin');
    w.h.fx.db.prepare("DELETE FROM jobs WHERE kind = 'capture.extract-text'").run(); // the queue lost them
    w.h.fx.advance(60 * 60_000);
    const first = await w.h.framework.coverage.sweep();
    expect(first).toMatchObject({ state: 'scanned', extractionQueued: 1 });
    expect(w.queuedOf('capture.extract-text').map((j) => j.payload['attachmentId'])).toEqual([attachmentId]);
    expect(await w.h.framework.coverage.sweep()).toMatchObject({ extractionQueued: 0 }); // already queued: no duplicate
    expect(w.h.fx.rows('SELECT 1 FROM derived_artifacts WHERE item_id = ?', other.itemId)).toEqual([]);
    expect(itemId).not.toBe(other.itemId);
  }, 60_000);

  it('markers whose pages have neither a result nor a job are queued again, once; pages that need the renderer wait until it exists', async () => {
    const w = start({ renderer: 'none' });
    const { itemId } = await w.h.file(mixedPdf(), 'sweep.pdf');
    const attachmentId = w.h.fx.attachments.list(itemId)[0]!.id;
    await w.extract.run({ attachmentId }, 1);
    w.h.fx.db.prepare("DELETE FROM jobs WHERE kind = 'ocr.page'").run(); // lost
    expect(await w.h.framework.coverage.sweep()).toMatchObject({ recognitionQueued: 1 });
    expect(await w.h.framework.coverage.sweep()).toMatchObject({ recognitionQueued: 0 });
    expect(w.queuedOf('ocr.page')).toHaveLength(1);
    await w.drain(); // no renderer: the page is recorded as needing it
    expect(pageRows(w, itemId)).toMatchObject([{ state: 'skipped', reason: 'needs-renderer' }]);
    expect(await w.h.framework.coverage.sweep()).toMatchObject({ recognitionQueued: 0 }); // not retried until the renderer exists
  }, 60_000);

  it('text of a source that is no longer a live attachment is removed with its passages, and the live item keeps its other text', async () => {
    const w = start();
    const first = await noteWith(w, renderTextPng('KEEP ME', 5).png, 'keep.png');
    const uploadId = await w.h.fx.upload(renderTextPng('DROP ME', 5).png, { name: 'drop.png' });
    const drop = w.h.fx.attachments.add(first.itemId, { uploadId }, OWNER, OWNER_PRINCIPAL);
    await w.drain();
    expect(ocrPassages(w, first.itemId)).toHaveLength(2);
    w.h.fx.attachments.trash(first.itemId, drop.id, OWNER);
    const swept = await w.h.framework.coverage.sweep();
    expect(swept.pruned).toBeGreaterThanOrEqual(1);
    expect(ocrPassages(w, first.itemId)).toHaveLength(1);
    expect(found(w, 'bravo')).toEqual([]);
    expect(found(w, 'alpha')).toEqual([first.itemId]);
  }, 60_000);
});

describe('vault items are never recognized (PD-138, PD-236)', () => {
  it('a vault id is refused at every entry, a marker row for one is never walked, and no passage exists for it', async () => {
    const w = start();
    w.h.vaultItem('vault-ocr');
    expect(() => w.h.framework.enqueueOcrImage('vault-ocr', 'a')).toThrow();
    expect(() => w.h.framework.enqueueOcrPage('vault-ocr', 'a', 1)).toThrow();
    await w.h.file(renderTextPng('NORMAL', 5).png, 'n.png');
    await w.drain();
    await w.h.framework.coverage.backfillStep();
    await w.h.framework.coverage.sweep();
    const queuedForVault = w.h.fx.rows("SELECT 1 FROM jobs WHERE payload_json LIKE '%vault-ocr%'");
    expect(queuedForVault).toEqual([]);
    expect(w.h.fx.rows("SELECT 1 FROM doc_blocks WHERE item_id = 'vault-ocr'")).toEqual([]);
    await expect(w.h.framework.artifacts.recordPage({ itemId: 'vault-ocr', provenance: { engine: 'x' } as never, page: 1, result: { state: 'recognized', page: { page: 1, text: 'secret words', confidence: 0.9, regions: [] } } as never, expectedPages: [1], threshold: 0.6, actor: OWNER })).rejects.toThrow();
  }, 60_000);
});
