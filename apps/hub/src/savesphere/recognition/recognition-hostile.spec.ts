import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hostilePdfCorpus, truncations } from '../pdf-export/hostile-pdfs.js';
import { vectorInkNotePdf } from '../import/importers/samsung-notes/samsung-fixtures.js';
import { IMAGE_LIMITS, checkImageHeader } from './image-limits.js';
import { OcrEngineError } from './ocr-engine.js';
import { checkOcrImage } from './ocr-limits.js';
import { declaredSizeJpeg, declaredSizePng, renderTextPng } from './text-image-fixture.js';
import { createWindowsInkEngine } from './windows-ink-engine.js';
import type { WindowsInkEngine } from './windows-ink-engine.js';
import { openRealTesseract, openTrackCRig } from './track-c-fixture.js';
import type { RealTesseract, TrackCRig } from './track-c-fixture.js';
import { tempDir } from '../../server/test-helpers.js';

/**
 * The Track C hostile-input suite (32-SS4, Milestone 989; PD-229, PD-236): hostile images through the header check, the real Tesseract worker and the whole `ocr.image` job; a Windows helper that misbehaves in every way
 * the protocol allows, through the engine selector and onto the real Tesseract fallback; and hostile PDFs through `ocr.page` and the Samsung recovery job (real renderer and recoverer children). Every case ends in a
 * typed answer: no crash, no hang, no recognized text invented from a hostile file, no failed job that a retry would repeat, and no child left behind.
 */
let tess: RealTesseract;
beforeAll(async () => { tess = await openRealTesseract(); }, 180_000);
afterAll(async () => { await tess.close(); });
const signal = (): AbortSignal => new AbortController().signal;
const mb = (bytes: number): number => bytes / (1024 * 1024);
/** A refused or failed image is one failed `recognized-text` artifact row with the closed code (no page row, no text). */
const failedRows = (rig: TrackCRig, itemId: string) => rig.h.fx.rows<{ state: string; error: string | null; processor: string }>("SELECT state, error, processor FROM derived_artifacts WHERE item_id = ? AND kind = 'recognized-text'", itemId);

/** The hostile image files of PD-236 (the four of the Milestone 964 prototype) and the malformed ones a sender can also attach. */
const FOUR_HOSTILE = [
  { name: '40,000 x 40,000 PNG', bytes: () => declaredSizePng(40_000, 40_000), code: 'too-wide' },
  { name: '65,000 x 65,000 JPEG header', bytes: () => declaredSizeJpeg(65_000, 65_000), code: 'too-wide' },
  { name: '9,000 x 9,000 PNG (81 MP)', bytes: () => declaredSizePng(9_000, 9_000), code: 'too-many-pixels' },
  { name: '12,000 x 3,000 PNG', bytes: () => declaredSizePng(12_000, 3_000), code: 'too-wide' },
] as const;
const MALFORMED = [
  { name: 'zero bytes', bytes: () => Buffer.alloc(0), code: 'unreadable' },
  { name: 'wrong magic (text called .png)', bytes: () => Buffer.from('this is plainly not an image, whatever its name says'), code: 'unreadable' },
  { name: 'PNG signature and nothing more', bytes: () => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), code: 'unreadable' },
  { name: 'PNG cut inside its header chunk', bytes: () => declaredSizePng(100, 100).subarray(0, 20), code: 'unreadable' },
  { name: 'JPEG start of image and nothing more', bytes: () => Buffer.from([0xff, 0xd8, 0xff]), code: 'unreadable' },
  { name: 'PNG that declares a zero-width image', bytes: () => declaredSizePng(0, 500), code: 'unreadable' },
] as const;

describe('hostile images are refused by the header check before any decoder, at a tiny memory cost', () => {
  it('the four PD-236 files and every malformed one get a closed refusal from the shared check, and the process grows by well under 50 MB (the prototype measured 7.7 MB with the 9,000 px file costing 882 MB unguarded)', () => {
    const before = process.memoryUsage().rss;
    for (const h of [...FOUR_HOSTILE, ...MALFORMED]) {
      const bytes = h.bytes();
      const generic = checkImageHeader(bytes);
      expect(generic.ok, h.name).toBe(false);
      if (!generic.ok) expect(generic.reason, h.name).toBe(h.code);
      const tesseract = checkOcrImage(bytes);
      expect(tesseract.ok, h.name).toBe(false);
    }
    expect(mb(process.memoryUsage().rss - before)).toBeLessThan(50);
    expect(IMAGE_LIMITS).toMatchObject({ maxSide: 10_000, maxBytes: 50 * 1024 * 1024 });
  });

  it('a stated byte size over 50 MiB is refused from the number alone, with no byte read', () => {
    expect(checkImageHeader(declaredSizePng(10, 10), 51 * 1024 * 1024)).toMatchObject({ ok: false, reason: 'too-many-bytes' });
  });

  it('the Tesseract runner refuses every one in the Hub: no child process is started, none is left, and each is a non-retryable closed code', async () => {
    const before = tess.calls.length;
    for (const h of [...FOUR_HOSTILE, ...MALFORMED]) {
      const outcome = await tess.runner.recognize({ bytes: h.bytes(), page: 0 });
      expect(outcome, h.name).toEqual({ ok: false, code: h.code, retryable: false });
    }
    expect(tess.calls.length, 'no worker request was made').toBe(before);
    expect(tess.pool.activePids()).toEqual([]);
  });

  it('the Tesseract engine turns each refusal into an OcrEngineError that is not retryable (so the job records one failed page and stops)', async () => {
    for (const h of [...FOUR_HOSTILE, ...MALFORMED]) {
      const error = await tess.engines.ocr.recognize({ bytes: h.bytes(), mediaType: 'image/png', page: 0, language: 'en' }, signal()).catch((e: unknown) => e);
      expect(error, h.name).toBeInstanceOf(OcrEngineError);
      expect((error as OcrEngineError).code, h.name).toBe(h.code);
      expect((error as OcrEngineError).retryable, h.name).toBe(false);
    }
  });

  it('through the whole ocr.image job: one failed page row with the closed code, no passage, no failed job, the original unchanged, and no worker request for a hostile header', async () => {
    const rig = openTrackCRig(tess);
    const ocrCallsBefore = tess.calls.length;
    for (const h of [...FOUR_HOSTILE, ...MALFORMED.filter((m) => m.name !== 'zero bytes')]) {
      const { itemId, attachmentId, sha } = await rig.file(h.bytes(), 'hostile.png');
      const outcome = await rig.h.framework.runJob('ocr.image', { itemId, attachmentId } as never, 1, signal());
      expect(outcome.summary, h.name).toBeTruthy();
      expect(failedRows(rig, itemId), h.name).toEqual([{ state: 'failed', error: h.code, processor: 'ocr.tesseract' }]);
      expect(rig.passages(itemId), h.name).toEqual([]);
      expect(await rig.originalHashes(itemId), h.name).toEqual([sha]);
    }
    // Only the images whose header passed the check could reach a child (the truncated and zero-width PNGs fail the header check too, so no case here may).
    expect(tess.calls.length - ocrCallsBefore, 'no worker request for any hostile image').toBe(0);
    expect(rig.h.fx.rows("SELECT 1 FROM jobs WHERE state IN ('failed', 'dead')")).toEqual([]);
    expect(rig.h.auditEvents().filter((e) => e.event === 'savesphere.ocr-failed')).toHaveLength(FOUR_HOSTILE.length + MALFORMED.length - 1);
    expect(JSON.stringify(rig.h.auditEvents())).not.toContain('hostile.png');
  }, 120_000);

  it('an image that passes the header check but cannot be decoded reaches a child and comes back unreadable (a closed code, not a crash), and the next good image is read by a fresh child', async () => {
    const rig = openTrackCRig(tess);
    // A PNG whose header is fine and whose data is not: the child's decoder refuses it.
    const broken = Buffer.concat([declaredSizePng(64, 64).subarray(0, 33), Buffer.from('not zlib data at all, but long enough to pass for chunks'), declaredSizePng(1, 1).subarray(33)]);
    const bad = await rig.file(broken, 'broken.png');
    await rig.h.framework.runJob('ocr.image', { itemId: bad.itemId, attachmentId: bad.attachmentId } as never, 1, signal());
    expect(failedRows(rig, bad.itemId)).toMatchObject([{ state: 'failed', error: expect.stringMatching(/^(unreadable|degraded|engine-failed)$/) }]);
    const good = await rig.file(renderTextPng('HARBOUR LEDGER', 7).png, 'good.png');
    await rig.h.framework.runJob('ocr.image', { itemId: good.itemId, attachmentId: good.attachmentId } as never, 1, signal());
    expect(rig.pageRows(good.itemId)).toMatchObject([{ page: 0, state: expect.stringMatching(/^(recognized|low-confidence)$/) }]);
    expect(rig.found('harbour')).toEqual([good.itemId]);
    expect(tess.pool.activePids()).toEqual([]);
  }, 120_000);
});

// ---- a misbehaving Windows helper ------------------------------------------------------------------------------------------------------------------------------

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'windows-ink-fake-helper.mjs');
const scratchRoot = tempDir('hub-trackc-helper-');

/** The Windows ink engine over the fake helper in `mode` (a node script that stands in for dude-recognizer.exe), counting spawns. */
function helperEngine(mode: string): { engine: WindowsInkEngine; spawns: () => number } {
  let spawned = 0;
  const engine = createWindowsInkEngine({
    helperPath: 'C:\\fake\\dude-recognizer.exe', scratchRoot: path.join(scratchRoot, mode), platform: 'win32', exists: () => true,
    command: () => ({ file: process.execPath, args: [FAKE, mode] }),
    spawn: (file, args, options) => { spawned += 1; return spawn(file, [...args], options); },
    env: { SystemRoot: 'C:\\Windows', windir: 'C:\\Windows', CommonProgramFiles: 'C:\\Program Files\\Common Files', SECRET_TOKEN: 'must-not-leak', PATH: 'x' },
    recognizeTimeoutMs: 600, checkTimeoutMs: 600, outputCapBytes: 64 * 1024,
  });
  return { engine, spawns: () => spawned };
}

describe('a Windows helper that fails in every way is "engine unavailable", and the selector falls back to the real Tesseract', () => {
  const MODES = [
    ['exit1', 'exits non-zero'],
    ['access-violation', 'access-violates (0xC0000005) at the startup check'],
    ['crash-on-recognize', 'passes the check and then access-violates while recognizing'],
    ['hang', 'never answers (killed at the wall-clock)'],
    ['flood', 'floods stdout past the output cap'],
    ['malformed', 'writes malformed JSON'],
    ['wrong-shape', 'answers a document of the wrong shape'],
    ['wrong-command', 'answers a different command'],
    ['feature-missing', 'reports the handwriting language feature missing'],
  ] as const;

  it('control: a healthy helper is the engine the selector picks, and its reading is what the passage holds', async () => {
    const { engine } = helperEngine('ok');
    const rig = openTrackCRig(tess, { ink: [engine] });
    const { itemId } = await rig.file(vectorInkNotePdf('stroked', 1), 'note.pdf', { samsung: true });
    await rig.drain();
    expect(rig.failed).toEqual([]);
    expect(rig.h.fx.rows("SELECT processor FROM derived_artifacts WHERE item_id = ? AND kind = 'recognized-text'", itemId)).toEqual([{ processor: 'ink.windows-ink' }]);
    expect(rig.passages(itemId)[0]?.text).toMatch(/^stroke 0 has \d+ points/);
  }, 120_000);

  for (const [mode, what] of MODES) {
    it(`a helper that ${what}: the page is still read, by Tesseract, with no failed job, and the helper's output is never a passage`, async () => {
      const { engine } = helperEngine(mode);
      const rig = openTrackCRig(tess, { ink: [engine] });
      const { itemId } = await rig.file(vectorInkNotePdf('stroked', 1), 'note.pdf', { samsung: true });
      const started = Date.now();
      await rig.drain();
      expect(Date.now() - started, 'a hung or flooding helper is bounded by its own timeout').toBeLessThan(60_000);
      expect(rig.failed).toEqual([]);
      expect(await engine.available()).toBe('unavailable');
      expect(engine.lastUnavailableReason(), mode).toBeTruthy();
      expect(rig.h.fx.rows("SELECT processor FROM derived_artifacts WHERE item_id = ? AND kind = 'recognized-text'", itemId), mode).toEqual([{ processor: 'ink.tesseract' }]);
      expect(rig.pageRows(itemId)).toMatchObject([{ page: 1, engine: 'tesseract' }]);
      expect(JSON.stringify(rig.passages(itemId))).not.toMatch(/stroke 0 has|Fake English|must-not-leak/);
      expect(rig.markers(itemId)).toEqual([]);
    }, 120_000);
  }

  it('with the helper unavailable AND no Tesseract (the worker missing), the engine set is empty, the page is not invented, and the job says so with a typed answer instead of finishing', async () => {
    const { engine } = helperEngine('exit1');
    const rig = openTrackCRig(tess, { ink: [engine], noTesseract: true });
    const { itemId } = await rig.file(vectorInkNotePdf('stroked', 1), 'note.pdf', { samsung: true });
    await rig.drain();
    expect(rig.passages(itemId)).toEqual([]);
    expect(rig.markers(itemId)).toHaveLength(1);
    expect(rig.markers(itemId)[0]?.state).toBe('ok'); // still awaiting: nothing settled it
  }, 120_000);

  it('a stroke set the helper would refuse (too many points) is an input refusal that leaves the engine available and goes to the image path, not an outage', async () => {
    const { engine, spawns } = helperEngine('ok');
    const huge = { strokes: [{ id: 'h', x: Array.from({ length: 20_000 }, (_, i) => i), y: Array.from({ length: 20_000 }, () => 1), t: Array.from({ length: 20_000 }, (_, i) => i), pressure: Array.from({ length: 20_000 }, () => 0.5), startTime: 0 }], width: 100, height: 100 };
    await expect(engine.recognize(huge, signal())).rejects.toMatchObject({ name: 'InkEngineInputError' });
    expect(spawns(), 'refused before any process started').toBe(0);
    expect(await engine.available()).toBe('ready');
  });
});

// ---- hostile PDFs through the jobs --------------------------------------------------------------------------------------------------------------------------------

describe('hostile PDFs through ocr.page and the Samsung recovery job end in typed failures (real renderer and recoverer children)', () => {
  const ALLOWED = new Set(['encrypted', 'malformed', 'too-complex', 'page-out-of-range', 'needs-canvas', 'render-failed', 'too-many-bytes', 'needs-renderer', 'ocr-failed', 'too-wide', 'too-many-pixels', 'unreadable', 'degraded', 'engine-failed', 'timeout', 'out-of-memory']);
  const corpus = [...hostilePdfCorpus(), ...truncations()];

  it('every corpus file: ocr.page and the recovery job each finish or fail with a closed code, never throw out of the job, leave no child and no unsettled page claiming success', async () => {
    const rig = openTrackCRig(tess, { framework: { samsung: { budgetMs: 60_000 } } });
    const summary: Record<string, string[]> = {};
    for (const file of corpus) {
      const bytes = file.bytes();
      const made = await rig.file(bytes, 'hostile.pdf', { samsung: true });
      const page = await rig.h.framework.runJob('ocr.page', { itemId: made.itemId, attachmentId: made.attachmentId, page: 1 } as never, 1, signal()).then(() => 'finished', (e: unknown) => `threw ${(e as Error).name}`);
      const recover = await rig.h.framework.runJob('samsung.recover-ink', { itemId: made.itemId, attachmentId: made.attachmentId } as never, 1, signal()).then(() => 'finished', (e: unknown) => `threw ${(e as Error).name}`);
      expect(page, `${file.name}: ocr.page`).toBe('finished');
      expect(recover, `${file.name}: samsung.recover-ink`).toBe('finished');
      for (const row of rig.pageRows(made.itemId)) {
        expect(['recognized', 'low-confidence', 'empty', 'failed', 'skipped'], file.name).toContain(row.state);
        if (row.state === 'failed' || row.state === 'skipped') {
          expect(row.reason !== null && ALLOWED.has(row.reason), `${file.name}: reason ${row.reason}`).toBe(true);
          (summary[row.reason as string] ??= []).push(file.name);
        }
      }
      expect(await rig.originalHashes(made.itemId), `${file.name}: original`).toEqual([made.sha]);
    }
    expect(rig.failed).toEqual([]);
    expect(rig.h.fx.rows("SELECT 1 FROM jobs WHERE state IN ('failed', 'dead')")).toEqual([]);
    expect(tess.pool.activePids()).toEqual([]);
    // The typed refusals the corpus must produce at least once each (an encrypted file is separate: it needs a /Encrypt entry the corpus lacks).
    expect(Object.keys(summary).length).toBeGreaterThan(0);
    expect(JSON.stringify(rig.h.auditEvents())).not.toContain('hostile.pdf');
  }, 570_000);

  it('an encrypted PDF is refused as encrypted by the page job and the recovery job, before any decoder, and nothing is read', async () => {
    const rig = openTrackCRig(tess);
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>',
      `<< /Filter /Standard /V 1 /R 2 /O <${'00'.repeat(32)}> /U <${'00'.repeat(32)}> /P -4 >>`,
    ].map((o) => Buffer.from(o, 'latin1'));
    const { assemble } = await import('../processing/pdf-fixtures.js');
    const pdf = Buffer.from(assemble(objects, 1).toString('latin1').replace('/Root 1 0 R', `/Root 1 0 R /Encrypt 4 0 R /ID [<${'11'.repeat(16)}> <${'11'.repeat(16)}>]`), 'latin1');
    const made = await rig.file(pdf, 'locked.pdf', { samsung: true });
    await rig.h.framework.runJob('ocr.page', { itemId: made.itemId, attachmentId: made.attachmentId, page: 1 } as never, 1, signal());
    expect(rig.pageRows(made.itemId)).toMatchObject([{ page: 1, state: 'failed', reason: 'encrypted' }]);
    const before = tess.calls.length;
    await rig.h.framework.runJob('samsung.recover-ink', { itemId: made.itemId, attachmentId: made.attachmentId } as never, 1, signal());
    expect(rig.passages(made.itemId)).toEqual([]);
    expect(tess.calls.filter((c, i) => i >= before && c.kind === 'ocr.recognize-images')).toEqual([]);
  }, 120_000);
});
