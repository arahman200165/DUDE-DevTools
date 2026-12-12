import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { checkImageHeader } from './image-limits.js';
import { OCR_MAX_PIXELS } from './ocr-limits.js';
import { MAX_SCALE, PAGE_MARGIN_PX, TARGET_LINE_PX, encodeGrayPng, renderStrokesToPng, suggestScale } from './stroke-png.js';
import { strokesForText } from './text-image-fixture.js';

/** Reads a grayscale PNG this module wrote back into pixels (filter 0 only: that is all the encoder writes). */
function decode(png: Buffer): { width: number; height: number; pixels: Uint8Array } {
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const idatStart = 8 + 25 + 8;
  const idatLength = png.readUInt32BE(8 + 25);
  const raw = inflateSync(png.subarray(idatStart, idatStart + idatLength));
  const pixels = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    expect(raw[y * (width + 1)]).toBe(0);
    pixels.set(raw.subarray(y * (width + 1) + 1, (y + 1) * (width + 1)), y * width);
  }
  return { width, height, pixels };
}

describe('the stroke rasterizer (PD-224, PD-229: Tesseract on rendered strokes)', () => {
  it('encodes a valid grayscale PNG: signature, IHDR, an IDAT that inflates to the pixels, an IEND, and a header the Hub-wide image check accepts', () => {
    const png = encodeGrayPng(Uint8Array.from([0, 64, 128, 255, 255, 0]), 3, 2);
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(checkImageHeader(png)).toEqual({ ok: true, format: 'png', width: 3, height: 2 });
    expect(decode(png).pixels).toEqual(Uint8Array.from([0, 64, 128, 255, 255, 0]));
    expect(png.subarray(png.length - 8, png.length - 4).toString('ascii')).toBe('IEND');
  });

  it('draws black ink on a white page with a margin, and ink only where the strokes are', () => {
    const strokes = strokesForText('HELLO', 48);
    const raster = renderStrokesToPng(strokes, { scale: 1 });
    expect(raster).toBeDefined();
    const { width, height, pixels } = decode(raster!.png);
    expect([width, height]).toEqual([raster!.width, raster!.height]);
    expect(pixels[0]).toBe(255);
    expect(pixels[width * height - 1]).toBe(255);
    const dark = pixels.filter((v) => v < 128).length;
    expect(dark).toBeGreaterThan(500);
    expect(dark).toBeLessThan(width * height * 0.3);
    // The margin stays blank.
    for (let x = 0; x < width; x += 1) expect(pixels[(PAGE_MARGIN_PX - 20) * width + x]).toBe(255);
    expect(checkImageHeader(raster!.png).ok).toBe(true);
  });

  it('chooses the scale from the strokes: normal handwriting is left at 1, small ink is enlarged, and the scale is bounded', () => {
    expect(suggestScale(strokesForText('HELLO', 30))).toBe(1); // a 30-unit letter is a line of 66 pixels or more
    expect(suggestScale(strokesForText('HELLO', 60))).toBe(1);
    const small = suggestScale(strokesForText('HELLO', 12));
    expect(small).toBeGreaterThan(1.8);
    expect(small).toBeLessThanOrEqual(MAX_SCALE);
    expect(suggestScale(strokesForText('HELLO', 2))).toBe(MAX_SCALE);
    expect(suggestScale([])).toBe(1);
    expect(TARGET_LINE_PX).toBe(66);
  });

  it('never makes a page over the 25 MP Tesseract cap or 10,000 pixels a side, whatever scale is asked for or how far the strokes spread', () => {
    const wide = strokesForText('HELLO', 48);
    const raster = renderStrokesToPng(wide, { scale: 500 });
    expect(raster).toBeDefined();
    expect(raster!.width).toBeLessThanOrEqual(10_000);
    expect(raster!.height).toBeLessThanOrEqual(10_000);
    expect(raster!.width * raster!.height).toBeLessThanOrEqual(OCR_MAX_PIXELS);
    expect(raster!.scale).toBeLessThan(500);
    const far = [{ id: 'a', x: [0, 90_000], y: [0, 50_000], t: [0, 8], pressure: [0.5, 0.5], startTime: 0 }];
    const hostile = renderStrokesToPng(far);
    expect(hostile!.width * hostile!.height).toBeLessThanOrEqual(OCR_MAX_PIXELS);
  });

  it('returns nothing for no points, ignores non-finite points, and tolerates missing pressure', () => {
    expect(renderStrokesToPng([])).toBeUndefined();
    expect(renderStrokesToPng([{ id: 'a', x: [Number.NaN], y: [1], t: [0], pressure: [0.5], startTime: 0 }])).toBeUndefined();
    const ok = renderStrokesToPng([{ id: 'a', x: [0, 10, Number.POSITIVE_INFINITY, 20], y: [0, 10, 5, 0], t: [0, 8, 16, 24], pressure: [], startTime: 0 }]);
    expect(ok).toBeDefined();
    expect(checkImageHeader(ok!.png).ok).toBe(true);
  });
});
