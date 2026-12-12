/**
 * The PD-236 image limits, checked from the raw header before any decoder sees the image (32-SS4, Milestone 984; the Tesseract adapter of Milestone 985 and the recorded Windows OCR alternative use the same check).
 *
 * A PNG, JPEG, BMP or GIF states its pixel size in its first bytes, and a decoder allocates from that statement, not from the file size: in the Milestone 964 prototype a 9.9 KB PNG declaring 9,000 x 9,000 pixels cost
 * 882 MB and 0.6 s to decode, and a 40,000 x 40,000 PNG or a 65,000 x 65,000 JPEG header would be far worse. The limits are 10,000 px a side, 40 megapixels and 50 MiB, and the header read costs under
 * 10 microseconds. The check runs in two steps: `checkImageHeader` on the bytes (this file), and `checkDecodedImageSize` on whatever size a decoder reports, which must agree with the limits too.
 *
 * The header is untrusted: only the leading bytes are read, every offset is bounds-checked, and an image whose format or size cannot be read is refused (`unreadable`), never passed on.
 */

export const IMAGE_LIMITS = {
  /** Pixels on either side. */
  maxSide: 10_000,
  /** Width times height. */
  maxPixels: 40_000_000,
  /** The file itself. */
  maxBytes: 50 * 1024 * 1024,
} as const;

export const IMAGE_FORMATS = ['png', 'jpeg', 'bmp', 'gif'] as const;
export type ImageFormat = (typeof IMAGE_FORMATS)[number];

/** Why an image was refused, as a closed word (it goes into job errors and the audit trail, never an image detail). */
export const IMAGE_REFUSALS = ['too-many-bytes', 'unreadable', 'too-wide', 'too-many-pixels'] as const;
export type ImageRefusal = (typeof IMAGE_REFUSALS)[number];

export type ImageHeaderCheck =
  | { ok: true; format: ImageFormat; width: number; height: number }
  | { ok: false; reason: ImageRefusal; format?: ImageFormat; width?: number; height?: number };

interface Dimensions { format: ImageFormat; width: number; height: number }

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  return bytes.length >= signature.length && signature.every((value, index) => bytes[index] === value);
}

function readPng(bytes: Uint8Array): Dimensions | undefined {
  // Signature, then the IHDR chunk: length (4), "IHDR" (4), width (4, big endian), height (4).
  if (bytes.length < 24 || bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { format: 'png', width: view.getUint32(16, false), height: view.getUint32(20, false) };
}

/** A baseline, extended, progressive or lossless start-of-frame marker (C0 to CF, except the table markers C4, C8 and CC). */
function isStartOfFrame(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

function readJpeg(bytes: Uint8Array): Dimensions | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return undefined;
    let marker = bytes[offset + 1] as number;
    // Any number of 0xFF fill bytes may precede a marker.
    while (marker === 0xff && offset + 2 < bytes.length) { offset += 1; marker = bytes[offset + 1] as number; }
    if (offset + 4 > bytes.length) return undefined;
    if (marker === 0xd9 || marker === 0xda) return undefined; // end of image or start of scan before any frame header
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { offset += 2; continue; } // markers with no length
    const length = view.getUint16(offset + 2, false);
    if (length < 2) return undefined;
    if (isStartOfFrame(marker)) {
      // length (2), precision (1), height (2), width (2)
      if (length < 7 || offset + 9 > bytes.length) return undefined;
      return { format: 'jpeg', height: view.getUint16(offset + 5, false), width: view.getUint16(offset + 7, false) };
    }
    offset += 2 + length;
  }
  return undefined;
}

function readBmp(bytes: Uint8Array): Dimensions | undefined {
  if (bytes.length < 26) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerSize = view.getUint32(14, true);
  if (headerSize === 12) return { format: 'bmp', width: view.getUint16(18, true), height: view.getUint16(20, true) }; // BITMAPCOREHEADER
  if (headerSize < 40) return undefined;
  // BITMAPINFOHEADER and later: signed 32-bit width and height; a negative height is a top-down bitmap.
  return { format: 'bmp', width: Math.abs(view.getInt32(18, true)), height: Math.abs(view.getInt32(22, true)) };
}

function readGif(bytes: Uint8Array): Dimensions | undefined {
  if (bytes.length < 10) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { format: 'gif', width: view.getUint16(6, true), height: view.getUint16(8, true) };
}

function readDimensions(bytes: Uint8Array): Dimensions | undefined {
  if (startsWith(bytes, PNG_SIGNATURE)) return readPng(bytes);
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return readJpeg(bytes);
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) return readBmp(bytes);
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38]) && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) return readGif(bytes);
  return undefined;
}

/** The dimension limits alone, for a size a decoder reported (step two of the check) or a header that was already read. */
export function checkDecodedImageSize(width: number, height: number): { ok: true } | { ok: false; reason: 'unreadable' | 'too-wide' | 'too-many-pixels' } {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) return { ok: false, reason: 'unreadable' };
  if (width > IMAGE_LIMITS.maxSide || height > IMAGE_LIMITS.maxSide) return { ok: false, reason: 'too-wide' };
  if (width * height > IMAGE_LIMITS.maxPixels) return { ok: false, reason: 'too-many-pixels' };
  return { ok: true };
}

/**
 * Step one: the file size and the size stated in the PNG, JPEG, BMP or GIF header. The caller hands over the bytes it holds (or at least the first 64 KiB of them plus the real `byteLength`, via
 * `declaredBytes`); nothing is decoded. A refused image is never given to a decoder.
 */
export function checkImageHeader(bytes: Uint8Array, declaredBytes: number = bytes.byteLength): ImageHeaderCheck {
  if (declaredBytes > IMAGE_LIMITS.maxBytes) return { ok: false, reason: 'too-many-bytes' };
  const found = readDimensions(bytes);
  if (found === undefined) return { ok: false, reason: 'unreadable' };
  const size = checkDecodedImageSize(found.width, found.height);
  if (!size.ok) return { ok: false, reason: size.reason, format: found.format, width: found.width, height: found.height };
  return { ok: true, format: found.format, width: found.width, height: found.height };
}
