import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createWorkerPool } from '../../workers/worker-pool.js';
import type { WorkerPool } from '../../workers/worker-pool.js';
import { createInkEngineRegistry } from './engine.js';
import { OcrEngineError, createOcrEngineRegistry } from './ocr-engine.js';
import { createOcrRunner } from './ocr-runner.js';
import type { OcrOutcome, OcrRunner } from './ocr-runner.js';
import { processorId } from './processors.js';
import { TESSERACT_INK_ENGINE_ID, TESSERACT_OCR_ENGINE_ID, TESSERACT_STATUS_NOTE, createTesseractEngines, registerTesseractEngines } from './tesseract-engine.js';
import { renderTextPng, strokesForText } from './text-image-fixture.js';
import { buildTestOcrBundle, testOcrCommand } from './test-ocr-bundle.js';
import { fakeEngine, fakeOcrEngine } from './recognition-fixture.js';

const signal = (): AbortSignal => new AbortController().signal;
const page = (text: string, confidence: number | null = 0.9, p = 0) => ({ page: p, text, confidence, regions: [] });
function fakeRunner(answer: (n: number) => OcrOutcome): { runner: OcrRunner; seen: Array<{ bytes: Uint8Array; page: number }> } {
  const seen: Array<{ bytes: Uint8Array; page: number }> = [];
  return {
    seen,
    runner: {
      recognize: async (request) => { seen.push({ bytes: request.bytes, page: request.page }); return answer(seen.length); },
      recognizeBatch: async (requests) => requests.map((_, i) => answer(i + 1)),
    },
  };
}

describe('the Tesseract engines (a scripted runner)', () => {
  it('registers as the default OCR engine and the handwriting fallback, with the stable ids, the core version and the processor ids', () => {
    const { runner } = fakeRunner(() => ({ ok: true, page: page('x') }));
    const ocr = createOcrEngineRegistry();
    const ink = createInkEngineRegistry();
    const engines = registerTesseractEngines({ ocr, ink }, { runner });
    expect(ocr.list()).toEqual([engines.ocr]);
    expect(ink.list()).toEqual([engines.ink]);
    expect(engines.ocr).toMatchObject({ id: TESSERACT_OCR_ENGINE_ID, kind: 'tesseract', version: '7.0.0', language: 'en', source: 'hub' });
    expect(engines.ink).toMatchObject({ id: TESSERACT_INK_ENGINE_ID, kind: 'tesseract', version: '7.0.0', language: 'en', source: 'hub' });
    expect(processorId('ocr', engines.ocr.kind)).toBe('ocr.tesseract');
    expect(processorId('ink', engines.ink.kind)).toBe('ink.tesseract');
    expect(engines.ocr.parameters).toEqual({ core: 'simd-lstm', model: 'tessdata_fast', pageSegmentation: 'auto' });
    expect(engines.ocr.statusNote?.()).toBe(TESSERACT_STATUS_NOTE);
    expect(TESSERACT_STATUS_NOTE).toMatch(/English, tessdata_fast/);
  });

  it('is preferred over Windows OCR whatever the registration order, and the Windows ink recognizer is preferred over it for strokes', async () => {
    const { runner } = fakeRunner(() => ({ ok: true, page: page('x') }));
    const engines = createTesseractEngines({ runner });
    const ocr = createOcrEngineRegistry([fakeOcrEngine({ id: 'windows-ocr', kind: 'windows-ocr' }), engines.ocr]);
    expect((await ocr.select())?.engine.id).toBe(TESSERACT_OCR_ENGINE_ID);
    const ink = createInkEngineRegistry([engines.ink, fakeEngine({ id: 'windows-ink-recognizer', kind: 'windows-ink' })]);
    expect((await ink.select())?.engine.id).toBe('windows-ink-recognizer');
    ink.unregister('windows-ink-recognizer');
    expect((await ink.select())?.engine.id).toBe(TESSERACT_INK_ENGINE_ID);
  });

  it('reads an image through the runner and returns the page it made', async () => {
    const { runner, seen } = fakeRunner(() => ({ ok: true, page: page('hello', 0.93, 4) }));
    const { ocr } = createTesseractEngines({ runner });
    const bytes = new Uint8Array([1, 2, 3]);
    expect(await ocr.recognize({ bytes, mediaType: 'image/png', page: 4, language: 'en' }, signal())).toEqual(page('hello', 0.93, 4));
    expect(seen).toEqual([{ bytes, page: 4 }]);
  });

  it('turns every failed outcome into an OcrEngineError with the closed code: an image refusal or a degraded run is final, a crashed worker is retryable', async () => {
    const run = async (code: string, retryable: boolean) => {
      const { ocr } = createTesseractEngines({ runner: fakeRunner(() => ({ ok: false, code: code as never, retryable })).runner });
      return ocr.recognize({ bytes: new Uint8Array(1), mediaType: 'image/png', page: 0, language: 'en' }, signal()).catch((e: unknown) => e);
    };
    for (const code of ['too-many-pixels', 'unreadable', 'degraded', 'timeout', 'out-of-memory']) {
      const error = await run(code, false);
      expect(error).toBeInstanceOf(OcrEngineError);
      expect(error).toMatchObject({ code, retryable: false, message: `ocr-failed: ${code}` });
    }
    expect(await run('crashed', true)).toMatchObject({ code: 'crashed', retryable: true });
  });

  it('is available when WebAssembly SIMD is, unavailable without it, and leaves the set for a cooldown after a crashed worker, then returns', async () => {
    let clock = 1_000;
    let simd = true;
    const { runner } = fakeRunner(() => ({ ok: false, code: 'crashed', retryable: true }));
    const { ocr, ink, reset } = createTesseractEngines({ runner, now: () => clock, simd: () => simd, failureCooldownMs: 60_000 });
    expect(await ocr.available()).toBe('ready');
    await expect(ocr.recognize({ bytes: new Uint8Array(1), mediaType: 'image/png', page: 0, language: 'en' }, signal())).rejects.toBeInstanceOf(OcrEngineError);
    expect(await ocr.available()).toBe('unavailable');
    expect(await ink.available()).toBe('unavailable'); // one worker, one state
    expect(ocr.statusNote?.()).toMatch(/failed to start recently/);
    clock += 61_000;
    expect(await ocr.available()).toBe('ready');
    simd = false;
    expect(await ocr.available()).toBe('unavailable');
    expect(ocr.statusNote?.()).toMatch(/SIMD/);
    simd = true;
    clock += 1;
    reset();
    expect(await ink.available()).toBe('ready');
  });

  it('does not cool down for an image failure', async () => {
    const { ocr } = createTesseractEngines({ runner: fakeRunner(() => ({ ok: false, code: 'too-many-pixels', retryable: false })).runner });
    await expect(ocr.recognize({ bytes: new Uint8Array(1), mediaType: 'image/png', page: 0, language: 'en' }, signal())).rejects.toBeInstanceOf(OcrEngineError);
    expect(await ocr.available()).toBe('ready');
  });

  it('reads strokes as rendered lines: one line per text line, the confidence, no stroke ids, and an empty set reads nothing without a worker', async () => {
    const { runner, seen } = fakeRunner(() => ({ ok: true, page: page('first line\n\n  second line \n', 0.8) }));
    const { ink } = createTesseractEngines({ runner });
    const result = await ink.recognize({ strokes: strokesForText('HELLO'), width: 600, height: 200 }, signal());
    expect(result).toEqual({ lines: [{ text: 'first line' }, { text: 'second line' }], confidence: 0.8 });
    expect(seen).toHaveLength(1);
    expect(Buffer.from(seen[0]!.bytes).subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47])); // a PNG
    expect(await ink.recognize({ strokes: [], width: 1, height: 1 }, signal())).toEqual({ lines: [] });
    expect(seen).toHaveLength(1);
  });
});

describe('the Tesseract engines over the real worker', () => {
  let bundle = '';
  let pool: WorkerPool | undefined;
  beforeAll(async () => { bundle = await buildTestOcrBundle(); }, 120_000);
  afterAll(async () => { await pool?.shutdown(); });

  async function engines() {
    const base = mkdtempSync(path.join(os.tmpdir(), 'ss-tess-engine-'));
    pool = createWorkerPool({ scratchRoot: path.join(base, 'workers'), command: testOcrCommand(bundle), size: 1 });
    await pool.start();
    return createTesseractEngines({ runner: createOcrRunner({ workers: pool, workDir: path.join(base, 'work') }) });
  }

  it('OCR: reads a printed image to its text with the confidence and regions the framework stores', async () => {
    const { ocr } = await engines();
    const result = await ocr.recognize({ bytes: renderTextPng('PAGE ONE OF TWO').png, mediaType: 'image/png', page: 0, language: 'en' }, signal());
    expect(result.text.replace(/\s+/g, ' ').trim().toUpperCase()).toBe('PAGE ONE OF TWO');
    expect(result.confidence).toBeGreaterThan(0.6);
    expect(result.regions.length).toBeGreaterThan(3);
  }, 60_000);

  it('ink: renders line-drawn strokes to a PNG and reads them (the Hub fallback of PD-224)', async () => {
    const { ink } = await engines();
    const result = await ink.recognize({ strokes: strokesForText('HELLO WORLD'), width: 900, height: 200 }, signal());
    expect(result.lines.map((l) => l.text).join(' ').toUpperCase().replace(/[^A-Z]/g, '')).toBe('HELLOWORLD');
  }, 60_000);
});
