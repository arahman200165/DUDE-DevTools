import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { ApkgRefused } from '@dude-devtools/savesphere-srs/anki';
import { ArchiveRefusedError, checkArchivePath } from '../../import/import-archive.js';

/**
 * The central-directory pre-check of an `.apkg` (32-SS5, Milestone 1019, PD-250 and its Milestone 1005 amendment). It runs BEFORE any entry is read, over the central directory only (at most `centralDirectoryBytes`),
 * and refuses what a stream cannot see or should not be asked to: a symbolic link (the Unix mode bits), an encrypted entry, ZIP64 markers, more entries than the limit, an unsafe or repeated path (the same rules as the
 * SS3 archive layer, plus a backslash anywhere), a declared size over a limit and a declared compression ratio over the limit. The streaming reader stays the truth for what an entry actually produces: a header can lie.
 * Nothing here writes, and a path is only ever compared, never used to open a file.
 */
export interface ZipPrecheckLimits {
  zipEntries: number;
  /** A single entry may declare at most this (the expanded budget). */
  expandedBytes: number;
  compressionRatio: number;
  /** The ratio is judged only once an entry is over this many bytes (the streaming reader's own floor). */
  ratioFloorBytes: number;
  centralDirectoryBytes: number;
  maxPathDepth: number;
  maxPathLength: number;
  /** Numeric entry names (the media files) over this are `too-many-media`, before anything is read. */
  mediaFiles: number;
}

export interface ZipPrecheck {
  entries: number;
  declaredBytes: number;
}

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;

export function precheckApkgZip(file: string, limits: ZipPrecheckLimits): ZipPrecheck {
  const size = statSync(file).size;
  if (size < 22) throw new ApkgRefused('malformed-zip');
  const fd = openSync(file, 'r');
  try {
    const tailLength = Math.min(size, 22 + 65_535);
    const tail = Buffer.alloc(tailLength);
    readSync(fd, tail, 0, tailLength, size - tailLength);
    let at = -1;
    for (let i = tailLength - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === EOCD && i + 22 + tail.readUInt16LE(i + 20) === tailLength) { at = i; break; }
    }
    if (at < 0) throw new ApkgRefused('malformed-zip');
    const count = tail.readUInt16LE(at + 10);
    const directorySize = tail.readUInt32LE(at + 12);
    const directoryOffset = tail.readUInt32LE(at + 16);
    if (count === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) throw new ApkgRefused('zip-unsupported');
    if (count > limits.zipEntries) throw new ApkgRefused('too-many-entries');
    if (directorySize > limits.centralDirectoryBytes || directoryOffset + directorySize > size) throw new ApkgRefused('malformed-zip');
    const directory = Buffer.alloc(directorySize);
    readSync(fd, directory, 0, directorySize, directoryOffset);

    let p = 0;
    let declared = 0;
    const seen = new Set<string>();
    let mediaEntries = 0;
    for (let e = 0; e < count; e++) {
      if (p + 46 > directory.length || directory.readUInt32LE(p) !== CENTRAL) throw new ApkgRefused('malformed-zip');
      const madeBy = directory.readUInt16LE(p + 4) >> 8;
      const flags = directory.readUInt16LE(p + 8);
      const compressedSize = directory.readUInt32LE(p + 20);
      const uncompressedSize = directory.readUInt32LE(p + 24);
      const nameLength = directory.readUInt16LE(p + 28);
      const extraLength = directory.readUInt16LE(p + 30);
      const commentLength = directory.readUInt16LE(p + 32);
      const attributes = directory.readUInt32LE(p + 38);
      if (p + 46 + nameLength + extraLength + commentLength > directory.length) throw new ApkgRefused('malformed-zip');
      const name = directory.subarray(p + 46, p + 46 + nameLength).toString((flags & 0x800) !== 0 ? 'utf8' : 'latin1');
      p += 46 + nameLength + extraLength + commentLength;

      if ((flags & 1) !== 0) throw new ApkgRefused('zip-encrypted');
      if (madeBy === 3 && ((attributes >>> 16) & 0xf000) === 0xa000) throw new ApkgRefused('zip-symlink');
      if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff) throw new ApkgRefused('zip-unsupported');
      if (name.includes('\\')) throw new ApkgRefused('unsafe-path');
      let normalized: string;
      try { normalized = checkArchivePath(name, limits); } catch (error) { throw error instanceof ArchiveRefusedError ? new ApkgRefused(error.reason === 'too-deep' ? 'too-deep' : 'unsafe-path') : error; }
      const directoryEntry = name.endsWith('/');
      if (!directoryEntry) {
        if (seen.has(normalized)) throw new ApkgRefused('duplicate-path');
        seen.add(normalized);
      }
      if (/^\d{1,6}$/.test(normalized) && ++mediaEntries > limits.mediaFiles) throw new ApkgRefused('too-many-media');
      declared += uncompressedSize;
      if (declared > limits.expandedBytes * 4) throw new ApkgRefused('declared-too-large');
      if (uncompressedSize > limits.expandedBytes) throw new ApkgRefused('entry-too-large');
      if (uncompressedSize > limits.ratioFloorBytes && uncompressedSize / Math.max(1, compressedSize) > limits.compressionRatio) throw new ApkgRefused('ratio');
    }
    return { entries: count, declaredBytes: declared };
  } finally {
    closeSync(fd);
  }
}
