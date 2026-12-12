import { checkImageHeader } from './image-limits.js';
import type { ImageHeaderCheck, ImageRefusal } from './image-limits.js';

/**
 * The Tesseract limits (32-SS4, Milestone 985; PD-229, PD-236). The PD-236 header check (10,000 px a side, 40 megapixels, 50 MiB) is the Hub-wide ceiling for any image decoder; Tesseract adds its own, lower
 * pixel cap because its memory is WebAssembly linear memory plus Leptonica's pixel buffers, which neither the V8 heap limit nor the Node `--max-old-space-size` bounds: a 25 MP page measured about 450 MB
 * peak with the PDF path and a 40 MP page plus Tesseract 712 MB (PD-229), so 25 MP is what a 512 MB worker class can hold. A larger image is REFUSED with a closed reason, not scaled: nothing in the Hub can
 * decode a photograph to shrink it (the page renderer of Milestone 986 renders PDF pages at no more than 25 MP in the first place).
 */
export const OCR_MAX_PIXELS = 25_000_000;
/** The OCR worker class: the child's `--max-old-space-size` and the figure the cgroup of a container is sized for (PD-229). */
export const OCR_WORKER_MEMORY_MB = 512;
/** The WebAssembly linear-memory ceiling set before the core is instantiated: 384 MB, which leaves the rest of the 512 MB to Leptonica's buffers, V8 and Node. */
export const OCR_WASM_MAX_MB = 384;
/** One 64 KiB WebAssembly page is 1/16 MB. */
export const wasmMaxMemPages = (megabytes: number): number => Math.max(1, Math.floor(megabytes * 16));
/** The child is recycled after this many pages (RSS rose from 196 to 272 MB over 12 pages in the Milestone 964 measurement). */
export const OCR_RECYCLE_PAGES = 10;
/** The wall-clock kill of one child (the measured worst case at the pixel cap was 5.4 s on a loaded machine; a recycled child holds at most 10 pages). */
export const OCR_TIMEOUT_MS = 120_000;

export const OCR_REFUSALS = ['too-many-bytes', 'unreadable', 'too-wide', 'too-many-pixels'] as const satisfies readonly ImageRefusal[];

/** The Hub-wide header check and then the Tesseract pixel cap. Reads the header only. */
export function checkOcrImage(bytes: Uint8Array, declaredBytes: number = bytes.byteLength): ImageHeaderCheck {
  const header = checkImageHeader(bytes, declaredBytes);
  if (!header.ok) return header;
  if (header.width * header.height > OCR_MAX_PIXELS) return { ok: false, reason: 'too-many-pixels', format: header.format, width: header.width, height: header.height };
  return header;
}
