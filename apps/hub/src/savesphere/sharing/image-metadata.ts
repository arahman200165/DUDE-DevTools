import { crc32 } from 'node:zlib';
import { Readable } from 'node:stream';

/**
 * Removing photo metadata from JPEG, PNG and WebP for public links (32-SS6, Milestone 1062, PD-277). No pixel is decoded and nothing is re-compressed: the file is rebuilt from an ALLOWLIST of the parts needed to
 * render it, so anything unknown is left out. The result is a PLAN (ranges of the stored file and a few small literals), so the stored bytes are never changed and a byte range is served without keeping the image
 * in memory.
 *
 * - JPEG: kept are the frame, table, scan and restart segments, a JFIF header without its thumbnail, the ICC colour profile and the Adobe colour transform. Gone: EXIF (its thumbnail too), XMP and extended XMP,
 *   IPTC, comments, FlashPix, multi-picture data, every other application segment and everything after the end of the image.
 * - PNG (and APNG): kept are the critical and animation chunks and the ones that change how it looks; the ICC profile is renamed. Gone: text, time, EXIF, private chunks and trailing bytes.
 * - WebP: kept are the image, alpha, animation and ICC chunks, inside animation frames too. Gone: EXIF, XMP, unknown chunks and trailing bytes.
 * - ORIENTATION is needed to show a photo the right way up: when the EXIF had one other than "normal", a new EXIF block holding ONLY that number (26 bytes) is written back.
 *
 * Fail closed: a file that cannot be followed is not served at all.
 */
export type StripType = 'image/jpeg' | 'image/png' | 'image/webp';

/** A piece of the output: bytes written here, or `[start, end)` of the stored file. */
export type StripPart = Buffer | { start: number; end: number };

export interface StripPlan {
  readonly mediaType: StripType;
  readonly parts: readonly StripPart[];
  readonly size: number;
}

/** Images above this are not served while metadata is removed. */
export const STRIP_MAX_BYTES = 100 * 1024 * 1024;
/** A file made to have this many pieces is not a photo. */
const MAX_PARTS = 20_000;
/** How much of a file `sniffImage` needs. */
export const SNIFF_BYTES = 4096;

class Unreadable extends Error {}
const refuse = (): never => { throw new Unreadable(); };

/** What the bytes are, whatever the upload said: one of the three that can be cleaned, some other image, or not an image. */
export function sniffImage(head: Buffer): StripType | 'other-image' | null {
  const ascii = (from: number, to: number): string => head.toString('latin1', from, to);
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
  if (head.length >= 8 && head.readUInt32BE(0) === 0x89504e47 && head.readUInt32BE(4) === 0x0d0a1a0a) return 'image/png';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  if (ascii(0, 4) === 'GIF8' || ascii(0, 2) === 'BM' && head.length >= 26 && head.readUInt32LE(6) === 0) return 'other-image';
  // TIFF and the raw formats built on it, BigTIFF, Photoshop, JPEG XL, Fuji, Olympus and Panasonic raw, icons.
  if (['II*\0', 'MM\0*', 'II+\0', 'MM\0+', '8BPS', 'FUJI', 'IIRO', 'IIRS', 'IIU\0', '\0\0\x01\0'].includes(ascii(0, 4))) return 'other-image';
  if (head.length >= 2 && head[0] === 0xff && head[1] === 0x0a) return 'other-image';
  if (ascii(4, 8) === 'JXL ') return 'other-image';
  if (ascii(4, 8) === 'ftyp') {
    const end = Math.min(head.length, Math.max(16, head.readUInt32BE(0)));
    for (let at = 8; at + 4 <= end; at += at === 8 ? 8 : 4) {
      if (/^(avif|avis|heic|heix|heim|heis|hevc|hevx|hevm|hevs|mif1|msf1|crx )$/.test(ascii(at, at + 4))) return 'other-image';
    }
  }
  return null;
}

/** The EXIF orientation (2 to 8) of a TIFF block, or 1. */
function orientationOf(tiff: Buffer): number {
  if (tiff.length >= 6 && tiff.toString('latin1', 0, 6) === 'Exif\0\0') tiff = tiff.subarray(6);
  if (tiff.length < 8) return 1;
  const order = tiff.toString('latin1', 0, 2);
  if (order !== 'II' && order !== 'MM') return 1;
  const u16 = (at: number): number => (order === 'II' ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
  const u32 = (at: number): number => (order === 'II' ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at));
  if (u16(2) !== 42) return 1;
  const ifd = u32(4);
  if (ifd < 8 || ifd + 2 > tiff.length) return 1;
  const entries = u16(ifd);
  for (let i = 0; i < entries; i += 1) {
    const at = ifd + 2 + i * 12;
    if (at + 12 > tiff.length) break;
    if (u16(at) !== 0x0112 || u16(at + 2) !== 3 || u32(at + 4) !== 1) continue;
    const value = u16(at + 8);
    return value >= 1 && value <= 8 ? value : 1;
  }
  return 1;
}

/** A TIFF block that says the orientation and nothing else. */
function orientationTiff(orientation: number): Buffer {
  const tiff = Buffer.alloc(26);
  tiff.write('II', 0, 'latin1');
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(1, 8);
  tiff.writeUInt16LE(0x0112, 10);
  tiff.writeUInt16LE(3, 12);
  tiff.writeUInt32LE(1, 14);
  tiff.writeUInt16LE(orientation, 18);
  return tiff;
}

/** Collects parts, joining neighbouring ranges of the source. */
function collector() {
  const parts: StripPart[] = [];
  return {
    parts,
    keep(start: number, end: number): void {
      if (end <= start) return;
      const last = parts.at(-1);
      if (last !== undefined && !Buffer.isBuffer(last) && last.end === start) last.end = end;
      else parts.push({ start, end });
      if (parts.length > MAX_PARTS) refuse();
    },
    write(bytes: Buffer): void {
      parts.push(bytes);
      if (parts.length > MAX_PARTS) refuse();
    },
  };
}

const lengthOf = (part: StripPart): number => (Buffer.isBuffer(part) ? part.length : part.end - part.start);
const total = (parts: readonly StripPart[]): number => parts.reduce((n, part) => n + lengthOf(part), 0);

function jpegPlan(file: Buffer): StripPart[] {
  const out = collector();
  out.keep(0, 2);
  let orientation = 1;
  /** Where the orientation block goes: after the start marker, or after a JFIF header, which must come first. */
  let insertAt = 1;
  let scanned = false;
  let at = 2;
  for (;;) {
    // Bytes between segments that belong to nothing are left out.
    if (file[at] !== 0xff) at = file.indexOf(0xff, at);
    if (at < 0 || at + 1 >= file.length) break;
    const marker = file[at + 1]!;
    if (marker === 0xff) { at += 1; continue; }
    if (marker === 0xd9) break;
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { at += 2; continue; }
    if (marker === 0xd8 || at + 4 > file.length) refuse();
    const length = file.readUInt16BE(at + 2);
    const end = at + 2 + length;
    if (length < 2 || end > file.length) refuse();
    const data = file.subarray(at + 4, end);
    const starts = (tag: string): boolean => data.toString('latin1', 0, tag.length) === tag;
    if (marker === 0xda) {
      // The scan header and its entropy-coded data, up to the next marker that is not stuffing or a restart.
      let next = end;
      for (;;) {
        next = file.indexOf(0xff, next);
        if (next < 0 || next + 1 >= file.length) { next = file.length; break; }
        const after = file[next + 1]!;
        if (after === 0xff) { next += 1; continue; }
        if (after === 0x00 || (after >= 0xd0 && after <= 0xd7)) { next += 2; continue; }
        break;
      }
      out.keep(at, next);
      scanned = true;
      at = next;
      continue;
    }
    if ((marker >= 0xc0 && marker <= 0xcf && marker !== 0xc8) || (marker >= 0xdb && marker <= 0xdf)) out.keep(at, end);
    else if (marker === 0xe0 && starts('JFIF\0') && data.length >= 14) {
      const header = Buffer.from([0xff, 0xe0, 0x00, 0x10, ...data.subarray(0, 12), 0, 0]);
      out.write(header);
      if (!scanned && out.parts.length === 2) insertAt = 2;
    } else if (marker === 0xe1 && starts('Exif\0\0')) {
      if (orientation === 1) orientation = orientationOf(data);
    } else if (marker === 0xe2 && starts('ICC_PROFILE\0')) out.keep(at, end);
    else if (marker === 0xee && starts('Adobe') && data.length >= 12) out.write(Buffer.from([0xff, 0xee, 0x00, 0x0e, ...data.subarray(0, 12)]));
    at = end;
  }
  if (!scanned) refuse();
  out.write(Buffer.from([0xff, 0xd9]));
  if (orientation !== 1) out.parts.splice(insertAt, 0, Buffer.concat([Buffer.from([0xff, 0xe1, 0x00, 0x22]), Buffer.from('Exif\0\0', 'latin1'), orientationTiff(orientation)]));
  return out.parts;
}

const PNG_KEPT = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'cHRM', 'gAMA', 'sBIT', 'sRGB', 'cICP', 'mDCv', 'mDCV', 'cLLi', 'cLLI', 'bKGD', 'pHYs', 'hIST', 'acTL', 'fcTL', 'fdAT']);

function pngChunk(type: string, data: Buffer): Buffer {
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, 'latin1');
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + data.length)), 8 + data.length);
  return chunk;
}

function pngPlan(file: Buffer): StripPart[] {
  const out = collector();
  out.keep(0, 8);
  let at = 8;
  let exif = false;
  for (;;) {
    if (at + 12 > file.length) refuse();
    const length = file.readUInt32BE(at);
    const type = file.toString('latin1', at + 4, at + 8);
    const end = at + 12 + length;
    if (end > file.length || (at === 8 && type !== 'IHDR')) refuse();
    if (PNG_KEPT.has(type)) out.keep(at, end);
    else if (type === 'eXIf') {
      const orientation = exif ? 1 : orientationOf(file.subarray(at + 8, end - 4));
      exif = true;
      if (orientation !== 1) out.write(pngChunk('eXIf', orientationTiff(orientation)));
    } else if (type === 'iCCP') {
      // Name, a zero, one method byte, the compressed profile. The name is free text.
      const data = file.subarray(at + 8, end - 4);
      const zero = data.indexOf(0);
      if (zero < 1 || zero > 79) refuse();
      out.write(pngChunk('iCCP', Buffer.concat([Buffer.from('ICC\0', 'latin1'), data.subarray(zero + 1)])));
    } else if (type.charCodeAt(0) >= 0x41 && type.charCodeAt(0) <= 0x5a) refuse(); // A critical chunk this does not know.
    if (type === 'IEND') return out.parts;
    at = end;
  }
}

interface Chunk { type: string; at: number; data: number; size: number; end: number }

/** The RIFF chunks in `[from, to)`; `end` includes the padding byte. */
function riffChunks(file: Buffer, from: number, to: number): Chunk[] {
  const chunks: Chunk[] = [];
  for (let at = from; at < to;) {
    if (at + 8 > to) refuse();
    const size = file.readUInt32LE(at + 4);
    if (at + 8 + size > to) refuse();
    const end = Math.min(to, at + 8 + size + (size % 2));
    chunks.push({ type: file.toString('latin1', at, at + 4), at, data: at + 8, size, end });
    if (chunks.length > MAX_PARTS) refuse();
    at = end;
  }
  return chunks;
}

function riffHeader(type: string, size: number): Buffer {
  const header = Buffer.alloc(8);
  header.write(type, 0, 'latin1');
  header.writeUInt32LE(size, 4);
  return header;
}

function webpPlan(file: Buffer): StripPart[] {
  const riffEnd = 8 + file.readUInt32LE(4);
  if (riffEnd > file.length || riffEnd < 12) refuse();
  const chunks = riffChunks(file, 12, riffEnd);
  const out = collector();
  const extended = chunks[0]?.type === 'VP8X' && chunks[0].size >= 10;
  let orientation = 1;
  for (const chunk of chunks) {
    if (chunk.type === 'EXIF' && orientation === 1) orientation = orientationOf(file.subarray(chunk.data, chunk.data + chunk.size));
  }
  if (!extended) orientation = 1; // A simple file has no way to say it has EXIF, so no reader uses it.
  const whole = (chunk: Chunk): void => {
    out.keep(chunk.at, chunk.data + chunk.size);
    if (chunk.size % 2 === 1) out.write(Buffer.from([0]));
  };
  for (const chunk of chunks) {
    if (chunk.type === 'VP8X' && extended && chunk === chunks[0]) {
      const flags = Buffer.from(file.subarray(chunk.at, chunk.data + 10));
      flags.writeUInt32LE(10, 4);
      flags[8] = (flags[8]! & ~0x0c) | (orientation === 1 ? 0 : 0x08);
      out.write(flags);
    } else if (['VP8 ', 'VP8L', 'ALPH', 'ICCP', 'ANIM'].includes(chunk.type)) whole(chunk);
    else if (chunk.type === 'ANMF') {
      if (chunk.size < 16) refuse();
      const inner = riffChunks(file, chunk.data + 16, chunk.data + chunk.size);
      const kept = inner.filter((c) => c.type === 'VP8 ' || c.type === 'VP8L' || c.type === 'ALPH');
      if (kept.length === inner.length) whole(chunk);
      else {
        out.write(riffHeader('ANMF', 16 + kept.reduce((n, c) => n + 8 + c.size + (c.size % 2), 0)));
        out.keep(chunk.data, chunk.data + 16);
        for (const c of kept) whole(c);
      }
    }
  }
  if (orientation !== 1) out.write(Buffer.concat([riffHeader('EXIF', 26), orientationTiff(orientation)]));
  const head = riffHeader('RIFF', 4 + total(out.parts));
  return [head, Buffer.from('WEBP', 'latin1'), ...out.parts];
}

/** The plan for a whole image of this type, or null when it cannot be followed (and so is not served). */
export function planStrippedImage(file: Buffer, mediaType: StripType): StripPlan | null {
  if (file.length > STRIP_MAX_BYTES || sniffImage(file.subarray(0, SNIFF_BYTES)) !== mediaType) return null;
  try {
    const parts = mediaType === 'image/jpeg' ? jpegPlan(file) : mediaType === 'image/png' ? pngPlan(file) : webpPlan(file);
    return { mediaType, parts, size: total(parts) };
  } catch (error) {
    if (error instanceof Unreadable || error instanceof RangeError) return null;
    throw error;
  }
}

/** The bytes of a plan, or of `range` of them (both ends inclusive). `open` reads a range of the stored file, `end` inclusive. */
export function strippedStream(plan: StripPlan, open: (range: { start: number; end: number }) => Promise<Readable>, range?: { start: number; end: number }): Readable {
  const first = range?.start ?? 0;
  const last = range?.end ?? plan.size - 1;
  async function* bytes(): AsyncGenerator<Buffer> {
    let at = 0;
    for (const part of plan.parts) {
      const length = lengthOf(part);
      const from = Math.max(0, first - at);
      const to = Math.min(length, last + 1 - at);
      at += length;
      if (to <= from) continue;
      if (Buffer.isBuffer(part)) yield part.subarray(from, to);
      else for await (const chunk of await open({ start: part.start + from, end: part.start + to - 1 })) yield chunk as Buffer;
    }
  }
  return Readable.from(bytes(), { objectMode: false });
}
