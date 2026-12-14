import { createReadStream, createWriteStream, mkdirSync } from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import { ApkgRefused } from '@dude-devtools/savesphere-srs/anki';

/**
 * The staging writer of the `.apkg` reader (32-SS5, Milestone 1019, PD-250). Everything the reader writes goes through one `Stage`: it creates `db/` and `media/` under the staging directory it was given, builds EVERY path
 * from a fixed relative name of this module's own (`at` refuses anything that resolves outside the directory), opens files exclusively (`wx`), and keeps running counters so a lying header stops early: the expanded budget
 * (counted after the zip and zstd layers), the per-stream cap, the compression ratio and the wall clock. An entry name from the archive is a lookup key and never a path.
 */
export interface StageLimits {
  expandedBytes: number;
  compressionRatio: number;
  ratioFloorBytes: number;
}

/** The zstd window ceiling (2^26 = 64 MiB): a frame that declares a larger window is refused by the decoder, so a decoder never allocates more than this. */
export const ZSTD_WINDOW_LOG_MAX = 26;

export class Stage {
  readonly dir: string;
  used = 0;
  peak = 0;

  constructor(dir: string, private readonly limits: StageLimits, private readonly stopIfNeeded: () => void) {
    this.dir = path.resolve(dir);
    mkdirSync(this.dir, { recursive: true });
    mkdirSync(path.join(this.dir, 'db'), { recursive: true });
    mkdirSync(path.join(this.dir, 'media'), { recursive: true });
  }

  /** The one place a path is built: a fixed relative name checked to be inside the staging directory. */
  at(relative: string): string {
    const resolved = path.resolve(this.dir, relative);
    if (!resolved.startsWith(this.dir + path.sep)) throw new Error('staging path escape');
    return resolved;
  }

  take(bytes: number): void {
    this.used += bytes;
    if (this.used > this.peak) this.peak = this.used;
    if (this.used > this.limits.expandedBytes) throw new ApkgRefused('too-large');
    this.stopIfNeeded();
  }

  release(bytes: number): void {
    this.used -= bytes;
  }

  /** Writes an async iterable of bytes to `relative`, counting against the expanded budget and `cap`. Returns the byte count. */
  async write(relative: string, source: AsyncIterable<Uint8Array>, cap: number): Promise<number> {
    let n = 0;
    const self = this;
    async function* guarded(): AsyncGenerator<Uint8Array> {
      for await (const chunk of source) {
        n += chunk.byteLength;
        if (n > cap) throw new ApkgRefused('entry-too-large');
        self.take(chunk.byteLength);
        yield chunk;
      }
    }
    await pipeline(Readable.from(guarded()), createWriteStream(this.at(relative), { flags: 'wx' }));
    return n;
  }

  /** Like `write` for a zstd frame sequence: decoded with a window cap, a byte cap and a ratio guard against the bytes consumed so far. Returns the decoded byte count. */
  async writeZstd(relative: string, source: AsyncIterable<Uint8Array>, cap: number): Promise<number> {
    let input = 0;
    let out = 0;
    const self = this;
    const { limits } = this;
    async function* counted(): AsyncGenerator<Uint8Array> {
      for await (const chunk of source) { input += chunk.byteLength; yield chunk; }
    }
    const guard = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        out += chunk.length;
        try {
          if (out > cap) throw new ApkgRefused('entry-too-large');
          self.take(chunk.length);
          if (out > limits.ratioFloorBytes && out / Math.max(1, input) > limits.compressionRatio) throw new ApkgRefused('ratio');
          callback(null, chunk);
        } catch (error) { callback(error as Error); }
      },
    });
    try {
      await pipeline(Readable.from(counted()), zlib.createZstdDecompress({ params: { [zlib.constants.ZSTD_d_windowLogMax]: ZSTD_WINDOW_LOG_MAX } }), guard, createWriteStream(this.at(relative), { flags: 'wx' }));
    } catch (error) {
      if (error instanceof ApkgRefused) throw error;
      throw new ApkgRefused('malformed-zip');
    }
    return out;
  }

  /** The bytes of a staged file as a stream. */
  read(relative: string): AsyncIterable<Uint8Array> {
    return createReadStream(this.at(relative));
  }
}

/** Decodes a whole in-memory zstd buffer (the media list), refusing past `maxBytes` with `onTooLarge`. */
export function zstdDecodeBounded(buffer: Uint8Array, maxBytes: number, onFail: ApkgRefused): Buffer {
  try {
    return zlib.zstdDecompressSync(buffer, { maxOutputLength: maxBytes, params: { [zlib.constants.ZSTD_d_windowLogMax]: ZSTD_WINDOW_LOG_MAX } });
  } catch {
    throw onFail;
  }
}
