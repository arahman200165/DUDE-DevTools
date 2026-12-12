import { createRequire } from 'node:module';
import path from 'node:path';
import { scanPdfStreams } from '../processing/pdf-extract.js';
import { checkDecodedImageSize } from './image-limits.js';
import { OCR_MAX_PIXELS } from './ocr-limits.js';
import { encodePng } from './stroke-png.js';

/**
 * Rendering ONE PDF page to a PNG for OCR (32-SS4, Milestone 986; PD-230, PD-236, the Milestone 964 spike). It runs ONLY inside the render worker (`pdf-render-worker.ts`): a child process of the worker pool with a
 * heap ceiling and the parent's wall-clock kill, never in the Hub. Rendering and OCR are separate children, so the canvas (native memory, about 90 MB plus 14 MB per megapixel, which no heap cap bounds) is gone before
 * Tesseract starts.
 *
 * - **The scale** is `min(300 / 72, 10,000 / the longest side, sqrt(25,000,000 / the page area))`, applied BEFORE the canvas is created: A3 stays at 300 DPI (17.4 MP), an A2 renders near 225 DPI. A page that needs more is
 *   rendered at the capped scale and flagged `reducedResolution`, never refused.
 * - **A scanned page skips rendering.** A page that is ONE image covering at least 90 % of the page, drawn upright at rotation 0 with nothing else painted on it (what a scanner app or a Samsung image page writes), yields
 *   its decoded pixels from `getOperatorList` and `page.objs.get` with no canvas (180 ms, 119 MB against 210 MB in the spike, an identical OCR result), encoded as a PNG by `node:zlib` at level 1. An image over the OCR
 *   caps falls to the rendering path, which scales it down; a page that is anything else (vector, mixed, text over an image, rotated) needs the canvas.
 * - **The canvas is `@napi-rs/canvas` 1.2.1**, a native addon that cannot go inside the SEA: the worker loads it itself from a directory the Hub names (`loadPdfCanvas`). In an esbuild CJS bundle `import.meta.url` is empty,
 *   so pdf.js can neither find the package nor a canvas factory; the worker sets `DOMMatrix`, `Path2D` and `ImageData` on `globalThis` from the package BEFORE it imports pdf.js and passes pdf.js a `CanvasFactory`. Without
 *   the package a scanned page still works and any other page answers `needs-canvas` (the page stays "awaiting text recognition" with that reason, the job does not fail).
 * - **Hostile files are closed answers:** the Flate pre-scan (`scanPdfStreams`) refuses a decompression bomb, `encrypted`, `malformed` and `page-out-of-range` come from the open, a page whose size is not a finite
 *   number within the PDF limits (or an embedded image over 100 megapixels) is `too-complex`, and an image that cannot be decoded in time falls to the rendering path.
 */
export const RENDER_DPI = 300;
export const RENDER_MAX_SIDE_PX = 10_000;
/** The same 25 MP ceiling the Tesseract adapter enforces (`OCR_MAX_PIXELS`). */
export const RENDER_MAX_PIXELS = OCR_MAX_PIXELS;
/** A page whose one image covers at least this share of it is a scan. */
export const SCANNED_COVERAGE = 0.9;
/** The largest page side, in points, a render is attempted for (the PDF limit is 14,400; a page that claims more is hostile). */
export const RENDER_MAX_PAGE_POINTS = 200_000;
/** An embedded image larger than this many pixels is refused before pdf.js decodes it (4 bytes a pixel would be 400 MB). */
export const RENDER_MAX_EMBEDDED_PIXELS = 100_000_000;
const IMAGE_DECODE_TIMEOUT_MS = 20_000;

export type RenderRefusal = 'encrypted' | 'malformed' | 'too-complex' | 'page-out-of-range' | 'needs-canvas' | 'render-failed';

export type PageRender =
  | { ok: true; mode: 'scanned' | 'rendered'; png: Buffer; width: number; height: number; reducedResolution: boolean; effectiveDpi: number }
  | { ok: false; reason: RenderRefusal };

/** The scale for a page of `widthPt` x `heightPt` points and whether it was capped under 300 DPI. */
export function renderScale(widthPt: number, heightPt: number, dpi = RENDER_DPI): { scale: number; reduced: boolean; dpi: number } {
  const wanted = dpi / 72;
  const sideCap = RENDER_MAX_SIDE_PX / Math.max(widthPt, heightPt);
  const areaCap = Math.sqrt(RENDER_MAX_PIXELS / (widthPt * heightPt));
  const cap = Math.min(sideCap, areaCap) * 0.999; // the canvas is the rounded-up size: never a pixel over the ceiling
  const scale = Math.min(wanted, cap);
  return { scale, reduced: scale < wanted, dpi: Math.round(scale * 72) };
}

// ---- the canvas package ----------------------------------------------------------------------------------------------------------------------------------------------

interface CanvasContext2D { fillStyle: unknown; fillRect(x: number, y: number, w: number, h: number): void }
export interface PdfCanvas { width: number; height: number; getContext(type: '2d', options?: Record<string, unknown>): CanvasContext2D; toBuffer(mime: 'image/png'): Buffer }
export interface PdfCanvasModule {
  createCanvas(width: number, height: number): PdfCanvas;
  DOMMatrix?: unknown;
  Path2D?: unknown;
  ImageData?: unknown;
}

/** Loads `@napi-rs/canvas` as `require` would from a file inside `root` (a directory with `node_modules`, or the side folder staged beside the executable). Undefined when it is not there or its addon does not load. */
export function loadPdfCanvas(root: string | undefined): PdfCanvasModule | undefined {
  if (root === undefined) return undefined;
  try {
    const loaded = createRequire(path.join(root, 'noop.cjs'))('@napi-rs/canvas') as PdfCanvasModule;
    return typeof loaded.createCanvas === 'function' ? loaded : undefined;
  } catch {
    return undefined;
  }
}

/** pdf.js's canvas factory over a canvas module the worker loaded itself (its own would `createRequire(import.meta.url)`, which a CJS bundle cannot do). */
function canvasFactoryOver(canvasModule: PdfCanvasModule): new () => unknown {
  return class {
    create(width: number, height: number): { canvas: PdfCanvas; context: CanvasContext2D } {
      if (width <= 0 || height <= 0) throw new Error('Invalid canvas size');
      const canvas = canvasModule.createCanvas(width, height);
      return { canvas, context: canvas.getContext('2d', { willReadFrequently: true }) };
    }
    reset(pair: { canvas: PdfCanvas }, width: number, height: number): void { pair.canvas.width = width; pair.canvas.height = height; }
    destroy(pair: { canvas: PdfCanvas | null; context: unknown }): void { if (pair.canvas !== null) { pair.canvas.width = 0; pair.canvas.height = 0; } pair.canvas = null; pair.context = null; }
    getNoAlphaContext(canvas: PdfCanvas): CanvasContext2D { return canvas.getContext('2d', { alpha: false, willReadFrequently: true }); }
  };
}

// ---- the pre-scan of embedded image sizes ----------------------------------------------------------------------------------------------------------------------------

/**
 * True when no image XObject whose dictionary is visible in the file declares more than `RENDER_MAX_EMBEDDED_PIXELS` pixels. A dictionary inside an object stream is not visible here; the heap ceiling, the
 * parent's wall-clock kill and the decoder's own limits are the second line, as for the Flate pre-scan.
 */
export function embeddedImagesWithinLimits(bytes: Uint8Array): boolean {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
  const marker = /\/Subtype\s*\/Image\b/g;
  let match: RegExpExecArray | null;
  while ((match = marker.exec(text)) !== null) {
    const from = Math.max(0, match.index - 400);
    const window = text.slice(from, match.index + 400);
    const width = /\/Width\s+(\d+)/.exec(window)?.[1];
    const height = /\/Height\s+(\d+)/.exec(window)?.[1];
    if (width !== undefined && height !== undefined && Number(width) * Number(height) > RENDER_MAX_EMBEDDED_PIXELS) return false;
  }
  return true;
}

// ---- scanned-page detection ------------------------------------------------------------------------------------------------------------------------------------------

type Matrix = readonly [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** PDF `cm`: the new matrix `m` is applied before the current one (row vectors). */
function multiply(m: readonly number[], ctm: Matrix): Matrix {
  const [a2, b2, c2, d2, e2, f2] = m as Matrix;
  const [a1, b1, c1, d1, e1, f1] = ctm;
  return [a2 * a1 + b2 * c1, a2 * b1 + b2 * d1, c2 * a1 + d2 * c1, c2 * b1 + d2 * d1, e2 * a1 + f2 * c1 + e1, e2 * b1 + f2 * d1 + f1];
}

export interface ScannedPlacement { imageId: string; coverage: number }

/** The single image a page is made of, when it is one that covers at least `SCANNED_COVERAGE` of the page drawn upright and nothing else paints; otherwise undefined. */
export function findScannedImage(ops: { fnArray: ArrayLike<number>; argsArray: ArrayLike<unknown> }, OPS: Record<string, number>, pageAreaPt: number): ScannedPlacement | undefined {
  const painting = new Set<number>(['showText', 'showSpacedText', 'nextLineShowText', 'nextLineSetSpacingShowText', 'constructPath', 'rawFillPath', 'fill', 'eoFill', 'fillStroke', 'eoFillStroke', 'stroke', 'closeStroke', 'closeFillStroke', 'closeEOFillStroke', 'shadingFill', 'paintInlineImageXObject', 'paintInlineImageXObjectGroup', 'paintImageMaskXObject', 'paintImageMaskXObjectGroup', 'paintImageXObjectRepeat', 'paintImageMaskXObjectRepeat', 'paintSolidColorImageMask']
    .map((name) => OPS[name]).filter((value): value is number => typeof value === 'number'));
  const stack: Matrix[] = [];
  let ctm: Matrix = IDENTITY;
  let found: ScannedPlacement | undefined;
  for (let i = 0; i < ops.fnArray.length; i += 1) {
    const fn = ops.fnArray[i] as number;
    const args = ops.argsArray[i] as unknown;
    if (fn === OPS['save']) stack.push(ctm);
    else if (fn === OPS['restore']) ctm = stack.pop() ?? ctm;
    else if (fn === OPS['transform']) { if (Array.isArray(args) && args.length === 6) ctm = multiply(args as number[], ctm); }
    else if (fn === OPS['paintFormXObjectBegin']) { stack.push(ctm); if (Array.isArray(args) && Array.isArray(args[0]) && args[0].length === 6) ctm = multiply(args[0] as number[], ctm); }
    else if (fn === OPS['paintFormXObjectEnd']) ctm = stack.pop() ?? ctm;
    else if (fn === OPS['paintImageXObject']) {
      if (found !== undefined || !Array.isArray(args) || typeof args[0] !== 'string') return undefined; // a second image, or one we cannot name
      const [a, b, c, d] = ctm;
      const upright = a > 0 && d > 0 && Math.abs(b) <= 1e-6 * Math.max(a, d) && Math.abs(c) <= 1e-6 * Math.max(a, d);
      if (!upright) return undefined;
      found = { imageId: args[0], coverage: (a * d) / pageAreaPt };
    } else if (painting.has(fn)) return undefined;
  }
  return found !== undefined && found.coverage >= SCANNED_COVERAGE ? found : undefined;
}

interface DecodedImage { width?: unknown; height?: unknown; kind?: unknown; data?: unknown; bitmap?: unknown }

/** The decoded pixels of a pdf.js image object as a PNG (grayscale for a 1-bit image, RGB otherwise), or undefined when the object has no pixel data (a bitmap, or an unknown layout). */
export function encodeDecodedImage(image: DecodedImage): { png: Buffer; width: number; height: number } | undefined {
  const width = image.width;
  const height = image.height;
  if (typeof width !== 'number' || typeof height !== 'number' || !Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) return undefined;
  if (!(image.data instanceof Uint8Array || image.data instanceof Uint8ClampedArray)) return undefined;
  const data = image.data;
  if (image.kind === 1) {
    // ImageKind.GRAYSCALE_1BPP: bits, most significant first, each row padded to a whole byte; 1 is white.
    const stride = (width + 7) >> 3;
    if (data.length < stride * height) return undefined;
    const gray = new Uint8Array(width * height);
    for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) gray[y * width + x] = (data[y * stride + (x >> 3)]! >> (7 - (x & 7))) & 1 ? 255 : 0;
    return { png: encodePng(gray, width, height, 1, 1), width, height };
  }
  if (image.kind === 2) {
    if (data.length < width * height * 3) return undefined;
    return { png: encodePng(new Uint8Array(data.buffer, data.byteOffset, width * height * 3), width, height, 3, 1), width, height };
  }
  if (image.kind === 3) {
    if (data.length < width * height * 4) return undefined;
    const rgb = new Uint8Array(width * height * 3);
    for (let i = 0, j = 0; i < width * height * 4; i += 4) {
      const alpha = data[i + 3]!;
      if (alpha === 255) { rgb[j++] = data[i]!; rgb[j++] = data[i + 1]!; rgb[j++] = data[i + 2]!; } else { // composite over white, as a page does
        rgb[j++] = 255 - (((255 - data[i]!) * alpha) >> 8); rgb[j++] = 255 - (((255 - data[i + 1]!) * alpha) >> 8); rgb[j++] = 255 - (((255 - data[i + 2]!) * alpha) >> 8);
      }
    }
    return { png: encodePng(rgb, width, height, 3, 1), width, height };
  }
  return undefined;
}

// ---- the render --------------------------------------------------------------------------------------------------------------------------------------------------------

export interface RenderInput {
  bytes: Uint8Array;
  /** 1-based. */
  page: number;
  /** A directory `@napi-rs/canvas` resolves from, or undefined when the rendering component is not installed. */
  canvasRoot?: string | undefined;
  /** Specs: an already loaded canvas module (or `null` for none) instead of `canvasRoot`. */
  canvas?: PdfCanvasModule | null;
  /** The wanted resolution (default `RENDER_DPI`, 300): the render-check harness (Milestone 987) draws at a low one. The same 25 MP and 10,000 px caps apply. */
  dpi?: number;
}

const isCanvasFree = (page: { rotate?: unknown }): boolean => page.rotate === 0 || page.rotate === undefined;

function decodeImage(objs: { get(id: string, callback: (value: unknown) => void): unknown }, id: string): Promise<DecodedImage | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), IMAGE_DECODE_TIMEOUT_MS);
    try {
      objs.get(id, (value) => { clearTimeout(timer); resolve(typeof value === 'object' && value !== null ? (value as DecodedImage) : undefined); });
    } catch {
      clearTimeout(timer);
      resolve(undefined);
    }
  });
}

/** Renders one page of a PDF to a PNG (see the header). Closed refusals are returned; anything unexpected is thrown (the parent treats a throw as a retryable crash). */
export async function renderPdfPage(input: RenderInput): Promise<PageRender> {
  const { bytes } = input;
  if (!scanPdfStreams(bytes) || !embeddedImagesWithinLimits(bytes)) return { ok: false, reason: 'too-complex' };
  const canvasModule = input.canvas === undefined ? loadPdfCanvas(input.canvasRoot) : input.canvas ?? undefined;
  const globals = globalThis as Record<string, unknown>;
  if (canvasModule !== undefined) {
    if (globals['DOMMatrix'] === undefined && canvasModule.DOMMatrix !== undefined) globals['DOMMatrix'] = canvasModule.DOMMatrix;
    if (globals['Path2D'] === undefined && canvasModule.Path2D !== undefined) globals['Path2D'] = canvasModule.Path2D;
    if (globals['ImageData'] === undefined && canvasModule.ImageData !== undefined) globals['ImageData'] = canvasModule.ImageData;
  }
  // pdf.js reports through `console.log` (stdout is a worker's protocol channel) and warns about a missing canvas: both are silenced while it loads and runs.
  const saved = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  const quiet = (): void => undefined;
  console.log = quiet; console.warn = quiet; console.error = quiet; console.info = quiet;
  try {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    globals['pdfjsWorker'] ??= await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
    const task = pdfjs.getDocument({
      ...(canvasModule === undefined ? {} : { CanvasFactory: canvasFactoryOver(canvasModule) }),
      data: new Uint8Array(bytes), disableFontFace: true, useSystemFonts: false, useWorkerFetch: false, enableXfa: false,
      disableAutoFetch: true, disableStream: true, disableRange: true, verbosity: 0,
    } as Parameters<typeof pdfjs.getDocument>[0]);
    let doc;
    try {
      doc = await task.promise;
    } catch (error) {
      if ((error as { name?: unknown } | null)?.name === 'PasswordException') return { ok: false, reason: 'encrypted' };
      return { ok: false, reason: 'malformed' };
    }
    try {
      if (!Number.isInteger(doc.numPages) || doc.numPages < 1) return { ok: false, reason: 'malformed' };
      if (!Number.isInteger(input.page) || input.page < 1 || input.page > doc.numPages) return { ok: false, reason: 'page-out-of-range' };
      let page;
      try { page = await doc.getPage(input.page); } catch { return { ok: false, reason: 'malformed' }; }
      try {
        const view = page.view as number[];
        const widthPt = Math.abs((view[2] ?? 0) - (view[0] ?? 0));
        const heightPt = Math.abs((view[3] ?? 0) - (view[1] ?? 0));
        if (![widthPt, heightPt].every((v) => Number.isFinite(v) && v >= 1 && v <= RENDER_MAX_PAGE_POINTS)) return { ok: false, reason: 'too-complex' };

        // The scanned fast path: one upright image over the page, no canvas.
        if (isCanvasFree(page as { rotate?: unknown })) {
          const ops = await page.getOperatorList();
          const placement = findScannedImage(ops as unknown as { fnArray: ArrayLike<number>; argsArray: ArrayLike<unknown> }, pdfjs.OPS as unknown as Record<string, number>, widthPt * heightPt);
          if (placement !== undefined) {
            const image = await decodeImage(page.objs as unknown as { get(id: string, cb: (v: unknown) => void): unknown }, placement.imageId);
            const w = typeof image?.width === 'number' ? image.width : 0;
            const h = typeof image?.height === 'number' ? image.height : 0;
            if (image !== undefined && checkDecodedImageSize(w, h).ok && w * h <= RENDER_MAX_PIXELS) {
              const encoded = encodeDecodedImage(image);
              if (encoded !== undefined) return { ok: true, mode: 'scanned', ...encoded, reducedResolution: false, effectiveDpi: Math.round(w / (widthPt / 72)) };
            }
          }
        }

        // Everything else is drawn.
        if (canvasModule === undefined) return { ok: false, reason: 'needs-canvas' };
        const { scale, reduced, dpi } = renderScale(widthPt, heightPt, input.dpi);
        const viewport = page.getViewport({ scale });
        const width = Math.max(1, Math.ceil(viewport.width));
        const height = Math.max(1, Math.ceil(viewport.height));
        if (width * height > RENDER_MAX_PIXELS || width > RENDER_MAX_SIDE_PX || height > RENDER_MAX_SIDE_PX) return { ok: false, reason: 'too-complex' };
        const canvas = canvasModule.createCanvas(width, height);
        try {
          const context = canvas.getContext('2d');
          context.fillStyle = '#ffffff';
          context.fillRect(0, 0, width, height);
          await page.render({ canvasContext: context, viewport, canvas } as unknown as Parameters<typeof page.render>[0]).promise;
          const png = canvas.toBuffer('image/png');
          return { ok: true, mode: 'rendered', png, width, height, reducedResolution: reduced, effectiveDpi: dpi };
        } catch {
          return { ok: false, reason: 'render-failed' };
        } finally {
          canvas.width = 0; // the native bitmap is released before anything else runs
          canvas.height = 0;
        }
      } finally {
        page.cleanup();
      }
    } finally {
      await task.destroy().catch(() => undefined);
    }
  } finally {
    console.log = saved.log; console.warn = saved.warn; console.error = saved.error; console.info = saved.info;
  }
}
