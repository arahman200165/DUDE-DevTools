import { createWriteStream, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { deflateRawSync, constants as zc } from 'node:zlib';

/**
 * A tiny ZIP writer for the Anki fixtures and the hostile corpus (32-SS5, Milestone 1019; spec support only, never imported by the Hub). It can write what `fflate` cannot: arbitrary entry names (as bytes), duplicate names,
 * a NUL, Unix modes (a symlink), the encrypted flag, a header that lies about the uncompressed size, an entry body that is a precompressed raw deflate stream, and an entry streamed from a generator (a 201 MB file is never held in
 * memory). No ZIP64.
 */
const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();

export function crc32(buf: Uint8Array, crc = 0): number {
  let c = ~crc >>> 0;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  return ~c >>> 0;
}

export interface ZipEntrySpec {
  name: string | Buffer;
  /** The content (stored or deflated as `method` says). */
  data?: Buffer;
  method?: 0 | 8;
  /** A precompressed raw deflate body for `method: 8` (the content is not held). */
  rawDeflated?: Buffer;
  /** The uncompressed size the headers claim (default the data length). */
  uncompressedSize?: number;
  crc?: number;
  /** Unix mode bits (for example `0o120777`, a symlink): written into the central directory's external attributes. */
  unixMode?: number;
  encrypted?: boolean;
  /** A stored entry produced by a generator of `size` bytes in total (nothing is held). */
  stream?: { size: number; chunks: () => Iterable<Buffer> };
}

export interface ZipOptions { comment?: string }

function* partsOf(entries: readonly ZipEntrySpec[], options: ZipOptions): Generator<Buffer> {
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.isBuffer(e.name) ? e.name : Buffer.from(e.name, 'utf8');
    const streamed = e.stream !== undefined;
    const method = streamed ? 0 : e.method ?? 0;
    const body = streamed ? undefined : e.rawDeflated ?? (method === 8 ? deflateRawSync(e.data ?? Buffer.alloc(0), { level: 6 }) : e.data ?? Buffer.alloc(0));
    const bodySize = streamed ? e.stream!.size : body!.length;
    const usize = streamed ? e.stream!.size : e.uncompressedSize ?? e.data?.length ?? 0;
    const crc = e.crc ?? (e.data !== undefined ? crc32(e.data) : 0);
    const flags = (e.encrypted === true ? 1 : 0) | 0x800;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(flags, 6); lh.writeUInt16LE(method, 8); lh.writeUInt32LE(0x58210000, 10); lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(bodySize, 18); lh.writeUInt32LE(usize, 22); lh.writeUInt16LE(name.length, 26);
    yield lh;
    yield name;
    if (streamed) yield* e.stream!.chunks(); else yield body!;
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE((e.unixMode !== undefined ? 3 << 8 : 0) | 20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(flags, 8); ch.writeUInt16LE(method, 10); ch.writeUInt32LE(0x58210000, 12);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(bodySize, 20); ch.writeUInt32LE(usize, 24); ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(e.unixMode !== undefined ? (e.unixMode << 16) >>> 0 : 0, 38); ch.writeUInt32LE(offset, 42);
    central.push(ch, name);
    offset += lh.length + name.length + bodySize;
  }
  const directory = Buffer.concat(central);
  const comment = Buffer.from(options.comment ?? '');
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(Math.min(entries.length, 0xffff), 8); eocd.writeUInt16LE(Math.min(entries.length, 0xffff), 10); eocd.writeUInt32LE(directory.length, 12); eocd.writeUInt32LE(offset, 16); eocd.writeUInt16LE(comment.length, 20);
  yield directory;
  yield eocd;
  yield comment;
}

export function buildZip(entries: readonly ZipEntrySpec[], options: ZipOptions = {}): Buffer {
  return Buffer.concat([...partsOf(entries, options)]);
}

/** Writes the archive to `file` part by part (backpressure honoured), for a package with a streamed entry. */
export async function writeZip(file: string, entries: readonly ZipEntrySpec[], options: ZipOptions = {}): Promise<void> {
  const out = createWriteStream(file);
  for (const part of partsOf(entries, options)) if (!out.write(part)) await once(out, 'drain');
  out.end();
  await once(out, 'close');
}

export const putZip = (file: string, entries: readonly ZipEntrySpec[], options: ZipOptions = {}): void => writeFileSync(file, buildZip(entries, options));

const MiB = 1024 * 1024;
const ZERO_MIB = Buffer.alloc(MiB);

/** A raw deflate stream of `totalMiB` MiB of zeros (about 1 KiB per MiB), built from one block that ends in a full flush, so it is instant and nothing large is held. */
export function deflateZeros(totalMiB: number): Buffer {
  const block = deflateRawSync(ZERO_MIB, { level: 9, finishFlush: zc.Z_FULL_FLUSH });
  return Buffer.concat([...Array.from({ length: totalMiB }, () => block), Buffer.from([1, 0, 0, 0xff, 0xff])]);
}
