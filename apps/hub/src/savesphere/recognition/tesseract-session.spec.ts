import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { OCR_RECYCLE_PAGES, OCR_WASM_MAX_MB, wasmMaxMemPages } from './ocr-limits.js';
import { recognizeImages } from './ocr-worker.js';
import { declaredSizePng, renderTextPng } from './text-image-fixture.js';
import { TesseractDegradedError, TesseractImageError, createTesseractSession, isDegradedOutput, pageFromTsv } from './tesseract-session.js';
import type { CoreConfig, CoreFactory, TesseractCoreModule } from './tesseract-session.js';

/** A fake core: records the order of events, prints whatever a spec asks it to while recognizing, and "reads" every image as the text it is given. */
function fakeCore(opts: { events?: string[]; printDuringRecognize?: (n: number) => string | undefined; setImageRc?: number; recognizeRc?: number; tsv?: string } = {}): { factory: CoreFactory; recognized: () => number } {
  let recognized = 0;
  const factory: CoreFactory = async (config: CoreConfig) => {
    opts.events?.push('core-instantiated');
    const mod: TesseractCoreModule = {
      FS: { writeFile: () => undefined, unlink: () => undefined },
      TessBaseAPI: class {
        Init(): number { return 0; }
        SetVariable(): void { /* none */ }
        SetImageFile(): number { return opts.setImageRc ?? 0; }
        Recognize(): number {
          recognized += 1;
          const line = opts.printDuringRecognize?.(recognized);
          if (line !== undefined) config.printErr?.(line);
          return opts.recognizeRc ?? 0;
        }
        GetUTF8Text(): string { return `page ${recognized}\n`; }
        MeanTextConf(): number { return 91; }
        GetTSVText(): string { return opts.tsv ?? ''; }
        End(): void { /* none */ }
      },
    };
    return mod;
  };
  return { factory, recognized: () => recognized };
}

const model = async (): Promise<Uint8Array> => new Uint8Array([1, 2, 3]);

describe('the WebAssembly memory cap', () => {
  it('converts megabytes to 64 KiB pages: 384 MB is 6,144 pages', () => {
    expect(wasmMaxMemPages(OCR_WASM_MAX_MB)).toBe(6144);
    expect(wasmMaxMemPages(256)).toBe(4096);
  });

  it('is applied BEFORE the core is instantiated, as --wasm-max-mem-pages', async () => {
    const events: string[] = [];
    const { factory } = fakeCore({ events });
    const session = await createTesseractSession({ loadCore: async () => factory, loadModel: model, wasmMaxMb: OCR_WASM_MAX_MB, setFlags: (flags) => events.push(`flags:${flags}`) });
    expect(events).toEqual(['flags:--wasm-max-mem-pages=6144', 'core-instantiated']);
    expect(session.appliedFlag).toBe('--wasm-max-mem-pages=6144');
  });

  it('is not applied when no cap is given (a spec session)', async () => {
    const events: string[] = [];
    const session = await createTesseractSession({ loadCore: async () => fakeCore({ events }).factory, loadModel: model, setFlags: (flags) => events.push(flags) });
    expect(events).toEqual(['core-instantiated']);
    expect(session.appliedFlag).toBeUndefined();
  });
});

describe('a degraded session is a failure, never a clean result (PD-229)', () => {
  it('recognizes the allocation-failure lines Leptonica prints and nothing ordinary', () => {
    for (const line of ['Error in pixCreateNoInit: pixdata_malloc fail for data', 'pixdata_malloc fail', 'Error in pixCreate: pix not made', 'Cannot allocate memory', 'RangeError: out of memory', 'memory allocation failed', 'could not allocate buffer']) expect(isDegradedOutput(line), line).toBe(true);
    for (const line of ['Detected 23 diacritics', 'Estimating resolution as 300', 'Page 1 of 1', 'Empty page!!', 'Warning: Invalid resolution 0 dpi. Using 70 instead.']) expect(isDegradedOutput(line), line).toBe(false);
  });

  it('throws TesseractDegradedError for the run that printed pixdata_malloc fail, marks the session, and refuses every later run', async () => {
    const lines: string[] = [];
    const { factory } = fakeCore({ printDuringRecognize: (n) => (n === 2 ? 'Error in pixCreateNoInit: pixdata_malloc fail for data' : undefined) });
    const session = await createTesseractSession({ loadCore: async () => factory, loadModel: model, onOutput: (l) => lines.push(l) });
    expect(session.recognize(new Uint8Array(1)).text).toBe('page 1\n');
    expect(() => session.recognize(new Uint8Array(1))).toThrow(TesseractDegradedError);
    expect(session.degraded).toBe(true);
    expect(() => session.recognize(new Uint8Array(1))).toThrow(TesseractDegradedError);
    expect(session.pages).toBe(1);
    expect(lines).toEqual(['Error in pixCreateNoInit: pixdata_malloc fail for data']);
  });

  it('is also an image error when the decoder says so, and a failure when Recognize does not return 0', async () => {
    const unreadable = await createTesseractSession({ loadCore: async () => fakeCore({ setImageRc: 1 }).factory, loadModel: model });
    expect(() => unreadable.recognize(new Uint8Array(1))).toThrow(TesseractImageError);
    const failing = await createTesseractSession({ loadCore: async () => fakeCore({ recognizeRc: 1 }).factory, loadModel: model });
    expect(() => failing.recognize(new Uint8Array(1))).toThrow('did not complete');
  });
});

describe('the OCR worker over a session (a fake core, real files)', () => {
  const dir = (): string => mkdtempSync(path.join(os.tmpdir(), 'ss-ocr-worker-'));
  const images = (d: string, n: number, bytes: Buffer = renderTextPng('A').png) => Array.from({ length: n }, (_, i) => {
    const inputPath = path.join(d, `in-${i}.png`);
    writeFileSync(inputPath, bytes);
    return { inputPath, outputPath: path.join(d, `out-${i}.json`), page: i };
  });

  it('writes one result file per image and reports the cap flag it applied', async () => {
    const d = dir();
    const events: string[] = [];
    const { factory } = fakeCore({ events });
    const payload = { images: images(d, 3), wasmMaxMb: OCR_WASM_MAX_MB, recyclePages: OCR_RECYCLE_PAGES };
    const out = await recognizeImages(payload, { loadCore: async () => factory, loadModel: model, setFlags: (f) => events.push(f) });
    expect(out.results.map((r) => r.outcome)).toEqual(['ok', 'ok', 'ok']);
    expect(out.appliedFlag).toBe('--wasm-max-mem-pages=6144');
    expect(events.filter((e) => e === 'core-instantiated')).toHaveLength(1);
    expect(JSON.parse(readFileSync(payload.images[2]!.outputPath, 'utf8')) as { page: number; text: string }).toMatchObject({ page: 2, text: 'page 3\n' });
  });

  it('stops after the recycle count: the rest of the batch is not-run (the runner starts a fresh child for them)', async () => {
    const d = dir();
    const { factory, recognized } = fakeCore();
    const out = await recognizeImages({ images: images(d, 5), wasmMaxMb: 384, recyclePages: 2 }, { loadCore: async () => factory, loadModel: model });
    expect(out.results.map((r) => r.outcome)).toEqual(['ok', 'ok', 'not-run', 'not-run', 'not-run']);
    expect(recognized()).toBe(2);
    expect(existsSync(images(d, 5)[3]!.outputPath)).toBe(false);
  });

  it('reports the degraded image as degraded with NO result file, and the later images as not-run', async () => {
    const d = dir();
    const { factory } = fakeCore({ printDuringRecognize: (n) => (n === 2 ? 'pixdata_malloc fail for data' : undefined) });
    const payload = { images: images(d, 4), wasmMaxMb: 384, recyclePages: 10 };
    const out = await recognizeImages(payload, { loadCore: async () => factory, loadModel: model });
    expect(out.results.map((r) => r.outcome)).toEqual(['ok', 'degraded', 'not-run', 'not-run']);
    expect(existsSync(payload.images[1]!.outputPath)).toBe(false);
  });

  it('refuses a hostile image from its header inside the worker too, without touching the core', async () => {
    const d = dir();
    let instantiated = false;
    const factory: CoreFactory = async () => { instantiated = true; throw new Error('must not be called'); };
    const hostile = images(d, 1, declaredSizePng(9000, 9000));
    const out = await recognizeImages({ images: hostile, wasmMaxMb: 384, recyclePages: 10 }, { loadCore: async () => factory, loadModel: model });
    expect(out.results).toEqual([{ outcome: 'refused', reason: 'too-many-pixels' }]);
    expect(instantiated).toBe(false);
  });

  it('reports an image the decoder cannot read as unreadable and an engine exception as failed', async () => {
    const d = dir();
    const unreadable = await recognizeImages({ images: images(d, 2), wasmMaxMb: 384, recyclePages: 10 }, { loadCore: async () => fakeCore({ setImageRc: 1 }).factory, loadModel: model });
    expect(unreadable.results.map((r) => r.outcome)).toEqual(['unreadable', 'unreadable']);
    const broken = await recognizeImages({ images: images(d, 2), wasmMaxMb: 384, recyclePages: 10 }, { loadCore: async () => { throw new Error('boom'); }, loadModel: model });
    expect(broken.results.map((r) => r.outcome)).toEqual(['failed', 'not-run']);
  });
});

describe('pageFromTsv', () => {
  const tsv = [
    'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext',
    '1\t1\t0\t0\t0\t0\t0\t0\t1000\t500\t-1\t',
    '2\t1\t1\t0\t0\t0\t100\t50\t400\t100\t-1\t',
    '3\t1\t1\t1\t0\t0\t100\t50\t400\t100\t-1\t',
    '4\t1\t1\t1\t1\t0\t100\t50\t400\t100\t-1\t',
    '5\t1\t1\t1\t1\t1\t100\t50\t150\t100\t90.5\tHello',
    '5\t1\t1\t1\t1\t2\t300\t50\t200\t100\t70\tworld',
    '5\t1\t1\t1\t1\t3\t520\t50\t10\t100\t-1\t',
  ].join('\n');

  it('builds block, line and word regions in page fractions, and a block and a line carry the mean of their words', () => {
    const page = pageFromTsv(3, 'Hello world\n', 81, tsv);
    expect(page).toMatchObject({ page: 3, text: 'Hello world\n', confidence: 0.81 });
    expect(page.regions.map((r) => r.kind)).toEqual(['block', 'line', 'word', 'word']);
    expect(page.regions[0]).toMatchObject({ box: { x: 0.1, y: 0.1, w: 0.4, h: 0.2 } });
    expect(page.regions[0]?.confidence).toBeCloseTo(0.8025, 4);
    expect(page.regions[2]).toMatchObject({ box: { x: 0.1, y: 0.1, w: 0.15, h: 0.2 }, confidence: 0.905 });
  });

  it('reports no confidence for a page without text, and no regions without a page frame', () => {
    expect(pageFromTsv(0, '  \n', 95, tsv).confidence).toBeNull();
    expect(pageFromTsv(0, 'x', 50, '').regions).toEqual([]);
  });
});
