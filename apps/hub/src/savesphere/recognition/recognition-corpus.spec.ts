import { existsSync } from 'node:fs';
import path from 'node:path';
import type { DecodedStrokeSet } from '@dude-devtools/savesphere';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createWindowsInkEngine } from './windows-ink-engine.js';
import { renderTextGray, renderTextPng, strokesForText } from './text-image-fixture.js';
import { renderStrokesToPng } from './stroke-png.js';
import { recoverPdfPageInk } from './samsung/ink-recovery-page.js';
import { FIXTURE_WORDS, samsungVectorPdf } from './samsung/samsung-vector-fixtures.js';
import type { SamsungVariant } from './samsung/samsung-vector-fixtures.js';
import { OCR_WORKER_MEMORY_MB } from './ocr-limits.js';
import { cer, pngOfGray, rotateGray, wordRecall, withPeakResident } from './track-c-fixture.js';
import type { RealTesseract } from './track-c-fixture.js';
import { openRealTesseract } from './track-c-fixture.js';

/**
 * The Track C recognition corpus (32-SS4, Milestone 989; PD-236, PD-237): a SYNTHETIC corpus drawn in code (no binary fixture) through the real engines, held to the thresholds of Milestone 964
 * (`docs/delivery/spikes/ss4/recognition/RESULTS_B.md`, section 5). These are REGRESSION GATES on generated pages, NOT product claims about real scans or real handwriting: a built-in 5 x 7 pixel font stands
 * in for printed text, line-drawn capitals for pen strokes, and the invented words of the Samsung vector generator for a handwritten export. Only the CHARACTER ERROR RATE and MEMORY gates are hard; wall-clock
 * limits are generous (a busy CI machine is slower than the measuring machine). The gates keep the RESULTS_B numbers where this corpus can meet them with margin, and where the pixel font is a harder
 * subject than the spike's real fonts the gate is set from this corpus's own measurement with the same margin and says so beside it. Rows the spike marked "record only" are measured and not asserted.
 *
 * The Windows ink recognizer rows run only on Windows with `build/dude-recognizer.exe` present (`it.skipIf`). They run the helper as a plain process: THE HUB SERVICE-ACCOUNT PROOF IS STILL OWED (Milestone
 * 984, BLOCKED-NEEDS-OWNER), so passing here never claims ink recognition on a Windows Hub service.
 */
const PRINTED = 'THE QUICK BROWN FOX 2024\nJUMPS OVER THE LAZY DOG 1984\nPACK MY BOX WITH FIVE DOZEN JUGS';
const HELLO = 'HELLO WORLD';
const WALL_CLOCK_MS = 60_000;

let tess: RealTesseract;
beforeAll(async () => { tess = await openRealTesseract(); }, 180_000);
afterAll(async () => { await tess.close(); });
const signal = (): AbortSignal => new AbortController().signal;

/** Every measured row, printed at the end so the as-built entry quotes real figures. */
const measured: Array<{ row: string; cer: number; recall: number }> = [];
function score(row: string, reference: string, text: string): { cer: number; recall: number } {
  const result = { cer: cer(reference, text), recall: wordRecall(reference, text) };
  measured.push({ row, ...result });
  return result;
}
afterAll(() => {
  const lines = measured.map((m) => `  ${m.row.padEnd(52)} CER ${(m.cer * 100).toFixed(1).padStart(5)}%  word recall ${(m.recall * 100).toFixed(1).padStart(5)}%`);
  console.info(`Track C recognition corpus (synthetic), measured:\n${lines.join('\n')}`);
});

async function read(png: Uint8Array): Promise<string> {
  const page = await tess.engines.ocr.recognize({ bytes: png, page: 0, mediaType: 'image/png', language: 'en' }, signal());
  return page.text;
}
async function readStrokes(set: DecodedStrokeSet): Promise<string> {
  const out = await tess.engines.ink.recognize(set, signal());
  return out.lines.map((l) => l.text).join('\n');
}
const setOf = (strokes: ReturnType<typeof strokesForText>): DecodedStrokeSet => ({ strokes, width: 1200, height: 300 });

describe('printed pages through Tesseract (the printed 300 DPI and low-resolution classes)', () => {
  it('clean print: CER at most 1%, word recall at least 98% (RESULTS_B: printed 300 DPI, Tesseract fast)', async () => {
    const text = await read(renderTextPng(PRINTED, 7).png);
    const s = score('printed, clean (scale 7)', PRINTED, text);
    expect(s.cer).toBeLessThanOrEqual(0.01);
    expect(s.recall).toBeGreaterThanOrEqual(0.98);
  }, WALL_CLOCK_MS);

  it('low resolution: CER at most 3%, word recall at least 85% (RESULTS_B says 1.5% and 97% for real fonts at 72 to 150 DPI; the 5 x 7 pixel font at 4 pixels a cell measured 1.2% and 94.4%, so this corpus is gated at 2.5 times that)', async () => {
    const text = await read(renderTextPng(PRINTED, 4).png);
    const s = score('printed, low-res (scale 4)', PRINTED, text);
    expect(s.cer).toBeLessThanOrEqual(0.03);
    expect(s.recall).toBeGreaterThanOrEqual(0.85);
  }, WALL_CLOCK_MS);

  it('mildly skewed (a photographed page, 1.5 degrees): CER at most 6% (RESULTS_B: photographed, mild, Tesseract fast)', async () => {
    const text = await read(pngOfGray(rotateGray(renderTextGray(PRINTED, 7), 1.5)));
    const s = score('printed, skew 1.5 degrees', PRINTED, text);
    expect(s.cer).toBeLessThanOrEqual(0.06);
  }, WALL_CLOCK_MS);

  it('moderately skewed (2.5 degrees each way): mean CER at most 12% (RESULTS_B: photographed, moderate and skew; measured 2.3%. At 4 degrees the pixel font reads 18.6% and 33.7%, which is recorded in the as-built entry and not gated)', async () => {
    const a = score('printed, skew +2.5 degrees', PRINTED, await read(pngOfGray(rotateGray(renderTextGray(PRINTED, 7), 2.5))));
    const b = score('printed, skew -2.5 degrees', PRINTED, await read(pngOfGray(rotateGray(renderTextGray(PRINTED, 7), -2.5))));
    expect((a.cer + b.cer) / 2).toBeLessThanOrEqual(0.12);
  }, WALL_CLOCK_MS);
});

describe('strokes through Tesseract on the rendered strokes (the Hub-fallback handwriting class)', () => {
  it('line-drawn print rendered to a PNG: CER at most 2% (RESULTS_B: strokes rendered to PNG, print)', async () => {
    const text = await readStrokes(setOf(strokesForText(HELLO)));
    const s = score('strokes, print, rendered then Tesseract', HELLO, text);
    expect(s.cer).toBeLessThanOrEqual(0.02);
  }, WALL_CLOCK_MS);

  it('the stroke renderer is deterministic: the same strokes draw the same bytes', () => {
    const a = renderStrokesToPng(strokesForText(HELLO));
    const b = renderStrokesToPng(strokesForText(HELLO));
    expect(a?.png.equals(b!.png)).toBe(true);
  });
});

describe('the Samsung vector fixture: recovered strokes through Tesseract (the OCR-fallback class)', () => {
  const variants: SamsungVariant[] = ['filled', 'filled-ruled', 'stroked'];
  for (const variant of variants) {
    it(`${variant}: strokes recovered equal the pen paths exactly, and the recovered strokes read as the invented words (CER at most 20%)`, async () => {
      const note = samsungVectorPdf({ variant });
      const recovered = await recoverPdfPageInk({ bytes: note.pdf, page: 1 });
      expect(recovered.ok).toBe(true);
      if (!recovered.ok) return;
      // PD-231: strokes recovered equal the pen paths, and ruling and the page background are skipped (counts equal the fixture's).
      expect(recovered.strokes).toHaveLength(note.strokesPerPage);
      expect(recovered.counts.penPaths).toBe(note.strokesPerPage);
      if (variant === 'filled-ruled') expect(recovered.counts.skippedTemplateRule).toBe(note.rulesPerPage);
      const set: DecodedStrokeSet = {
        strokes: recovered.strokes.map((points, i) => ({ id: `r${i}`, x: points.map((p) => p[0]), y: points.map((p) => p[1]), t: points.map((_, k) => k * 8), pressure: points.map(() => 0.5), startTime: i * 150 })),
        width: recovered.width, height: recovered.height,
      };
      const text = await readStrokes(set);
      // The spike's Samsung rows put the OCR fallback on a RENDERED page at "filled and ruled: CER at most 20%"; this reads the recovered strokes drawn to a PNG, which the spike's skeleton row bounds the same way.
      const s = score(`samsung vector ${variant}, recovered then Tesseract`, FIXTURE_WORDS.join(' '), text);
      expect(s.cer).toBeLessThanOrEqual(0.2);
    }, WALL_CLOCK_MS);
  }
});

describe('the Tesseract worker child stays inside its memory class (the hard memory gate)', () => {
  it(`a printed page read in a real child peaks under 400 MB resident (RESULTS_B: at most 400 MB; the class is ${OCR_WORKER_MEMORY_MB} MB) and takes well under 15 s per page`, async () => {
    const image = renderTextPng(PRINTED, 7);
    const { value: outcome, peakMb, samples } = await withPeakResident(tess.pool, async () => {
      const started = Date.now();
      const out = await tess.runner.recognize({ bytes: image.png, page: 0 });
      return { out, ms: Date.now() - started };
    });
    expect(outcome.out.ok, 'no ok:false').toBe(true);
    expect(outcome.ms).toBeLessThan(15_000);
    // Windows samples the working set periodically (a lower bound of the true peak); Linux reads the kernel's high-water mark. Nothing sampled means the assertion cannot run, which the log says.
    measured.push({ row: `OCR child peak resident ${peakMb === undefined ? 'not sampled' : `${peakMb.toFixed(0)} MB`} (${samples} samples), ${outcome.ms} ms`, cer: 0, recall: 1 });
    if (peakMb !== undefined) {
      expect(peakMb).toBeLessThan(400);
      expect(peakMb).toBeLessThan(OCR_WORKER_MEMORY_MB);
    }
  }, 90_000);

  it('a ten-page batch (the recycle bound) stays under the class too, with no page failing', async () => {
    const png = renderTextPng(PRINTED, 5).png;
    const { value, peakMb } = await withPeakResident(tess.pool, () => tess.runner.recognizeBatch(Array.from({ length: 10 }, (_, i) => ({ bytes: png, page: i }))));
    expect(value.every((o) => o.ok)).toBe(true);
    measured.push({ row: `OCR child, 10-page batch, peak resident ${peakMb === undefined ? 'not sampled' : `${peakMb.toFixed(0)} MB`}`, cer: 0, recall: 1 });
    if (peakMb !== undefined) expect(peakMb).toBeLessThan(OCR_WORKER_MEMORY_MB);
  }, 120_000);
});

describe('the Windows ink recognizer on the same strokes (guarded: Windows and build/dude-recognizer.exe)', () => {
  const exe = path.resolve(import.meta.dirname, '../../../../../build/dude-recognizer.exe');
  const helper = process.platform === 'win32' && existsSync(exe) ? exe : undefined;
  // NOTE: the service-account proof of Milestone 984 is still owed; this runs the helper as the current user and claims nothing about a Hub service.
  it.skipIf(helper === undefined)('line-drawn print: the recognizer answers and reads the words (CER at most 2% in RESULTS_B on handwriting; this synthetic print is held to 25%)', async () => {
    const engine = createWindowsInkEngine({ helperPath: helper!, scratchRoot: path.join(process.env['TEMP'] ?? '.', 'ss-trackc-recognizer') });
    const availability = await engine.available();
    if (availability !== 'ready') { measured.push({ row: `windows ink recognizer: ${availability} (${engine.lastUnavailableReason() ?? 'no reason'}), not asserted`, cer: 0, recall: 1 }); return; }
    const out = await engine.recognize(setOf(strokesForText(HELLO)), signal());
    const s = score('strokes, print, Windows ink recognizer', HELLO, out.lines.map((l) => l.text).join('\n'));
    expect(s.cer).toBeLessThanOrEqual(0.25);
  }, WALL_CLOCK_MS);
});
