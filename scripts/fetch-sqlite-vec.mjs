// Stages the pinned sqlite-vec extension in build/vendor/sqlite-vec for Windows packaging and for the Hub suites on Windows and glibc Linux.
// The Windows release archive and both extracted libraries are hash-verified. Linux uses the same npm artifact as apps/hub/Dockerfile.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';

export const SQLITE_VEC_VERSION = '0.1.9';
export const SQLITE_VEC_URL = `https://github.com/asg017/sqlite-vec/releases/download/v${SQLITE_VEC_VERSION}/sqlite-vec-${SQLITE_VEC_VERSION}-loadable-windows-x86_64.tar.gz`;
export const SQLITE_VEC_ARCHIVE_SHA256 = '51581189d52066b4dfc6631f6d7a3eab7dedc2260656ab09ca97ab3fb8165983';
export const SQLITE_VEC_DLL_SHA256 = 'fcf98662a7ad9dce394b96a88f91032047823831b951c76636787c312a6476e6';
export const SQLITE_VEC_LINUX_X64_SO_SHA256 = '5923730861b86c707cca5602b5f91092f9e52a46706dbc6e269fd4bb9c4498e8';

const root = path.resolve(import.meta.dirname, '..');
const releases = {
  win32: { fileName: 'vec0.dll', url: SQLITE_VEC_URL, archiveHash: SQLITE_VEC_ARCHIVE_SHA256, libraryHash: SQLITE_VEC_DLL_SHA256 },
  linux: { fileName: 'vec0.so', url: `https://registry.npmjs.org/sqlite-vec-linux-x64/-/sqlite-vec-linux-x64-${SQLITE_VEC_VERSION}.tgz`, libraryHash: SQLITE_VEC_LINUX_X64_SO_SHA256 },
};

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');

/** Reads the library out of an uncompressed ustar archive. */
function readTarEntry(tar, name) {
  for (let offset = 0; offset + 512 <= tar.length; ) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const entryName = header.toString('utf8', 0, 100).replace(/\0.*$/s, '');
    const size = parseInt(header.toString('ascii', 124, 136).replace(/\0.*$/s, '').trim() || '0', 8);
    const start = offset + 512;
    if (path.posix.basename(entryName) === name && header[156] !== 0x35) return tar.subarray(start, start + size);
    offset = start + Math.ceil(size / 512) * 512;
  }
  throw new Error(`${name} not found in the sqlite-vec archive`);
}

export async function fetchSqliteVec() {
  const release = releases[process.platform];
  if (process.arch !== 'x64' || release === undefined) throw new Error(`No pinned sqlite-vec library for ${process.platform}-${process.arch}.`);
  const { fileName, url, archiveHash, libraryHash } = release;
  const destination = path.join(root, 'build', 'vendor', 'sqlite-vec', fileName);
  if (existsSync(destination) && sha256(readFileSync(destination)) === libraryHash) {
    console.log(`sqlite-vec ${SQLITE_VEC_VERSION} already present and verified (${libraryHash}).`);
    return destination;
  }
  console.log(`Downloading ${url}`);
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok) throw new Error(`sqlite-vec download failed: HTTP ${response.status}`);
  const archive = Buffer.from(await response.arrayBuffer());
  if (archiveHash !== undefined) verifyHash(archive, archiveHash, 'sqlite-vec archive');
  const library = readTarEntry(gunzipSync(archive), fileName);
  verifyHash(library, libraryHash, fileName);
  mkdirSync(path.dirname(destination), { recursive: true });
  const temp = `${destination}.tmp`;
  writeFileSync(temp, library);
  renameSync(temp, destination);
  console.log(`sqlite-vec ${SQLITE_VEC_VERSION} verified (${libraryHash}) -> ${path.relative(root, destination)}`);
  return destination;
}

function verifyHash(bytes, expected, label) {
  const actual = sha256(bytes);
  if (actual !== expected) throw new Error(`${label} checksum mismatch: expected ${expected}, got ${actual}. Nothing was saved.`);
}

if (import.meta.filename === path.resolve(process.argv[1] ?? '')) await fetchSqliteVec();
