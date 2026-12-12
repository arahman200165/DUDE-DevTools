import { InkStore } from '@dude-devtools/savesphere-ink';
import * as Y from 'yjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { replica } from '../docs/doc-test-helpers.js';
import { openRecognitionFixture } from './recognition-fixture.js';
import { DERIVED_ORDINAL_BASE, OCR_PASSAGE_KIND } from '../processing/derived-passages.js';
import { vectorInkNotePdf } from '../import/importers/samsung-notes/samsung-fixtures.js';
import { buildScannedPdf, renderTextGray, renderTextPng, strokesForText } from './text-image-fixture.js';
import { openTrackCRig } from './track-c-fixture.js';
import type { RealTesseract, TrackCRig } from './track-c-fixture.js';
import { openRealTesseract } from './track-c-fixture.js';

/**
 * The Track C path suites (32-SS4, Milestone 989; PD-236, PD-237) over REAL workers: the real Tesseract OCR child, the real Samsung recoverer child and the real PDF page renderer, behind a real `savesphere.db`, queue,
 * extraction service, framework and Hub search service. Three things are proved for every recognition path: it produces passages that the search service finds (the exit-gate line "every recognition path produces passages
 * that search finds", Hub side; the replica side is Milestone 988), it never touches the original (the originals-untouched suite of PD-236), and it is idempotent (a second run, the backfill and the sweep add no duplicate
 * job, passage or artifact, and an interrupted backfill resumes from its cursor).
 */
let tess: RealTesseract;
beforeAll(async () => { tess = await openRealTesseract(); }, 180_000);
afterAll(async () => { await tess.close(); });

const SCAN_A = 'LIGHTHOUSE KEEPER LOG';
const SCAN_B = 'CAPTAIN SEA CHART';

interface Library {
  image: { itemId: string; attachmentId: string; sha: string };
  noteImage: { itemId: string; attachmentId: string; sha: string };
  scan: { itemId: string; attachmentId: string; sha: string };
  samsung: { itemId: string; attachmentId: string; sha: string };
}

/** One of each source type: a file image, an image attached to a note, a scanned PDF, a Samsung handwritten PDF. */
async function seedLibrary(rig: TrackCRig): Promise<Library> {
  return {
    image: await rig.file(renderTextPng('HARBOUR LEDGER 1984', 7).png, 'ledger.png'),
    noteImage: await rig.noteWith(renderTextPng('PELICAN CENSUS 2026', 7).png, 'census.png'),
    scan: await rig.file(buildScannedPdf([renderTextGray(SCAN_A, 6), renderTextGray(SCAN_B, 6)]), 'scan.pdf'),
    samsung: await rig.file(vectorInkNotePdf('filled-ruled', 2), 'handwritten.pdf', { samsung: true }),
  };
}

describe('every recognition path produces passages that the Hub search finds (real engines)', () => {
  it('ocr.image, a note attachment, ocr.page on a scan and samsung.recover-ink: each ends as `ocr` passages found by search, the badge gone, with no failed job', async () => {
    const rig = openTrackCRig(tess);
    const lib = await seedLibrary(rig);
    const ran = await rig.drain();
    expect(rig.failed).toEqual([]);
    expect(ran.filter((k) => k === 'ocr.image')).toHaveLength(2);
    expect(ran.filter((k) => k === 'ocr.page')).toHaveLength(2);
    expect(ran.filter((k) => k === 'samsung.recover-ink')).toHaveLength(1);

    // ocr.image: a file original and a note attachment.
    expect(rig.passages(lib.image.itemId).map((p) => p.kind)).toEqual([OCR_PASSAGE_KIND]);
    expect(rig.found('harbour')).toEqual([lib.image.itemId]);
    expect(rig.found('pelican')).toEqual([lib.noteImage.itemId]);
    // ocr.page: the scanned PDF's two pages, each its own page-anchored passage.
    expect(rig.passages(lib.scan.itemId)).toMatchObject([{ kind: OCR_PASSAGE_KIND, block_id: expect.stringMatching(/^p1\./) }, { kind: OCR_PASSAGE_KIND, block_id: expect.stringMatching(/^p2\./) }]);
    expect(rig.found('lighthouse')).toEqual([lib.scan.itemId]);
    expect(rig.found('captain')).toEqual([lib.scan.itemId]);
    // samsung.recover-ink: the recovered strokes read by the real Tesseract fallback (no Windows recognizer in this rig), anchored to each page.
    const samsung = rig.passages(lib.samsung.itemId);
    expect(samsung).toHaveLength(2);
    expect(samsung.map((p) => p.block_id.split('.')[0])).toEqual(['p1', 'p2']);
    expect(rig.h.fx.rows("SELECT processor FROM derived_artifacts WHERE item_id = ? AND kind = 'recognized-text'", lib.samsung.itemId)).toEqual([{ processor: 'ink.tesseract' }]);
    expect(['green', 'apple', 'table'].some((word) => rig.found(word).includes(lib.samsung.itemId)), 'at least one of the invented words is found').toBe(true);
    for (const item of Object.values(lib)) {
      expect(rig.markers(item.itemId), item.itemId).toEqual([]);
      expect(rig.h.fx.items.get(item.itemId)).not.toHaveProperty('awaitingTextRecognition');
    }
  }, 240_000);

  it('ink.recognize (line-drawn handwriting in a note, through the Tesseract ink fallback): the sweep queues it, the job reads it, and an `ink` passage is in the index the search service reads', async () => {
    const fx = openRecognitionFixture({ engines: [tess.engines.ink] });
    try {
      fx.f.note('note-ink');
      const client = replica();
      client.edit((frag) => {
        const el = new Y.XmlElement('inkBlock');
        frag.insert(frag.length, [el]);
        el.setAttribute('blockId', 'inkw1');
      });
      const store = new InkStore(client.doc, { container: 'ink:inkw1' });
      for (const stroke of strokesForText('HELLO WORLD')) store.add({ id: stroke.id, tool: 'pen', brush: 'pressure-pen', size: 2.4, color: 'auto', startTime: stroke.startTime, points: stroke.x.map((x, i) => ({ x, y: stroke.y[i] as number, t: stroke.t[i] as number, pressure: 0.5, tilt: 0.7, orientation: 3.9 })) });
      fx.f.store.applyUpdate('note-ink', Y.encodeStateAsUpdate(client.doc), 'device-a');
      fx.minutes(11);
      expect(await fx.service.sweep()).toMatchObject({ queued: 1 });
      const job = fx.jobs()[0]!;
      const outcome = await fx.service.run(job.payload, 1, new AbortController().signal);
      expect(JSON.stringify(outcome)).toContain('written');
      fx.f.store.materializer.flush();
      const rows = fx.f.db.prepare("SELECT item_id, text FROM doc_blocks WHERE kind = 'ink'").all() as Array<{ item_id: string; text: string }>;
      expect(rows).toHaveLength(1);
      expect(rows[0]!.item_id).toBe('note-ink');
      expect(rows[0]!.text.toLowerCase()).toContain('hello');
      expect(fx.f.db.prepare("SELECT COUNT(*) AS n FROM doc_blocks_fts WHERE doc_blocks_fts MATCH 'hello*'").get()).toEqual({ n: 1 });
      // A record that covers the strokes is never queued again, whatever passes later: a full pass a day on finds nothing to read.
      const calls = tess.calls.length;
      fx.minutes(25 * 60);
      expect(await fx.service.sweep()).toMatchObject({ queued: 0 });
      expect(tess.calls.length).toBe(calls);
    } finally { fx.close(); }
  }, 120_000);
});

describe('originals untouched: every image and PDF original has the same hash before and after each recognition path', () => {
  it('ocr.image, note attachments, ocr.page, the Samsung recovery and the backfill read the original and never write it', async () => {
    const rig = openTrackCRig(tess, { noTesseract: true });
    const lib = await seedLibrary(rig);
    await rig.drain(); // extraction only: no engine, so the originals sit with their awaiting markers
    const before = new Map<string, string[]>();
    for (const item of Object.values(lib)) before.set(item.itemId, await rig.originalHashes(item.itemId));
    for (const item of Object.values(lib)) expect(before.get(item.itemId), 'stored bytes match their recorded hash').toEqual([item.sha]);

    rig.h.framework.ocr.register(tess.engines.ocr);
    rig.h.framework.ink.register(tess.engines.ink);
    await rig.h.framework.coverage.runBackfill(new AbortController().signal); // the backfill queues them all
    await rig.drain(); // the recognition jobs run
    await rig.h.framework.coverage.sweep();
    await rig.drain();
    expect(rig.failed).toEqual([]);
    expect(rig.passages(lib.image.itemId)).not.toEqual([]);
    expect(rig.passages(lib.samsung.itemId)).not.toEqual([]);

    for (const item of Object.values(lib)) {
      expect(await rig.originalHashes(item.itemId), item.itemId).toEqual(before.get(item.itemId));
      expect(rig.h.fx.rows<{ blob_sha256: string; size: number }>('SELECT blob_sha256, size FROM attachments WHERE item_id = ?', item.itemId).map((r) => r.blob_sha256), 'the attachment row still names the same blob').toEqual([item.sha]);
    }
  }, 240_000);
});

describe('backfill and sweep: idempotent, resumable, and the owner re-run still needs its preview', () => {
  it('an interrupted backfill resumes from its cursor and finishes; run again, and the sweep, no job, passage, artifact or engine call is added', async () => {
    const rig = openTrackCRig(tess, { noTesseract: true, framework: { coverage: { pauseMs: 0, dwellMs: 0, graceMs: 0, stepItems: 2 } } });
    const lib = await seedLibrary(rig);
    await rig.drain();
    expect(rig.queued('ocr.image')).toEqual([]); // no engine: nothing was queued, the images wait with their markers
    rig.h.framework.ocr.register(tess.engines.ocr);
    rig.h.framework.ink.register(tess.engines.ink);

    // Interrupted after one step (a restart here would find the same persisted row).
    const first = await rig.h.framework.coverage.backfillStep();
    expect(first.done).toBe(false);
    const cursor = rig.h.framework.coverage.progress();
    expect(cursor).toMatchObject({ state: 'running' });
    expect(cursor.cursor).not.toBeNull();
    expect(cursor.scanned).toBe(first.items);

    // The resumed run does not rescan what the cursor already passed: the total scanned is every marker once.
    const resumed = await rig.h.framework.runJob('recognition.backfill', { mode: 'backfill' } as never, 1, new AbortController().signal);
    expect(resumed.data).toMatchObject({ outcome: 'done', scanned: 4 });
    await rig.drain();
    expect(rig.failed).toEqual([]);

    const snapshot = (): { passages: string; artifacts: string; jobs: number; calls: number } => ({
      passages: JSON.stringify(Object.values(lib).map((i) => rig.passages(i.itemId))),
      artifacts: JSON.stringify(rig.h.fx.rows('SELECT item_id, kind, source_sha256, processor, processor_version, state, output_sha256 FROM derived_artifacts ORDER BY id')),
      jobs: rig.count('SELECT 1 FROM jobs'),
      calls: tess.calls.length,
    });
    const settled = snapshot();
    expect(Object.values(lib).every((i) => rig.passages(i.itemId).length > 0)).toBe(true);

    // Again: the finished backfill is a no-op, the sweep (every pass, no dwell) queues nothing, and draining has nothing to run.
    expect((await rig.h.framework.runJob('recognition.backfill', { mode: 'backfill' } as never, 1, new AbortController().signal)).data).toMatchObject({ outcome: 'already-done' });
    await rig.h.framework.coverage.sweep();
    await rig.h.framework.coverage.sweep();
    expect(await rig.drain()).toEqual([]);
    expect(snapshot()).toEqual(settled);
    for (const item of [lib.image, lib.noteImage, lib.scan, lib.samsung]) {
      expect(new Set(rig.passages(item.itemId).map((p) => p.block_id)).size, 'no duplicate passage block').toBe(rig.passages(item.itemId).length);
    }
    expect(rig.h.fx.rows("SELECT kind, count(*) AS n FROM derived_artifacts WHERE kind = 'recognized-text' GROUP BY item_id, source_sha256, processor").every((r) => (r as { n: number }).n === 1)).toBe(true);
  }, 300_000);

  it('queueing the same work again is one job, and a settled image or page is not read again', async () => {
    const rig = openTrackCRig(tess);
    const lib = await seedLibrary(rig);
    await rig.drain();
    const callsAfter = tess.calls.length;
    // Asked twice, the second is the same queued job; once it has run, asking again only makes a job that finds every page settled.
    for (const item of [lib.image, lib.noteImage]) {
      expect(rig.h.framework.enqueueOcrImage(item.itemId, item.attachmentId).created).toBe(true);
      expect(rig.h.framework.enqueueOcrImage(item.itemId, item.attachmentId).created).toBe(false);
    }
    for (const page of [1, 2]) {
      expect(rig.h.framework.enqueueOcrPage(lib.scan.itemId, lib.scan.attachmentId, page).created).toBe(true);
      expect(rig.h.framework.enqueueOcrPage(lib.scan.itemId, lib.scan.attachmentId, page).created).toBe(false);
    }
    expect(rig.queued()).toHaveLength(4);
    expect(await rig.drain()).toEqual(['ocr.image', 'ocr.image', 'ocr.page', 'ocr.page']);
    expect(rig.failed).toEqual([]);
    expect(tess.calls.length, 'a settled image or page is not read by the engine again').toBe(callsAfter);
    expect(rig.passages(lib.scan.itemId)).toHaveLength(2);
  }, 240_000);

  it('the sweep re-queues lost work once: a lost extraction and a lost recognition job both come back, and a second pass queues nothing', async () => {
    const rig = openTrackCRig(tess);
    const lib = await seedLibrary(rig);
    // The queue is lost before anything ran (a crash that dropped every queued job).
    rig.h.fx.db.prepare('DELETE FROM jobs').run();
    rig.h.fx.advance(11 * 60_000);
    await rig.h.framework.coverage.sweep();
    const queuedKinds = rig.queued().map((j) => j.kind);
    expect(queuedKinds.filter((k) => k === 'capture.extract-text').length).toBeGreaterThan(0);
    await rig.drain();
    await rig.h.framework.coverage.sweep();
    await rig.drain();
    expect(rig.failed).toEqual([]);
    for (const item of Object.values(lib)) expect(rig.passages(item.itemId).length, item.itemId).toBeGreaterThan(0);
    const settled = JSON.stringify(rig.h.fx.rows('SELECT item_id, kind, processor, state FROM derived_artifacts ORDER BY id'));
    await rig.h.framework.coverage.sweep();
    expect(await rig.drain()).toEqual([]);
    expect(JSON.stringify(rig.h.fx.rows('SELECT item_id, kind, processor, state FROM derived_artifacts ORDER BY id'))).toBe(settled);
    expect(DERIVED_ORDINAL_BASE).toBeGreaterThan(0);
  }, 300_000);
});
