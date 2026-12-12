import { deflateSync } from 'node:zlib';
import { assemble } from '../processing/pdf-fixtures.js';
import { encodeGrayPng } from './stroke-png.js';

/**
 * Spec fixture (Milestone 985): a PNG of printed text made from a built-in 5 x 7 pixel font, so the real-engine specs need no binary fixture and no font file. Uppercase letters, digits and spaces only. Never imported
 * by production code.
 */
const GLYPHS: Readonly<Record<string, readonly string[]>> = {
  A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  B: ['####.', '#...#', '#...#', '####.', '#...#', '#...#', '####.'],
  C: ['.###.', '#...#', '#....', '#....', '#....', '#...#', '.###.'],
  D: ['####.', '#...#', '#...#', '#...#', '#...#', '#...#', '####.'],
  E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
  F: ['#####', '#....', '#....', '####.', '#....', '#....', '#....'],
  G: ['.###.', '#...#', '#....', '#.###', '#...#', '#...#', '.####'],
  H: ['#...#', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  I: ['.###.', '..#..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  J: ['..###', '...#.', '...#.', '...#.', '...#.', '#..#.', '.##..'],
  K: ['#...#', '#..#.', '#.#..', '##...', '#.#..', '#..#.', '#...#'],
  L: ['#....', '#....', '#....', '#....', '#....', '#....', '#####'],
  M: ['#...#', '##.##', '#.#.#', '#.#.#', '#...#', '#...#', '#...#'],
  N: ['#...#', '##..#', '#.#.#', '#..##', '#...#', '#...#', '#...#'],
  O: ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  P: ['####.', '#...#', '#...#', '####.', '#....', '#....', '#....'],
  Q: ['.###.', '#...#', '#...#', '#...#', '#.#.#', '#..#.', '.##.#'],
  R: ['####.', '#...#', '#...#', '####.', '#.#..', '#..#.', '#...#'],
  S: ['.####', '#....', '#....', '.###.', '....#', '....#', '####.'],
  T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
  U: ['#...#', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  V: ['#...#', '#...#', '#...#', '#...#', '#...#', '.#.#.', '..#..'],
  W: ['#...#', '#...#', '#...#', '#.#.#', '#.#.#', '##.##', '#...#'],
  X: ['#...#', '#...#', '.#.#.', '..#..', '.#.#.', '#...#', '#...#'],
  Y: ['#...#', '#...#', '.#.#.', '..#..', '..#..', '..#..', '..#..'],
  Z: ['#####', '....#', '...#.', '..#..', '.#...', '#....', '#####'],
  '0': ['.###.', '#...#', '#..##', '#.#.#', '##..#', '#...#', '.###.'],
  '1': ['..#..', '.##..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  '2': ['.###.', '#...#', '....#', '...#.', '..#..', '.#...', '#####'],
  '3': ['#####', '...#.', '..#..', '...#.', '....#', '#...#', '.###.'],
  '4': ['...#.', '..##.', '.#.#.', '#..#.', '#####', '...#.', '...#.'],
  '5': ['#####', '#....', '####.', '....#', '....#', '#...#', '.###.'],
  '6': ['..##.', '.#...', '#....', '####.', '#...#', '#...#', '.###.'],
  '7': ['#####', '....#', '...#.', '..#..', '.#...', '.#...', '.#...'],
  '8': ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.'],
  '9': ['.###.', '#...#', '#...#', '.####', '....#', '...#.', '.##..'],
};

export interface TextImage { png: Buffer; width: number; height: number }
export interface TextGray { pixels: Uint8Array; width: number; height: number }

/** Renders `text` (A-Z, 0-9, space; other characters are drawn as blanks) at `scale` pixels per font pixel, black on white, with a margin of 3 glyph cells. */
export function renderTextPng(text: string, scale = 7): TextImage {
  const { pixels, width, height } = renderTextGray(text, scale);
  return { png: encodeGrayPng(pixels, width, height), width, height };
}

/** The same picture as raw 8-bit gray pixels (a scanned PDF's image is built from them). */
export function renderTextGray(text: string, scale = 7): TextGray {
  const lines = text.split('\n');
  const cell = 6 * scale;
  const margin = 3 * cell;
  const lineHeight = 10 * scale;
  const width = Math.max(...lines.map((l) => l.length)) * cell + 2 * margin;
  const height = lines.length * lineHeight + 2 * margin;
  const pixels = new Uint8Array(width * height).fill(255);
  lines.forEach((line, row) => {
    [...line].forEach((ch, col) => {
      const rows = GLYPHS[ch];
      if (rows === undefined) return;
      const glyph = rows.join('');
      for (let gy = 0; gy < 7; gy += 1) {
        for (let gx = 0; gx < 5; gx += 1) {
          if (glyph[gy * 5 + gx] !== '#') continue;
          const x0 = margin + col * cell + gx * scale;
          const y0 = margin + row * lineHeight + gy * scale;
          for (let y = y0; y < y0 + scale; y += 1) pixels.fill(0, y * width + x0, y * width + x0 + scale);
        }
      }
    });
  });
  // Blocky pixel-font squares read badly; two box blurs round the corners the way a scanned printout does.
  const smooth = blur(blur(pixels, width, height, Math.round(scale * 0.5)), width, height, Math.round(scale * 0.5));
  return { pixels: smooth, width, height };
}

/** A separable box blur of radius `r` (both directions). */
function blur(src: Uint8Array, width: number, height: number, r: number): Uint8Array {
  if (r < 1) return src;
  const tmp = new Uint8Array(src.length);
  const out = new Uint8Array(src.length);
  const span = 2 * r + 1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let sum = 0;
      for (let k = -r; k <= r; k += 1) sum += src[y * width + Math.min(width - 1, Math.max(0, x + k))] as number;
      tmp[y * width + x] = Math.round(sum / span);
    }
  }
  for (let x = 0; x < width; x += 1) {
    for (let y = 0; y < height; y += 1) {
      let sum = 0;
      for (let k = -r; k <= r; k += 1) sum += tmp[Math.min(height - 1, Math.max(0, y + k)) * width + x] as number;
      out[y * width + x] = Math.round(sum / span);
    }
  }
  return out;
}

/** A PNG that declares a size without carrying the pixels: a header, the IHDR chunk and an end chunk (the shape of the Milestone 964 hostile files). Its CRCs are not valid, which no header check reads. */
export function declaredSizePng(width: number, height: number): Buffer {
  const out = Buffer.alloc(8 + 25 + 12);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  out.writeUInt32BE(13, 8);
  out.write('IHDR', 12, 'ascii');
  out.writeUInt32BE(width, 16);
  out.writeUInt32BE(height, 20);
  out[24] = 8; out[25] = 0;
  out.writeUInt32BE(0, 33);
  out.write('IEND', 37, 'ascii');
  return out;
}

/** A JPEG header that declares a size (SOI, a SOF0 frame header, EOI). */
export function declaredSizeJpeg(width: number, height: number): Buffer {
  const out = Buffer.alloc(2 + 2 + 17 + 2);
  out.set([0xff, 0xd8, 0xff, 0xc0], 0);
  out.writeUInt16BE(17, 4); out[6] = 8;
  out.writeUInt16BE(height, 7); out.writeUInt16BE(width, 9);
  out[11] = 3;
  out.set([0xff, 0xd9], 21);
  return out;
}

// ---- strokes -------------------------------------------------------------------------------------------------------------------------------------------------------

const LETTER_STROKES: Readonly<Record<string, ReadonlyArray<ReadonlyArray<readonly [number, number]>>>> = {
  H: [[[0, 0], [0, 1]], [[0.7, 0], [0.7, 1]], [[0, 0.5], [0.7, 0.5]]],
  E: [[[0.7, 0], [0, 0], [0, 1], [0.7, 1]], [[0, 0.5], [0.5, 0.5]]],
  L: [[[0, 0], [0, 1], [0.7, 1]]],
  O: [Array.from({ length: 25 }, (_, i): readonly [number, number] => [0.35 + 0.35 * Math.cos((i / 24) * 2 * Math.PI), 0.5 + 0.5 * Math.sin((i / 24) * 2 * Math.PI)])],
  W: [[[0, 0], [0.18, 1], [0.35, 0.4], [0.52, 1], [0.7, 0]]],
  R: [[[0, 1], [0, 0], [0.6, 0], [0.7, 0.15], [0.7, 0.3], [0.6, 0.45], [0, 0.45]], [[0.3, 0.45], [0.7, 1]]],
  D: [[[0, 0], [0, 1], [0.4, 1], [0.7, 0.8], [0.7, 0.2], [0.4, 0], [0, 0]]],
  T: [[[0, 0], [0.7, 0]], [[0.35, 0], [0.35, 1]]],
  I: [[[0.35, 0], [0.35, 1]]],
};

export interface FixtureStroke { id: string; x: number[]; y: number[]; t: number[]; pressure: number[]; startTime: number }

/** Line-drawn capital letters (H E L O W R D T I and spaces) as stroke point columns in container units: `height` units tall, 8 units between points, pressure 0.5. For the ink specs. */
export function strokesForText(text: string, height = 48): FixtureStroke[] {
  const strokes: FixtureStroke[] = [];
  const advance = height * 1.0;
  let clock = 0;
  [...text].forEach((ch, index) => {
    for (const line of LETTER_STROKES[ch] ?? []) {
      const x: number[] = [];
      const y: number[] = [];
      for (let i = 1; i < line.length; i += 1) {
        const [x0, y0] = line[i - 1] as readonly [number, number];
        const [x1, y1] = line[i] as readonly [number, number];
        const steps = Math.max(1, Math.ceil(Math.hypot((x1 - x0) * height, (y1 - y0) * height) / 4));
        for (let s = i === 1 ? 0 : 1; s <= steps; s += 1) {
          x.push(40 + index * advance + (x0 + (x1 - x0) * (s / steps)) * height);
          y.push(40 + (y0 + (y1 - y0) * (s / steps)) * height);
        }
      }
      strokes.push({ id: `s${strokes.length}`, x, y, t: x.map((_, i) => i * 8), pressure: x.map(() => 0.5), startTime: clock });
      clock += x.length * 8 + 100;
    }
  });
  return strokes;
}

/**
 * A PDF whose every page is one 8-bit gray image drawn over the whole page (a scan): the shape the scanned-page fast path reads without rendering (32-SS4, Milestone 986). `pageWidth` and `pageHeight` are in points.
 * Built in code so no binary fixture is committed.
 */
export function buildScannedPdf(pages: readonly TextGray[], options: { pageWidth?: number; pageHeight?: number; coverage?: number } = {}): Buffer {
  const pageWidth = options.pageWidth ?? 612;
  const pageHeight = options.pageHeight ?? 792;
  const fraction = options.coverage ?? 1;
  const latin1 = (text: string): Buffer => Buffer.from(text, 'latin1');
  const stream = (dict: string, data: Buffer): Buffer => Buffer.concat([latin1(`<< ${dict} /Length ${data.length} >>\nstream\n`), data, latin1('\nendstream')]);
  const objects: Buffer[] = [Buffer.alloc(0), Buffer.alloc(0)];
  const pageIds: number[] = [];
  for (const [index, page] of pages.entries()) {
    const imageId = objects.push(stream(`/Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`, deflateSync(Buffer.from(page.pixels)))) ;
    const content = latin1(`q ${pageWidth * fraction} 0 0 ${pageHeight * fraction} 0 0 cm /Im${index} Do Q\n`);
    const contentId = objects.push(stream('', content));
    pageIds.push(objects.push(latin1(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /XObject << /Im${index} ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>`)));
  }
  objects[0] = latin1('<< /Type /Catalog /Pages 2 0 R >>');
  objects[1] = latin1(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`);
  return assemble(objects, 1);
}
