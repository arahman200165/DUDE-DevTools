import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { isSea } from 'node:sea';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { lockExtensionLoading, openSqliteDatabase } from '@dude-devtools/sqlite-store';

// The vector slot of the 32-SS1 store (PD-147): a pinned sqlite-vec loadable library, hash-verified before it is ever
// handed to `loadExtension`. Two pinned builds: Windows x64 (`vec0.dll`, scripts/fetch-sqlite-vec.mjs fetches it) and, since
// the 32-SS5 Docker base change (Milestone 1028, PD-263), Linux x64 glibc (`vec0.so`, the npm `sqlite-vec-linux-x64` 0.1.9
// build that apps/hub/Dockerfile stages beside the bundle and verifies against the same pin; it fails to load on musl, which is
// why the image is Debian-based). A missing, mismatching or unloadable library is an `unavailable` state with a reason, never
// an error. sqlite-vec.spec.ts keeps these constants equal to the fetch script's and the Dockerfile's pins.

export const SQLITE_VEC_VERSION = '0.1.9';
export const SQLITE_VEC_DLL_SHA256 = 'fcf98662a7ad9dce394b96a88f91032047823831b951c76636787c312a6476e6';
export const SQLITE_VEC_LINUX_X64_SO_SHA256 = '5923730861b86c707cca5602b5f91092f9e52a46706dbc6e269fd4bb9c4498e8';

export type SqliteVecState = { available: true; version: string; path: string } | { available: false; reason: string };

interface VecPin { fileName: string; sha256: string }

/** The pinned build for a platform, or undefined when there is none (macOS, ARM, musl is not detectable here and simply fails to load). */
export function sqliteVecPin(platform: NodeJS.Platform = process.platform, arch: string = process.arch): VecPin | undefined {
  if (arch !== 'x64') return undefined;
  if (platform === 'win32') return { fileName: 'vec0.dll', sha256: SQLITE_VEC_DLL_SHA256 };
  if (platform === 'linux') return { fileName: 'vec0.so', sha256: SQLITE_VEC_LINUX_X64_SO_SHA256 };
  return undefined;
}

/**
 * Where the library is looked for: beside the executable in the single-executable Hub, beside the bundle in the Docker image (the Dockerfile stages `vec0.so` next to
 * `dude-devtools-hub.cjs`), and in the repository's build/vendor/sqlite-vec directory (two levels above dist/hub) when running a Windows Node process from a build.
 */
export function sqliteVecCandidatePath(): string {
  const fileName = sqliteVecPin()?.fileName ?? 'vec0.dll';
  if (isSea()) return path.join(path.dirname(process.execPath), fileName);
  const scriptDir = path.dirname(process.argv[1] ?? '.');
  if (fileName === 'vec0.so') return path.resolve(scriptDir, fileName);
  return path.resolve(scriptDir, '..', '..', 'build', 'vendor', 'sqlite-vec', fileName);
}

/** Verifies `libraryPath` against the platform's pin WITHOUT loading it. */
export function verifySqliteVecLibrary(libraryPath: string = sqliteVecCandidatePath()): { ok: true; path: string } | { ok: false; reason: string } {
  const pin = sqliteVecPin();
  if (pin === undefined) return { ok: false, reason: `no pinned sqlite-vec library for ${process.platform}-${process.arch}` };
  if (!existsSync(libraryPath)) return { ok: false, reason: `${pin.fileName} not found at ${libraryPath}` };
  const actual = createHash('sha256').update(readFileSync(libraryPath)).digest('hex');
  if (actual !== pin.sha256) return { ok: false, reason: `${pin.fileName} hash mismatch (${actual}); it was not loaded` };
  return { ok: true, path: libraryPath };
}

/**
 * Loads the verified library into `db` (a connection opened with `allowExtension: true`) and locks extension loading again. Returns the unavailable reason instead of throwing for an absent, mismatching or
 * unloadable library, and the library version when it loaded.
 */
export function loadSqliteVecInto(db: DatabaseSync, libraryPath: string = sqliteVecCandidatePath()): SqliteVecState {
  const verified = verifySqliteVecLibrary(libraryPath);
  if (!verified.ok) return { available: false, reason: verified.reason };
  try {
    db.loadExtension(verified.path);
    lockExtensionLoading(db);
    const row = db.prepare('SELECT vec_version() AS v').get() as { v: string } | undefined;
    if (!row?.v) return { available: false, reason: 'vec_version() returned nothing' };
    return { available: true, version: row.v, path: verified.path };
  } catch (error) {
    return { available: false, reason: `loadExtension failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** Verifies `libraryPath` against the pin and loads it into a throwaway in-memory database, then locks loading again. */
export function probeSqliteVec(libraryPath: string = sqliteVecCandidatePath()): SqliteVecState {
  const verified = verifySqliteVecLibrary(libraryPath);
  if (!verified.ok) return { available: false, reason: verified.reason };
  const db = openSqliteDatabase(':memory:', { allowExtension: true });
  try {
    return loadSqliteVecInto(db, verified.path);
  } finally {
    db.close();
  }
}
