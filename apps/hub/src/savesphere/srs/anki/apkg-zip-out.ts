import { createWriteStream } from 'node:fs';
import type { WriteStream } from 'node:fs';
import { once } from 'node:events';
import { pipeline } from 'node:stream/promises';
import { constants as zlibConstants, createDeflateRaw, crc32 } from 'node:zlib';

/**
 * The production zip writer of the Anki exporter (32-SS5, Milestone 1019, PD-250). Entries are added one at a time and every body is STREAMED to the file with backpressure, so memory stays bounded whatever the
 * media size: each entry is written with a data descriptor (general purpose flag bit 3), because its CRC and sizes are known only after its last byte; the central directory repeats them.
 *
 * No ZIP64: a package that would need it (4 GiB of bytes or an offset, 65,535 entries) is refused with `ZipOutError('zip64-required')` and the file is left for the caller to delete. Entry names are UTF-8 (flag bit 11);
 * the writer refuses a name that is empty, over 255 bytes, absolute, or holds a separator, a NUL or `..`, because the Anki package is flat (`collection.anki2`, `media`, and the media files named by their index).
 *
 * The spec-only `apkg-zip-writer.ts` (which can write hostile archives) is never imported here.
 */
export class ZipOutError extends Error {
  constructor(readonly code: 'zip64-required' | 'bad-name' | 'duplicate-name' | 'finished', message: string) {
    super(message);
    this.name = 'ZipOutError';
  }
}

const U32_MAX = 0xffff_fffe;
const U16_MAX = 0xffff;

interface CentralEntry { name: Buffer; method: 0 | 8; crc: number; csize: number; usize: number; offset: number }

export interface ZipOut {
  /** A small body held in memory (the `media` map). */
  addBuffer(name: string, data: Uint8Array, method: 0 | 8): Promise<void>;
  /** A body streamed from `source`, either stored (`0`) or deflated (`8`). */
  addStream(name: string, source: AsyncIterable<Uint8Array>, method: 0 | 8, signal?: AbortSignal): Promise<void>;
  /** Writes the central directory and closes the file; returns its size in bytes. */
  finish(): Promise<number>;
  /** Closes the file without finishing it (a failed export); the caller deletes the file. */
  abort(): Promise<void>;
}

function dosTime(ms: number): { time: number; date: number } {
  const d = new Date(Math.max(ms, Date.UTC(1980, 0, 1)));
  return { time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1), date: ((d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate() };
}

export function createZipOut(file: string, options: { now?: number } = {}): ZipOut {
  const out: WriteStream = createWriteStream(file, { flags: 'wx', mode: 0o600 });
  const { time, date } = dosTime(options.now ?? Date.now());
  const central: CentralEntry[] = [];
  const names = new Set<string>();
  let offset = 0;
  let done = false;
  let failure: unknown;
  out.on('error', (error) => { failure ??= error; });

  const put = async (chunk: Uint8Array): Promise<void> => {
    if (failure !== undefined) throw failure;
    if (chunk.length === 0) return;
    if (offset + chunk.length > U32_MAX) throw new ZipOutError('zip64-required', 'The package is larger than a zip file without ZIP64 can hold.');
    if (!out.write(chunk)) await once(out, 'drain');
    offset += chunk.length;
  };

  const checkName = (name: string): Buffer => {
    const bytes = Buffer.from(name, 'utf8');
    if (bytes.length === 0 || bytes.length > 255 || name.includes('/') || name.includes('\\') || name.includes('\0') || name === '.' || name === '..' || name.startsWith('..')) {
      throw new ZipOutError('bad-name', 'The zip entry name is not valid.');
    }
    if (names.has(name)) throw new ZipOutError('duplicate-name', 'The zip entry name is already used.');
    if (central.length + 1 > U16_MAX) throw new ZipOutError('zip64-required', 'The package has too many entries for a zip file without ZIP64.');
    names.add(name);
    return bytes;
  };

  async function begin(name: string, method: 0 | 8): Promise<{ name: Buffer; start: number }> {
    if (done) throw new ZipOutError('finished', 'The zip file is already finished.');
    const bytes = checkName(name);
    const start = offset;
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0); header.writeUInt16LE(20, 4); header.writeUInt16LE(0x0808, 6); header.writeUInt16LE(method, 8); header.writeUInt16LE(time, 10); header.writeUInt16LE(date, 12);
    header.writeUInt16LE(bytes.length, 26); // crc and sizes: zero, they follow the data in the descriptor
    await put(header);
    await put(bytes);
    return { name: bytes, start };
  }

  async function finishEntry(entry: { name: Buffer; start: number }, method: 0 | 8, crc: number, csize: number, usize: number): Promise<void> {
    if (csize > U32_MAX || usize > U32_MAX) throw new ZipOutError('zip64-required', 'An entry is larger than a zip file without ZIP64 can hold.');
    const descriptor = Buffer.alloc(16);
    descriptor.writeUInt32LE(0x08074b50, 0); descriptor.writeUInt32LE(crc, 4); descriptor.writeUInt32LE(csize, 8); descriptor.writeUInt32LE(usize, 12);
    await put(descriptor);
    central.push({ name: entry.name, method, crc, csize, usize, offset: entry.start });
  }

  async function addStream(name: string, source: AsyncIterable<Uint8Array>, method: 0 | 8, signal?: AbortSignal): Promise<void> {
    const entry = await begin(name, method);
    let crc = 0;
    let usize = 0;
    let csize = 0;
    const measure = async function* (input: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
      for await (const chunk of input) { crc = crc32(chunk, crc); usize += chunk.length; yield chunk; }
    };
    const write = async (input: AsyncIterable<Uint8Array>): Promise<void> => {
      for await (const chunk of input) { csize += chunk.length; await put(chunk); }
    };
    const options = signal === undefined ? {} : { signal };
    if (method === 8) await pipeline(source, measure, createDeflateRaw({ level: zlibConstants.Z_DEFAULT_COMPRESSION }), write, options);
    else await pipeline(source, measure, write, options);
    await finishEntry(entry, method, crc >>> 0, csize, usize);
  }

  async function addBuffer(name: string, data: Uint8Array, method: 0 | 8): Promise<void> {
    await addStream(name, (async function* () { yield data; })(), method);
  }

  async function close(): Promise<void> {
    if (out.closed) return;
    const closed = once(out, 'close').catch(() => undefined);
    out.end();
    await closed;
  }

  return {
    addBuffer,
    addStream,
    async finish() {
      if (done) throw new ZipOutError('finished', 'The zip file is already finished.');
      done = true;
      const directoryStart = offset;
      for (const entry of central) {
        const header = Buffer.alloc(46);
        header.writeUInt32LE(0x02014b50, 0); header.writeUInt16LE(20, 4); header.writeUInt16LE(20, 6); header.writeUInt16LE(0x0808, 8); header.writeUInt16LE(entry.method, 10);
        header.writeUInt16LE(time, 12); header.writeUInt16LE(date, 14); header.writeUInt32LE(entry.crc, 16); header.writeUInt32LE(entry.csize, 20); header.writeUInt32LE(entry.usize, 24);
        header.writeUInt16LE(entry.name.length, 28); header.writeUInt32LE(entry.offset, 42);
        await put(header);
        await put(entry.name);
      }
      const directorySize = offset - directoryStart;
      const eocd = Buffer.alloc(22);
      eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(central.length, 8); eocd.writeUInt16LE(central.length, 10); eocd.writeUInt32LE(directorySize, 12); eocd.writeUInt32LE(directoryStart, 16);
      await put(eocd);
      await close();
      if (failure !== undefined) throw failure;
      return offset;
    },
    async abort() { done = true; await close(); },
  };
}
