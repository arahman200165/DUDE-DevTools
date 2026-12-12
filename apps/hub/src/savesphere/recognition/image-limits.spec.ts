import { describe, expect, it } from 'vitest';
import { IMAGE_LIMITS, checkDecodedImageSize, checkImageHeader } from './image-limits.js';

/** Header-only files: exactly what a hostile image looks like to the check (a few dozen bytes that state a huge size). */
function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return bytes;
}

function jpeg(width: number, height: number, options: { exifThumbnail?: boolean } = {}): Uint8Array {
  const parts: number[] = [0xff, 0xd8];
  if (options.exifThumbnail === true) {
    // An APP1 segment that itself contains a tiny frame header: it must be skipped by length, never read as the image.
    const payload = [0x45, 0x78, 0x69, 0x66, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 1, 0, 1, 1, 1, 0x11, 0];
    parts.push(0xff, 0xe1, 0, payload.length + 2, ...payload);
  }
  parts.push(0xff, 0xff, 0xc2, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1);
  return Uint8Array.from(parts);
}

function bmp(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(54);
  bytes[0] = 0x42; bytes[1] = 0x4d;
  const view = new DataView(bytes.buffer);
  view.setUint32(14, 40, true);
  view.setInt32(18, width, true);
  view.setInt32(22, height, true);
  return bytes;
}

function gif(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(13);
  bytes.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
  const view = new DataView(bytes.buffer);
  view.setUint16(6, width, true);
  view.setUint16(8, height, true);
  return bytes;
}

describe('the PD-236 header check (Milestone 984)', () => {
  it('limits are 10,000 px a side, 40 megapixels and 50 MiB', () => {
    expect(IMAGE_LIMITS).toEqual({ maxSide: 10_000, maxPixels: 40_000_000, maxBytes: 52_428_800 });
  });

  it('refuses the four hostile files of the Milestone 964 prototype from the header alone', () => {
    expect(checkImageHeader(png(40_000, 40_000))).toMatchObject({ ok: false, reason: 'too-wide', format: 'png', width: 40_000 });
    expect(checkImageHeader(jpeg(65_000, 65_000))).toMatchObject({ ok: false, reason: 'too-wide', format: 'jpeg', width: 65_000 });
    expect(checkImageHeader(png(9_000, 9_000))).toMatchObject({ ok: false, reason: 'too-many-pixels', width: 9_000, height: 9_000 }); // 81 MP: both sides are within 10,000 px
    expect(checkImageHeader(png(12_000, 3_000))).toMatchObject({ ok: false, reason: 'too-wide', width: 12_000 }); // 36 MP but one side is over 10,000 px
  });

  it('accepts images inside the limits and reports their format and size', () => {
    expect(checkImageHeader(png(1_700, 2_200))).toEqual({ ok: true, format: 'png', width: 1_700, height: 2_200 });
    expect(checkImageHeader(png(6_000, 6_666))).toMatchObject({ ok: true }); // 39.996 MP
    expect(checkImageHeader(png(6_000, 6_667))).toMatchObject({ ok: false, reason: 'too-many-pixels' });
    expect(checkImageHeader(png(10_000, 4_000))).toMatchObject({ ok: true }); // exactly 40 MP and 10,000 px
    expect(checkImageHeader(jpeg(4_032, 3_024))).toEqual({ ok: true, format: 'jpeg', width: 4_032, height: 3_024 });
    expect(checkImageHeader(bmp(800, 600))).toEqual({ ok: true, format: 'bmp', width: 800, height: 600 });
    expect(checkImageHeader(bmp(800, -600))).toEqual({ ok: true, format: 'bmp', width: 800, height: 600 }); // top-down bitmap
    expect(checkImageHeader(gif(320, 240))).toEqual({ ok: true, format: 'gif', width: 320, height: 240 });
  });

  it('reads the image frame of a JPEG, not the thumbnail inside its EXIF segment', () => {
    expect(checkImageHeader(jpeg(30_000, 20_000, { exifThumbnail: true }))).toMatchObject({ ok: false, reason: 'too-wide', width: 30_000, height: 20_000 });
    expect(checkImageHeader(jpeg(640, 480, { exifThumbnail: true }))).toMatchObject({ ok: true, width: 640, height: 480 });
  });

  it('refuses BMP and GIF headers that state a huge size', () => {
    expect(checkImageHeader(bmp(100_000, 100_000))).toMatchObject({ ok: false, reason: 'too-wide', format: 'bmp' });
    expect(checkImageHeader(bmp(-2_147_483_648, 1))).toMatchObject({ ok: false, reason: 'too-wide' });
    expect(checkImageHeader(gif(65_535, 65_535))).toMatchObject({ ok: false, reason: 'too-wide', format: 'gif' });
  });

  it('refuses a file over 50 MiB by its size alone, even when only the first bytes are passed', () => {
    expect(checkImageHeader(png(10, 10), IMAGE_LIMITS.maxBytes + 1)).toEqual({ ok: false, reason: 'too-many-bytes' });
    expect(checkImageHeader(png(10, 10), IMAGE_LIMITS.maxBytes)).toMatchObject({ ok: true });
  });

  it('refuses what it cannot read: unknown formats, truncated headers, zero sizes and garbage', () => {
    expect(checkImageHeader(new Uint8Array(0))).toEqual({ ok: false, reason: 'unreadable' });
    expect(checkImageHeader(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]))).toEqual({ ok: false, reason: 'unreadable' });
    expect(checkImageHeader(png(10, 10).subarray(0, 20))).toEqual({ ok: false, reason: 'unreadable' });
    expect(checkImageHeader(png(0, 10))).toMatchObject({ ok: false, reason: 'unreadable' });
    expect(checkImageHeader(jpeg(10, 10).subarray(0, 6))).toEqual({ ok: false, reason: 'unreadable' });
    expect(checkImageHeader(Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]))).toEqual({ ok: false, reason: 'unreadable' });
    expect(checkImageHeader(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))).toEqual({ ok: false, reason: 'unreadable' }); // a zero-length segment must not loop
    expect(checkImageHeader(bmp(10, 10).subarray(0, 20))).toEqual({ ok: false, reason: 'unreadable' });
  });

  it('checks a decoder-reported size against the same limits (step two)', () => {
    expect(checkDecodedImageSize(1_000, 1_000)).toEqual({ ok: true });
    expect(checkDecodedImageSize(10_001, 10)).toEqual({ ok: false, reason: 'too-wide' });
    expect(checkDecodedImageSize(9_000, 9_000)).toEqual({ ok: false, reason: 'too-many-pixels' });
    expect(checkDecodedImageSize(0, 5)).toEqual({ ok: false, reason: 'unreadable' });
    expect(checkDecodedImageSize(Number.NaN, 5)).toEqual({ ok: false, reason: 'unreadable' });
    expect(checkDecodedImageSize(1.5, 5)).toEqual({ ok: false, reason: 'unreadable' });
  });

  it('is fast: a header read is microseconds, so it is safe on every image', () => {
    const header = png(9_000, 9_000);
    const started = performance.now();
    for (let i = 0; i < 10_000; i += 1) checkImageHeader(header);
    expect((performance.now() - started) / 10_000).toBeLessThan(0.1); // ms per check; the prototype measured under 10 microseconds
  });
});
