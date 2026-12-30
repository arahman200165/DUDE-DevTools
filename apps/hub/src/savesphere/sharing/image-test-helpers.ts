import { crc32, deflateSync } from 'node:zlib';

/**
 * Real photos, made here, with every kind of metadata carrier written into them (32-SS6, Milestone 1062). Each carrier holds `<marker>-<carrier>`, so a spec can say which one survived. Spec only.
 */
/** One 24 by 16 picture in each format, as an encoder wrote it (the JPEG and the WebP carry a colour profile). Kept as bytes: the canvas library is the recognition engine's alone. */
const JPEG =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/4gHYSUNDX1BST0ZJTEUAAQEAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAA' +
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAA' +
  'AChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAA' +
  'AAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBu' +
  'AGMALgAgADIAMAAxADb/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQ' +
  'EBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAAQABgDASIAAhEBAxEB/8QAFgABAQEAAAAAAAAAAAAAAAAAAAUI/8QAIhAAAQEIAgMAAAAAAAAAAAAAAAECAwQFERITYRYxU5LR/8QAFgEBAQEA' +
  'AAAAAAAAAAAAAAAABgUI/8QAHhEAAgEEAwEAAAAAAAAAAAAAAQIFAAQRIQMHcQb/2gAMAwEAAhEDEQA/AM7cdjfK49l+FCUS5/AZczTC5LaWqq9V1sogkzfZc99BYckdesp43xnCgHTBhv0CtCwvW0FAXySNkrDk' +
  'TOMsSNgqdeE0AAAp9X//2Q==';
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAYAAAAMJL+VAAAABHNCSVQICAgIfAhkiAAAAAFzUkdCAK7OHOkAAAA0SURBVDiNY1RwOPCfgQSw4EMCKcoZmEhSTQYYtYAgYDxgoEBSJJMKhn4QjVowasGoBQwMACdR' +
  'Bj0f+dvlAAAAAElFTkSuQmCC';
const WEBP =
  'UklGRmACAABXRUJQVlA4WAoAAAAgAAAAFwAADwAASUNDUMgBAAAAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAA' +
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAA' +
  'AChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAA' +
  'AAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBu' +
  'AGMALgAgADIAMAAxADZWUDggcgAAANADAJ0BKhgAEAA+KQ6GQiGGAQAGAKEsQBdluANcAsSv9MwL+Ut1aAD+/drK/buLfaKIbZ/+hYf/oeebNGbV/+Tb+uZ/9sy//OVGLcv/Mr/fI/IB/8//5UTwf/VEf8iv7Hj/' +
  '2VT/8sl7b/9HG/9BK2AQAA==';

export interface Painted {
  jpeg: Buffer;
  png: Buffer;
  webp: Buffer;
}

export function paint(): Painted {
  return { jpeg: Buffer.from(JPEG, 'base64'), png: Buffer.from(PNG, 'base64'), webp: Buffer.from(WEBP, 'base64') };
}

const latin1 = (text: string): Buffer => Buffer.from(text, 'latin1');

/** A little-endian TIFF block: an orientation and a camera maker string (the marker), as a phone writes it. */
export function tiff(orientation: number, text: string): Buffer {
  const value = latin1(`${text}\0`);
  const head = Buffer.alloc(8 + 2 + 2 * 12 + 4);
  head.write('II', 0, 'latin1');
  head.writeUInt16LE(42, 2);
  head.writeUInt32LE(8, 4);
  head.writeUInt16LE(2, 8);
  head.writeUInt16LE(0x010f, 10);
  head.writeUInt16LE(2, 12);
  head.writeUInt32LE(value.length, 14);
  head.writeUInt32LE(head.length, 18);
  head.writeUInt16LE(0x0112, 22);
  head.writeUInt16LE(3, 24);
  head.writeUInt32LE(1, 26);
  head.writeUInt16LE(orientation, 30);
  return Buffer.concat([head, value]);
}

const segment = (marker: number, data: Buffer): Buffer => {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([head, data]);
};

export function jpegWithMetadata(jpeg: Buffer, marker: string, orientation = 6): Buffer {
  const jfif = jpeg.subarray(2, 4).equals(Buffer.from([0xff, 0xe0])) ? 4 + jpeg.readUInt16BE(4) : 2;
  // A JFIF header with a one-pixel thumbnail.
  const header = segment(0xe0, Buffer.concat([latin1('JFIF\0'), Buffer.from([1, 2, 0, 0, 1, 0, 1, 1, 1]), latin1(`${marker}-jfifthumb`.slice(0, 3))]));
  const extra = [
    header,
    segment(0xe0, latin1(`JFXX\0\x10${marker}-jfxx`)),
    segment(0xe1, Buffer.concat([latin1('Exif\0\0'), tiff(orientation, `${marker}-exif`), Buffer.from([0xff, 0xd8]), latin1(`${marker}-exifthumb`), Buffer.from([0xff, 0xd9])])),
    segment(0xe1, latin1(`http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>${marker}-xmp</x:xmpmeta>`)),
    segment(0xe1, latin1(`http://ns.adobe.com/xmp/extension/\0${marker}-extendedxmp`)),
    segment(0xe2, latin1(`MPF\0${marker}-mpf`)),
    segment(0xed, latin1(`Photoshop 3.0\0${marker}-iptc`)),
    segment(0xec, latin1(`Ducky${marker}-app12`)),
    segment(0xfe, latin1(`${marker}-comment`)),
  ];
  const body = jpeg.subarray(jfif, jpeg.length - 2);
  return Buffer.concat([jpeg.subarray(0, 2), ...extra, body, segment(0xfe, latin1(`${marker}-latecomment`)), Buffer.from([0xff, 0xd9]), latin1(`${marker}-trailing`)]);
}

export function pngChunk(type: string, data: Buffer): Buffer {
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, 'latin1');
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + data.length)), 8 + data.length);
  return chunk;
}

export function pngWithMetadata(png: Buffer, marker: string, orientation = 6): Buffer {
  const afterHeader = 8 + 12 + png.readUInt32BE(8);
  const extra = [
    pngChunk('tEXt', latin1(`Comment\0${marker}-text`)),
    pngChunk('zTXt', Buffer.concat([latin1('Comment\0\0'), deflateSync(latin1(`${marker}-compressed`))])),
    pngChunk('iTXt', latin1(`XML:com.adobe.xmp\0\0\0\0\0${marker}-xmp`)),
    pngChunk('tIME', Buffer.from([7, 234, 1, 2, 3, 4, 5])),
    pngChunk('eXIf', tiff(orientation, `${marker}-exif`)),
    pngChunk('prVt', latin1(`${marker}-private`)),
  ];
  return Buffer.concat([png.subarray(0, afterHeader), ...extra, png.subarray(afterHeader), latin1(`${marker}-trailing`)]);
}

export function riffChunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.write(type, 0, 'latin1');
  head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data, Buffer.alloc(data.length % 2)]);
}

export function webpWithMetadata(webp: Buffer, marker: string, width = 24, height = 16, orientation = 6): Buffer {
  const image: Buffer[] = [];
  for (let at = 12; at + 8 <= webp.length;) {
    const size = webp.readUInt32LE(at + 4);
    if (webp.toString('latin1', at, at + 4) !== 'VP8X') image.push(webp.subarray(at, at + 8 + size + (size % 2)));
    at += 8 + size + (size % 2);
  }
  const vp8x = Buffer.alloc(10);
  vp8x[0] = 0x20 | 0x08 | 0x04;
  vp8x.writeUIntLE(width - 1, 4, 3);
  vp8x.writeUIntLE(height - 1, 7, 3);
  const body = Buffer.concat([
    latin1('WEBP'), riffChunk('VP8X', vp8x), ...image,
    riffChunk('EXIF', tiff(orientation, `${marker}-exif`)), riffChunk('XMP ', latin1(`${marker}-xmp`)), riffChunk('PRVT', latin1(`${marker}-private`)),
  ]);
  const head = Buffer.alloc(8);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body, latin1(`${marker}-trailing`)]);
}
