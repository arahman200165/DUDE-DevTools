import type { SampleMedia } from './contracts.js';

export const ARCHITECTURE_QUOTE = 'Release gate: preserve event order.';

function asciiBytes(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(value, (character) => character.charCodeAt(0));
}

/** A one-page PDF with deterministic byte offsets and a real text layer. */
export function architecturePdf(filename: string, serial: number): SampleMedia {
  const stream = `BT /F1 24 Tf 64 710 Td (Atlas architecture specification) Tj /F1 14 Tf 0 -38 Td (${ARCHITECTURE_QUOTE}) Tj 0 -22 Td (Contract fixture ${serial}: accept replayed requests without duplicates.) Tj 0 -22 Td (Save the correlation ID before writing to the release queue.) Tj ET\n`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((body, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const crossReference = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${crossReference}\n%%EOF\n`;
  return { filename, mimeType: 'application/pdf', bytes: asciiBytes(pdf) };
}

/** A small fixed PNG generated from a synthetic release status chart. */
export function statusImage(filename: string): SampleMedia {
  const chart = '89504e470d0a1a0a0000000d4948445200000030000000180802000000339fe98b0000004f49444154789c639055361c' +
    '548861c05d30ea20dcc8766b2b321a7510fd1d84d582510711e12092c4879483a8120523d24134151f7510310e1a108b' +
    '471d34eaa051070d9883324b5a07151a748d7c004b65b902512b5bc50000000049454e44ae426082';
  const bytes = Uint8Array.from(chart.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
  return { filename, mimeType: 'image/png', bytes };
}

export function releaseAttachment(filename: string, serial: number): SampleMedia {
  return { filename, mimeType: 'text/plain', bytes: asciiBytes(`Atlas release attachment ${serial}\nVerify replay counts, event order, and rollback readiness.\n`) };
}

const GLYPHS: Readonly<Record<string, string>> = {
  A: '010101111101101', B: '110101110101110', C: '011100100100011', D: '110101101101110', E: '111100110100111',
  F: '111100110100100', G: '011100101101011', H: '101101111101101', I: '111010010010111', J: '001001001101010',
  K: '101101110101101', L: '100100100100111', M: '101111111101101', N: '110101101101101', O: '010101101101010',
  P: '110101110100100', Q: '010101101111011', R: '110101110101101', S: '011100010001110', T: '111010010010010',
  U: '101101101101111', V: '101101101101010', W: '101101111111101', X: '101101010101101', Y: '101101010010010',
  Z: '111001010100111', '0': '111101101101111', '1': '010110010010111', '2': '110001010100111', '3': '110001010001110',
  '4': '101101111001001', '5': '111100110001110', '6': '011100111101111', '7': '111001010010010', '8': '111101111101111',
  '9': '111101111001110', '.': '000000000000010', '-': '000000111000000',
};

const GLYPH_SCALE = 2;
const GLYPH_ADVANCE = 4 * GLYPH_SCALE;
const SCAN_MARGIN = 4;

let crcTable: Uint32Array | undefined;

function crc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (const byte of bytes) {
    a = (a + byte) % 65_521;
    b = (b + a) % 65_521;
  }
  return ((b << 16) | a) >>> 0;
}

function uint32(value: number): number[] {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
}

function pngChunk(type: string, data: readonly number[]): number[] {
  const body = Uint8Array.from([...type].map((character) => character.charCodeAt(0)).concat(data));
  return [...uint32(data.length), ...body, ...uint32(crc32(body))];
}

/**
 * A 1-bit grayscale PNG with `text` drawn in blocky 3x5 glyphs (A-Z, 0-9, `.`, `-`; anything else is blank).
 * Built locally with stored (uncompressed) deflate blocks, so it needs no codec and stays well under 2 KiB.
 */
export function ocrScanImage(filename: string, text: string): SampleMedia {
  const characters = [...text.toUpperCase()];
  const width = SCAN_MARGIN * 2 + characters.length * GLYPH_ADVANCE;
  const height = SCAN_MARGIN * 2 + 5 * GLYPH_SCALE;
  const rowBytes = Math.ceil(width / 8);
  const raw = new Uint8Array((rowBytes + 1) * height).fill(0xff);
  for (let y = 0; y < height; y++) raw[y * (rowBytes + 1)] = 0;
  characters.forEach((character, position) => {
    const glyph = GLYPHS[character];
    if (!glyph) return;
    for (let cell = 0; cell < 15; cell++) {
      if (glyph[cell] !== '1') continue;
      for (let dy = 0; dy < GLYPH_SCALE; dy++) {
        for (let dx = 0; dx < GLYPH_SCALE; dx++) {
          const x = SCAN_MARGIN + position * GLYPH_ADVANCE + (cell % 3) * GLYPH_SCALE + dx;
          const y = SCAN_MARGIN + Math.floor(cell / 3) * GLYPH_SCALE + dy;
          raw[y * (rowBytes + 1) + 1 + (x >> 3)] &= ~(0x80 >> (x & 7));
        }
      }
    }
  });
  const length = raw.length;
  const deflated = [0x78, 0x01, 0x01, length & 0xff, length >>> 8, ~length & 0xff, (~length >>> 8) & 0xff, ...raw, ...uint32(adler32(raw))];
  const bytes = Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ...pngChunk('IHDR', [...uint32(width), ...uint32(height), 1, 0, 0, 0, 0]),
    ...pngChunk('IDAT', deflated),
    ...pngChunk('IEND', []),
  ]);
  return { filename, mimeType: 'image/png', bytes };
}
