import { deflateSync } from 'node:zlib';
import type { RecognitionStroke } from '@dude-devtools/savesphere';
import { OCR_MAX_PIXELS } from './ocr-limits.js';
import { IMAGE_LIMITS } from './image-limits.js';

/**
 * Strokes to a PNG for Tesseract (32-SS4, Milestone 985; PD-224, PD-229): the Hub fallback of handwriting recognition where the Windows ink recognizer is not available. Black ink on a white page, one grayscale
 * channel, encoded with `node:zlib` (no canvas, no DOM, no dependency).
 *
 * **Why not `@dude-devtools/savesphere-ink`'s renderer.** That renderer draws a stored `Stroke` (brush family, size, transform) as tessellated polygons into a canvas context or an SVG string; it has no rasterizer,
 * and the engine's input here is not a `Stroke` but the recognizer's `DecodedStrokeSet`: plain point columns in container coordinates with a pressure, which is all a recognizer is given. So this file draws that: each
 * segment is a run of round stamps whose width follows the pressure (2 + 3 x pressure container units, the width the Milestone 964 corpus was rendered with), with a one pixel soft edge so the glyphs are not stair-stepped.
 *
 * **Scale.** The page is drawn at the container's own scale or larger, never smaller: the scale is chosen from the strokes (the median stroke height stands for the x-height, a line is about 2.4 times that) to put a
 * line at about `TARGET_LINE_PX` pixels, between 1 and `MAX_SCALE`, and then reduced if the page would pass the 25 MP Tesseract cap or 10,000 pixels a side. **Measured, not assumed (Milestone 985, the 12 Milestone 964
 * stroke sets at 1, 1.25, 1.5, 2 and 3 times):** one to one gave a mean character error of 11.6 % (the Milestone 964 figure was 11.0 %) and every larger scale was no better on average (13.9 % at 2 times, and a
 * single wide line drawn at 3 times, 7,000 pixels across, made Tesseract hallucinate), so the target is the 66 pixels per line of that corpus, not the 300 a scanned page gets: handwriting drawn at a normal pen size
 * is left alone, and only small ink (a phone-sized note, a line under 66 pixels) is enlarged.
 */
export const TARGET_LINE_PX = 66;
export const MAX_SCALE = 6;
export const PAGE_MARGIN_PX = 48;
/** The most points drawn from one set (the Windows engine's total is 150,000; a set over this is refused by the caller's bounds, this only guards the loop). */
export const MAX_DRAWN_POINTS = 400_000;

export interface StrokeRaster {
  png: Buffer;
  width: number;
  height: number;
  scale: number;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[mid] as number) : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}

/** The pixel scale to draw `strokes` at. */
export function suggestScale(strokes: readonly RecognitionStroke[], targetLinePx: number = TARGET_LINE_PX): number {
  const heights: number[] = [];
  for (const stroke of strokes) {
    let lo = Infinity;
    let hi = -Infinity;
    for (const y of stroke.y) { if (y < lo) lo = y; if (y > hi) hi = y; }
    if (hi > lo) heights.push(hi - lo);
  }
  const xHeight = median(heights);
  if (!(xHeight > 0)) return 1;
  return Math.min(MAX_SCALE, Math.max(1, targetLinePx / (xHeight * 2.4)));
}

const CRC_TABLE = ((): Uint32Array => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = (CRC_TABLE[(c ^ byte) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  out.set(data, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** An 8-bit grayscale (1 channel) or RGB (3 channels) PNG of `pixels` (row-major, `width` x `height`), deflated at `level` (the page renderer uses 1: 40 ms for a Letter scan at 300 DPI). */
export function encodePng(pixels: Uint8Array, width: number, height: number, channels: 1 | 3, level = 6): Buffer {
  const stride = width * channels;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter: none
    raw.set(pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = channels === 1 ? 0 : 2; // grayscale or truecolour
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw, { level })), chunk('IEND', new Uint8Array(0))]);
}

/** An 8-bit grayscale PNG of `pixels` (row-major, `width` x `height`). */
export const encodeGrayPng = (pixels: Uint8Array, width: number, height: number): Buffer => encodePng(pixels, width, height, 1);

const finite = (value: number): boolean => Number.isFinite(value);

/**
 * Draws the strokes (container coordinates) black on white. Returns undefined when there is nothing to draw (no stroke has a finite point). `scale` overrides the automatic scale (specs and the
 * measurement script); the page is never larger than the Tesseract caps whatever it says.
 */
export function renderStrokesToPng(strokes: readonly RecognitionStroke[], options: { scale?: number } = {}): StrokeRaster | undefined {
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity; let points = 0;
  for (const stroke of strokes) {
    const n = Math.min(stroke.x.length, stroke.y.length);
    for (let i = 0; i < n; i += 1) {
      const x = stroke.x[i] as number; const y = stroke.y[i] as number;
      if (!finite(x) || !finite(y)) continue;
      points += 1;
      if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
  }
  if (points === 0 || points > MAX_DRAWN_POINTS) return undefined;
  let scale = Math.max(0.05, options.scale ?? suggestScale(strokes));
  const extentW = Math.max(1, maxX - minX); const extentH = Math.max(1, maxY - minY);
  const fits = (s: number): boolean => {
    const w = Math.ceil(extentW * s) + 2 * PAGE_MARGIN_PX; const h = Math.ceil(extentH * s) + 2 * PAGE_MARGIN_PX;
    return w <= IMAGE_LIMITS.maxSide && h <= IMAGE_LIMITS.maxSide && w * h <= OCR_MAX_PIXELS;
  };
  while (!fits(scale) && scale > 0.05) scale *= 0.9;
  const width = Math.ceil(extentW * scale) + 2 * PAGE_MARGIN_PX;
  const height = Math.ceil(extentH * scale) + 2 * PAGE_MARGIN_PX;
  const pixels = new Uint8Array(width * height).fill(255);

  const stamp = (cx: number, cy: number, radius: number): void => {
    const x0 = Math.max(0, Math.floor(cx - radius - 1)); const x1 = Math.min(width - 1, Math.ceil(cx + radius + 1));
    const y0 = Math.max(0, Math.floor(cy - radius - 1)); const y1 = Math.min(height - 1, Math.ceil(cy + radius + 1));
    for (let y = y0; y <= y1; y += 1) {
      const row = y * width;
      for (let x = x0; x <= x1; x += 1) {
        const coverage = Math.min(1, Math.max(0, radius + 0.5 - Math.hypot(x + 0.5 - cx, y + 0.5 - cy)));
        if (coverage <= 0) continue;
        const value = Math.round(255 * (1 - coverage));
        if (value < (pixels[row + x] as number)) pixels[row + x] = value;
      }
    }
  };

  for (const stroke of strokes) {
    const n = Math.min(stroke.x.length, stroke.y.length);
    let px = NaN; let py = NaN; let pr = 0;
    for (let i = 0; i < n; i += 1) {
      const x = stroke.x[i] as number; const y = stroke.y[i] as number;
      if (!finite(x) || !finite(y)) continue;
      const pressure = Math.min(1, Math.max(0, stroke.pressure[i] ?? 0.5));
      // 2 + 3 x pressure container units across, at least 1.2 pixels so a thin line survives at a small scale.
      const radius = Math.max(0.6, ((2 + 3 * pressure) * scale) / 2);
      const cx = (x - minX) * scale + PAGE_MARGIN_PX; const cy = (y - minY) * scale + PAGE_MARGIN_PX;
      if (Number.isNaN(px)) { stamp(cx, cy, radius); } else {
        const distance = Math.hypot(cx - px, cy - py);
        const steps = Math.max(1, Math.ceil(distance / Math.max(0.5, Math.min(radius, pr) * 0.5)));
        for (let s = 1; s <= steps; s += 1) {
          const t = s / steps;
          stamp(px + (cx - px) * t, py + (cy - py) * t, pr + (radius - pr) * t);
        }
      }
      px = cx; py = cy; pr = radius;
    }
  }
  return { png: encodeGrayPng(pixels, width, height), width, height, scale };
}
