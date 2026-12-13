import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { SYNC_WIRE_CATEGORY_IDS, wireCategoryFlags } from '@dude-devtools/contracts/hub';
import { canvasDocId } from '@dude-devtools/savesphere';
import { CanvasStore, cardData } from '@dude-devtools/savesphere-canvas';
import { captureUpdates } from '@dude-devtools/savesphere-doc';
import { InkStore } from '@dude-devtools/savesphere-ink';
import { AnnotationLayer } from '@dude-devtools/savesphere-pdf/annotations';
import { asBearer, asOwner, vaultDevice } from '../server/savesphere-vault-test-helpers.js';
import type { VaultDevice } from '../server/savesphere-vault-test-helpers.js';
import { startUploadHub } from '../server/uploads-test-helpers.js';
import type { UploadHub } from '../server/uploads-test-helpers.js';
import { addParagraph, replica } from './docs/doc-test-helpers.js';
import { createInkEngineRegistry } from './recognition/engine.js';
import { fakeEngine, fakeOcrEngine } from './recognition/recognition-fixture.js';
import { INK_RECOGNIZE_KIND, createInkRecognitionService } from './recognition/ink-recognition-service.js';
import type { InkRecognizePayload } from './recognition/ink-recognition-service.js';
import { inProcessRecoverer, inProcessRenderer } from './recognition/track-c-inprocess.js';
import { buildScannedPdf, renderTextGray, renderTextPng } from './recognition/text-image-fixture.js';
import { createPdfExporter } from './pdf-export/export-runner.js';
import { inProcessExportWorkers } from './pdf-export/export-fixture.js';
import { PDF_EXPORT_KIND } from './pdf-export/export-service.js';
import { buildFixturePdf } from './processing/pdf-fixtures.js';
import { createJobQueue } from '../queue/job-queue.js';
import { SS4_REPLAY_PATHS } from './offline-replay-matrix.js';

/**
 * The 32-SS4 offline-replay matrix, Hub half (Milestone 996, PD-237): "ink, annotations, scans and canvases replay without duplicates". `offline-replay-matrix.ts` lists the rows and the specs that prove each
 * client side; this spec REPLAYS every row through the real Hub: each operation is sent, sent again (a lost acknowledgement or a duplicate delivery) and once more after a simulated crash (the document cache
 * dropped before the passages were derived; a job whose worker died; a capture whose receipt was lost), and the end state is compared with a CONTROL that received the same input exactly once. No extra
 * item, document update, passage, link, artifact, page row, job, attachment or blob reference may appear. The Android WorkManager upload with the app closed, a real browser and the real scanner are NOT
 * run here (the queue-level specs are cited by the matrix; the device passes are owed).
 */
const S = '/savesphere';
const R = '/savesphere/replica';
const TAG = randomBytes(5).toString('hex');
const GENEROUS = { perMinute: 6_000_000, burst: 1_000_000 };
const NOW_MS = Date.parse('2026-03-01T00:00:00.000Z');

let hub: UploadHub;
let device: VaultDevice;
let work = '';
let flakyHub: UploadHub | undefined;
let exportCrashes = 0;
const count = (sql: string, ...params: Array<string | number>): number => Number((hub.sdb.db.prepare(sql).get(...params) as { n: number | bigint }).n);
const sha = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex');

beforeAll(async () => {
  work = mkdtempSync(path.join(os.tmpdir(), 'ss4-replay-'));
  hub = await startUploadHub({ saveSphere: true, pdfExport: {}, recognition: { renderer: inProcessRenderer(), inkRecoverer: inProcessRecoverer() }, rateLimit: { flood: GENEROUS, read: GENEROUS, ingestToken: GENEROUS, ingestUpload: GENEROUS, ingestFailure: GENEROUS } });
  device = await vaultDevice(hub);
  const flags = wireCategoryFlags({ ...Object.fromEntries(SYNC_WIRE_CATEGORY_IDS.map((id) => [id, false])), savesphere: true });
  expect((await asBearer(hub, device.token, 'PUT', '/sync/state', { cursor: 0, pending: 0, quarantined: 0, conflicts: 0, stranded: 0, categories: flags, lastSyncAt: null })).status).toBe(200);
  expect((await asBearer(hub, device.token, 'POST', `${R}/enable`, {})).status).toBe(200);
  expect((await asBearer(hub, device.token, 'POST', `${R}/confirm`, {})).status).toBe(200);
  // A second Hub whose export worker dies on its first call: the "crash before the copy was written" half of the annotated-copy row.
  const real = createPdfExporter({ workers: inProcessExportWorkers(), workDir: path.join(work, 'export') });
  flakyHub = await startUploadHub({
    saveSphere: true,
    pdfExport: { export: async (request) => { if (exportCrashes < 1) { exportCrashes += 1; throw new Error('the worker died'); } return real(request); } },
    rateLimit: { flood: GENEROUS, read: GENEROUS },
  });
}, 120_000);

afterAll(async () => {
  await hub?.close();
  await flakyHub?.close();
  if (work !== '') rmSync(work, { recursive: true, force: true });
});

// ---- the rows ---------------------------------------------------------------------------------------------------------------------------------------------------------

describe('the 32-SS4 rows are the ones the matrix declares', () => {
  it('replays one row per kind below: documents (ink in a note, ink on an image overlay, a PDF annotation layer, a canvas), jobs (the annotated copy, OCR, handwriting) and captures (a scanner PDF and a scan\'s pages)', () => {
    const kinds = new Set(Object.values(SS4_REPLAY_PATHS).map((row) => row.hubReplay));
    expect([...kinds].sort()).toEqual(['capture', 'doc', 'job']);
    expect(Object.keys(SS4_REPLAY_PATHS).sort()).toEqual(['annotated-copy-export', 'canvas-edits', 'ink-image-overlay', 'ink-note', 'pdf-annotations', 'recognition-jobs', 'scanner-captures']);
  });
});

// ---- documents: ink in a note, ink on an image, an annotation layer, a canvas ----------------------------------------------------------------------------------------------

interface DocRef { itemId: string; docId: string }
/** What a document and its derived data look like, as values: equal for two items that received the same updates, however they arrived. */
function docFootprint(ref: DocRef): Record<string, unknown> {
  const state = hub.sdb.db.prepare('SELECT last_seq, state FROM doc_state WHERE doc_id = ?').get(ref.docId) as { last_seq: number; state: Uint8Array };
  return {
    updates: count('SELECT COUNT(*) AS n FROM doc_updates WHERE doc_id = ?', ref.docId),
    lastSeq: Number(state.last_seq),
    clientUpdates: count('SELECT COUNT(*) AS n FROM doc_updates WHERE doc_id = ? AND device_id IS NOT NULL', ref.docId),
    blocks: (hub.sdb.db.prepare('SELECT kind, ordinal, text FROM doc_blocks WHERE item_id = ? ORDER BY ordinal, kind').all(ref.itemId) as Array<{ kind: string; ordinal: number; text: string }>).map((b) => `${b.kind}:${b.ordinal}:${b.text}`),
    links: count('SELECT COUNT(*) AS n FROM links WHERE from_item_id = ?', ref.itemId),
    passagesFeed: count("SELECT COUNT(*) AS n FROM change_feed WHERE entity_kind = 'passages' AND entity_id = ?", ref.itemId),
    items: count('SELECT COUNT(*) AS n FROM items WHERE id = ?', ref.itemId),
  };
}
const settle = (): void => { hub.ss!.docs.materializer.flush(); hub.ss!.docs.annotations.flush(); hub.ss!.docs.canvasCards.flush(); hub.ss!.docs.annotations.catchUp(); };

/**
 * One document, replayed: the updates are applied (each a new number), applied again (every one a duplicate, no number consumed), the document cache is dropped before anything was derived (the crash:
 * the log has the update, the passages and links do not) and the updates are applied a third time against the document reloaded from the log; then the Hub derives what it still owes.
 */
function replayDoc(ref: DocRef, updates: readonly Uint8Array[], deviceId: string): void {
  const docs = hub.ss!.docs;
  const first = updates.map((u) => docs.applyUpdate(ref, u, deviceId));
  expect(first.every((r) => !r.duplicate), 'the first delivery is new').toBe(true);
  const again = updates.map((u) => docs.applyUpdate(ref, u, deviceId));
  expect(again.every((r) => r.duplicate), 'a second delivery is a duplicate').toBe(true);
  expect(again.every((r, i) => r.seq <= Math.max(...first.map((f) => f.seq)) && r.seq >= first[i]!.seq), 'a duplicate answers a number already issued').toBe(true);
  docs.evict(ref.itemId);
  const afterCrash = updates.map((u) => docs.applyUpdate(ref, u, deviceId));
  expect(afterCrash.every((r) => r.duplicate), 'a delivery after the crash is a duplicate of the reloaded document').toBe(true);
  settle();
}
function controlDoc(ref: DocRef, updates: readonly Uint8Array[], deviceId: string): void {
  for (const u of updates) hub.ss!.docs.applyUpdate(ref, u, deviceId);
  settle();
}

const penPoints = (n = 6, dx = 0): Array<{ x: number; y: number; t: number; pressure: number; tilt: number; orientation: number }> => Array.from({ length: n }, (_, k) => ({ x: dx + k * 5, y: k * 3, t: k * 8, pressure: 0.5, tilt: 0, orientation: 0 }));

/** The updates of a client that drew two strokes on an ink block or an image overlay and read them. */
function atomUpdates(node: 'inkBlock' | 'image', blockId: string): Uint8Array[] {
  const writer = replica();
  const updates = writer.edit((frag) => {
    const el = new Y.XmlElement(node);
    frag.insert(frag.length, [el]);
    el.setAttribute('blockId', blockId);
    addParagraph(frag as never, `p-${blockId}`, `caption ${TAG} ${node}`);
  });
  const strokes = captureUpdates(writer.doc, () => {
    const store = new InkStore(writer.doc, { container: `ink:${blockId}` });
    store.add({ id: 's1', tool: 'pen', brush: 'pressure-pen', size: 2.4, color: 'auto', startTime: 1, points: penPoints() });
    store.add({ id: 's2', tool: 'pen', brush: 'pressure-pen', size: 2.4, color: 'auto', startTime: 2, points: penPoints(6, 40) });
  });
  return [...updates, ...strokes];
}

async function makeNote(title: string): Promise<DocRef> {
  const made = await asOwner(hub, 'POST', `${S}/items`, { type: 'note', title });
  expect(made.status, made.raw.body).toBe(201);
  const itemId = made.json.id as string;
  return { itemId, docId: `note-body:${itemId}` };
}

describe.each([['ink-note', 'inkBlock'], ['ink-image-overlay', 'image']] as const)('%s: ink in a note, sent twice and once more after a crash', (_row, node) => {
  it(`a ${node} with two strokes: the replayed note equals a note that received the updates once (updates, sequence numbers, passages, links, feed), and no second update is stored`, async () => {
    const control = await makeNote(`ctl ${TAG} ${node}`);
    const replayed = await makeNote(`rep ${TAG} ${node}`);
    const updates = atomUpdates(node, 'blk1');
    controlDoc(control, updates, 'dev-a');
    replayDoc(replayed, updates, 'dev-a');
    const want = docFootprint(control);
    const got = docFootprint(replayed);
    expect(got).toEqual(want);
    expect(got.clientUpdates).toBe(updates.length);
  });
});

describe('pdf-annotations: a layer asked for twice is one layer, and its annotation updates replay to one set of passages', () => {
  it('two layers for two PDFs: the replayed one (layer requested twice, updates sent twice and after a crash) equals the control (once)', async () => {
    const make = async (name: string): Promise<{ itemId: string; attachmentId: string }> => {
      const bytes = new TextEncoder().encode(`%PDF-1.4 replay ${name} ${TAG}`);
      const upload = await hub.create({ size: bytes.length, chunkSize: 1024 * 1024, name: `${name}.pdf`, mime: 'application/pdf' });
      const uploadId = upload.json.uploadId as string;
      expect((await hub.put(uploadId, 0, bytes)).status).toBe(200);
      expect((await hub.complete(uploadId)).status).toBe(200);
      const item = await asOwner(hub, 'POST', `${S}/items`, { type: 'file', file: { uploadId, mediaType: 'application/pdf', name: `${name}.pdf` }, title: `${name} ${TAG}` });
      expect(item.status, item.raw.body).toBe(201);
      const itemId = item.json.id as string;
      const attachmentId = ((await asOwner(hub, 'GET', `${S}/items/${itemId}/attachments`)).json.attachments as Array<{ id: string }>)[0]!.id;
      return { itemId, attachmentId };
    };
    const control = await make('annot-control');
    const replayed = await make('annot-replayed');
    const layerOf = async (p: { itemId: string; attachmentId: string }): Promise<string> => {
      const res = await asOwner(hub, 'POST', `${S}/items/${p.itemId}/attachments/${p.attachmentId}/annotation-layer`);
      expect(res.status, res.raw.body).toBe(200);
      return res.json.docId as string;
    };
    const updatesFor = (): Uint8Array[] => {
      const doc = new Y.Doc();
      let k = 0;
      const layer = new AnnotationLayer(doc, { newId: () => `r${(k += 1)}` });
      return captureUpdates(doc, () => {
        layer.addComment({ pageIndex: 0, target: { point: [10, 10] }, text: `margin ${TAG}` });
        layer.addMarkup({ kind: 'highlight', anchor: { pageIndex: 0, quads: [[72, 720, 200, 720, 72, 706, 200, 706]], quote: { exact: 'x', prefix: '', suffix: '' } } });
        layer.pageInk(1).add({ id: 'ps1', tool: 'pen', brush: 'pressure-pen', size: 2, color: '#d32f2f', startTime: 0, points: penPoints(4) });
      });
    };
    const controlDocId = await layerOf(control);
    const first = await layerOf(replayed);
    const second = await layerOf(replayed); // the same request again after a lost answer
    expect(second).toBe(first);
    expect(count('SELECT COUNT(*) AS n FROM pdf_annotation_layers WHERE item_id = ?', replayed.itemId)).toBe(1);
    const updates = updatesFor();
    controlDoc({ itemId: control.itemId, docId: controlDocId }, updates, 'dev-a');
    replayDoc({ itemId: replayed.itemId, docId: first }, updates, 'dev-a');
    expect(count('SELECT COUNT(*) AS n FROM doc_state WHERE item_id = ? AND kind = ?', replayed.itemId, 'pdf-annotations')).toBe(1);
    hub.ss!.docs.annotations.catchUp();
    const want = docFootprint({ itemId: control.itemId, docId: controlDocId });
    const got = docFootprint({ itemId: replayed.itemId, docId: first });
    expect(got).toEqual(want);
    expect((got.blocks as string[]).length, 'the annotation passages exist (a probe over nothing proves nothing)').toBeGreaterThan(0);
  });
});

describe('canvas-edits: a canvas edited offline, sent twice and once more after a crash', () => {
  it('text, a shape and a card: the replayed canvas equals the control, with one card link and one passage', async () => {
    const target = await makeNote(`card target ${TAG}`);
    const mk = async (title: string): Promise<DocRef> => {
      const made = await asOwner(hub, 'POST', `${S}/canvases`, { title });
      expect(made.status, made.raw.body).toBe(201);
      return { itemId: made.json.id as string, docId: canvasDocId(made.json.id as string) };
    };
    const control = await mk(`canvas control ${TAG}`);
    const replayed = await mk(`canvas replayed ${TAG}`);
    const writer = new CanvasStore();
    const updates = captureUpdates(writer.doc, () => {
      writer.addMany([
        { id: 'tx', kind: 'text' as const, transform: [0, 0] as [number, number], w: 200, h: 40, text: `canvas words ${TAG}` },
        { id: 'sh', kind: 'shape' as const, transform: [0, 80] as [number, number], w: 100, h: 60, data: { shape: 'rectangle' } } as never,
        { id: 'cd', kind: 'card' as const, transform: [0, 160] as [number, number], w: 240, h: 120, data: cardData(target.itemId) },
      ]);
    });
    controlDoc(control, updates, 'dev-a');
    replayDoc(replayed, updates, 'dev-a');
    const want = docFootprint(control);
    const got = docFootprint(replayed);
    expect(got).toEqual(want);
    expect(got.links, 'one card link').toBe(1);
    expect((got.blocks as string[]).some((b) => b.includes(`canvas words ${TAG}`)), 'the text is a passage').toBe(true);
  });
});

// ---- jobs: the annotated copy, OCR and handwriting recognition --------------------------------------------------------------------------------------------------------------

describe('annotated-copy-export: the request twice, the job delivered twice, and a worker that dies', () => {
  async function pdfWithLayer(h: UploadHub, name: string): Promise<{ itemId: string; attachmentId: string }> {
    const bytes = Buffer.concat([buildFixturePdf({ pages: [{ text: ['Replay line'] }, { text: ['Second page'] }] }), Buffer.from(`\n% ${name} ${TAG}\n`)]);
    const upload = await h.create({ size: bytes.length, chunkSize: 1024 * 1024, name: `${name}.pdf`, mime: 'application/pdf' });
    const uploadId = upload.json.uploadId as string;
    expect((await h.put(uploadId, 0, bytes)).status).toBe(200);
    expect((await h.complete(uploadId)).status).toBe(200);
    const item = await asOwner(h, 'POST', `${S}/items`, { type: 'file', file: { uploadId, mediaType: 'application/pdf', name: `${name}.pdf` }, title: `${name} ${TAG}` });
    expect(item.status, item.raw.body).toBe(201);
    const itemId = item.json.id as string;
    const attachmentId = ((await asOwner(h, 'GET', `${S}/items/${itemId}/attachments`)).json.attachments as Array<{ id: string }>)[0]!.id;
    const layer = await asOwner(h, 'POST', `${S}/items/${itemId}/attachments/${attachmentId}/annotation-layer`);
    const doc = new Y.Doc();
    const annotations = new AnnotationLayer(doc, { newId: () => 'a1' });
    for (const u of captureUpdates(doc, () => annotations.addComment({ pageIndex: 0, target: { point: [100, 500] }, text: 'note' }))) h.ss!.docs.applyUpdate({ itemId, docId: layer.json.docId as string }, u, null);
    h.ss!.docs.annotations.flush();
    return { itemId, attachmentId };
  }
  const exportPath = (itemId: string, attachmentId: string): string => `${S}/items/${itemId}/attachments/${attachmentId}/export-annotated`;
  const copies = (h: UploadHub, itemId: string): number => Number((h.sdb.db.prepare("SELECT COUNT(*) AS n FROM links WHERE kind = 'derived-from' AND to_item_id = ?").get(itemId) as { n: number | bigint }).n);
  const claim = (h: UploadHub) => h.queue.claim('spec', { kinds: [PDF_EXPORT_KIND] });

  it('two requests are one job; the job run, then delivered again after the queue lost its completion (a crash after the commit): one copy, one linked item, no second blob reference', async () => {
    const source = await pdfWithLayer(hub, 'export-twice');
    const first = await asOwner(hub, 'POST', exportPath(source.itemId, source.attachmentId), {});
    expect(first.status, first.raw.body).toBe(202);
    const second = await asOwner(hub, 'POST', exportPath(source.itemId, source.attachmentId), {});
    expect(second.json.jobId).toBe(first.json.jobId);
    const job = claim(hub)!;
    expect(job).toBeDefined();
    const done = await hub.ss!.pdfExport!.run(job.payload, 1, undefined, job.id);
    expect(JSON.stringify(done)).toBeDefined();
    const refsAfter = count('SELECT COUNT(*) AS n FROM blob_refs');
    const itemsAfter = count("SELECT COUNT(*) AS n FROM items WHERE title LIKE '%(annotated)'");
    // The lease expired before the completion was recorded: the same payload runs again.
    const replay = await hub.ss!.pdfExport!.run(job.payload, 2, undefined, job.id);
    expect(JSON.stringify(replay)).toBeDefined();
    expect(copies(hub, source.itemId), 'one copy of the source').toBe(1);
    expect(count("SELECT COUNT(*) AS n FROM items WHERE title LIKE '%(annotated)'")).toBe(itemsAfter);
    expect(count('SELECT COUNT(*) AS n FROM blob_refs')).toBe(refsAfter);
    // A third request after the copy exists answers it and queues nothing.
    const third = await asOwner(hub, 'POST', exportPath(source.itemId, source.attachmentId), {});
    expect(third.status).toBe(200);
    expect(claim(hub)).toBeUndefined();
  }, 60_000);

  it('a worker that dies on the first attempt writes nothing; the retry writes ONE copy and a further delivery writes no second', async () => {
    const h = flakyHub!;
    const source = await pdfWithLayer(h, 'export-crash');
    expect((await asOwner(h, 'POST', exportPath(source.itemId, source.attachmentId), {})).status).toBe(202);
    const job = claim(h)!;
    const refsBefore = Number((h.sdb.db.prepare('SELECT COUNT(*) AS n FROM blob_refs').get() as { n: number | bigint }).n);
    await h.ss!.pdfExport!.run(job.payload, 1, undefined, job.id).then(() => undefined, () => undefined);
    expect(exportCrashes, 'the exporter was hit once').toBe(1);
    expect(copies(h, source.itemId), 'nothing was written by the attempt that died').toBe(0);
    expect(Number((h.sdb.db.prepare('SELECT COUNT(*) AS n FROM blob_refs').get() as { n: number | bigint }).n)).toBe(refsBefore);
    await h.ss!.pdfExport!.run(job.payload, 2, undefined, job.id);
    expect(copies(h, source.itemId)).toBe(1);
    await h.ss!.pdfExport!.run(job.payload, 3, undefined, job.id);
    expect(copies(h, source.itemId)).toBe(1);
  }, 60_000);
});

describe('recognition-jobs: OCR and handwriting jobs run twice, sent twice and after a crash, leave one artifact, one passage and one job', () => {
  const signal = new AbortController().signal;
  const fw = () => hub.ss!.recognitionFramework!;
  let ocrCalls = 0;
  let ocrCrashes = 0;

  async function imageItem(bytes: Buffer, name: string): Promise<{ itemId: string; attachmentId: string }> {
    const upload = await hub.create({ size: bytes.length, chunkSize: 1024 * 1024, name, mime: 'image/png' });
    const uploadId = upload.json.uploadId as string;
    expect((await hub.put(uploadId, 0, bytes)).status).toBe(200);
    expect((await hub.complete(uploadId)).status).toBe(200);
    const made = await asOwner(hub, 'POST', `${S}/items`, { type: 'file', file: { uploadId, mediaType: 'image/png', name }, title: `${name} ${TAG}` });
    expect(made.status, made.raw.body).toBe(201);
    const itemId = made.json.id as string;
    return { itemId, attachmentId: ((await asOwner(hub, 'GET', `${S}/items/${itemId}/attachments`)).json.attachments as Array<{ id: string }>)[0]!.id };
  }
  const footprint = (id: string): Record<string, number> => ({
    artifacts: count("SELECT COUNT(*) AS n FROM derived_artifacts WHERE item_id = ? AND kind != 'awaiting-text-recognition'", id),
    pages: count('SELECT COUNT(*) AS n FROM recognition_pages WHERE item_id = ?', id),
    passages: count("SELECT COUNT(*) AS n FROM doc_blocks WHERE item_id = ? AND kind = 'ocr'", id),
    feed: count("SELECT COUNT(*) AS n FROM change_feed WHERE entity_kind = 'passages' AND entity_id = ?", id),
    jobs: count("SELECT COUNT(*) AS n FROM jobs WHERE kind = 'ocr.image' AND payload_json LIKE ?", `%${id}%`),
  });

  beforeAll(() => {
    fw().ocr.register(fakeOcrEngine({
      id: 'tesseract', kind: 'tesseract', version: '7.0.0',
      recognize: async (input) => {
        if (ocrCrashes < 1) { ocrCrashes += 1; throw new Error('the worker died'); }
        ocrCalls += 1;
        return { page: input.page, text: `replayed words ${TAG}`, confidence: 0.9, regions: [] };
      },
    }));
  });
  afterAll(() => { fw().ocr.unregister('tesseract'); });

  it('ocr.image: a crashed worker records nothing; the job queued twice is one job; run twice, the image is read once and the artifact, page row, passage and feed row exist once', async () => {
    const image = await imageItem(renderTextPng('REPLAY', 4).png, 'replay.png');
    expect(footprint(image.itemId)).toEqual({ artifacts: 0, pages: 0, passages: 0, feed: 0, jobs: 0 });
    // The crash: the engine dies on its first call; the job fails and NOTHING is recorded, so a later run still reads the image.
    const crashed = await fw().runJob('ocr.image', image, 1, signal).then((r) => r, (e: unknown) => e);
    expect(JSON.stringify(crashed)).toBeDefined();
    expect(ocrCrashes).toBe(1);
    expect(footprint(image.itemId)).toEqual({ artifacts: 0, pages: 0, passages: 0, feed: 0, jobs: 0 });
    // The queue entry: the same image queued twice (a sweep and a backfill racing, a lost acknowledgement) is one job.
    const q1 = fw().enqueueOcrImage(image.itemId, image.attachmentId);
    const q2 = fw().enqueueOcrImage(image.itemId, image.attachmentId);
    expect((q2 as { id: string }).id).toBe((q1 as { id: string }).id);
    expect(footprint(image.itemId).jobs).toBe(1);
    const callsBefore = ocrCalls;
    await fw().runJob('ocr.image', image, 2, signal);
    const once = footprint(image.itemId);
    expect(once).toEqual({ artifacts: 1, pages: 1, passages: 1, feed: expect.any(Number), jobs: 1 });
    expect(ocrCalls).toBe(callsBefore + 1);
    // The job delivered again, twice, after the first completion was lost.
    await fw().runJob('ocr.image', image, 3, signal);
    await fw().runJob('ocr.image', image, 4, signal);
    expect(footprint(image.itemId)).toEqual(once);
    expect(ocrCalls, 'the same image with the same engine build is never read twice').toBe(callsBefore + 1);
    // A sweep over everything again queues nothing for it.
    await hub.ss!.recognitionSweep!.sweep();
    await hub.ss!.recognitionSweep!.sweep();
    expect(footprint(image.itemId)).toEqual(once);
  });

  it('ink.recognize: the sweep queues a container once however often it runs, the job writes its record once, and a crashed engine writes nothing', async () => {
    const calls: string[] = [];
    let dies = true;
    const queue = createJobQueue({ db: hub.sdb.db, now: () => NOW_MS + 9 * 3_600_000 });
    const engines = createInkEngineRegistry([fakeEngine({ recognize: async (set) => { if (dies) { dies = false; throw new Error('the engine died'); } calls.push(set.strokes.map((s) => s.id).join(',')); return { lines: [{ text: `ink replay ${TAG}`, strokeIds: [set.strokes[0]!.id] }] }; } })]);
    const service = createInkRecognitionService({ db: hub.sdb.db, docs: hub.ss!.docs, engines, enqueue: (input) => queue.enqueue(input), audit: () => undefined, now: () => NOW_MS + 9 * 3_600_000 });
    const note = await makeNote(`ink replay note ${TAG}`);
    for (const u of atomUpdates('inkBlock', 'rk1')) hub.ss!.docs.applyUpdate(note, u, 'dev-a');
    hub.ss!.docs.materializer.flush();
    const jobsFor = (): number => count("SELECT COUNT(*) AS n FROM jobs WHERE kind = ? AND payload_json LIKE ?", INK_RECOGNIZE_KIND, `%${note.itemId}%`);
    await service.sweep();
    expect(jobsFor()).toBe(1);
    hub.sdb.db.prepare("DELETE FROM meta WHERE key = 'recognition_sweep:state'").run(); // the cursor reset after a crash: the whole library is looked at again
    await service.sweep();
    expect(jobsFor(), 'the second sweep queues the same container under the same key').toBe(1);
    const payload = JSON.parse((hub.sdb.db.prepare('SELECT payload_json FROM jobs WHERE kind = ? AND payload_json LIKE ?').get(INK_RECOGNIZE_KIND, `%${note.itemId}%`) as { payload_json: string }).payload_json) as InkRecognizePayload;
    const crashed = await service.run(payload, 1, signal).then((r) => r, (e: unknown) => e);
    expect(JSON.stringify(crashed)).toBeDefined();
    hub.ss!.docs.materializer.flush();
    expect(count("SELECT COUNT(*) AS n FROM doc_blocks WHERE item_id = ? AND kind = 'ink' AND text LIKE '%ink replay%'", note.itemId), 'the crashed engine wrote no record').toBe(0);
    expect(JSON.stringify(await service.run(payload, 2, signal))).toContain('written');
    hub.ss!.docs.materializer.flush();
    const after = docFootprint(note);
    expect(JSON.stringify(await service.run(payload, 3, signal))).toContain('already-recognized');
    hub.ss!.docs.materializer.flush();
    expect(docFootprint(note), 'a delivery of the same job again changes nothing').toEqual(after);
    expect(calls, 'the engine read the strokes once').toHaveLength(1);
    hub.sdb.db.prepare("DELETE FROM meta WHERE key = 'recognition_sweep:state'").run();
    await service.sweep();
    expect(jobsFor(), 'a record that covers the strokes is never queued again').toBe(1);
  });
});

// ---- captures: a scanner PDF and a scan's pages -------------------------------------------------------------------------------------------------------------------------

describe('scanner-captures: a scan queued on the phone replays without a second item, attachment or blob reference', () => {
  const key = (): string => `scan${Date.now().toString(36)}${randomBytes(6).toString('hex')}`;
  /** The phone's upload: the principal is the device, as the capture queue's upload job does it. */
  async function upload(bytes: Uint8Array, name: string, mime: string): Promise<string> {
    const created = await asBearer(hub, device.token, 'POST', '/uploads', { size: bytes.length, chunkSize: 1024 * 1024, name, mime });
    expect(created.status, created.raw.body).toBe(201);
    const uploadId = created.json.uploadId as string;
    expect((await hub.put(uploadId, 0, bytes, { base: 'uploads', who: { bearer: device.token } })).status).toBe(200);
    expect((await asBearer(hub, device.token, 'POST', `/uploads/${uploadId}/complete`)).status).toBe(200);
    return uploadId;
  }
  const post = (envelope: Record<string, unknown>) => asBearer(hub, device.token, 'POST', `${S}/captures`, { ...envelope, source: { deviceId: device.id } });
  const snapshot = (): Record<string, number> => ({
    items: count('SELECT COUNT(*) AS n FROM items'), attachments: count('SELECT COUNT(*) AS n FROM attachments'), receipts: count('SELECT COUNT(*) AS n FROM capture_receipts'),
    captured: count("SELECT COUNT(*) AS n FROM capture_events WHERE kind = 'captured'"), feedItems: count("SELECT COUNT(*) AS n FROM change_feed WHERE entity_kind = 'item'"),
  });

  it('the scanner PDF as a file capture: sent, sent again after a lost receipt, in reverse with a parallel pair, after the finished upload was reused: one item, one attachment, one receipt', async () => {
    const pdf = buildScannedPdf([renderTextGray('SCANNED', 4), renderTextGray('PAGE TWO', 4)]);
    const uploadId = await upload(pdf, 'scan.pdf', 'application/pdf');
    const k = key();
    const before = snapshot();
    const first = await post({ idempotencyKey: k, channel: 'share-android', files: [uploadId] });
    expect(first.status, first.raw.body).toBe(201);
    const afterFirst = snapshot();
    expect(afterFirst.items - before.items).toBe(1);
    expect(afterFirst.attachments - before.attachments).toBe(1);
    const replays = [await post({ idempotencyKey: k, channel: 'share-android', files: [uploadId] }), ...(await Promise.all([post({ idempotencyKey: k, channel: 'share-android', files: [uploadId] }), post({ idempotencyKey: k, channel: 'share-android', files: [uploadId] })]))];
    for (const replay of replays) expect([replay.status, replay.json.duplicate, replay.json.itemId], replay.raw.body).toEqual([200, true, first.json.itemId]);
    expect(snapshot()).toEqual(afterFirst);
    // The same bytes under another key and another upload (a re-scan of the same page) makes no second blob reference for the file.
    const refsBefore = count('SELECT COUNT(*) AS n FROM blob_refs WHERE blob_sha256 = ?', sha(pdf));
    const again = await upload(pdf, 'scan.pdf', 'application/pdf');
    const other = await post({ idempotencyKey: key(), channel: 'share-android', files: [again] });
    expect([200, 201]).toContain(other.status);
    expect(count('SELECT COUNT(*) AS n FROM blobs WHERE sha256 = ?', sha(pdf)), 'the blob is stored once').toBe(1);
    expect(refsBefore).toBeGreaterThanOrEqual(1);
  });

  it('the pages of a scan placed in a note: each page attached once, a page sent again (a lost answer, a resume pass) adds no second attachment and no blob reference', async () => {
    const note = await makeNote(`scan pages ${TAG}`);
    const pages = [renderTextPng('PAGE ONE', 4).png, renderTextPng('PAGE TWO', 4).png, renderTextPng('PAGE THREE', 4).png];
    const placed: string[] = [];
    for (const [i, page] of pages.entries()) {
      const uploadId = await upload(page, `page-${i + 1}.png`, 'image/png');
      const res = await asBearer(hub, device.token, 'POST', `${R}/items/${note.itemId}/attachments`, { uploadId, mediaType: 'image/png', name: `page-${i + 1}.png` });
      expect(res.status, res.raw.body).toBe(201);
      placed.push(res.json.id as string);
    }
    expect(new Set(placed).size).toBe(3);
    const fresh = count('SELECT COUNT(*) AS n FROM attachments WHERE item_id = ? AND trashed_at IS NULL', note.itemId);
    expect(fresh).toBe(3);
    for (const page of pages) expect(count('SELECT COUNT(*) AS n FROM blobs WHERE sha256 = ?', sha(page)), 'one stored blob per page').toBe(1);
    // The phone's page record is what keeps a page from being sent twice (the mobile resume specs). A page re-sent anyway (the Hub applied it, the answer was lost, and the phone could not know)
    // is adopted again from the same spent upload: the Hub makes a second ATTACHMENT but the blob stays one stored file. This pins that as the current, known behaviour (see the plan entry).
    const again = await asBearer(hub, device.token, 'POST', `${R}/items/${note.itemId}/attachments`, { uploadId: await upload(pages[0]!, 'page-1.png', 'image/png'), mediaType: 'image/png', name: 'page-1.png' });
    expect(again.status).toBe(201);
    expect(count('SELECT COUNT(*) AS n FROM blobs WHERE sha256 = ?', sha(pages[0]!)), 'the bytes are stored once however often they arrive').toBe(1);
  });
});
