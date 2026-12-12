import v8 from 'node:v8';
import { wasmMaxMemPages } from './ocr-limits.js';
import type { PageRecognition, RegionConfidence } from './processors.js';

/**
 * One Tesseract session: the `tesseract.js-core` WebAssembly core (the `simd-lstm` build, used directly: no `tesseract.js` wrapper, no worker threads) with the English `tessdata_fast` model in the core's
 * in-memory file system, the LSTM engine only. It runs INSIDE an OCR worker child (`ocr-worker.ts`), never in the Hub process (32-SS4, Milestone 985; PD-229). Proven in the Milestone 964 prototype
 * (`docs/delivery/spikes/ss4/recognition/tess/tess-engine.cjs`).
 *
 * - **The WebAssembly cap is set first.** `v8.setFlagsFromString('--wasm-max-mem-pages=N')` must run BEFORE the core instantiates its memory, so `createTesseractSession` applies it before it calls the core factory.
 *   A low cap never crashed the prototype: Leptonica logs `pixdata_malloc fail` and carries on. So every line the core prints is read, and a line that says an allocation failed marks the session DEGRADED: a result
 *   produced after that is never returned as clean (`TesseractDegradedError`), and the worker ends its process.
 * - **Image decoding is Leptonica's** (PNG, JPEG, BMP, PNM); the caller has already run the PD-236 header check, because a decoder allocates from what the header states.
 * - The result is the engine's own text, a 0 to 1 mean confidence for the page and, per block, line and word, a box in fractions of the page and a 0 to 1 confidence (from the TSV; a block and a line carry the
 *   mean of their words).
 */

/** A line the core printed that means memory ran out or a buffer could not be made. */
export const DEGRADED_OUTPUT = /pixdata_malloc fail|pix not made|pixCreate.*(?:fail|error)|\balloc(?:ation)?\b.*\bfail|out of memory|cannot allocate|memory allocation fail|could not allocate/i;

/** True for a stderr or stdout line of the core that must never be read as a clean result. */
export const isDegradedOutput = (line: string): boolean => DEGRADED_OUTPUT.test(line);

export class TesseractDegradedError extends Error {
  override readonly name = 'TesseractDegradedError';
  constructor(readonly line: string) {
    super(`Tesseract reported a memory failure (${line.slice(0, 120)}); the result is not trustworthy.`);
  }
}

/** The image could not be decoded (or the engine refused it). */
export class TesseractImageError extends Error {
  override readonly name = 'TesseractImageError';
}

/** The slice of the core module this file uses. */
export interface TesseractTessApi {
  Init(dataPath: string | null, language: string, oem: number, config?: unknown): number;
  SetVariable(name: string, value: string): unknown;
  SetImageFile(exifOrientation: number, preprocess: number): number;
  Recognize(monitor: unknown): number;
  GetUTF8Text(): string;
  MeanTextConf(): number;
  GetTSVText(): string;
  End(): void;
}
export interface TesseractCoreModule {
  FS: { writeFile(path: string, data: Uint8Array): void; unlink(path: string): void };
  TessBaseAPI: new () => TesseractTessApi;
}
export interface CoreConfig {
  TesseractProgress?: (progress: unknown) => void;
  print?: (line: string) => void;
  printErr?: (line: string) => void;
}
export type CoreFactory = (config: CoreConfig) => Promise<TesseractCoreModule>;

export interface TesseractSessionOptions {
  loadCore: () => Promise<CoreFactory>;
  loadModel: () => Promise<Uint8Array>;
  /** The WebAssembly memory ceiling in MB (default none: a spec's session; production always passes `OCR_WASM_MAX_MB`). */
  wasmMaxMb?: number;
  /** Specs: records the flag instead of changing V8's. */
  setFlags?: (flags: string) => void;
  /** Receives every line the core prints (after the degraded check). */
  onOutput?: (line: string) => void;
}

export interface TesseractSession {
  /** `--wasm-max-mem-pages=N` if a cap was applied, else undefined. */
  readonly appliedFlag: string | undefined;
  /** Pages recognized by this session so far. */
  readonly pages: number;
  /** A memory failure was printed at some point: nothing from this session is trusted any more. */
  readonly degraded: boolean;
  recognize(image: Uint8Array, page?: number): PageRecognition;
  end(): void;
}

export async function createTesseractSession(options: TesseractSessionOptions): Promise<TesseractSession> {
  let appliedFlag: string | undefined;
  if (options.wasmMaxMb !== undefined) {
    appliedFlag = `--wasm-max-mem-pages=${wasmMaxMemPages(options.wasmMaxMb)}`;
    (options.setFlags ?? ((flags: string): void => v8.setFlagsFromString(flags)))(appliedFlag);
  }
  let degradedLine: string | undefined;
  const note = (line: string): void => {
    if (degradedLine === undefined && isDegradedOutput(line)) degradedLine = line;
    options.onOutput?.(line);
  };
  const core = await options.loadCore();
  const mod = await core({ TesseractProgress() { /* no progress: a result is one call */ }, print: note, printErr: note });
  mod.FS.writeFile('./eng.traineddata', await options.loadModel());
  const api = new mod.TessBaseAPI();
  if (api.Init(null, 'eng', 1 /* OEM_LSTM_ONLY */, undefined) === -1) throw new Error('Tesseract could not load the English model.');
  let pages = 0;
  const failIfDegraded = (): void => { if (degradedLine !== undefined) throw new TesseractDegradedError(degradedLine); };

  return {
    appliedFlag,
    get pages() { return pages; },
    get degraded() { return degradedLine !== undefined; },
    recognize(image, page = 0) {
      failIfDegraded();
      mod.FS.writeFile('/input', image);
      try {
        if (api.SetImageFile(1 /* EXIF orientation: normal */, 0) === 1) {
          failIfDegraded();
          throw new TesseractImageError('The image could not be read.');
        }
        if (api.Recognize(null) !== 0) {
          failIfDegraded();
          throw new Error('Tesseract did not complete the recognition.');
        }
        const text = api.GetUTF8Text();
        const meanPercent = api.MeanTextConf();
        const tsv = api.GetTSVText();
        failIfDegraded();
        pages += 1;
        return pageFromTsv(page, text, meanPercent, tsv);
      } finally {
        try { mod.FS.unlink('/input'); } catch { /* already gone */ }
      }
    },
    end() { try { api.End(); } catch { /* the child is about to exit */ } },
  };
}

interface Row { level: number; block: number; par: number; line: number; left: number; top: number; width: number; height: number; conf: number; text: string }

function parseTsv(tsv: string): Row[] {
  const rows: Row[] = [];
  for (const raw of tsv.split('\n')) {
    const c = raw.split('\t');
    if (c.length < 11) continue;
    const level = Number(c[0]);
    if (!Number.isInteger(level)) continue;
    rows.push({ level, block: Number(c[2]), par: Number(c[3]), line: Number(c[4]), left: Number(c[6]), top: Number(c[7]), width: Number(c[8]), height: Number(c[9]), conf: Number(c[10]), text: (c[11] ?? '').trim() });
  }
  return rows;
}

const mean = (values: readonly number[]): number | null => (values.length === 0 ? null : values.reduce((s, v) => s + v, 0) / values.length);

/** Builds a page from the core's text, its 0 to 100 mean confidence and its TSV. Pure, so a spec can feed it canned output. */
export function pageFromTsv(page: number, text: string, meanPercent: number, tsv: string): PageRecognition {
  const rows = parseTsv(tsv);
  const frame = rows.find((r) => r.level === 1);
  const pageWidth = frame !== undefined && frame.width > 0 ? frame.width : 0;
  const pageHeight = frame !== undefined && frame.height > 0 ? frame.height : 0;
  const regions: RegionConfidence[] = [];
  if (pageWidth > 0 && pageHeight > 0) {
    const box = (r: Row): RegionConfidence['box'] => ({ x: r.left / pageWidth, y: r.top / pageHeight, w: r.width / pageWidth, h: r.height / pageHeight });
    const words = rows.filter((r) => r.level === 5 && r.text.length > 0 && r.conf >= 0);
    const lineConf = new Map<string, number[]>();
    const blockConf = new Map<number, number[]>();
    for (const w of words) {
      const lineKey = `${w.block}.${w.par}.${w.line}`;
      lineConf.set(lineKey, [...(lineConf.get(lineKey) ?? []), w.conf]);
      blockConf.set(w.block, [...(blockConf.get(w.block) ?? []), w.conf]);
    }
    for (const r of rows) {
      if (r.level === 2) {
        const conf = mean(blockConf.get(r.block) ?? []);
        if (conf !== null) regions.push({ kind: 'block', box: box(r), confidence: conf / 100 });
      } else if (r.level === 4) {
        const conf = mean(lineConf.get(`${r.block}.${r.par}.${r.line}`) ?? []);
        if (conf !== null) regions.push({ kind: 'line', box: box(r), confidence: conf / 100 });
      } else if (r.level === 5 && r.text.length > 0 && r.conf >= 0) {
        regions.push({ kind: 'word', box: box(r), confidence: r.conf / 100 });
      }
    }
  }
  const hasText = text.replace(/\s+/g, '').length > 0;
  return { page, text, confidence: hasText && Number.isFinite(meanPercent) ? Math.min(1, Math.max(0, meanPercent / 100)) : null, regions };
}
