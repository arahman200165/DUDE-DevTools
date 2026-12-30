import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { planStrippedImage, sniffImage, strippedStream } from './image-metadata.js';
import type { StripPlan, StripType } from './image-metadata.js';
import { jpegWithMetadata, paint, pngChunk, pngWithMetadata, riffChunk, tiff, webpWithMetadata } from './image-test-helpers.js';

/** Photo metadata removal (32-SS6, Milestone 1062, PD-277). */
const MARK = 'zqmeta';
const open = (file: Buffer) => async ({ start, end }: { start: number; end: number }): Promise<Readable> => Readable.from([file.subarray(start, end + 1)], { objectMode: false });

async function bytesOf(file: Buffer, plan: StripPlan, range?: { start: number; end: number }): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of strippedStream(plan, open(file), range)) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

async function strip(file: Buffer, type: StripType): Promise<Buffer> {
  const plan = planStrippedImage(file, type);
  expect(plan).not.toBeNull();
  const out = await bytesOf(file, plan!);
  expect(out.length).toBe(plan!.size);
  return out;
}

/** The bytes that are the picture: a JPEG from its first quantization table to its end marker, a PNG's IDAT chunks, a WebP's image chunk. */
function picture(file: Buffer, type: StripType): Buffer {
  if (type === 'image/jpeg') {
    const start = file.indexOf(Buffer.from([0xff, 0xdb]));
    return file.subarray(start, file.indexOf(Buffer.from([0xff, 0xd9]), file.indexOf(Buffer.from([0xff, 0xda]))));
  }
  if (type === 'image/png') {
    const start = file.indexOf('IDAT') - 4;
    return file.subarray(start, start + 12 + file.readUInt32BE(start));
  }
  const start = file.indexOf('VP8 ');
  return file.subarray(start, start + 8 + file.readUInt32LE(start + 4));
}

const painted = paint();
const CASES: Array<[StripType, Buffer, Buffer]> = [
  ['image/jpeg', painted.jpeg, jpegWithMetadata(painted.jpeg, MARK)],
  ['image/png', painted.png, pngWithMetadata(painted.png, MARK)],
  ['image/webp', painted.webp, webpWithMetadata(painted.webp, MARK)],
];

describe.each(CASES)('%s', (type, clean, dirty) => {
  it('loses every carrier and keeps the picture byte for byte', async () => {
    expect(dirty.toString('latin1')).toContain(`${MARK}-exif`);
    const out = await strip(dirty, type);
    expect(out.toString('latin1')).not.toContain(MARK);
    expect(sniffImage(out)).toBe(type);
    expect(picture(clean, type).length).toBeGreaterThan(20);
    expect(picture(out, type).equals(picture(clean, type))).toBe(true);
  });

  it('keeps only the orientation, and nothing when the photo is the normal way up', async () => {
    const turned = await strip(dirty, type);
    const exif = turned.indexOf('II*\0', 0, 'latin1');
    expect(exif).toBeGreaterThan(0);
    // One tag, orientation, value 6.
    expect([turned.readUInt16LE(exif + 8), turned.readUInt16LE(exif + 10), turned.readUInt16LE(exif + 18)]).toEqual([1, 0x0112, 6]);
    const upright = { 'image/jpeg': jpegWithMetadata, 'image/png': pngWithMetadata }[type as 'image/png'];
    const flat = await strip(upright === undefined ? webpWithMetadata(clean, MARK, 24, 16, 1) : upright(clean, MARK, 1), type);
    expect(flat.indexOf('II*\0', 0, 'latin1')).toBe(-1);
  });

  it('is left alone by a second pass and serves any range of itself', async () => {
    const out = await strip(dirty, type);
    expect((await strip(out, type)).equals(out)).toBe(true);
    const plan = planStrippedImage(dirty, type)!;
    for (const [start, end] of [[0, 0], [0, 7], [1, 40], [20, 90], [out.length - 5, out.length - 1], [0, out.length - 1]] as const) {
      expect((await bytesOf(dirty, plan, { start, end })).equals(out.subarray(start, end + 1)), `${start}-${end}`).toBe(true);
    }
  });
});

describe('structure', () => {
  it('leaves a JFIF header without its thumbnail', async () => {
    const out = await strip(jpegWithMetadata(painted.jpeg, MARK), 'image/jpeg');
    expect(out.subarray(2, 6)).toEqual(Buffer.from([0xff, 0xe0, 0x00, 0x10]));
    expect([out[18], out[19]]).toEqual([0, 0]);
  });

  it('keeps a PNG colour profile under a name of its own', async () => {
    const png = painted.png;
    const at = 8 + 12 + png.readUInt32BE(8);
    const out = await strip(Buffer.concat([png.subarray(0, at), pngChunk('iCCP', Buffer.concat([Buffer.from(`${MARK}-profilename\0\0`), Buffer.from('profile-bytes')])), png.subarray(at)]), 'image/png');
    expect(out.toString('latin1')).not.toContain(MARK);
    expect(out.toString('latin1')).toContain('iCCPICC\0\0profile-bytes');
  });

  it('cleans inside animation frames', async () => {
    const vp8x = Buffer.alloc(10);
    vp8x[0] = 0x02;
    const frame = riffChunk('ANMF', Buffer.concat([Buffer.alloc(16, 1), riffChunk('VP8 ', Buffer.from('frame-bytes')), riffChunk('XMP ', Buffer.from(`${MARK}-inframe`))]));
    const body = Buffer.concat([Buffer.from('WEBP'), riffChunk('VP8X', vp8x), riffChunk('ANIM', Buffer.alloc(6)), frame]);
    const head = Buffer.alloc(8);
    head.write('RIFF', 0, 'latin1');
    head.writeUInt32LE(body.length, 4);
    const out = await strip(Buffer.concat([head, body]), 'image/webp');
    expect(out.toString('latin1')).not.toContain(MARK);
    expect(out.toString('latin1')).toContain('frame-bytes');
    expect(out.readUInt32LE(4)).toBe(out.length - 8);
    expect(out.readUInt32LE(out.indexOf('ANMF') + 4)).toBe(16 + 8 + 12);
  });

  it('reads an orientation written either way round', async () => {
    const big = Buffer.from([0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 8, 0, 0, 0, 0, 0, 0]);
    const at = 8 + 12 + painted.png.readUInt32BE(8);
    const out = await strip(Buffer.concat([painted.png.subarray(0, at), pngChunk('eXIf', big), painted.png.subarray(at)]), 'image/png');
    expect(out.readUInt16LE(out.indexOf('II*\0', 0, 'latin1') + 18)).toBe(8);
  });

  it('keeps a JPEG cut short in its picture data, ended properly', async () => {
    const out = await strip(painted.jpeg.subarray(0, painted.jpeg.length - 6), 'image/jpeg');
    expect(out.subarray(-2)).toEqual(Buffer.from([0xff, 0xd9]));
  });

  it('refuses what it cannot follow, rather than passing it on', () => {
    const at = 8 + 12 + painted.png.readUInt32BE(8);
    const refused: Array<[Buffer, StripType]> = [
      [Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff]), Buffer.from(MARK)]), 'image/jpeg'],
      [Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xfe, 0x00, 0x04, 0x61, 0x62, 0xff, 0xd9])]), 'image/jpeg'],
      [painted.png.subarray(0, painted.png.length - 4), 'image/png'],
      [Buffer.concat([painted.png.subarray(0, at), pngChunk('CgBI', Buffer.alloc(4)), painted.png.subarray(at)]), 'image/png'],
      [painted.webp.subarray(0, painted.webp.length - 4), 'image/webp'],
      [painted.png, 'image/jpeg'],
    ];
    for (const [file, type] of refused) expect(planStrippedImage(file, type)).toBeNull();
  });

  it('knows other images by their bytes, and leaves other files alone', () => {
    const ftyp = (brand: string, compatible = 'isom'): Buffer => Buffer.concat([Buffer.from([0, 0, 0, 20]), Buffer.from(`ftyp${brand}\0\0\0\0${compatible}`, 'latin1')]);
    for (const head of [Buffer.from('GIF89a......'), tiff(1, 'x'), Buffer.from('MM\0*....', 'latin1'), Buffer.from('8BPS....'), Buffer.from([0xff, 0x0a, 0, 0]), ftyp('heic'), ftyp('avif'), ftyp('isom', 'mif1')]) {
      expect(sniffImage(head)).toBe('other-image');
    }
    for (const head of [Buffer.from('%PDF-1.7'), ftyp('isom', 'mp42'), Buffer.from('ID3\x04'), Buffer.from('plain words'), Buffer.from('BMW notes are not a bitmap......'), Buffer.alloc(0)]) {
      expect(sniffImage(head), head.toString('latin1')).toBeNull();
    }
  });
});
